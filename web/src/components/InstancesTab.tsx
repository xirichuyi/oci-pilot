import { useEffect, useMemo, useState } from 'react'
import { Copy, Play, Power, RefreshCw, RotateCw, Search, Sliders, Square, Trash2 } from 'lucide-react'
import { api, FleetInstance } from '../api'
import { Modal, SkeletonTable } from './ui/Primitives'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface Props {
  isFleetMode: boolean
  instances: FleetInstance[]
  loading: boolean
  onRefresh: (silent?: boolean) => void
  onToast: (msg: string, opts?: ToastOpts) => void
}

const TRANSITIONAL = new Set(['STARTING', 'STOPPING', 'PROVISIONING', 'UPDATING', 'TERMINATING'])

export function InstancesTab({ isFleetMode, instances, loading, onRefresh, onToast }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [resizeTarget, setResizeTarget] = useState<FleetInstance | null>(null)
  const [terminateTarget, setTerminateTarget] = useState<FleetInstance | null>(null)
  const [preserveVol, setPreserveVol] = useState(false)
  const [ocpus, setOcpus] = useState(2)
  const [mem, setMem] = useState(12)
  const [query, setQuery] = useState('')
  const [regionFilter, setRegionFilter] = useState('ALL')
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'RUNNING' | 'STOPPED'>('ALL')

  const hasTransitional = useMemo(
    () => instances.some((i) => TRANSITIONAL.has(i.lifecycle_state)),
    [instances],
  )

  useEffect(() => {
    if (!hasTransitional) return
    const timer = setInterval(() => onRefresh(true), 5000)
    return () => clearInterval(timer)
  }, [hasTransitional, onRefresh])

  const regions = useMemo(() => {
    return Array.from(new Set(instances.map((i) => i.region))).sort()
  }, [instances])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return instances.filter((i) => {
      if (regionFilter !== 'ALL' && i.region !== regionFilter) return false
      if (statusFilter !== 'ALL' && i.lifecycle_state !== statusFilter) return false
      if (!q) return true
      return `${i.display_name} ${i.shape} ${i.public_ip || ''} ${i.private_ip || ''} ${i.tenancy_name || ''} ${i.account_name} ${i.user_email || ''} ${i.region}`
        .toLowerCase()
        .includes(q)
    })
  }, [instances, query, regionFilter, statusFilter])

  if (loading && instances.length === 0) {
    return <SkeletonTable />
  }

  const doAction = async (inst: FleetInstance, action: string, label: string) => {
    setBusyId(inst.id)
    try {
      await api.instanceAction(inst.account_id, inst.id, action)
      onToast(`已发送「${label}」指令，状态将自动同步`)
      setTimeout(() => onRefresh(true), 1500)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusyId(null)
    }
  }

  const doChangeIp = async (inst: FleetInstance) => {
    setBusyId(inst.id)
    try {
      const res = await api.changeIp(inst.account_id, inst.id)
      onToast(`公网 IP 已更换：${res.old_ip || '无'} → ${res.new_ip}`, {
        actionLabel: '复制新 IP',
        onAction: () => navigator.clipboard.writeText(res.new_ip),
      })
      onRefresh(true)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusyId(null)
    }
  }

  const doResize = async () => {
    if (!resizeTarget) return
    setBusyId(resizeTarget.id)
    try {
      await api.resizeInstance(resizeTarget.account_id, resizeTarget.id, ocpus, mem)
      onToast(`已提交变配请求：${ocpus}C / ${mem}G，实例将短暂重启`)
      setResizeTarget(null)
      setTimeout(() => onRefresh(true), 1500)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusyId(null)
    }
  }

  const doTerminate = async () => {
    if (!terminateTarget) return
    const target = terminateTarget
    setBusyId(target.id)
    try {
      await api.terminateInstance(target.account_id, target.id, preserveVol)
      onToast(`已提交删除实例「${target.display_name}」`)
      setTerminateTarget(null)
      setTimeout(() => onRefresh(true), 1500)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="srf-card srf-reveal overflow-hidden" style={{ '--i': 1 } as React.CSSProperties}>
      <div className="srf-pad border-b" style={{ borderColor: 'var(--srf-line)' }}>
        <div className="srf-chead">
          <div>
            <h2 className="srf-ctitle">
              {isFleetMode ? `全局实例池 (${instances.length})` : `实例列表 (${instances.length})`}
            </h2>
            <p className="srf-csub">
              {isFleetMode
                ? '跨全部账号聚合展示，直接输入公网 IP / 租户名即可定位并操作，无需反复切换账号'
                : '一键换公网 IP、在线升降配、电源控制与 SSH 快速连接'}
              {hasTransitional && (
                <span className="ml-2 font-medium" style={{ color: 'var(--srf-warn)' }}>
                  · 检测到过渡态，每 5 秒自动同步
                </span>
              )}
            </p>
          </div>
          <button onClick={() => onRefresh(false)} disabled={loading} className="srf-btn srf-btn-sm">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新列表
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-72">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4" style={{ color: 'var(--srf-ink-3)' }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="搜公网 IP、实例名、租户名、机型..."
                className="srf-input pl-9"
              />
            </div>
            {regions.length > 1 && (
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
            )}
          </div>
          <div role="group" className="srf-seg">
            {(['ALL', 'RUNNING', 'STOPPED'] as const).map((s) => (
              <button key={s} type="button" aria-pressed={statusFilter === s} onClick={() => setStatusFilter(s)}>
                {s === 'ALL' ? `全部 (${instances.length})` : s === 'RUNNING' ? '运行中' : '已关机'}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="overflow-x-auto">
        {filtered.length === 0 ? (
          <div className="p-10 text-center text-sm" style={{ color: 'var(--srf-ink-3)' }}>
            当前筛选条件下暂无实例。
          </div>
        ) : (
          <table className="srf-table">
            <thead>
              <tr>
                {isFleetMode && <th>所属账号 / 区域</th>}
                <th>实例名称 / 可用域</th>
                <th>规格配置</th>
                <th>公网 / 内网 IP</th>
                <th>状态</th>
                <th style={{ textAlign: 'right' }}>一键操作</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((inst) => {
                const busy = busyId === inst.id
                const isRunning = inst.lifecycle_state === 'RUNNING'
                const isStopped = inst.lifecycle_state === 'STOPPED'
                return (
                  <tr key={inst.id}>
                    {isFleetMode && (
                      <td>
                        <div className="font-medium text-xs">{inst.tenancy_name || inst.account_name}</div>
                        <div className="text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                          {inst.region}
                        </div>
                      </td>
                    )}
                    <td>
                      <div className="font-semibold">{inst.display_name}</div>
                      <div className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                        {inst.availability_domain}
                      </div>
                    </td>
                    <td>
                      <div className="font-mono text-xs" style={{ color: 'var(--srf-accent)' }}>
                        {inst.shape}
                      </div>
                      <div className="text-xs" style={{ color: 'var(--srf-ink-2)' }}>
                        {inst.ocpus} OCPU · {inst.memory_in_gbs} GB
                      </div>
                    </td>
                    <td>
                      <div className="flex items-center gap-2">
                        <code className="font-mono text-xs font-semibold">{inst.public_ip || '无公网 IP'}</code>
                        {inst.public_ip && (
                          <button
                            title="复制 SSH 命令"
                            onClick={() => {
                              navigator.clipboard.writeText(`ssh ubuntu@${inst.public_ip}`)
                              onToast(`已复制: ssh ubuntu@${inst.public_ip}`)
                            }}
                            className="srf-btn srf-btn-sm"
                            style={{ padding: '2px 6px' }}
                          >
                            <Copy className="h-3 w-3" />
                          </button>
                        )}
                      </div>
                      <div className="font-mono text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                        内网 {inst.private_ip || '-'}
                      </div>
                    </td>
                    <td>
                      <span className={`srf-badge ${isRunning ? 'good' : isStopped ? '' : 'warn'}`}>
                        <span className={`srf-dot ${isRunning ? 'good' : isStopped ? '' : 'warn'}`} />
                        {inst.lifecycle_state}
                      </span>
                    </td>
                    <td>
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <button disabled={busy} onClick={() => doChangeIp(inst)} className="srf-btn srf-btn-primary srf-btn-sm">
                          <RotateCw className={`h-3 w-3 ${busy ? 'animate-spin' : ''}`} /> 换 IP
                        </button>
                        {inst.shape.includes('Flex') && (
                          <button
                            disabled={busy}
                            onClick={() => {
                              setResizeTarget(inst)
                              setOcpus(inst.ocpus)
                              setMem(inst.memory_in_gbs)
                            }}
                            className="srf-btn srf-btn-sm"
                          >
                            <Sliders className="h-3 w-3" /> 升降配
                          </button>
                        )}
                        {isStopped ? (
                          <button disabled={busy} onClick={() => doAction(inst, 'START', '开机')} className="srf-btn srf-btn-sm">
                            <Play className="h-3 w-3" /> 开机
                          </button>
                        ) : (
                          <button disabled={busy} onClick={() => doAction(inst, 'SOFTSTOP', '关机')} className="srf-btn srf-btn-sm">
                            <Square className="h-3 w-3" /> 关机
                          </button>
                        )}
                        <button disabled={busy} onClick={() => doAction(inst, 'SOFTRESET', '重启')} className="srf-btn srf-btn-sm">
                          <Power className="h-3 w-3" /> 重启
                        </button>
                        <button
                          disabled={busy}
                          onClick={() => {
                            setPreserveVol(false)
                            setTerminateTarget(inst)
                          }}
                          className="srf-btn srf-btn-danger srf-btn-sm"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </div>

      <Modal
        open={Boolean(resizeTarget)}
        title={`在线升降配：${resizeTarget?.display_name ?? ''}`}
        subtitle="Always Free 免费上限为 4 OCPU / 24 GB，提交后实例将短暂重启生效。"
        onClose={() => setResizeTarget(null)}
        footer={
          <>
            <button onClick={() => setResizeTarget(null)} className="srf-btn">取消</button>
            <button onClick={doResize} disabled={Boolean(busyId)} className="srf-btn srf-btn-primary">
              确认变配
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
              OCPU 核数 ({ocpus} 核)
            </label>
            <input
              type="range"
              min={1}
              max={4}
              step={1}
              value={ocpus}
              onChange={(e) => {
                const v = Number(e.target.value)
                setOcpus(v)
                setMem(v * 6)
              }}
              className="mt-2 w-full"
              style={{ accentColor: 'var(--srf-accent)' }}
            />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
              内存大小 (GB)
            </label>
            <input
              type="number"
              min={1}
              max={64}
              value={mem}
              onChange={(e) => setMem(Number(e.target.value))}
              className="srf-input mt-1"
            />
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(terminateTarget)}
        title="确认删除实例"
        subtitle={`将永久终止「${terminateTarget?.display_name ?? ''}」(${terminateTarget?.public_ip || '无公网 IP'})`}
        onClose={() => setTerminateTarget(null)}
        footer={
          <>
            <button onClick={() => setTerminateTarget(null)} className="srf-btn">取消</button>
            <button onClick={doTerminate} disabled={Boolean(busyId)} className="srf-btn srf-btn-danger">
              永久删除
            </button>
          </>
        }
      >
        <label className="flex cursor-pointer items-start gap-2.5 text-sm">
          <input
            type="checkbox"
            checked={preserveVol}
            onChange={(e) => setPreserveVol(e.target.checked)}
            className="mt-1"
            style={{ accentColor: 'var(--srf-accent)' }}
          />
          <span>
            <strong>保留引导卷</strong>
            <span className="block text-xs" style={{ color: 'var(--srf-ink-3)' }}>
              勾选后硬盘数据会保留（继续占用 200GB 免费存储额度）；不勾选则连同硬盘一起删除。
            </span>
          </span>
        </label>
      </Modal>
    </section>
  )
}
