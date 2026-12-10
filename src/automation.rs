//! Panel-side automation: event bus, workflows, scheduled snapshots, DDNS sync, egress guard.
use crate::api::AppState;
use crate::config::{AccountConfig, InstanceRef, WfAction, WfTrigger, Workflow};
use crate::oci::{OciClient, blockstore, compute, monitoring, network};
use crate::{ddns, notify};
use chrono::{DateTime, Duration, FixedOffset, Timelike, Utc};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::OnceLock;
use tokio::sync::{Notify, mpsc};

// ---------------------------------------------------------------- event bus

#[derive(Debug, Clone, Serialize)]
pub struct Event {
    /// instance_stopped | egress_exceeded | grab_succeeded | ip_changed | account_failed | schedule
    pub kind: String,
    pub account_id: String,
    pub account_name: String,
    pub region: String,
    pub instance_id: Option<String>,
    pub instance_name: Option<String>,
    pub ip: Option<String>,
    pub detail: String,
}

impl Event {
    pub fn new(kind: &str, acc: &AccountConfig, region: &str) -> Self {
        Self {
            kind: kind.into(),
            account_id: acc.id.clone(),
            account_name: acc.label(),
            region: region.into(),
            instance_id: None,
            instance_name: None,
            ip: None,
            detail: String::new(),
        }
    }
    pub fn instance(mut self, id: &str, name: &str) -> Self {
        self.instance_id = Some(id.into());
        self.instance_name = Some(name.into());
        self
    }
    pub fn ip(mut self, ip: Option<String>) -> Self {
        self.ip = ip;
        self
    }
    pub fn detail(mut self, d: impl Into<String>) -> Self {
        self.detail = d.into();
        self
    }
}

static BUS: OnceLock<mpsc::UnboundedSender<Event>> = OnceLock::new();
static DDNS_KICK: OnceLock<Notify> = OnceLock::new();

pub fn emit(e: Event) {
    if let Some(tx) = BUS.get() {
        let _ = tx.send(e);
    }
}

/// Ask the DDNS loop to re-check now (e.g. right after an IP change).
pub fn kick_ddns() {
    DDNS_KICK.get_or_init(Notify::new).notify_one();
}

fn bj() -> FixedOffset {
    FixedOffset::east_opt(8 * 3600).unwrap()
}

fn parse_time(s: &Option<String>) -> Option<DateTime<Utc>> {
    s.as_deref().and_then(|t| DateTime::parse_from_rfc3339(t).ok()).map(|t| t.with_timezone(&Utc))
}

pub fn spawn(state: AppState) {
    let (tx, mut rx) = mpsc::unbounded_channel::<Event>();
    let _ = BUS.set(tx);

    // Event consumer -> workflows
    let st = state.clone();
    tokio::spawn(async move {
        while let Some(ev) = rx.recv().await {
            let flows: Vec<Workflow> = st.config.read().await.automation.workflows.clone();
            for wf in flows.into_iter().filter(|w| w.enabled && matches_event(w, &ev)) {
                let st2 = st.clone();
                let ev2 = ev.clone();
                tokio::spawn(async move { run_workflow(&st2, &wf, &ev2).await });
            }
        }
    });

    // Minute ticker: schedules + snapshots
    let st = state.clone();
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            run_schedules(&st).await;
            run_snapshots(&st).await;
        }
    });

    // DDNS: every 5 minutes or when kicked
    let st = state.clone();
    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(20)).await;
        loop {
            let _ = sync_ddns(&st, None, false).await;
            let kick = DDNS_KICK.get_or_init(Notify::new);
            tokio::select! {
                _ = tokio::time::sleep(std::time::Duration::from_secs(300)) => {}
                _ = kick.notified() => { tokio::time::sleep(std::time::Duration::from_secs(15)).await; }
            }
        }
    });

    // Egress guard: hourly
    let st = state;
    tokio::spawn(async move {
        let mut alerted: HashSet<String> = HashSet::new();
        tokio::time::sleep(std::time::Duration::from_secs(90)).await;
        loop {
            run_egress_guard(&st, &mut alerted).await;
            tokio::time::sleep(std::time::Duration::from_secs(3600)).await;
        }
    });
}

