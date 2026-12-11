//! Phase-2 endpoints: block storage, backups, images, monitoring, object storage,
//! VNIC / secondary IP / IPv6 / NSG, rescue, DDNS, workflows, snapshot policies.
use crate::api::{ApiError, ApiResult, AppState, RegionQ, client_in, find_account, mark_manual, save};
use crate::automation;
use crate::config::{DdnsRecord, DnsProvider, EgressGuard, SnapshotPolicy, Workflow};
use crate::oci::{OciClient, blockstore, monitoring, objectstore, vnic};
use crate::tasks::{RescueParams, TaskView};
use axum::extract::{DefaultBodyLimit, Path, Query, Request, State};
use axum::routing::{delete, get, post, put};
use axum::{Json, Router};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::future::Future;
use tokio::task::JoinSet;
use uuid::Uuid;

macro_rules! ensure {
    ($cond:expr, $($arg:tt)+) => {
        let ok: bool = $cond;
        if !ok {
            return Err(ApiError(anyhow::anyhow!($($arg)+)));
        }
    };
}

pub fn routes() -> Router<AppState> {
    Router::new()
        // Block storage
        .route("/accounts/{id}/block-volumes", get(list_block_volumes).post(create_block_volume))
        .route("/accounts/{id}/block-volumes/{vid}", put(update_block_volume).delete(delete_block_volume))
        .route("/accounts/{id}/block-volumes/{vid}/attach", post(attach_volume))
        .route("/accounts/{id}/volume-attachments/{att}", delete(detach_volume))
        .route("/accounts/{id}/backups", get(list_backups).post(create_backup))
        .route("/accounts/{id}/backups/{bid}", delete(delete_backup))
        .route("/accounts/{id}/backups/{bid}/restore", post(restore_backup))
        .route("/accounts/{id}/custom-images", get(list_images).post(create_image))
        .route("/accounts/{id}/custom-images/{img}", delete(delete_image).patch(rename_image))
        // Monitoring
        .route("/accounts/{id}/instances/{inst}/metrics", get(instance_metrics))
        .route("/accounts/{id}/instances/{inst}/idle-check", get(idle_check))
        .route("/accounts/{id}/instances/{inst}/enable-monitoring", post(enable_monitoring))
        .route("/accounts/{id}/egress", get(account_egress))
        .route("/fleet/egress", get(fleet_egress))
        // Object storage
        .route("/accounts/{id}/buckets", get(list_buckets).post(create_bucket))
        .route("/accounts/{id}/buckets/{b}", delete(delete_bucket))
        .route("/accounts/{id}/buckets/{b}/access", put(bucket_access))
        .route("/accounts/{id}/buckets/{b}/objects", get(list_objects).delete(delete_object))
        .route("/accounts/{id}/buckets/{b}/folder", post(create_folder))
        .route("/accounts/{id}/buckets/{b}/rename", post(rename_object))
        .route("/accounts/{id}/buckets/{b}/download", get(download_url))
        .route("/accounts/{id}/buckets/{b}/upload", put(upload_object).layer(DefaultBodyLimit::disable()))
        .route("/accounts/{id}/buckets/{b}/pars", get(list_pars).post(create_par).delete(delete_par))
        .route("/accounts/{id}/buckets/{b}/lifecycle", get(get_lifecycle).put(put_lifecycle))
        // VNIC / IP / NSG
        .route("/accounts/{id}/instances/{inst}/vnics", get(list_vnics))
        .route("/accounts/{id}/vnics/{vn}/private-ips", post(add_private_ip))
        .route("/accounts/{id}/vnics/{vn}/ipv6", post(add_ipv6))
        .route("/accounts/{id}/vnics/{vn}/nsgs", put(set_vnic_nsgs))
        .route("/accounts/{id}/private-ips/{pid}", delete(delete_private_ip))
        .route("/accounts/{id}/private-ips/{pid}/public", post(set_public))
        .route("/accounts/{id}/ipv6/{v6}", delete(delete_ipv6))
        .route("/accounts/{id}/vcns", get(list_vcns))
        .route("/accounts/{id}/nsgs", get(list_nsgs).post(create_nsg))
        .route("/accounts/{id}/nsgs/{nid}", delete(delete_nsg))
        .route("/accounts/{id}/nsgs/{nid}/rules", put(replace_nsg_rules))
        // Rescue
        .route("/tasks/rescue", post(start_rescue))
        // Automation
        .route("/automation/snapshots", get(list_snapshot_policies).post(create_snapshot_policy))
        .route("/automation/snapshots/{pid}", put(update_snapshot_policy).delete(delete_snapshot_policy))
        .route("/automation/snapshots/{pid}/run", post(run_snapshot_policy))
        .route("/automation/egress-guard", get(get_egress_guard).put(put_egress_guard))
        .route("/automation/dns-providers", get(list_dns_providers).post(create_dns_provider))
        .route("/automation/dns-providers/{pid}", put(update_dns_provider).delete(delete_dns_provider))
        .route("/automation/dns-providers/{pid}/verify", post(verify_dns_provider))
        .route("/automation/ddns", get(list_ddns).post(create_ddns))
        .route("/automation/ddns/{rid}", put(update_ddns).delete(delete_ddns))
        .route("/automation/ddns/{rid}/sync", post(sync_ddns_one))
        .route("/automation/workflows", get(list_workflows).post(create_workflow))
        .route("/automation/workflows/{wid}", put(update_workflow).delete(delete_workflow))
        .route("/automation/workflows/{wid}/run", post(run_workflow))
}

