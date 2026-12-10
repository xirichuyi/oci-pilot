//! DDNS: keep DNS records pointing at an instance's current public IP.
use crate::config::{DdnsRecord, DnsProvider};
use crate::oci::{OciClient, urlencode};
use anyhow::{Context, Result, anyhow, bail};
use base64::Engine as _;
use hmac::{Hmac, Mac};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

fn http() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(20))
        .user_agent("OCI-Pilot-DDNS/1.0")
        .build()
        .unwrap_or_default()
}

/// "vps.example.com" in zone "example.com" -> "vps"; the apex -> "@".
pub fn rr_of(fqdn: &str, zone: &str) -> String {
    let f = fqdn.trim().trim_end_matches('.').to_ascii_lowercase();
    let z = zone.trim().trim_end_matches('.').to_ascii_lowercase();
    if f == z {
        return "@".into();
    }
    f.strip_suffix(&format!(".{}", z)).map(String::from).unwrap_or(f)
}

/// Current public IPv4 / IPv6 of the instance's primary VNIC.
pub async fn instance_ips(client: &OciClient, instance_id: &str) -> Result<(Option<String>, Option<String>)> {
    let host = client.iaas_host();
    let atts = client
        .get(&host, &format!("/20160918/vnicAttachments?compartmentId={}&instanceId={}", client.compartment_id(), instance_id))
        .await?;
    for a in atts.as_array().cloned().unwrap_or_default() {
        if a.get("lifecycleState").and_then(Value::as_str) != Some("ATTACHED") {
            continue;
        }
        let vid = a.get("vnicId").and_then(Value::as_str).unwrap_or_default();
        let vnic = client.get(&host, &format!("/20160918/vnics/{}", vid)).await?;
        if !vnic.get("isPrimary").and_then(Value::as_bool).unwrap_or(false) {
            continue;
        }
        let v4 = vnic.get("publicIp").and_then(Value::as_str).map(String::from);
        let v6 = vnic
            .get("ipv6Addresses")
            .and_then(Value::as_array)
            .and_then(|x| x.first())
            .and_then(Value::as_str)
            .map(String::from);
        return Ok((v4, v6));
    }
    bail!("实例没有已挂载的主网卡")
}

/// Upsert the record; returns a short human-readable result.
pub async fn upsert(p: &DnsProvider, r: &DdnsRecord, ip: &str) -> Result<String> {
    match p.kind.as_str() {
        "cloudflare" => cloudflare(p, r, ip).await,
        "aliyun" => aliyun(p, r, ip).await,
        "dnspod" => dnspod(p, r, ip).await,
        "namecheap" => namecheap(p, r, ip).await,
        k => bail!("不支持的 DNS 服务商 {}", k),
    }
}

/// Validate credentials by listing the zone (no changes).
pub async fn verify(p: &DnsProvider, zone: &str) -> Result<String> {
    match p.kind.as_str() {
        "cloudflare" => {
            cf_zone_id(p, zone).await?;
            Ok("Cloudflare 凭证有效".into())
        }
        "aliyun" => {
            ali_call(p, &[("Action", "DescribeDomainInfo"), ("DomainName", zone)]).await?;
            Ok("阿里云凭证有效".into())
        }
        "dnspod" => {
            tc3_call(p, "DescribeDomain", json!({ "Domain": zone })).await?;
            Ok("DNSPod 凭证有效".into())
        }
        "namecheap" => Ok("Namecheap 动态 DNS 无法预先验证，保存后点「立即同步」测试".into()),
        k => bail!("不支持的 DNS 服务商 {}", k),
    }
}

// ---------------------------------------------------------------- Cloudflare

async fn cf(p: &DnsProvider, method: reqwest::Method, path: &str, body: Option<Value>) -> Result<Value> {
    let mut req = http()
        .request(method, format!("https://api.cloudflare.com/client/v4{}", path))
        .bearer_auth(p.secret.trim());
    if let Some(b) = body {
        req = req.json(&b);
    }
    let v: Value = req.send().await?.json().await?;
    if !v.get("success").and_then(Value::as_bool).unwrap_or(false) {
        bail!("Cloudflare: {}", v.get("errors").map(|e| e.to_string()).unwrap_or_default());
    }
    Ok(v)
}

async fn cf_zone_id(p: &DnsProvider, zone: &str) -> Result<String> {
    let v = cf(p, reqwest::Method::GET, &format!("/zones?name={}", urlencode(zone)), None).await?;
    v["result"][0]["id"].as_str().map(String::from).with_context(|| format!("Cloudflare 中找不到域名 {}（令牌需要 Zone:Read 与 DNS:Edit 权限）", zone))
}

