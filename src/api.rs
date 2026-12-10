use crate::config::{
    AccountConfig, AccountSummary, AppConfig, NotifyConfig, load_config, parse_oci_ini, save_config,
};
use crate::grabber::{GrabRequest, GrabberManager};
use crate::notify;
use crate::oci::{OciClient, compute, identity, network, storage};
use axum::extract::{Path, Query, Request, State};
use axum::http::StatusCode;
use axum::middleware::{self, Next};
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
use tokio::task::JoinSet;
use tower_http::cors::CorsLayer;
use tower_http::services::{ServeDir, ServeFile};

#[derive(Clone)]
pub struct AppState {
    pub config_path: PathBuf,
    pub config: Arc<RwLock<AppConfig>>,
    pub grabber: GrabberManager,
}

struct ApiError(anyhow::Error);

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("{:#}", self.0) })),
        )
            .into_response()
    }
}

impl<E: Into<anyhow::Error>> From<E> for ApiError {
    fn from(e: E) -> Self {
        Self(e.into())
    }
}

type ApiResult<T> = Result<Json<T>, ApiError>;

pub fn build_router(state: AppState) -> Router {
    let public_auth = Router::new()
        .route("/auth/status", get(auth_status))
        .route("/auth/login", post(auth_login));

    let api = Router::new()
        // Fleet (Multi-Account 10-50+ scale)
        .route("/fleet/overview", get(fleet_overview))
        .route("/fleet/instances", get(fleet_instances))
        .route("/fleet/grab", post(fleet_batch_grab))
        .route("/fleet/open-all-ports", post(fleet_batch_open_ports))
        // Accounts & API Keys
        .route("/accounts", get(list_accounts).post(add_account))
        .route("/accounts/batch", post(batch_add_accounts))
        .route("/accounts/{id}", delete(delete_account))
        .route("/accounts/{id}/sync", post(sync_account))
        .route("/accounts/{id}/api-keys", get(list_api_keys))
        .route("/accounts/{id}/api-keys/{fp}", delete(delete_api_key))
        // Health & Free Tier Audit
        .route("/health", get(health_all))
        .route("/accounts/{id}/health", get(health_one))
        .route("/accounts/{id}/audit", get(audit_account))
        // Compute
        .route("/accounts/{id}/instances", get(list_instances))
        .route("/accounts/{id}/images", get(list_images))
        .route(
            "/accounts/{id}/instances/{inst_id}/action",
            post(instance_action),
        )
        .route(
            "/accounts/{id}/instances/{inst_id}/resize",
            put(resize_instance),
        )
        .route(
            "/accounts/{id}/instances/{inst_id}/change-ip",
            post(change_ip),
        )
        .route(
            "/accounts/{id}/instances/{inst_id}/enable-ipv6",
            post(enable_ipv6),
        )
        .route(
            "/accounts/{id}/instances/{inst_id}/reinstall",
            post(reinstall_os),
        )
        .route(
            "/accounts/{id}/instances/{inst_id}/console",
            post(create_console),
        )
        .route(
            "/accounts/{id}/instances/{inst_id}",
            delete(terminate_instance),
        )
        // Network
        .route("/accounts/{id}/subnets", get(list_subnets))
        .route("/accounts/{id}/security-lists", get(list_security_lists))
        .route(
            "/accounts/{id}/security-lists/{sl_id}/open-all",
            post(open_all_ports),
        )
        .route(
            "/accounts/{id}/security-lists/{sl_id}/add-port",
            post(add_port_rule),
        )
        .route("/accounts/{id}/network/init", post(init_network))
        // Storage
        .route("/accounts/{id}/boot-volumes", get(list_boot_volumes))
        .route(
            "/accounts/{id}/boot-volumes/{bv_id}/resize",
            put(resize_boot_volume),
        )
        .route(
            "/accounts/{id}/boot-volumes/{bv_id}",
            delete(delete_boot_volume),
        )
        .route(
            "/accounts/{id}/boot-volumes/{bv_id}/backup",
            post(backup_boot_volume),
        )
        // Grabber
        .route("/grabber/jobs", get(list_grab_jobs).post(start_grab_job))
        .route("/grabber/jobs/{job_id}/stop", post(stop_grab_job))
        .route("/grabber/jobs/{job_id}", delete(delete_grab_job))
        // Notifications & System Settings
        .route("/notify", get(get_notify).put(update_notify))
        .route("/notify/test", post(test_notify))
        .route("/settings/system", get(get_system_settings).put(update_system_settings))
        .layer(middleware::from_fn_with_state(state.clone(), auth_middleware));

    let web_dist = PathBuf::from("web/dist");
    let spa = ServeDir::new(&web_dist)
        .not_found_service(ServeFile::new(web_dist.join("index.html")));

    Router::new()
        .nest("/api", public_auth.merge(api))
        .fallback_service(spa)
        .layer(CorsLayer::permissive())
        .with_state(state)
}