/// Run `f` for the requested region, or for every subscribed region when none is given.
async fn across<T, F, Fut>(state: &AppState, id: &str, region: &Option<String>, f: F) -> anyhow::Result<Vec<T>>
where
    T: Send + 'static,
    F: Fn(OciClient) -> Fut,
    Fut: Future<Output = anyhow::Result<Vec<T>>> + Send + 'static,
{
    let acc = find_account(state, id).await?;
    let base = OciClient::new(acc.clone())?;
    let regions = match region.as_deref().filter(|r| !r.is_empty() && *r != "all") {
        Some(r) => vec![r.to_string()],
        None => acc.regions(),
    };
    let mut set = JoinSet::new();
    for r in regions {
        set.spawn(f(base.with_region(&r)));
    }
    let (mut all, mut err, mut ok) = (Vec::new(), None, false);
    while let Some(Ok(res)) = set.join_next().await {
        match res {
            Ok(mut v) => {
                ok = true;
                all.append(&mut v);
            }
            Err(e) => {
                err.get_or_insert(e);
            }
        }
    }
    if !ok
        && let Some(e) = err {
            return Err(e);
        }
    Ok(all)
}

// ============================================================ block storage

async fn list_block_volumes(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<blockstore::BlockVolumeInfo>> {
    Ok(Json(across(&st, &id, &q.region, |c| async move { blockstore::list_block_volumes(&c).await }).await?))
}

#[derive(Deserialize)]
struct CreateVolReq {
    availability_domain: String,
    display_name: String,
    size_in_gbs: i64,
    #[serde(default = "d_vpus")]
    vpus_per_gb: i64,
}
fn d_vpus() -> i64 {
    10
}

async fn create_block_volume(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>, Json(r): Json<CreateVolReq>) -> ApiResult<Value> {
    ensure!((50..=32768).contains(&r.size_in_gbs), "块存储卷大小需在 50–32768 GB 之间");
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::create_block_volume(&c, &r.availability_domain, r.display_name.trim(), r.size_in_gbs, r.vpus_per_gb, None).await?))
}

#[derive(Deserialize)]
struct UpdateVolReq {
    display_name: Option<String>,
    size_in_gbs: Option<i64>,
    vpus_per_gb: Option<i64>,
}

async fn update_block_volume(State(st): State<AppState>, Path((id, vid)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<UpdateVolReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::update_block_volume(&c, &vid, r.display_name.as_deref(), r.size_in_gbs, r.vpus_per_gb).await?))
}

async fn delete_block_volume(State(st): State<AppState>, Path((id, vid)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::delete_block_volume(&c, &vid).await?))
}

#[derive(Deserialize)]
struct AttachReq {
    instance_id: String,
    #[serde(default)]
    read_only: bool,
}

async fn attach_volume(State(st): State<AppState>, Path((id, vid)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<AttachReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::attach_volume(&c, &r.instance_id, &vid, r.read_only).await?))
}

async fn detach_volume(State(st): State<AppState>, Path((id, att)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::detach_volume(&c, &att).await?))
}

async fn list_backups(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<blockstore::BackupInfo>> {
    Ok(Json(across(&st, &id, &q.region, |c| async move { blockstore::list_backups(&c).await }).await?))
}

#[derive(Deserialize)]
struct CreateBackupReq {
    kind: String,
    volume_id: String,
    display_name: String,
    #[serde(default)]
    full: bool,
}

async fn create_backup(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>, Json(r): Json<CreateBackupReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::create_backup(&c, &r.kind, &r.volume_id, r.display_name.trim(), r.full).await?))
}

#[derive(Deserialize)]
struct KindQ {
    region: Option<String>,
    kind: String,
}

async fn delete_backup(State(st): State<AppState>, Path((id, bid)): Path<(String, String)>, Query(q): Query<KindQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::delete_backup(&c, &q.kind, &bid).await?))
}

#[derive(Deserialize)]
struct RestoreReq {
    kind: String,
    availability_domain: String,
    display_name: String,
}

async fn restore_backup(State(st): State<AppState>, Path((id, bid)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<RestoreReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::restore_backup(&c, &r.kind, &bid, &r.availability_domain, r.display_name.trim()).await?))
}

