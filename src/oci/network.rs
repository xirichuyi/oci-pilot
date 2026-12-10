use crate::oci::OciClient;
use anyhow::{Context, Result, bail};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubnetInfo {
    pub id: String,
    pub display_name: String,
    pub vcn_id: String,
    pub cidr_block: String,
    pub prohibit_public_ip: bool,
    pub security_list_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SecurityListInfo {
    pub id: String,
    pub display_name: String,
    pub vcn_id: String,
    pub ingress_count: usize,
    pub egress_count: usize,
    pub ingress_rules: Vec<Value>,
    pub egress_rules: Vec<Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChangeIpResult {
    pub instance_id: String,
    pub old_ip: Option<String>,
    pub new_ip: String,
    pub private_ip_id: String,
}

pub async fn list_subnets(client: &OciClient) -> Result<Vec<SubnetInfo>> {
    let path = format!(
        "/20160918/subnets?compartmentId={}",
        client.compartment_id()
    );
    let val = client.get(&client.iaas_host(), &path).await?;
    let list = val
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|s| SubnetInfo {
            id: s.get("id").and_then(Value::as_str).unwrap_or("").to_string(),
            display_name: s
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            vcn_id: s
                .get("vcnId")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            cidr_block: s
                .get("cidrBlock")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            prohibit_public_ip: s
                .get("prohibitPublicIpOnVnic")
                .and_then(Value::as_bool)
                .unwrap_or(false),
            security_list_ids: s
                .get("securityListIds")
                .and_then(Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(Value::as_str)
                        .map(String::from)
                        .collect()
                })
                .unwrap_or_default(),
        })
        .collect();
    Ok(list)
}

pub async fn list_security_lists(client: &OciClient) -> Result<Vec<SecurityListInfo>> {
    let path = format!(
        "/20160918/securityLists?compartmentId={}",
        client.compartment_id()
    );
    let val = client.get(&client.iaas_host(), &path).await?;
    let list = val
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|sl| {
            let ingress = sl
                .get("ingressSecurityRules")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let egress = sl
                .get("egressSecurityRules")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            SecurityListInfo {
                id: sl
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                display_name: sl
                    .get("displayName")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                vcn_id: sl
                    .get("vcnId")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                ingress_count: ingress.len(),
                egress_count: egress.len(),
                ingress_rules: ingress,
                egress_rules: egress,
            }
        })
        .collect();
    Ok(list)
}

/// One-click change public IP: delete current ephemeral public IP and allocate a fresh one.
pub async fn change_public_ip(client: &OciClient, instance_id: &str) -> Result<ChangeIpResult> {
    let host = client.iaas_host();
    let comp = client.compartment_id();

    let vnic_atts = client
        .get(
            &host,
            &format!(
                "/20160918/vnicAttachments?compartmentId={}&instanceId={}",
                comp, instance_id
            ),
        )
        .await?;
    let vnic_id = vnic_atts
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .find(|a| a.get("lifecycleState").and_then(Value::as_str) == Some("ATTACHED"))
        })
        .and_then(|a| a.get("vnicId").and_then(Value::as_str))
        .context("No attached VNIC found for this instance")?
        .to_string();

    let priv_ips = client
        .get(&host, &format!("/20160918/privateIps?vnicId={}", vnic_id))
        .await?;
    let priv_ip_id = priv_ips
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .find(|p| p.get("isPrimary").and_then(Value::as_bool) == Some(true))
                .or_else(|| arr.first())
        })
        .and_then(|p| p.get("id").and_then(Value::as_str))
        .context("No primary private IP found on VNIC")?
        .to_string();

    let mut old_ip = None;
    let lookup_body = json!({ "privateIpId": priv_ip_id });
    let existing = client
        .request(
            Method::POST,
            &host,
            "/20160918/publicIps/actions/getByPrivateIpId",
            Some(&lookup_body),
        )
        .await?;

    if existing.ok {
        old_ip = existing
            .body
            .get("ipAddress")
            .and_then(Value::as_str)
            .map(String::from);
        if let Some(pub_id) = existing.body.get("id").and_then(Value::as_str) {
            client
                .delete(&host, &format!("/20160918/publicIps/{}", pub_id))
                .await
                .context("Failed to release old public IP")?;
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        }
    }

    let create_body = json!({
        "compartmentId": comp,
        "lifetime": "EPHEMERAL",
        "privateIpId": priv_ip_id
    });
    let created = client
        .post(&host, "/20160918/publicIps", Some(&create_body))
        .await
        .context("Failed to allocate new ephemeral public IP")?;

    let new_ip = created
        .get("ipAddress")
        .and_then(Value::as_str)
        .context("New public IP missing in response")?
        .to_string();

    Ok(ChangeIpResult {
        instance_id: instance_id.to_string(),
        old_ip,
        new_ip,
        private_ip_id: priv_ip_id,
    })
}

