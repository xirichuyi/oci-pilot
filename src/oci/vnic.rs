//! VNICs, secondary private IPs (+ public), IPv6 addresses, network security groups.
use crate::oci::OciClient;
use anyhow::{Context, Result};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrivateIpEntry {
    pub id: String,
    pub ip_address: String,
    pub is_primary: bool,
    pub display_name: String,
    pub public_ip: Option<String>,
    pub public_ip_id: Option<String>,
    pub public_lifetime: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ipv6Entry {
    pub id: String,
    pub ip_address: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VnicDetail {
    pub id: String,
    pub display_name: String,
    pub is_primary: bool,
    pub subnet_id: String,
    pub subnet_cidr: String,
    pub subnet_has_ipv6: bool,
    pub mac_address: String,
    pub nsg_ids: Vec<String>,
    pub skip_source_dest_check: bool,
    pub private_ips: Vec<PrivateIpEntry>,
    pub ipv6s: Vec<Ipv6Entry>,
}

async fn public_ip_of(client: &OciClient, private_ip_id: &str) -> Option<Value> {
    let r = client
        .request(
            Method::POST,
            &client.iaas_host(),
            "/20160918/publicIps/actions/getByPrivateIpId",
            Some(&json!({ "privateIpId": private_ip_id })),
        )
        .await
        .ok()?;
    r.ok.then_some(r.body)
}

pub async fn list_vnics(client: &OciClient, instance_id: &str) -> Result<Vec<VnicDetail>> {
    let host = client.iaas_host();
    let atts = client
        .get(&host, &format!("/20160918/vnicAttachments?compartmentId={}&instanceId={}", client.compartment_id(), instance_id))
        .await?;
    let mut out = Vec::new();
    for a in atts.as_array().cloned().unwrap_or_default() {
        if s(&a, "lifecycleState") != "ATTACHED" {
            continue;
        }
        let vnic_id = s(&a, "vnicId");
        let (p1, p2, p3, p4) = (
            format!("/20160918/vnics/{}", vnic_id),
            format!("/20160918/subnets/{}", s(&a, "subnetId")),
            format!("/20160918/privateIps?vnicId={}", vnic_id),
            format!("/20160918/ipv6?vnicId={}", vnic_id),
        );
        let (vnic, subnet, pips, v6) = tokio::join!(client.get(&host, &p1), client.get(&host, &p2), client.get(&host, &p3), client.get(&host, &p4));
        let vnic = vnic?;
        let subnet = subnet.unwrap_or(Value::Null);
        let mut private_ips = Vec::new();
        for p in pips?.as_array().cloned().unwrap_or_default() {
            let pid = s(&p, "id");
            let pub_ip = public_ip_of(client, &pid).await;
            private_ips.push(PrivateIpEntry {
                ip_address: s(&p, "ipAddress"),
                is_primary: p.get("isPrimary").and_then(Value::as_bool).unwrap_or(false),
                display_name: s(&p, "displayName"),
                public_ip: pub_ip.as_ref().map(|v| s(v, "ipAddress")),
                public_ip_id: pub_ip.as_ref().map(|v| s(v, "id")),
                public_lifetime: pub_ip.as_ref().map(|v| s(v, "lifetime")),
                id: pid,
            });
        }
        private_ips.sort_by(|a, b| b.is_primary.cmp(&a.is_primary).then(a.ip_address.cmp(&b.ip_address)));
        out.push(VnicDetail {
            id: vnic_id,
            display_name: s(&vnic, "displayName"),
            is_primary: vnic.get("isPrimary").and_then(Value::as_bool).unwrap_or(false),
            subnet_id: s(&a, "subnetId"),
            subnet_cidr: s(&subnet, "cidrBlock"),
            subnet_has_ipv6: subnet.get("ipv6CidrBlocks").and_then(Value::as_array).map(|x| !x.is_empty()).unwrap_or(false)
                || subnet.get("ipv6CidrBlock").and_then(Value::as_str).is_some(),
            mac_address: s(&vnic, "macAddress"),
            nsg_ids: vnic
                .get("nsgIds")
                .and_then(Value::as_array)
                .map(|x| x.iter().filter_map(|i| i.as_str().map(String::from)).collect())
                .unwrap_or_default(),
            skip_source_dest_check: vnic.get("skipSourceDestCheck").and_then(Value::as_bool).unwrap_or(false),
            private_ips,
            ipv6s: v6
                .ok()
                .and_then(|v| v.as_array().cloned())
                .unwrap_or_default()
                .iter()
                .filter(|x| s(x, "lifecycleState") != "TERMINATED")
                .map(|x| Ipv6Entry { id: s(x, "id"), ip_address: s(x, "ipAddress") })
                .collect(),
        });
    }
    out.sort_by_key(|v| std::cmp::Reverse(v.is_primary));
    Ok(out)
}

/// Add a secondary private IP (optionally a specific address) and, if asked, an ephemeral public IP on it.
pub async fn add_secondary_ip(client: &OciClient, vnic_id: &str, ip: Option<&str>, with_public: bool) -> Result<Value> {
    let host = client.iaas_host();
    let mut body = json!({ "vnicId": vnic_id, "displayName": "oci-pilot-secondary" });
    if let Some(ip) = ip.filter(|s| !s.trim().is_empty()) {
        body["ipAddress"] = json!(ip.trim());
    }
    let p = client.post(&host, "/20160918/privateIps", Some(&body)).await?;
    let mut res = json!({ "private_ip": s(&p, "ipAddress"), "private_ip_id": s(&p, "id") });
    if with_public {
        let pubip = client
            .post(
                &host,
                "/20160918/publicIps",
                Some(&json!({ "compartmentId": client.compartment_id(), "lifetime": "EPHEMERAL", "privateIpId": s(&p, "id") })),
            )
            .await?;
        res["public_ip"] = json!(s(&pubip, "ipAddress"));
    }
    Ok(res)
}

pub async fn delete_private_ip(client: &OciClient, private_ip_id: &str) -> Result<()> {
    let p = client.get(&client.iaas_host(), &format!("/20160918/privateIps/{}", private_ip_id)).await?;
    anyhow::ensure!(!p.get("isPrimary").and_then(Value::as_bool).unwrap_or(false), "主私有 IP 不能删除");
    client.delete(&client.iaas_host(), &format!("/20160918/privateIps/{}", private_ip_id)).await?;
    Ok(())
}

/// Give a private IP (secondary) a fresh ephemeral public IP, or remove its public IP.
pub async fn set_ephemeral_public(client: &OciClient, private_ip_id: &str, on: bool) -> Result<Value> {
    let host = client.iaas_host();
    if let Some(existing) = public_ip_of(client, private_ip_id).await {
        if on {
            return Ok(json!({ "public_ip": s(&existing, "ipAddress"), "existing": true }));
        }
        anyhow::ensure!(s(&existing, "lifetime") == "EPHEMERAL", "这是保留 IP，请到「保留公网 IP」页面解绑");
        client.delete(&host, &format!("/20160918/publicIps/{}", s(&existing, "id"))).await?;
        return Ok(json!({ "removed": true }));
    }
    if !on {
        return Ok(json!({ "removed": false }));
    }
    let v = client
        .post(
            &host,
            "/20160918/publicIps",
            Some(&json!({ "compartmentId": client.compartment_id(), "lifetime": "EPHEMERAL", "privateIpId": private_ip_id })),
        )
        .await?;
    Ok(json!({ "public_ip": s(&v, "ipAddress") }))
}

pub async fn add_ipv6(client: &OciClient, vnic_id: &str) -> Result<Value> {
    let v = client.post(&client.iaas_host(), "/20160918/ipv6", Some(&json!({ "vnicId": vnic_id }))).await?;
    Ok(json!({ "id": s(&v, "id"), "ip_address": s(&v, "ipAddress") }))
}

pub async fn delete_ipv6(client: &OciClient, id: &str) -> Result<()> {
    client.delete(&client.iaas_host(), &format!("/20160918/ipv6/{}", id)).await?;
    Ok(())
}

pub async fn set_vnic_nsgs(client: &OciClient, vnic_id: &str, nsg_ids: &[String]) -> Result<Value> {
    client.put(&client.iaas_host(), &format!("/20160918/vnics/{}", vnic_id), &json!({ "nsgIds": nsg_ids })).await
}

// ---------------------------------------------------------------- NSG

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NsgInfo {
    pub id: String,
    pub display_name: String,
    pub vcn_id: String,
    pub vcn_name: String,
    pub lifecycle_state: String,
    pub time_created: String,
    pub region: String,
    /// Security-list style rules, each carrying its NSG rule `id`.
    pub ingress_rules: Vec<Value>,
    pub egress_rules: Vec<Value>,
    pub vnic_count: usize,
}

/// NSG rule -> security-list shaped rule (+ id), so the same editor can be used.
fn to_sl_shape(r: &Value) -> Value {
    let mut o = serde_json::Map::new();
    for k in ["id", "protocol", "description", "isStateless", "tcpOptions", "udpOptions", "icmpOptions"] {
        if let Some(v) = r.get(k).filter(|v| !v.is_null()) {
            o.insert(k.into(), v.clone());
        }
    }
    if s(r, "direction") == "INGRESS" {
        o.insert("source".into(), json!(s(r, "source")));
    } else {
        o.insert("destination".into(), json!(s(r, "destination")));
    }
    Value::Object(o)
}

fn to_nsg_rule(r: &Value, ingress: bool) -> Value {
    let mut o = r.as_object().cloned().unwrap_or_default();
    o.remove("id");
    o.insert("direction".into(), json!(if ingress { "INGRESS" } else { "EGRESS" }));
    if ingress {
        o.insert("sourceType".into(), json!("CIDR_BLOCK"));
    } else {
        o.insert("destinationType".into(), json!("CIDR_BLOCK"));
    }
    o.entry("isStateless").or_insert(json!(false));
    Value::Object(o)
}

pub async fn list_nsgs(client: &OciClient) -> Result<Vec<NsgInfo>> {
    let host = client.iaas_host();
    let comp = client.compartment_id();
    let (p1, p2) = (format!("/20160918/networkSecurityGroups?compartmentId={}", comp), format!("/20160918/vcns?compartmentId={}", comp));
    let (nsgs, vcns) = tokio::join!(client.get_all(&host, &p1, 5), client.get_all(&host, &p2, 5));
    let vcns = vcns.unwrap_or_default();
    let mut out = Vec::new();
    for n in nsgs? {
        if s(&n, "lifecycleState") == "TERMINATED" {
            continue;
        }
        let id = s(&n, "id");
        let (p1, p2) = (format!("/20160918/networkSecurityGroups/{}/securityRules", id), format!("/20160918/networkSecurityGroups/{}/vnics", id));
        let (rules, vnics) = tokio::join!(client.get_all(&host, &p1, 5), client.get_all(&host, &p2, 5));
        let rules = rules.unwrap_or_default();
        let vcn_id = s(&n, "vcnId");
        out.push(NsgInfo {
            display_name: s(&n, "displayName"),
            vcn_name: vcns.iter().find(|v| s(v, "id") == vcn_id).map(|v| s(v, "displayName")).unwrap_or_default(),
            vcn_id,
            lifecycle_state: s(&n, "lifecycleState"),
            time_created: s(&n, "timeCreated"),
            region: client.region.clone(),
            ingress_rules: rules.iter().filter(|r| s(r, "direction") == "INGRESS").map(to_sl_shape).collect(),
            egress_rules: rules.iter().filter(|r| s(r, "direction") == "EGRESS").map(to_sl_shape).collect(),
            vnic_count: vnics.map(|v| v.len()).unwrap_or(0),
            id,
        });
    }
    out.sort_by(|a, b| a.display_name.cmp(&b.display_name));
    Ok(out)
}

pub async fn create_nsg(client: &OciClient, vcn_id: &str, name: &str) -> Result<Value> {
    client
        .post(
            &client.iaas_host(),
            "/20160918/networkSecurityGroups",
            Some(&json!({ "compartmentId": client.compartment_id(), "vcnId": vcn_id, "displayName": name })),
        )
        .await
}

pub async fn delete_nsg(client: &OciClient, id: &str) -> Result<()> {
    client.delete(&client.iaas_host(), &format!("/20160918/networkSecurityGroups/{}", id)).await?;
    Ok(())
}

/// Replace NSG rules: rules carrying an existing `id` are kept, the rest are added,
/// existing rules not present any more are removed.
pub async fn replace_nsg_rules(client: &OciClient, id: &str, ingress: &[Value], egress: &[Value]) -> Result<Value> {
    let host = client.iaas_host();
    let existing = client.get_all(&host, &format!("/20160918/networkSecurityGroups/{}/securityRules", id), 5).await?;
    let keep: std::collections::HashSet<String> = ingress
        .iter()
        .chain(egress.iter())
        .filter_map(|r| r.get("id").and_then(Value::as_str).map(String::from))
        .collect();
    let remove: Vec<String> = existing.iter().map(|r| s(r, "id")).filter(|i| !keep.contains(i)).collect();
    let add: Vec<Value> = ingress
        .iter()
        .filter(|r| r.get("id").is_none())
        .map(|r| to_nsg_rule(r, true))
        .chain(egress.iter().filter(|r| r.get("id").is_none()).map(|r| to_nsg_rule(r, false)))
        .collect();
    if !remove.is_empty() {
        client
            .post(
                &host,
                &format!("/20160918/networkSecurityGroups/{}/actions/removeSecurityRules", id),
                Some(&json!({ "securityRuleIds": remove })),
            )
            .await?;
    }
    for chunk in add.chunks(25) {
        client
            .post(
                &host,
                &format!("/20160918/networkSecurityGroups/{}/actions/addSecurityRules", id),
                Some(&json!({ "securityRules": chunk })),
            )
            .await
            .context("添加规则失败")?;
    }
    Ok(json!({ "added": add.len(), "removed": remove.len() }))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VcnInfo {
    pub id: String,
    pub display_name: String,
    pub cidr_block: String,
}

pub async fn list_vcns(client: &OciClient) -> Result<Vec<VcnInfo>> {
    let v = client.get_all(&client.iaas_host(), &format!("/20160918/vcns?compartmentId={}", client.compartment_id()), 5).await?;
    Ok(v.iter()
        .filter(|x| s(x, "lifecycleState") == "AVAILABLE")
        .map(|x| VcnInfo { id: s(x, "id"), display_name: s(x, "displayName"), cidr_block: s(x, "cidrBlock") })
        .collect())
}
