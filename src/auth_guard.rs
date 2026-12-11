//! Panel login hardening: per-IP brute-force lockout, client IP detection behind a local
//! reverse proxy / tunnel, session lifetime rules, and the CLI password-reset handshake.

use std::collections::HashMap;
use std::net::SocketAddr;
use std::path::PathBuf;
use std::sync::{LazyLock, Mutex};
use std::time::{Duration, Instant};

use axum::http::HeaderMap;
use chrono::{DateTime, Utc};

use crate::config::StoredToken;

/// Failed attempts allowed from one IP within `WINDOW` before it is locked out.
pub const MAX_FAILS: u32 = 5;
const WINDOW: Duration = Duration::from_secs(15 * 60);
const LOCK: Duration = Duration::from_secs(15 * 60);

/// A browser session expires after this long without use…
pub const SESSION_IDLE_DAYS: i64 = 7;
/// …and in any case this long after login.
pub const SESSION_MAX_DAYS: i64 = 30;

struct Entry {
    fails: u32,
    first: Instant,
    locked_until: Option<Instant>,
}

static ATTEMPTS: LazyLock<Mutex<HashMap<String, Entry>>> = LazyLock::new(|| Mutex::new(HashMap::new()));

/// The caller's IP. Forwarding headers are trusted only when the TCP peer is local
/// (cloudflared, Caddy, Nginx on the same host); a direct client cannot spoof them.
pub fn client_ip(peer: SocketAddr, headers: &HeaderMap) -> String {
    if peer.ip().is_loopback() {
        let h = |name: &str| headers.get(name).and_then(|v| v.to_str().ok()).map(str::trim).filter(|s| !s.is_empty());
        if let Some(ip) = h("cf-connecting-ip").or_else(|| h("x-real-ip")) {
            return ip.to_string();
        }
        if let Some(first) = h("x-forwarded-for").and_then(|v| v.split(',').next()).map(str::trim).filter(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    peer.ip().to_string()
}

/// `Err(seconds)` while the IP is locked out.
pub fn check(ip: &str) -> Result<(), u64> {
    let mut map = ATTEMPTS.lock().unwrap();
    let now = Instant::now();
    map.retain(|_, e| e.locked_until.map(|t| t > now).unwrap_or(false) || now.duration_since(e.first) < WINDOW);
    match map.get(ip).and_then(|e| e.locked_until) {
        Some(t) if t > now => Err(t.duration_since(now).as_secs().max(1)),
        _ => Ok(()),
    }
}

/// Record a failure. Returns `Some(remaining_attempts)` or `None` when this failure locked the IP.
pub fn fail(ip: &str) -> Option<u32> {
    let mut map = ATTEMPTS.lock().unwrap();
    let now = Instant::now();
    let e = map.entry(ip.to_string()).or_insert(Entry { fails: 0, first: now, locked_until: None });
    if now.duration_since(e.first) >= WINDOW {
        *e = Entry { fails: 0, first: now, locked_until: None };
    }
    e.fails += 1;
    if e.fails >= MAX_FAILS {
        e.locked_until = Some(now + LOCK);
        None
    } else {
        Some(MAX_FAILS - e.fails)
    }
}

pub fn success(ip: &str) {
    ATTEMPTS.lock().unwrap().remove(ip);
}

pub fn lock_minutes() -> u64 {
    LOCK.as_secs() / 60
}

fn parse(ts: &str) -> Option<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(ts).ok().map(|d| d.with_timezone(&Utc))
}

/// When a browser session stops being valid (`None` for API tokens, which do not expire).
pub fn session_expires_at(t: &StoredToken) -> Option<DateTime<Utc>> {
    if t.kind != "session" {
        return None;
    }
    let created = parse(&t.created_at)?;
    let last = t.last_used_at.as_deref().and_then(parse).unwrap_or(created);
    Some((last + chrono::Duration::days(SESSION_IDLE_DAYS)).min(created + chrono::Duration::days(SESSION_MAX_DAYS)))
}

pub fn is_expired(t: &StoredToken) -> bool {
    match session_expires_at(t) {
        Some(at) => at <= Utc::now(),
        // A session whose timestamps can't be read is not trusted.
        None => t.kind == "session",
    }
}

// ------------------------------------------------------------ CLI reset handshake

/// `oci-pilot reset-password` drops this file; the running server (or the next start) applies it.
/// Editing config.json directly would be overwritten by a running server's next save.
pub fn reset_flag_path() -> PathBuf {
    crate::crypto::data_dir().join("reset-auth.flag")
}

pub struct ResetRequest {
    pub keep_totp: bool,
}

pub fn request_reset(keep_totp: bool) -> std::io::Result<PathBuf> {
    let p = reset_flag_path();
    if let Some(dir) = p.parent() {
        std::fs::create_dir_all(dir)?;
    }
    std::fs::write(&p, if keep_totp { "keep_totp\n" } else { "all\n" })?;
    Ok(p)
}

/// Take a pending reset request, if any.
pub fn take_reset() -> Option<ResetRequest> {
    let p = reset_flag_path();
    let body = std::fs::read_to_string(&p).ok()?;
    let _ = std::fs::remove_file(&p);
    Some(ResetRequest { keep_totp: body.trim() == "keep_totp" })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tok(kind: &str, created_days_ago: i64, used_days_ago: Option<i64>) -> StoredToken {
        let now = Utc::now();
        StoredToken {
            id: "x".into(),
            name: "x".into(),
            hash: "h".into(),
            prefix: "p".into(),
            created_at: (now - chrono::Duration::days(created_days_ago)).to_rfc3339(),
            last_used_at: used_days_ago.map(|d| (now - chrono::Duration::days(d)).to_rfc3339()),
            kind: kind.into(),
        }
    }

    #[test]
    fn session_lifetime() {
        assert!(!is_expired(&tok("session", 1, Some(0))));
        assert!(is_expired(&tok("session", 10, Some(8))), "idle for 8 days");
        assert!(!is_expired(&tok("session", 20, Some(1))), "used recently, within 30 days");
        assert!(is_expired(&tok("session", 31, Some(0))), "older than 30 days even if active");
        assert!(!is_expired(&tok("api", 400, None)), "API tokens do not expire");
    }

    #[test]
    fn lockout_after_max_fails() {
        let ip = "203.0.113.77";
        assert!(check(ip).is_ok());
        for i in 1..MAX_FAILS {
            assert_eq!(fail(ip), Some(MAX_FAILS - i));
        }
        assert_eq!(fail(ip), None);
        assert!(check(ip).is_err());
        success(ip);
        assert!(check(ip).is_ok());
    }

    #[test]
    fn forwarded_ip_only_from_local_peer() {
        let mut h = HeaderMap::new();
        h.insert("cf-connecting-ip", "198.51.100.9".parse().unwrap());
        assert_eq!(client_ip("127.0.0.1:5000".parse().unwrap(), &h), "198.51.100.9");
        assert_eq!(client_ip("192.0.2.4:5000".parse().unwrap(), &h), "192.0.2.4");
    }
}
