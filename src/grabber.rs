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

/// One shape/size combination to try.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct GrabSpec {
    pub shape: String,
    pub ocpus: f64,
    pub memory_in_gbs: f64,
}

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
    /// Random extra delay 0..jitter_sec added to every wait.
    #[serde(default = "default_jitter")]
    pub jitter_sec: u64,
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
    /// Region to grab in (defaults to the account's region).
    #[serde(default)]
    pub region: Option<String>,
    /// Only these ADs (full names); empty = all ADs in the region.
    #[serde(default)]
    pub availability_domains: Vec<String>,
    /// Smaller/alternative specs tried after the primary one in each round.
    #[serde(default)]
    pub fallback: Vec<GrabSpec>,
    /// Post-success automation: open all ports on default security lists.
    #[serde(default)]
    pub post_open_ports: bool,
    /// Post-success automation: enable IPv6 on the newly created instance.
    #[serde(default)]
    pub post_enable_ipv6: bool,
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
fn default_jitter() -> u64 {
    10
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
    /// Full original request, used to resume after restart / re-run.
    #[serde(default)]
    pub request: Option<GrabRequest>,
    #[serde(default)]
    pub fallback_count: usize,
    #[serde(default)]
    pub rate_limited_count: u64,
}

struct GrabJobState {
    view: GrabJobView,
    logs: VecDeque<String>,
    handle: Option<JoinHandle<()>>,
}

impl GrabJobState {
    fn push_log(&mut self, msg: String) {
        let line = format!("[{}] {}", Utc::now().format("%H:%M:%S"), msg);
        if self.logs.len() >= 150 {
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
        let store_path = crate::crypto::data_dir().join("jobs.json");
        let mut map = HashMap::new();
        if let Ok(raw) = fs::read_to_string(&store_path) {
            if let Ok(saved) = serde_json::from_str::<Vec<GrabJobView>>(&raw) {
                for mut v in saved {
                    if v.status == "RUNNING" && v.request.is_none() {
                        v.status = "STOPPED".to_string();
                        v.next_retry_at = None;
                        v.logs.push("[恢复] 旧版本任务缺少参数，无法自动续抢，请重新创建".to_string());
                    }
                    let logs = VecDeque::from(v.logs.clone());
                    map.insert(v.id.clone(), GrabJobState { view: v, logs, handle: None });
                }
            }
        }
        Self { jobs: Arc::new(RwLock::new(map)), store_path }
    }
}

/// Everything resolved once before the retry loop starts.
struct Prepared {
    client: OciClient,
    ads: Vec<String>,
    subnet_id: String,
    specs: Vec<(GrabSpec, String)>, // spec + image id for its architecture
    ssh_key: String,
}

async fn prepare(account: &AccountConfig, req: &GrabRequest) -> Result<Prepared> {
    let region = req.region.clone().filter(|r| !r.trim().is_empty()).unwrap_or_else(|| account.region.clone());
    let client = OciClient::new(account.clone())?.with_region(&region);

    let mut ads = identity::list_availability_domains(&client).await.context("获取可用域失败")?;
    if !req.availability_domains.is_empty() {
        ads.retain(|a| req.availability_domains.iter().any(|w| a == w || a.ends_with(w.as_str())));
    }
    anyhow::ensure!(!ads.is_empty(), "没有可用的可用域");

    let subnet_id = match req.subnet_id.clone().filter(|s| !s.trim().is_empty()) {
        Some(s) => s,
        None => {
            network::list_subnets(&client)
                .await?
                .into_iter()
                .find(|s| !s.prohibit_public_ip)
                .context("该区域没有公有子网，请先在「安全列表」页初始化网络")?
                .id
        }
    };

    let mut all = vec![GrabSpec { shape: req.shape.clone(), ocpus: req.ocpus, memory_in_gbs: req.memory_in_gbs }];
    for f in &req.fallback {
        if !all.contains(f) {
            all.push(f.clone());
        }
    }
    let os = req.os_filter.as_deref().filter(|s| !s.trim().is_empty()).unwrap_or("Canonical Ubuntu").to_string();
    let mut image_by_shape: HashMap<String, String> = HashMap::new();
    let mut specs = Vec::new();
    for spec in all {
        let image = match (&req.image_id, spec.shape == req.shape) {
            (Some(i), true) if !i.trim().is_empty() => i.clone(),
            _ => {
                if let Some(i) = image_by_shape.get(&spec.shape) {
                    i.clone()
                } else {
                    let imgs = compute::list_images(&client, &spec.shape, Some(&os)).await?;
                    let id = imgs
                        .iter()
                        .find(|i| !i.display_name.contains("Minimal"))
                        .or_else(|| imgs.first())
                        .with_context(|| format!("找不到适用于 {} 的 {} 镜像", spec.shape, os))?
                        .id
                        .clone();
                    image_by_shape.insert(spec.shape.clone(), id.clone());
                    id
                }
            }
        };
        specs.push((spec, image));
    }

    let ssh_key = req
        .ssh_public_key
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| account.default_ssh_pub_key.clone())
        .unwrap_or_default();

