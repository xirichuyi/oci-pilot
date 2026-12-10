use crate::oci::{OciClient, OciResponse};
use anyhow::Result;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceInfo {
    pub id: String,
    pub display_name: String,
    pub lifecycle_state: String,
    pub shape: String,
    pub ocpus: f64,
    pub memory_in_gbs: f64,
    pub availability_domain: String,
    pub region: String,
    pub time_created: String,
    pub public_ip: Option<String>,
    pub private_ip: Option<String>,
    pub ipv6: Option<String>,
    pub vnic_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImageInfo {
    pub id: String,
    pub display_name: String,
    pub operating_system: String,
    pub operating_system_version: String,
}

pub async fn list_instances_raw(client: &OciClient) -> Result<Vec<Value>> {
    let path = format!(
        "/20160918/instances?compartmentId={}",
        client.compartment_id()
    );
    let val = client.get(&client.iaas_host(), &path).await?;
    Ok(val.as_array().cloned().unwrap_or_default())
}

pub async fn list_instances_enriched(client: &OciClient) -> Result<Vec<InstanceInfo>> {
    let raw = list_instances_raw(client).await?;
    let host = client.iaas_host();
    let comp = client.compartment_id();

    let vnic_atts_val = client
        .get(
            &host,
            &format!("/20160918/vnicAttachments?compartmentId={}", comp),
        )
        .await
        .unwrap_or_else(|_| Value::Array(vec![]));
    let vnic_atts = vnic_atts_val.as_array().cloned().unwrap_or_default();

    let mut out = Vec::new();
    for inst in raw {
        let state = inst
            .get("lifecycleState")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();
        if state == "TERMINATED" {
            continue;
        }
        let id = inst
            .get("id")
            .and_then(Value::as_str)
            .unwrap_or("")
            .to_string();

        let vnic_id = vnic_atts
            .iter()
            .find(|a| {
                a.get("instanceId").and_then(Value::as_str) == Some(id.as_str())
                    && a.get("lifecycleState").and_then(Value::as_str) == Some("ATTACHED")
            })
            .and_then(|a| a.get("vnicId").and_then(Value::as_str))
            .map(String::from);

        let mut public_ip = None;
        let mut private_ip = None;
        let mut ipv6 = None;
        if let Some(ref vid) = vnic_id {
            if let Ok(vnic) = client.get(&host, &format!("/20160918/vnics/{}", vid)).await {
                public_ip = vnic
                    .get("publicIp")
                    .and_then(Value::as_str)
                    .map(String::from);
                private_ip = vnic
                    .get("privateIp")
                    .and_then(Value::as_str)
                    .map(String::from);
            }
            if let Ok(v6s) = client.get(&host, &format!("/20160918/ipv6?vnicId={}", vid)).await {
                ipv6 = v6s
                    .as_array()
                    .and_then(|a| a.first())
                    .and_then(|v| v.get("ipAddress"))
                    .and_then(Value::as_str)
                    .map(String::from);
            }
        }

        let sc = inst.get("shapeConfig");
        out.push(InstanceInfo {
            id,
            display_name: inst
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or("unnamed")
                .to_string(),
            lifecycle_state: state,
            shape: inst
                .get("shape")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            ocpus: sc
                .and_then(|s| s.get("ocpus"))
                .and_then(Value::as_f64)
                .unwrap_or(1.0),
            memory_in_gbs: sc
                .and_then(|s| s.get("memoryInGBs"))
                .and_then(Value::as_f64)
                .unwrap_or(1.0),
            availability_domain: inst
                .get("availabilityDomain")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            region: client.region.clone(),
            time_created: inst
                .get("timeCreated")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            public_ip,
            private_ip,
            ipv6,
            vnic_id,
        });
    }

    Ok(out)
}

pub async fn instance_action(client: &OciClient, instance_id: &str, action: &str) -> Result<Value> {
    let valid = ["START", "STOP", "SOFTSTOP", "RESET", "SOFTRESET"];
    let act = action.to_ascii_uppercase();
    anyhow::ensure!(
        valid.contains(&act.as_str()),
        "Invalid action '{}', expected one of {:?}",
        act,
        valid
    );
    let path = format!("/20160918/instances/{}?action={}", instance_id, act);
    client.post(&client.iaas_host(), &path, None).await
}

pub async fn resize_instance(
    client: &OciClient,
    instance_id: &str,
    ocpus: f64,
    memory_in_gbs: f64,
    display_name: Option<String>,
) -> Result<Value> {
    let mut body = json!({
        "shapeConfig": {
            "ocpus": ocpus,
            "memoryInGBs": memory_in_gbs
        }
    });
    if let Some(name) = display_name.filter(|s| !s.trim().is_empty()) {
        body["displayName"] = Value::String(name);
    }
    let path = format!("/20160918/instances/{}", instance_id);
    client.put(&client.iaas_host(), &path, &body).await
}

pub async fn terminate_instance(
    client: &OciClient,
    instance_id: &str,
    preserve_boot_volume: bool,
) -> Result<Value> {
    let path = format!(
        "/20160918/instances/{}?preserveBootVolume={}",
        instance_id, preserve_boot_volume
    );
    client.delete(&client.iaas_host(), &path).await
}

pub async fn list_images(
    client: &OciClient,
    shape: &str,
    os_filter: Option<&str>,
) -> Result<Vec<ImageInfo>> {
    let mut path = format!(
        "/20160918/images?compartmentId={}&shape={}&sortBy=TIMECREATED&sortOrder=DESC&limit=15",
        client.compartment_id(),
        shape
    );
    if let Some(os) = os_filter.filter(|s| !s.trim().is_empty()) {
        let encoded = os.replace(' ', "%20");
        path.push_str(&format!("&operatingSystem={}", encoded));
    }
    let val = client.get(&client.iaas_host(), &path).await?;
    let imgs = val
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|v| ImageInfo {
            id: v
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            display_name: v
                .get("displayName")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            operating_system: v
                .get("operatingSystem")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            operating_system_version: v
                .get("operatingSystemVersion")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
        })
        .collect();
    Ok(imgs)
}