// ---------------------------------------------------------------- workflows

fn trigger_kind(t: &WfTrigger) -> &'static str {
    match t {
        WfTrigger::Schedule { .. } => "schedule",
        WfTrigger::InstanceStopped => "instance_stopped",
        WfTrigger::EgressExceeded => "egress_exceeded",
        WfTrigger::GrabSucceeded => "grab_succeeded",
        WfTrigger::IpChanged => "ip_changed",
        WfTrigger::AccountFailed => "account_failed",
    }
}

fn matches_event(w: &Workflow, ev: &Event) -> bool {
    if trigger_kind(&w.trigger) != ev.kind || ev.kind == "schedule" {
        return false;
    }
    if !w.account_ids.is_empty() && !w.account_ids.contains(&ev.account_id) {
        return false;
    }
    let m = w.instance_match.trim().to_lowercase();
    m.is_empty() || ev.instance_name.as_deref().map(|n| n.to_lowercase().contains(&m)).unwrap_or(false)
}

fn render(tpl: &str, ev: &Event) -> String {
    tpl.replace("{account}", &ev.account_name)
        .replace("{region}", &ev.region)
        .replace("{instance}", ev.instance_name.as_deref().unwrap_or("-"))
        .replace("{ip}", ev.ip.as_deref().unwrap_or("-"))
        .replace("{event}", &ev.kind)
        .replace("{detail}", &ev.detail)
        .replace("{time}", &Utc::now().with_timezone(&bj()).format("%Y-%m-%d %H:%M").to_string())
}

fn event_title(kind: &str) -> &'static str {
    match kind {
        "instance_stopped" => "实例意外停止",
        "egress_exceeded" => "出站流量超限",
        "grab_succeeded" => "抢机成功",
        "ip_changed" => "公网 IP 变化",
        "account_failed" => "账号异常",
        _ => "定时任务",
    }
}

async fn resolve_target(st: &AppState, target: &Option<InstanceRef>, ev: &Event) -> anyhow::Result<(OciClient, String, String)> {
    let (acc_id, region, inst, name) = match target {
        Some(t) => (t.account_id.clone(), t.region.clone(), t.instance_id.clone(), t.instance_name.clone()),
        None => (
            ev.account_id.clone(),
            ev.region.clone(),
            ev.instance_id.clone().ok_or_else(|| anyhow::anyhow!("该触发器不带实例，请在动作里指定目标实例"))?,
            ev.instance_name.clone().unwrap_or_default(),
        ),
    };
    let acc = crate::api::find_account(st, &acc_id).await?;
    Ok((OciClient::new(acc)?.with_region(&region), inst, name))
}

async fn run_action(st: &AppState, a: &WfAction, ev: &Event) -> anyhow::Result<String> {
    match a {
        WfAction::Notify { title, message } => {
            let t = if title.trim().is_empty() { event_title(&ev.kind).to_string() } else { render(title, ev) };
            let default_msg = "账号: {account} ({region})\n实例: {instance}\nIP: {ip}\n{detail}";
            let m = render(if message.trim().is_empty() { default_msg } else { message }, ev);
            let cfg = st.config.read().await.notify.clone();
            let r = notify::send_notification(&cfg, &t, &m).await?;
            Ok(format!("通知 {}", r.join("；")))
        }
        WfAction::Power { action, target } => {
            let (c, inst, name) = resolve_target(st, target, ev).await?;
            crate::api::mark_manual(st, &inst).await;
            compute::instance_action(&c, &inst, action).await?;
            Ok(format!("{} {}", action, name))
        }
        WfAction::ChangeIp { target } => {
            let (c, inst, name) = resolve_target(st, target, ev).await?;
            let r = network::change_public_ip(&c, &inst).await?;
            kick_ddns();
            Ok(format!("{} 换 IP → {}", name, r.new_ip))
        }
        WfAction::DdnsSync => {
            let n = sync_ddns(st, None, true).await?;
            Ok(format!("DDNS 同步 {} 条", n))
        }
        WfAction::Webhook { url, body } => {
            let payload = if body.trim().is_empty() { serde_json::to_string(ev)? } else { render(body, ev) };
            let r = reqwest::Client::builder()
                .timeout(std::time::Duration::from_secs(15))
                .build()?
                .post(url.trim())
                .header("content-type", "application/json")
                .body(payload)
                .send()
                .await?;
            Ok(format!("Webhook HTTP {}", r.status().as_u16()))
        }
    }
}

