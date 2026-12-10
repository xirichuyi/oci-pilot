pub mod compute;
pub mod identity;
pub mod network;
pub mod storage;

use crate::config::AccountConfig;
use anyhow::{Context, Result, bail};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use chrono::Utc;
use reqwest::Method;
use rsa::RsaPrivateKey;
use rsa::pkcs1::DecodeRsaPrivateKey;
use rsa::pkcs1v15::SigningKey;
use rsa::pkcs8::DecodePrivateKey;
use rsa::signature::{SignatureEncoding, Signer};
use serde_json::Value;
use sha2::{Digest, Sha256};

#[derive(Clone)]
pub struct OciClient {
    pub account: AccountConfig,
    http: reqwest::Client,
    private_key: RsaPrivateKey,
}

#[derive(Debug, Clone)]
pub struct OciResponse {
    pub status: u16,
    pub ok: bool,
    pub body: Value,
}

impl OciClient {
    pub fn new(account: AccountConfig) -> Result<Self> {
        let pem = account.private_key_pem.trim();
        let private_key = RsaPrivateKey::from_pkcs8_pem(pem)
            .or_else(|_| RsaPrivateKey::from_pkcs1_pem(pem))
            .context("Failed to parse RSA private key PEM (expected PKCS#8 or PKCS#1)")?;

        let http = reqwest::Client::builder()
            .timeout(std::time::Duration::from_secs(30))
            .build()?;

        Ok(Self {
            account,
            http,
            private_key,
        })
    }

    pub fn iaas_host(&self) -> String {
        format!("iaas.{}.oraclecloud.com", self.account.region)
    }

    pub fn identity_host(&self) -> String {
        format!("identity.{}.oraclecloud.com", self.account.region)
    }

    pub fn compartment_id(&self) -> &str {
        self.account.effective_compartment()
    }

    pub async fn request(
        &self,
        method: Method,
        host: &str,
        path_and_query: &str,
        body: Option<&Value>,
    ) -> Result<OciResponse> {
        let date = Utc::now().format("%a, %d %b %Y %H:%M:%S GMT").to_string();
        let method_lower = method.as_str().to_ascii_lowercase();
        let request_target = format!("{} {}", method_lower, path_and_query);

        let mut signing_headers = vec!["date", "(request-target)", "host"];
        let mut signing_lines = vec![
            format!("date: {}", date),
            format!("(request-target): {}", request_target),
            format!("host: {}", host),
        ];

        let mut body_bytes: Option<Vec<u8>> = None;
        let mut content_sha256 = String::new();

        if method == Method::POST || method == Method::PUT {
            let bytes = match body {
                Some(v) => serde_json::to_vec(v)?,
                None => Vec::new(),
            };
            let hash = Sha256::digest(&bytes);
            content_sha256 = B64.encode(hash);
            signing_headers.extend(["content-length", "content-type", "x-content-sha256"]);
            signing_lines.push(format!("content-length: {}", bytes.len()));
            signing_lines.push("content-type: application/json".to_string());
            signing_lines.push(format!("x-content-sha256: {}", content_sha256));
            body_bytes = Some(bytes);
        }

        let signing_string = signing_lines.join("\n");
        let signing_key = SigningKey::<Sha256>::new(self.private_key.clone());
        let sig = signing_key.sign(signing_string.as_bytes());
        let sig_b64 = B64.encode(sig.to_bytes());

        let key_id = format!(
            "{}/{}/{}",
            self.account.tenancy, self.account.user, self.account.fingerprint
        );
        let auth_header = format!(
            "Signature version=\"1\",keyId=\"{}\",algorithm=\"rsa-sha256\",headers=\"{}\",signature=\"{}\"",
            key_id,
            signing_headers.join(" "),
            sig_b64
        );

        let url = format!("https://{}{}", host, path_and_query);
        let mut req = self
            .http
            .request(method.clone(), &url)
            .header("date", &date)
            .header("host", host)
            .header("authorization", auth_header);

        if let Some(bytes) = body_bytes {
            req = req
                .header("content-type", "application/json")
                .header("content-length", bytes.len().to_string())
                .header("x-content-sha256", content_sha256)
                .body(bytes);
        }

        let resp = req.send().await.with_context(|| format!("OCI HTTP {}", url))?;
        let status = resp.status().as_u16();
        let ok = resp.status().is_success();
        let text = resp.text().await.unwrap_or_default();
        let json = serde_json::from_str::<Value>(&text).unwrap_or_else(|_| Value::String(text));

        Ok(OciResponse {
            status,
            ok,
            body: json,
        })
    }

    pub async fn get(&self, host: &str, path: &str) -> Result<Value> {
        let resp = self.request(Method::GET, host, path, None).await?;
        if !resp.ok {
            bail!("OCI GET {} failed (HTTP {}): {}", path, resp.status, resp.body);
        }
        Ok(resp.body)
    }

    pub async fn post(&self, host: &str, path: &str, body: Option<&Value>) -> Result<Value> {
        let resp = self.request(Method::POST, host, path, body).await?;
        if !resp.ok {
            bail!("OCI POST {} failed (HTTP {}): {}", path, resp.status, resp.body);
        }
        Ok(resp.body)
    }

    pub async fn put(&self, host: &str, path: &str, body: &Value) -> Result<Value> {
        let resp = self.request(Method::PUT, host, path, Some(body)).await?;
        if !resp.ok {
            bail!("OCI PUT {} failed (HTTP {}): {}", path, resp.status, resp.body);
        }
        Ok(resp.body)
    }

    pub async fn delete(&self, host: &str, path: &str) -> Result<Value> {
        let resp = self.request(Method::DELETE, host, path, None).await?;
        if !resp.ok {
            bail!("OCI DELETE {} failed (HTTP {}): {}", path, resp.status, resp.body);
        }
        Ok(resp.body)
    }
}
