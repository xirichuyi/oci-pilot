use anyhow::{Context, Result};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountConfig {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub tenancy_name: Option<String>,
    #[serde(default)]
    pub user_email: Option<String>,
    pub user: String,
    pub fingerprint: String,
    pub tenancy: String,
    pub region: String,
    pub private_key_pem: String,
    #[serde(default)]
    pub compartment_id: Option<String>,
    #[serde(default)]
    pub default_ssh_pub_key: Option<String>,
}

impl AccountConfig {
    pub fn effective_compartment(&self) -> &str {
        self.compartment_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&self.tenancy)
    }

    pub fn redacted(&self) -> AccountSummary {
        AccountSummary {
            id: self.id.clone(),
            name: self.name.clone(),
            tenancy_name: self.tenancy_name.clone(),
            user_email: self.user_email.clone(),
            user: self.user.clone(),
            fingerprint: self.fingerprint.clone(),
            tenancy: self.tenancy.clone(),
            region: self.region.clone(),
            compartment_id: self.compartment_id.clone(),
            has_private_key: !self.private_key_pem.trim().is_empty(),
            default_ssh_pub_key: self.default_ssh_pub_key.clone(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AccountSummary {
    pub id: String,
    pub name: String,
    pub tenancy_name: Option<String>,
    pub user_email: Option<String>,
    pub user: String,
    pub fingerprint: String,
    pub tenancy: String,
    pub region: String,
    pub compartment_id: Option<String>,
    pub has_private_key: bool,
    pub default_ssh_pub_key: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NotifyConfig {
    #[serde(default)]
    pub telegram_bot_token: String,
    #[serde(default)]
    pub telegram_chat_id: String,
    #[serde(default)]
    pub webhook_url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub accounts: Vec<AccountConfig>,
    #[serde(default)]
    pub notify: NotifyConfig,
    #[serde(default)]
    pub monitor_interval_min: u64,
    #[serde(default)]
    pub panel_password: String,
}

pub fn default_config_path() -> PathBuf {
    std::env::var("OCI_PILOT_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("data"))
        .join("config.json")
}

pub fn load_config(path: &Path) -> Result<AppConfig> {
    if !path.exists() {
        return Ok(AppConfig::default());
    }
    let raw = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let cfg: AppConfig = serde_json::from_str(&raw).context("parsing config.json")?;
    Ok(cfg)
}

pub fn save_config(path: &Path, cfg: &AppConfig) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = serde_json::to_string_pretty(cfg)?;
    fs::write(path, json)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(path, fs::Permissions::from_mode(0o600));
    }
    Ok(())
}

/// Parse a standard OCI INI config snippet (`[DEFAULT]\nuser=...\nfingerprint=...`)
pub fn parse_oci_ini(
    name: String,
    ini_text: &str,
    private_key_pem: String,
    default_ssh_pub_key: Option<String>,
) -> Result<AccountConfig> {
    let mut user = String::new();
    let mut fingerprint = String::new();
    let mut tenancy = String::new();
    let mut region = String::new();
    let mut compartment_id = None;

    for line in ini_text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('[') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.split('#').next().unwrap_or("").trim().to_string();
            match key.as_str() {
                "user" => user = val,
                "fingerprint" => fingerprint = val,
                "tenancy" => tenancy = val,
                "region" => region = val,
                "compartment" | "compartment_id" => compartment_id = Some(val),
                _ => {}
            }
        }
    }

    anyhow::ensure!(!user.is_empty(), "Missing `user` in OCI config");
    anyhow::ensure!(!fingerprint.is_empty(), "Missing `fingerprint` in OCI config");
    anyhow::ensure!(!tenancy.is_empty(), "Missing `tenancy` in OCI config");
    anyhow::ensure!(!region.is_empty(), "Missing `region` in OCI config");
    anyhow::ensure!(!private_key_pem.trim().is_empty(), "Missing private key PEM");

    Ok(AccountConfig {
        id: Uuid::new_v4().to_string(),
        name,
        tenancy_name: None,
        user_email: None,
        user,
        fingerprint,
        tenancy,
        region,
        private_key_pem,
        compartment_id,
        default_ssh_pub_key,
    })
}