async fn get_client(state: &AppState, account_id: &str) -> anyhow::Result<OciClient> {
    let cfg = state.config.read().await;
    let acc = cfg
        .accounts
        .iter()
        .find(|a| a.id == account_id)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("Account '{}' not found", account_id))?;
    OciClient::new(acc)
}

async fn list_accounts(State(state): State<AppState>) -> ApiResult<Vec<AccountSummary>> {
    // Auto-backfill tenancy_name and user_email for accounts imported before identity sync
    let missing_ids: Vec<String> = {
        let cfg = state.config.read().await;
        cfg.accounts
            .iter()
            .filter(|a| a.tenancy_name.is_none() || a.user_email.is_none())
            .map(|a| a.id.clone())
            .collect()
    };

    if !missing_ids.is_empty() {
        let mut updates = Vec::new();
        for id in missing_ids {
            if let Ok(client) = get_client(&state, &id).await {
                let ident = identity::fetch_account_identity(&client).await;
                updates.push((id, ident));
            }
        }
        if !updates.is_empty() {
            let mut cfg = state.config.write().await;
            let mut changed = false;
            for (id, ident) in updates {
                if let Some(acc) = cfg.accounts.iter_mut().find(|a| a.id == id) {
                    if ident.tenancy_name.is_some() {
                        acc.tenancy_name = ident.tenancy_name;
                        changed = true;
                    }
                    if ident.user_email.is_some() {
                        acc.user_email = ident.user_email;
                        changed = true;
                    }
                    if acc.name.trim().is_empty() {
                        acc.name = acc
                            .tenancy_name
                            .clone()
                            .or_else(|| acc.user_email.clone())
                            .unwrap_or_else(|| acc.region.clone());
                    }
                }
            }
            if changed {
                let _ = save_config(&state.config_path, &cfg);
            }
        }
    }

    let cfg = state.config.read().await;
    Ok(Json(cfg.accounts.iter().map(AccountConfig::redacted).collect()))
}

#[derive(Deserialize)]
struct AddAccountReq {
    #[serde(default)]
    name: Option<String>,
    ini_config: String,
    private_key_pem: String,
    default_ssh_pub_key: Option<String>,
}

async fn add_account(
    State(state): State<AppState>,
    Json(req): Json<AddAccountReq>,
) -> ApiResult<AccountSummary> {
    let provided_name = req.name.unwrap_or_default().trim().to_string();
    let mut acc = parse_oci_ini(
        provided_name.clone(),
        &req.ini_config,
        req.private_key_pem,
        req.default_ssh_pub_key,
    )?;
    // Verify private key parses cleanly & auto-fetch Tenancy Name + Email from OCI Identity API
    let client = OciClient::new(acc.clone())?;
    let ident = identity::fetch_account_identity(&client).await;
    acc.tenancy_name = ident.tenancy_name.clone();
    acc.user_email = ident.user_email.clone();
    if provided_name.is_empty() {
        acc.name = ident
            .tenancy_name
            .or(ident.user_email)
            .unwrap_or_else(|| acc.region.clone());
    }
    let summary = acc.redacted();
    let mut cfg = state.config.write().await;
    cfg.accounts.push(acc);
    save_config(&state.config_path, &cfg)?;
    Ok(Json(summary))
}

