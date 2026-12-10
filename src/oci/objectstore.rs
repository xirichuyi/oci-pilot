//! Object Storage: buckets, objects, pre-authenticated requests (PAR), lifecycle.
use crate::oci::{OciClient, urlencode};
use anyhow::{Context, Result};
use chrono::{Duration, Utc};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

pub fn host(client: &OciClient) -> String {
    format!("objectstorage.{}.oraclecloud.com", client.region)
}

pub async fn namespace(client: &OciClient) -> Result<String> {
    let v = client.get(&host(client), "/n/").await?;
    v.as_str().map(String::from).context("无法获取对象存储命名空间")
}

/// Object names are path segments: encode everything including '/'.
fn enc(name: &str) -> String {
    urlencode(name)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BucketInfo {
    pub name: String,
    pub namespace: String,
    pub region: String,
    pub public_access_type: String,
    pub storage_tier: String,
    pub versioning: String,
    pub approximate_count: Option<i64>,
    pub approximate_size: Option<i64>,
    pub time_created: String,
}

pub async fn list_buckets(client: &OciClient) -> Result<Vec<BucketInfo>> {
    let ns = namespace(client).await?;
    let h = host(client);
    let list = client.get_all(&h, &format!("/n/{}/b/?compartmentId={}&limit=1000", ns, client.compartment_id()), 5).await?;
    let mut set = tokio::task::JoinSet::new();
    for b in list {
        let c = client.clone();
        let ns = ns.clone();
        let h = h.clone();
        set.spawn(async move {
            let name = s(&b, "name");
            let d = c
                .get(&h, &format!("/n/{}/b/{}?fields=approximateCount,approximateSize", ns, enc(&name)))
                .await
                .unwrap_or(b.clone());
            BucketInfo {
                namespace: ns,
                region: c.region.clone(),
                public_access_type: s(&d, "publicAccessType"),
                storage_tier: s(&d, "storageTier"),
                versioning: s(&d, "versioning"),
                approximate_count: d.get("approximateCount").and_then(Value::as_i64),
                approximate_size: d.get("approximateSize").and_then(Value::as_i64),
                time_created: s(&b, "timeCreated"),
                name,
            }
        });
    }
    let mut out = Vec::new();
    while let Some(Ok(b)) = set.join_next().await {
        out.push(b);
    }
    out.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(out)
}

pub async fn create_bucket(client: &OciClient, name: &str, public: bool, archive: bool) -> Result<Value> {
    let ns = namespace(client).await?;
    let body = json!({
        "name": name,
        "compartmentId": client.compartment_id(),
        "publicAccessType": if public { "ObjectReadWithoutList" } else { "NoPublicAccess" },
        "storageTier": if archive { "Archive" } else { "Standard" },
    });
    client.post(&host(client), &format!("/n/{}/b/", ns), Some(&body)).await
}

pub async fn update_bucket_access(client: &OciClient, bucket: &str, public_access_type: &str) -> Result<Value> {
    let ns = namespace(client).await?;
    client
        .post(&host(client), &format!("/n/{}/b/{}", ns, enc(bucket)), Some(&json!({ "publicAccessType": public_access_type })))
        .await
}

pub async fn delete_bucket(client: &OciClient, bucket: &str) -> Result<Value> {
    let ns = namespace(client).await?;
    client.delete(&host(client), &format!("/n/{}/b/{}", ns, enc(bucket))).await
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObjectEntry {
    pub name: String,
    pub size: i64,
    pub time_modified: String,
    pub storage_tier: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObjectListing {
    pub prefix: String,
    pub prefixes: Vec<String>,
    pub objects: Vec<ObjectEntry>,
    pub next_start: Option<String>,
    pub public_base_url: String,
}

pub async fn list_objects(client: &OciClient, bucket: &str, prefix: &str, start: Option<&str>) -> Result<ObjectListing> {
    let ns = namespace(client).await?;
    let mut path = format!(
        "/n/{}/b/{}/o?fields=name,size,timeModified,storageTier&delimiter=%2F&limit=500&prefix={}",
        ns,
        enc(bucket),
        urlencode(prefix)
    );
    if let Some(st) = start {
        path.push_str(&format!("&start={}", urlencode(st)));
    }
    let v = client.get(&host(client), &path).await?;
    Ok(ObjectListing {
        prefix: prefix.to_string(),
        prefixes: v
            .get("prefixes")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|p| p.as_str().map(String::from)).collect())
            .unwrap_or_default(),
        objects: v
            .get("objects")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .map(|o| ObjectEntry {
                        name: s(o, "name"),
                        size: o.get("size").and_then(Value::as_i64).unwrap_or(0),
                        time_modified: s(o, "timeModified"),
                        storage_tier: s(o, "storageTier"),
                    })
                    // zero-byte "folder markers" equal to the prefix itself
                    .filter(|o| o.name != prefix)
                    .collect()
            })
            .unwrap_or_default(),
        next_start: v.get("nextStartWith").and_then(Value::as_str).map(String::from),
        public_base_url: format!("https://{}/n/{}/b/{}/o/", host(client), ns, enc(bucket)),
    })
}

pub async fn delete_object(client: &OciClient, bucket: &str, name: &str) -> Result<()> {
    let ns = namespace(client).await?;
    client.delete(&host(client), &format!("/n/{}/b/{}/o/{}", ns, enc(bucket), enc(name))).await?;
    Ok(())
}