async fn list_images(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<blockstore::CustomImageInfo>> {
    Ok(Json(across(&st, &id, &q.region, |c| async move { blockstore::list_custom_images(&c).await }).await?))
}

#[derive(Deserialize)]
struct CreateImageReq {
    instance_id: String,
    display_name: String,
}

async fn create_image(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>, Json(r): Json<CreateImageReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::create_image_from_instance(&c, &r.instance_id, r.display_name.trim()).await?))
}

async fn delete_image(State(st): State<AppState>, Path((id, img)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::delete_image(&c, &img).await?))
}

#[derive(Deserialize)]
struct RenameReq {
    display_name: String,
}

async fn rename_image(State(st): State<AppState>, Path((id, img)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<RenameReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(blockstore::rename_image(&c, &img, r.display_name.trim()).await?))
}

// ============================================================ monitoring

#[derive(Deserialize)]
struct MetricsQ {
    region: Option<String>,
    range: Option<String>,
    vnic_id: Option<String>,
}

async fn instance_metrics(State(st): State<AppState>, Path((id, inst)): Path<(String, String)>, Query(q): Query<MetricsQ>) -> ApiResult<monitoring::InstanceMetrics> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(monitoring::instance_metrics(&c, &inst, q.vnic_id.as_deref().filter(|s| !s.is_empty()), q.range.as_deref().unwrap_or("24h")).await))
}

#[derive(Deserialize)]
struct IdleQ {
    region: Option<String>,
    #[serde(default)]
    shape: String,
}

async fn idle_check(State(st): State<AppState>, Path((id, inst)): Path<(String, String)>, Query(q): Query<IdleQ>) -> ApiResult<monitoring::IdleCheck> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(monitoring::idle_check(&c, &inst, q.shape.contains("A1")).await))
}

async fn enable_monitoring(State(st): State<AppState>, Path((id, inst)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(monitoring::enable_monitoring_plugin(&c, &inst).await?))
}

async fn account_egress(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<monitoring::EgressReport>> {
    Ok(Json(across(&st, &id, &q.region, |c| async move { monitoring::monthly_egress(&c).await.map(|r| vec![r]) }).await?))
}

#[derive(Serialize)]
struct FleetEgress {
    account_id: String,
    account_name: String,
    account_type: Option<String>,
    total_bytes: f64,
    regions: Vec<monitoring::EgressReport>,
    error: Option<String>,
}

async fn fleet_egress(State(st): State<AppState>) -> ApiResult<Vec<FleetEgress>> {
    let accounts = st.config.read().await.accounts.clone();
    let mut set = JoinSet::new();
    for acc in accounts {
        let st2 = st.clone();
        set.spawn(async move {
            let r = across(&st2, &acc.id, &None, |c| async move { monitoring::monthly_egress(&c).await.map(|r| vec![r]) }).await;
            match r {
                Ok(regions) => FleetEgress {
                    total_bytes: regions.iter().map(|r| r.total_bytes).sum(),
                    regions,
                    account_id: acc.id.clone(),
                    account_name: acc.label(),
                    account_type: acc.account_type.clone(),
                    error: None,
                },
                Err(e) => FleetEgress {
                    total_bytes: 0.0,
                    regions: vec![],
                    account_id: acc.id.clone(),
                    account_name: acc.label(),
                    account_type: acc.account_type.clone(),
                    error: Some(format!("{:#}", e)),
                },
            }
        });
    }
    let mut out = Vec::new();
    while let Some(Ok(x)) = set.join_next().await {
        out.push(x);
    }
    out.sort_by(|a, b| b.total_bytes.partial_cmp(&a.total_bytes).unwrap_or(std::cmp::Ordering::Equal));
    Ok(Json(out))
}

async fn get_egress_guard(State(st): State<AppState>) -> ApiResult<EgressGuard> {
    Ok(Json(st.config.read().await.automation.egress.clone()))
}

async fn put_egress_guard(State(st): State<AppState>, Json(g): Json<EgressGuard>) -> ApiResult<EgressGuard> {
    ensure!(g.account_threshold_gb > 0.0, "账号阈值必须大于 0");
    let mut cfg = st.config.write().await;
    cfg.automation.egress = g.clone();
    save(&st, &cfg).await?;
    Ok(Json(g))
}

// ============================================================ object storage

async fn list_buckets(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<objectstore::BucketInfo>> {
    Ok(Json(across(&st, &id, &q.region, |c| async move { objectstore::list_buckets(&c).await }).await?))
}

#[derive(Deserialize)]
struct CreateBucketReq {
    name: String,
    #[serde(default)]
    public: bool,
    #[serde(default)]
    archive: bool,
}

async fn create_bucket(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>, Json(r): Json<CreateBucketReq>) -> ApiResult<Value> {
    let name = r.name.trim();
    ensure!(
        !name.is_empty() && name.len() <= 256 && name.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c)),
        "存储桶名称只能包含字母、数字、- _ .，最长 256 个字符"
    );
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::create_bucket(&c, name, r.public, r.archive).await?))
}