async fn cloudflare(p: &DnsProvider, r: &DdnsRecord, ip: &str) -> Result<String> {
    let zid = cf_zone_id(p, &r.zone).await?;
    let list = cf(
        p,
        reqwest::Method::GET,
        &format!("/zones/{}/dns_records?type={}&name={}", zid, r.record_type, urlencode(&r.fqdn)),
        None,
    )
    .await?;
    if let Some(rec) = list["result"].as_array().and_then(|a| a.first()) {
        if rec["content"].as_str() == Some(ip) && rec["proxied"].as_bool() == Some(r.proxied) {
            return Ok(format!("{} 已是 {}", r.fqdn, ip));
        }
        let rid = rec["id"].as_str().unwrap_or_default();
        cf(p, reqwest::Method::PATCH, &format!("/zones/{}/dns_records/{}", zid, rid), Some(json!({ "content": ip, "proxied": r.proxied }))).await?;
        Ok(format!("已更新 {} → {}", r.fqdn, ip))
    } else {
        cf(
            p,
            reqwest::Method::POST,
            &format!("/zones/{}/dns_records", zid),
            Some(json!({ "type": r.record_type, "name": r.fqdn, "content": ip, "ttl": 1, "proxied": r.proxied })),
        )
        .await?;
        Ok(format!("已创建 {} → {}", r.fqdn, ip))
    }
}

// ---------------------------------------------------------------- Aliyun (RPC, HMAC-SHA1)

async fn ali_call(p: &DnsProvider, params: &[(&str, &str)]) -> Result<Value> {
    let nonce = uuid::Uuid::new_v4().to_string();
    let ts = chrono::Utc::now().format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let mut q: BTreeMap<String, String> = BTreeMap::new();
    for (k, v) in [
        ("AccessKeyId", p.key_id.trim()),
        ("Format", "JSON"),
        ("SignatureMethod", "HMAC-SHA1"),
        ("SignatureNonce", nonce.as_str()),
        ("SignatureVersion", "1.0"),
        ("Timestamp", ts.as_str()),
        ("Version", "2015-01-09"),
    ] {
        q.insert(k.into(), v.into());
    }
    for (k, v) in params {
        q.insert((*k).into(), (*v).into());
    }
    let canonical = q.iter().map(|(k, v)| format!("{}={}", urlencode(k), urlencode(v))).collect::<Vec<_>>().join("&");
    let sts = format!("GET&{}&{}", urlencode("/"), urlencode(&canonical));
    let mut mac = <Hmac<sha1::Sha1> as Mac>::new_from_slice(format!("{}&", p.secret.trim()).as_bytes())?;
    mac.update(sts.as_bytes());
    let sig = base64::engine::general_purpose::STANDARD.encode(mac.finalize().into_bytes());
    let url = format!("https://alidns.aliyuncs.com/?{}&Signature={}", canonical, urlencode(&sig));
    let v: Value = http().get(url).send().await?.json().await?;
    if let Some(code) = v.get("Code").and_then(Value::as_str) {
        bail!("阿里云 {}: {}", code, v.get("Message").and_then(Value::as_str).unwrap_or(""));
    }
    Ok(v)
}

async fn aliyun(p: &DnsProvider, r: &DdnsRecord, ip: &str) -> Result<String> {
    let rr = rr_of(&r.fqdn, &r.zone);
    let list = ali_call(
        p,
        &[("Action", "DescribeSubDomainRecords"), ("SubDomain", &r.fqdn), ("Type", &r.record_type), ("DomainName", &r.zone)],
    )
    .await?;
    if let Some(rec) = list["DomainRecords"]["Record"].as_array().and_then(|a| a.first()) {
        if rec["Value"].as_str() == Some(ip) {
            return Ok(format!("{} 已是 {}", r.fqdn, ip));
        }
        let rid = rec["RecordId"].as_str().unwrap_or_default().to_string();
        ali_call(p, &[("Action", "UpdateDomainRecord"), ("RecordId", &rid), ("RR", &rr), ("Type", &r.record_type), ("Value", ip)]).await?;
        Ok(format!("已更新 {} → {}", r.fqdn, ip))
    } else {
        ali_call(p, &[("Action", "AddDomainRecord"), ("DomainName", &r.zone), ("RR", &rr), ("Type", &r.record_type), ("Value", ip)]).await?;
        Ok(format!("已创建 {} → {}", r.fqdn, ip))
    }
}

// ---------------------------------------------------------------- DNSPod (Tencent Cloud API 3.0, TC3-HMAC-SHA256)

fn hmac256(key: &[u8], msg: &str) -> Vec<u8> {
    let mut m = <Hmac<Sha256> as Mac>::new_from_slice(key).expect("hmac key");
    m.update(msg.as_bytes());
    m.finalize().into_bytes().to_vec()
}