/// One-click open all ingress and egress traffic (0.0.0.0/0, protocol = all) on a Security List.
pub async fn open_all_ports(client: &OciClient, security_list_id: &str) -> Result<Value> {
    let body = json!({
        "ingressSecurityRules": [
            {
                "protocol": "all",
                "source": "0.0.0.0/0",
                "sourceType": "CIDR_BLOCK",
                "isStateless": false,
                "description": "Allow all ingress (OCI Pilot)"
            }
        ],
        "egressSecurityRules": [
            {
                "protocol": "all",
                "destination": "0.0.0.0/0",
                "destinationType": "CIDR_BLOCK",
                "isStateless": false,
                "description": "Allow all egress (OCI Pilot)"
            }
        ]
    });
    let path = format!("/20160918/securityLists/{}", security_list_id);
    client.put(&client.iaas_host(), &path, &body).await
}

/// Append a single custom TCP/UDP ingress rule to a Security List.
pub async fn add_ingress_port(
    client: &OciClient,
    security_list_id: &str,
    protocol: &str,
    port_min: u16,
    port_max: u16,
    cidr: &str,
    description: &str,
) -> Result<Value> {
    let host = client.iaas_host();
    let path = format!("/20160918/securityLists/{}", security_list_id);
    let current = client.get(&host, &path).await?;

    let mut ingress = current
        .get("ingressSecurityRules")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let egress = current
        .get("egressSecurityRules")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    let (proto_num, opts_key) = match protocol.to_ascii_lowercase().as_str() {
        "tcp" | "6" => ("6", "tcpOptions"),
        "udp" | "17" => ("17", "udpOptions"),
        other => bail!("Unsupported protocol '{}', use tcp or udp", other),
    };

    let mut rule = json!({
        "protocol": proto_num,
        "source": cidr,
        "sourceType": "CIDR_BLOCK",
        "isStateless": false,
        "description": description
    });
    rule[opts_key] = json!({
        "destinationPortRange": {
            "min": port_min,
            "max": port_max
        }
    });
    ingress.push(rule);

    let body = json!({
        "ingressSecurityRules": ingress,
        "egressSecurityRules": egress
    });
    client.put(&host, &path, &body).await
}

/// One-click initialize a default VCN + Internet Gateway + Route Table + Public Subnet.
pub async fn init_default_network(client: &OciClient) -> Result<Value> {
    let host = client.iaas_host();
    let comp = client.compartment_id();

    let vcn = client
        .post(
            &host,
            "/20160918/vcns",
            Some(&json!({
                "cidrBlock": "10.0.0.0/16",
                "compartmentId": comp,
                "displayName": "oci-pilot-vcn"
            })),
        )
        .await?;
    let vcn_id = vcn["id"].as_str().context("missing vcn id")?.to_string();
    let rt_id = vcn["defaultRouteTableId"]
        .as_str()
        .context("missing defaultRouteTableId")?
        .to_string();
    let sl_id = vcn["defaultSecurityListId"]
        .as_str()
        .context("missing defaultSecurityListId")?
        .to_string();

    let igw = client
        .post(
            &host,
            "/20160918/internetGateways",
            Some(&json!({
                "compartmentId": comp,
                "vcnId": vcn_id,
                "displayName": "oci-pilot-igw",
                "isEnabled": true
            })),
        )
        .await?;
    let igw_id = igw["id"].as_str().context("missing igw id")?.to_string();

    client
        .put(
            &host,
            &format!("/20160918/routeTables/{}", rt_id),
            &json!({
                "routeRules": [{
                    "destination": "0.0.0.0/0",
                    "destinationType": "CIDR_BLOCK",
                    "networkEntityId": igw_id
                }]
            }),
        )
        .await?;

    open_all_ports(client, &sl_id).await?;

    let subnet = client
        .post(
            &host,
            "/20160918/subnets",
            Some(&json!({
                "compartmentId": comp,
                "vcnId": vcn_id,
                "cidrBlock": "10.0.0.0/24",
                "displayName": "oci-pilot-public-subnet",
                "routeTableId": rt_id,
                "securityListIds": [sl_id],
                "prohibitPublicIpOnVnic": false
            })),
        )
        .await?;

    Ok(json!({
        "vcnId": vcn_id,
        "internetGatewayId": igw_id,
        "securityListId": sl_id,
        "subnetId": subnet["id"]
    }))
}