async fn delete_bucket(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::delete_bucket(&c, &b).await.map_err(|e| {
        if format!("{:#}", e).contains("BucketNotEmpty") {
            anyhow::anyhow!("存储桶不为空，请先删除其中的全部对象和预授权链接")
        } else {
            e
        }
    })?))
}

#[derive(Deserialize)]
struct AccessReq {
    public_access_type: String,
}

async fn bucket_access(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<AccessReq>) -> ApiResult<Value> {
    ensure!(["NoPublicAccess", "ObjectRead", "ObjectReadWithoutList"].contains(&r.public_access_type.as_str()), "无效的访问类型");
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::update_bucket_access(&c, &b, &r.public_access_type).await?))
}

#[derive(Deserialize)]
struct ObjQ {
    region: Option<String>,
    #[serde(default)]
    prefix: String,
    start: Option<String>,
    #[serde(default)]
    name: String,
}

async fn list_objects(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<ObjQ>) -> ApiResult<objectstore::ObjectListing> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::list_objects(&c, &b, &q.prefix, q.start.as_deref()).await?))
}

async fn delete_object(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<ObjQ>) -> ApiResult<Value> {
    ensure!(!q.name.is_empty(), "缺少对象名称");
    let c = client_in(&st, &id, &q.region).await?;
    if q.name.ends_with('/') {
        // delete a whole "folder"
        let mut n = 0;
        let mut start: Option<String> = None;
        loop {
            let ns = objectstore::namespace(&c).await?;
            let mut path = format!(
                "/n/{}/b/{}/o?prefix={}&limit=1000",
                ns,
                crate::oci::urlencode(&b),
                crate::oci::urlencode(&q.name)
            );
            if let Some(s) = &start {
                path.push_str(&format!("&start={}", crate::oci::urlencode(s)));
            }
            let v = c.get(&objectstore::host(&c), &path).await?;
            for o in v["objects"].as_array().cloned().unwrap_or_default() {
                if let Some(name) = o["name"].as_str() {
                    objectstore::delete_object(&c, &b, name).await?;
                    n += 1;
                }
            }
            match v["nextStartWith"].as_str() {
                Some(s) => start = Some(s.to_string()),
                None => break,
            }
        }
        return Ok(Json(json!({ "deleted": n })));
    }
    objectstore::delete_object(&c, &b, &q.name).await?;
    Ok(Json(json!({ "deleted": 1 })))
}

#[derive(Deserialize)]
struct FolderReq {
    prefix: String,
}

async fn create_folder(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<FolderReq>) -> ApiResult<Value> {
    ensure!(!r.prefix.trim().trim_matches('/').is_empty(), "目录名不能为空");
    let c = client_in(&st, &id, &q.region).await?;
    objectstore::create_folder(&c, &b, r.prefix.trim()).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct RenameObjReq {
    from: String,
    to: String,
}

async fn rename_object(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<RenameObjReq>) -> ApiResult<Value> {
    ensure!(!r.to.trim().is_empty(), "新名称不能为空");
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::rename_object(&c, &b, &r.from, r.to.trim()).await?))
}

async fn download_url(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<ObjQ>) -> ApiResult<Value> {
    ensure!(!q.name.is_empty(), "缺少对象名称");
    let c = client_in(&st, &id, &q.region).await?;
    let par = objectstore::create_par(&c, &b, "oci-pilot-download", Some(&q.name), "ObjectRead", 15).await?;
    Ok(Json(json!({ "url": par.url, "expires": par.time_expires })))
}

/// Stream the request body to Object Storage through a short-lived write PAR.
async fn upload_object(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<ObjQ>, req: Request) -> ApiResult<Value> {
    ensure!(!q.name.is_empty() && !q.name.ends_with('/'), "缺少对象名称");
    let len = req
        .headers()
        .get("content-length")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let Some(len) = len else {
        return Err(ApiError(anyhow::anyhow!("缺少 Content-Length")));
    };
    ensure!(len <= 50 * 1024 * 1024 * 1024, "单个文件不能超过 50 GB");
    let ctype = req.headers().get("content-type").and_then(|v| v.to_str().ok()).unwrap_or("application/octet-stream").to_string();
    let c = client_in(&st, &id, &q.region).await?;
    let par = objectstore::create_par(&c, &b, "oci-pilot-upload", Some(&q.name), "ObjectWrite", 120).await?;
    let http = crate::oci::build_http(c.account.proxy.as_deref(), 6 * 3600)?;
    let stream = req.into_body().into_data_stream();
    let r = http
        .put(&par.url)
        .header("content-length", len.to_string())
        .header("content-type", ctype)
        .body(reqwest::Body::wrap_stream(stream))
        .send()
        .await;
    let _ = objectstore::delete_par(&c, &b, &par.id).await;
    let r = r?;
    let status = r.status();
    ensure!(status.is_success(), "上传失败 HTTP {}: {}", status, r.text().await.unwrap_or_default());
    Ok(Json(json!({ "ok": true, "size": len })))
}

async fn list_pars(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Vec<objectstore::ParInfo>> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::list_pars(&c, &b).await?))
}

