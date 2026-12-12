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
    /// Optional outbound proxy for this account: http://, https://, socks5:// or socks5h://
    #[serde(default)]
    pub proxy: Option<String>,
    /// Regions the tenancy is subscribed to (home region first). Empty = only `region`.
    #[serde(default)]
    pub subscribed_regions: Vec<String>,
    #[serde(default)]
    pub home_region: Option<String>,
    /// Cached tenancy classification: FREE | TRIAL | PAYG | UNKNOWN
    #[serde(default)]
    pub account_type: Option<String>,
    #[serde(default)]
    pub note: Option<String>,
    /// Free-form group label ("家庭", "客户A"…) used to scope the console to a set of accounts.
    #[serde(default)]
    pub group: Option<String>,
    /// ISO-8601 timestamp when the OCI tenancy (or root user) was created.
    #[serde(default)]
    pub created_at: Option<String>,
}

impl AccountConfig {
    pub fn regions(&self) -> Vec<String> {
        if self.subscribed_regions.is_empty() {
            vec![self.region.clone()]
        } else {
            self.subscribed_regions.clone()
        }
    }

    pub fn label(&self) -> String {
        self.tenancy_name.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| self.name.clone())
    }

    pub fn effective_compartment(&self) -> &str {
        self.compartment_id
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&self.tenancy)
    }

    pub fn effective_account_type(&self) -> Option<String> {
        let raw = self.account_type.as_deref()?;
        if (raw == "PAID" || raw == "TRIAL")
            && let Some(days) = self.age_days() {
                return Some(if days < 30 { "TRIAL".into() } else { "PAYG".into() });
            }
        Some(raw.to_string())
    }

    pub fn age_days(&self) -> Option<i64> {
        let iso = self.created_at.as_deref()?;
        let dt = chrono::DateTime::parse_from_rfc3339(iso).ok()?;
        Some((chrono::Utc::now() - dt.with_timezone(&chrono::Utc)).num_days().max(0))
    }

    pub fn trial_days_left(&self) -> Option<i64> {
        if self.effective_account_type().as_deref() != Some("TRIAL") {
            return None;
        }
        let days = self.age_days()?;
        Some((30 - days).max(0))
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
            proxy: self.proxy.as_deref().map(redact_proxy),
            subscribed_regions: self.regions(),
            home_region: self.home_region.clone(),
            account_type: self.effective_account_type(),
            note: self.note.clone(),
            group: self.group.clone(),
            created_at: self.created_at.clone(),
            trial_days_left: self.trial_days_left(),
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
    pub proxy: Option<String>,
    pub subscribed_regions: Vec<String>,
    pub home_region: Option<String>,
    pub account_type: Option<String>,
    pub note: Option<String>,
    pub group: Option<String>,
    pub created_at: Option<String>,
    pub trial_days_left: Option<i64>,
}

