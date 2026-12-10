//! Secrets at rest: AES-256-GCM with a master key, PBKDF2 for passwords/backups, TOTP.
use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use hmac::{Hmac, Mac};
use rand::RngCore;
use sha2::{Digest, Sha256};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::RwLock;

const ENC_PREFIX: &str = "enc:v1:";
const PW_PREFIX: &str = "pbkdf2-sha256$";
const PW_ITERS: u32 = 210_000;

static MASTER: RwLock<Option<[u8; 32]>> = RwLock::new(None);

pub fn data_dir() -> PathBuf {
    std::env::var("OCI_PILOT_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| PathBuf::from("data"))
}

fn key_path() -> PathBuf {
    data_dir().join("master.key")
}

pub fn master_key_from_env() -> bool {
    std::env::var("OCI_PILOT_MASTER_KEY").map(|s| !s.trim().is_empty()).unwrap_or(false)
}

pub fn random_bytes<const N: usize>() -> [u8; N] {
    let mut b = [0u8; N];
    rand::rng().fill_bytes(&mut b);
    b
}

pub fn random_token(n: usize) -> String {
    let mut b = vec![0u8; n];
    rand::rng().fill_bytes(&mut b);
    b.iter().map(|x| format!("{:02x}", x)).collect()
}

fn write_secret_file(path: &Path, content: &str) -> Result<()> {
    if let Some(p) = path.parent() {
        fs::create_dir_all(p)?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, content)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
    }
    fs::rename(&tmp, path)?;
    Ok(())
}

/// Load (or create on first run) the 256-bit master key.
pub fn init_master_key() -> Result<()> {
    let key = if let Ok(env) = std::env::var("OCI_PILOT_MASTER_KEY") {
        if env.trim().is_empty() {
            load_or_create_key_file()?
        } else {
            decode_key(env.trim()).context("OCI_PILOT_MASTER_KEY must be 32 bytes, base64")?
        }
    } else {
        load_or_create_key_file()?
    };
    *MASTER.write().unwrap() = Some(key);
    Ok(())
}

fn decode_key(s: &str) -> Result<[u8; 32]> {
    let raw = B64.decode(s.trim())?;
    raw.try_into().map_err(|_| anyhow!("master key must be 32 bytes"))
}

fn load_or_create_key_file() -> Result<[u8; 32]> {
    let p = key_path();
    if p.exists() {
        return decode_key(&fs::read_to_string(&p)?);
    }
    let k = random_bytes::<32>();
    write_secret_file(&p, &B64.encode(k))?;
    tracing::info!("generated new master key at {}", p.display());
    Ok(k)
}

/// Generate a new master key; the caller must re-save every encrypted value afterwards.
pub fn rotate_master_key() -> Result<()> {
    if master_key_from_env() {
        bail!("主密钥来自环境变量 OCI_PILOT_MASTER_KEY，请修改环境变量后重启来轮换");
    }
    let p = key_path();
    if p.exists() {
        let ts = chrono::Utc::now().format("%Y%m%d%H%M%S");
        let _ = fs::copy(&p, p.with_file_name(format!("master.key.old-{}", ts)));
    }
    let k = random_bytes::<32>();
    write_secret_file(&p, &B64.encode(k))?;
    *MASTER.write().unwrap() = Some(k);
    Ok(())
}

pub fn master_fingerprint() -> String {
    MASTER
        .read()
        .unwrap()
        .map(|k| {
            let h = Sha256::digest(k);
            h[..6].iter().map(|b| format!("{:02x}", b)).collect::<Vec<_>>().join(":")
        })
        .unwrap_or_default()
}

fn aes_encrypt(key: &[u8; 32], plain: &[u8]) -> Result<Vec<u8>> {
    let cipher = Aes256Gcm::new_from_slice(key)?;
    let nonce = random_bytes::<12>();
    let mut out = nonce.to_vec();
    out.extend(
        cipher
            .encrypt(Nonce::from_slice(&nonce), plain)
            .map_err(|_| anyhow!("encryption failed"))?,
    );
    Ok(out)
}

fn aes_decrypt(key: &[u8; 32], blob: &[u8]) -> Result<Vec<u8>> {
    anyhow::ensure!(blob.len() > 12, "ciphertext too short");
    let cipher = Aes256Gcm::new_from_slice(key)?;
    cipher
        .decrypt(Nonce::from_slice(&blob[..12]), &blob[12..])
        .map_err(|_| anyhow!("解密失败：主密钥不匹配或数据已损坏"))
}

pub fn is_encrypted(s: &str) -> bool {
    s.starts_with(ENC_PREFIX)
}

pub fn seal(plain: &str) -> Result<String> {
    if plain.is_empty() || is_encrypted(plain) {
        return Ok(plain.to_string());
    }
    let key = MASTER.read().unwrap().ok_or_else(|| anyhow!("master key not initialised"))?;
    Ok(format!("{}{}", ENC_PREFIX, B64.encode(aes_encrypt(&key, plain.as_bytes())?)))
}

