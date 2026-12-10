//! Two-way Telegram bot: long-polls getUpdates and answers commands from the configured chat only.
use crate::api::AppState;
use crate::config::AccountConfig;
use crate::oci::{OciClient, compute, identity, monitoring, network};
use anyhow::Result;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Clone)]
struct Item {
    acc: AccountConfig,
    inst: compute::InstanceInfo,
}

struct Bot {
    http: reqwest::Client,
    token: String,
    chat: String,
    /// last /list result, indexed from 1
    cache: Vec<Item>,
}

const HELP: &str = "OCI Pilot 机器人\n\n/list 实例列表（点按钮操作）\n/status 账号健康\n/jobs 抢机任务\n/traffic 本月出站流量\n/help 帮助";

impl Bot {
    async fn call(&self, method: &str, body: Value) -> Result<Value> {
        let v: Value = self
            .http
            .post(format!("https://api.telegram.org/bot{}/{}", self.token, method))
            .json(&body)
            .send()
            .await?
            .json()
            .await?;
        Ok(v)
    }

    async fn send(&self, text: &str, kb: Option<Value>) {
        let mut b = json!({ "chat_id": self.chat, "text": text, "disable_web_page_preview": true });
        if let Some(k) = kb {
            b["reply_markup"] = json!({ "inline_keyboard": k });
        }
        let _ = self.call("sendMessage", b).await;
    }

    async fn edit(&self, msg_id: i64, text: &str, kb: Option<Value>) {
        let mut b = json!({ "chat_id": self.chat, "message_id": msg_id, "text": text, "disable_web_page_preview": true });
        if let Some(k) = kb {
            b["reply_markup"] = json!({ "inline_keyboard": k });
        }
        let _ = self.call("editMessageText", b).await;
    }
}

fn state_icon(s: &str) -> &'static str {
    match s {
        "RUNNING" => "🟢",
        "STOPPED" => "⚪",
        "STOPPING" | "STARTING" | "PROVISIONING" => "🟡",
        _ => "🔴",
    }
}

fn card(i: usize, it: &Item) -> String {
    format!(
        "#{} {} {}\n状态: {}\n公网 IP: {}\n规格: {} {}C/{}G\n账号: {} · {}",
        i,
        state_icon(&it.inst.lifecycle_state),
        it.inst.display_name,
        it.inst.lifecycle_state,
        it.inst.public_ip.as_deref().unwrap_or("无"),
        it.inst.shape.replace("VM.Standard.", ""),
        it.inst.ocpus,
        it.inst.memory_in_gbs,
        it.acc.label(),
        it.inst.region
    )
}

fn card_kb(i: usize) -> Value {
    json!([
        [{ "text": "▶ 开机", "callback_data": format!("a:{}:START", i) }, { "text": "⏹ 关机", "callback_data": format!("c:{}:SOFTSTOP", i) }, { "text": "🔄 重启", "callback_data": format!("c:{}:SOFTRESET", i) }],
        [{ "text": "🌐 换 IP", "callback_data": format!("c:{}:CHANGEIP", i) }, { "text": "↻ 刷新", "callback_data": format!("i:{}", i) }, { "text": "« 列表", "callback_data": "list" }]
    ])
}

async fn load_items(st: &AppState) -> Vec<Item> {
    let accounts = st.config.read().await.accounts.clone();
    let mut set = tokio::task::JoinSet::new();
    for acc in accounts {
        set.spawn(async move {
            let insts = crate::api::instances_for(&acc, &None).await.unwrap_or_default();
            insts.into_iter().map(|inst| Item { acc: acc.clone(), inst }).collect::<Vec<_>>()
        });
    }
    let mut out = Vec::new();
    while let Some(Ok(mut v)) = set.join_next().await {
        out.append(&mut v);
    }
    out.retain(|i| i.inst.lifecycle_state != "TERMINATED");
    out.sort_by(|a, b| a.acc.label().cmp(&b.acc.label()).then(a.inst.display_name.cmp(&b.inst.display_name)));
    out
}

async fn list_text(bot: &mut Bot, st: &AppState) -> (String, Value) {
    bot.cache = load_items(st).await;
    if bot.cache.is_empty() {
        return ("没有实例".into(), json!([]));
    }
    let mut lines = vec![format!("共 {} 台实例：", bot.cache.len())];
    let mut kb = Vec::new();
    let mut row = Vec::new();
    for (n, it) in bot.cache.iter().enumerate() {
        let i = n + 1;
        lines.push(format!(
            "{}. {} {} · {}",
            i,
            state_icon(&it.inst.lifecycle_state),
            it.inst.display_name,
            it.inst.public_ip.as_deref().unwrap_or("无 IP")
        ));
        row.push(json!({ "text": format!("{}", i), "callback_data": format!("i:{}", i) }));
        if row.len() == 6 {
            kb.push(Value::Array(std::mem::take(&mut row)));
        }
    }
    if !row.is_empty() {
        kb.push(Value::Array(row));
    }
    (lines.join("\n"), Value::Array(kb))
}

