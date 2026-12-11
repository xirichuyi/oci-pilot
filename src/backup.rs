//! Automatic local backups of the data directory.
//!
//! Every day (and on demand) the files needed to restore the panel are copied into
//! `data/backups/<UTC timestamp>/`; the newest `KEEP` are kept. Restoring is copying the files
//! back while the service is stopped. These copies protect against mistakes and corrupted
//! files, not against losing the disk: use the password-sealed export for off-site copies.

use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::{Context, Result};
use serde::Serialize;

pub const KEEP: usize = 7;
const EVERY: Duration = Duration::from_secs(24 * 3600);
/// Files that make up the panel's state. master.key is required to decrypt config.json.
const FILES: [&str; 4] = ["config.json", "master.key", "jobs.json", "tasks.json"];

#[derive(Serialize)]
pub struct BackupInfo {
    pub name: String,
    pub created_at: String,
    pub files: Vec<String>,
    pub bytes: u64,
}

fn backups_dir(data: &Path) -> PathBuf {
    data.join("backups")
}

#[cfg(unix)]
fn private(p: &Path, mode: u32) {
    use std::os::unix::fs::PermissionsExt;
    let _ = std::fs::set_permissions(p, std::fs::Permissions::from_mode(mode));
}
#[cfg(not(unix))]
fn private(_: &Path, _: u32) {}

/// Copy the state files into a new timestamped folder and prune old ones.
pub fn run(data: &Path) -> Result<BackupInfo> {
    let root = backups_dir(data);
    std::fs::create_dir_all(&root)?;
    private(&root, 0o700);
    let now = chrono::Utc::now();
    let mut name = now.format("%Y%m%d-%H%M%S").to_string();
    let mut dir = root.join(&name);
    if dir.exists() {
        name.push_str("-1");
        dir = root.join(&name);
    }
    let tmp = root.join(format!(".{}.tmp", name));
    std::fs::create_dir_all(&tmp)?;
    private(&tmp, 0o700);
    let mut files = Vec::new();
    let mut bytes = 0;
    for f in FILES {
        let src = data.join(f);
        if !src.is_file() {
            continue;
        }
        let dst = tmp.join(f);
        bytes += std::fs::copy(&src, &dst).with_context(|| format!("复制 {} 失败", f))?;
        private(&dst, 0o600);
        files.push(f.to_string());
    }
    if !files.iter().any(|f| f == "config.json") {
        let _ = std::fs::remove_dir_all(&tmp);
        anyhow::bail!("没有找到 config.json，跳过备份");
    }
    // Rename into place only once complete, so a half-written backup never looks valid.
    std::fs::rename(&tmp, &dir)?;
    prune(&root);
    Ok(BackupInfo { name, created_at: now.to_rfc3339(), files, bytes })
}

fn snapshot_dirs(root: &Path) -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = std::fs::read_dir(root)
        .map(|rd| rd.filter_map(|e| e.ok()).map(|e| e.path()).filter(|p| p.is_dir() && !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with('.'))).collect())
        .unwrap_or_default();
    dirs.sort();
    dirs
}

fn prune(root: &Path) {
    let dirs = snapshot_dirs(root);
    if dirs.len() > KEEP {
        for d in &dirs[..dirs.len() - KEEP] {
            let _ = std::fs::remove_dir_all(d);
        }
    }
    // Leftovers from an interrupted backup.
    if let Ok(rd) = std::fs::read_dir(root) {
        for e in rd.filter_map(|e| e.ok()) {
            if e.file_name().to_string_lossy().ends_with(".tmp") {
                let _ = std::fs::remove_dir_all(e.path());
            }
        }
    }
}

/// Newest first.
pub fn list(data: &Path) -> Vec<BackupInfo> {
    let mut out: Vec<BackupInfo> = snapshot_dirs(&backups_dir(data))
        .into_iter()
        .map(|d| {
            let name = d.file_name().map(|n| n.to_string_lossy().to_string()).unwrap_or_default();
            let mut files = Vec::new();
            let mut bytes = 0;
            if let Ok(rd) = std::fs::read_dir(&d) {
                for e in rd.filter_map(|e| e.ok()) {
                    bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                    files.push(e.file_name().to_string_lossy().to_string());
                }
            }
            files.sort();
            let created_at = chrono::NaiveDateTime::parse_from_str(&name[..15.min(name.len())], "%Y%m%d-%H%M%S")
                .map(|t| t.and_utc().to_rfc3339())
                .unwrap_or_default();
            BackupInfo { name, created_at, files, bytes }
        })
        .collect();
    out.reverse();
    out
}

fn latest_age(data: &Path) -> Option<Duration> {
    let newest = snapshot_dirs(&backups_dir(data)).pop()?;
    std::fs::metadata(newest).ok()?.modified().ok()?.elapsed().ok()
}

/// Back up once a day: shortly after start if the last backup is older than a day, then hourly checks.
pub fn spawn(data: PathBuf) {
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(120)).await;
        loop {
            if latest_age(&data).map(|a| a >= EVERY).unwrap_or(true) {
                let d = data.clone();
                match tokio::task::spawn_blocking(move || run(&d)).await {
                    Ok(Ok(b)) => tracing::info!("自动备份完成：backups/{}（{} 个文件）", b.name, b.files.len()),
                    Ok(Err(e)) => tracing::warn!("自动备份失败：{:#}", e),
                    Err(e) => tracing::warn!("自动备份失败：{}", e),
                }
            }
            tokio::time::sleep(Duration::from_secs(3600)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn backup_and_prune() {
        let data = std::env::temp_dir().join(format!("ocipilot-bk-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&data).unwrap();
        std::fs::write(data.join("config.json"), "{}").unwrap();
        std::fs::write(data.join("master.key"), "k").unwrap();
        for i in 0..(KEEP + 2) {
            // Distinct names without waiting a second between runs.
            std::fs::create_dir_all(backups_dir(&data).join(format!("2026010{}-000000", i))).unwrap();
        }
        let b = run(&data).unwrap();
        assert_eq!(b.files, vec!["config.json", "master.key"]);
        let l = list(&data);
        assert_eq!(l.len(), KEEP);
        assert_eq!(l[0].name, b.name, "newest first");
        std::fs::remove_dir_all(&data).unwrap();
    }
}
