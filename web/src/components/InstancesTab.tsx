import { useState } from 'react'
import { Copy, Play, Power, RefreshCw, RotateCw, Sliders, Square, Trash2 } from 'lucide-react'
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

  if (!accountId) {
    return <div className="text-sm text-slate-400">请先在左侧选择或添加一个账号。</div>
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

  const stateColor = (s: string) => {
    if (s === 'RUNNING') return 'bg-emerald-500/15 text-emerald-400 border-emerald-500/30'
    if (s === 'STOPPED') return 'bg-slate-700/40 text-slate-300 border-slate-600'
    return 'bg-amber-500/15 text-amber-400 border-amber-500/30'
  }

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-semibold text-white">实例管理</h2>
          <p className="text-sm text-slate-400">一键开关机、重启、更换公网 IP、在线升降配（Flex 机型）与删机</p>
        </div>
        <button
          onClick={onRefresh}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm text-slate-200 hover:bg-slate-700"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          刷新列表
        </button>
      </div>

      {instances.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-800 p-10 text-center text-sm text-slate-400">
          当前区域暂无运行中的实例，可前往「自动抢机」页面开新机。
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4">
          {instances.map((inst) => {
            const busy = busyId === inst.id
            return (
              <div key={inst.id} className="rounded-xl border border-slate-800 bg-slate-900/75 p-5">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="space-y-1.5">
                    <div className="flex items-center gap-2.5">
                      <span className="text-base font-semibold text-white">{inst.display_name}</span>
                      <span className={`rounded-full border px-2.5 py-0.5 text-xs font-medium ${stateColor(inst.lifecycle_state)}`}>
                        {inst.lifecycle_state}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                      <span className="font-mono text-indigo-300">{inst.shape}</span>
                      <span>
                        {inst.ocpus} OCPU / {inst.memory_in_gbs} GB
                      </span>
                      <span>{inst.availability_domain}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-4 pt-1 text-xs">
                      <span className="text-slate-300">
                        公网 IP:{' '}
                        <code className="rounded bg-slate-800 px-1.5 py-0.5 text-emerald-300">
                          {inst.public_ip || '无'}
                        </code>
                      </span>
                      <span className="text-slate-400">
                        内网 IP: <code className="rounded bg-slate-800 px-1.5 py-0.5">{inst.private_ip || '-'}</code>
                      </span>
                      {inst.public_ip && (
                        <button
                          onClick={() => {
                            navigator.clipboard.writeText(`ssh ubuntu@${inst.public_ip}`)
                            onToast(`已复制: ssh ubuntu@${inst.public_ip}`)
                          }}
                          className="inline-flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                        >
                          <Copy className="h-3.5 w-3.5" /> 复制 SSH
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      disabled={busy}
                      onClick={() => doChangeIp(inst.id)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-sky-600/90 px-3 py-1.5 text-xs font-medium text-white hover:bg-sky-500 disabled:opacity-50"
                    >
                      <RotateCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} /> 一键换 IP
                    </button>

                    {inst.shape.includes('Flex') && (
                      <button
                        disabled={busy}
                        onClick={() => {
                          setResizeTarget(inst)
                          setOcpus(inst.ocpus)
                          setMem(inst.memory_in_gbs)
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600/90 px-3 py-1.5 text-xs font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
                      >
                        <Sliders className="h-3.5 w-3.5" /> 升降配
                      </button>
                    )}

                    {inst.lifecycle_state === 'STOPPED' ? (
                      <button
                        disabled={busy}
                        onClick={() => doAction(inst.id, 'START', '开机')}
                        className="inline-flex items-center gap-1 rounded-lg border border-emerald-700 bg-emerald-950/60 px-2.5 py-1.5 text-xs text-emerald-300 hover:bg-emerald-900/60"
                      >
                        <Play className="h-3.5 w-3.5" /> 开机
                      </button>
                    ) : (
                      <button
                        disabled={busy}
                        onClick={() => doAction(inst.id, 'SOFTSTOP', '关机')}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                      >
                        <Square className="h-3.5 w-3.5" /> 关机
                      </button>
                    )}

                    <button
                      disabled={busy}
                      onClick={() => doAction(inst.id, 'SOFTRESET', '重启')}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-xs text-slate-300 hover:bg-slate-700"
                    >
                      <Power className="h-3.5 w-3.5" /> 重启
                    </button>

                    <button
                      disabled={busy}
                      onClick={() => doTerminate(inst)}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-800/70 bg-rose-950/50 px-2.5 py-1.5 text-xs text-rose-300 hover:bg-rose-900/60"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> 删除
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {resizeTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-700 bg-slate-900 p-6 shadow-2xl">
            <h3 className="text-lg font-semibold text-white">在线升降配：{resizeTarget.display_name}</h3>
            <p className="mt-1 text-xs text-slate-400">
              调整 Flex 机型 OCPU 与内存（Always Free 免费上限为 4 OCPU / 24 GB）。修改后会短暂重启生效。
            </p>
            <div className="mt-4 space-y-4">
              <div>
                <label className="text-xs text-slate-300">OCPU 核数 ({ocpus}C)</label>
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
                  className="mt-1 w-full accent-indigo-500"
                />
              </div>
              <div>
                <label className="text-xs text-slate-300">内存大小 (GB)</label>
                <input
                  type="number"
                  min={1}
                  max={64}
                  value={mem}
                  onChange={(e) => setMem(Number(e.target.value))}
                  className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
                />
              </div>
            </div>
            <div className="mt-6 flex justify-end gap-2">
              <button
                onClick={() => setResizeTarget(null)}
                className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 hover:bg-slate-800"
              >
                取消
              </button>
              <button
                onClick={doResize}
                className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500"
              >
                确认变配
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