async fn status_text(st: &AppState) -> String {
    let accounts = st.config.read().await.accounts.clone();
    let mut set = tokio::task::JoinSet::new();
    for acc in accounts {
        set.spawn(async move {
            let r = match OciClient::new(acc.clone()) {
                Ok(c) => identity::health_check(&c).await.status,
                Err(_) => "ERROR".into(),
            };
            (acc.label(), r)
        });
    }
    let mut lines = Vec::new();
    while let Some(Ok((n, s))) = set.join_next().await {
        lines.push(format!("{} {} {}", if s == "ALIVE" { "✅" } else { "❌" }, n, s));
    }
    lines.sort();
    if lines.is_empty() { "没有账号".into() } else { lines.join("\n") }
}

async fn jobs_text(st: &AppState) -> String {
    let jobs = st.grabber.list_jobs().await;
    let running: Vec<_> = jobs.iter().filter(|j| j.status == "RUNNING").collect();
    if jobs.is_empty() {
        return "没有抢机任务".into();
    }
    let mut lines = vec![format!("抢机任务：运行中 {} / 共 {}", running.len(), jobs.len())];
    for j in jobs.iter().take(15) {
        lines.push(format!("• {} {} {}C/{}G · {} 次 · {}", j.account_name, j.status, j.ocpus, j.memory_in_gbs, j.attempts, j.public_ip.as_deref().unwrap_or("")));
    }
    lines.join("\n")
}

async fn traffic_text(st: &AppState) -> String {
    let accounts = st.config.read().await.accounts.clone();
    let mut lines = vec!["本月出站流量（UTC 月初起）：".to_string()];
    for acc in accounts {
        let Ok(base) = OciClient::new(acc.clone()) else { continue };
        let mut total = 0.0;
        for r in acc.regions() {
            if let Ok(rep) = monitoring::monthly_egress(&base.with_region(&r)).await {
                total += rep.total_bytes;
            }
        }
        lines.push(format!("• {}: {:.2} GB", acc.label(), total / 1024f64.powi(3)));
    }
    lines.join("\n")
}

async fn do_action(st: &AppState, it: &Item, action: &str) -> String {
    let Ok(c) = OciClient::new(it.acc.clone()).map(|c| c.with_region(&it.inst.region)) else { return "账号凭证无效".into() };
    if action == "CHANGEIP" {
        return match network::change_public_ip(&c, &it.inst.id).await {
            Ok(r) => {
                crate::automation::kick_ddns();
                crate::automation::emit(
                    crate::automation::Event::new("ip_changed", &it.acc, &it.inst.region)
                        .instance(&it.inst.id, &it.inst.display_name)
                        .ip(Some(r.new_ip.clone()))
                        .detail(format!("Telegram 换 IP：{} → {}", r.old_ip.as_deref().unwrap_or("无"), r.new_ip)),
                );
                format!("✅ 新 IP: {}", r.new_ip)
            }
            Err(e) => format!("❌ {:#}", e),
        };
    }
    crate::api::mark_manual(st, &it.inst.id).await;
    match compute::instance_action(&c, &it.inst.id, action).await {
        Ok(_) => format!("✅ 已发送 {}", action),
        Err(e) => format!("❌ {:#}", e),
    }
}

async fn handle_callback(bot: &mut Bot, st: &AppState, data: &str, msg_id: i64) {
    if data == "list" {
        let (t, kb) = list_text(bot, st).await;
        bot.edit(msg_id, &t, Some(kb)).await;
        return;
    }
    let parts: Vec<&str> = data.split(':').collect();
    let idx: usize = parts.get(1).and_then(|x| x.parse().ok()).unwrap_or(0);
    if bot.cache.is_empty() {
        bot.cache = load_items(st).await;
    }
    let Some(it) = idx.checked_sub(1).and_then(|i| bot.cache.get(i)).cloned() else {
        bot.edit(msg_id, "列表已过期，请重新 /list", None).await;
        return;
    };
    match parts[0] {
        "i" => {
            // refresh this instance
            let fresh = crate::api::instances_for(&it.acc, &Some(it.inst.region.clone())).await.ok().and_then(|l| l.into_iter().find(|x| x.id == it.inst.id));
            let it = Item { inst: fresh.unwrap_or(it.inst), acc: it.acc };
            bot.cache[idx - 1] = it.clone();
            bot.edit(msg_id, &card(idx, &it), Some(card_kb(idx))).await;
        }
        "c" => {
            let action = parts.get(2).copied().unwrap_or("");
            let label = match action {
                "SOFTSTOP" => "关机",
                "SOFTRESET" => "重启",
                "CHANGEIP" => "更换公网 IP",
                _ => action,
            };
            let kb = json!([[{ "text": format!("确认{}", label), "callback_data": format!("a:{}:{}", idx, action) }, { "text": "取消", "callback_data": format!("i:{}", idx) }]]);
            bot.edit(msg_id, &format!("{}\n\n⚠️ 确认对 {} 执行「{}」？", card(idx, &it), it.inst.display_name, label), Some(kb)).await;
        }
        "a" => {
            let action = parts.get(2).copied().unwrap_or("");
            bot.edit(msg_id, &format!("{}\n\n⏳ 执行中…", card(idx, &it)), None).await;
            let r = do_action(st, &it, action).await;
            bot.edit(msg_id, &format!("{}\n\n{}", card(idx, &it), r), Some(card_kb(idx))).await;
        }
        _ => {}
    }
}

