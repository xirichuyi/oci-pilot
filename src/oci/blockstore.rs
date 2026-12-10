//! Block volumes, volume attachments, backups (boot + block) and custom images.
use crate::oci::{OciClient, compute};
use anyhow::{Context, Result, bail};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlockVolumeInfo {
    pub id: String,
    pub display_name: String,
    pub availability_domain: String,
    pub size_in_gbs: i64,
    pub vpus_per_gb: i64,
    pub lifecycle_state: String,
    pub time_created: String,
    pub region: String,
    pub attachment_id: Option<String>,
    pub attachment_state: Option<String>,
    pub attached_instance_id: Option<String>,
    pub attached_instance_name: Option<String>,
    pub device: Option<String>,
    pub attachment_type: Option<String>,
}

async fn instance_names(client: &OciClient) -> HashMap<String, String> {
    compute::list_instances_raw(client)
        .await
        .unwrap_or_default()
        .iter()
        .map(|i| (s(i, "id"), s(i, "displayName")))
        .collect()
}

pub async fn list_block_volumes(client: &OciClient) -> Result<Vec<BlockVolumeInfo>> {
    let host = client.iaas_host();
    let comp = client.compartment_id();
    let p_vols = format!("/20160918/volumes?compartmentId={}", comp);
    let p_atts = format!("/20160918/volumeAttachments?compartmentId={}", comp);
    let (vols, atts, names) = tokio::join!(
        client.get_all(&host, &p_vols, 10),
        client.get_all(&host, &p_atts, 10),
        instance_names(client)
    );
    let atts: Vec<Value> = atts
        .unwrap_or_default()
        .into_iter()
        .filter(|a| !matches!(a.get("lifecycleState").and_then(Value::as_str), Some("DETACHED")))
        .collect();
    let mut out = Vec::new();
    for v in vols? {
        let state = s(&v, "lifecycleState");
        if state == "TERMINATED" {
            continue;
        }
        let id = s(&v, "id");
        let att = atts.iter().find(|a| s(a, "volumeId") == id);
        out.push(BlockVolumeInfo {
            display_name: s(&v, "displayName"),
            availability_domain: s(&v, "availabilityDomain"),
            size_in_gbs: v.get("sizeInGBs").and_then(Value::as_i64).unwrap_or(0),
            vpus_per_gb: v.get("vpusPerGB").and_then(Value::as_i64).unwrap_or(10),
            lifecycle_state: state,
            time_created: s(&v, "timeCreated"),
            region: client.region.clone(),
            attachment_id: att.map(|a| s(a, "id")),
            attachment_state: att.map(|a| s(a, "lifecycleState")),
            attached_instance_id: att.map(|a| s(a, "instanceId")),
            attached_instance_name: att.and_then(|a| names.get(&s(a, "instanceId")).cloned()),
            device: att.and_then(|a| a.get("device").and_then(Value::as_str).map(String::from)),
            attachment_type: att.map(|a| s(a, "attachmentType")),
            id,
        });
    }
    out.sort_by(|a, b| b.time_created.cmp(&a.time_created));
    Ok(out)
}

pub async fn create_block_volume(client: &OciClient, ad: &str, name: &str, size_gb: i64, vpus: i64, source_backup_id: Option<&str>) -> Result<Value> {
    let mut body = json!({
        "availabilityDomain": ad,
        "compartmentId": client.compartment_id(),
        "displayName": name,
        "sizeInGBs": size_gb,
        "vpusPerGB": vpus,
    });
    if let Some(b) = source_backup_id {
        body["sourceDetails"] = json!({ "type": "volumeBackup", "id": b });
    }
    client.post(&client.iaas_host(), "/20160918/volumes", Some(&body)).await
}

pub async fn update_block_volume(client: &OciClient, id: &str, name: Option<&str>, size_gb: Option<i64>, vpus: Option<i64>) -> Result<Value> {
    let mut body = json!({});
    if let Some(n) = name {
        body["displayName"] = json!(n);
    }
    if let Some(g) = size_gb {
        body["sizeInGBs"] = json!(g);
    }
    if let Some(v) = vpus {
        body["vpusPerGB"] = json!(v);
    }
    client.put(&client.iaas_host(), &format!("/20160918/volumes/{}", id), &body).await
}

pub async fn delete_block_volume(client: &OciClient, id: &str) -> Result<Value> {
    client.delete(&client.iaas_host(), &format!("/20160918/volumes/{}", id)).await
}

