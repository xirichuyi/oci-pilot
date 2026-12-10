import { useState } from 'react'
import { Activity, RefreshCw } from 'lucide-react'
import { api, FreeTierAudit, HealthReport } from '../api'
import { SkeletonKpis } from './ui/Primitives'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface Props {
  accountId: string | null
  audit: FreeTierAudit | null
  loadingAudit: boolean
  onRefreshAudit: () => void
  onHealthUpdate: (reports: HealthReport[]) => void
  onToast: (msg: string, opts?: ToastOpts) => void
}

function QuotaDonut({ used, limit, label }: { used: number; limit: number; label: string }) {
  const size = 186
  const c = size / 2
  const rOut = 84
  const rIn = 58
  const rMid = (rOut + rIn) / 2
  const circ = 2 * Math.PI * rMid
  const pct = Math.min(1, used / Math.max(limit, 1))
  const dash = circ * pct

  return (
    <div className="relative mx-auto flex items-center justify-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <circle cx={c} cy={c} r={rMid} fill="none" stroke="var(--srf-well)" strokeWidth={rOut - rIn} />
        <circle
          cx={c}
          cy={c}
          r={rMid}
          fill="none"
          stroke={pct >= 0.9 ? 'var(--srf-warn)' : 'var(--srf-accent)'}
          strokeWidth={rOut - rIn}
          strokeDasharray={`${dash} ${circ}`}
          strokeLinecap="round"
          transform={`rotate(-90 ${c} ${c})`}
          style={{ transition: 'stroke-dasharray 0.6s cubic-bezier(0.22, 1, 0.36, 1)' }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-[11px] uppercase tracking-wider" style={{ color: 'var(--srf-ink-3)' }}>
          {label}
        </span>
        <span style={{ fontFamily: 'var(--srf-display)', fontSize: 26, fontWeight: 600 }}>
          {Math.round(pct * 100)}%
        </span>
        <span className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
          {used} / {limit} GB
        </span>
      </div>
    </div>
  )
}

export function OverviewTab({ accountId, audit, loadingAudit, onRefreshAudit, onHealthUpdate, onToast }: Props) {
  const [reports, setReports] = useState<HealthReport[]>([])
  const [probing, setProbing] = useState(false)
  const [focusKpi, setFocusKpi] = useState<'arm' | 'mem' | 'disk' | 'inst'>('arm')

  const runHealthAll = async () => {
    setProbing(true)
    try {
      const res = await api.healthAll()
      setReports(res)
      onHealthUpdate(res)
      onToast(`已完成 ${res.length} 个账号探活`)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setProbing(false)
    }
  }

  if (loadingAudit && !audit) {
    return <SkeletonKpis />
  }

  return (
    <div className="space-y-6">
      {audit ? (
        <>
          <section className="srf-kpis">
            <button
              type="button"
              onClick={() => setFocusKpi('arm')}
              className={`srf-kpi srf-reveal ${focusKpi === 'arm' ? 'on' : ''}`}
              style={{ '--i': 1 } as React.CSSProperties}
            >
              <span className="srf-kpi-top">
                <span className="srf-kpi-label">ARM OCPU (A1.Flex)</span>
                <span className={`srf-kpi-radio ${focusKpi === 'arm' ? 'on' : ''}`}>
                  <span className="srf-kpi-radio-dot" />
                </span>
              </span>
              <span className="srf-kpi-value">
                {audit.arm_ocpus_used}
                <span className="srf-u">/ {audit.arm_ocpus_limit} 核</span>
              </span>
              <div className="srf-bar-track">
                <div
                  className="srf-bar-fill"
                  style={{ width: `${Math.min(100, (audit.arm_ocpus_used / audit.arm_ocpus_limit) * 100)}%` }}
                />
              </div>
              <span className="srf-kpi-foot">
                <span>剩余 {Math.max(0, audit.arm_ocpus_limit - audit.arm_ocpus_used)} OCPU</span>
                <span>Always Free</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setFocusKpi('mem')}
              className={`srf-kpi srf-reveal ${focusKpi === 'mem' ? 'on' : ''}`}
              style={{ '--i': 2 } as React.CSSProperties}
            >
              <span className="srf-kpi-top">
                <span className="srf-kpi-label">ARM 内存</span>
                <span className={`srf-kpi-radio ${focusKpi === 'mem' ? 'on' : ''}`}>
                  <span className="srf-kpi-radio-dot" />
                </span>
              </span>
              <span className="srf-kpi-value">
                {audit.arm_memory_gb_used}
                <span className="srf-u">/ {audit.arm_memory_gb_limit} GB</span>
              </span>
              <div className="srf-bar-track">
                <div
                  className="srf-bar-fill"
                  style={{ width: `${Math.min(100, (audit.arm_memory_gb_used / audit.arm_memory_gb_limit) * 100)}%` }}
                />
              </div>
              <span className="srf-kpi-foot">
                <span>剩余 {Math.max(0, audit.arm_memory_gb_limit - audit.arm_memory_gb_used)} GB</span>
                <span>Ampere A1</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setFocusKpi('disk')}
              className={`srf-kpi srf-reveal ${focusKpi === 'disk' ? 'on' : ''}`}
              style={{ '--i': 3 } as React.CSSProperties}
            >
              <span className="srf-kpi-top">
                <span className="srf-kpi-label">引导卷存储</span>
                <span className={`srf-kpi-radio ${focusKpi === 'disk' ? 'on' : ''}`}>
                  <span className="srf-kpi-radio-dot" />
                </span>
              </span>
              <span className="srf-kpi-value">
                {audit.boot_volume_gb_used}
                <span className="srf-u">/ {audit.boot_volume_gb_limit} GB</span>
              </span>
              <div className="srf-bar-track">
                <div
                  className={`srf-bar-fill ${audit.boot_volume_gb_used >= 180 ? 'warn' : ''}`}
                  style={{ width: `${Math.min(100, (audit.boot_volume_gb_used / audit.boot_volume_gb_limit) * 100)}%` }}
                />
              </div>
              <span className="srf-kpi-foot">
                <span>孤立卷 {audit.orphaned_volumes_count} 个</span>
                <span>免费上限 200GB</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setFocusKpi('inst')}
              className={`srf-kpi srf-reveal ${focusKpi === 'inst' ? 'on' : ''}`}
              style={{ '--i': 4 } as React.CSSProperties}
            >
              <span className="srf-kpi-top">
                <span className="srf-kpi-label">实例状态</span>
                <span className={`srf-kpi-radio ${focusKpi === 'inst' ? 'on' : ''}`}>
                  <span className="srf-kpi-radio-dot" />
                </span>
              </span>
              <span className="srf-kpi-value">
                {audit.running_instances}
                <span className="srf-u">/ {audit.total_instances} 运行中</span>
              </span>
              <div className="srf-bar-track">
                <div
                  className="srf-bar-fill good"
                  style={{
                    width: `${audit.total_instances ? (audit.running_instances / audit.total_instances) * 100 : 0}%`,
                  }}
                />
              </div>
              <span className="srf-kpi-foot">
                <span>AMD Micro {audit.amd_micro_used}/{audit.amd_micro_limit}</span>
                <span>实时同步</span>
              </span>
            </button>
          </section>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
            <section className="srf-card srf-pad srf-reveal" style={{ '--i': 5 } as React.CSSProperties}>
              <header className="srf-chead mb-4">
                <div>
                  <h2 className="srf-ctitle">存储配额占比</h2>
                  <p className="srf-csub">引导卷总容量不得超过 200 GB 免费线</p>
                </div>
              </header>
              <QuotaDonut used={audit.boot_volume_gb_used} limit={audit.boot_volume_gb_limit} label="引导卷" />
              <div className="mt-4 flex items-center justify-between border-t pt-3 text-xs" style={{ borderColor: 'var(--srf-line)', color: 'var(--srf-ink-3)' }}>
                <span>剩余免费存储</span>
                <strong style={{ color: 'var(--srf-ink)' }}>
                  {Math.max(0, audit.boot_volume_gb_limit - audit.boot_volume_gb_used)} GB
                </strong>
              </div>
            </section>

            <section className="srf-card srf-pad srf-reveal lg:col-span-2" style={{ '--i': 6 } as React.CSSProperties}>
              <header className="srf-chead mb-5">
                <div>
                  <h2 className="srf-ctitle">多账号 API 探活</h2>
                  <p className="srf-csub">批量检测各租户密钥有效性、封号状态、可用域数量与响应延迟</p>
                </div>
                <div className="flex gap-2">
                  {accountId && (
                    <button onClick={onRefreshAudit} disabled={loadingAudit} className="srf-btn srf-btn-sm">
                      <RefreshCw className={`h-3.5 w-3.5 ${loadingAudit ? 'animate-spin' : ''}`} />
                      刷新额度
                    </button>
                  )}
                  <button onClick={runHealthAll} disabled={probing} className="srf-btn srf-btn-primary srf-btn-sm">
                    <Activity className={`h-3.5 w-3.5 ${probing ? 'animate-pulse' : ''}`} />
                    {probing ? '探活中...' : '一键全账号探活'}
                  </button>
                </div>
              </header>

              {reports.length === 0 ? (
                <div
                  className="rounded-xl border border-dashed p-8 text-center text-sm"
                  style={{ borderColor: 'var(--srf-line-strong)', color: 'var(--srf-ink-3)' }}
                >
                  点击右上角「一键全账号探活」，实时检测所有已导入甲骨文账号的 API 连通性与存活状态，结果会同步显示在顶部账号切换器中。
                </div>
              ) : (
                <div className="space-y-2.5">
                  {reports.map((r) => (
                    <div
                      key={r.account_id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3"
                      style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-raised)' }}
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-semibold">{r.account_name}</span>
                          <span className="srf-badge">{r.region}</span>
                        </div>
                        <p className="mt-0.5 text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                          {r.message}
                          {r.availability_domains.length > 0 ? ` · ${r.availability_domains.length} 个可用域` : ''}
                        </p>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="text-xs font-mono" style={{ color: 'var(--srf-ink-3)' }}>
                          {r.latency_ms} ms
                        </span>
                        <span
                          className={`srf-badge ${
                            r.status === 'ALIVE' ? 'good' : r.status === 'RATE_LIMITED' ? 'warn' : 'bad'
                          }`}
                        >
                          <span
                            className={`srf-dot ${
                              r.status === 'ALIVE' ? 'good' : r.status === 'RATE_LIMITED' ? 'warn' : 'bad'
                            }`}
                          />
                          {r.status}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          </div>
        </>
      ) : (
        <div className="srf-card srf-pad text-center text-sm" style={{ color: 'var(--srf-ink-3)' }}>
          请先前往「账号通知」导入至少一个甲骨文账号。
        </div>
      )}
    </div>
  )
}
