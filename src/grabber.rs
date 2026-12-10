use crate::config::{AccountConfig, NotifyConfig};
use crate::notify;
use crate::oci::{OciClient, compute, identity, network};
use anyhow::{Context, Result};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use chrono::{Duration, Utc};
use rand::Rng;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
use tokio::task::JoinHandle;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrabRequest {
    pub account_id: String,
    #[serde(default = "default_display_name")]
    pub display_name: String,
    #[serde(default = "default_shape")]
    pub shape: String,
    #[serde(default = "default_ocpus")]
    pub ocpus: f64,
    #[serde(default = "default_memory")]
    pub memory_in_gbs: f64,
    #[serde(default = "default_disk")]
    pub boot_volume_gb: i64,
    #[serde(default = "default_interval")]
    pub interval_sec: u64,
    #[serde(default)]
    pub os_filter: Option<String>,
    #[serde(default)]
    pub image_id: Option<String>,
    #[serde(default)]
    pub subnet_id: Option<String>,
    #[serde(default)]
    pub ssh_public_key: Option<String>,
    #[serde(default)]
    pub cloud_init_script: Option<String>,
}

fn default_display_name() -> String {
    "oci-pilot-arm".to_string()
}
fn default_shape() -> String {
    "VM.Standard.A1.Flex".to_string()
}
fn default_ocpus() -> f64 {
    2.0
}
fn default_memory() -> f64 {
    12.0
}
fn default_disk() -> i64 {
    50
}
fn default_interval() -> u64 {
    40
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrabJobView {
    pub id: String,
    pub account_id: String,
    pub account_name: String,
    pub region: String,
    pub display_name: String,
    pub shape: String,
    pub ocpus: f64,
    pub memory_in_gbs: f64,
    pub boot_volume_gb: i64,
    pub interval_sec: u64,
    pub status: String, // "RUNNING" | "SUCCEEDED" | "STOPPED" | "FAILED"
    pub attempts: u64,
    pub started_at: String,
    #[serde(default)]
    pub next_retry_at: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    pub created_instance_id: Option<String>,
    pub public_ip: Option<String>,
    pub logs: Vec<String>,
}

struct GrabJobState {
    view: GrabJobView,
    logs: VecDeque<String>,
    handle: Option<JoinHandle<()>>,
}

impl GrabJobState {
    fn push_log(&mut self, msg: String) {
        let line = format!("[{}] {}", Utc::now().format("%H:%M:%S"), msg);
        if self.logs.len() >= 120 {
            self.logs.pop_front();
        }
        self.logs.push_back(line);
        self.view.logs = self.logs.iter().cloned().collect();
    }
}

#[derive(Clone)]
pub struct GrabberManager {
    jobs: Arc<RwLock<HashMap<String, GrabJobState>>>,
    store_path: PathBuf,
}

impl Default for GrabberManager {
    fn default() -> Self {
        let store_path = std::env::var("OCI_PILOT_DATA")
            .map(PathBuf::from)
            .unwrap_or_else(|_| PathBuf::from("data"))
            .join("jobs.json");
        let mut map = HashMap::new();
        if let Ok(raw) = fs::read_to_string(&store_path) {
            if let Ok(saved) = serde_json::from_str::<Vec<GrabJobView>>(&raw) {
                for mut v in saved {
                    if v.status == "RUNNING" {
                        v.status = "STOPPED".to_string();
                        v.next_retry_at = None;
                        v.logs.push("[恢复] 服务重启后任务已暂停，可点击重跑继续".to_string());
                    }
                    let logs = VecDeque::from(v.logs.clone());
                    map.insert(
                        v.id.clone(),
                        GrabJobState {
                            view: v,
                            logs,
                            handle: None,
                        },
                    );
                }
            }
        }
        Self {
            jobs: Arc::new(RwLock::new(map)),
            store_path,
        }
    }
}

impl GrabberManager {
    async fn persist(&self) {
        let views: Vec<GrabJobView> = {
            let g = self.jobs.read().await;
            g.values().map(|s| s.view.clone()).collect()
        };
        if let Some(parent) = self.store_path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&views) {
            let _ = fs::write(&self.store_path, json);
        }
    }

    pub async fn list_jobs(&self) -> Vec<GrabJobView> {
        let guard = self.jobs.read().await;
        let mut list: Vec<GrabJobView> = guard.values().map(|j| j.view.clone()).collect();
        list.sort_by(|a, b| b.started_at.cmp(&a.started_at));
        list
    }

    pub async fn stop_job(&self, job_id: &str) -> Result<()> {
        {
            let mut guard = self.jobs.write().await;
            let job = guard.get_mut(job_id).context("Grab job not found")?;
            if let Some(h) = job.handle.take() {
                h.abort();
            }
            if job.view.status == "RUNNING" {
                job.view.status = "STOPPED".to_string();
                job.view.next_retry_at = None;
                job.push_log("任务已手动停止".to_string());
            }
        }
        self.persist().await;
        Ok(())
    }

    pub async fn delete_job(&self, job_id: &str) -> Result<()> {
        {
            let mut guard = self.jobs.write().await;
            if let Some(mut job) = guard.remove(job_id) {
                if let Some(h) = job.handle.take() {
                    h.abort();
                }
            }
        }
        self.persist().await;
        Ok(())
    }

    pub async fn start_job(
        &self,
        account: AccountConfig,
        notify_cfg: NotifyConfig,
        req: GrabRequest,
    ) -> Result<GrabJobView> {
        let client = OciClient::new(account.clone())?;

        let ads = identity::list_availability_domains(&client)
            .await
            .context("Failed to fetch availability domains")?;
        anyhow::ensure!(!ads.is_empty(), "No availability domains found");

        let subnet_id = match req.subnet_id.filter(|s| !s.trim().is_empty()) {
            Some(s) => s,
            None => {
                let subnets = network::list_subnets(&client).await?;
                subnets
                    .into_iter()
                    .find(|s| !s.prohibit_public_ip)
                    .context("No public subnet found; run 'Init Default Network' first")?
                    .id
            }
        };

        let image_id = match req.image_id.filter(|s| !s.trim().is_empty()) {
            Some(i) => i,
            None => {
                let os = req
                    .os_filter
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or("Canonical Ubuntu");
                let imgs = compute::list_images(&client, &req.shape, Some(os)).await?;
                imgs.iter()
                    .find(|i| !i.display_name.contains("Minimal"))
                    .or_else(|| imgs.first())
                    .context("No compatible OS image found for shape")?
                    .id
                    .clone()
            }
        };

        let ssh_key = req
            .ssh_public_key
            .filter(|s| !s.trim().is_empty())
            .or_else(|| account.default_ssh_pub_key.clone())
            .unwrap_or_default();

        let job_id = Uuid::new_v4().to_string();
        let display_acc_name = account
            .tenancy_name
            .clone()
            .unwrap_or_else(|| account.name.clone());
        let view = GrabJobView {
            id: job_id.clone(),
            account_id: account.id.clone(),
            account_name: display_acc_name.clone(),
            region: account.region.clone(),
            display_name: req.display_name.clone(),
            shape: req.shape.clone(),
            ocpus: req.ocpus,
            memory_in_gbs: req.memory_in_gbs,
            boot_volume_gb: req.boot_volume_gb,
            interval_sec: req.interval_sec.max(10),
            status: "RUNNING".to_string(),
            attempts: 0,
            started_at: Utc::now().to_rfc3339(),
            next_retry_at: None,
            last_error: None,
            created_instance_id: None,
            public_ip: None,
            logs: vec![],
        };

        let mut state = GrabJobState {
            view: view.clone(),
            logs: VecDeque::new(),
            handle: None,
        };
        state.push_log(format!(
            "启动抢机: {} ({}C/{}G, {}GB) | {} 个 AD",
            req.shape,
            req.ocpus,
            req.memory_in_gbs,
            req.boot_volume_gb,
            ads.len()
        ));

        let manager_clone = self.clone();
        let jobs_arc = self.jobs.clone();
        let job_id_clone = job_id.clone();
        let interval_sec = req.interval_sec.max(10);
        let cloud_init = req.cloud_init_script.filter(|s| !s.trim().is_empty());

        let handle = tokio::spawn(async move {
            let mut attempt: u64 = 0;
            loop {
                for ad in &ads {
                    attempt += 1;
                    let mut metadata = serde_json::Map::new();
                    if !ssh_key.trim().is_empty() {
                        metadata.insert("ssh_authorized_keys".to_string(), json!(ssh_key.trim()));
                    }
                    if let Some(ref script) = cloud_init {
                        metadata.insert(
                            "user_data".to_string(),
                            json!(B64.encode(script.as_bytes())),
                        );
                    }

                    let mut payload = json!({
                        "availabilityDomain": ad,
                        "compartmentId": client.compartment_id(),
                        "displayName": req.display_name,
                        "shape": req.shape,
                        "createVnicDetails": {
                            "subnetId": subnet_id,
                            "assignPublicIp": true
                        },
                        "sourceDetails": {
                            "sourceType": "image",
                            "imageId": image_id,
                            "bootVolumeSizeInGBs": req.boot_volume_gb
                        },
                        "metadata": metadata
                    });

                    if req.shape.contains("Flex") {
                        payload["shapeConfig"] = json!({
                            "ocpus": req.ocpus,
                            "memoryInGBs": req.memory_in_gbs
                        });
                    }

                    match compute::launch_instance_raw(&client, &payload).await {
                        Ok(resp) if resp.ok => {
                            let inst_id = resp
                                .body
                                .get("id")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string();
                            {
                                let mut g = jobs_arc.write().await;
                                if let Some(j) = g.get_mut(&job_id_clone) {
                                    j.view.attempts = attempt;
                                    j.view.status = "SUCCEEDED".to_string();
                                    j.view.next_retry_at = None;
                                    j.view.last_error = None;
                                    j.view.created_instance_id = Some(inst_id.clone());
                                    j.push_log(format!(
                                        "🎉 第 #{} 次抢机成功! AD={} | OCID={}",
                                        attempt, ad, inst_id
                                    ));
                                }
                            }
                            manager_clone.persist().await;

                            tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                            let mut pub_ip = None;
                            if let Ok(insts) = compute::list_instances_enriched(&client).await {
                                if let Some(found) = insts.into_iter().find(|i| i.id == inst_id) {
                                    pub_ip = found.public_ip;
                                }
                            }
                            {
                                let mut g = jobs_arc.write().await;
                                if let Some(j) = g.get_mut(&job_id_clone) {
                                    j.view.public_ip = pub_ip.clone();
                                    if let Some(ref ip) = pub_ip {
                                        j.push_log(format!("🌐 已获取公网 IP: {}", ip));
                                    }
                                }
                            }
                            manager_clone.persist().await;

                            let msg = format!(
                                "账号: {} ({})\n规格: {} ({}C/{}G)\n可用域: {}\n实例 OCID: `{}`\n公网 IP: `{}`",
                                display_acc_name,
                                account.region,
                                req.shape,
                                req.ocpus,
                                req.memory_in_gbs,
                                ad,
                                inst_id,
                                pub_ip.as_deref().unwrap_or("分配中")
                            );
                            let _ = notify::send_notification(&notify_cfg, "抢机成功 🎉", &msg).await;
                            return;
                        }
                        Ok(resp) => {
                            let msg = resp
                                .body
                                .get("message")
                                .and_then(|v| v.as_str())
                                .unwrap_or("Unknown error")
                                .to_string();
                            let status = resp.status;
                            let wait_sec: u64 = if status == 429 {
                                90
                            } else {
                                let jitter: u64 = rand::rng().random_range(0..10);
                                interval_sec + jitter
                            };
                            let next_at = (Utc::now() + Duration::seconds(wait_sec as i64)).to_rfc3339();

                            {
                                let mut g = jobs_arc.write().await;
                                if let Some(j) = g.get_mut(&job_id_clone) {
                                    j.view.attempts = attempt;
                                    j.view.last_error = Some(format!("HTTP {}: {}", status, msg));
                                    j.view.next_retry_at = Some(next_at);
                                    j.push_log(format!("#{} [{}] HTTP {}: {}", attempt, ad, status, msg));
                                }
                            }

                            if status == 400 || status == 401 || status == 403 || status == 404 {
                                {
                                    let mut g = jobs_arc.write().await;
                                    if let Some(j) = g.get_mut(&job_id_clone) {
                                        j.view.status = "FAILED".to_string();
                                        j.view.next_retry_at = None;
                                        j.push_log("遇到不可重试错误，任务停止".to_string());
                                    }
                                }
                                manager_clone.persist().await;
                                return;
                            }
                            if attempt % 5 == 0 {
                                manager_clone.persist().await;
                            }
                            tokio::time::sleep(std::time::Duration::from_secs(wait_sec)).await;
                        }
                        Err(err) => {
                            let next_at = (Utc::now() + Duration::seconds(interval_sec as i64)).to_rfc3339();
                            {
                                let mut g = jobs_arc.write().await;
                                if let Some(j) = g.get_mut(&job_id_clone) {
                                    j.view.attempts = attempt;
                                    j.view.last_error = Some(format!("网络异常: {}", err));
                                    j.view.next_retry_at = Some(next_at);
                                    j.push_log(format!("#{} [{}] 网络异常: {}", attempt, ad, err));
                                }
                            }
                            tokio::time::sleep(std::time::Duration::from_secs(interval_sec)).await;
                        }
                    }
                }
            }
        });

        state.handle = Some(handle);
        let initial_view = state.view.clone();
        self.jobs.write().await.insert(job_id, state);
        self.persist().await;
        Ok(initial_view)
    }
}