#[derive(Deserialize)]
struct CreateParReq {
    name: String,
    object_name: Option<String>,
    access_type: String,
    expires_hours: i64,
}

async fn create_par(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<CreateParReq>) -> ApiResult<objectstore::ParInfo> {
    ensure!(
        ["ObjectRead", "ObjectWrite", "ObjectReadWrite", "AnyObjectRead", "AnyObjectWrite", "AnyObjectReadWrite"].contains(&r.access_type.as_str()),
        "无效的访问类型"
    );
    ensure!((1..=24 * 365 * 5).contains(&r.expires_hours), "有效期需在 1 小时到 5 年之间");
    let c = client_in(&st, &id, &q.region).await?;
    let obj = r.object_name.as_deref().filter(|s| !s.is_empty() && !r.access_type.starts_with("Any"));
    Ok(Json(objectstore::create_par(&c, &b, r.name.trim(), obj, &r.access_type, r.expires_hours * 60).await?))
}

#[derive(Deserialize)]
struct ParQ {
    region: Option<String>,
    par_id: String,
}

async fn delete_par(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<ParQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    objectstore::delete_par(&c, &b, &q.par_id).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn get_lifecycle(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::get_lifecycle(&c, &b).await?))
}

#[derive(Deserialize)]
struct LifecycleReq {
    items: Value,
}

async fn put_lifecycle(State(st): State<AppState>, Path((id, b)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<LifecycleReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(objectstore::put_lifecycle(&c, &b, &r.items).await?))
}

// ============================================================ VNIC / IP / NSG

async fn list_vnics(State(st): State<AppState>, Path((id, inst)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Vec<vnic::VnicDetail>> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::list_vnics(&c, &inst).await?))
}

#[derive(Deserialize)]
struct AddIpReq {
    ip_address: Option<String>,
    #[serde(default)]
    with_public: bool,
}

async fn add_private_ip(State(st): State<AppState>, Path((id, vn)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<AddIpReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::add_secondary_ip(&c, &vn, r.ip_address.as_deref(), r.with_public).await?))
}

async fn delete_private_ip(State(st): State<AppState>, Path((id, pid)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    vnic::delete_private_ip(&c, &pid).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct OnReq {
    on: bool,
}

async fn set_public(State(st): State<AppState>, Path((id, pid)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<OnReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::set_ephemeral_public(&c, &pid, r.on).await?))
}

async fn add_ipv6(State(st): State<AppState>, Path((id, vn)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::add_ipv6(&c, &vn).await?))
}

async fn delete_ipv6(State(st): State<AppState>, Path((id, v6)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    vnic::delete_ipv6(&c, &v6).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct NsgIdsReq {
    nsg_ids: Vec<String>,
}

async fn set_vnic_nsgs(State(st): State<AppState>, Path((id, vn)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<NsgIdsReq>) -> ApiResult<Value> {
    ensure!(r.nsg_ids.len() <= 5, "一块网卡最多关联 5 个网络安全组");
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::set_vnic_nsgs(&c, &vn, &r.nsg_ids).await?))
}

async fn list_vcns(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<vnic::VcnInfo>> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::list_vcns(&c).await?))
}

async fn list_nsgs(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>) -> ApiResult<Vec<vnic::NsgInfo>> {
    Ok(Json(across(&st, &id, &q.region, |c| async move { vnic::list_nsgs(&c).await }).await?))
}

#[derive(Deserialize)]
struct CreateNsgReq {
    vcn_id: String,
    display_name: String,
}

async fn create_nsg(State(st): State<AppState>, Path(id): Path<String>, Query(q): Query<RegionQ>, Json(r): Json<CreateNsgReq>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::create_nsg(&c, &r.vcn_id, r.display_name.trim()).await?))
}

