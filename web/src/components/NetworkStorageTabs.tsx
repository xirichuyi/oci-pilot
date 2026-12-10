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

  if (!accountId) return <div className="text-sm text-slate-400">请先选择一个账号。</div>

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
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">网络与安全组管理</h2>
          <p className="text-sm text-slate-400">一键放通全端口、添加单端口规则、新账号一键初始化公网网络栈</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={initNet}
            disabled={busy === 'init'}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-2 text-sm font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            <Network className="h-4 w-4" /> 一键初始化 VCN/公网子网
          </button>
          <button
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> 刷新
          </button>
        </div>
      </div>

      <div className="space-y-4">
        {securityLists.map((sl) => (
          <div key={sl.id} className="rounded-xl border border-slate-800 bg-slate-900/75 p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <ShieldCheck className="h-5 w-5 text-indigo-400" />
                  <span className="font-semibold text-white">{sl.display_name}</span>
                </div>
                <p className="mt-1 text-xs text-slate-400">
                  入站规则: {sl.ingress_count} 条 · 出站规则: {sl.egress_count} 条
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={proto}
                  onChange={(e) => setProto(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                >
                  <option value="tcp">TCP</option>
                  <option value="udp">UDP</option>
                </select>
                <input
                  value={port}
                  onChange={(e) => setPort(e.target.value)}
                  placeholder="端口"
                  className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs text-white"
                />
                <button
                  disabled={busy === sl.id}
                  onClick={() => addPort(sl.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
                >
                  <Plus className="h-3.5 w-3.5" /> 放行端口
                </button>
                <button
                  disabled={busy === sl.id}
                  onClick={() => openAll(sl.id)}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-amber-500"
                >
                  <Unlock className="h-3.5 w-3.5" /> 一键放通全部端口
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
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

  if (!accountId) return <div className="text-sm text-slate-400">请先选择一个账号。</div>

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
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-white">引导卷与备份管理</h2>
          <p className="text-sm text-slate-400">在线扩容磁盘、一键创建快照备份、识别并清理未挂载的孤立卷</p>
        </div>
        <button
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm text-slate-200 hover:bg-slate-700"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} /> 刷新
        </button>
      </div>

      <div className="grid grid-cols-1 gap-3">
        {volumes.map((v) => (
          <div key={v.id} className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/75 p-4">
            <div className="space-y-1">
              <div className="flex items-center gap-2">
                <HardDrive className="h-4 w-4 text-indigo-400" />
                <span className="font-medium text-white">{v.display_name}</span>
                {v.is_orphaned && (
                  <span className="rounded-full bg-amber-500/20 px-2 py-0.5 text-xs text-amber-300">未挂载孤立卷</span>
                )}
              </div>
              <div className="text-xs text-slate-400">
                {v.size_in_gbs} GB · VPU {v.vpus_per_gb} · {v.availability_domain} · {v.lifecycle_state}
              </div>
            </div>
            <div className="flex gap-2">
              <button
                disabled={busy === v.id}
                onClick={() => resize(v)}
                className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-700"
              >
                扩容
              </button>
              <button
                disabled={busy === v.id}
                onClick={() => backup(v)}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-700/70 bg-indigo-950/60 px-3 py-1.5 text-xs text-indigo-300 hover:bg-indigo-900/60"
              >
                <Archive className="h-3.5 w-3.5" /> 快照备份
              </button>
              {v.is_orphaned && (
                <button
                  disabled={busy === v.id}
                  onClick={() => remove(v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-rose-800 bg-rose-950/60 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-900/60"
                >
                  <Trash2 className="h-3.5 w-3.5" /> 清理
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
