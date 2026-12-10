use crate::config::NotifyConfig;
use anyhow::Result;
use serde_json::{Value, json};

async fn post_json(client: &reqwest::Client, name: &str, url: &str, body: Value) -> String {
    match client.post(url).json(&body).send().await {
        Ok(r) => {
            let st = r.status();
            if st.is_success() {
                format!("{}: OK", name)
            } else {
                let t = r.text().await.unwrap_or_default();
                format!("{}: HTTP {} {}", name, st, t.chars().take(160).collect::<String>())
            }
        }
        Err(e) => format!("{}: 请求失败 {}", name, e),
    }
}

/// Push to every configured channel. Never fails as a whole: per-channel results are returned.
pub async fn send_notification(cfg: &NotifyConfig, title: &str, body: &str) -> Result<Vec<String>> {
    let client = reqwest::Client::builder().timeout(std::time::Duration::from_secs(15)).build()?;
    let mut results = Vec::new();
    let plain_title = format!("[OCI Pilot] {}", title);
    let plain = format!("{}\n{}", plain_title, body);
    let t = |s: &String| s.trim().to_string();

    if !t(&cfg.telegram_bot_token).is_empty() && !t(&cfg.telegram_chat_id).is_empty() {
        let url = format!("https://api.telegram.org/bot{}/sendMessage", t(&cfg.telegram_bot_token));
        results.push(
            post_json(
                &client,
                "Telegram",
                &url,
                json!({ "chat_id": t(&cfg.telegram_chat_id), "text": format!("🚀 *{}*\n{}", plain_title, body), "parse_mode": "Markdown" }),
            )
            .await,
        );
    }
    if !t(&cfg.webhook_url).is_empty() {
        results.push(
            post_json(
                &client,
                "Webhook",
                &t(&cfg.webhook_url),
                json!({ "title": plain_title, "text": body, "msgtype": "text", "content": { "text": plain } }),
            )
            .await,
        );
    }
    if !t(&cfg.bark_url).is_empty() {
        let url = t(&cfg.bark_url).trim_end_matches('/').to_string();
        results.push(post_json(&client, "Bark", &url, json!({ "title": plain_title, "body": body, "group": "OCI Pilot" })).await);
    }
    if !t(&cfg.serverchan_key).is_empty() {
        let key = t(&cfg.serverchan_key);
        // SendKey starting with "sctp" belongs to Server酱³, others to Turbo.
        let url = if let Some(rest) = key.strip_prefix("sctp") {
            let uid: String = rest.chars().take_while(|c| c.is_ascii_digit()).collect();
            format!("https://{}.push.ft07.com/send/{}.send", uid, key)
        } else {
            format!("https://sctapi.ftqq.com/{}.send", key)
        };
        results.push(post_json(&client, "Server酱", &url, json!({ "title": plain_title, "desp": body.replace('\n', "\n\n") })).await);
    }
    if !t(&cfg.pushplus_token).is_empty() {
        results.push(
            post_json(
                &client,
                "PushPlus",
                "https://www.pushplus.plus/send",
                json!({ "token": t(&cfg.pushplus_token), "title": plain_title, "content": body.replace('\n', "<br>"), "template": "html" }),
            )
            .await,
        );
    }
    if !t(&cfg.dingtalk_webhook).is_empty() {
        results.push(post_json(&client, "钉钉", &t(&cfg.dingtalk_webhook), json!({ "msgtype": "text", "text": { "content": plain } })).await);
    }
    if !t(&cfg.feishu_webhook).is_empty() {
        results.push(post_json(&client, "飞书", &t(&cfg.feishu_webhook), json!({ "msg_type": "text", "content": { "text": plain } })).await);
    }
    if !t(&cfg.wecom_webhook).is_empty() {
        results.push(post_json(&client, "企业微信", &t(&cfg.wecom_webhook), json!({ "msgtype": "text", "text": { "content": plain } })).await);
    }
    if !t(&cfg.smtp_host).is_empty() && !t(&cfg.smtp_to).is_empty() {
        results.push(match send_email(cfg, &plain_title, body).await {
            Ok(()) => "邮件: OK".to_string(),
            Err(e) => format!("邮件: {:#}", e),
        });
    }

    if results.is_empty() {
        results.push("没有配置任何通知渠道".to_string());
    }
    Ok(results)
}

async fn send_email(cfg: &NotifyConfig, subject: &str, body: &str) -> Result<()> {
    use lettre::message::{Mailbox, header::ContentType};
    use lettre::transport::smtp::authentication::Credentials;
    use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};

    let host = cfg.smtp_host.trim();
    let from_raw = if cfg.smtp_from.trim().is_empty() { cfg.smtp_user.trim() } else { cfg.smtp_from.trim() };
    let from: Mailbox = from_raw.parse().map_err(|e| anyhow::anyhow!("发件人地址无效: {}", e))?;
    let mut msg = Message::builder().from(from).subject(subject);
    for to in cfg.smtp_to.split([',', ';', ' ']).map(str::trim).filter(|s| !s.is_empty()) {
        msg = msg.to(to.parse().map_err(|e| anyhow::anyhow!("收件人 {} 无效: {}", to, e))?);
    }
    let email = msg.header(ContentType::TEXT_PLAIN).body(body.to_string())?;

    let security = cfg.smtp_security.trim();
    let mut builder = match security {
        "none" => AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(host),
        "starttls" => AsyncSmtpTransport::<Tokio1Executor>::starttls_relay(host)?,
        _ => AsyncSmtpTransport::<Tokio1Executor>::relay(host)?,
    };
    let default_port = match security {
        "none" => 25,
        "starttls" => 587,
        _ => 465,
    };
    builder = builder
        .port(if cfg.smtp_port == 0 { default_port } else { cfg.smtp_port })
        .timeout(Some(std::time::Duration::from_secs(15)));
    if !cfg.smtp_user.trim().is_empty() {
        builder = builder.credentials(Credentials::new(cfg.smtp_user.trim().to_string(), cfg.smtp_password.clone()));
    }
    builder.build().send(email).await?;
    Ok(())
}