async fn delete_nsg(State(st): State<AppState>, Path((id, nid)): Path<(String, String)>, Query(q): Query<RegionQ>) -> ApiResult<Value> {
    let c = client_in(&st, &id, &q.region).await?;
    vnic::delete_nsg(&c, &nid).await.map_err(|e| {
        if format!("{:#}", e).contains("Conflict") {
            anyhow::anyhow!("还有网卡关联着这个安全组，请先在实例的「网卡与 IP」里取消关联")
        } else {
            e
        }
    })?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct NsgRulesReq {
    ingress: Vec<Value>,
    egress: Vec<Value>,
}

async fn replace_nsg_rules(State(st): State<AppState>, Path((id, nid)): Path<(String, String)>, Query(q): Query<RegionQ>, Json(r): Json<NsgRulesReq>) -> ApiResult<Value> {
    ensure!(r.ingress.len() + r.egress.len() <= 120, "单个网络安全组最多 120 条规则");
    let c = client_in(&st, &id, &q.region).await?;
    Ok(Json(vnic::replace_nsg_rules(&c, &nid, &r.ingress, &r.egress).await?))
}

// ============================================================ rescue

#[derive(Deserialize)]
struct RescueReq {
    account_id: String,
    region: String,
    #[serde(flatten)]
    params: RescueParams,
}

async fn start_rescue(State(st): State<AppState>, Json(r): Json<RescueReq>) -> ApiResult<TaskView> {
    let acc = find_account(&st, &r.account_id).await?;
    mark_manual(&st, &r.params.instance_id).await;
    let notify_cfg = st.config.read().await.notify.clone();
    Ok(Json(st.tasks.start_rescue(acc, r.region, notify_cfg, r.params).await?))
}

// ============================================================ snapshot policies

async fn list_snapshot_policies(State(st): State<AppState>) -> ApiResult<Vec<SnapshotPolicy>> {
    Ok(Json(st.config.read().await.automation.snapshots.clone()))
}

fn check_policy(p: &SnapshotPolicy) -> Result<(), ApiError> {
    ensure!(p.every_hours >= 1 && p.every_hours <= 24 * 31, "间隔需在 1 小时到 31 天之间");
    ensure!(p.keep >= 1 && p.keep <= 50, "保留份数需在 1–50 之间");
    ensure!(p.volume_kind == "boot" || p.volume_kind == "block", "卷类型无效");
    ensure!(p.at_hour.map(|h| h < 24).unwrap_or(true), "时间点无效");
    Ok(())
}

async fn create_snapshot_policy(State(st): State<AppState>, Json(mut p): Json<SnapshotPolicy>) -> ApiResult<SnapshotPolicy> {
    check_policy(&p)?;
    find_account(&st, &p.account_id).await?;
    p.id = Uuid::new_v4().to_string();
    p.last_run_at = None;
    p.last_result = None;
    let mut cfg = st.config.write().await;
    ensure!(!cfg.automation.snapshots.iter().any(|x| x.volume_id == p.volume_id), "这个卷已经有定时快照策略了");
    cfg.automation.snapshots.push(p.clone());
    save(&st, &cfg).await?;
    Ok(Json(p))
}

async fn update_snapshot_policy(State(st): State<AppState>, Path(pid): Path<String>, Json(p): Json<SnapshotPolicy>) -> ApiResult<SnapshotPolicy> {
    check_policy(&p)?;
    let mut cfg = st.config.write().await;
    let x = cfg.automation.snapshots.iter_mut().find(|x| x.id == pid).ok_or_else(|| anyhow::anyhow!("策略不存在"))?;
    x.every_hours = p.every_hours;
    x.at_hour = p.at_hour;
    x.keep = p.keep;
    x.enabled = p.enabled;
    let out = x.clone();
    save(&st, &cfg).await?;
    Ok(Json(out))
}

async fn delete_snapshot_policy(State(st): State<AppState>, Path(pid): Path<String>) -> ApiResult<Value> {
    let mut cfg = st.config.write().await;
    cfg.automation.snapshots.retain(|x| x.id != pid);
    save(&st, &cfg).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn run_snapshot_policy(State(st): State<AppState>, Path(pid): Path<String>) -> ApiResult<Value> {
    let p = st
        .config
        .read()
        .await
        .automation
        .snapshots
        .iter()
        .find(|x| x.id == pid)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("策略不存在"))?;
    let acc = find_account(&st, &p.account_id).await?;
    let res = automation::run_snapshot_policy(&acc, &p).await;
    let msg = match &res {
        Ok(m) => m.clone(),
        Err(e) => format!("失败：{:#}", e),
    };
    {
        let mut cfg = st.config.write().await;
        if let Some(x) = cfg.automation.snapshots.iter_mut().find(|x| x.id == pid) {
            x.last_run_at = Some(chrono::Utc::now().to_rfc3339());
            x.last_result = Some(msg.clone());
        }
        save(&st, &cfg).await?;
    }
    res?;
    Ok(Json(json!({ "result": msg })))
}

// ============================================================ DDNS

fn redact_provider(p: &DnsProvider) -> DnsProvider {
    let mut p = p.clone();
    if !p.secret.is_empty() {
        p.secret = "***".into();
    }
    p
}

fn check_provider(p: &DnsProvider) -> Result<(), ApiError> {
    ensure!(["cloudflare", "aliyun", "dnspod", "namecheap"].contains(&p.kind.as_str()), "不支持的服务商");
    ensure!(!p.name.trim().is_empty(), "请填写名称");
    if p.kind == "aliyun" || p.kind == "dnspod" {
        ensure!(!p.key_id.trim().is_empty(), "请填写 AccessKey ID / SecretId");
    }
    Ok(())
}

async fn list_dns_providers(State(st): State<AppState>) -> ApiResult<Vec<DnsProvider>> {
    Ok(Json(st.config.read().await.automation.dns_providers.iter().map(redact_provider).collect()))
}

async fn create_dns_provider(State(st): State<AppState>, Json(mut p): Json<DnsProvider>) -> ApiResult<DnsProvider> {
    check_provider(&p)?;
    ensure!(!p.secret.trim().is_empty() && p.secret != "***", "请填写密钥 / 令牌");
    p.id = Uuid::new_v4().to_string();
    p.secret = p.secret.trim().to_string();
    let mut cfg = st.config.write().await;
    cfg.automation.dns_providers.push(p.clone());
    save(&st, &cfg).await?;
    Ok(Json(redact_provider(&p)))
}

async fn update_dns_provider(State(st): State<AppState>, Path(pid): Path<String>, Json(p): Json<DnsProvider>) -> ApiResult<DnsProvider> {
    check_provider(&p)?;
    let mut cfg = st.config.write().await;
    let x = cfg.automation.dns_providers.iter_mut().find(|x| x.id == pid).ok_or_else(|| anyhow::anyhow!("服务商不存在"))?;
    x.name = p.name.trim().to_string();
    x.key_id = p.key_id.trim().to_string();
    if !p.secret.is_empty() && p.secret != "***" {
        x.secret = p.secret.trim().to_string();
    }
    let out = redact_provider(x);
    save(&st, &cfg).await?;
    Ok(Json(out))
}

async fn delete_dns_provider(State(st): State<AppState>, Path(pid): Path<String>) -> ApiResult<Value> {
    let mut cfg = st.config.write().await;
    ensure!(!cfg.automation.ddns_records.iter().any(|r| r.provider_id == pid), "还有 DDNS 记录在使用这个服务商");
    cfg.automation.dns_providers.retain(|x| x.id != pid);
    save(&st, &cfg).await?;
    Ok(Json(json!({ "ok": true })))
}

#[derive(Deserialize)]
struct VerifyReq {
    zone: String,
}

async fn verify_dns_provider(State(st): State<AppState>, Path(pid): Path<String>, Json(r): Json<VerifyReq>) -> ApiResult<Value> {
    let p = st
        .config
        .read()
        .await
        .automation
        .dns_providers
        .iter()
        .find(|x| x.id == pid)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("服务商不存在"))?;
    Ok(Json(json!({ "result": crate::ddns::verify(&p, r.zone.trim()).await? })))
}