pub fn open(stored: &str) -> Result<String> {
    let Some(b64) = stored.strip_prefix(ENC_PREFIX) else {
        return Ok(stored.to_string());
    };
    let key = MASTER.read().unwrap().ok_or_else(|| anyhow!("master key not initialised"))?;
    Ok(String::from_utf8(aes_decrypt(&key, &B64.decode(b64)?)?)?)
}

fn pbkdf2_key(password: &str, salt: &[u8], iters: u32) -> [u8; 32] {
    let mut out = [0u8; 32];
    pbkdf2::pbkdf2_hmac::<Sha256>(password.as_bytes(), salt, iters, &mut out);
    out
}

pub fn hash_password(pw: &str) -> String {
    let salt = random_bytes::<16>();
    let h = pbkdf2_key(pw, &salt, PW_ITERS);
    format!("{}{}${}${}", PW_PREFIX, PW_ITERS, B64.encode(salt), B64.encode(h))
}

pub fn is_password_hash(s: &str) -> bool {
    s.starts_with(PW_PREFIX)
}

pub fn verify_password(stored: &str, pw: &str) -> bool {
    let Some(rest) = stored.strip_prefix(PW_PREFIX) else {
        return constant_eq(stored.as_bytes(), pw.as_bytes());
    };
    let parts: Vec<&str> = rest.split('$').collect();
    if parts.len() != 3 {
        return false;
    }
    let (Ok(iters), Ok(salt), Ok(hash)) = (parts[0].parse::<u32>(), B64.decode(parts[1]), B64.decode(parts[2])) else {
        return false;
    };
    constant_eq(&pbkdf2_key(pw, &salt, iters), &hash)
}

pub fn constant_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

pub fn sha256_hex(s: &str) -> String {
    Sha256::digest(s.as_bytes()).iter().map(|b| format!("{:02x}", b)).collect()
}

// ---------- password-protected backup ----------

#[derive(serde::Serialize, serde::Deserialize)]
pub struct BackupEnvelope {
    pub format: String,
    pub version: u32,
    pub created_at: String,
    pub kdf: String,
    pub iterations: u32,
    pub salt: String,
    pub data: String,
}

pub fn backup_seal(password: &str, plain_json: &str) -> Result<BackupEnvelope> {
    anyhow::ensure!(password.chars().count() >= 8, "备份密码至少 8 位");
    let salt = random_bytes::<16>();
    let key = pbkdf2_key(password, &salt, PW_ITERS);
    Ok(BackupEnvelope {
        format: "oci-pilot-backup".into(),
        version: 1,
        created_at: chrono::Utc::now().to_rfc3339(),
        kdf: "pbkdf2-sha256".into(),
        iterations: PW_ITERS,
        salt: B64.encode(salt),
        data: B64.encode(aes_encrypt(&key, plain_json.as_bytes())?),
    })
}

pub fn backup_open(password: &str, env: &BackupEnvelope) -> Result<String> {
    anyhow::ensure!(env.format == "oci-pilot-backup", "不是 OCI Pilot 备份文件");
    let key = pbkdf2_key(password, &B64.decode(&env.salt)?, env.iterations);
    let plain = aes_decrypt(&key, &B64.decode(&env.data)?).map_err(|_| anyhow!("备份密码错误或文件已损坏"))?;
    Ok(String::from_utf8(plain)?)
}

// ---------- TOTP (RFC 6238, SHA-1, 6 digits, 30s) ----------

pub fn totp_new_secret() -> String {
    data_encoding::BASE32_NOPAD.encode(&random_bytes::<20>())
}

fn totp_at(secret: &[u8], counter: u64) -> u32 {
    let mut mac = <Hmac<sha1::Sha1> as Mac>::new_from_slice(secret).expect("hmac key");
    mac.update(&counter.to_be_bytes());
    let h = mac.finalize().into_bytes();
    let off = (h[19] & 0x0f) as usize;
    let bin = ((h[off] as u32 & 0x7f) << 24) | ((h[off + 1] as u32) << 16) | ((h[off + 2] as u32) << 8) | h[off + 3] as u32;
    bin % 1_000_000
}

pub fn totp_verify(secret_b32: &str, code: &str) -> bool {
    let code = code.trim().replace(' ', "");
    let Ok(want) = code.parse::<u32>() else { return false };
    let Ok(secret) = data_encoding::BASE32_NOPAD.decode(secret_b32.trim().to_uppercase().as_bytes()) else {
        return false;
    };
    let now = chrono::Utc::now().timestamp() as u64 / 30;
    [now - 1, now, now + 1].iter().any(|c| totp_at(&secret, *c) == want)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn totp_rfc_vector() {
        // RFC 6238 test secret "12345678901234567890", T=59 -> 94287082 (8 digits) -> 287082
        assert_eq!(totp_at(b"12345678901234567890", 59 / 30), 287082);
    }
    #[test]
    fn password_roundtrip() {
        let h = hash_password("hunter22");
        assert!(verify_password(&h, "hunter22"));
        assert!(!verify_password(&h, "hunter23"));
    }
    #[test]
    fn backup_roundtrip() {
        let env = backup_seal("correct horse", "{\"a\":1}").unwrap();
        assert_eq!(backup_open("correct horse", &env).unwrap(), "{\"a\":1}");
        assert!(backup_open("wrong pass", &env).is_err());
    }
}
