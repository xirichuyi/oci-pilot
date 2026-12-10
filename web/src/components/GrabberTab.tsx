import { Fragment, useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Clock, Play, Rocket, RotateCcw, Square, Trash2 } from 'lucide-react'
import { AccountSummary, api, GrabJobView } from '../api'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface Props {
  accounts: AccountSummary[]
  selectedAccountId: string
  onToast: (msg: string, opts?: ToastOpts) => void
}

const PRESETS = [
  { label: 'ARM 1C6G', shape: 'VM.Standard.A1.Flex', ocpus: 1, mem: 6 },
  { label: 'ARM 2C12G', shape: 'VM.Standard.A1.Flex', ocpus: 2, mem: 12 },
  { label: 'ARM 4C24G', shape: 'VM.Standard.A1.Flex', ocpus: 4, mem: 24 },
  { label: 'AMD 1C1G', shape: 'VM.Standard.E2.1.Micro', ocpus: 1, mem: 1 },
]

function RetryCountdown({ nextRetryAt, now }: { nextRetryAt?: string | null; now: number }) {
  if (!nextRetryAt) return <span style={{ color: 'var(--srf-ink-3)' }}>—</span>
  const diff = Math.max(0, Math.ceil((new Date(nextRetryAt).getTime() - now) / 1000))
  return (
    <span className="inline-flex items-center gap-1 font-mono text-xs" style={{ color: 'var(--srf-ink-2)' }}>
      <Clock className="h-3 w-3" />
      {diff > 0 ? `${diff}s` : '请求中'}
    </span>
  )
}

