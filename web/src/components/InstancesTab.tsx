import { useMemo, useState } from 'react'
import { Copy, Play, Power, RefreshCw, RotateCw, Search, Sliders, Square, Trash2 } from 'lucide-react'
import { api, InstanceInfo } from '../api'

interface Props {
  accountId: string | null
  instances: InstanceInfo[]
  loading: boolean
  onRefresh: () => void
  onToast: (msg: string, isErr?: boolean) => void
}

export function InstancesTab({ accountId, instances, loading, onRefresh, onToast }: Props) {
  const [busyId, setBusyId] = useState<string | null>(null)
  const [resizeTarget, setResizeTarget] = useState<InstanceInfo | null>(null)
  const [ocpus, setOcpus] = useState(2)
  const [mem, setMem] = useState(12)
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'RUNNING' | 'STOPPED'>('ALL')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return instances.filter((i) => {
      if (statusFilter !== 'ALL' && i.lifecycle_state !== statusFilter) return false
      if (!q) return true
      return `${i.display_name} ${i.shape} ${i.public_ip || ''} ${i.availability_domain}`.toLowerCase().includes(q)
    })
  }, [instances, query, statusFilter])

  if (!accountId) {
    return (
      <div className="srf-card srf-pad text-sm" style={{ color: 'var(--srf-ink-3)' }}>
        请先在顶部选择或添加一个甲骨文账号。
      </div>
    )
  }

  const doAction = async (instId: string, action: string, label: string) => {
    setBusyId(instId)
    try {
      await api.instanceAction(accountId, instId, action)
      onToast(`已发送「${label}」指令`)
      setTimeout(onRefresh, 2000)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusyId(null)
    }
  }

  const doChangeIp = async (instId: string) => {
    setBusyId(instId)
    try {
      const res = await api.changeIp(accountId, instId)
      onToast(`换 IP 成功：${res.old_ip || '无'} → ${res.new_ip}`)
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusyId(null)
    }
  }

  const doResize = async () => {
    if (!resizeTarget) return
    setBusyId(resizeTarget.id)
    try {
      await api.resizeInstance(accountId, resizeTarget.id, ocpus, mem)
      onToast(`已提交变配请求：${ocpus}C / ${mem}G`)
      setResizeTarget(null)
      setTimeout(onRefresh, 2500)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusyId(null)
    }
  }

  const doTerminate = async (inst: InstanceInfo) => {
    if (!confirm(`确定要永久删除实例「${inst.display_name}」吗？（不保留引导卷）`)) return
    setBusyId(inst.id)
    try {
      await api.terminateInstance(accountId, inst.id, false)
      onToast(`已提交删除实例 ${inst.display_name}`)
      setTimeout(onRefresh, 2500)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusyId(null)
    }
  }

  return (
    <section className="srf-card srf-reveal overflow-hidden" style={{ '--i': 1 } as React.CSSProperties}>
      <div className="srf-pad border-b" style={{ borderColor: 'var(--srf-line)' }}>
        <div className="srf-chead">
          <div>
            <h2 className="srf-ctitle">实例列表</h2>
            <p className="srf-csub">一键换公网 IP、在线升降配、电源控制与 SSH 快速连接</p>
          </div>
          <button onClick={onRefresh} disabled={loading} className="srf-btn srf-btn-sm">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            刷新列表
          </button>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="relative w-full max-w-xs">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4" style={{ color: 'var(--srf-ink-3)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索实例名、机型或 IP..."
              className="srf-input pl-9"
            />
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
            当前筛选条件下暂无实例，可前往「自动抢机」页面开新机。
          </div>
        ) : (
          <table className="srf-table">
            <thead>
              <tr>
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
                        <button disabled={busy} onClick={() => doChangeIp(inst.id)} className="srf-btn srf-btn-primary srf-btn-sm">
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
                          <button disabled={busy} onClick={() => doAction(inst.id, 'START', '开机')} className="srf-btn srf-btn-sm">
                            <Play className="h-3 w-3" /> 开机
                          </button>
                        ) : (
                          <button disabled={busy} onClick={() => doAction(inst.id, 'SOFTSTOP', '关机')} className="srf-btn srf-btn-sm">
                            <Square className="h-3 w-3" /> 关机
                          </button>
                        )}
                        <button disabled={busy} onClick={() => doAction(inst.id, 'SOFTRESET', '重启')} className="srf-btn srf-btn-sm">
                          <Power className="h-3 w-3" /> 重启
                        </button>
                        <button disabled={busy} onClick={() => doTerminate(inst)} className="srf-btn srf-btn-danger srf-btn-sm">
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

      {resizeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs">
          <div className="srf-card srf-pad w-full max-w-md" style={{ background: 'var(--srf-raised)', boxShadow: 'var(--srf-tip-shadow)' }}>
            <h3 className="srf-ctitle">在线升降配：{resizeTarget.display_name}</h3>
            <p className="srf-csub mt-1">
              Always Free 免费上限为 4 OCPU / 24 GB，提交后实例将短暂重启生效。
            </p>
            <div className="mt-5 space-y-4">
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
            <div className="mt-6 flex justify-end gap-2">
              <button onClick={() => setResizeTarget(null)} className="srf-btn">
                取消
              </button>
              <button onClick={doResize} className="srf-btn srf-btn-primary">
                确认变配
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
