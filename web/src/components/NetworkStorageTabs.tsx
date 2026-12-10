import { useState } from 'react'
import { Archive, HardDrive, Network, Plus, RefreshCw, ShieldCheck, Trash2, Unlock } from 'lucide-react'
import { api, BootVolumeInfo, SecurityListInfo } from '../api'

export function NetworkTab({
  accountId,
  securityLists,
  loading,
  onRefresh,
  onToast,
}: {
  accountId: string | null
  securityLists: SecurityListInfo[]
  loading: boolean
  onRefresh: () => void
  onToast: (msg: string, isErr?: boolean) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [port, setPort] = useState('443')
  const [proto, setProto] = useState('tcp')

  if (!accountId) {
    return (
      <div className="srf-card srf-pad text-sm" style={{ color: 'var(--srf-ink-3)' }}>
        请先选择一个账号。
      </div>
    )
  }

  const openAll = async (slId: string) => {
    if (!confirm('确认一键放通该安全列表的全部入站与出站流量（0.0.0.0/0）？')) return
    setBusy(slId)
    try {
      await api.openAllPorts(accountId, slId)
      onToast('已一键放通全部端口！')
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusy(null)
    }
  }

  const addPort = async (slId: string) => {
    const p = Number(port)
    if (!p || p < 1 || p > 65535) return onToast('请输入 1-65535 的端口号', true)
    setBusy(slId)
    try {
      await api.addPortRule(accountId, slId, {
        protocol: proto,
        port_min: p,
        port_max: p,
        description: `Allow ${proto.toUpperCase()} ${p}`,
      })
      onToast(`已放行 ${proto.toUpperCase()} 端口 ${p}`)
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusy(null)
    }
  }

  const initNet = async () => {
    setBusy('init')
    try {
      await api.initNetwork(accountId)
      onToast('已自动创建 VCN + 网关 + 路由表 + 全放通公网子网！')
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="srf-card srf-pad srf-reveal space-y-5" style={{ '--i': 1 } as React.CSSProperties}>
      <header className="srf-chead">
        <div>
          <h2 className="srf-ctitle">网络与安全组</h2>
          <p className="srf-csub">一键放通全端口、添加单端口规则，或为新号一键初始化 VCN 与公网子网</p>
        </div>
        <div className="flex gap-2">
          <button onClick={initNet} disabled={busy === 'init'} className="srf-btn srf-btn-primary srf-btn-sm">
            <Network className="h-3.5 w-3.5" /> 一键初始化 VCN
          </button>
          <button onClick={onRefresh} disabled={loading} className="srf-btn srf-btn-sm">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
          </button>
        </div>
      </header>

      <div className="space-y-3">
        {securityLists.map((sl) => (
          <div
            key={sl.id}
            className="flex flex-wrap items-center justify-between gap-4 rounded-xl border p-4"
            style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-raised)' }}
          >
            <div>
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-4 w-4" style={{ color: 'var(--srf-accent)' }} />
                <span className="font-semibold">{sl.display_name}</span>
              </div>
              <p className="mt-1 text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                入站规则 {sl.ingress_count} 条 · 出站规则 {sl.egress_count} 条
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select value={proto} onChange={(e) => setProto(e.target.value)} className="srf-select" style={{ width: 84, padding: '5px 8px' }}>
                <option value="tcp">TCP</option>
                <option value="udp">UDP</option>
              </select>
              <input value={port} onChange={(e) => setPort(e.target.value)} placeholder="端口" className="srf-input" style={{ width: 84, padding: '5px 8px' }} />
              <button disabled={busy === sl.id} onClick={() => addPort(sl.id)} className="srf-btn srf-btn-sm">
                <Plus className="h-3.5 w-3.5" /> 放行端口
              </button>
              <button disabled={busy === sl.id} onClick={() => openAll(sl.id)} className="srf-btn srf-btn-warn srf-btn-sm">
                <Unlock className="h-3.5 w-3.5" /> 一键全端口放通
              </button>
            </div>
          </div>
        ))}
      </div>
    </section>
  )
}

export function StorageTab({
  accountId,
  volumes,
  loading,
  onRefresh,
  onToast,
}: {
  accountId: string | null
  volumes: BootVolumeInfo[]
  loading: boolean
  onRefresh: () => void
  onToast: (msg: string, isErr?: boolean) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)

  if (!accountId) {
    return (
      <div className="srf-card srf-pad text-sm" style={{ color: 'var(--srf-ink-3)' }}>
        请先选择一个账号。
      </div>
    )
  }

  const resize = async (v: BootVolumeInfo) => {
    const val = prompt(`输入「${v.display_name}」新容量（GB，必须大于当前 ${v.size_in_gbs}GB）：`, String(v.size_in_gbs + 50))
    if (!val) return
    const gb = Number(val)
    if (!gb || gb <= v.size_in_gbs) return onToast('新容量必须大于当前容量', true)
    setBusy(v.id)
    try {
      await api.resizeBootVolume(accountId, v.id, gb)
      onToast(`引导卷已扩容至 ${gb} GB`)
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusy(null)
    }
  }

  const backup = async (v: BootVolumeInfo) => {
    setBusy(v.id)
    try {
      await api.backupBootVolume(accountId, v.id)
      onToast(`已开始创建「${v.display_name}」的增量快照备份`)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusy(null)
    }
  }

  const remove = async (v: BootVolumeInfo) => {
    if (!confirm(`确定删除引导卷「${v.display_name}」(${v.size_in_gbs} GB) 吗？`)) return
    setBusy(v.id)
    try {
      await api.deleteBootVolume(accountId, v.id)
      onToast('已删除引导卷，释放免费存储额度')
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setBusy(null)
    }
  }

  return (
    <section className="srf-card srf-reveal overflow-hidden" style={{ '--i': 1 } as React.CSSProperties}>
      <div className="srf-pad border-b" style={{ borderColor: 'var(--srf-line)' }}>
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">引导卷与快照备份</h2>
            <p className="srf-csub">在线扩容磁盘、一键创建增量快照、识别并清理未挂载的孤立卷</p>
          </div>
          <button onClick={onRefresh} disabled={loading} className="srf-btn srf-btn-sm">
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> 刷新
          </button>
        </header>
      </div>

      <div className="overflow-x-auto">
        <table className="srf-table">
          <thead>
            <tr>
              <th>引导卷名称</th>
              <th>容量 / 性能</th>
              <th>可用域</th>
              <th>挂载状态</th>
              <th style={{ textAlign: 'right' }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {volumes.map((v) => (
              <tr key={v.id}>
                <td>
                  <div className="flex items-center gap-2 font-medium">
                    <HardDrive className="h-4 w-4" style={{ color: 'var(--srf-accent)' }} />
                    {v.display_name}
                  </div>
                </td>
                <td>
                  <strong>{v.size_in_gbs} GB</strong>{' '}
                  <span className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                    · {v.vpus_per_gb} VPU
                  </span>
                </td>
                <td className="text-xs" style={{ color: 'var(--srf-ink-2)' }}>{v.availability_domain}</td>
                <td>
                  {v.is_orphaned ? (
                    <span className="srf-badge warn">
                      <span className="srf-dot warn" /> 未挂载孤立卷
                    </span>
                  ) : (
                    <span className="srf-badge good">
                      <span className="srf-dot good" /> {v.lifecycle_state}
                    </span>
                  )}
                </td>
                <td>
                  <div className="flex justify-end gap-1.5">
                    <button disabled={busy === v.id} onClick={() => resize(v)} className="srf-btn srf-btn-sm">
                      扩容
                    </button>
                    <button disabled={busy === v.id} onClick={() => backup(v)} className="srf-btn srf-btn-sm">
                      <Archive className="h-3.5 w-3.5" /> 快照
                    </button>
                    {v.is_orphaned && (
                      <button disabled={busy === v.id} onClick={() => remove(v)} className="srf-btn srf-btn-danger srf-btn-sm">
                        <Trash2 className="h-3.5 w-3.5" /> 清理
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