async fn sync_account(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<AccountSummary> {
    let client = get_client(&state, &id).await?;
    let ident = identity::fetch_account_identity(&client).await;
    let mut cfg = state.config.write().await;
    let acc = cfg
        .accounts
        .iter_mut()
        .find(|a| a.id == id)
        .ok_or_else(|| anyhow::anyhow!("Account not found"))?;
    if ident.tenancy_name.is_some() {
        acc.tenancy_name = ident.tenancy_name;
    }
    if ident.user_email.is_some() {
        acc.user_email = ident.user_email;
    }
    let summary = acc.redacted();
    save_config(&state.config_path, &cfg)?;
    Ok(Json(summary))
}

async fn delete_account(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Value> {
    let mut cfg = state.config.write().await;
    cfg.accounts.retain(|a| a.id != id);
    save_config(&state.config_path, &cfg)?;
    Ok(Json(json!({ "deleted": id })))
}

async fn health_all(State(state): State<AppState>) -> ApiResult<Vec<identity::HealthReport>> {
    let accounts = state.config.read().await.accounts.clone();
    let mut reports = Vec::new();
    for acc in accounts {
        match OciClient::new(acc.clone()) {
            Ok(client) => reports.push(identity::health_check(&client).await),
            Err(e) => reports.push(identity::HealthReport {
                account_id: acc.id,
                account_name: acc.name,
                region: acc.region,
                status: "ERROR".to_string(),
                http_status: 0,
                latency_ms: 0,
                availability_domains: vec![],
                message: format!("私钥解析失败: {}", e),
            }),
        }
    }
    Ok(Json(reports))
}

async fn health_one(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<identity::HealthReport> {
    let client = get_client(&state, &id).await?;
    Ok(Json(identity::health_check(&client).await))
}

async fn audit_account(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<identity::FreeTierAudit> {
    let client = get_client(&state, &id).await?;
    Ok(Json(identity::free_tier_audit(&client).await?))
}

async fn list_instances(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Vec<compute::InstanceInfo>> {
    let client = get_client(&state, &id).await?;
    Ok(Json(compute::list_instances_enriched(&client).await?))
}

#[derive(Deserialize)]
struct ImageQuery {
    shape: Option<String>,
    os: Option<String>,
}

async fn list_images(
    State(state): State<AppState>,
    Path(id): Path<String>,
    Query(q): Query<ImageQuery>,
) -> ApiResult<Vec<compute::ImageInfo>> {
    let client = get_client(&state, &id).await?;
    let shape = q.shape.as_deref().unwrap_or("VM.Standard.A1.Flex");
    Ok(Json(
        compute::list_images(&client, shape, q.os.as_deref()).await?,
    ))
}

#[derive(Deserialize)]
struct ActionReq {
    action: String,
}

async fn instance_action(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
    Json(req): Json<ActionReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        compute::instance_action(&client, &inst_id, &req.action).await?,
    ))
}

#[derive(Deserialize)]
struct ResizeReq {
    ocpus: f64,
    memory_in_gbs: f64,
    display_name: Option<String>,
}

async fn resize_instance(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
    Json(req): Json<ResizeReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        compute::resize_instance(&client, &inst_id, req.ocpus, req.memory_in_gbs, req.display_name)
            .await?,
    ))
}

async fn change_ip(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
) -> ApiResult<network::ChangeIpResult> {
    let client = get_client(&state, &id).await?;
    let res = network::change_public_ip(&client, &inst_id).await?;
    let notify_cfg = state.config.read().await.notify.clone();
    let _ = notify::send_notification(
        &notify_cfg,
        "公网 IP 已更换 🌐",
        &format!(
            "实例: `{}`\n旧 IP: `{}`\n新 IP: `{}`",
            inst_id,
            res.old_ip.as_deref().unwrap_or("无"),
            res.new_ip
        ),
    )
    .await;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct ConsoleReq {
    ssh_public_key: String,
}

async fn create_console(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
    Json(req): Json<ConsoleReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        compute::create_console_connection(&client, &inst_id, &req.ssh_public_key).await?,
    ))
}

#[derive(Deserialize)]
struct TerminateQuery {
    preserve_boot_volume: Option<bool>,
}

async fn terminate_instance(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
    Query(q): Query<TerminateQuery>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        compute::terminate_instance(&client, &inst_id, q.preserve_boot_volume.unwrap_or(false))
            .await?,
    ))
}