pub async fn run_workflow(st: &AppState, wf: &Workflow, ev: &Event) -> String {
    let mut out = Vec::new();
    for a in &wf.actions {
        match run_action(st, a, ev).await {
            Ok(m) => out.push(format!("✓ {}", m)),
            Err(e) => {
                out.push(format!("✗ {:#}", e));
                break;
            }
        }
    }
    let summary = out.join("\n");
    let mut cfg = st.config.write().await;
    if let Some(w) = cfg.automation.workflows.iter_mut().find(|w| w.id == wf.id) {
        w.last_run_at = Some(Utc::now().to_rfc3339());
        w.last_result = Some(summary.clone());
    }
    let _ = crate::api::save(st, &cfg).await;
    summary
}

async fn run_schedules(st: &AppState) {
    let flows: Vec<Workflow> = st.config.read().await.automation.workflows.clone();
    let now = Utc::now();
    let local = now.with_timezone(&bj());
    for wf in flows.into_iter().filter(|w| w.enabled) {
        let WfTrigger::Schedule { every_min, daily_at } = &wf.trigger else { continue };
        let last = parse_time(&wf.last_run_at);
        let due = if *every_min > 0 {
            last.map(|l| now - l >= Duration::minutes(*every_min as i64) - Duration::seconds(20)).unwrap_or(true)
        } else if let Some((h, m)) = daily_at.split_once(':') {
            let (h, m) = (h.trim().parse::<u32>().unwrap_or(99), m.trim().parse::<u32>().unwrap_or(99));
            local.hour() == h && local.minute() == m && last.map(|l| now - l > Duration::minutes(5)).unwrap_or(true)
        } else {
            false
        };
        if !due {
            continue;
        }
        let ev = Event {
            kind: "schedule".into(),
            account_id: String::new(),
            account_name: "-".into(),
            region: "-".into(),
            instance_id: None,
            instance_name: None,
            ip: None,
            detail: format!("定时任务「{}」", wf.name),
        };
        let st2 = st.clone();
        tokio::spawn(async move { run_workflow(&st2, &wf, &ev).await });
    }
}

// ---------------------------------------------------------------- snapshots

pub fn snapshot_prefix(policy_id: &str) -> String {
    format!("auto-{}-", &policy_id[..policy_id.len().min(8)])
}

async fn run_snapshots(st: &AppState) {
    let (policies, accounts) = {
        let c = st.config.read().await;
        (c.automation.snapshots.clone(), c.accounts.clone())
    };
    let now = Utc::now();
    let local_hour = now.with_timezone(&bj()).hour();
    for p in policies.into_iter().filter(|p| p.enabled) {
        let last = parse_time(&p.last_run_at);
        let elapsed_ok = last.map(|l| now - l >= Duration::hours(p.every_hours.max(1) as i64) - Duration::minutes(59)).unwrap_or(true);
        let hour_ok = p.every_hours < 24 || p.at_hour.map(|h| h == local_hour).unwrap_or(true);
        if !(elapsed_ok && hour_ok) {
            continue;
        }
        let Some(acc) = accounts.iter().find(|a| a.id == p.account_id).cloned() else { continue };
        let res = run_snapshot_policy(&acc, &p).await;
        let mut cfg = st.config.write().await;
        if let Some(x) = cfg.automation.snapshots.iter_mut().find(|x| x.id == p.id) {
            x.last_run_at = Some(Utc::now().to_rfc3339());
            x.last_result = Some(match &res {
                Ok(m) => m.clone(),
                Err(e) => format!("失败：{:#}", e),
            });
        }
        let _ = crate::api::save(st, &cfg).await;
        if let Err(e) = res {
            let ncfg = cfg.notify.clone();
            drop(cfg);
            let _ = notify::send_notification(&ncfg, "定时快照失败", &format!("{} / {}：{:#}", acc.label(), p.volume_name, e)).await;
        }
    }
}