async fn list_ddns(State(st): State<AppState>) -> ApiResult<Vec<DdnsRecord>> {
    Ok(Json(st.config.read().await.automation.ddns_records.clone()))
}

fn check_record(r: &DdnsRecord) -> Result<(), ApiError> {
    let f = r.fqdn.trim().trim_end_matches('.').to_lowercase();
    let z = r.zone.trim().trim_end_matches('.').to_lowercase();
    ensure!(!f.is_empty() && !z.is_empty(), "请填写域名和根域名");
    ensure!(f == z || f.ends_with(&format!(".{}", z)), "域名 {} 不属于根域名 {}", f, z);
    ensure!(r.record_type == "A" || r.record_type == "AAAA", "记录类型只能是 A 或 AAAA");
    Ok(())
}

async fn create_ddns(State(st): State<AppState>, Json(mut r): Json<DdnsRecord>) -> ApiResult<DdnsRecord> {
    check_record(&r)?;
    find_account(&st, &r.account_id).await?;
    r.id = Uuid::new_v4().to_string();
    r.fqdn = r.fqdn.trim().trim_end_matches('.').to_lowercase();
    r.zone = r.zone.trim().trim_end_matches('.').to_lowercase();
    r.last_ip = None;
    r.last_result = None;
    r.last_sync_at = None;
    {
        let mut cfg = st.config.write().await;
        ensure!(cfg.automation.dns_providers.iter().any(|p| p.id == r.provider_id), "DNS 服务商不存在");
        ensure!(
            !cfg.automation.ddns_records.iter().any(|x| x.fqdn == r.fqdn && x.record_type == r.record_type),
            "{} 的 {} 记录已存在",
            r.fqdn,
            r.record_type
        );
        cfg.automation.ddns_records.push(r.clone());
        save(&st, &cfg).await?;
    }
    let _ = automation::sync_ddns(&st, Some(&r.id), true).await;
    let out = st.config.read().await.automation.ddns_records.iter().find(|x| x.id == r.id).cloned().unwrap_or(r);
    Ok(Json(out))
}

async fn update_ddns(State(st): State<AppState>, Path(rid): Path<String>, Json(r): Json<DdnsRecord>) -> ApiResult<DdnsRecord> {
    check_record(&r)?;
    let mut cfg = st.config.write().await;
    let x = cfg.automation.ddns_records.iter_mut().find(|x| x.id == rid).ok_or_else(|| anyhow::anyhow!("记录不存在"))?;
    let changed = x.fqdn != r.fqdn || x.record_type != r.record_type || x.instance_id != r.instance_id || x.provider_id != r.provider_id;
    x.provider_id = r.provider_id;
    x.account_id = r.account_id;
    x.region = r.region;
    x.instance_id = r.instance_id;
    x.instance_name = r.instance_name;
    x.fqdn = r.fqdn.trim().trim_end_matches('.').to_lowercase();
    x.zone = r.zone.trim().trim_end_matches('.').to_lowercase();
    x.record_type = r.record_type;
    x.proxied = r.proxied;
    x.enabled = r.enabled;
    if changed {
        x.last_ip = None;
    }
    let out = x.clone();
    save(&st, &cfg).await?;
    drop(cfg);
    automation::kick_ddns();
    Ok(Json(out))
}