async fn list_subnets(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Vec<network::SubnetInfo>> {
    let client = get_client(&state, &id).await?;
    Ok(Json(network::list_subnets(&client).await?))
}

async fn list_security_lists(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Vec<network::SecurityListInfo>> {
    let client = get_client(&state, &id).await?;
    Ok(Json(network::list_security_lists(&client).await?))
}

async fn open_all_ports(
    State(state): State<AppState>,
    Path((id, sl_id)): Path<(String, String)>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(network::open_all_ports(&client, &sl_id).await?))
}

#[derive(Deserialize)]
struct AddPortReq {
    protocol: String,
    port_min: u16,
    port_max: u16,
    cidr: Option<String>,
    description: Option<String>,
}

async fn add_port_rule(
    State(state): State<AppState>,
    Path((id, sl_id)): Path<(String, String)>,
    Json(req): Json<AddPortReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        network::add_ingress_port(
            &client,
            &sl_id,
            &req.protocol,
            req.port_min,
            req.port_max,
            req.cidr.as_deref().unwrap_or("0.0.0.0/0"),
            req.description.as_deref().unwrap_or("OCI Pilot rule"),
        )
        .await?,
    ))
}

async fn init_network(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(network::init_default_network(&client).await?))
}

async fn list_boot_volumes(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Vec<storage::BootVolumeInfo>> {
    let client = get_client(&state, &id).await?;
    Ok(Json(storage::list_boot_volumes(&client).await?))
}

#[derive(Deserialize)]
struct ResizeBvReq {
    size_in_gbs: i64,
    vpus_per_gb: Option<i64>,
}

async fn resize_boot_volume(
    State(state): State<AppState>,
    Path((id, bv_id)): Path<(String, String)>,
    Json(req): Json<ResizeBvReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        storage::resize_boot_volume(&client, &bv_id, req.size_in_gbs, req.vpus_per_gb).await?,
    ))
}

async fn delete_boot_volume(
    State(state): State<AppState>,
    Path((id, bv_id)): Path<(String, String)>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(storage::delete_boot_volume(&client, &bv_id).await?))
}

#[derive(Deserialize)]
struct BackupBvReq {
    display_name: Option<String>,
}

async fn backup_boot_volume(
    State(state): State<AppState>,
    Path((id, bv_id)): Path<(String, String)>,
    Json(req): Json<BackupBvReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    let name = req
        .display_name
        .unwrap_or_else(|| format!("backup-{}", chrono::Utc::now().format("%Y%m%d-%H%M")));
    Ok(Json(
        storage::create_boot_volume_backup(&client, &bv_id, &name).await?,
    ))
}

async fn list_grab_jobs(State(state): State<AppState>) -> ApiResult<Vec<crate::grabber::GrabJobView>> {
    Ok(Json(state.grabber.list_jobs().await))
}

async fn start_grab_job(
    State(state): State<AppState>,
    Json(req): Json<GrabRequest>,
) -> ApiResult<crate::grabber::GrabJobView> {
    let (acc, notify_cfg) = {
        let cfg = state.config.read().await;
        let acc = cfg
            .accounts
            .iter()
            .find(|a| a.id == req.account_id)
            .cloned()
            .ok_or_else(|| anyhow::anyhow!("Account '{}' not found", req.account_id))?;
        (acc, cfg.notify.clone())
    };
    Ok(Json(state.grabber.start_job(acc, notify_cfg, req).await?))
}

async fn stop_grab_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> ApiResult<Value> {
    state.grabber.stop_job(&job_id).await?;
    Ok(Json(json!({ "stopped": job_id })))
}

async fn delete_grab_job(
    State(state): State<AppState>,
    Path(job_id): Path<String>,
) -> ApiResult<Value> {
    state.grabber.delete_job(&job_id).await?;
    Ok(Json(json!({ "deleted": job_id })))
}

async fn get_notify(State(state): State<AppState>) -> ApiResult<NotifyConfig> {
    Ok(Json(state.config.read().await.notify.clone()))
}

async fn update_notify(
    State(state): State<AppState>,
    Json(req): Json<NotifyConfig>,
) -> ApiResult<NotifyConfig> {
    let mut cfg = state.config.write().await;
    cfg.notify = req.clone();
    save_config(&state.config_path, &cfg)?;
    Ok(Json(req))
}

