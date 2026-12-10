import { useState } from 'react'
import { Archive, HardDrive, Network, Plus, RefreshCw, ShieldCheck, Trash2, Unlock } from 'lucide-react'
import { api, BootVolumeInfo, SecurityListInfo } from '../api'
import { Modal, SkeletonTable } from './ui/Primitives'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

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
  onToast: (msg: string, opts?: ToastOpts) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [port, setPort] = useState('443')
  const [proto, setProto] = useState('tcp')
  const [openAllTarget, setOpenAllTarget] = useState<SecurityListInfo | null>(null)

  if (!accountId) {
    return (
      <div className="srf-card srf-pad text-sm" style={{ color: 'var(--srf-ink-3)' }}>
        请先选择一个账号。
      </div>
    )
  }

  if (loading && securityLists.length === 0) return <SkeletonTable />

  const confirmOpenAll = async () => {
    if (!openAllTarget) return
    setBusy(openAllTarget.id)
    try {
      await api.openAllPorts(accountId, openAllTarget.id)
      onToast(`已一键放通「${openAllTarget.display_name}」全部入站/出站端口`)
      setOpenAllTarget(null)
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusy(null)
    }
  }

  const addPort = async (slId: string) => {
    const p = Number(port)
    if (!p || p < 1 || p > 65535) return onToast('请输入 1-65535 的端口号', { isErr: true })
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
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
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
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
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
              <button disabled={busy === sl.id} onClick={() => setOpenAllTarget(sl)} className="srf-btn srf-btn-warn srf-btn-sm">
                <Unlock className="h-3.5 w-3.5" /> 一键全端口放通
              </button>
            </div>
          </div>
        ))}
      </div>

      <Modal
        open={Boolean(openAllTarget)}
        title="确认一键放通全端口"
        subtitle={`目标安全列表：${openAllTarget?.display_name ?? ''}`}
        onClose={() => setOpenAllTarget(null)}
        footer={
          <>
            <button onClick={() => setOpenAllTarget(null)} className="srf-btn">取消</button>
            <button onClick={confirmOpenAll} disabled={Boolean(busy)} className="srf-btn srf-btn-warn">
              确认放通
            </button>
          </>
        }
      >
        <div className="space-y-2 text-sm" style={{ color: 'var(--srf-ink-2)' }}>
          <p>将写入以下安全规则：</p>
          <ul className="list-disc pl-5 text-xs space-y-1 font-mono">
            <li>Ingress: 0.0.0.0/0 · ALL Protocols</li>
            <li>Egress: 0.0.0.0/0 · ALL Protocols</li>
          </ul>
          <p className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
            提示：Ubuntu 系统内如有默认 iptables 规则，仍需在机内执行 <code>iptables -F</code>。
          </p>
        </div>
      </Modal>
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
  onToast: (msg: string, opts?: ToastOpts) => void
}) {
  const [busy, setBusy] = useState<string | null>(null)
  const [resizeTarget, setResizeTarget] = useState<BootVolumeInfo | null>(null)
  const [newSize, setNewSize] = useState(100)
  const [deleteTarget, setDeleteTarget] = useState<BootVolumeInfo | null>(null)

  if (!accountId) {
    return (
      <div className="srf-card srf-pad text-sm" style={{ color: 'var(--srf-ink-3)' }}>
        请先选择一个账号。
      </div>
    )
  }

  if (loading && volumes.length === 0) return <SkeletonTable />

  const totalGb = volumes.reduce((s, v) => s + v.size_in_gbs, 0)

  const confirmResize = async () => {
    if (!resizeTarget) return
    if (newSize <= resizeTarget.size_in_gbs) {
      return onToast('新容量必须大于当前容量', { isErr: true })
    }
    setBusy(resizeTarget.id)
    try {
      await api.resizeBootVolume(accountId, resizeTarget.id, newSize)
      onToast(`引导卷已扩容至 ${newSize} GB`)
      setResizeTarget(null)
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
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
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusy(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setBusy(deleteTarget.id)
    try {
      await api.deleteBootVolume(accountId, deleteTarget.id)
      onToast(`已删除孤立引导卷，释放 ${deleteTarget.size_in_gbs} GB 免费额度`)
      setDeleteTarget(null)
      onRefresh()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setBusy(null)
    }
  }

  const projectedTotal = resizeTarget ? totalGb - resizeTarget.size_in_gbs + newSize : totalGb

  return (
    <section className="srf-card srf-reveal overflow-hidden" style={{ '--i': 1 } as React.CSSProperties}>
      <div className="srf-pad border-b" style={{ borderColor: 'var(--srf-line)' }}>
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">引导卷与快照备份</h2>
            <p className="srf-csub">当前总容量 {totalGb} / 200 GB（Always Free 免费额度）· 支持在线扩容与孤立卷清理</p>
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
                    <button
                      disabled={busy === v.id}
                      onClick={() => {
                        setResizeTarget(v)
                        setNewSize(Math.min(200, v.size_in_gbs + 50))
                      }}
                      className="srf-btn srf-btn-sm"
                    >
                      扩容
                    </button>
                    <button disabled={busy === v.id} onClick={() => backup(v)} className="srf-btn srf-btn-sm">
                      <Archive className="h-3.5 w-3.5" /> 快照
                    </button>
                    {v.is_orphaned && (
                      <button disabled={busy === v.id} onClick={() => setDeleteTarget(v)} className="srf-btn srf-btn-danger srf-btn-sm">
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

      <Modal
        open={Boolean(resizeTarget)}
        title={`扩容引导卷：${resizeTarget?.display_name ?? ''}`}
        subtitle={`当前容量 ${resizeTarget?.size_in_gbs ?? 0} GB，OCI 仅支持调大不支持缩小`}
        onClose={() => setResizeTarget(null)}
        footer={
          <>
            <button onClick={() => setResizeTarget(null)} className="srf-btn">取消</button>
            <button onClick={confirmResize} disabled={Boolean(busy)} className="srf-btn srf-btn-primary">
              确认扩容至 {newSize} GB
            </button>
          </>
        }
      >
        <div className="space-y-4">
          <div className="flex gap-2">
            {[100, 150, 200].map((sz) => (
              <button
                key={sz}
                type="button"
                disabled={Boolean(resizeTarget && sz <= resizeTarget.size_in_gbs)}
                onClick={() => setNewSize(sz)}
                className={`srf-btn srf-btn-sm ${newSize === sz ? 'srf-btn-primary' : ''}`}
              >
                {sz} GB
              </button>
            ))}
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>自定义容量 (GB)</label>
            <input
              type="number"
              min={(resizeTarget?.size_in_gbs ?? 50) + 1}
              max={1024}
              value={newSize}
              onChange={(e) => setNewSize(Number(e.target.value))}
              className="srf-input mt-1"
            />
          </div>
          <p
            className="rounded-lg border px-3 py-2 text-xs"
            style={{
              borderColor: projectedTotal > 200 ? 'var(--srf-warn)' : 'var(--srf-line)',
              background: projectedTotal > 200 ? 'var(--srf-warn-soft)' : 'var(--srf-well)',
              color: projectedTotal > 200 ? 'var(--srf-warn)' : 'var(--srf-ink-2)',
            }}
          >
            扩容后账号总引导卷：<strong>{projectedTotal} / 200 GB</strong>
            {projectedTotal > 200 ? '（超出 Always Free 免费存储额度，可能产生费用！）' : '（仍在免费额度内）'}
          </p>
        </div>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        title="清理未挂载孤立引导卷"
        subtitle={`将永久删除「${deleteTarget?.display_name ?? ''}」并释放 ${deleteTarget?.size_in_gbs ?? 0} GB 免费额度`}
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <button onClick={() => setDeleteTarget(null)} className="srf-btn">取消</button>
            <button onClick={confirmDelete} disabled={Boolean(busy)} className="srf-btn srf-btn-danger">
              确认删除
            </button>
          </>
        }
      >
        <p className="text-sm" style={{ color: 'var(--srf-ink-2)' }}>
          该卷当前未挂载到任何实例，删除后数据不可恢复。
        </p>
      </Modal>
    </section>
  )
}
