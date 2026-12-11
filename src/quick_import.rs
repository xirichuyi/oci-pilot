//! Quick account import from the cloud console.
//!
//! The panel opens a one-time session (token). Two clients can then deliver an API key to it
//! without the user downloading or pasting files:
//! - a shell script run in Cloud Shell, which creates the key with the official CLI;
//! - a bookmarklet run on the console's "Add API key" page, which generates the key pair in the
//!   browser and reads the configuration preview.
//!
//! Both POST to the public, token-gated `/api/qi/{token}`; the panel polls the session status.

use std::collections::HashMap;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::extract::{Path, State};
use axum::http::{HeaderMap, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::api::{ApiResult, AppState};
use crate::config::AccountSummary;

const TTL: Duration = Duration::from_secs(30 * 60);
const MAX_ATTEMPTS: u32 = 12;
const MAX_SESSIONS: usize = 20;

#[derive(Clone, PartialEq)]
enum Status {
    Pending,
    Done,
    Failed,
}

struct Session {
    origin: String,
    expires: Instant,
    status: Status,
    busy: bool,
    attempts: u32,
    error: Option<String>,
    source: Option<String>,
    account: Option<AccountSummary>,
}

static SESSIONS: LazyLock<Mutex<HashMap<String, Session>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

fn prune(map: &mut HashMap<String, Session>) {
    let now = Instant::now();
    // Finished sessions stay readable for a while so the panel can show the result.
    map.retain(|_, s| s.expires > now || (s.status != Status::Pending && s.expires + Duration::from_secs(600) > now));
}

/// Routes behind the panel login.
pub fn routes() -> Router<AppState> {
    Router::new()
        .route("/accounts/quick-import", post(create_session))
        .route("/accounts/quick-import/{token}", get(session_status).delete(cancel_session))
}

/// Routes reachable without the panel login; every one requires a live session token.
pub fn public_routes() -> Router<AppState> {
    // The bookmarklet posts from the console's origin; nothing else in the API allows cross-origin calls.
    Router::new()
        .route("/qi/{token}/cloudshell.sh", get(cloudshell_script))
        .route("/qi/{token}", post(deliver))
        .layer(tower_http::cors::CorsLayer::permissive())
}

fn valid_origin(o: &str) -> bool {
    (o.starts_with("https://") || o.starts_with("http://"))
        && o.len() < 200
        && o.chars().all(|c| c.is_ascii_alphanumeric() || ".:/-[]_".contains(c))
        && !o["https://".len().min(o.len())..].contains('/')
}

fn valid_token(t: &str) -> bool {
    t.len() == 48 && t.chars().all(|c| c.is_ascii_hexdigit())
}

#[derive(Deserialize)]
struct CreateReq {
    /// The panel's public origin as the browser sees it (scheme://host[:port]).
    origin: String,
}

async fn create_session(Json(req): Json<CreateReq>) -> ApiResult<Value> {
    let origin = req.origin.trim().trim_end_matches('/').to_string();
    if !valid_origin(&origin) {
        return Err(anyhow::anyhow!("面板地址无效：{}", origin).into());
    }
    let token = crate::crypto::random_token(24);
    let mut map = SESSIONS.lock().unwrap();
    prune(&mut map);
    if map.values().filter(|s| s.status == Status::Pending).count() >= MAX_SESSIONS {
        return Err(anyhow::anyhow!("未完成的快捷导入太多，请稍后再试").into());
    }
    map.insert(
        token.clone(),
        Session { origin: origin.clone(), expires: Instant::now() + TTL, status: Status::Pending, busy: false, attempts: 0, error: None, source: None, account: None },
    );
    Ok(Json(json!({
        "token": token,
        "expires_in": TTL.as_secs(),
        "command": format!("curl -fsSL {origin}/api/qi/{token}/cloudshell.sh | bash"),
    })))
}

async fn session_status(Path(token): Path<String>) -> ApiResult<Value> {
    let mut map = SESSIONS.lock().unwrap();
    prune(&mut map);
    let Some(s) = map.get(&token) else {
        return Ok(Json(json!({ "status": "expired" })));
    };
    let status = match s.status {
        Status::Pending if s.busy => "importing",
        Status::Pending => "pending",
        Status::Done => "done",
        Status::Failed => "failed",
    };
    Ok(Json(json!({
        "status": status,
        "error": s.error,
        "source": s.source,
        "attempts": s.attempts,
        "account": s.account,
        "expires_in": s.expires.saturating_duration_since(Instant::now()).as_secs(),
    })))
}

async fn cancel_session(Path(token): Path<String>) -> ApiResult<Value> {
    SESSIONS.lock().unwrap().remove(&token);
    Ok(Json(json!({ "ok": true })))
}

fn err(code: StatusCode, msg: &str, retry: bool) -> Response {
    (code, Json(json!({ "error": msg, "retry": retry }))).into_response()
}

async fn cloudshell_script(Path(token): Path<String>) -> Response {
    let token = token.trim_end_matches(".sh").to_string();
    let origin = {
        let mut map = SESSIONS.lock().unwrap();
        prune(&mut map);
        match map.get(&token) {
            Some(s) if s.status == Status::Pending && valid_token(&token) => s.origin.clone(),
            _ => {
                let body = "echo '✗ 这条导入命令已过期或已使用，请回到面板重新生成。' >&2; exit 1\n";
                return (StatusCode::OK, [(header::CONTENT_TYPE, "text/plain; charset=utf-8")], body).into_response();
            }
        }
    };
    // Both values were validated to contain no shell metacharacters.
    let body = CLOUDSHELL_SCRIPT.replace("__PANEL__", &origin).replace("__TOKEN__", &token);
    (StatusCode::OK, [(header::CONTENT_TYPE, "text/plain; charset=utf-8"), (header::CACHE_CONTROL, "no-store")], body).into_response()
}

#[derive(Deserialize)]
struct DeliverReq {
    ini_config: String,
    private_key_pem: String,
    #[serde(default)]
    source: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

async fn deliver(State(state): State<AppState>, Path(token): Path<String>, _h: HeaderMap, Json(req): Json<DeliverReq>) -> Response {
    {
        let mut map = SESSIONS.lock().unwrap();
        prune(&mut map);
        let Some(s) = map.get_mut(&token) else {
            return err(StatusCode::GONE, "导入链接已过期或不存在，请回到面板重新生成", false);
        };
        match s.status {
            Status::Done => return err(StatusCode::GONE, "这个导入链接已经用过了", false),
            Status::Failed => return err(StatusCode::GONE, s.error.as_deref().unwrap_or("导入失败"), false),
            Status::Pending => {}
        }
        if s.busy {
            return err(StatusCode::CONFLICT, "正在导入，请稍候", true);
        }
        if s.attempts >= MAX_ATTEMPTS {
            return err(StatusCode::TOO_MANY_REQUESTS, "尝试次数过多，请回到面板重新生成", false);
        }
        if req.ini_config.len() > 4096 || req.private_key_pem.len() > 16384 {
            return err(StatusCode::PAYLOAD_TOO_LARGE, "数据过大", false);
        }
        s.busy = true;
        s.attempts += 1;
        s.source = req.source.clone().filter(|v| v.len() < 32);
    }

    let res = crate::api::import_account(&state, req.ini_config, req.private_key_pem, req.name.filter(|n| !n.trim().is_empty())).await;

    let mut map = SESSIONS.lock().unwrap();
    let Some(s) = map.get_mut(&token) else {
        return err(StatusCode::GONE, "导入会话已被取消", false);
    };
    s.busy = false;
    match res {
        Ok(summary) => {
            s.status = Status::Done;
            s.error = None;
            s.account = Some(summary.clone());
            drop(map);
            let cache = state.cache.clone();
            tokio::spawn(async move { cache.invalidate_dynamic().await });
            (StatusCode::OK, Json(json!({ "ok": true, "account": summary }))).into_response()
        }
        Err(e) => {
            let msg = e.to_string();
            // A freshly added key takes a little while to become active: let the client retry.
            let retry = msg.contains("密钥验证失败") && s.attempts < MAX_ATTEMPTS;
            s.error = Some(msg.clone());
            if !retry {
                s.status = Status::Failed;
            }
            err(if retry { StatusCode::CONFLICT } else { StatusCode::BAD_REQUEST }, &msg, retry)
        }
    }
}

const CLOUDSHELL_SCRIPT: &str = r#"#!/usr/bin/env bash
# OCI Pilot 快捷导入：在 OCI 控制台的 Cloud Shell 中运行。
# 为当前登录的用户新建一个 API 签名密钥，并把它导入到面板。不会修改或删除已有的密钥。
set -euo pipefail
PANEL='__PANEL__'
TOKEN='__TOKEN__'

say() { printf '\033[1;34m==>\033[0m %s\n' "$*"; }
ok()  { printf '\033[1;32m✓\033[0m %s\n' "$*"; }
die() { printf '\033[1;31m✗ %s\033[0m\n' "$*" >&2; exit 1; }

command -v oci >/dev/null 2>&1 || die "没有找到 oci 命令。请在 OCI 控制台右上角打开 Cloud Shell，再运行这条命令。"
command -v openssl >/dev/null 2>&1 || die "缺少 openssl"
command -v python3 >/dev/null 2>&1 || die "缺少 python3"

umask 077
WORK="$(mktemp -d)"
FP=""
USER_OCID=""
cleanup() {
  if [ -n "$FP" ] && [ ! -f "$WORK/imported" ]; then
    say "导入没有完成，正在删除刚添加的 API 密钥 $FP"
    oci iam user api-key delete --user-id "$USER_OCID" --fingerprint "$FP" --force </dev/null >/dev/null 2>&1 || \
      printf '  请到控制台「我的配置文件 → API 密钥」手动删除指纹为 %s 的密钥\n' "$FP"
  fi
  rm -rf "$WORK"
}
trap cleanup EXIT

# Cloud Shell signs CLI calls with a delegation token; its claims name the user and tenancy.
claim() {
  local f="${OCI_DELEGATION_TOKEN_FILE:-}"
  [ -n "$f" ] && [ -r "$f" ] || return 0
  python3 - "$f" "$1" 2>/dev/null <<'PY' || true
import base64, json, sys
parts = open(sys.argv[1]).read().strip().split('.')
p = parts[1] + '=' * (-len(parts[1]) % 4)
print(json.loads(base64.urlsafe_b64decode(p)).get(sys.argv[2], ''))
PY
}

ask() {
  local v=""
  if [ -r /dev/tty ]; then read -r -p "$1" v </dev/tty || true; fi
  printf '%s' "$v"
}

USER_OCID="${OCI_CS_USER_OCID:-}"
case "$USER_OCID" in ocid1.user.*) ;; *) USER_OCID="$(claim sub)";; esac
case "$USER_OCID" in ocid1.user.*) ;; *) USER_OCID="$(ask '请输入你的用户 OCID（控制台「我的配置文件」里可以复制）：')";; esac
case "$USER_OCID" in ocid1.user.*) ;; *) die "无法确定当前用户的 OCID";; esac