async fn test_notify(State(state): State<AppState>) -> ApiResult<Value> {
    let cfg = state.config.read().await.notify.clone();
    let results =
        notify::send_notification(&cfg, "测试通知 ✅", "OCI Pilot 通知通道配置成功！").await?;
    Ok(Json(json!({ "results": results })))
}

// ============================================================
// Fleet APIs (Concurrent multi-account operations for 10-50+)
// ============================================================

#[derive(serde::Serialize)]
struct FleetAccountItem {
    account: AccountSummary,
    health: identity::HealthReport,
    audit: Option<identity::FreeTierAudit>,
}

#[derive(serde::Serialize)]
struct FleetSummary {
    total_accounts: usize,
    alive_accounts: usize,
    total_instances: usize,
    running_instances: usize,
    arm_ocpus_free: f64,
    arm_memory_gb_free: f64,
    orphaned_volumes: usize,
    active_grab_jobs: usize,
}

#[derive(serde::Serialize)]
struct FleetOverviewResp {
    summary: FleetSummary,
    accounts: Vec<FleetAccountItem>,
}

async fn fleet_overview(State(state): State<AppState>) -> ApiResult<FleetOverviewResp> {
    let accounts = state.config.read().await.accounts.clone();
    let active_grab_jobs = state
        .grabber
        .list_jobs()
        .await
        .into_iter()
        .filter(|j| j.status == "RUNNING")
        .count();

    let mut set = JoinSet::new();
    for (idx, acc) in accounts.into_iter().enumerate() {
        set.spawn(async move {
            let summary = acc.redacted();
            match OciClient::new(acc.clone()) {
                Ok(client) => {
                    let health = identity::health_check(&client).await;
                    let audit = if health.status == "ALIVE" {
                        identity::free_tier_audit(&client).await.ok()
                    } else {
                        None
                    };
                    (
                        idx,
                        FleetAccountItem {
                            account: summary,
                            health,
                            audit,
                        },
                    )
                }
                Err(e) => (
                    idx,
                    FleetAccountItem {
                        account: summary,
                        health: identity::HealthReport {
                            account_id: acc.id,
                            account_name: acc.name,
                            region: acc.region,
                            status: "ERROR".to_string(),
                            http_status: 0,
                            latency_ms: 0,
                            availability_domains: vec![],
                            message: format!("私钥解析失败: {}", e),
                        },
                        audit: None,
                    },
                ),
            }
        });
    }

    let mut indexed = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(item) = res {
            indexed.push(item);
        }
    }
    indexed.sort_by_key(|(idx, _)| *idx);
    let items: Vec<FleetAccountItem> = indexed.into_iter().map(|(_, item)| item).collect();

    let mut alive_accounts = 0usize;
    let mut total_instances = 0usize;
    let mut running_instances = 0usize;
    let mut arm_ocpus_free = 0.0;
    let mut arm_memory_gb_free = 0.0;
    let mut orphaned_volumes = 0usize;

    for it in &items {
        if it.health.status == "ALIVE" {
            alive_accounts += 1;
        }
        if let Some(ref a) = it.audit {
            total_instances += a.total_instances;
            running_instances += a.running_instances;
            arm_ocpus_free += (a.arm_ocpus_limit - a.arm_ocpus_used).max(0.0);
            arm_memory_gb_free += (a.arm_memory_gb_limit - a.arm_memory_gb_used).max(0.0);
            orphaned_volumes += a.orphaned_volumes_count;
        }
    }

    let summary = FleetSummary {
        total_accounts: items.len(),
        alive_accounts,
        total_instances,
        running_instances,
        arm_ocpus_free,
        arm_memory_gb_free,
        orphaned_volumes,
        active_grab_jobs,
    };

    Ok(Json(FleetOverviewResp {
        summary,
        accounts: items,
    }))
}

#[derive(serde::Serialize)]
struct FleetInstance {
    account_id: String,
    account_name: String,
    tenancy_name: Option<String>,
    user_email: Option<String>,
    #[serde(flatten)]
    instance: compute::InstanceInfo,
}