export function GrabberTab({ accounts, selectedAccountId, onToast }: Props) {
  const [jobs, setJobs] = useState<GrabJobView[]>([])
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [now, setNow] = useState(() => Date.now())

  const [targetIds, setTargetIds] = useState<string[]>([])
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

  useEffect(() => {
    if (selectedAccountId !== 'ALL') {
      setTargetIds([selectedAccountId])
    } else if (targetIds.length === 0 && accounts.length > 0) {
      setTargetIds(accounts.map((a) => a.id))
    }
  }, [selectedAccountId, accounts.length])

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

  const toggleTarget = (id: string) => {
    setTargetIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
  }

  const startBatchGrab = async () => {
    if (targetIds.length === 0) return onToast('请至少选择一个目标账号', { isErr: true })
    setStarting(true)
    try {
      const res = await api.fleetBatchGrab({
        account_ids: targetIds,
        display_name: displayName,
        shape,
        ocpus,
        memory_in_gbs: mem,
        boot_volume_gb: disk,
        interval_sec: interval,
        os_filter: osFilter,
        ssh_public_key: sshKey || undefined,
        cloud_init_script: cloudInit || undefined,
      })
      onToast(
        `批量抢机已启动：成功 ${res.started.length} 个账号${res.failed.length ? `，失败 ${res.failed.length} 个` : ''}`,
      )
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setStarting(false)
    }
  }

  const restartOne = async (job: GrabJobView) => {
    try {
      await api.startGrabJob({
        account_id: job.account_id,
        display_name: job.display_name,
        shape: job.shape,
        ocpus: job.ocpus,
        memory_in_gbs: job.memory_in_gbs,
        boot_volume_gb: job.boot_volume_gb,
        interval_sec: job.interval_sec,
        os_filter: osFilter,
      })
      onToast(`已重跑 ${job.account_name} 的抢机任务`)
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }

  const stopJob = async (id: string) => {
    try {
      await api.stopGrabJob(id)
      onToast('任务已停止')
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }

  const deleteJob = async (id: string) => {
    try {
      await api.deleteGrabJob(id)
      onToast('已清除记录')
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
            <h2 className="srf-ctitle">批量抢机引擎</h2>
            <p className="srf-csub">支持一次勾选十几个账号并发开抢，自动轮询全 AD、防 429 退避、抢到即推送</p>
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

        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
              目标账号（已选 {targetIds.length} / {accounts.length}）
            </label>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setTargetIds(accounts.map((a) => a.id))}
                className="text-xs hover:underline"
                style={{ color: 'var(--srf-accent)' }}
              >
                全选
              </button>
              <button
                type="button"
                onClick={() => setTargetIds([])}
                className="text-xs hover:underline"
                style={{ color: 'var(--srf-ink-3)' }}
              >
                清空
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {accounts.map((a) => {
              const on = targetIds.includes(a.id)
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => toggleTarget(a.id)}
                  className={`srf-btn srf-btn-sm ${on ? 'srf-btn-primary' : ''}`}
                >
                  {a.tenancy_name || a.name} ({a.region})
                </button>
              )
            })}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-4 md:grid-cols-6">
          <div className="col-span-2">
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>实例名称</label>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>OCPU</label>
            <input type="number" min={1} max={4} value={ocpus} onChange={(e) => setOcpus(Number(e.target.value))} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>内存 (GB)</label>
            <input type="number" min={1} max={24} value={mem} onChange={(e) => setMem(Number(e.target.value))} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>硬盘 (GB)</label>
            <input type="number" min={50} max={200} value={disk} onChange={(e) => setDisk(Number(e.target.value))} className="srf-input mt-1" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>间隔 (秒)</label>
            <input type="number" min={10} value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))} className="srf-input mt-1" />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>系统镜像</label>
            <select value={osFilter} onChange={(e) => setOsFilter(e.target.value)} className="srf-select mt-1">
              <option value="Canonical Ubuntu">Canonical Ubuntu</option>
              <option value="Oracle Linux">Oracle Linux</option>
              <option value="Rocky Linux">Rocky Linux</option>
            </select>
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>SSH 公钥（留空用账号默认）</label>
            <input value={sshKey} onChange={(e) => setSshKey(e.target.value)} placeholder="ssh-ed25519 AAAA..." className="srf-input mt-1 font-mono text-xs" />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>Cloud-init 开机脚本（可选）</label>
            <input value={cloudInit} onChange={(e) => setCloudInit(e.target.value)} placeholder="#!/bin/bash ..." className="srf-input mt-1 font-mono text-xs" />
          </div>
        </div>

        <div className="flex justify-end">
          <button onClick={startBatchGrab} disabled={starting || targetIds.length === 0} className="srf-btn srf-btn-primary">
            {starting ? <Play className="h-4 w-4 animate-pulse" /> : <Rocket className="h-4 w-4" />}
            启动批量抢机 ({targetIds.length} 个账号)
          </button>
        </div>
      </section>

      <section className="srf-card overflow-hidden">
        <div className="srf-pad border-b" style={{ borderColor: 'var(--srf-line)' }}>
          <h3 className="srf-ctitle">抢机任务矩阵 ({jobs.length})</h3>
          <p className="srf-csub">高密度表格视图：点击任意行展开完整终端日志</p>
        </div>
        <div className="overflow-x-auto">
          {jobs.length === 0 ? (
            <div className="p-8 text-center text-sm" style={{ color: 'var(--srf-ink-3)' }}>
              暂无面板抢机任务
            </div>
          ) : (
            <table className="srf-table">
              <thead>
                <tr>
                  <th style={{ width: 32 }} />
                  <th>账号 / 区域</th>
                  <th>规格</th>
                  <th>状态 / 次数</th>
                  <th>下次重试</th>
                  <th>最新状态</th>
                  <th style={{ textAlign: 'right' }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((job) => {
                  const open = Boolean(expanded[job.id])
                  return (
                    <Fragment key={job.id}>
                      <tr
                        className="cursor-pointer"
                        onClick={() => setExpanded((e) => ({ ...e, [job.id]: !e[job.id] }))}
                      >
                        <td>
                          {open ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                        </td>
                        <td>
                          <div className="font-semibold text-xs">{job.account_name}</div>
                          <div className="text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                            {job.region} · {job.display_name}
                          </div>
                        </td>
                        <td className="font-mono text-xs">
                          {job.ocpus}C / {job.memory_in_gbs}G
                        </td>
                        <td>
                          <span className={`srf-badge ${job.status === 'SUCCEEDED' ? 'good' : job.status === 'RUNNING' ? 'warn' : ''}`}>
                            <span className={`srf-dot ${job.status === 'SUCCEEDED' ? 'good' : job.status === 'RUNNING' ? 'warn' : ''}`} />
                            {job.status} · #{job.attempts}
                          </span>
                        </td>
                        <td>
                          {job.status === 'RUNNING' ? (
                            <RetryCountdown nextRetryAt={job.next_retry_at} now={now} />
                          ) : (
                            <span className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>—</span>
                          )}
                        </td>
                        <td className="max-w-xs truncate font-mono text-xs" style={{ color: 'var(--srf-ink-2)' }}>
                          {job.public_ip ? `🎉 IP: ${job.public_ip}` : job.last_error || job.logs[job.logs.length - 1] || '-'}
                        </td>
                        <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
                          <div className="flex justify-end gap-1.5">
                            {job.status === 'RUNNING' ? (
                              <button onClick={() => stopJob(job.id)} className="srf-btn srf-btn-danger srf-btn-sm">
                                <Square className="h-3 w-3" /> 停止
                              </button>
                            ) : (
                              <>
                                {job.status !== 'SUCCEEDED' && (
                                  <button onClick={() => restartOne(job)} className="srf-btn srf-btn-primary srf-btn-sm">
                                    <RotateCcw className="h-3 w-3" /> 重跑
                                  </button>
                                )}
                                <button onClick={() => deleteJob(job.id)} className="srf-btn srf-btn-sm">
                                  <Trash2 className="h-3 w-3" />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                      {open && (
                        <tr>
                          <td colSpan={7} style={{ background: 'var(--srf-well)', padding: '12px 20px' }}>
                            <div className="max-h-56 overflow-y-auto font-mono text-xs space-y-1" style={{ color: 'var(--srf-ink-2)' }}>
                              {job.logs.map((l, idx) => (
                                <div key={idx}>{l}</div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  )
}