/// Attach a block volume — or a *boot* volume as a data disk (rescue mode) — paravirtualized.
pub async fn attach_volume(client: &OciClient, instance_id: &str, volume_id: &str, read_only: bool) -> Result<Value> {
    let body = json!({
        "type": "paravirtualized",
        "instanceId": instance_id,
        "volumeId": volume_id,
        "isReadOnly": read_only,
        "displayName": "oci-pilot",
    });
    client.post(&client.iaas_host(), "/20160918/volumeAttachments", Some(&body)).await
}

pub async fn detach_volume(client: &OciClient, attachment_id: &str) -> Result<Value> {
    client.delete(&client.iaas_host(), &format!("/20160918/volumeAttachments/{}", attachment_id)).await
}

pub async fn get_volume_attachment(client: &OciClient, attachment_id: &str) -> Result<Value> {
    client.get(&client.iaas_host(), &format!("/20160918/volumeAttachments/{}", attachment_id)).await
}

// ---------------------------------------------------------------- backups

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackupInfo {
    pub id: String,
    /// "boot" | "block"
    pub kind: String,
    pub display_name: String,
    pub source_id: String,
    pub size_in_gbs: f64,
    pub unique_size_in_gbs: f64,
    pub lifecycle_state: String,
    pub backup_type: String,
    pub source_type: String,
    pub time_created: String,
    pub region: String,
}

fn backup_from(v: &Value, kind: &str, region: &str) -> BackupInfo {
    BackupInfo {
        id: s(v, "id"),
        kind: kind.into(),
        display_name: s(v, "displayName"),
        source_id: if kind == "boot" { s(v, "bootVolumeId") } else { s(v, "volumeId") },
        size_in_gbs: v.get("sizeInGBs").and_then(Value::as_f64).unwrap_or(0.0),
        unique_size_in_gbs: v.get("uniqueSizeInGBs").and_then(Value::as_f64).unwrap_or(0.0),
        lifecycle_state: s(v, "lifecycleState"),
        backup_type: s(v, "type"),
        source_type: s(v, "sourceType"),
        time_created: s(v, "timeCreated"),
        region: region.into(),
    }
}

pub async fn list_backups(client: &OciClient) -> Result<Vec<BackupInfo>> {
    let host = client.iaas_host();
    let comp = client.compartment_id();
    let p_boot = format!("/20160918/bootVolumeBackups?compartmentId={}", comp);
    let p_block = format!("/20160918/volumeBackups?compartmentId={}", comp);
    let (boot, block) = tokio::join!(client.get_all(&host, &p_boot, 10), client.get_all(&host, &p_block, 10));
    let mut out: Vec<BackupInfo> = boot?
        .iter()
        .map(|v| backup_from(v, "boot", &client.region))
        .chain(block?.iter().map(|v| backup_from(v, "block", &client.region)))
        .filter(|b| b.lifecycle_state != "TERMINATED")
        .collect();
    out.sort_by(|a, b| b.time_created.cmp(&a.time_created));
    Ok(out)
}

pub async fn create_backup(client: &OciClient, kind: &str, volume_id: &str, name: &str, full: bool) -> Result<Value> {
    let ty = if full { "FULL" } else { "INCREMENTAL" };
    let (path, body) = match kind {
        "boot" => ("/20160918/bootVolumeBackups", json!({ "bootVolumeId": volume_id, "displayName": name, "type": ty })),
        "block" => ("/20160918/volumeBackups", json!({ "volumeId": volume_id, "displayName": name, "type": ty })),
        _ => bail!("未知卷类型 {}", kind),
    };
    client.post(&client.iaas_host(), path, Some(&body)).await
}

pub async fn delete_backup(client: &OciClient, kind: &str, id: &str) -> Result<Value> {
    let path = match kind {
        "boot" => format!("/20160918/bootVolumeBackups/{}", id),
        _ => format!("/20160918/volumeBackups/{}", id),
    };
    client.delete(&client.iaas_host(), &path).await
}