/// Hide proxy credentials: socks5://user:pass@host:1080 -> socks5://user:***@host:1080
pub fn redact_proxy(p: &str) -> String {
    if let Some((scheme, rest)) = p.split_once("://")
        && let Some((cred, host)) = rest.rsplit_once('@') {
            let user = cred.split(':').next().unwrap_or("");
            return format!("{}://{}:***@{}", scheme, user, host);
        }
    p.to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NotifyConfig {
    #[serde(default)]
    pub telegram_bot_token: String,
    #[serde(default)]
    pub telegram_chat_id: String,
    #[serde(default)]
    pub webhook_url: String,
    /// Bark full URL incl. key, e.g. https://api.day.app/XXXX
    #[serde(default)]
    pub bark_url: String,
    #[serde(default)]
    pub serverchan_key: String,
    #[serde(default)]
    pub pushplus_token: String,
    #[serde(default)]
    pub dingtalk_webhook: String,
    #[serde(default)]
    pub feishu_webhook: String,
    #[serde(default)]
    pub wecom_webhook: String,
    #[serde(default)]
    pub smtp_host: String,
    #[serde(default)]
    pub smtp_port: u16,
    /// "tls" (implicit, 465) | "starttls" (587) | "none"
    #[serde(default)]
    pub smtp_security: String,
    #[serde(default)]
    pub smtp_user: String,
    /// sealed at rest
    #[serde(default)]
    pub smtp_password: String,
    #[serde(default)]
    pub smtp_from: String,
    /// comma separated
    #[serde(default)]
    pub smtp_to: String,
    /// Answer commands sent to the Telegram bot (long polling).
    #[serde(default)]
    pub telegram_commands: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StoredToken {
    pub id: String,
    pub name: String,
    /// sha256 hex of the bearer value
    pub hash: String,
    pub prefix: String,
    pub created_at: String,
    #[serde(default)]
    pub last_used_at: Option<String>,
    /// "session" (browser login) | "api" (external automation)
    pub kind: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SecurityConfig {
    /// base32 TOTP secret (sealed at rest). Empty = 2FA off.
    #[serde(default)]
    pub totp_secret: String,
    #[serde(default)]
    pub tokens: Vec<StoredToken>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WatchConfig {
    /// Alert when an instance leaves RUNNING without a panel action
    #[serde(default = "yes")]
    pub alert_unexpected_stop: bool,
    /// Try to START such instances automatically
    #[serde(default)]
    pub auto_restart: bool,
}

fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AppConfig {
    #[serde(default)]
    pub accounts: Vec<AccountConfig>,
    #[serde(default)]
    pub notify: NotifyConfig,
    #[serde(default)]
    pub monitor_interval_min: u64,
    /// UI edition: "full" or "lite" (fewer menus for individual users). None = OCI_PILOT_EDITION or full.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edition: Option<String>,
    /// pbkdf2 hash (legacy plaintext is migrated on load)
    #[serde(default)]
    pub panel_password: String,
    #[serde(default)]
    pub security: SecurityConfig,
    #[serde(default)]
    pub watch: WatchConfig,
    #[serde(default)]
    pub automation: AutomationConfig,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotPolicy {
    #[serde(default)]
    pub id: String,
    pub account_id: String,
    pub region: String,
    /// "boot" | "block"
    pub volume_kind: String,
    pub volume_id: String,
    #[serde(default)]
    pub volume_name: String,
    /// Run every N hours (24 = daily, 168 = weekly)
    pub every_hours: u64,
    /// Preferred hour of day in Beijing time (0-23) for daily/weekly policies
    #[serde(default)]
    pub at_hour: Option<u32>,
    /// How many automatic backups to keep
    pub keep: u32,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub last_run_at: Option<String>,
    #[serde(default)]
    pub last_result: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EgressGuard {
    #[serde(default)]
    pub enabled: bool,
    /// Per-account monthly outbound threshold (GB). Always Free includes 10 TB.
    #[serde(default = "d_egress")]
    pub account_threshold_gb: f64,
    /// Per-instance monthly threshold (GB), 0 = off
    #[serde(default)]
    pub instance_threshold_gb: f64,
    /// Stop the offending instance(s) instead of only alerting
    #[serde(default)]
    pub stop_instances: bool,
}
fn d_egress() -> f64 {
    9000.0
}
impl Default for EgressGuard {
    fn default() -> Self {
        Self { enabled: false, account_threshold_gb: d_egress(), instance_threshold_gb: 0.0, stop_instances: false }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DnsProvider {
    #[serde(default)]
    pub id: String,
    /// cloudflare | aliyun | dnspod | namecheap
    pub kind: String,
    pub name: String,
    /// Aliyun AccessKeyId / DNSPod ID (empty for Cloudflare, Namecheap)
    #[serde(default)]
    pub key_id: String,
    /// Cloudflare API token / Aliyun secret / DNSPod token / Namecheap DDNS password. Sealed at rest.
    #[serde(default)]
    pub secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DdnsRecord {
    #[serde(default)]
    pub id: String,
    pub provider_id: String,
    pub account_id: String,
    pub region: String,
    pub instance_id: String,
    #[serde(default)]
    pub instance_name: String,
    /// Full host name, e.g. vps.example.com
    pub fqdn: String,
    /// Zone / root domain, e.g. example.com
    pub zone: String,
    /// "A" | "AAAA"
    pub record_type: String,
    #[serde(default)]
    pub proxied: bool,
    #[serde(default = "yes")]
    pub enabled: bool,
    #[serde(default)]
    pub last_ip: Option<String>,
    #[serde(default)]
    pub last_sync_at: Option<String>,
    #[serde(default)]
    pub last_result: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstanceRef {
    pub account_id: String,
    pub region: String,
    pub instance_id: String,
    #[serde(default)]
    pub instance_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WfTrigger {
    /// every_min > 0, or daily_at "HH:MM" (Beijing time)
    Schedule {
        #[serde(default)]
        every_min: u64,
        #[serde(default)]
        daily_at: String,
    },
    InstanceStopped,
    EgressExceeded,
    GrabSucceeded,
    IpChanged,
    AccountFailed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum WfAction {
    Notify {
        #[serde(default)]
        title: String,
        #[serde(default)]
        message: String,
    },
    /// START | STOP | SOFTSTOP | SOFTRESET | RESET. target None = the event's instance.
    Power {
        action: String,
        #[serde(default)]
        target: Option<InstanceRef>,
    },
    ChangeIp {
        #[serde(default)]
        target: Option<InstanceRef>,
    },
    DdnsSync,
    Webhook {
        url: String,
        #[serde(default)]
        body: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Workflow {
    #[serde(default)]
    pub id: String,
    pub name: String,
    #[serde(default = "yes")]
    pub enabled: bool,
    pub trigger: WfTrigger,
    /// Only for events of these accounts (empty = all)
    #[serde(default)]
    pub account_ids: Vec<String>,
    /// Only for instances whose name contains this text (empty = all)
    #[serde(default)]
    pub instance_match: String,
    pub actions: Vec<WfAction>,
    #[serde(default)]
    pub last_run_at: Option<String>,
    #[serde(default)]
    pub last_result: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AutomationConfig {
    #[serde(default)]
    pub snapshots: Vec<SnapshotPolicy>,
    #[serde(default)]
    pub egress: EgressGuard,
    #[serde(default)]
    pub dns_providers: Vec<DnsProvider>,
    #[serde(default)]
    pub ddns_records: Vec<DdnsRecord>,
    #[serde(default)]
    pub workflows: Vec<Workflow>,
}

pub fn default_config_path() -> PathBuf {
    crate::crypto::data_dir().join("config.json")
}

/// Load config and decrypt secrets into memory. Plaintext legacy secrets are
/// encrypted (after taking a one-time backup copy of the old file).
pub fn load_config(path: &Path) -> Result<AppConfig> {
    if !path.exists() {
        return Ok(AppConfig::default());
    }
    let raw = fs::read_to_string(path).with_context(|| format!("reading {}", path.display()))?;
    let mut cfg: AppConfig = serde_json::from_str(&raw).context("parsing config.json")?;

    let needs_migration = cfg.accounts.iter().any(|a| !a.private_key_pem.is_empty() && !crate::crypto::is_encrypted(&a.private_key_pem))
        || (!cfg.panel_password.is_empty() && !crate::crypto::is_password_hash(&cfg.panel_password));

    for a in &mut cfg.accounts {
        a.private_key_pem = crate::crypto::open(&a.private_key_pem).with_context(|| format!("decrypting key of account {}", a.name))?;
        if let Some(p) = a.proxy.as_mut() {
            *p = crate::crypto::open(p)?;
        }
    }
    cfg.security.totp_secret = crate::crypto::open(&cfg.security.totp_secret)?;
    cfg.notify.smtp_password = crate::crypto::open(&cfg.notify.smtp_password)?;
    for p in &mut cfg.automation.dns_providers {
        p.secret = crate::crypto::open(&p.secret)?;
    }
    if !cfg.panel_password.is_empty() && !crate::crypto::is_password_hash(&cfg.panel_password) {
        cfg.panel_password = crate::crypto::hash_password(cfg.panel_password.trim());
    }

    if needs_migration {
        let ts = chrono::Utc::now().format("%Y%m%d%H%M%S");
        let bak = path.with_file_name(format!("config.plaintext-backup-{}.json", ts));
        fs::copy(path, &bak)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&bak, fs::Permissions::from_mode(0o600));
        }
        save_config(path, &cfg)?;
        tracing::warn!(
            "migrated plaintext secrets to AES-256-GCM; old file kept at {} — delete it once you have verified the panel works",
            bak.display()
        );
    }
    Ok(cfg)
}

/// Serialise config with all secrets sealed by the master key.
pub fn sealed_json(cfg: &AppConfig) -> Result<String> {
    let mut out = cfg.clone();
    for a in &mut out.accounts {
        a.private_key_pem = crate::crypto::seal(&a.private_key_pem)?;
        if let Some(p) = a.proxy.as_mut() {
            *p = crate::crypto::seal(p)?;
        }
    }
    out.security.totp_secret = crate::crypto::seal(&out.security.totp_secret)?;
    out.notify.smtp_password = crate::crypto::seal(&out.notify.smtp_password)?;
    for p in &mut out.automation.dns_providers {
        p.secret = crate::crypto::seal(&p.secret)?;
    }
    Ok(serde_json::to_string_pretty(&out)?)
}

pub fn save_config(path: &Path, cfg: &AppConfig) -> Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let json = sealed_json(cfg)?;
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, json)?;
    fs::rename(&tmp, path)?;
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
        proxy: None,
        subscribed_regions: vec![],
        home_region: None,
        account_type: None,
        note: None,
        group: None,
        created_at: None,
    })
}