async fn fleet_instances(State(state): State<AppState>) -> ApiResult<Vec<FleetInstance>> {
    let accounts = state.config.read().await.accounts.clone();
    let mut set = JoinSet::new();
    for acc in accounts {
        set.spawn(async move {
            let client = OciClient::new(acc.clone()).ok()?;
            let insts = compute::list_instances_enriched(&client).await.ok()?;
            let list: Vec<FleetInstance> = insts
                .into_iter()
                .map(|instance| FleetInstance {
                    account_id: acc.id.clone(),
                    account_name: acc.name.clone(),
                    tenancy_name: acc.tenancy_name.clone(),
                    user_email: acc.user_email.clone(),
                    instance,
                })
                .collect();
            Some(list)
        });
    }

    let mut all = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(Some(mut list)) = res {
            all.append(&mut list);
        }
    }
    all.sort_by(|a, b| {
        a.instance
            .region
            .cmp(&b.instance.region)
            .then_with(|| a.instance.display_name.cmp(&b.instance.display_name))
    });
    Ok(Json(all))
}

#[derive(Deserialize)]
struct FleetBatchGrabReq {
    account_ids: Vec<String>,
    #[serde(default = "default_fleet_name")]
    display_name: String,
    #[serde(default = "default_fleet_shape")]
    shape: String,
    #[serde(default = "default_fleet_ocpus")]
    ocpus: f64,
    #[serde(default = "default_fleet_mem")]
    memory_in_gbs: f64,
    #[serde(default = "default_fleet_disk")]
    boot_volume_gb: i64,
    #[serde(default = "default_fleet_interval")]
    interval_sec: u64,
    #[serde(default)]
    os_filter: Option<String>,
    #[serde(default)]
    ssh_public_key: Option<String>,
    #[serde(default)]
    cloud_init_script: Option<String>,
}

fn default_fleet_name() -> String {
    "oci-arm-2c12g".to_string()
}
fn default_fleet_shape() -> String {
    "VM.Standard.A1.Flex".to_string()
}
fn default_fleet_ocpus() -> f64 {
    2.0
}
fn default_fleet_mem() -> f64 {
    12.0
}
fn default_fleet_disk() -> i64 {
    50
}
fn default_fleet_interval() -> u64 {
    40
}

async fn fleet_batch_grab(
    State(state): State<AppState>,
    Json(req): Json<FleetBatchGrabReq>,
) -> ApiResult<Value> {
    let (accounts, notify_cfg) = {
        let cfg = state.config.read().await;
        let accs: Vec<AccountConfig> = cfg
            .accounts
            .iter()
            .filter(|a| req.account_ids.contains(&a.id))
            .cloned()
            .collect();
        (accs, cfg.notify.clone())
    };

    let mut set = JoinSet::new();
    for acc in accounts {
        let grabber = state.grabber.clone();
        let notify = notify_cfg.clone();
        let job_req = GrabRequest {
            account_id: acc.id.clone(),
            display_name: req.display_name.clone(),
            shape: req.shape.clone(),
            ocpus: req.ocpus,
            memory_in_gbs: req.memory_in_gbs,
            boot_volume_gb: req.boot_volume_gb,
            interval_sec: req.interval_sec,
            os_filter: req.os_filter.clone(),
            image_id: None,
            subnet_id: None,
            ssh_public_key: req.ssh_public_key.clone(),
            cloud_init_script: req.cloud_init_script.clone(),
        };
        set.spawn(async move {
            let label = acc.tenancy_name.clone().unwrap_or_else(|| acc.name.clone());
            match grabber.start_job(acc, notify, job_req).await {
                Ok(v) => Ok(v),
                Err(e) => Err((label, format!("{:#}", e))),
            }
        });
    }

    let mut started = Vec::new();
    let mut failed = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(inner) = res {
            match inner {
                Ok(job) => started.push(job),
                Err((acc, error)) => failed.push(json!({ "account": acc, "error": error })),
            }
        }
    }

    Ok(Json(json!({ "started": started, "failed": failed })))
}

#[derive(Deserialize)]
struct FleetAccountIdsReq {
    account_ids: Vec<String>,
}