TENANCY="${OCI_TENANCY:-}"
case "$TENANCY" in ocid1.tenancy.*) ;; *) TENANCY="$(claim tenant)";; esac
case "$TENANCY" in ocid1.tenancy.*) ;; *) TENANCY="$(ask '请输入租户 OCID：')";; esac
case "$TENANCY" in ocid1.tenancy.*) ;; *) die "无法确定租户 OCID";; esac

say "读取主区域"
REGION="$(oci iam region-subscription list --tenancy-id "$TENANCY" --query 'data[?"is-home-region"]|[0]."region-name"' --raw-output </dev/null 2>/dev/null || true)"
[ -n "$REGION" ] && [ "$REGION" != "null" ] || REGION="${OCI_REGION:-}"
[ -n "$REGION" ] || die "无法确定区域"
ok "用户 ${USER_OCID:0:32}…  区域 $REGION"

say "检查已有的 API 密钥数量"
if ! oci iam user api-key list --user-id "$USER_OCID" </dev/null >"$WORK/keys.json" 2>"$WORK/err"; then
  die "读取 API 密钥失败：$(tail -n 3 "$WORK/err")"
fi
COUNT="$(python3 -c '
import json, sys
s = open(sys.argv[1]).read().strip()
d = json.loads(s).get("data", []) if s else []
print(sum(1 for k in d if k.get("lifecycle-state") != "DELETED"))' "$WORK/keys.json")"
if [ "$COUNT" -ge 3 ]; then
  die "这个用户已经有 $COUNT 个 API 密钥（上限 3 个）。请先在「我的配置文件 → API 密钥」删除一个不用的，再重新运行。"