    Ok(Prepared { client, ads, subnet_id, specs, ssh_key })
}

fn is_capacity_error(status: u16, msg: &str) -> bool {
    let m = msg.to_ascii_lowercase();
    status == 500 && m.contains("capacity") || m.contains("out of host capacity") || m.contains("out of capacity")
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
            let tmp = self.store_path.with_extension("json.tmp");
            if fs::write(&tmp, json).is_ok() {
                let _ = fs::rename(&tmp, &self.store_path);
            }
        }
    }

    pub async fn list_jobs(&self) -> Vec<GrabJobView> {
        let guard = self.jobs.read().await;
        let mut list: Vec<GrabJobView> = guard.values().map(|j| j.view.clone()).collect();
        list.sort_by(|a, b| b.started_at.cmp(&a.started_at));
        list
    }

    pub async fn job_request(&self, job_id: &str) -> Option<GrabRequest> {
        self.jobs.read().await.get(job_id).and_then(|j| j.view.request.clone())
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

    /// Continue RUNNING jobs after a process restart (keeps id, attempts and logs).
    pub async fn resume_jobs(&self, accounts: &[AccountConfig], notify_cfg: &NotifyConfig) {
        let todo: Vec<(String, GrabRequest)> = self
            .jobs
            .read()
            .await
            .values()
            .filter(|j| j.view.status == "RUNNING")
            .filter_map(|j| j.view.request.clone().map(|r| (j.view.id.clone(), r)))
            .collect();
        for (id, req) in todo {
            let Some(acc) = accounts.iter().find(|a| a.id == req.account_id).cloned() else {
                if let Some(j) = self.jobs.write().await.get_mut(&id) {
                    j.view.status = "FAILED".into();
                    j.push_log("账号已删除，无法续抢".into());
                }
                continue;
            };
            match prepare(&acc, &req).await {
                Ok(p) => {
                    if let Some(j) = self.jobs.write().await.get_mut(&id) {
                        j.push_log("[恢复] 服务重启，自动断点续抢".into());
                    }
                    self.spawn_loop(id, acc, notify_cfg.clone(), req, p).await;
                }
                Err(e) => {
                    if let Some(j) = self.jobs.write().await.get_mut(&id) {
                        j.view.status = "FAILED".into();
                        j.push_log(format!("[恢复] 续抢准备失败：{:#}", e));
                    }
                }
            }
        }
        self.persist().await;
    }

    pub async fn start_job(&self, account: AccountConfig, notify_cfg: NotifyConfig, req: GrabRequest) -> Result<GrabJobView> {
        let p = prepare(&account, &req).await?;
        let job_id = Uuid::new_v4().to_string();
        let view = GrabJobView {
            id: job_id.clone(),
            account_id: account.id.clone(),
            account_name: account.label(),
            region: p.client.region.clone(),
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
            request: Some(req.clone()),
            fallback_count: p.specs.len() - 1,
            rate_limited_count: 0,
        };
        let mut state = GrabJobState { view: view.clone(), logs: VecDeque::new(), handle: None };
        state.push_log(format!(
            "启动抢机：{} 个规格 × {} 个可用域 | 间隔 {}s + 抖动 0~{}s",
            p.specs.len(),
            p.ads.len(),
            req.interval_sec.max(10),
            req.jitter_sec
        ));
        for (i, (s, _)) in p.specs.iter().enumerate() {
            state.push_log(format!("  规格{} {} {}C/{}G", if i == 0 { "（首选）".to_string() } else { format!("（备选 {}）", i) }, s.shape, s.ocpus, s.memory_in_gbs));
        }
        let initial = state.view.clone();
        self.jobs.write().await.insert(job_id.clone(), state);
        self.spawn_loop(job_id, account, notify_cfg, req, p).await;
        self.persist().await;
        Ok(initial)
    }

    async fn spawn_loop(&self, job_id: String, account: AccountConfig, notify_cfg: NotifyConfig, req: GrabRequest, p: Prepared) {
        let me = self.clone();
        let id = job_id.clone();
        let handle = tokio::spawn(async move {
            let interval_sec = req.interval_sec.max(10);
            let mut attempt: u64 = me.jobs.read().await.get(&id).map(|j| j.view.attempts).unwrap_or(0);
            let mut backoff_level: u32 = 0;
            let mut metadata = serde_json::Map::new();
            if !p.ssh_key.trim().is_empty() {
                metadata.insert("ssh_authorized_keys".to_string(), json!(p.ssh_key.trim()));
            }
            if let Some(script) = req.cloud_init_script.as_deref().filter(|s| !s.trim().is_empty()) {
                metadata.insert("user_data".to_string(), json!(B64.encode(script.as_bytes())));
            }
            loop {
                for (spec, image_id) in &p.specs {
                    for ad in &p.ads {
                        attempt += 1;
                        let mut payload = json!({
                            "availabilityDomain": ad,
                            "compartmentId": p.client.compartment_id(),
                            "displayName": req.display_name,
                            "shape": spec.shape,
                            "createVnicDetails": { "subnetId": p.subnet_id, "assignPublicIp": true },
                            "sourceDetails": { "sourceType": "image", "imageId": image_id, "bootVolumeSizeInGBs": req.boot_volume_gb },
                            "metadata": metadata
                        });
                        if spec.shape.contains("Flex") {
                            payload["shapeConfig"] = json!({ "ocpus": spec.ocpus, "memoryInGBs": spec.memory_in_gbs });
                        }
                        let tag = format!("{} {}C/{}G @{}", spec.shape.trim_start_matches("VM.Standard."), spec.ocpus, spec.memory_in_gbs, crate::oci::short_ad(ad));

                        let wait_sec: u64 = match compute::launch_instance_raw(&p.client, &payload).await {
                            Ok(resp) if resp.ok => {
                                let inst_id = resp.body.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string();
                                {
                                    let mut g = me.jobs.write().await;
                                    if let Some(j) = g.get_mut(&id) {
                                        j.view.attempts = attempt;
                                        j.view.status = "SUCCEEDED".to_string();
                                        j.view.next_retry_at = None;
                                        j.view.last_error = None;
                                        j.view.created_instance_id = Some(inst_id.clone());
                                        j.view.shape = spec.shape.clone();
                                        j.view.ocpus = spec.ocpus;
                                        j.view.memory_in_gbs = spec.memory_in_gbs;
                                        j.push_log(format!("🎉 第 {} 次成功！{} | OCID={}", attempt, tag, inst_id));
                                    }
                                }
                                me.persist().await;
                                tokio::time::sleep(std::time::Duration::from_secs(20)).await;
                                let pub_ip = compute::list_instances_enriched(&p.client)
                                    .await
                                    .ok()
                                    .and_then(|l| l.into_iter().find(|i| i.id == inst_id))
                                    .and_then(|i| i.public_ip);
                                {
                                    let mut g = me.jobs.write().await;
                                    if let Some(j) = g.get_mut(&id) {
                                        j.view.public_ip = pub_ip.clone();
                                        if let Some(ref ip) = pub_ip {
                                            j.push_log(format!("🌐 公网 IP: {}", ip));
                                        }
                                    }
                                }
                                me.persist().await;
                                let mut post_notes = Vec::new();
                                if req.post_open_ports {
                                    match network::list_security_lists(&p.client).await {
                                        Ok(lists) => {
                                            let mut opened = 0usize;
                                            for sl in lists {
                                                if network::open_all_ports(&p.client, &sl.id).await.is_ok() {
                                                    opened += 1;
                                                }
                                            }
                                            let line = format!("🛡️ 已自动放通 {} 个安全列表全端口", opened);
                                            post_notes.push(line.clone());
                                            if let Some(j) = me.jobs.write().await.get_mut(&id) {
                                                j.push_log(line);
                                            }
                                        }
                                        Err(e) => {
                                            let line = format!("⚠️ 自动放通安全组失败: {:#}", e);
                                            post_notes.push(line.clone());
                                            if let Some(j) = me.jobs.write().await.get_mut(&id) {
                                                j.push_log(line);
                                            }
                                        }
                                    }
                                }
                                if req.post_enable_ipv6 {
                                    match network::enable_ipv6_for_instance(&p.client, &inst_id).await {
                                        Ok(v) => {
                                            let ip6 = v.get("ipv6").and_then(|x| x.as_str()).unwrap_or("已开启");
                                            let line = format!("🌐 已自动开启 IPv6: {}", ip6);
                                            post_notes.push(line.clone());
                                            if let Some(j) = me.jobs.write().await.get_mut(&id) {
                                                j.push_log(line);
                                            }
                                        }
                                        Err(e) => {
                                            let line = format!("⚠️ 自动开启 IPv6 失败: {:#}", e);
                                            post_notes.push(line.clone());
                                            if let Some(j) = me.jobs.write().await.get_mut(&id) {
                                                j.push_log(line);
                                            }
                                        }
                                    }
                                }
                                if !post_notes.is_empty() {
                                    me.persist().await;
                                }
                                let extra = if post_notes.is_empty() {
                                    String::new()
                                } else {
                                    format!("\n{}", post_notes.join("\n"))
                                };
                                let msg = format!(
                                    "账号: {} ({})\n规格: {} ({}C/{}G)\n可用域: {}\n实例 OCID: `{}`\n公网 IP: `{}`{}",
                                    account.label(),
                                    p.client.region,
                                    spec.shape,
                                    spec.ocpus,
                                    spec.memory_in_gbs,
                                    ad,
                                    inst_id,
                                    pub_ip.as_deref().unwrap_or("分配中"),
                                    extra
                                );
                                crate::automation::emit(
                                    crate::automation::Event::new("grab_succeeded", &account, &p.client.region)
                                        .instance(&inst_id, &req.display_name)
                                        .ip(pub_ip.clone())
                                        .detail(msg.clone()),
                                );
                                let _ = notify::send_notification(&notify_cfg, "抢机成功 🎉", &msg).await;
                                return;
                            }
                            Ok(resp) => {
                                let msg = resp.body.get("message").and_then(|v| v.as_str()).unwrap_or("Unknown error").to_string();
                                let status = resp.status;
                                // LimitExceeded on one spec is not fatal while smaller fallbacks remain.
                                let is_limit = msg.contains("LimitExceeded") || msg.to_ascii_lowercase().contains("limit");
                                let fatal = matches!(status, 400 | 401 | 403 | 404)
                                    && !is_capacity_error(status, &msg)
                                    && !(is_limit && p.specs.len() > 1);
                                let wait = if status == 429 {
                                    backoff_level = (backoff_level + 1).min(4);
                                    60 * (1u64 << backoff_level) // 120,240,480,960
                                } else {
                                    backoff_level = 0;
                                    interval_sec
                                };
                                let wait = wait + rand::rng().random_range(0..=req.jitter_sec);
                                {
                                    let mut g = me.jobs.write().await;
                                    if let Some(j) = g.get_mut(&id) {
                                        j.view.attempts = attempt;
                                        if status == 429 {
                                            j.view.rate_limited_count += 1;
                                        }
                                        j.view.last_error = Some(format!("HTTP {}: {}", status, msg));
                                        j.view.next_retry_at = Some((Utc::now() + Duration::seconds(wait as i64)).to_rfc3339());
                                        let note = if status == 429 { format!("，限流退避 {}s", wait) } else { String::new() };
                                        j.push_log(format!("#{} [{}] HTTP {}: {}{}", attempt, tag, status, msg, note));
                                    }
                                }
                                if fatal {
                                    {
                                        let mut g = me.jobs.write().await;
                                        if let Some(j) = g.get_mut(&id) {
                                            j.view.status = "FAILED".to_string();
                                            j.view.next_retry_at = None;
                                            j.push_log("遇到不可重试的错误，任务停止".to_string());
                                        }
                                    }
                                    me.persist().await;
                                    let _ = notify::send_notification(&notify_cfg, "抢机任务失败", &format!("{}：HTTP {} {}", account.label(), status, msg)).await;
                                    return;
                                }
                                if attempt % 5 == 0 {
                                    me.persist().await;
                                }
                                wait
                            }
                            Err(err) => {
                                let wait = interval_sec + rand::rng().random_range(0..=req.jitter_sec);
                                let mut g = me.jobs.write().await;
                                if let Some(j) = g.get_mut(&id) {
                                    j.view.attempts = attempt;
                                    j.view.last_error = Some(format!("网络异常: {}", err));
                                    j.view.next_retry_at = Some((Utc::now() + Duration::seconds(wait as i64)).to_rfc3339());
                                    j.push_log(format!("#{} [{}] 网络异常: {}", attempt, tag, err));
                                }
                                wait
                            }
                        };
                        tokio::time::sleep(std::time::Duration::from_secs(wait_sec)).await;
                    }
                }
            }
        });
        if let Some(j) = self.jobs.write().await.get_mut(&job_id) {
            j.handle = Some(handle);
        }
    }
}
