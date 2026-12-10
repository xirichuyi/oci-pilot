//! Tenancy-level read APIs: region subscriptions, account type, service limits, audit events.
use crate::oci::OciClient;
use anyhow::Result;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::task::JoinSet;

fn s(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegionSubscription {
    pub region: String,
    pub is_home: bool,
    pub status: String,
}

pub async fn region_subscriptions(client: &OciClient) -> Result<Vec<RegionSubscription>> {
    let path = format!("/20160918/tenancies/{}/regionSubscriptions", client.account.tenancy);
    let v = client.get(&client.identity_host(), &path).await?;
    let mut out: Vec<RegionSubscription> = v
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|r| RegionSubscription {
            region: s(r, "regionName"),
            is_home: r.get("isHomeRegion").and_then(Value::as_bool).unwrap_or(false),
            status: s(r, "status"),
        })
        .filter(|r| !r.region.is_empty())
        .collect();
    out.sort_by(|a, b| b.is_home.cmp(&a.is_home).then(a.region.cmp(&b.region)));
    Ok(out)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LimitRow {
    pub label: Option<String>,
    pub service: String,
    pub name: String,
    pub scope: String,
    pub availability_domain: Option<String>,
    pub limit: i64,
    pub used: Option<f64>,
    pub available: Option<f64>,
}

async fn limit_values(client: &OciClient, service: &str) -> Result<Vec<Value>> {
    let path = format!("/20190729/limitValues?compartmentId={}&serviceName={}&limit=1000", client.account.tenancy, service);
    client.get_all(&client.limits_host(), &path, 30).await
}

pub async fn limit_values_named(client: &OciClient, service: &str, name: &str) -> Result<Vec<Value>> {
    let path = format!("/20190729/limitValues?compartmentId={}&serviceName={}&name={}", client.account.tenancy, service, name);
    client.get_all(&client.limits_host(), &path, 2).await
}

async fn availability(client: &OciClient, service: &str, name: &str, ad: Option<&str>) -> Option<(f64, f64)> {
    let mut path = format!(
        "/20190729/services/{}/limits/{}/resourceAvailability?compartmentId={}",
        service, name, client.account.tenancy
    );
    if let Some(ad) = ad {
        path.push_str(&format!("&availabilityDomain={}", ad));
    }
    let v = client.get(&client.limits_host(), &path).await.ok()?;
    let used = v.get("fractionalUsage").and_then(Value::as_f64).or_else(|| v.get("used").and_then(Value::as_f64))?;
    let avail = v
        .get("fractionalAvailability")
        .and_then(Value::as_f64)
        .or_else(|| v.get("available").and_then(Value::as_f64))
        .unwrap_or(0.0);
    Some((used, avail))
}

/// Limits that matter for free-tier style accounts; usage is fetched for these only.
pub const KEY_LIMITS: &[(&str, &str, &str)] = &[
    ("compute", "standard-a1-core-regional-count", "ARM A1 OCPU（区域上限）"),
    ("compute", "standard-a1-memory-regional-count", "ARM A1 内存 GB（区域上限）"),
    ("compute", "standard-a1-core-count", "ARM A1 OCPU（各可用域合计）"),
    ("compute", "standard-a1-memory-count", "ARM A1 内存 GB（各可用域合计）"),
    ("compute", "standard-e2-micro-core-count", "AMD E2 Micro OCPU"),
    ("compute", "standard-e4-core-count", "AMD E4 OCPU"),
    ("compute", "standard-e5-core-count", "AMD E5 OCPU"),
    ("block-storage", "total-storage-gb", "块存储总量 (GB)"),
    ("block-storage", "total-free-storage-gb-regional", "免费块存储 (GB)"),
    ("block-storage", "volume-backup-count", "卷备份数量"),
    ("vcn", "vcn-count", "VCN 数量"),
    ("vcn", "reserved-public-ip-count", "保留公网 IP"),
    ("vcn", "ephemeral-public-ip-count", "临时公网 IP"),
    ("object-storage", "storage-bytes", "对象存储 (字节)"),
];

/// Limits for the curated key list (with usage), aggregated across ADs.
pub async fn key_limits(client: &OciClient) -> Result<Vec<LimitRow>> {
    let mut fetch = JoinSet::new();
    for (svc, name, _) in KEY_LIMITS {
        let c = client.clone();
        fetch.spawn(async move { (svc.to_string(), limit_values_named(&c, svc, name).await) });
    }
    let mut values = Vec::new();
    while let Some(Ok((svc, res))) = fetch.join_next().await {
        if let Ok(list) = res {
            values.extend(list.into_iter().map(|v| (svc.clone(), v)));
        }
    }
    let mut set = JoinSet::new();
    for (svc, v) in values {
        let name = s(&v, "name");
        if !KEY_LIMITS.iter().any(|k| k.0 == svc && k.1 == name) {
            continue;
        }
        let c = client.clone();
        set.spawn(async move {
            let ad = v.get("availabilityDomain").and_then(Value::as_str).map(String::from);
            let use_ = availability(&c, &svc, &name, ad.as_deref()).await;
            LimitRow {
                label: KEY_LIMITS.iter().find(|k| k.1 == name).map(|k| k.2.to_string()),
                service: svc,
                name,
                scope: s(&v, "scopeType"),
                availability_domain: ad,
                limit: v.get("value").and_then(Value::as_i64).unwrap_or(0),
                used: use_.map(|u| u.0),
                available: use_.map(|u| u.1),
            }
        });
    }
    let mut rows = Vec::new();
    while let Some(Ok(r)) = set.join_next().await {
        rows.push(r);
    }
    // Merge AD-scoped rows into one per limit name.
    let mut merged: Vec<LimitRow> = Vec::new();
    for r in rows {
        if let Some(m) = merged.iter_mut().find(|m| m.service == r.service && m.name == r.name) {
            m.limit += r.limit;
            m.used = Some(m.used.unwrap_or(0.0) + r.used.unwrap_or(0.0));
            m.available = Some(m.available.unwrap_or(0.0) + r.available.unwrap_or(0.0));
            m.availability_domain = None;
            m.scope = "AD (合计)".into();
        } else {
            merged.push(r);
        }
    }
    merged.sort_by_key(|r| KEY_LIMITS.iter().position(|k| k.0 == r.service && k.1 == r.name).unwrap_or(99));
    Ok(merged)
}

/// Every non-zero limit for one service (no usage — that is one call per row).
pub async fn all_limits(client: &OciClient, service: &str) -> Result<Vec<LimitRow>> {
    let mut rows: Vec<LimitRow> = limit_values(client, service)
        .await?
        .iter()
        .filter(|v| v.get("value").and_then(Value::as_i64).unwrap_or(0) > 0)
        .map(|v| LimitRow {
            label: None,
            service: service.to_string(),
            name: s(v, "name"),
            scope: s(v, "scopeType"),
            availability_domain: v.get("availabilityDomain").and_then(Value::as_str).map(String::from),
            limit: v.get("value").and_then(Value::as_i64).unwrap_or(0),
            used: None,
            available: None,
        })
        .collect();
    rows.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(rows)
}

pub async fn limit_usage(client: &OciClient, service: &str, name: &str, ad: Option<&str>) -> Result<Value> {
    let (used, available) = availability(client, service, name, ad)
        .await
        .ok_or_else(|| anyhow::anyhow!("该限额不支持用量查询"))?;
    Ok(serde_json::json!({ "used": used, "available": available }))
}

/// Free-only (post-trial Always Free) tenancies have every paid compute shape limited to 0.
/// Trial and Pay-As-You-Go both have paid limits; the API key cannot see billing, so
/// those two are reported together as PAID.
pub async fn classify_account(client: &OciClient) -> String {
    let paid = ["standard-e4-core-count", "standard-e5-core-count", "standard3-core-count", "standard-e3-core-ad-count"];
    let mut list = Vec::new();
    for n in paid {
        match limit_values_named(client, "compute", n).await {
            Ok(mut l) => list.append(&mut l),
            Err(_) => return "UNKNOWN".into(),
        }
    }
    let total: i64 = list
        .iter()
        .filter(|v| paid.contains(&s(v, "name").as_str()))
        .map(|v| v.get("value").and_then(Value::as_i64).unwrap_or(0))
        .sum();
    if list.is_empty() {
        "UNKNOWN".into()
    } else if total == 0 {
        "FREE".into()
    } else {
        "PAID".into()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuditEvent {
    pub time: String,
    pub event_name: String,
    pub source: String,
    pub action: String,
    pub principal: String,
    pub ip: String,
    pub user_agent: String,
    pub resource: String,
    pub status: String,
    pub region: String,
}

pub async fn audit_events(client: &OciClient, hours: i64, include_reads: bool) -> Result<Vec<AuditEvent>> {
    let end = chrono::Utc::now();
    let start = end - chrono::Duration::hours(hours.clamp(1, 24 * 90));
    let fmt = |t: chrono::DateTime<chrono::Utc>| t.format("%Y-%m-%dT%H:%M:%SZ").to_string();
    let path = format!(
        "/20190901/auditEvents?compartmentId={}&startTime={}&endTime={}",
        client.account.tenancy,
        fmt(start),
        fmt(end)
    );
    let v = client.get(&client.audit_host(), &path).await?;
    let mut out: Vec<AuditEvent> = v
        .as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|e| {
            let d = e.get("data").cloned().unwrap_or(Value::Null);
            let idt = d.get("identity").cloned().unwrap_or(Value::Null);
            let req = d.get("request").cloned().unwrap_or(Value::Null);
            let resp = d.get("response").cloned().unwrap_or(Value::Null);
            AuditEvent {
                time: s(e, "eventTime"),
                event_name: s(&d, "eventName"),
                source: s(e, "source"),
                action: s(&req, "action"),
                principal: s(&idt, "principalName"),
                ip: s(&idt, "ipAddress"),
                user_agent: s(&idt, "userAgent"),
                resource: s(&d, "resourceName"),
                status: resp.get("status").map(|x| x.as_str().map(String::from).unwrap_or_else(|| x.to_string())).unwrap_or_default(),
                region: client.region.clone(),
            }
        })
        .filter(|e| include_reads || (e.action != "GET" && !e.action.is_empty()))
        .collect();
    out.sort_by(|a, b| b.time.cmp(&a.time));
    Ok(out)
}

/// Sum of a limit's values (regional: one row; AD-scoped: summed). None when unavailable.
pub async fn limit_total(client: &OciClient, service: &str, name: &str) -> Option<f64> {
    let rows = limit_values_named(client, service, name).await.ok()?;
    if rows.is_empty() {
        return None;
    }
    Some(rows.iter().map(|v| v.get("value").and_then(Value::as_f64).unwrap_or(0.0)).sum())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ServiceCost {
    pub service: String,
    pub cost: f64,
    pub currency: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UsageSummary {
    pub month: String,
    pub total_cost: f64,
    pub currency: String,
    pub items: Vec<ServiceCost>,
}

/// Fetch current month's cost breakdown by service via OCI Usage API (`usageapi.{home_region}`).
pub async fn fetch_monthly_usage(client: &OciClient) -> Result<UsageSummary> {
    let now = chrono::Utc::now();
    let month_start = now.format("%Y-%m-01T00:00:00Z").to_string();
    let month_end = (now + chrono::Duration::days(1)).format("%Y-%m-%dT00:00:00Z").to_string();
    let month = now.format("%Y-%m").to_string();

    let home = client
        .account
        .home_region
        .as_deref()
        .filter(|r| !r.is_empty())
        .unwrap_or(&client.region);
    let host = format!("usageapi.{}.oci.oraclecloud.com", home);
    let body = serde_json::json!({
        "tenantId": client.account.tenancy,
        "timeUsageStarted": month_start,
        "timeUsageEnded": month_end,
        "granularity": "MONTHLY",
        "queryType": "COST",
        "groupBy": ["service"],
        "compartmentDepth": 1,
    });
    let val = client.post(&host, "/20200107/usage", Some(&body)).await?;
    let mut by_svc: std::collections::HashMap<String, (f64, String)> = std::collections::HashMap::new();
    let mut currency = "USD".to_string();
    for it in val.get("items").and_then(Value::as_array).cloned().unwrap_or_default() {
        let cost = it.get("computedAmount").and_then(Value::as_f64).unwrap_or(0.0);
        let cur = it
            .get("currency")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("USD")
            .to_string();
        if !cur.is_empty() {
            currency = cur.clone();
        }
        let svc = it
            .get("service")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or("Other")
            .to_string();
        let entry = by_svc.entry(svc).or_insert((0.0, cur));
        entry.0 += cost;
    }
    let mut items: Vec<ServiceCost> = by_svc
        .into_iter()
        .filter(|(_, (c, _))| *c > 0.0001)
        .map(|(service, (cost, cur))| ServiceCost {
            service,
            cost: (cost * 100.0).round() / 100.0,
            currency: cur,
        })
        .collect();
    items.sort_by(|a, b| b.cost.partial_cmp(&a.cost).unwrap_or(std::cmp::Ordering::Equal));
    let total_cost = (items.iter().map(|i| i.cost).sum::<f64>() * 100.0).round() / 100.0;
    Ok(UsageSummary {
        month,
        total_cost,
        currency,
        items,
    })
}