async fn tc3_call(p: &DnsProvider, action: &str, payload: Value) -> Result<Value> {
    let host = "dnspod.tencentcloudapi.com";
    let body = payload.to_string();
    let now = chrono::Utc::now();
    let ts = now.timestamp().to_string();
    let date = now.format("%Y-%m-%d").to_string();
    let ct = "application/json; charset=utf-8";
    let canonical_headers = format!("content-type:{}\nhost:{}\nx-tc-action:{}\n", ct, host, action.to_ascii_lowercase());
    let signed = "content-type;host;x-tc-action";
    let canonical = format!("POST\n/\n\n{}\n{}\n{}", canonical_headers, signed, hex::encode(Sha256::digest(body.as_bytes())));
    let scope = format!("{}/dnspod/tc3_request", date);
    let sts = format!("TC3-HMAC-SHA256\n{}\n{}\n{}", ts, scope, hex::encode(Sha256::digest(canonical.as_bytes())));
    let k_date = hmac256(format!("TC3{}", p.secret.trim()).as_bytes(), &date);
    let k_svc = hmac256(&k_date, "dnspod");
    let k_sign = hmac256(&k_svc, "tc3_request");
    let sig = hex::encode(hmac256(&k_sign, &sts));
    let auth = format!("TC3-HMAC-SHA256 Credential={}/{}, SignedHeaders={}, Signature={}", p.key_id.trim(), scope, signed, sig);
    let v: Value = http()
        .post(format!("https://{}", host))
        .header("Authorization", auth)
        .header("Content-Type", ct)
        .header("X-TC-Action", action)
        .header("X-TC-Timestamp", &ts)
        .header("X-TC-Version", "2021-03-23")
        .body(body)
        .send()
        .await?
        .json()
        .await?;
    let resp = v.get("Response").cloned().unwrap_or(Value::Null);
    if let Some(err) = resp.get("Error") {
        let code = err["Code"].as_str().unwrap_or("");
        return Err(anyhow!("DNSPod {}: {}", code, err["Message"].as_str().unwrap_or("")));
    }
    Ok(resp)
}

async fn dnspod(p: &DnsProvider, r: &DdnsRecord, ip: &str) -> Result<String> {
    let rr = rr_of(&r.fqdn, &r.zone);
    let list = tc3_call(p, "DescribeRecordList", json!({ "Domain": r.zone, "Subdomain": rr, "RecordType": r.record_type })).await;
    let existing = match list {
        Ok(v) => v["RecordList"].as_array().and_then(|a| a.first().cloned()),
        Err(e) if e.to_string().contains("NoDataOfRecord") => None,
        Err(e) => return Err(e),
    };
    if let Some(rec) = existing {
        if rec["Value"].as_str() == Some(ip) {
            return Ok(format!("{} 已是 {}", r.fqdn, ip));
        }
        tc3_call(
            p,
            "ModifyRecord",
            json!({ "Domain": r.zone, "SubDomain": rr, "RecordType": r.record_type, "RecordLine": rec["Line"].as_str().unwrap_or("默认"), "Value": ip, "RecordId": rec["RecordId"] }),
        )
        .await?;
        Ok(format!("已更新 {} → {}", r.fqdn, ip))
    } else {
        tc3_call(p, "CreateRecord", json!({ "Domain": r.zone, "SubDomain": rr, "RecordType": r.record_type, "RecordLine": "默认", "Value": ip })).await?;
        Ok(format!("已创建 {} → {}", r.fqdn, ip))
    }
}

// ---------------------------------------------------------------- Namecheap dynamic DNS

async fn namecheap(p: &DnsProvider, r: &DdnsRecord, ip: &str) -> Result<String> {
    anyhow::ensure!(r.record_type == "A", "Namecheap 动态 DNS 只支持 A 记录");
    let url = format!(
        "https://dynamicdns.park-your-domain.com/update?host={}&domain={}&password={}&ip={}",
        urlencode(&rr_of(&r.fqdn, &r.zone)),
        urlencode(&r.zone),
        urlencode(p.secret.trim()),
        urlencode(ip)
    );
    let text = http().get(url).send().await?.text().await?;
    if text.contains("<ErrCount>0</ErrCount>") {
        Ok(format!("已更新 {} → {}", r.fqdn, ip))
    } else {
        let err = text.split("<Err1>").nth(1).and_then(|x| x.split("</Err1>").next()).unwrap_or("未知错误");
        bail!("Namecheap: {}", err)
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn rr() {
        assert_eq!(super::rr_of("vps.example.com", "example.com"), "vps");
        assert_eq!(super::rr_of("a.b.example.com.", "example.com"), "a.b");
        assert_eq!(super::rr_of("example.com", "example.com"), "@");
    }
}