pub async fn run_snapshot_policy(acc: &AccountConfig, p: &crate::config::SnapshotPolicy) -> anyhow::Result<String> {
    let c = OciClient::new(acc.clone())?.with_region(&p.region);
    let prefix = snapshot_prefix(&p.id);
    let name = format!("{}{}", prefix, Utc::now().with_timezone(&bj()).format("%Y%m%d-%H%M"));
    blockstore::create_backup(&c, &p.volume_kind, &p.volume_id, &name, false).await?;
    // Retention: keep the newest `keep` (the one just created included).
    let mut mine: Vec<_> = blockstore::list_backups(&c)
        .await?
        .into_iter()
        .filter(|b| b.source_id == p.volume_id && b.display_name.starts_with(&prefix))
        .collect();
    mine.sort_by(|a, b| b.time_created.cmp(&a.time_created));
    let mut deleted = 0;
    for old in mine.iter().skip(p.keep.max(1) as usize).filter(|b| b.lifecycle_state == "AVAILABLE") {
        if blockstore::delete_backup(&c, &old.kind, &old.id).await.is_ok() {
            deleted += 1;
        }
    }
    Ok(format!("已创建 {}{}", name, if deleted > 0 { format!("，清理旧备份 {} 个", deleted) } else { String::new() }))
}

// ---------------------------------------------------------------- DDNS

/// Sync DDNS records (all, or only those for one instance). Returns how many were checked.
pub async fn sync_ddns(st: &AppState, only_record: Option<&str>, force: bool) -> anyhow::Result<usize> {
    let (records, providers, accounts) = {
        let c = st.config.read().await;
        (c.automation.ddns_records.clone(), c.automation.dns_providers.clone(), c.accounts.clone())
    };
    let mut n = 0;
    for r in records.into_iter().filter(|r| (r.enabled || only_record.is_some()) && only_record.map(|id| id == r.id).unwrap_or(true)) {
        n += 1;
        let res: anyhow::Result<(String, Option<String>)> = async {
            let p = providers.iter().find(|p| p.id == r.provider_id).ok_or_else(|| anyhow::anyhow!("DNS 服务商已删除"))?;
            let acc = accounts.iter().find(|a| a.id == r.account_id).ok_or_else(|| anyhow::anyhow!("账号已删除"))?;
            let c = OciClient::new(acc.clone())?.with_region(&r.region);
            let (v4, v6) = ddns::instance_ips(&c, &r.instance_id).await?;
            let ip = if r.record_type == "AAAA" { v6 } else { v4 }.ok_or_else(|| anyhow::anyhow!("实例当前没有{}公网地址", if r.record_type == "AAAA" { " IPv6 " } else { " IPv4 " }))?;
            let unchanged = r.last_ip.as_deref() == Some(ip.as_str()) && r.last_result.as_deref().map(|x| !x.starts_with("失败")).unwrap_or(false);
            if unchanged && !force {
                return Ok((String::new(), Some(ip)));
            }
            Ok((ddns::upsert(p, &r, &ip).await?, Some(ip)))
        }
        .await;
        if matches!(&res, Ok((m, _)) if m.is_empty()) {
            continue;
        }
        let mut cfg = st.config.write().await;
        if let Some(x) = cfg.automation.ddns_records.iter_mut().find(|x| x.id == r.id) {
            x.last_sync_at = Some(Utc::now().to_rfc3339());
            match &res {
                Ok((m, ip)) => {
                    x.last_result = Some(m.clone());
                    x.last_ip = ip.clone();
                }
                Err(e) => x.last_result = Some(format!("失败：{:#}", e)),
            }
        }
        let _ = crate::api::save(st, &cfg).await;
    }
    Ok(n)
}