/// Restore a backup into a new (unattached) volume in the given AD.
pub async fn restore_backup(client: &OciClient, kind: &str, id: &str, ad: &str, name: &str) -> Result<Value> {
    if kind == "boot" {
        let body = json!({
            "availabilityDomain": ad,
            "compartmentId": client.compartment_id(),
            "displayName": name,
            "sourceDetails": { "type": "bootVolumeBackup", "id": id },
        });
        client.post(&client.iaas_host(), "/20160918/bootVolumes", Some(&body)).await
    } else {
        let body = json!({
            "availabilityDomain": ad,
            "compartmentId": client.compartment_id(),
            "displayName": name,
            "sourceDetails": { "type": "volumeBackup", "id": id },
        });
        client.post(&client.iaas_host(), "/20160918/volumes", Some(&body)).await
    }
}

// ---------------------------------------------------------------- custom images

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomImageInfo {
    pub id: String,
    pub display_name: String,
    pub operating_system: String,
    pub operating_system_version: String,
    pub size_in_mbs: i64,
    pub lifecycle_state: String,
    pub launch_mode: String,
    pub base_image_id: Option<String>,
    pub time_created: String,
    pub region: String,
}

pub async fn list_custom_images(client: &OciClient) -> Result<Vec<CustomImageInfo>> {
    let comp = client.compartment_id().to_string();
    let list = client
        .get_all(&client.iaas_host(), &format!("/20160918/images?compartmentId={}&sortBy=TIMECREATED&sortOrder=DESC", comp), 10)
        .await?;
    Ok(list
        .iter()
        // Platform images carry no compartment; ours do.
        .filter(|i| i.get("compartmentId").and_then(Value::as_str) == Some(comp.as_str()))
        .filter(|i| s(i, "lifecycleState") != "DELETED")
        .map(|i| CustomImageInfo {
            id: s(i, "id"),
            display_name: s(i, "displayName"),
            operating_system: s(i, "operatingSystem"),
            operating_system_version: s(i, "operatingSystemVersion"),
            size_in_mbs: i.get("sizeInMBs").and_then(Value::as_i64).unwrap_or(0),
            lifecycle_state: s(i, "lifecycleState"),
            launch_mode: s(i, "launchMode"),
            base_image_id: i.get("baseImageId").and_then(Value::as_str).map(String::from),
            time_created: s(i, "timeCreated"),
            region: client.region.clone(),
        })
        .collect())
}

pub async fn create_image_from_instance(client: &OciClient, instance_id: &str, name: &str) -> Result<Value> {
    let body = json!({ "compartmentId": client.compartment_id(), "instanceId": instance_id, "displayName": name });
    client.post(&client.iaas_host(), "/20160918/images", Some(&body)).await
}

pub async fn delete_image(client: &OciClient, id: &str) -> Result<Value> {
    client.delete(&client.iaas_host(), &format!("/20160918/images/{}", id)).await
}

pub async fn rename_image(client: &OciClient, id: &str, name: &str) -> Result<Value> {
    client.put(&client.iaas_host(), &format!("/20160918/images/{}", id), &json!({ "displayName": name })).await
}

// ---------------------------------------------------------------- boot volume attachments (rescue)

pub async fn boot_attachment_of(client: &OciClient, instance_id: &str, ad: &str) -> Result<Value> {
    let list = client
        .get(
            &client.iaas_host(),
            &format!(
                "/20160918/bootVolumeAttachments?availabilityDomain={}&compartmentId={}&instanceId={}",
                crate::oci::urlencode(ad),
                client.compartment_id(),
                instance_id
            ),
        )
        .await?;
    list.as_array()
        .and_then(|a| a.iter().find(|x| s(x, "lifecycleState") == "ATTACHED").cloned())
        .context("实例当前没有挂载引导卷")
}

pub async fn detach_boot_volume(client: &OciClient, attachment_id: &str) -> Result<Value> {
    client.delete(&client.iaas_host(), &format!("/20160918/bootVolumeAttachments/{}", attachment_id)).await
}

pub async fn attach_boot_volume(client: &OciClient, instance_id: &str, boot_volume_id: &str) -> Result<Value> {
    let body = json!({ "instanceId": instance_id, "bootVolumeId": boot_volume_id, "displayName": "oci-pilot" });
    client.post(&client.iaas_host(), "/20160918/bootVolumeAttachments", Some(&body)).await
}

pub async fn get_boot_attachment(client: &OciClient, id: &str) -> Result<Value> {
    client.get(&client.iaas_host(), &format!("/20160918/bootVolumeAttachments/{}", id)).await
}

pub async fn get_instance(client: &OciClient, id: &str) -> Result<Value> {
    client.get(&client.iaas_host(), &format!("/20160918/instances/{}", id)).await
}
