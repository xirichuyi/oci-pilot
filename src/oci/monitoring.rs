//! Monitoring (telemetry) queries: instance charts, monthly egress, idle-reclaim risk.
use crate::oci::{OciClient, compute};
use anyhow::Result;
use chrono::{DateTime, Datelike, Duration, TimeZone, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Series {
    pub dimensions: HashMap<String, String>,
    /// (unix seconds, value)
    pub points: Vec<(i64, f64)>,
}

pub async fn summarize(
    client: &OciClient,
    namespace: &str,
    query: &str,
    start: DateTime<Utc>,
    end: DateTime<Utc>,
    resolution: &str,
) -> Result<Vec<Series>> {
    let body = json!({
        "namespace": namespace,
        "query": query,
        "startTime": start.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "endTime": end.to_rfc3339_opts(chrono::SecondsFormat::Secs, true),
        "resolution": resolution,
    });
    let path = format!("/20180401/metrics/actions/summarizeMetricsData?compartmentId={}", client.compartment_id());
    let v = client.post(&client.telemetry_host(), &path, Some(&body)).await?;
    Ok(v.as_array()
        .cloned()
        .unwrap_or_default()
        .iter()
        .map(|m| Series {
            dimensions: m
                .get("dimensions")
                .and_then(Value::as_object)
                .map(|o| o.iter().map(|(k, v)| (k.clone(), v.as_str().unwrap_or("").to_string())).collect())
                .unwrap_or_default(),
            points: m
                .get("aggregatedDatapoints")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|p| {
                            let ts = DateTime::parse_from_rfc3339(p.get("timestamp")?.as_str()?).ok()?.timestamp();
                            Some((ts, p.get("value")?.as_f64()?))
                        })
                        .collect()
                })
                .unwrap_or_default(),
        })
        .collect())
}

