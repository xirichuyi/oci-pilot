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
            region: client.account.region.clone(),
            time_created: inst
                .get("timeCreated")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string(),
            public_ip,
            private_ip,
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