pub async fn launch_instance_raw(client: &OciClient, payload: &Value) -> Result<OciResponse> {
    client
        .request(
            Method::POST,
            &client.iaas_host(),
            "/20160918/instances",
            Some(payload),
        )
        .await
}

pub async fn create_console_connection(
    client: &OciClient,
    instance_id: &str,
    ssh_public_key: &str,
) -> Result<Value> {
    let body = json!({
        "instanceId": instance_id,
        "publicKey": ssh_public_key.trim()
    });
    client
        .post(
            &client.iaas_host(),
            "/20160918/instanceConsoleConnections",
            Some(&body),
        )
        .await
}

/// Reinstall OS while preserving the instance OCID and its public IP:
/// Creates a new boot volume from image -> stops instance -> swaps boot volume -> starts instance.
pub async fn reinstall_instance_os(
    client: OciClient,
    instance_id: String,
    image_id: String,
    boot_volume_gb: i64,
) -> Result<Value> {
    let host = client.iaas_host();
    let comp = client.compartment_id().to_string();

    let inst = client
        .get(&host, &format!("/20160918/instances/{}", instance_id))
        .await?;
    let ad = inst
        .get("availabilityDomain")
        .and_then(Value::as_str)
        .ok_or_else(|| anyhow::anyhow!("Missing availabilityDomain"))?
        .to_string();
    let disp = inst
        .get("displayName")
        .and_then(Value::as_str)
        .unwrap_or("instance")
        .to_string();

    // Create replacement boot volume from image
    let new_bv = client
        .post(
            &host,
            "/20160918/bootVolumes",
            Some(&json!({
                "availabilityDomain": ad,
                "compartmentId": comp,
                "displayName": format!("{}-reinstall", disp),
                "sizeInGBs": boot_volume_gb.max(50),
                "sourceDetails": {
                    "type": "image",
                    "id": image_id
                }
            })),
        )
        .await?;
    let new_bv_id = new_bv["id"]
        .as_str()
        .ok_or_else(|| anyhow::anyhow!("Missing new bootVolume id"))?
        .to_string();

    // Run stop -> detach -> attach -> start in background so HTTP request returns immediately
    let new_bv_clone = new_bv_id.clone();
    tokio::spawn(async move {
        let _ = instance_action(&client, &instance_id, "STOP").await;
        // Wait up to 3 minutes for STOPPED + new boot volume AVAILABLE
        for _ in 0..36 {
            tokio::time::sleep(std::time::Duration::from_secs(5)).await;
            let state = client
                .get(&host, &format!("/20160918/instances/{}", instance_id))
                .await
                .ok()
                .and_then(|v| v.get("lifecycleState").and_then(Value::as_str).map(String::from))
                .unwrap_or_default();
            let bv_state = client
                .get(&host, &format!("/20160918/bootVolumes/{}", new_bv_clone))
                .await
                .ok()
                .and_then(|v| v.get("lifecycleState").and_then(Value::as_str).map(String::from))
                .unwrap_or_default();
            if state == "STOPPED" && bv_state == "AVAILABLE" {
                break;
            }
        }

        // Detach existing boot volume attachment
        if let Ok(atts) = client
            .get(
                &host,
                &format!(
                    "/20160918/bootVolumeAttachments?availabilityDomain={}&compartmentId={}&instanceId={}",
                    ad, comp, instance_id
                ),
            )
            .await
        {
            if let Some(att_id) = atts
                .as_array()
                .and_then(|a| {
                    a.iter()
                        .find(|x| x.get("lifecycleState").and_then(Value::as_str) == Some("ATTACHED"))
                })
                .and_then(|x| x.get("id").and_then(Value::as_str))
            {
                let _ = client
                    .delete(&host, &format!("/20160918/bootVolumeAttachments/{}", att_id))
                    .await;
                tokio::time::sleep(std::time::Duration::from_secs(12)).await;
            }
        }

        // Attach new boot volume & start
        let _ = client
            .post(
                &host,
                "/20160918/bootVolumeAttachments",
                Some(&json!({
                    "bootVolumeId": new_bv_clone,
                    "instanceId": instance_id
                })),
            )
            .await;
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        let _ = instance_action(&client, &instance_id, "START").await;
    });

    Ok(json!({
        "status": "REINSTALLING",
        "newBootVolumeId": new_bv_id,
        "message": "已创建新系统引导卷，后台正在执行关机 → 更换引导卷 → 开机（保留原公网 IP）"
    }))
}