/// Window, metric interval and resolution for a chart range.
fn window(range: &str) -> (Duration, &'static str) {
    match range {
        "1h" => (Duration::hours(1), "1m"),
        "6h" => (Duration::hours(6), "5m"),
        "7d" => (Duration::days(7), "1h"),
        "30d" => (Duration::days(30), "1h"),
        _ => (Duration::hours(24), "5m"),
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct InstanceMetrics {
    pub range: String,
    pub interval_sec: i64,
    pub cpu: Vec<(i64, f64)>,
    pub memory: Vec<(i64, f64)>,
    /// bytes per interval
    pub net_in: Vec<(i64, f64)>,
    pub net_out: Vec<(i64, f64)>,
    /// bytes per second
    pub disk_read: Vec<(i64, f64)>,
    pub disk_write: Vec<(i64, f64)>,
    pub errors: Vec<String>,
    /// Why agent metrics (CPU/memory/disk) are missing, when they are.
    pub agent_note: Option<String>,
}

pub async fn instance_metrics(client: &OciClient, instance_id: &str, vnic_id: Option<&str>, range: &str) -> InstanceMetrics {
    let (span, iv) = window(range);
    let end = Utc::now();
    let start = end - span;
    let interval_sec = match iv {
        "1m" => 60,
        "5m" => 300,
        "1h" => 3600,
        _ => 86400,
    };
    let agent = |metric: &str, stat: &str| format!("{}[{}]{{resourceId = \"{}\"}}.{}", metric, iv, instance_id, stat);
    let vnic = |metric: &str| vnic_id.map(|v| format!("{}[{}]{{resourceId = \"{}\"}}.sum()", metric, iv, v));

    let q_cpu = agent("CpuUtilization", "mean()");
    let q_mem = agent("MemoryUtilization", "mean()");
    let q_dr = agent("DiskBytesRead", "rate()");
    let q_dw = agent("DiskBytesWritten", "rate()");
    let q_in = vnic("VnicFromNetworkBytes");
    let q_out = vnic("VnicToNetworkBytes");

    let first = |r: Result<Vec<Series>>, name: &str, errs: &mut Vec<String>| match r {
        Ok(v) => v.into_iter().next().map(|s| s.points).unwrap_or_default(),
        Err(e) => {
            errs.push(format!("{}: {:#}", name, e));
            vec![]
        }
    };
    let none = || async { Ok::<Vec<Series>, anyhow::Error>(vec![]) };

    let (cpu, mem, dr, dw, nin, nout) = tokio::join!(
        summarize(client, "oci_computeagent", &q_cpu, start, end, iv),
        summarize(client, "oci_computeagent", &q_mem, start, end, iv),
        summarize(client, "oci_computeagent", &q_dr, start, end, iv),
        summarize(client, "oci_computeagent", &q_dw, start, end, iv),
        async {
            match &q_in {
                Some(q) => summarize(client, "oci_vcn", q, start, end, iv).await,
                None => none().await,
            }
        },
        async {
            match &q_out {
                Some(q) => summarize(client, "oci_vcn", q, start, end, iv).await,
                None => none().await,
            }
        },
    );
    let mut errors = Vec::new();
    let mut m = InstanceMetrics {
        range: range.to_string(),
        interval_sec,
        cpu: first(cpu, "CPU", &mut errors),
        memory: first(mem, "内存", &mut errors),
        disk_read: first(dr, "磁盘读", &mut errors),
        disk_write: first(dw, "磁盘写", &mut errors),
        net_in: first(nin, "入站", &mut errors),
        net_out: first(nout, "出站", &mut errors),
        errors,
        agent_note: None,
    };
    if m.cpu.is_empty() {
        m.agent_note = Some(match client.get(&client.iaas_host(), &format!("/20160918/instances/{}", instance_id)).await {
            Ok(inst) => {
                let ac = &inst["agentConfig"];
                let plugin_off = ac["pluginsConfig"]
                    .as_array()
                    .map(|a| a.iter().any(|p| p["name"] == "Compute Instance Monitoring" && p["desiredState"] == "DISABLED"))
                    .unwrap_or(false);
                if ac["isMonitoringDisabled"].as_bool() == Some(true) || plugin_off {
                    "实例的「计算实例监控」插件处于关闭状态，所以没有 CPU / 内存 / 磁盘指标。可以在下方一键开启。".into()
                } else if inst["lifecycleState"] != "RUNNING" {
                    "实例未运行，没有 CPU / 内存指标。".into()
                } else {
                    "监控插件已开启，但实例内的云代理（oracle-cloud-agent）没有上报数据（可能未安装或未运行：sudo snap services oracle-cloud-agent 或 systemctl status oracle-cloud-agent）。网络流量来自 VCN，不受影响。".into()
                }
            }
            Err(e) => format!("无法读取实例配置：{:#}", e),
        });
    }
    m
}

/// Turn on the Compute Instance Monitoring plugin (agent metrics).
pub async fn enable_monitoring_plugin(client: &OciClient, instance_id: &str) -> Result<Value> {
    let inst = client.get(&client.iaas_host(), &format!("/20160918/instances/{}", instance_id)).await?;
    let mut plugins: Vec<Value> = inst["agentConfig"]["pluginsConfig"].as_array().cloned().unwrap_or_default();
    plugins.retain(|p| p["name"] != "Compute Instance Monitoring");
    plugins.push(json!({ "name": "Compute Instance Monitoring", "desiredState": "ENABLED" }));
    client
        .put(
            &client.iaas_host(),
            &format!("/20160918/instances/{}", instance_id),
            &json!({ "agentConfig": { "isMonitoringDisabled": false, "pluginsConfig": plugins } }),
        )
        .await
}

fn percentile(mut v: Vec<f64>, p: f64) -> Option<f64> {
    if v.is_empty() {
        return None;
    }
    v.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let idx = ((v.len() as f64 - 1.0) * p).round() as usize;
    v.get(idx).copied()
}

#[derive(Debug, Clone, Serialize)]
pub struct IdleCheck {
    pub cpu_p95: Option<f64>,
    pub memory_p95: Option<f64>,
    pub samples: usize,
    /// "IDLE" | "OK" | "UNKNOWN"
    pub verdict: String,
    pub note: String,
}

/// Oracle reclaims Always Free instances that over 7 days have CPU p95 < 20%
/// and (A1 only) memory p95 < 20%. Approximated from hourly means.
pub async fn idle_check(client: &OciClient, instance_id: &str, is_a1: bool) -> IdleCheck {
    let end = Utc::now();
    let start = end - Duration::days(7);
    let q = |m: &str| format!("{}[1h]{{resourceId = \"{}\"}}.mean()", m, instance_id);
    let (qc, qm) = (q("CpuUtilization"), q("MemoryUtilization"));
    let (cpu, mem) = tokio::join!(
        summarize(client, "oci_computeagent", &qc, start, end, "1h"),
        summarize(client, "oci_computeagent", &qm, start, end, "1h"),
    );
    let vals = |r: Result<Vec<Series>>| r.ok().and_then(|v| v.into_iter().next()).map(|s| s.points.into_iter().map(|p| p.1).collect::<Vec<_>>()).unwrap_or_default();
    let cpu = vals(cpu);
    let mem = vals(mem);
    let samples = cpu.len();
    let cpu_p95 = percentile(cpu, 0.95);
    let memory_p95 = percentile(mem, 0.95);
    let (verdict, note) = match cpu_p95 {
        None => ("UNKNOWN", "没有 CPU 指标（实例未运行，或云代理未启用）".to_string()),
        Some(_) if samples < 24 => ("UNKNOWN", format!("只有 {} 小时的数据，不足以判断", samples)),
        Some(c) => {
            let cpu_low = c < 20.0;
            let mem_low = !is_a1 || memory_p95.map(|m| m < 20.0).unwrap_or(true);
            if cpu_low && mem_low {
                ("IDLE", format!("近 7 天 CPU P95 {:.1}%{}，满足闲置回收条件", c, if is_a1 { format!("，内存 P95 {:.1}%", memory_p95.unwrap_or(0.0)) } else { String::new() }))
            } else {
                ("OK", format!("近 7 天 CPU P95 {:.1}%{}，不会被判定闲置", c, memory_p95.map(|m| format!("，内存 P95 {:.1}%", m)).unwrap_or_default()))
            }
        }
    };
    IdleCheck { cpu_p95, memory_p95, samples, verdict: verdict.into(), note }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EgressItem {
    pub vnic_id: String,
    pub instance_id: Option<String>,
    pub instance_name: Option<String>,
    pub bytes: f64,
    /// (day unix seconds, bytes)
    pub daily: Vec<(i64, f64)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EgressReport {
    pub region: String,
    pub month_start: String,
    pub total_bytes: f64,
    pub items: Vec<EgressItem>,
}

pub fn month_start() -> DateTime<Utc> {
    let now = Utc::now();
    Utc.with_ymd_and_hms(now.year(), now.month(), 1, 0, 0, 0).single().unwrap_or(now)
}

/// Outbound bytes of every VNIC in the region since the 1st of the month (UTC).
pub async fn monthly_egress(client: &OciClient) -> Result<EgressReport> {
    let start = month_start();
    let end = Utc::now();
    let (series, insts) = tokio::join!(
        summarize(client, "oci_vcn", "VnicToNetworkBytes[1d].sum()", start, end, "1d"),
        compute::list_instances_enriched(client)
    );
    let insts = insts.unwrap_or_default();
    let mut items: Vec<EgressItem> = series?
        .into_iter()
        .map(|s| {
            let vnic = s.dimensions.get("resourceId").cloned().unwrap_or_default();
            let inst = insts.iter().find(|i| i.vnic_id.as_deref() == Some(vnic.as_str()));
            EgressItem {
                bytes: s.points.iter().map(|p| p.1).sum(),
                instance_id: inst.map(|i| i.id.clone()),
                instance_name: inst.map(|i| i.display_name.clone()),
                daily: s.points,
                vnic_id: vnic,
            }
        })
        .collect();
    items.sort_by(|a, b| b.bytes.partial_cmp(&a.bytes).unwrap_or(std::cmp::Ordering::Equal));
    Ok(EgressReport {
        region: client.region.clone(),
        month_start: start.to_rfc3339(),
        total_bytes: items.iter().map(|i| i.bytes).sum(),
        items,
    })
}
