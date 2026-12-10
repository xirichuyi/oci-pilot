import { useEffect, useState } from 'react'
import { Play, Rocket, Square, Terminal } from 'lucide-react'
import { api, GrabJobView } from '../api'

interface Props {
  accountId: string | null
  onToast: (msg: string, isErr?: boolean) => void
}

const PRESETS = [
  { label: 'ARM 1C6G', shape: 'VM.Standard.A1.Flex', ocpus: 1, mem: 6 },
  { label: 'ARM 2C12G', shape: 'VM.Standard.A1.Flex', ocpus: 2, mem: 12 },
  { label: 'ARM 4C24G (满配)', shape: 'VM.Standard.A1.Flex', ocpus: 4, mem: 24 },
  { label: 'AMD 1C1G (Micro)', shape: 'VM.Standard.E2.1.Micro', ocpus: 1, mem: 1 },
]

export function GrabberTab({ accountId, onToast }: Props) {
  const [jobs, setJobs] = useState<GrabJobView[]>([])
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
    const timer = setInterval(refreshJobs, 4000)
    return () => clearInterval(timer)
  }, [])

  const startGrab = async () => {
    if (!accountId) return onToast('请先选择一个账号', true)
    setStarting(true)
    try {
      await api.startGrabJob({
        account_id: accountId,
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
      onToast('抢机任务已启动！')
      refreshJobs()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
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
      onToast(e instanceof Error ? e.message : String(e), true)
    }
  }

  return (
    <div className="space-y-6">
      <section className="srf-card srf-pad srf-reveal space-y-5" style={{ '--i': 1 } as React.CSSProperties}>
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">自动抢机引擎</h2>
            <p className="srf-csub">自动轮询全部可用域（AD），智能防 429 退避，抢到后自动获取公网 IP 并推送通知</p>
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
          <button onClick={startGrab} disabled={starting || !accountId} className="srf-btn srf-btn-primary">
            {starting ? <Play className="h-4 w-4 animate-pulse" /> : <Rocket className="h-4 w-4" />}
            启动后台抢机
          </button>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--srf-ink-3)' }}>
          抢机任务列表（每 4 秒自动刷新）
        </h3>
        {jobs.length === 0 ? (
          <div className="srf-card srf-pad text-center text-sm" style={{ color: 'var(--srf-ink-3)' }}>
            暂无运行中的面板抢机任务
          </div>
        ) : (
          jobs.map((job) => (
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
                </div>
                {job.status === 'RUNNING' && (
                  <button onClick={() => stopJob(job.id)} className="srf-btn srf-btn-danger srf-btn-sm">
                    <Square className="h-3 w-3" /> 停止
                  </button>
                )}
              </div>
              {job.public_ip && (
                <div className="rounded-lg border px-3 py-2 text-xs" style={{ borderColor: 'var(--srf-good)', background: 'var(--srf-good-soft)', color: 'var(--srf-good)' }}>
                  抢机成功！公网 IP: <code className="font-mono font-bold">{job.public_ip}</code>
                </div>
              )}
              <div
                className="max-h-40 overflow-y-auto rounded-lg border p-3 font-mono text-xs space-y-1"
                style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-well)', color: 'var(--srf-ink-2)' }}
              >
                <div className="mb-1 flex items-center gap-1.5" style={{ color: 'var(--srf-ink-3)' }}>
                  <Terminal className="h-3.5 w-3.5" /> 实时日志
                </div>
                {job.logs.slice(-12).map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  )
}
