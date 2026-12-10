//! Reserved public IP pool and IP-to-instance binding.
use crate::oci::OciClient;
use anyhow::{Context, Result};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PublicIpInfo {
    pub id: String,
    pub ip_address: String,
    pub display_name: String,
    pub lifetime: String,
    pub lifecycle_state: String,
    pub private_ip_id: Option<String>,
    pub assigned_instance_id: Option<String>,
    pub assigned_instance_name: Option<String>,
    pub region: String,
    pub time_created: String,
}

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

pub async fn list_reserved(client: &OciClient) -> Result<Vec<PublicIpInfo>> {
    let host = client.iaas_host();
    let path = format!(
        "/20160918/publicIps?scope=REGION&compartmentId={}&lifetime=RESERVED",
        client.compartment_id()
    );
    let list = client.get(&host, &path).await?.as_array().cloned().unwrap_or_default();
    let mut out = Vec::new();
    for ip in list {
        let state = s(&ip, "lifecycleState");
        if state == "TERMINATED" {
            continue;
        }
        let private_ip_id = ip.get("privateIpId").and_then(Value::as_str).filter(|x| !x.is_empty()).map(String::from);
        let (mut inst_id, mut inst_name) = (None, None);
        if let Some(pid) = &private_ip_id {
            if let Ok(p) = client.get(&host, &format!("/20160918/privateIps/{}", pid)).await {
                if let Some(vnic) = p.get("vnicId").and_then(Value::as_str) {
                    let atts = client
                        .get(&host, &format!("/20160918/vnicAttachments?compartmentId={}&vnicId={}", client.compartment_id(), vnic))
                        .await
                        .ok();
                    inst_id = atts
                        .as_ref()
                        .and_then(|a| a.as_array()?.iter().find(|x| s(x, "lifecycleState") == "ATTACHED").cloned())
                        .map(|a| s(&a, "instanceId"));
                    if let Some(iid) = &inst_id {
                        inst_name = client
                            .get(&host, &format!("/20160918/instances/{}", iid))
                            .await
                            .ok()
                            .map(|i| s(&i, "displayName"));
                    }
                }
            }
        }
        out.push(PublicIpInfo {
            id: s(&ip, "id"),
            ip_address: s(&ip, "ipAddress"),
            display_name: s(&ip, "displayName"),
            lifetime: s(&ip, "lifetime"),
            lifecycle_state: state,
            private_ip_id,
            assigned_instance_id: inst_id,
            assigned_instance_name: inst_name,
            region: client.region.clone(),
            time_created: s(&ip, "timeCreated"),
        });
    }
    Ok(out)
}

pub async fn create_reserved(client: &OciClient, display_name: &str) -> Result<Value> {
    client
        .post(
            &client.iaas_host(),
            "/20160918/publicIps",
            Some(&json!({
                "compartmentId": client.compartment_id(),
                "lifetime": "RESERVED",
                "displayName": display_name,
            })),
        )
        .await
}

pub async fn delete_public_ip(client: &OciClient, id: &str) -> Result<Value> {
    client.delete(&client.iaas_host(), &format!("/20160918/publicIps/{}", id)).await
}

/// Primary private IP OCID of an instance's primary VNIC.
pub async fn primary_private_ip(client: &OciClient, instance_id: &str) -> Result<String> {
    let host = client.iaas_host();
    let atts = client
        .get(
            &host,
            &format!("/20160918/vnicAttachments?compartmentId={}&instanceId={}", client.compartment_id(), instance_id),
        )
        .await?;
    let vnic = atts
        .as_array()
        .and_then(|a| a.iter().find(|x| s(x, "lifecycleState") == "ATTACHED"))
        .map(|a| s(a, "vnicId"))
        .context("实例没有已挂载的网卡")?;
    let ips = client.get(&host, &format!("/20160918/privateIps?vnicId={}", vnic)).await?;
    ips.as_array()
        .and_then(|a| a.iter().find(|p| p.get("isPrimary").and_then(Value::as_bool) == Some(true)).or_else(|| a.first()))
        .map(|p| s(p, "id"))
        .context("网卡上没有主私有 IP")
}

/// Bind a reserved IP to an instance; an ephemeral IP already on it is released first.
pub async fn assign_reserved(client: &OciClient, public_ip_id: &str, instance_id: &str) -> Result<Value> {
    let host = client.iaas_host();
    let pid = primary_private_ip(client, instance_id).await?;
    let existing = client
        .request(Method::POST, &host, "/20160918/publicIps/actions/getByPrivateIpId", Some(&json!({ "privateIpId": pid })))
        .await?;
    if existing.ok {
        let cur_id = s(&existing.body, "id");
        if cur_id == public_ip_id {
            return Ok(existing.body);
        }
        if s(&existing.body, "lifetime") == "EPHEMERAL" {
            client.delete(&host, &format!("/20160918/publicIps/{}", cur_id)).await.context("释放原临时公网 IP 失败")?;
        } else {
            client
                .put(&host, &format!("/20160918/publicIps/{}", cur_id), &json!({ "privateIpId": "" }))
                .await
                .context("解绑原保留 IP 失败")?;
        }
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }
    client
        .put(&host, &format!("/20160918/publicIps/{}", public_ip_id), &json!({ "privateIpId": pid }))
        .await
}

/// Unbind a reserved IP; optionally give the instance a fresh ephemeral IP so it stays reachable.
pub async fn unassign_reserved(client: &OciClient, public_ip_id: &str, give_ephemeral: bool) -> Result<Value> {
    let host = client.iaas_host();
    let ip = client.get(&host, &format!("/20160918/publicIps/{}", public_ip_id)).await?;
    let prev_private = ip.get("privateIpId").and_then(Value::as_str).map(String::from);
    let res = client
        .put(&host, &format!("/20160918/publicIps/{}", public_ip_id), &json!({ "privateIpId": "" }))
        .await?;
    if give_ephemeral {
        if let Some(pid) = prev_private.filter(|p| !p.is_empty()) {
            tokio::time::sleep(std::time::Duration::from_secs(3)).await;
            let _ = client
                .post(
                    &host,
                    "/20160918/publicIps",
                    Some(&json!({ "compartmentId": client.compartment_id(), "lifetime": "EPHEMERAL", "privateIpId": pid })),
                )
                .await;
        }
    }
    Ok(res)
}

/// IPv4 CIDR membership, e.g. ("129.146.10.3", "129.146.0.0/16").
pub fn ipv4_in_cidr(ip: &str, cidr: &str) -> bool {
    let parse = |x: &str| x.trim().parse::<std::net::Ipv4Addr>().ok().map(u32::from);
    let (net, bits) = match cidr.trim().split_once('/') {
        Some((n, b)) => (n, b.parse::<u32>().unwrap_or(32)),
        None => (cidr.trim(), 32),
    };
    match (parse(ip), parse(net)) {
        (Some(a), Some(n)) if bits <= 32 => {
            let mask = if bits == 0 { 0 } else { u32::MAX << (32 - bits) };
            a & mask == n & mask
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn cidr() {
        assert!(super::ipv4_in_cidr("129.146.10.3", "129.146.0.0/16"));
        assert!(!super::ipv4_in_cidr("129.147.10.3", "129.146.0.0/16"));
        assert!(super::ipv4_in_cidr("1.2.3.4", "0.0.0.0/0"));
        assert!(super::ipv4_in_cidr("1.2.3.4", "1.2.3.4"));
    }
}