fi

say "生成新的密钥对并上传公钥"
openssl genrsa -out "$WORK/key.pem" 2048 >/dev/null 2>&1
openssl rsa -in "$WORK/key.pem" -pubout -out "$WORK/pub.pem" >/dev/null 2>&1
if ! FP="$(oci iam user api-key upload --user-id "$USER_OCID" --key-file "$WORK/pub.pem" --query 'data.fingerprint' --raw-output </dev/null 2>"$WORK/err")"; then
  FP=""
  die "上传公钥失败：$(tail -n 3 "$WORK/err")"
fi
ok "已添加 API 密钥，指纹 $FP"

say "发送到面板并验证（新密钥生效通常需要几十秒）"
if python3 - "$PANEL" "$TOKEN" "$WORK/key.pem" "$USER_OCID" "$FP" "$TENANCY" "$REGION" <<'PY'
import json, sys, time, urllib.error, urllib.request
panel, token, keyf, user, fp, ten, reg = sys.argv[1:8]
ini = f"[DEFAULT]\nuser={user}\nfingerprint={fp}\ntenancy={ten}\nregion={reg}\n"
body = json.dumps({"ini_config": ini, "private_key_pem": open(keyf).read(), "source": "cloudshell"}).encode()
net_fail = 0
for i in range(12):
    req = urllib.request.Request(f"{panel}/api/qi/{token}", data=body, method="POST",
                                 headers={"Content-Type": "application/json", "User-Agent": "oci-pilot-quick-import/1"})
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            d = json.loads(r.read() or b"{}").get("account") or {}
            print("\033[1;32m✓\033[0m 导入成功：" + (d.get("tenancy_name") or d.get("name") or "") + "，回到面板即可看到这个账号。")
            sys.exit(0)
    except urllib.error.HTTPError as e:
        try:
            d = json.loads(e.read())
        except Exception:
            d = {"error": f"HTTP {e.code}"}
        if d.get("retry"):
            print(f"  密钥还没生效，10 秒后重试（{i + 1}）…", flush=True)
            time.sleep(10)
            continue
        print("\033[1;31m✗\033[0m 面板拒绝导入：" + str(d.get("error")), file=sys.stderr)
        sys.exit(1)
    except Exception as e:
        net_fail += 1
        if net_fail >= 3:
            print(f"\033[1;31m✗\033[0m 连不上面板 {panel}：{e}", file=sys.stderr)
            sys.exit(1)
        time.sleep(5)
print("\033[1;31m✗\033[0m 等待密钥生效超时", file=sys.stderr)
sys.exit(1)
PY
then
  touch "$WORK/imported"
else
  exit 1
fi
"#;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn origin_validation() {
        assert!(valid_origin("https://a-b.trycloudflare.com"));
        assert!(valid_origin("http://127.0.0.1:8088"));
        assert!(!valid_origin("https://x.com/path"));
        assert!(!valid_origin("https://x.com';rm -rf /;'"));
        assert!(!valid_origin("javascript:alert(1)"));
    }
}
