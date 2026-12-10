//! Generic persisted background tasks (currently: CIDR-targeted public IP hunting).
use crate::config::{AccountConfig, NotifyConfig};
use crate::notify;
use crate::oci::{OciClient, blockstore, compute, network, publicip};
use anyhow::{Context, Result};
use chrono::Utc;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
use tokio::task::JoinHandle;
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TaskView {
    pub id: String,
    pub kind: String, // "IP_HUNT"
    pub title: String,
    pub account_id: String,
    pub account_name: String,
    pub region: String,
    pub status: String, // RUNNING | SUCCEEDED | FAILED | STOPPED
    pub attempts: u64,
    pub started_at: String,
    #[serde(default)]
    pub finished_at: Option<String>,
    #[serde(default)]
    pub next_run_at: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    #[serde(default)]
    pub result: Value,
    pub params: Value,
    #[serde(default)]
    pub logs: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HuntParams {
    pub instance_id: String,
    #[serde(default)]
    pub instance_name: String,
    pub cidrs: Vec<String>,
    #[serde(default = "d_max")]
    pub max_attempts: u64,
    #[serde(default = "d_interval")]
    pub interval_sec: u64,
}
fn d_max() -> u64 {
    50
}
fn d_interval() -> u64 {
    30
}

struct Entry {
    view: TaskView,
    handle: Option<JoinHandle<()>>,
}

#[derive(Clone)]
pub struct TaskManager {
    tasks: Arc<RwLock<HashMap<String, Entry>>>,
    path: PathBuf,
}

impl Default for TaskManager {
    fn default() -> Self {
        let path = crate::crypto::data_dir().join("tasks.json");
        let mut map = HashMap::new();
        if let Ok(raw) = fs::read_to_string(&path) {
            if let Ok(list) = serde_json::from_str::<Vec<TaskView>>(&raw) {
                for v in list {
                    map.insert(v.id.clone(), Entry { view: v, handle: None });
                }
            }
        }
        Self { tasks: Arc::new(RwLock::new(map)), path }
    }
}

fn push_log(v: &mut TaskView, msg: impl Into<String>) {
    v.logs.push(format!("[{}] {}", Utc::now().format("%m-%d %H:%M:%S"), msg.into()));
    if v.logs.len() > 200 {
        let drop = v.logs.len() - 200;
        v.logs.drain(0..drop);
    }
}

impl TaskManager {
    async fn persist(&self) {
        let list: Vec<TaskView> = self.tasks.read().await.values().map(|e| e.view.clone()).collect();
        if let Some(p) = self.path.parent() {
            let _ = fs::create_dir_all(p);
        }
        if let Ok(j) = serde_json::to_string_pretty(&list) {
            let tmp = self.path.with_extension("json.tmp");
            if fs::write(&tmp, j).is_ok() {
                let _ = fs::rename(&tmp, &self.path);
            }
        }
    }

    pub async fn list(&self) -> Vec<TaskView> {
        let mut v: Vec<TaskView> = self.tasks.read().await.values().map(|e| e.view.clone()).collect();
        v.sort_by(|a, b| b.started_at.cmp(&a.started_at));
        v
    }

    pub async fn get(&self, id: &str) -> Option<TaskView> {
        self.tasks.read().await.get(id).map(|e| e.view.clone())
    }

    async fn update(&self, id: &str, f: impl FnOnce(&mut TaskView)) {
        if let Some(e) = self.tasks.write().await.get_mut(id) {
            f(&mut e.view);
        }
    }

    pub async fn stop(&self, id: &str) -> Result<()> {
        {
            let mut g = self.tasks.write().await;
            let e = g.get_mut(id).context("任务不存在")?;
            if let Some(h) = e.handle.take() {
                h.abort();
            }
            if e.view.status == "RUNNING" {
                e.view.status = "STOPPED".into();
                e.view.next_run_at = None;
                e.view.finished_at = Some(Utc::now().to_rfc3339());
                push_log(&mut e.view, "任务已手动停止");
            }
        }
        self.persist().await;
        Ok(())
    }

    pub async fn delete(&self, id: &str) -> Result<()> {
        if let Some(mut e) = self.tasks.write().await.remove(id) {
            if let Some(h) = e.handle.take() {
                h.abort();
            }
        }
        self.persist().await;
        Ok(())
    }

    /// Restart every task that was RUNNING when the process stopped.
    pub async fn resume_all(&self, accounts: &[AccountConfig], notify_cfg: &NotifyConfig) {
        let running: Vec<TaskView> = self
            .tasks
            .read()
            .await
            .values()
            .filter(|e| e.view.status == "RUNNING")
            .map(|e| e.view.clone())
            .collect();
        for v in running {
            let acc = accounts.iter().find(|a| a.id == v.account_id).cloned();
            match (v.kind.as_str(), acc) {
                ("IP_HUNT", Some(acc)) => {
                    self.update(&v.id, |t| push_log(t, "服务重启，任务自动恢复")).await;
                    self.spawn_hunt_loop(v.id.clone(), acc, v.region.clone(), notify_cfg.clone());
                }
                _ => {
                    self.update(&v.id, |t| {
                        t.status = "FAILED".into();
                        push_log(t, "服务重启后无法恢复（账号已删除或任务类型未知）");
                    })
                    .await;
                }
            }
        }
        self.persist().await;
    }

    pub async fn start_hunt(&self, acc: AccountConfig, region: String, notify_cfg: NotifyConfig, p: HuntParams) -> Result<TaskView> {
        anyhow::ensure!(!p.cidrs.is_empty(), "至少填写一个目标网段");
        for c in &p.cidrs {
            let net = c.split('/').next().unwrap_or("");
            anyhow::ensure!(net.parse::<std::net::Ipv4Addr>().is_ok(), "无效网段: {}", c);
        }
        let running = self.tasks.read().await.values().any(|e| {
            e.view.status == "RUNNING" && e.view.kind == "IP_HUNT" && e.view.params.get("instance_id").and_then(Value::as_str) == Some(&p.instance_id)
        });
        anyhow::ensure!(!running, "这台实例已有正在运行的刷 IP 任务");

        let id = Uuid::new_v4().to_string();
        let mut view = TaskView {
            id: id.clone(),
            kind: "IP_HUNT".into(),
            title: format!("刷 IP · {}", if p.instance_name.is_empty() { &p.instance_id } else { &p.instance_name }),
            account_id: acc.id.clone(),
            account_name: acc.label(),
            region: region.clone(),
            status: "RUNNING".into(),
            attempts: 0,
            started_at: Utc::now().to_rfc3339(),
            finished_at: None,
            next_run_at: None,
            last_error: None,
            result: Value::Null,
            params: serde_json::to_value(&p)?,
            logs: vec![],
        };
        push_log(&mut view, format!("目标网段：{}；最多 {} 次，间隔 {} 秒", p.cidrs.join(", "), p.max_attempts, p.interval_sec));
        self.tasks.write().await.insert(id.clone(), Entry { view: view.clone(), handle: None });
        self.spawn_hunt_loop(id, acc, region, notify_cfg);
        self.persist().await;
        Ok(view)
    }

    fn spawn_hunt_loop(&self, id: String, acc: AccountConfig, region: String, notify_cfg: NotifyConfig) {
        let me = self.clone();
        let id2 = id.clone();
        let handle = tokio::spawn(async move {
            let Some(view) = me.get(&id2).await else { return };
            let Ok(p) = serde_json::from_value::<HuntParams>(view.params.clone()) else { return };
            let client = match OciClient::new(acc.clone()) {
                Ok(c) => c.with_region(&region),
                Err(e) => {
                    me.update(&id2, |t| {
                        t.status = "FAILED".into();
                        t.last_error = Some(format!("{:#}", e));
                    })
                    .await;
                    me.persist().await;
                    return;
                }
            };
            let mut attempts = view.attempts;
            let mut consecutive_err = 0;
            while attempts < p.max_attempts {
                if me.get(&id2).await.map(|v| v.status != "RUNNING").unwrap_or(true) {
                    return;
                }
                attempts += 1;
                match network::change_public_ip(&client, &p.instance_id).await {
                    Ok(r) => {
                        consecutive_err = 0;
                        let hit = p.cidrs.iter().find(|c| publicip::ipv4_in_cidr(&r.new_ip, c)).cloned();
                        me.update(&id2, |t| {
                            t.attempts = attempts;
                            t.last_error = None;
                            t.result = json!({ "ip": r.new_ip, "hit": hit });
                            push_log(t, format!("#{} 新 IP {}{}", attempts, r.new_ip, if hit.is_some() { " ✅ 命中" } else { "" }));
                        })
                        .await;
                        if let Some(c) = hit {
                            me.update(&id2, |t| {
                                t.status = "SUCCEEDED".into();
                                t.next_run_at = None;
                                t.finished_at = Some(Utc::now().to_rfc3339());
                            })
                            .await;
                            me.persist().await;
                            crate::automation::kick_ddns();
                            crate::automation::emit(
                                crate::automation::Event::new("ip_changed", &acc, &region)
                                    .instance(&p.instance_id, &p.instance_name)
                                    .ip(Some(r.new_ip.clone()))
                                    .detail(format!("刷 IP 命中 {}", c)),
                            );
                            let _ = notify::send_notification(
                                &notify_cfg,
                                "刷 IP 命中 🎯",
                                &format!("账号: {} ({})\n实例: {}\n新 IP: `{}`\n命中网段: {}\n尝试次数: {}", acc.label(), region, p.instance_name, r.new_ip, c, attempts),
                            )
                            .await;
                            return;
                        }
                    }
                    Err(e) => {
                        consecutive_err += 1;
                        let msg = format!("{:#}", e);
                        me.update(&id2, |t| {
                            t.attempts = attempts;
                            t.last_error = Some(msg.clone());
                            push_log(t, format!("#{} 失败：{}", attempts, msg));
                        })
                        .await;
                        if consecutive_err >= 5 {
                            me.update(&id2, |t| {
                                t.status = "FAILED".into();
                                t.next_run_at = None;
                                t.finished_at = Some(Utc::now().to_rfc3339());
                                push_log(t, "连续 5 次失败，任务停止");
                            })
                            .await;
                            me.persist().await;
                            return;
                        }
                    }
                }
                let wait = p.interval_sec.max(10) + rand::random::<u64>() % 5 + if consecutive_err > 0 { 30 * consecutive_err } else { 0 };
                me.update(&id2, |t| t.next_run_at = Some((Utc::now() + chrono::Duration::seconds(wait as i64)).to_rfc3339())).await;
                me.persist().await;
                tokio::time::sleep(std::time::Duration::from_secs(wait)).await;
            }
            me.update(&id2, |t| {
                t.status = "FAILED".into();
                t.next_run_at = None;
                t.finished_at = Some(Utc::now().to_rfc3339());
                push_log(t, format!("已达到最大尝试次数 {}，未命中目标网段", p.max_attempts));
            })
            .await;
            me.persist().await;
            let _ = notify::send_notification(&notify_cfg, "刷 IP 未命中", &format!("实例 {} 已尝试 {} 次仍未命中目标网段", p.instance_name, p.max_attempts)).await;
        });
        let me = self.clone();
        tokio::spawn(async move {
            if let Some(e) = me.tasks.write().await.get_mut(&id) {
                e.handle = Some(handle);
            }
        });
    }

    /// Rescue mode: move the boot volume of a (broken) instance onto a helper instance
    /// as a data disk ("enter"), or put it back and boot the instance ("exit").
    pub async fn start_rescue(&self, acc: AccountConfig, region: String, notify_cfg: NotifyConfig, p: RescueParams) -> Result<TaskView> {
        anyhow::ensure!(p.mode == "enter" || p.mode == "exit", "mode 只能是 enter / exit");
        if p.mode == "enter" {
            anyhow::ensure!(p.helper_id != p.instance_id, "救援机不能是故障实例本身");
        } else {
            anyhow::ensure!(p.boot_volume_id.is_some() && p.attachment_id.is_some(), "缺少救援记录（引导卷 / 挂载 ID）");
        }
        let busy = self.tasks.read().await.values().any(|e| {
            e.view.status == "RUNNING" && e.view.kind.starts_with("RESCUE") && e.view.params.get("instance_id").and_then(Value::as_str) == Some(&p.instance_id)
        });
        anyhow::ensure!(!busy, "这台实例已有正在进行的救援任务");
        let id = Uuid::new_v4().to_string();
        let view = TaskView {
            id: id.clone(),
            kind: if p.mode == "enter" { "RESCUE".into() } else { "RESCUE_EXIT".into() },
            title: format!("{} · {}", if p.mode == "enter" { "进入救援" } else { "结束救援" }, p.instance_name),
            account_id: acc.id.clone(),
            account_name: acc.label(),
            region: region.clone(),
            status: "RUNNING".into(),
            attempts: 0,
            started_at: Utc::now().to_rfc3339(),
            finished_at: None,
            next_run_at: None,
            last_error: None,
            result: Value::Null,
            params: serde_json::to_value(&p)?,
            logs: vec![],
        };
        self.tasks.write().await.insert(id.clone(), Entry { view: view.clone(), handle: None });
        self.persist().await;
        let me = self.clone();
        let id2 = id.clone();
        let handle = tokio::spawn(async move {
            let res = async {
                let c = OciClient::new(acc.clone())?.with_region(&region);
                if p.mode == "enter" {
                    rescue_enter(&me, &id2, &c, &p).await
                } else {
                    rescue_exit(&me, &id2, &c, &p).await
                }
            }
            .await;
            let ok = res.is_ok();
            me.update(&id2, |t| {
                t.finished_at = Some(Utc::now().to_rfc3339());
                match res {
                    Ok(v) => {
                        t.status = "SUCCEEDED".into();
                        t.result = v;
                    }
                    Err(e) => {
                        t.status = "FAILED".into();
                        t.last_error = Some(format!("{:#}", e));
                        push_log(t, format!("❌ {:#}", e));
                    }
                }
            })
            .await;
            me.persist().await;
            if let Some(v) = me.get(&id2).await {
                let _ = notify::send_notification(
                    &notify_cfg,
                    if ok { "救援任务完成" } else { "救援任务失败" },
                    &format!("{}\n{}", v.title, v.logs.last().cloned().unwrap_or_default()),
                )
                .await;
            }
        });
        if let Some(e) = self.tasks.write().await.get_mut(&id) {
            e.handle = Some(handle);
        }
        Ok(view)
    }

    async fn log(&self, id: &str, msg: impl Into<String>) {
        let m = msg.into();
        self.update(id, |t| push_log(t, m)).await;
        self.persist().await;
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RescueParams {
    /// "enter" | "exit"
    pub mode: String,
    pub instance_id: String,
    #[serde(default)]
    pub instance_name: String,
    pub helper_id: String,
    #[serde(default)]
    pub helper_name: String,
    /// exit only
    #[serde(default)]
    pub boot_volume_id: Option<String>,
    /// exit only: volume attachment of the boot volume on the helper
    #[serde(default)]
    pub attachment_id: Option<String>,
}

async fn wait_for<F, Fut>(what: &str, timeout_s: u64, mut check: F) -> Result<()>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<bool>>,
{
    let start = std::time::Instant::now();
    loop {
        if check().await.unwrap_or(false) {
            return Ok(());
        }
        anyhow::ensure!(start.elapsed().as_secs() < timeout_s, "等待{}超时（{} 秒）", what, timeout_s);
        tokio::time::sleep(std::time::Duration::from_secs(5)).await;
    }
}

fn state_of(v: &Value) -> String {
    v.get("lifecycleState").and_then(Value::as_str).unwrap_or("").to_string()
}

async fn stop_and_wait(me: &TaskManager, id: &str, c: &OciClient, inst: &str, name: &str) -> Result<()> {
    let st = state_of(&blockstore::get_instance(c, inst).await?);
    if st == "STOPPED" {
        return Ok(());
    }
    me.log(id, format!("关闭实例 {}（当前 {}）", name, st)).await;
    if st == "RUNNING" {
        compute::instance_action(c, inst, "SOFTSTOP").await?;
    }
    let soft = wait_for("实例关机", 240, || async { Ok(state_of(&blockstore::get_instance(c, inst).await?) == "STOPPED") }).await;
    if soft.is_err() {
        me.log(id, "软关机超时，改为强制关机").await;
        compute::instance_action(c, inst, "STOP").await?;
        wait_for("实例关机", 300, || async { Ok(state_of(&blockstore::get_instance(c, inst).await?) == "STOPPED") }).await?;
    }
    me.log(id, "实例已停止").await;
    Ok(())
}

async fn rescue_enter(me: &TaskManager, id: &str, c: &OciClient, p: &RescueParams) -> Result<Value> {
    let target = blockstore::get_instance(c, &p.instance_id).await?;
    let helper = blockstore::get_instance(c, &p.helper_id).await?;
    let ad = target.get("availabilityDomain").and_then(Value::as_str).unwrap_or("").to_string();
    anyhow::ensure!(
        helper.get("availabilityDomain").and_then(Value::as_str) == Some(ad.as_str()),
        "救援机必须和故障实例在同一个可用域（{}）",
        crate::oci::short_ad(&ad)
    );
    anyhow::ensure!(state_of(&helper) == "RUNNING", "救援机需要处于运行状态");

    stop_and_wait(me, id, c, &p.instance_id, &p.instance_name).await?;

    let att = blockstore::boot_attachment_of(c, &p.instance_id, &ad).await?;
    let bv = att.get("bootVolumeId").and_then(Value::as_str).unwrap_or("").to_string();
    let att_id = att.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    me.log(id, format!("分离引导卷 {}", &bv[bv.len().saturating_sub(10)..])).await;
    blockstore::detach_boot_volume(c, &att_id).await?;
    wait_for("引导卷分离", 300, || async { Ok(state_of(&blockstore::get_boot_attachment(c, &att_id).await?) == "DETACHED") }).await?;
    me.log(id, "引导卷已分离").await;

    me.log(id, format!("把引导卷作为数据盘挂到救援机 {}", p.helper_name)).await;
    let va = blockstore::attach_volume(c, &p.helper_id, &bv, false).await?;
    let va_id = va.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    wait_for("挂载到救援机", 300, || async { Ok(state_of(&blockstore::get_volume_attachment(c, &va_id).await?) == "ATTACHED") }).await?;
    me.log(
        id,
        "✅ 已挂载。SSH 登录救援机后执行 lsblk 找到新磁盘（通常是 /dev/sdb），例如：sudo mkdir -p /mnt/rescue && sudo mount /dev/sdb1 /mnt/rescue。修复完成后先 umount，再在面板点「结束救援」",
    )
    .await;
    Ok(serde_json::json!({ "boot_volume_id": bv, "attachment_id": va_id, "helper_id": p.helper_id, "helper_name": p.helper_name }))
}

async fn rescue_exit(me: &TaskManager, id: &str, c: &OciClient, p: &RescueParams) -> Result<Value> {
    let bv = p.boot_volume_id.clone().unwrap_or_default();
    let va_id = p.attachment_id.clone().unwrap_or_default();
    me.log(id, format!("从救援机 {} 卸载磁盘（请确认已在救援机内 umount）", p.helper_name)).await;
    let cur = blockstore::get_volume_attachment(c, &va_id).await;
    if cur.as_ref().map(|v| state_of(v) != "DETACHED").unwrap_or(false) {
        blockstore::detach_volume(c, &va_id).await?;
        wait_for("从救援机卸载", 300, || async { Ok(state_of(&blockstore::get_volume_attachment(c, &va_id).await?) == "DETACHED") }).await?;
    }
    me.log(id, "已从救援机卸载").await;
    stop_and_wait(me, id, c, &p.instance_id, &p.instance_name).await?;
    me.log(id, "把引导卷装回原实例").await;
    let ba = blockstore::attach_boot_volume(c, &p.instance_id, &bv).await?;
    let ba_id = ba.get("id").and_then(Value::as_str).unwrap_or("").to_string();
    wait_for("引导卷装回", 300, || async { Ok(state_of(&blockstore::get_boot_attachment(c, &ba_id).await?) == "ATTACHED") }).await?;
    me.log(id, "引导卷已装回，正在开机").await;
    compute::instance_action(c, &p.instance_id, "START").await?;
    me.log(id, "✅ 已发送开机指令，救援结束").await;
    Ok(serde_json::json!({ "done": true }))
}
