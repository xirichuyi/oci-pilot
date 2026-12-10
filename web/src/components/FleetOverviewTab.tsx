import { useMemo, useState } from 'react'
import { ArrowRight, RefreshCw, Rocket, Search, Shield, Sparkles } from 'lucide-react'
import { api, FleetOverviewResp } from '../api'
import { Modal, SkeletonKpis, SkeletonTable } from './ui/Primitives'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface Props {
  fleet: FleetOverviewResp | null
  loading: boolean
  onRefresh: () => void
  onInspectAccount: (accountId: string) => void
  onGoGrabber: () => void
  onToast: (msg: string, opts?: ToastOpts) => void
}

export function FleetOverviewTab({
  fleet,
  loading,
  onRefresh,
  onInspectAccount,
  onGoGrabber,
  onToast,
}: Props) {
  const [query, setQuery] = useState('')
  const [regionFilter, setRegionFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ALIVE' | 'ISSUE' | 'HAS_ARM'>('ALL')
  const [selectedIds, setSelectedIds] = useState<string[]>([])

  const [batchGrabOpen, setBatchGrabOpen] = useState(false)
  const [batchOpenPortsModal, setBatchOpenPortsModal] = useState(false)
  const [grabPreset, setGrabPreset] = useState<'1c6g' | '2c12g' | '4c24g'>('2c12g')
  const [intervalSec, setIntervalSec] = useState(40)
  const [busy, setBusy] = useState(false)

  const regions = useMemo(() => {
    if (!fleet) return []
    return Array.from(new Set(fleet.accounts.map((a) => a.account.region))).sort()
  }, [fleet])

  const filtered = useMemo(() => {
    if (!fleet) return []
    const q = query.trim().toLowerCase()
    return fleet.accounts.filter((item) => {
      if (regionFilter !== 'ALL' && item.account.region !== regionFilter) return false
      if (statusFilter === 'ALIVE' && item.health.status !== 'ALIVE') return false
      if (statusFilter === 'ISSUE' && item.health.status === 'ALIVE') return false
      if (statusFilter === 'HAS_ARM') {
        const freeArm = item.audit ? item.audit.arm_ocpus_limit - item.audit.arm_ocpus_used : 0
        if (item.health.status !== 'ALIVE' || freeArm < 1) return false
      }
      if (!q) return true
      return `${item.account.tenancy_name || ''} ${item.account.name} ${item.account.user_email || ''} ${item.account.region}`
        .toLowerCase()
        .includes(q)
    })
  }, [fleet, query, regionFilter, statusFilter])

  if (loading && !fleet) {
    return (
      <div className="space-y-6">
        <SkeletonKpis />
        <SkeletonTable />
      </div>
    )
  }

  if (!fleet || fleet.accounts.length === 0) {
    return (
      <div className="srf-card srf-pad text-center text-sm" style={{ color: 'var(--srf-ink-3)' }}>
        尚未导入任何甲骨文账号，请前往「账号通知」页面批量导入（支持同时拖入多个配置与 .pem 私钥）。
      </div>
    )
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((f) => selectedIds.includes(f.account.id))

  const toggleAllFiltered = () => {
    if (allFilteredSelected) {
      const fSet = new Set(filtered.map((f) => f.account.id))
      setSelectedIds((prev) => prev.filter((id) => !fSet.has(id)))
    } else {
      const merged = new Set([...selectedIds, ...filtered.map((f) => f.account.id)])
      setSelectedIds(Array.from(merged))
    }
  }

  const selectAllWithFreeArm = () => {
    const ids = fleet.accounts
      .filter((a) => a.health.status === 'ALIVE' && a.audit && a.audit.arm_ocpus_limit - a.audit.arm_ocpus_used >= 1)
      .map((a) => a.account.id)
    setSelectedIds(ids)
    onToast(`已自动勾选 ${ids.length} 个有剩余 ARM 额度的存活账号`)
  }

  const runBatchGrab = async () => {
    if (selectedIds.length === 0) return
    setBusy(true)
    const spec =
      grabPreset === '1c6g'
        ? { ocpus: 1, mem: 6, name: 'oci-arm-1c6g' }
        : grabPreset === '4c24g'
          ? { ocpus: 4, mem: 24, name: 'oci-arm-4c24g' }
          : { ocpus: 2, mem: 12, name: 'oci-arm-2c12g' }
    try {
      const res = await api.fleetBatchGrab({
        account_ids: selectedIds,
        display_name: spec.name,
        shape: 'VM.Standard.A1.Flex',
        ocpus: spec.ocpus,
        memory_in_gbs: spec.mem,
        boot_volume_gb: 50,
        interval_sec: intervalSec,
        os_filter: 'Canonical Ubuntu',
      })
      onToast(
        `批量抢机已启动：成功 ${res.started.length} 个账号${res.failed.length ? `，失败 ${res.failed.length} 个` : ''}`,
      )
      setBatchGrabOpen(false)
      setSelectedIds([])
      onGoGrabber()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const runBatchOpenPorts = async () => {
    if (selectedIds.length === 0) return
    setBusy(true)
    try {
      const res = await api.fleetBatchOpenPorts(selectedIds)
      const okCnt = res.results.filter((r) => r.ok).length
      onToast(`批量放通完成：${okCnt} / ${res.results.length} 个账号已全端口放通`)
      setBatchOpenPortsModal(false)
      setSelectedIds([])
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const { summary } = fleet

  return (
    <div className="space-y-6">
      <section className="srf-kpis">
        <div className="srf-kpi srf-reveal" style={{ '--i': 1, cursor: 'default' } as React.CSSProperties}>
          <span className="srf-kpi-label">账号舰队存活率</span>
          <span className="srf-kpi-value">
            {summary.alive_accounts}
            <span className="srf-u">/ {summary.total_accounts} 存活</span>
          </span>
          <div className="srf-bar-track">
            <div
              className={`srf-bar-fill ${summary.alive_accounts < summary.total_accounts ? 'warn' : 'good'}`}
              style={{
                width: `${summary.total_accounts ? (summary.alive_accounts / summary.total_accounts) * 100 : 0}%`,
              }}
            />
          </div>
          <span className="srf-kpi-foot">
            <span>{regions.length} 个区域</span>
            <span>并发探活</span>
          </span>
        </div>

        <div className="srf-kpi srf-reveal" style={{ '--i': 2, cursor: 'default' } as React.CSSProperties}>
          <span className="srf-kpi-label">全局实例总数</span>
          <span className="srf-kpi-value">
            {summary.running_instances}
            <span className="srf-u">/ {summary.total_instances} 运行中</span>
          </span>
          <div className="srf-bar-track">
            <div
              className="srf-bar-fill good"
              style={{
                width: `${summary.total_instances ? (summary.running_instances / summary.total_instances) * 100 : 0}%`,
              }}
            />
          </div>
          <span className="srf-kpi-foot">
            <span>孤立引导卷 {summary.orphaned_volumes} 个</span>
            <span>跨账号聚合</span>
          </span>
        </div>

        <div className="srf-kpi srf-reveal" style={{ '--i': 3, cursor: 'default' } as React.CSSProperties}>
          <span className="srf-kpi-label">全局可抢 ARM 额度</span>
          <span className="srf-kpi-value">
            {summary.arm_ocpus_free}C
            <span className="srf-u">/ {summary.arm_memory_gb_free} GB</span>
          </span>
          <div className="srf-bar-track">
            <div className="srf-bar-fill" style={{ width: `${summary.arm_ocpus_free > 0 ? 100 : 0}%` }} />
          </div>
          <span className="srf-kpi-foot">
            <span>可批量并发开抢</span>
            <span>Always Free</span>
          </span>
        </div>

        <div className="srf-kpi srf-reveal" style={{ '--i': 4, cursor: 'default' } as React.CSSProperties}>
          <span className="srf-kpi-label">后台抢机任务</span>
          <span className="srf-kpi-value">
            {summary.active_grab_jobs}
            <span className="srf-u">运行中</span>
          </span>
          <div className="srf-bar-track">
            <div className="srf-bar-fill warn" style={{ width: `${summary.active_grab_jobs > 0 ? 100 : 0}%` }} />
          </div>
          <span className="srf-kpi-foot">
            <span>自动防 429 退避</span>
            <span>持久化保存</span>
          </span>
        </div>
      </section>

      <section className="srf-card srf-reveal overflow-hidden" style={{ '--i': 5 } as React.CSSProperties}>
        <div className="srf-pad border-b space-y-4" style={{ borderColor: 'var(--srf-line)' }}>
          <div className="srf-chead">
            <div>
              <h2 className="srf-ctitle">账号舰队矩阵 ({fleet.accounts.length})</h2>
              <p className="srf-csub">勾选多个账号即可批量开抢 ARM 或批量放通安全组，点击「进入管理」查看单号安全组与存储</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button onClick={selectAllWithFreeArm} className="srf-btn srf-btn-sm">
                <Sparkles className="h-3.5 w-3.5" /> 选中有 ARM 额度的号
              </button>
              <button onClick={onRefresh} disabled={loading} className="srf-btn srf-btn-primary srf-btn-sm">
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
                全舰队并发巡检
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-60">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4" style={{ color: 'var(--srf-ink-3)' }} />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索租户名、邮箱、区域..."
                  className="srf-input pl-9"
                />
              </div>
              <select
                value={regionFilter}
                onChange={(e) => setRegionFilter(e.target.value)}
                className="srf-select"
                style={{ width: 'auto', minWidth: 150 }}
              >
                <option value="ALL">全部区域 ({regions.length})</option>
                {regions.map((r) => (
                  <option key={r} value={r}>{r}</option>
                ))}
              </select>
            </div>

            <div role="group" className="srf-seg">
              {([
                ['ALL', '全部'],
                ['ALIVE', '存活'],
                ['ISSUE', '异常'],
                ['HAS_ARM', '有 ARM 空余'],
              ] as const).map(([k, lbl]) => (
                <button key={k} type="button" aria-pressed={statusFilter === k} onClick={() => setStatusFilter(k)}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {selectedIds.length > 0 && (
            <div
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-2.5"
              style={{ borderColor: 'var(--srf-accent)', background: 'var(--srf-accent-soft)' }}
            >
              <span className="text-sm font-medium">
                已选中 <strong>{selectedIds.length}</strong> 个账号
              </span>
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setBatchGrabOpen(true)} className="srf-btn srf-btn-primary srf-btn-sm">
                  <Rocket className="h-3.5 w-3.5" /> 批量启动抢机
                </button>
                <button onClick={() => setBatchOpenPortsModal(true)} className="srf-btn srf-btn-warn srf-btn-sm">
                  <Shield className="h-3.5 w-3.5" /> 批量放通全端口
                </button>
                <button onClick={() => setSelectedIds([])} className="srf-btn srf-btn-sm">
                  取消选择
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="srf-table">
            <thead>
              <tr>
                <th style={{ width: 42 }}>
                  <input
                    type="checkbox"
                    checked={allFilteredSelected}
                    onChange={toggleAllFiltered}
                    style={{ accentColor: 'var(--srf-accent)' }}
                  />
                </th>
                <th>租户名 / 账号邮箱</th>
                <th>区域</th>
                <th>存活状态</th>
                <th>实例数</th>
                <th>ARM 剩余额度</th>
                <th>引导卷存储</th>
                <th style={{ textAlign: 'right' }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map(({ account, health, audit }) => {
                const checked = selectedIds.includes(account.id)
                const freeOcpu = audit ? Math.max(0, audit.arm_ocpus_limit - audit.arm_ocpus_used) : 0
                const freeMem = audit ? Math.max(0, audit.arm_memory_gb_limit - audit.arm_memory_gb_used) : 0
                const isAlive = health.status === 'ALIVE'
                return (
                  <tr key={account.id} style={checked ? { background: 'var(--srf-accent-soft)' } : undefined}>
                    <td>
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelect(account.id)}
                        style={{ accentColor: 'var(--srf-accent)' }}
                      />
                    </td>
                    <td>
                      <div className="font-semibold">{account.tenancy_name || account.name}</div>
                      <div className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                        {account.user_email || account.fingerprint.slice(0, 17)}
                      </div>
                    </td>
                    <td>
                      <span className="srf-badge">{account.region}</span>
                    </td>
                    <td>
                      <div className="flex items-center gap-2">
                        <span className={`srf-badge ${isAlive ? 'good' : health.status === 'RATE_LIMITED' ? 'warn' : 'bad'}`}>
                          <span className={`srf-dot ${isAlive ? 'good' : health.status === 'RATE_LIMITED' ? 'warn' : 'bad'}`} />
                          {health.status}
                        </span>
                        <span className="font-mono text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                          {health.latency_ms}ms
                        </span>
                      </div>
                    </td>
                    <td>
                      {audit ? (
                        <span>
                          <strong>{audit.running_instances}</strong>
                          <span style={{ color: 'var(--srf-ink-3)' }}> / {audit.total_instances}</span>
                        </span>
                      ) : (
                        <span style={{ color: 'var(--srf-ink-3)' }}>—</span>
                      )}
                    </td>
                    <td>
                      {audit ? (
                        <span
                          className="font-mono text-xs font-medium"
                          style={{ color: freeOcpu > 0 ? 'var(--srf-good)' : 'var(--srf-ink-3)' }}
                        >
                          {freeOcpu}C / {freeMem}G
                        </span>
                      ) : (
                        <span style={{ color: 'var(--srf-ink-3)' }}>—</span>
                      )}
                    </td>
                    <td>
                      {audit ? (
                        <span
                          className="font-mono text-xs"
                          style={{ color: audit.boot_volume_gb_used >= 180 ? 'var(--srf-warn)' : 'var(--srf-ink-2)' }}
                        >
                          {audit.boot_volume_gb_used} / 200 GB
                        </span>
                      ) : (
                        <span style={{ color: 'var(--srf-ink-3)' }}>—</span>
                      )}
                    </td>
                    <td style={{ textAlign: 'right' }}>
                      <button
                        onClick={() => onInspectAccount(account.id)}
                        className="srf-btn srf-btn-sm"
                      >
                        进入管理 <ArrowRight className="h-3 w-3" />
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      </section>

      <Modal
        open={batchGrabOpen}
        title={`批量启动抢机（已选 ${selectedIds.length} 个账号）`}
        subtitle="将为所有选中账号并发启动后台 ARM 抢机任务，自动轮询全 AD 并防 429 退避"
        onClose={() => setBatchGrabOpen(false)}
        footer={
          <>
            <button onClick={() => setBatchGrabOpen(false)} className="srf-btn">取消</button>
            <button onClick={runBatchGrab} disabled={busy} className="srf-btn srf-btn-primary">
              {busy ? '正在并发下发...' : `确认给 ${selectedIds.length} 个号开抢`}
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>ARM 规格预设</label>
            <div className="mt-2 flex gap-2">
              {(['1c6g', '2c12g', '4c24g'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setGrabPreset(p)}
                  className={`srf-btn srf-btn-sm ${grabPreset === p ? 'srf-btn-primary' : ''}`}
                >
                  {p.toUpperCase()}
                </button>
              ))}
            </div>
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>重试间隔（秒）</label>
            <input
              type="number"
              min={15}
              value={intervalSec}
              onChange={(e) => setIntervalSec(Number(e.target.value))}
              className="srf-input mt-1"
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={batchOpenPortsModal}
        title={`批量放通安全组（已选 ${selectedIds.length} 个账号）`}
        subtitle="将对选中账号下的全部默认安全列表写入 0.0.0.0/0 ALL 入站与出站规则"
        onClose={() => setBatchOpenPortsModal(false)}
        footer={
          <>
            <button onClick={() => setBatchOpenPortsModal(false)} className="srf-btn">取消</button>
            <button onClick={runBatchOpenPorts} disabled={busy} className="srf-btn srf-btn-warn">
              {busy ? '正在并发执行...' : '确认批量放通'}
            </button>
          </>
        }
      >
        <p className="text-sm" style={{ color: 'var(--srf-ink-2)' }}>
          适合新号一键放行防火墙，后端将通过 Tokio 并发执行，约 2–4 秒完成。
        </p>
      </Modal>
    </div>
  )
}
