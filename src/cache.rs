use axum::body::{Body, to_bytes};
use axum::extract::{Request, State};
use axum::http::{HeaderValue, Method, StatusCode};
use axum::middleware::Next;
use axum::response::Response;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

use crate::api::AppState;

const MAX_CACHE_BODY_BYTES: usize = 2 * 1024 * 1024; // 2 MB stored at most
const MAX_PASSTHROUGH_BYTES: usize = 256 * 1024 * 1024;

static GLOBAL: std::sync::OnceLock<ApiCache> = std::sync::OnceLock::new();

/// Register the process-wide cache so background jobs (grabber, workflows, bot, tasks) can invalidate it.
pub fn set_global(cache: ApiCache) {
    let _ = GLOBAL.set(cache);
}

/// Drop cached reads for an account after a change made outside an HTTP request.
pub fn invalidate(account_id: &str) {
    if let Some(c) = GLOBAL.get() {
        let c = c.clone();
        let id = account_id.to_string();
        tokio::spawn(async move { c.invalidate_account(&id).await });
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CacheEntry {
    body: String,
    stored_at: u64,
    expires_at: u64,
}

#[derive(Debug, Clone, Serialize)]
pub struct CacheStats {
    pub entries: usize,
    pub hits: u64,
    pub misses: u64,
    pub disk_path: String,
}

#[derive(Clone)]
pub struct ApiCache {
    entries: Arc<RwLock<HashMap<String, CacheEntry>>>,
    path: PathBuf,
    dirty: Arc<AtomicBool>,
    hits: Arc<AtomicU64>,
    misses: Arc<AtomicU64>,
}

fn now_sec() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

impl ApiCache {
    pub fn load(path: PathBuf) -> Self {
        let now = now_sec();
        let initial: HashMap<String, CacheEntry> = std::fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<HashMap<String, CacheEntry>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .filter(|(_, e)| e.expires_at > now)
            .collect();
        Self {
            entries: Arc::new(RwLock::new(initial)),
            path,
            dirty: Arc::new(AtomicBool::new(false)),
            hits: Arc::new(AtomicU64::new(0)),
            misses: Arc::new(AtomicU64::new(0)),
        }
    }

    pub async fn get(&self, key: &str) -> Option<(String, u64)> {
        let now = now_sec();
        let map = self.entries.read().await;
        if let Some(e) = map.get(key) {
            if e.expires_at > now {
                self.hits.fetch_add(1, Ordering::Relaxed);
                return Some((e.body.clone(), now.saturating_sub(e.stored_at)));
            }
        }
        None
    }

    pub async fn put(&self, key: String, body: String, ttl_secs: u64) {
        let now = now_sec();
        {
            let mut map = self.entries.write().await;
            map.insert(
                key,
                CacheEntry {
                    body,
                    stored_at: now,
                    expires_at: now + ttl_secs,
                },
            );
            // Periodic prune if map grows large
            if map.len() > 500 {
                map.retain(|_, e| e.expires_at > now);
            }
        }
        self.schedule_flush();
    }

    pub async fn invalidate_account(&self, account_id: &str) {
        let needle = format!("/accounts/{}", account_id);
        let removed = {
            let mut map = self.entries.write().await;
            let before = map.len();
            map.retain(|k, _| !k.contains(&needle) && !k.starts_with("/fleet/"));
            before != map.len()
        };
        if removed {
            self.schedule_flush();
        }
    }

    /// Drop everything except quasi-static metadata (regions, images, subnets…).
    pub async fn invalidate_dynamic(&self) {
        let removed = {
            let mut map = self.entries.write().await;
            let before = map.len();
            map.retain(|k, _| ttl_for_path(k.split('?').next().unwrap_or(k)).is_some_and(|t| t >= 6 * 3600));
            before != map.len()
        };
        if removed {
            self.schedule_flush();
        }
    }

    pub async fn clear(&self) {
        {
            let mut map = self.entries.write().await;
            map.clear();
        }
        let _ = std::fs::remove_file(&self.path);
    }

    pub async fn stats(&self) -> CacheStats {
        let now = now_sec();
        let map = self.entries.read().await;
        let entries = map.values().filter(|e| e.expires_at > now).count();
        CacheStats {
            entries,
            hits: self.hits.load(Ordering::Relaxed),
            misses: self.misses.load(Ordering::Relaxed),
            disk_path: self.path.to_string_lossy().to_string(),
        }
    }

    fn schedule_flush(&self) {
        if self.dirty.swap(true, Ordering::SeqCst) {
            return;
        }
        let this = self.clone();
        tokio::spawn(async move {
            tokio::time::sleep(std::time::Duration::from_secs(2)).await;
            this.dirty.store(false, Ordering::SeqCst);
            let now = now_sec();
            let snapshot: HashMap<String, CacheEntry> = {
                let map = this.entries.read().await;
                map.iter()
                    .filter(|(_, e)| e.expires_at > now)
                    .map(|(k, v)| (k.clone(), v.clone()))
                    .collect()
            };
            if let Some(parent) = Path::new(&this.path).parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string(&snapshot) {
                let tmp = this.path.with_extension("json.tmp");
                if std::fs::write(&tmp, json).is_ok() {
                    let _ = std::fs::rename(&tmp, &this.path);
                }
            }
        });
    }
}

/// Tiered TTL policy for read-only OCI proxy endpoints (path is relative to `/api`).
fn ttl_for_path(path: &str) -> Option<u64> {
    // 1. Quasi-static metadata (6 hours)
    if path.ends_with("/availability-domains")
        || path.ends_with("/operating-systems")
        || path.ends_with("/images")
        || path.ends_with("/subnets")
        || path.ends_with("/vcns")
        || path.ends_with("/regions")
    {
        return Some(6 * 3600);
    }

    // 2. Low-frequency resources (5 minutes)
    if path.ends_with("/boot-volumes")
        || path.ends_with("/block-volumes")
        || path.ends_with("/backups")
        || path.ends_with("/custom-images")
        || path.ends_with("/security-lists")
        || path.ends_with("/nsgs")
        || path.ends_with("/public-ips")
        || path.ends_with("/buckets")
        || path.ends_with("/limits")
        || path.ends_with("/egress")
        || path == "/fleet/egress"
        || path.ends_with("/usage")
        || path == "/fleet/usage"
    {
        return Some(300);
    }

    // 3. Medium-frequency resources (2 minutes)
    if path.ends_with("/instances")
        || path.ends_with("/audit")
        || path == "/fleet/overview"
        || path == "/fleet/instances"
    {
        return Some(120);
    }

    None
}

fn extract_account_id(path: &str) -> Option<&str> {
    let rest = path.strip_prefix("/accounts/")?;
    let id = rest.split('/').next()?;
    if id.is_empty() || id.starts_with("batch") {
        None
    } else {
        Some(id)
    }
}

fn strip_refresh_param(query: Option<&str>) -> (String, bool) {
    let Some(q) = query else {
        return (String::new(), false);
    };
    let mut bypass = false;
    let mut kept = Vec::new();
    for part in q.split('&') {
        if part.is_empty() {
            continue;
        }
        if let Some((k, v)) = part.split_once('=') {
            if k == "refresh" && (v == "1" || v.eq_ignore_ascii_case("true")) {
                bypass = true;
                continue;
            }
        }
        kept.push(part);
    }
    kept.sort();
    (kept.join("&"), bypass)
}

pub async fn cache_middleware(State(state): State<AppState>, req: Request, next: Next) -> Response {
    let method = req.method().clone();
    let raw_path = req.uri().path().to_string();
    let path = raw_path.strip_prefix("/api").unwrap_or(&raw_path).to_string();

    // Non-GET: execute and invalidate relevant cache on success
    if method != Method::GET {
        let resp = next.run(req).await;
        if resp.status().is_success() {
            if let Some(acc_id) = extract_account_id(&path) {
                state.cache.invalidate_account(acc_id).await;
            } else {
                // Tasks, grab jobs, automation, batch account ops… may touch any account.
                state.cache.invalidate_dynamic().await;
            }
        }
        return resp;
    }

    let Some(ttl) = ttl_for_path(&path) else {
        return next.run(req).await;
    };

    let (norm_q, bypass) = strip_refresh_param(req.uri().query());
    let key = if norm_q.is_empty() {
        path.clone()
    } else {
        format!("{}?{}", path, norm_q)
    };

    if !bypass {
        if let Some((body, age)) = state.cache.get(&key).await {
            let mut resp = Response::builder()
                .status(StatusCode::OK)
                .header("content-type", "application/json")
                .header("x-cache", "HIT")
                .header("x-cache-age", age.to_string())
                .body(Body::from(body))
                .unwrap();
            let _ = resp.headers_mut();
            return resp;
        }
    }

    state.cache.misses.fetch_add(1, Ordering::Relaxed);
    let resp = next.run(req).await;
    if resp.status() != StatusCode::OK {
        return resp;
    }

    let (mut parts, body) = resp.into_parts();
    // Buffer generously; only bodies up to MAX_CACHE_BODY_BYTES are stored, larger ones are passed through.
    let bytes = match to_bytes(body, MAX_PASSTHROUGH_BYTES).await {
        Ok(b) => b,
        Err(e) => {
            tracing::warn!("cache: failed to buffer {}: {}", key, e);
            return Response::builder()
                .status(StatusCode::BAD_GATEWAY)
                .header("content-type", "application/json")
                .body(Body::from(r#"{"error":"响应过大，无法读取"}"#))
                .unwrap();
        }
    };

    if bytes.len() <= MAX_CACHE_BODY_BYTES {
        if let Ok(text) = std::str::from_utf8(&bytes) {
            state.cache.put(key, text.to_string(), ttl).await;
        }
    }
    parts.headers.insert(
        "x-cache",
        HeaderValue::from_static(if bypass { "BYPASS" } else { "MISS" }),
    );
    Response::from_parts(parts, Body::from(bytes))
}