#[derive(Debug, Clone, Deserialize)]
pub struct CreateInstanceReq {
    pub display_name: String,
    pub availability_domain: String,
    pub shape: String,
    #[serde(default)]
    pub ocpus: Option<f64>,
    #[serde(default)]
    pub memory_in_gbs: Option<f64>,
    pub image_id: String,
    #[serde(default)]
    pub subnet_id: Option<String>,
    #[serde(default = "d_bv")]
    pub boot_volume_gb: i64,
    #[serde(default)]
    pub boot_volume_vpus_per_gb: Option<i64>,
    #[serde(default)]
    pub ssh_public_key: Option<String>,
    #[serde(default)]
    pub cloud_init_script: Option<String>,
    #[serde(default = "d_true")]
    pub assign_public_ip: bool,
}
fn d_bv() -> i64 {
    50
}
fn d_true() -> bool {
    true
}

/// Single launch attempt. On capacity errors the caller should suggest the grabber.
pub async fn create_instance(client: &OciClient, req: &CreateInstanceReq, default_ssh: Option<&str>) -> Result<Value> {
    use base64::Engine as _;
    let subnet_id = match req.subnet_id.clone().filter(|s| !s.trim().is_empty()) {
        Some(s) => s,
        None => crate::oci::network::list_subnets(client)
            .await?
            .into_iter()
            .find(|s| !s.prohibit_public_ip)
            .ok_or_else(|| anyhow::anyhow!("该区域没有公有子网，请先初始化网络"))?
            .id,
    };
    let mut metadata = serde_json::Map::new();
    if let Some(k) = req.ssh_public_key.as_deref().filter(|s| !s.trim().is_empty()).or(default_ssh) {
        metadata.insert("ssh_authorized_keys".into(), json!(k.trim()));
    }
    if let Some(sc) = req.cloud_init_script.as_deref().filter(|s| !s.trim().is_empty()) {
        metadata.insert("user_data".into(), json!(base64::engine::general_purpose::STANDARD.encode(sc.as_bytes())));
    }
    let mut source = json!({ "sourceType": "image", "imageId": req.image_id, "bootVolumeSizeInGBs": req.boot_volume_gb.max(47) });
    if let Some(v) = req.boot_volume_vpus_per_gb {
        source["bootVolumeVpusPerGB"] = json!(v);
    }
    let mut payload = json!({
        "availabilityDomain": req.availability_domain,
        "compartmentId": client.compartment_id(),
        "displayName": req.display_name,
        "shape": req.shape,
        "createVnicDetails": { "subnetId": subnet_id, "assignPublicIp": req.assign_public_ip },
        "sourceDetails": source,
        "metadata": metadata,
    });
    if req.shape.contains("Flex") {
        payload["shapeConfig"] = json!({ "ocpus": req.ocpus.unwrap_or(1.0), "memoryInGBs": req.memory_in_gbs.unwrap_or(6.0) });
    }
    let resp = launch_instance_raw(client, &payload).await?;
    if !resp.ok {
        let msg = resp.body.get("message").and_then(Value::as_str).unwrap_or("unknown error");
        let hint = if msg.to_ascii_lowercase().contains("capacity") { "（资源不足，建议改用抢机任务持续重试）" } else { "" };
        anyhow::bail!("创建失败 HTTP {}: {}{}", resp.status, msg, hint);
    }
    Ok(resp.body)
}

/// OS names available for a shape in this region (for the create wizard).
pub async fn list_operating_systems(client: &OciClient, shape: &str) -> Result<Vec<String>> {
    let path = format!(
        "/20160918/images?compartmentId={}&shape={}&sortBy=TIMECREATED&sortOrder=DESC&limit=200",
        client.compartment_id(),
        shape
    );
    let v = client.get(&client.iaas_host(), &path).await?;
    let mut os: Vec<String> = v
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .filter_map(|i| i.get("operatingSystem").and_then(Value::as_str).map(String::from))
        .collect();
    os.sort();
    os.dedup();
    Ok(os)
}