// ---------------------------------------------------------------- egress guard

async fn run_egress_guard(st: &AppState, alerted: &mut HashSet<String>) {
    let (guard, accounts, ncfg) = {
        let c = st.config.read().await;
        (c.automation.egress.clone(), c.accounts.clone(), c.notify.clone())
    };
    if !guard.enabled {
        return;
    }
    let month = Utc::now().format("%Y-%m").to_string();
    const GB: f64 = 1024.0 * 1024.0 * 1024.0;
    for acc in accounts {
        let Ok(base) = OciClient::new(acc.clone()) else { continue };
        let mut total = 0.0;
        let mut items = Vec::new();
        for r in acc.regions() {
            if let Ok(rep) = monitoring::monthly_egress(&base.with_region(&r)).await {
                total += rep.total_bytes;
                items.extend(rep.items.into_iter().map(|i| (r.clone(), i)));
            }
        }
        // Per-instance threshold
        if guard.instance_threshold_gb > 0.0 {
            for (region, it) in &items {
                let (Some(iid), Some(name)) = (&it.instance_id, &it.instance_name) else { continue };
                if it.bytes / GB < guard.instance_threshold_gb {
                    continue;
                }
                let key = format!("{}:{}", month, iid);
                if !alerted.insert(key) {
                    continue;
                }
                let mut detail = format!("实例 {} 本月出站 {:.1} GB，超过阈值 {} GB", name, it.bytes / GB, guard.instance_threshold_gb);
                if guard.stop_instances {
                    crate::api::mark_manual(st, iid).await;
                    match compute::instance_action(&base.with_region(region), iid, "SOFTSTOP").await {
                        Ok(_) => detail.push_str("，已自动关机"),
                        Err(e) => detail.push_str(&format!("，自动关机失败：{:#}", e)),
                    }
                }
                let _ = notify::send_notification(&ncfg, "出站流量超限 ⛔", &format!("{} ({})\n{}", acc.label(), region, detail)).await;
                emit(Event::new("egress_exceeded", &acc, region).instance(iid, name).detail(detail));
            }
        }
        // Per-account threshold
        if total / GB >= guard.account_threshold_gb && alerted.insert(format!("{}:{}", month, acc.id)) {
            let mut detail = format!("账号本月出站 {:.1} GB，超过阈值 {} GB", total / GB, guard.account_threshold_gb);
            if guard.stop_instances {
                let mut stopped = 0;
                for (region, it) in &items {
                    if let Some(iid) = &it.instance_id {
                        crate::api::mark_manual(st, iid).await;
                        if compute::instance_action(&base.with_region(region), iid, "SOFTSTOP").await.is_ok() {
                            stopped += 1;
                        }
                    }
                }
                detail.push_str(&format!("，已关停 {} 台实例", stopped));
            }
            let _ = notify::send_notification(&ncfg, "出站流量超限 ⛔", &format!("{}\n{}", acc.label(), detail)).await;
            emit(Event::new("egress_exceeded", &acc, &acc.region).detail(detail));
        }
    }
}

pub fn test_event() -> Event {
    Event {
        kind: "test".into(),
        account_id: String::new(),
        account_name: "测试账号".into(),
        region: "eu-frankfurt-1".into(),
        instance_id: None,
        instance_name: Some("test-instance".into()),
        ip: Some("203.0.113.10".into()),
        detail: "这是一次手动测试运行".into(),
    }
}
