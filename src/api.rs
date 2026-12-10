use crate::config::{
    AccountConfig, AccountSummary, AppConfig, NotifyConfig, load_config, parse_oci_ini, save_config,
};
use crate::grabber::{GrabRequest, GrabberManager};
use crate::notify;
use crate::oci::{OciClient, compute, identity, network, storage};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};
use std::path::PathBuf;
use std::sync::Arc;
use tokio::sync::RwLock;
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
    let api = Router::new()
        // Accounts
        .route("/accounts", get(list_accounts).post(add_account))
        .route("/accounts/{id}", delete(delete_account))
        .route("/accounts/{id}/sync", post(sync_account))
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
        // Notifications
        .route("/notify", get(get_notify).put(update_notify))
        .route("/notify/test", post(test_notify));

    let web_dist = PathBuf::from("web/dist");
    let spa = ServeDir::new(&web_dist)
        .not_found_service(ServeFile::new(web_dist.join("index.html")));

    Router::new()
        .nest("/api", api)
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

pub async fn run_server(host: &str, port: u16) -> anyhow::Result<()> {
    let config_path = crate::config::default_config_path();
    let cfg = load_config(&config_path)?;
    let state = AppState {
        config_path,
        config: Arc::new(RwLock::new(cfg)),
        grabber: GrabberManager::default(),
    };
    let app = build_router(state);
    let addr = format!("{}:{}", host, port);
    tracing::info!("OCI Pilot Web + API listening on http://{}", addr);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    axum::serve(listener, app).await?;
    Ok(())
}