/// Create an empty "folder/" marker so the prefix shows up before any upload.
pub async fn create_folder(client: &OciClient, bucket: &str, prefix: &str) -> Result<()> {
    let name = if prefix.ends_with('/') { prefix.to_string() } else { format!("{}/", prefix) };
    let par = create_par(client, bucket, "oci-pilot-mkdir", Some(&name), "ObjectWrite", 10).await?;
    let r = reqwest::Client::new().put(&par.url).header("content-length", "0").body(Vec::<u8>::new()).send().await?;
    let _ = delete_par(client, bucket, &par.id).await;
    anyhow::ensure!(r.status().is_success(), "创建目录失败 HTTP {}", r.status());
    Ok(())
}

pub async fn rename_object(client: &OciClient, bucket: &str, from: &str, to: &str) -> Result<Value> {
    let ns = namespace(client).await?;
    client
        .post(
            &host(client),
            &format!("/n/{}/b/{}/actions/renameObject", ns, enc(bucket)),
            Some(&json!({ "sourceName": from, "newName": to })),
        )
        .await
}

// ---------------------------------------------------------------- PAR

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParInfo {
    pub id: String,
    pub name: String,
    pub object_name: Option<String>,
    pub access_type: String,
    pub time_created: String,
    pub time_expires: String,
    /// Only known at creation time.
    pub url: String,
}

fn par_from(v: &Value, h: &str) -> ParInfo {
    let uri = s(v, "accessUri");
    ParInfo {
        id: s(v, "id"),
        name: s(v, "name"),
        object_name: v.get("objectName").and_then(Value::as_str).map(String::from),
        access_type: s(v, "accessType"),
        time_created: s(v, "timeCreated"),
        time_expires: s(v, "timeExpires"),
        url: if uri.is_empty() {
            String::new()
        } else if uri.starts_with("http") {
            uri
        } else {
            format!("https://{}{}", h, uri)
        },
    }
}

pub async fn create_par(client: &OciClient, bucket: &str, name: &str, object: Option<&str>, access: &str, minutes: i64) -> Result<ParInfo> {
    let ns = namespace(client).await?;
    let mut body = json!({
        "name": name,
        "accessType": access,
        "timeExpires": (Utc::now() + Duration::minutes(minutes)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
    });
    if let Some(o) = object {
        body["objectName"] = json!(o);
    }
    if access.starts_with("Any") {
        body["bucketListingAction"] = json!("ListObjects");
    }
    let h = host(client);
    let v = client.post(&h, &format!("/n/{}/b/{}/p/", ns, enc(bucket)), Some(&body)).await?;
    Ok(par_from(&v, &h))
}

pub async fn list_pars(client: &OciClient, bucket: &str) -> Result<Vec<ParInfo>> {
    let ns = namespace(client).await?;
    let h = host(client);
    let v = client.get_all(&h, &format!("/n/{}/b/{}/p/?limit=1000", ns, enc(bucket)), 5).await?;
    let mut out: Vec<ParInfo> = v.iter().map(|p| par_from(p, &h)).collect();
    out.sort_by(|a, b| b.time_created.cmp(&a.time_created));
    Ok(out)
}

pub async fn delete_par(client: &OciClient, bucket: &str, par_id: &str) -> Result<()> {
    let ns = namespace(client).await?;
    client.delete(&host(client), &format!("/n/{}/b/{}/p/{}", ns, enc(bucket), urlencode(par_id))).await?;
    Ok(())
}

// ---------------------------------------------------------------- lifecycle

pub async fn get_lifecycle(client: &OciClient, bucket: &str) -> Result<Value> {
    let ns = namespace(client).await?;
    let r = client.request(Method::GET, &host(client), &format!("/n/{}/b/{}/l", ns, enc(bucket)), None).await?;
    if r.status == 404 {
        return Ok(json!({ "items": [] }));
    }
    anyhow::ensure!(r.ok, "读取生命周期规则失败 (HTTP {}): {}", r.status, r.body);
    Ok(r.body)
}

/// `items` in OCI format; empty list removes the policy.
pub async fn put_lifecycle(client: &OciClient, bucket: &str, items: &Value) -> Result<Value> {
    let ns = namespace(client).await?;
    let path = format!("/n/{}/b/{}/l", ns, enc(bucket));
    if items.as_array().map(|a| a.is_empty()).unwrap_or(true) {
        let r = client.request(Method::DELETE, &host(client), &path, None).await?;
        anyhow::ensure!(r.ok || r.status == 404, "删除生命周期规则失败 (HTTP {}): {}", r.status, r.body);
        return Ok(json!({ "items": [] }));
    }
    let r = client.request(Method::PUT, &host(client), &path, Some(&json!({ "items": items }))).await?;
    if !r.ok {
        let msg = r.body.to_string();
        if msg.contains("InsufficientServicePermissions") || msg.contains("permissions") {
            anyhow::bail!(
                "OCI 拒绝：对象存储服务没有删除对象的权限。需要先在身份 › 策略里添加：Allow service objectstorage-{} to manage object-family in tenancy",
                client.region
            );
        }
        anyhow::bail!("保存生命周期规则失败 (HTTP {}): {}", r.status, r.body);
    }
    Ok(r.body)
}