async fn fleet_batch_open_ports(
    State(state): State<AppState>,
    Json(req): Json<FleetAccountIdsReq>,
) -> ApiResult<Value> {
    let accounts: Vec<AccountConfig> = {
        let cfg = state.config.read().await;
        cfg.accounts
            .iter()
            .filter(|a| req.account_ids.contains(&a.id))
            .cloned()
            .collect()
    };

    let mut set = JoinSet::new();
    for acc in accounts {
        set.spawn(async move {
            let label = acc.tenancy_name.clone().unwrap_or_else(|| acc.name.clone());
            let client = match OciClient::new(acc) {
                Ok(c) => c,
                Err(e) => return json!({ "account": label, "ok": false, "error": format!("{:#}", e) }),
            };
            let lists = match network::list_security_lists(&client).await {
                Ok(l) => l,
                Err(e) => return json!({ "account": label, "ok": false, "error": format!("{:#}", e) }),
            };
            let mut opened = 0usize;
            for sl in lists {
                if network::open_all_ports(&client, &sl.id).await.is_ok() {
                    opened += 1;
                }
            }
            json!({ "account": label, "ok": true, "opened_lists": opened })
        });
    }

    let mut results = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(v) = res {
            results.push(v);
        }
    }
    Ok(Json(json!({ "results": results })))
}

#[derive(Deserialize)]
struct BatchAddAccountsReq {
    items: Vec<AddAccountReq>,
}

async fn batch_add_accounts(
    State(state): State<AppState>,
    Json(req): Json<BatchAddAccountsReq>,
) -> ApiResult<Value> {
    let mut set = JoinSet::new();
    for (idx, item) in req.items.into_iter().enumerate() {
        set.spawn(async move {
            let provided_name = item.name.unwrap_or_default().trim().to_string();
            let mut acc = match parse_oci_ini(
                provided_name.clone(),
                &item.ini_config,
                item.private_key_pem,
                item.default_ssh_pub_key,
            ) {
                Ok(a) => a,
                Err(e) => return Err((idx, provided_name, format!("{:#}", e))),
            };
            let client = match OciClient::new(acc.clone()) {
                Ok(c) => c,
                Err(e) => return Err((idx, provided_name, format!("{:#}", e))),
            };
            let ident = identity::fetch_account_identity(&client).await;
            acc.tenancy_name = ident.tenancy_name.clone();
            acc.user_email = ident.user_email.clone();
            if provided_name.is_empty() {
                acc.name = ident
                    .tenancy_name
                    .or(ident.user_email)
                    .unwrap_or_else(|| acc.region.clone());
            }
            Ok(acc)
        });
    }

    let mut added_accounts = Vec::new();
    let mut failed = Vec::new();
    while let Some(res) = set.join_next().await {
        if let Ok(inner) = res {
            match inner {
                Ok(acc) => added_accounts.push(acc),
                Err((idx, name, error)) => failed.push(json!({ "index": idx, "name": name, "error": error })),
            }
        }
    }

    let summaries: Vec<AccountSummary> = added_accounts.iter().map(AccountConfig::redacted).collect();
    if !added_accounts.is_empty() {
        let mut cfg = state.config.write().await;
        cfg.accounts.extend(added_accounts);
        save_config(&state.config_path, &cfg)?;
    }

    Ok(Json(json!({ "added": summaries, "failed": failed })))
}

pub async fn run_server(host: &str, port: u16) -> anyhow::Result<()> {
    let config_path = crate::config::default_config_path();
    let cfg = load_config(&config_path)?;
    let state = AppState {
        config_path,
        config: Arc::new(RwLock::new(cfg)),
        grabber: GrabberManager::default(),
    };
    spawn_health_monitor(state.clone());
    let app = build_router(state);
    let addr = format!("{}:{}", host, port);
    tracing::info!("OCI Pilot Web + API listening on http://{}", addr);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}

async fn effective_password(state: &AppState) -> String {
    if let Ok(env_pw) = std::env::var("OCI_PILOT_PASSWORD") {
        if !env_pw.trim().is_empty() {
            return env_pw.trim().to_string();
        }
    }
    state.config.read().await.panel_password.trim().to_string()
}

async fn auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    let pw = effective_password(&state).await;
    if pw.is_empty() {
        return next.run(req).await;
    }
    let token = req
        .headers()
        .get("x-pilot-token")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if token == pw {
        next.run(req).await
    } else {
        (
            StatusCode::UNAUTHORIZED,
            Json(json!({ "error": "Unauthorized: invalid or missing panel password" })),
        )
            .into_response()
    }
}

