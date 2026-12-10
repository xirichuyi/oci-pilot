use crate::oci::OciClient;
use anyhow::Result;
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthReport {
    pub account_id: String,
    pub account_name: String,
    pub region: String,
    pub status: String, // "ALIVE" | "AUTH_FAILED" | "RATE_LIMITED" | "ERROR"
    pub http_status: u16,
    pub latency_ms: u128,
    pub availability_domains: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FreeTierAudit {
    pub arm_ocpus_used: f64,
    pub arm_ocpus_limit: f64,
    pub arm_memory_gb_used: f64,
    pub arm_memory_gb_limit: f64,
    pub amd_micro_used: usize,
    pub amd_micro_limit: usize,
    pub boot_volume_gb_used: i64,
    pub boot_volume_gb_limit: i64,
    pub orphaned_volumes_count: usize,
    pub total_instances: usize,
    pub running_instances: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountIdentity {
    pub tenancy_name: Option<String>,
    pub user_email: Option<String>,
    pub created_at: Option<String>,
}

/// Automatically query OCI Identity API for Tenancy Name, User Email/Name, and Tenancy/User Registration Time.
pub async fn fetch_account_identity(client: &OciClient) -> AccountIdentity {
    let host = client.identity_host();
    let tenancy_val = client
        .get(&host, &format!("/20160918/tenancies/{}", client.account.tenancy))
        .await
        .ok();
    let tenancy_name = tenancy_val
        .as_ref()
        .and_then(|v| v.get("name").and_then(Value::as_str).map(String::from));
    let tenancy_created = tenancy_val
        .as_ref()
        .and_then(|v| v.get("timeCreated").and_then(Value::as_str).map(String::from));

    let user_val = client
        .get(&host, &format!("/20160918/users/{}", client.account.user))
        .await
        .ok();
    let user_email = user_val.as_ref().and_then(|v| {
        v.get("email")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| v.get("name").and_then(Value::as_str))
            .map(String::from)
    });
    let user_created = user_val
        .as_ref()
        .and_then(|v| v.get("timeCreated").and_then(Value::as_str).map(String::from));

    AccountIdentity {
        tenancy_name,
        user_email,
        created_at: tenancy_created.or(user_created),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiKeyInfo {
    pub key_id: String,
    pub fingerprint: String,
    pub time_created: String,
    pub lifecycle_state: String,
    pub is_current: bool,
}

pub async fn list_api_keys(client: &OciClient) -> Result<Vec<ApiKeyInfo>> {
    let path = format!("/20160918/users/{}/apiKeys", client.account.user);
    let val = client.get(&client.home_identity_host(), &path).await?;
    let cur_fp = client.account.fingerprint.to_ascii_lowercase();
    let keys = val
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .map(|k| {
            let fp = k
                .get("fingerprint")
                .and_then(Value::as_str)
                .unwrap_or("")
                .to_string();
            ApiKeyInfo {
                is_current: fp.to_ascii_lowercase() == cur_fp,
                key_id: k.get("keyId").and_then(Value::as_str).unwrap_or("").to_string(),
                fingerprint: fp,
                time_created: k
                    .get("timeCreated")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
                lifecycle_state: k
                    .get("lifecycleState")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            }
        })
        .collect();
    Ok(keys)
}

pub async fn delete_api_key(client: &OciClient, fingerprint: &str) -> Result<Value> {
    let path = format!(
        "/20160918/users/{}/apiKeys/{}",
        client.account.user, fingerprint
    );
    client.delete(&client.home_identity_host(), &path).await
}

pub async fn list_availability_domains(client: &OciClient) -> Result<Vec<String>> {
    let path = format!(
        "/20160918/availabilityDomains?compartmentId={}",
        client.compartment_id()
    );
    let val = client.get(&client.identity_host(), &path).await?;
    let ads = val
        .as_array()
        .cloned()
        .unwrap_or_default()
        .into_iter()
        .filter_map(|v| v.get("name").and_then(Value::as_str).map(String::from))
        .collect();
    Ok(ads)
}

pub async fn health_check(client: &OciClient) -> HealthReport {
    let start = Instant::now();
    let path = format!(
        "/20160918/availabilityDomains?compartmentId={}",
        client.compartment_id()
    );
    match client
        .request(Method::GET, &client.identity_host(), &path, None)
        .await
    {
        Ok(resp) => {
            let latency_ms = start.elapsed().as_millis();
            if resp.ok {
                let ads: Vec<String> = resp
                    .body
                    .as_array()
                    .cloned()
                    .unwrap_or_default()
                    .into_iter()
                    .filter_map(|v| v.get("name").and_then(Value::as_str).map(String::from))
                    .collect();
                HealthReport {
                    account_id: client.account.id.clone(),
                    account_name: client.account.name.clone(),
                    region: client.region.clone(),
                    status: "ALIVE".to_string(),
                    http_status: resp.status,
                    latency_ms,
                    availability_domains: ads,
                    message: "API 密钥有效，账号状态正常".to_string(),
                }
            } else {
                let (status, msg) = match resp.status {
                    401 | 403 => (
                        "AUTH_FAILED",
                        "认证失败（密钥无效或账号可能已被限制/封禁）".to_string(),
                    ),
                    429 => ("RATE_LIMITED", "请求频率受限（HTTP 429）".to_string()),
                    _ => (
                        "ERROR",
                        format!(
                            "HTTP {}: {}",
                            resp.status,
                            resp.body
                                .get("message")
                                .and_then(Value::as_str)
                                .unwrap_or("Unknown error")
                        ),
                    ),
                };
                HealthReport {
                    account_id: client.account.id.clone(),
                    account_name: client.account.name.clone(),
                    region: client.region.clone(),
                    status: status.to_string(),
                    http_status: resp.status,
                    latency_ms,
                    availability_domains: vec![],
                    message: msg,
                }
            }
        }
        Err(err) => HealthReport {
            account_id: client.account.id.clone(),
            account_name: client.account.name.clone(),
            region: client.region.clone(),
            status: "ERROR".to_string(),
            http_status: 0,
            latency_ms: start.elapsed().as_millis(),
            availability_domains: vec![],
            message: format!("网络请求失败: {}", err),
        },
    }
}

pub async fn free_tier_audit(client: &OciClient) -> Result<FreeTierAudit> {
    let instances = crate::oci::compute::list_instances_raw(client).await?;
    let volumes = crate::oci::storage::list_boot_volumes(client).await?;

    let mut arm_ocpus = 0.0;
    let mut arm_mem = 0.0;
    let mut amd_micro = 0usize;
    let mut total_instances = 0usize;
    let mut running_instances = 0usize;

    for inst in &instances {
        let state = inst
            .get("lifecycleState")
            .and_then(Value::as_str)
            .unwrap_or("");
        if state == "TERMINATED" || state == "TERMINATING" {
            continue;
        }
        total_instances += 1;
        if state == "RUNNING" {
            running_instances += 1;
        }
        let shape = inst.get("shape").and_then(Value::as_str).unwrap_or("");
        if shape == "VM.Standard.A1.Flex" {
            if let Some(sc) = inst.get("shapeConfig") {
                arm_ocpus += sc.get("ocpus").and_then(Value::as_f64).unwrap_or(0.0);
                arm_mem += sc.get("memoryInGBs").and_then(Value::as_f64).unwrap_or(0.0);
            }
        } else if shape == "VM.Standard.E2.1.Micro" {
            amd_micro += 1;
        }
    }

    let mut boot_gb = 0i64;
    let mut orphaned = 0usize;
    for v in &volumes {
        if v.lifecycle_state != "TERMINATED" && v.lifecycle_state != "TERMINATING" {
            boot_gb += v.size_in_gbs;
            if v.is_orphaned {
                orphaned += 1;
            }
        }
    }

    // Real tenancy limits (some free tenancies are capped below the advertised 4C/24G).
    let gov = crate::oci::governance::limit_total;
    let (arm_c, arm_m) = tokio::join!(
        gov(client, "compute", "standard-a1-core-regional-count"),
        gov(client, "compute", "standard-a1-memory-regional-count")
    );

    Ok(FreeTierAudit {
        arm_ocpus_used: arm_ocpus,
        arm_ocpus_limit: arm_c.unwrap_or(4.0),
        arm_memory_gb_used: arm_mem,
        arm_memory_gb_limit: arm_m.unwrap_or(24.0),
        amd_micro_used: amd_micro,
        amd_micro_limit: 2,
        boot_volume_gb_used: boot_gb,
        boot_volume_gb_limit: 200,
        orphaned_volumes_count: orphaned,
        total_instances,
        running_instances,
    })
}
