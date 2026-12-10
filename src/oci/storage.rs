use crate::oci::OciClient;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BootVolumeInfo {
    pub id: String,
    pub display_name: String,
    pub availability_domain: String,
    pub size_in_gbs: i64,
    pub vpus_per_gb: i64,
    pub lifecycle_state: String,
    pub is_orphaned: bool,
    pub time_created: String,
}

pub async fn list_boot_volumes(client: &OciClient) -> Result<Vec<BootVolumeInfo>> {
    let ads = crate::oci::identity::list_availability_domains(client).await?;
    let host = client.iaas_host();
    let comp = client.compartment_id();

    let mut attached_ids = HashSet::new();
    let mut results = Vec::new();

    for ad in ads {
        let att_path = format!(
            "/20160918/bootVolumeAttachments?availabilityDomain={}&compartmentId={}",
            ad, comp
        );
        if let Ok(atts) = client.get(&host, &att_path).await {
            for a in atts.as_array().cloned().unwrap_or_default() {
                if a.get("lifecycleState").and_then(Value::as_str) == Some("ATTACHED") {
                    if let Some(bv_id) = a.get("bootVolumeId").and_then(Value::as_str) {
                        attached_ids.insert(bv_id.to_string());
                    }
                }
            }
        }

        let vol_path = format!(
            "/20160918/bootVolumes?availabilityDomain={}&compartmentId={}",
            ad, comp
        );
        if let Ok(vols) = client.get(&host, &vol_path).await {
            for v in vols.as_array().cloned().unwrap_or_default() {
                let state = v
                    .get("lifecycleState")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                if state == "TERMINATED" {
                    continue;
                }
                let id = v
                    .get("id")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string();
                results.push(BootVolumeInfo {
                    is_orphaned: state == "AVAILABLE" && !attached_ids.contains(&id),
                    id,
                    display_name: v
                        .get("displayName")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                    availability_domain: ad.clone(),
                    size_in_gbs: v.get("sizeInGBs").and_then(Value::as_i64).unwrap_or(0),
                    vpus_per_gb: v.get("vpusPerGB").and_then(Value::as_i64).unwrap_or(10),
                    lifecycle_state: state,
                    time_created: v
                        .get("timeCreated")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_string(),
                });
            }
        }
    }

    Ok(results)
}

pub async fn resize_boot_volume(
    client: &OciClient,
    boot_volume_id: &str,
    size_in_gbs: i64,
    vpus_per_gb: Option<i64>,
) -> Result<Value> {
    let mut body = json!({ "sizeInGBs": size_in_gbs });
    if let Some(vpus) = vpus_per_gb {
        body["vpusPerGB"] = json!(vpus);
    }
    let path = format!("/20160918/bootVolumes/{}", boot_volume_id);
    client.put(&client.iaas_host(), &path, &body).await
}

pub async fn delete_boot_volume(client: &OciClient, boot_volume_id: &str) -> Result<Value> {
    let path = format!("/20160918/bootVolumes/{}", boot_volume_id);
    client.delete(&client.iaas_host(), &path).await
}

pub async fn create_boot_volume_backup(
    client: &OciClient,
    boot_volume_id: &str,
    display_name: &str,
) -> Result<Value> {
    let body = json!({
        "bootVolumeId": boot_volume_id,
        "displayName": display_name,
        "type": "INCREMENTAL"
    });
    client
        .post(&client.iaas_host(), "/20160918/bootVolumeBackups", Some(&body))
        .await
}
