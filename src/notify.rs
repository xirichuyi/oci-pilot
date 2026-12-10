use crate::config::NotifyConfig;
use anyhow::Result;
use serde_json::json;

pub async fn send_notification(cfg: &NotifyConfig, title: &str, body: &str) -> Result<Vec<String>> {
    let client = reqwest::Client::new();
    let mut results = Vec::new();
    let full_text = format!("🚀 *[OCI Pilot] {}*\n{}", title, body);

    if !cfg.telegram_bot_token.trim().is_empty() && !cfg.telegram_chat_id.trim().is_empty() {
        let url = format!(
            "https://api.telegram.org/bot{}/sendMessage",
            cfg.telegram_bot_token.trim()
        );
        let resp = client
            .post(&url)
            .json(&json!({
                "chat_id": cfg.telegram_chat_id.trim(),
                "text": full_text,
                "parse_mode": "Markdown"
            }))
            .send()
            .await?;
        let status = resp.status();
        if status.is_success() {
            results.push("Telegram: OK".to_string());
        } else {
            let txt = resp.text().await.unwrap_or_default();
            results.push(format!("Telegram: HTTP {} ({})", status, txt));
        }
    }

    if !cfg.webhook_url.trim().is_empty() {
        let resp = client
            .post(cfg.webhook_url.trim())
            .json(&json!({
                "title": format!("[OCI Pilot] {}", title),
                "text": body,
                "msgtype": "text",
                "content": { "text": format!("[OCI Pilot] {}\n{}", title, body) }
            }))
            .send()
            .await?;
        results.push(format!("Webhook: HTTP {}", resp.status()));
    }

    if results.is_empty() {
        results.push("No notification channel configured".to_string());
    }
    Ok(results)
}