async fn auth_status(State(state): State<AppState>) -> ApiResult<Value> {
    let pw = effective_password(&state).await;
    Ok(Json(json!({ "locked": !pw.is_empty() })))
}

#[derive(Deserialize)]
struct LoginReq {
    password: String,
}

async fn auth_login(State(state): State<AppState>, Json(req): Json<LoginReq>) -> Response {
    let pw = effective_password(&state).await;
    if pw.is_empty() || req.password == pw {
        (StatusCode::OK, Json(json!({ "ok": true, "token": pw }))).into_response()
    } else {
        (StatusCode::UNAUTHORIZED, Json(json!({ "error": "密码错误" }))).into_response()
    }
}

async fn get_system_settings(State(state): State<AppState>) -> ApiResult<Value> {
    let cfg = state.config.read().await;
    Ok(Json(json!({
        "monitor_interval_min": cfg.monitor_interval_min,
        "has_panel_password": !cfg.panel_password.trim().is_empty()
    })))
}

#[derive(Deserialize)]
struct UpdateSystemSettingsReq {
    monitor_interval_min: u64,
    panel_password: Option<String>,
}

async fn update_system_settings(
    State(state): State<AppState>,
    Json(req): Json<UpdateSystemSettingsReq>,
) -> ApiResult<Value> {
    let mut cfg = state.config.write().await;
    cfg.monitor_interval_min = req.monitor_interval_min;
    if let Some(pw) = req.panel_password {
        cfg.panel_password = pw.trim().to_string();
    }
    save_config(&state.config_path, &cfg)?;
    Ok(Json(json!({
        "monitor_interval_min": cfg.monitor_interval_min,
        "has_panel_password": !cfg.panel_password.trim().is_empty()
    })))
}

async fn list_api_keys(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> ApiResult<Vec<identity::ApiKeyInfo>> {
    let client = get_client(&state, &id).await?;
    Ok(Json(identity::list_api_keys(&client).await?))
}

async fn delete_api_key(
    State(state): State<AppState>,
    Path((id, fp)): Path<(String, String)>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(identity::delete_api_key(&client, &fp).await?))
}

async fn enable_ipv6(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(network::enable_ipv6_for_instance(&client, &inst_id).await?))
}

#[derive(Deserialize)]
struct ReinstallReq {
    image_id: String,
    boot_volume_gb: Option<i64>,
}

async fn reinstall_os(
    State(state): State<AppState>,
    Path((id, inst_id)): Path<(String, String)>,
    Json(req): Json<ReinstallReq>,
) -> ApiResult<Value> {
    let client = get_client(&state, &id).await?;
    Ok(Json(
        compute::reinstall_instance_os(client, inst_id, req.image_id, req.boot_volume_gb.unwrap_or(50))
            .await?,
    ))
}

fn spawn_health_monitor(state: AppState) {
    tokio::spawn(async move {
        let mut last_status: HashMap<String, String> = HashMap::new();
        let mut elapsed_min: u64 = 0;
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(60)).await;
            let (interval_min, accounts, notify_cfg) = {
                let cfg = state.config.read().await;
                (cfg.monitor_interval_min, cfg.accounts.clone(), cfg.notify.clone())
            };
            if interval_min == 0 || accounts.is_empty() {
                elapsed_min = 0;
                continue;
            }
            elapsed_min += 1;
            if elapsed_min < interval_min {
                continue;
            }
            elapsed_min = 0;

            let mut alerts = Vec::new();
            for acc in accounts {
                if let Ok(client) = OciClient::new(acc.clone()) {
                    let report = identity::health_check(&client).await;
                    let prev = last_status.insert(acc.id.clone(), report.status.clone());
                    if report.status != "ALIVE" && prev.as_deref() != Some(report.status.as_str()) {
                        let label = acc.tenancy_name.unwrap_or(acc.name);
                        alerts.push(format!(
                            "• {} ({}): {} — {}",
                            label, acc.region, report.status, report.message
                        ));
                    }
                }
            }
            if !alerts.is_empty() {
                let _ = notify::send_notification(
                    &notify_cfg,
                    "账号巡检异常告警 ⚠️",
                    &alerts.join("\n"),
                )
                .await;
            }
        }
    });
}
