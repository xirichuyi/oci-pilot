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
    pub tcp_reachable: bool,
    pub tcp_latency_ms: Option<u128>,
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

    // Wait briefly and probe TCP port 22 connectivity on the new public IP
    tokio::time::sleep(std::time::Duration::from_secs(2)).await;
    let (tcp_reachable, tcp_latency_ms) = tcp_probe(&new_ip, 22).await;

    Ok(ChangeIpResult {
        instance_id: instance_id.to_string(),
        old_ip,
        new_ip,
        private_ip_id: priv_ip_id,
        tcp_reachable,
        tcp_latency_ms,
    })
}

pub async fn tcp_probe(ip: &str, port: u16) -> (bool, Option<u128>) {
    let addr = format!("{}:{}", ip, port);
    let start = std::time::Instant::now();
    match tokio::time::timeout(
        std::time::Duration::from_secs(4),
        tokio::net::TcpStream::connect(&addr),
    )
    .await
    {
        Ok(Ok(_)) => (true, Some(start.elapsed().as_millis())),
        _ => (false, None),
    }
}

/// One-click enable IPv6 on VCN + Subnet + RouteTable + SecurityList and assign a public IPv6 to an instance VNIC.
pub async fn enable_ipv6_for_instance(client: &OciClient, instance_id: &str) -> Result<Value> {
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
    let att = vnic_atts
        .as_array()
        .and_then(|arr| {
            arr.iter()
                .find(|a| a.get("lifecycleState").and_then(Value::as_str) == Some("ATTACHED"))
        })
        .context("No attached VNIC found")?;
    let vnic_id = att["vnicId"].as_str().context("missing vnicId")?.to_string();
    let subnet_id = att["subnetId"]
        .as_str()
        .context("missing subnetId")?
        .to_string();

    // Check if VNIC already has an IPv6
    if let Ok(existing_v6) = client
        .get(&host, &format!("/20160918/ipv6s?vnicId={}", vnic_id))
        .await
    {
        if let Some(ip) = existing_v6
            .as_array()
            .and_then(|a| a.first())
            .and_then(|v| v.get("ipAddress"))
            .and_then(Value::as_str)
        {
            return Ok(json!({ "ipv6": ip, "alreadyEnabled": true }));
        }
    }

    // 1. Fetch Subnet & VCN
    let subnet = client
        .get(&host, &format!("/20160918/subnets/{}", subnet_id))
        .await?;
    let vcn_id = subnet["vcnId"].as_str().context("missing vcnId")?.to_string();
    let mut vcn = client
        .get(&host, &format!("/20160918/vcns/{}", vcn_id))
        .await?;

    // 2. Ensure VCN has an IPv6 /56 CIDR
    let mut vcn_v6 = vcn
        .get("ipv6CidrBlocks")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
        .map(String::from);

    if vcn_v6.is_none() {
        let _ = client
            .post(
                &host,
                &format!("/20160918/vcns/{}/actions/addIpv6Cidr", vcn_id),
                Some(&json!({ "isOracleGuaAllocationEnabled": true })),
            )
            .await?;
        for _ in 0..8 {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            vcn = client
                .get(&host, &format!("/20160918/vcns/{}", vcn_id))
                .await?;
            vcn_v6 = vcn
                .get("ipv6CidrBlocks")
                .and_then(Value::as_array)
                .and_then(|a| a.first())
                .and_then(Value::as_str)
                .map(String::from);
            if vcn_v6.is_some()
                && vcn.get("lifecycleState").and_then(Value::as_str) == Some("AVAILABLE")
            {
                break;
            }
        }
    }

    let vcn_cidr = vcn_v6.context("Failed to obtain IPv6 CIDR on VCN")?;

    // 3. Ensure Subnet has an IPv6 /64 CIDR
    let sub_has_v6 = subnet
        .get("ipv6CidrBlocks")
        .and_then(Value::as_array)
        .map(|a| !a.is_empty())
        .unwrap_or(false);
    if !sub_has_v6 {
        let sub_cidr = vcn_cidr.replace("/56", "/64");
        let add_sub = client
            .post(
                &host,
                &format!("/20160918/subnets/{}/actions/addIpv6Cidr", subnet_id),
                Some(&json!({ "ipv6CidrBlock": sub_cidr })),
            )
            .await;
        if add_sub.is_err() {
            let _ = client
                .put(
                    &host,
                    &format!("/20160918/subnets/{}", subnet_id),
                    &json!({ "ipv6CidrBlock": sub_cidr }),
                )
                .await?;
        }
        tokio::time::sleep(std::time::Duration::from_secs(3)).await;
    }

    // 4. Add ::/0 -> IGW route rule if missing
    if let Some(rt_id) = subnet.get("routeTableId").and_then(Value::as_str) {
        if let Ok(rt) = client
            .get(&host, &format!("/20160918/routeTables/{}", rt_id))
            .await
        {
            let mut rules = rt
                .get("routeRules")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let has_v6_route = rules
                .iter()
                .any(|r| r.get("destination").and_then(Value::as_str) == Some("::/0"));
            if !has_v6_route {
                let igw_id = rules
                    .iter()
                    .find(|r| r.get("destination").and_then(Value::as_str) == Some("0.0.0.0/0"))
                    .and_then(|r| r.get("networkEntityId").and_then(Value::as_str))
                    .map(String::from);
                if let Some(igw) = igw_id {
                    rules.push(json!({
                        "destination": "::/0",
                        "destinationType": "CIDR_BLOCK",
                        "networkEntityId": igw
                    }));
                    let _ = client
                        .put(
                            &host,
                            &format!("/20160918/routeTables/{}", rt_id),
                            &json!({ "routeRules": rules }),
                        )
                        .await;
                }
            }
        }
    }

    // 5. Add ::/0 allow rule on subnet's first security list if missing
    if let Some(sl_id) = subnet
        .get("securityListIds")
        .and_then(Value::as_array)
        .and_then(|a| a.first())
        .and_then(Value::as_str)
    {
        if let Ok(sl) = client
            .get(&host, &format!("/20160918/securityLists/{}", sl_id))
            .await
        {
            let mut ingress = sl
                .get("ingressSecurityRules")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            let mut egress = sl
                .get("egressSecurityRules")
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
            if !ingress.iter().any(|r| r.get("source").and_then(Value::as_str) == Some("::/0")) {
                ingress.push(json!({
                    "protocol": "all",
                    "source": "::/0",
                    "sourceType": "CIDR_BLOCK",
                    "isStateless": false,
                    "description": "Allow all IPv6 ingress (OCI Pilot)"
                }));
            }
            if !egress.iter().any(|r| r.get("destination").and_then(Value::as_str) == Some("::/0")) {
                egress.push(json!({
                    "protocol": "all",
                    "destination": "::/0",
                    "destinationType": "CIDR_BLOCK",
                    "isStateless": false,
                    "description": "Allow all IPv6 egress (OCI Pilot)"
                }));
            }
            let _ = client
                .put(
                    &host,
                    &format!("/20160918/securityLists/{}", sl_id),
                    &json!({ "ingressSecurityRules": ingress, "egressSecurityRules": egress }),
                )
                .await;
        }
    }

    // 6. Allocate IPv6 address on the VNIC
    let created = client
        .post(&host, "/20160918/ipv6s", Some(&json!({ "vnicId": vnic_id })))
        .await
        .context("Failed to assign IPv6 address to VNIC")?;

    Ok(json!({
        "ipv6": created["ipAddress"],
        "alreadyEnabled": false
    }))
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