async fn delete_ddns(State(st): State<AppState>, Path(rid): Path<String>) -> ApiResult<Value> {
    let mut cfg = st.config.write().await;
    cfg.automation.ddns_records.retain(|x| x.id != rid);
    save(&st, &cfg).await?;
    Ok(Json(json!({ "ok": true })))
}

async fn sync_ddns_one(State(st): State<AppState>, Path(rid): Path<String>) -> ApiResult<DdnsRecord> {
    automation::sync_ddns(&st, Some(&rid), true).await?;
    let r = st
        .config
        .read()
        .await
        .automation
        .ddns_records
        .iter()
        .find(|x| x.id == rid)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("记录不存在"))?;
    Ok(Json(r))
}

// ============================================================ workflows

async fn list_workflows(State(st): State<AppState>) -> ApiResult<Vec<Workflow>> {
    Ok(Json(st.config.read().await.automation.workflows.clone()))
}

fn check_workflow(w: &Workflow) -> Result<(), ApiError> {
    use crate::config::{WfAction, WfTrigger};
    ensure!(!w.name.trim().is_empty(), "请填写名称");
    ensure!(!w.actions.is_empty() && w.actions.len() <= 10, "需要 1–10 个动作");
    if let WfTrigger::Schedule { every_min, daily_at } = &w.trigger {
        ensure!(*every_min >= 5 || !daily_at.trim().is_empty(), "定时触发需要设置间隔（≥5 分钟）或每日时间点");
        if *every_min == 0 {
            let ok = daily_at
                .split_once(':')
                .map(|(h, m)| h.trim().parse::<u32>().map(|h| h < 24).unwrap_or(false) && m.trim().parse::<u32>().map(|m| m < 60).unwrap_or(false))
                .unwrap_or(false);
            ensure!(ok, "时间格式应为 HH:MM");
        }
        for a in &w.actions {
            if let WfAction::Power { target: None, .. } | WfAction::ChangeIp { target: None } = a {
                return Err(ApiError(anyhow::anyhow!("定时触发没有关联实例，开关机 / 换 IP 动作需要指定目标实例")));
            }
        }
    }
    for a in &w.actions {
        if let WfAction::Webhook { url, .. } = a {
            ensure!(url.starts_with("http://") || url.starts_with("https://"), "Webhook 地址需以 http(s):// 开头");
        }
        if let WfAction::Power { action, .. } = a {
            ensure!(["START", "STOP", "SOFTSTOP", "SOFTRESET", "RESET"].contains(&action.as_str()), "无效的电源动作 {}", action);
        }
    }
    Ok(())
}

async fn create_workflow(State(st): State<AppState>, Json(mut w): Json<Workflow>) -> ApiResult<Workflow> {
    check_workflow(&w)?;
    w.id = Uuid::new_v4().to_string();
    w.last_run_at = None;
    w.last_result = None;
    let mut cfg = st.config.write().await;
    ensure!(cfg.automation.workflows.len() < 100, "最多 100 个工作流");
    cfg.automation.workflows.push(w.clone());
    save(&st, &cfg).await?;
    Ok(Json(w))
}

async fn update_workflow(State(st): State<AppState>, Path(wid): Path<String>, Json(w): Json<Workflow>) -> ApiResult<Workflow> {
    check_workflow(&w)?;
    let mut cfg = st.config.write().await;
    let x = cfg.automation.workflows.iter_mut().find(|x| x.id == wid).ok_or_else(|| anyhow::anyhow!("工作流不存在"))?;
    x.name = w.name;
    x.enabled = w.enabled;
    x.trigger = w.trigger;
    x.account_ids = w.account_ids;
    x.instance_match = w.instance_match;
    x.actions = w.actions;
    let out = x.clone();
    save(&st, &cfg).await?;
    Ok(Json(out))
}

async fn delete_workflow(State(st): State<AppState>, Path(wid): Path<String>) -> ApiResult<Value> {
    let mut cfg = st.config.write().await;
    cfg.automation.workflows.retain(|x| x.id != wid);
    save(&st, &cfg).await?;
    Ok(Json(json!({ "ok": true })))
}

/// Run now with a synthetic event (only actions with explicit targets can touch instances).
async fn run_workflow(State(st): State<AppState>, Path(wid): Path<String>) -> ApiResult<Value> {
    let w = st
        .config
        .read()
        .await
        .automation
        .workflows
        .iter()
        .find(|x| x.id == wid)
        .cloned()
        .ok_or_else(|| anyhow::anyhow!("工作流不存在"))?;
    let out = automation::run_workflow(&st, &w, &automation::test_event()).await;
    Ok(Json(json!({ "result": out })))
}
