import { useEffect, useState } from 'react'
import { ChevronDown, ChevronUp, Clock, Play, Rocket, RotateCcw, Square, Terminal, Trash2 } from 'lucide-react'
import { api, GrabJobView } from '../api'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface Props {
  accountId: string | null
  onToast: (msg: string, opts?: ToastOpts) => void
}

const PRESETS = [
  { label: 'ARM 1C6G', shape: 'VM.Standard.A1.Flex', ocpus: 1, mem: 6 },
  { label: 'ARM 2C12G', shape: 'VM.Standard.A1.Flex', ocpus: 2, mem: 12 },
  { label: 'ARM 4C24G (满配)', shape: 'VM.Standard.A1.Flex', ocpus: 4, mem: 24 },
  { label: 'AMD 1C1G (Micro)', shape: 'VM.Standard.E2.1.Micro', ocpus: 1, mem: 1 },
]

function RetryCountdown({ nextRetryAt, now }: { nextRetryAt?: string | null; now: number }) {
  if (!nextRetryAt) return null
  const diff = Math.max(0, Math.ceil((new Date(nextRetryAt).getTime() - now) / 1000))
  return (
    <span className="inline-flex items-center gap-1 text-xs font-mono" style={{ color: 'var(--srf-ink-3)' }}>
      <Clock className="h-3 w-3" />
      {diff > 0 ? `${diff}s 后重试` : '请求中...'}
    </span>
  )
}