async fn handle_text(bot: &mut Bot, st: &AppState, text: &str) {
    let cmd = text.split_whitespace().next().unwrap_or("").split('@').next().unwrap_or("");
    match cmd {
        "/list" | "/ls" => {
            let (t, kb) = list_text(bot, st).await;
            bot.send(&t, Some(kb)).await;
        }
        "/status" => bot.send(&status_text(st).await, None).await,
        "/jobs" => bot.send(&jobs_text(st).await, None).await,
        "/traffic" => {
            bot.send("⏳ 查询中…", None).await;
            bot.send(&traffic_text(st).await, None).await;
        }
        _ => {
            let kb = json!([[{ "text": "实例列表", "callback_data": "list" }]]);
            bot.send(HELP, Some(kb)).await;
        }
    }
}

pub fn spawn(st: AppState) {
    tokio::spawn(async move {
        let http = reqwest::Client::builder().timeout(std::time::Duration::from_secs(70)).build().unwrap_or_default();
        let mut offset: i64 = 0;
        let mut bot: Option<Bot> = None;
        let mut registered: HashMap<String, bool> = HashMap::new();
        loop {
            let (token, chat, enabled) = {
                let c = st.config.read().await;
                (c.notify.telegram_bot_token.trim().to_string(), c.notify.telegram_chat_id.trim().to_string(), c.notify.telegram_commands)
            };
            if !enabled || token.is_empty() || chat.is_empty() {
                bot = None;
                tokio::time::sleep(std::time::Duration::from_secs(15)).await;
                continue;
            }
            if bot.as_ref().map(|b| b.token != token || b.chat != chat).unwrap_or(true) {
                bot = Some(Bot { http: http.clone(), token: token.clone(), chat: chat.clone(), cache: vec![] });
                offset = 0;
            }
            let b = bot.as_mut().unwrap();
            if !registered.contains_key(&token) {
                let _ = b
                    .call(
                        "setMyCommands",
                        json!({ "commands": [
                            { "command": "list", "description": "实例列表" },
                            { "command": "status", "description": "账号健康" },
                            { "command": "jobs", "description": "抢机任务" },
                            { "command": "traffic", "description": "本月流量" },
                            { "command": "help", "description": "帮助" }
                        ]}),
                    )
                    .await;
                registered.insert(token.clone(), true);
            }
            let resp = b.call("getUpdates", json!({ "offset": offset, "timeout": 50, "allowed_updates": ["message", "callback_query"] })).await;
            let updates = match resp {
                Ok(v) if v["ok"].as_bool() == Some(true) => v["result"].as_array().cloned().unwrap_or_default(),
                Ok(v) => {
                    tracing::warn!("telegram getUpdates: {}", v);
                    tokio::time::sleep(std::time::Duration::from_secs(30)).await;
                    continue;
                }
                Err(e) => {
                    tracing::warn!("telegram getUpdates error: {:#}", e);
                    tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                    continue;
                }
            };
            for u in updates {
                offset = offset.max(u["update_id"].as_i64().unwrap_or(0) + 1);
                if let Some(m) = u.get("message") {
                    if m["chat"]["id"].to_string().trim_matches('"') != b.chat {
                        continue;
                    }
                    if let Some(t) = m["text"].as_str() {
                        handle_text(b, &st, t).await;
                    }
                } else if let Some(cq) = u.get("callback_query") {
                    let _ = b.call("answerCallbackQuery", json!({ "callback_query_id": cq["id"] })).await;
                    if cq["message"]["chat"]["id"].to_string().trim_matches('"') != b.chat {
                        continue;
                    }
                    let mid = cq["message"]["message_id"].as_i64().unwrap_or(0);
                    if let Some(d) = cq["data"].as_str() {
                        handle_callback(b, &st, d, mid).await;
                    }
                }
            }
        }
    });
}