export function GrabberTab({ accountId, onToast }: Props) {
  const [jobs, setJobs] = useState<GrabJobView[]>([])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [now, setNow] = useState(() => Date.now())

  const [displayName, setDisplayName] = useState('oci-arm-2c12g')
  const [shape, setShape] = useState('VM.Standard.A1.Flex')
  const [ocpus, setOcpus] = useState(2)
  const [mem, setMem] = useState(12)
  const [disk, setDisk] = useState(50)
  const [interval, setIntervalSec] = useState(40)
  const [osFilter, setOsFilter] = useState('Canonical Ubuntu')
  const [sshKey, setSshKey] = useState('')
  const [cloudInit, setCloudInit] = useState('')
  const [starting, setStarting] = useState(false)

  const refreshJobs = async () => {
    try {
      setJobs(await api.listGrabJobs())
    } catch {}
  }

  useEffect(() => {
    refreshJobs()
    const poll = setInterval(refreshJobs, 4000)
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => {
      clearInterval(poll)
      clearInterval(tick)
    }
  }, [])

  const startGrab = async (override?: Partial<GrabJobView>) => {
    const targetAccount = override?.account_id || accountId
    if (!targetAccount) return onToast('请先选择一个账号', { isErr: true })
    setStarting(true)
    try {
      await api.startGrabJob({
        account_id: targetAccount,
        display_name: override?.display_name ?? displayName,
        shape: override?.shape ?? shape,
        ocpus: override?.ocpus ?? ocpus,
        memory_in_gbs: override?.memory_in_gbs ?? mem,
        boot_volume_gb: override?.boot_volume_gb ?? disk,
        interval_sec: override?.interval_sec ?? interval,
        os_filter: osFilter,
        ssh_public_key: sshKey || undefined,
        cloud_init_script: cloudInit || undefined,
      })
      onToast('抢机任务已启动，已自动持久化保存')
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setStarting(false)
    }
  }

  const stopJob = async (id: string) => {
    try {
      await api.stopGrabJob(id)
      onToast('抢机任务已停止')
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }

  const deleteJob = async (id: string) => {
    try {
      await api.deleteGrabJob(id)
      onToast('已清除该任务记录')
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }

  return (
    <div className="space-y-6">
      <section className="srf-card srf-pad srf-reveal space-y-5" style={{ '--i': 1 } as React.CSSProperties}>
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">自动抢机引擎</h2>
            <p className="srf-csub">自动轮询全部可用域（AD），智能防 429 退避，任务自动持久化，抢到后推送通知</p>
          </div>
          <div role="group" className="srf-seg">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                aria-pressed={shape === p.shape && ocpus === p.ocpus && mem === p.mem}
                onClick={() => {
                  setShape(p.shape)
                  setOcpus(p.ocpus)
                  setMem(p.mem)
                  setDisplayName(`oci-${p.ocpus}c${p.mem}g`)
                }}
              >
                {p.label}
              </button>
            ))}
          </div>
        </header>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>实例名称</label>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>系统镜像</label>
            <select value={osFilter} onChange={(e) => setOsFilter(e.target.value)} className="srf-select mt-1">
              <option value="Canonical Ubuntu">Canonical Ubuntu (推荐)</option>
              <option value="Oracle Linux">Oracle Linux</option>
              <option value="Rocky Linux">Rocky Linux</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>重试间隔 (秒，建议 ≥ 35)</label>
            <input type="number" min={10} value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>OCPU 核数</label>
            <input type="number" min={1} max={4} value={ocpus} onChange={(e) => setOcpus(Number(e.target.value))} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>内存 (GB)</label>
            <input type="number" min={1} max={24} value={mem} onChange={(e) => setMem(Number(e.target.value))} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>引导卷容量 (GB)</label>
            <input type="number" min={50} max={200} value={disk} onChange={(e) => setDisk(Number(e.target.value))} className="srf-input mt-1" />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>SSH 公钥（留空则使用账号默认公钥）</label>
            <input value={sshKey} onChange={(e) => setSshKey(e.target.value)} placeholder="ssh-ed25519 AAAA..." className="srf-input mt-1 font-mono text-xs" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>Cloud-init 开机脚本（可选）</label>
            <input value={cloudInit} onChange={(e) => setCloudInit(e.target.value)} placeholder="#!/bin/bash ..." className="srf-input mt-1 font-mono text-xs" />
          </div>
        </div>

        <div className="flex justify-end">
          <button onClick={() => startGrab()} disabled={starting || !accountId} className="srf-btn srf-btn-primary">
            {starting ? <Play className="h-4 w-4 animate-pulse" /> : <Rocket className="h-4 w-4" />}
            启动后台抢机
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--srf-ink-3)' }}>
          抢机任务列表（每 4 秒同步 · 实时倒计时）
        </h3>
        {jobs.length === 0 ? (
          <div className="srf-card srf-pad text-center text-sm" style={{ color: 'var(--srf-ink-3)' }}>
            暂无面板抢机任务
          </div>
        ) : (
          jobs.map((job) => {
            const isExpanded = Boolean(expanded[job.id])
            const visibleLogs = isExpanded ? job.logs : job.logs.slice(-5)
            return (
              <div key={job.id} className="srf-card srf-pad space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <span className="font-semibold">{job.display_name}</span>
                    <span className="srf-badge">{job.account_name} · {job.region}</span>
                    <span className="font-mono text-xs" style={{ color: 'var(--srf-accent)' }}>
                      {job.shape} ({job.ocpus}C/{job.memory_in_gbs}G)
                    </span>
                    <span className={`srf-badge ${job.status === 'SUCCEEDED' ? 'good' : job.status === 'RUNNING' ? 'warn' : ''}`}>
                      <span className={`srf-dot ${job.status === 'SUCCEEDED' ? 'good' : job.status === 'RUNNING' ? 'warn' : ''}`} />
                      {job.status} · 第 {job.attempts} 次
                    </span>
                    {job.status === 'RUNNING' && <RetryCountdown nextRetryAt={job.next_retry_at} now={now} />}
                  </div>

                  <div className="flex items-center gap-1.5">
                    {job.status === 'RUNNING' ? (
                      <button onClick={() => stopJob(job.id)} className="srf-btn srf-btn-danger srf-btn-sm">
                        <Square className="h-3 w-3" /> 停止
                      </button>
                    ) : (
                      <>
                        {job.status !== 'SUCCEEDED' && (
                          <button onClick={() => startGrab(job)} className="srf-btn srf-btn-primary srf-btn-sm">
                            <RotateCcw className="h-3 w-3" /> 一键重跑
                          </button>
                        )}
                        <button onClick={() => deleteJob(job.id)} className="srf-btn srf-btn-sm">
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {job.public_ip && (
                  <div
                    className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
                    style={{ borderColor: 'var(--srf-good)', background: 'var(--srf-good-soft)', color: 'var(--srf-good)' }}
                  >
                    <span>
                      抢机成功！公网 IP: <code className="font-mono font-bold">{job.public_ip}</code>
                    </span>
                    <button
                      onClick={() => {
                        navigator.clipboard.writeText(`ssh ubuntu@${job.public_ip}`)
                        onToast(`已复制: ssh ubuntu@${job.public_ip}`)
                      }}
                      className="srf-btn srf-btn-sm"
                    >
                      复制 SSH
                    </button>
                  </div>
                )}

                <div
                  className="rounded-lg border p-3 font-mono text-xs"
                  style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-well)', color: 'var(--srf-ink-2)' }}
                >
                  <div className="mb-1.5 flex items-center justify-between" style={{ color: 'var(--srf-ink-3)' }}>
                    <span className="flex items-center gap-1.5">
                      <Terminal className="h-3.5 w-3.5" /> 实时日志 ({job.logs.length} 条)
                    </span>
                    {job.logs.length > 5 && (
                      <button
                        type="button"
                        onClick={() => setExpanded((e) => ({ ...e, [job.id]: !e[job.id] }))}
                        className="inline-flex items-center gap-1 text-[11px] hover:underline"
                      >
                        {isExpanded ? (
                          <>收起 <ChevronUp className="h-3 w-3" /></>
                        ) : (
                          <>展开全部 <ChevronDown className="h-3 w-3" /></>
                        )}
                      </button>
                    )}
                  </div>
                  <div className={`space-y-1 overflow-y-auto ${isExpanded ? 'max-h-72' : 'max-h-32'}`}>
                    {visibleLogs.map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                </div>
              </div>
            )
          })
        )}
      </section>
    </div>
  )
}
