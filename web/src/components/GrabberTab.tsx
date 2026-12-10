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
      <div>
        <h2 className="text-xl font-semibold text-white">自动抢机引擎</h2>
        <p className="text-sm text-slate-400">自动轮询全部可用域（AD），智能防 429 退避，抢到后自动获取公网 IP 并推送 Telegram</p>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-5 space-y-4">
        <div className="flex flex-wrap gap-2">
          {PRESETS.map((p) => (
            <button
              key={p.label}
              onClick={() => {
                setShape(p.shape)
                setOcpus(p.ocpus)
                setMem(p.mem)
                setDisplayName(`oci-${p.ocpus}c${p.mem}g`)
              }}
              className={`rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
                shape === p.shape && ocpus === p.ocpus && mem === p.mem
                  ? 'border-indigo-500 bg-indigo-600/20 text-indigo-300'
                  : 'border-slate-700 bg-slate-800/70 text-slate-300 hover:bg-slate-800'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="text-xs text-slate-400">实例名称</label>
            <input
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">系统镜像</label>
            <select
              value={osFilter}
              onChange={(e) => setOsFilter(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            >
              <option value="Canonical Ubuntu">Canonical Ubuntu (推荐)</option>
              <option value="Oracle Linux">Oracle Linux</option>
              <option value="Rocky Linux">Rocky Linux</option>
            </select>
          </div>
          <div>
            <label className="text-xs text-slate-400">重试间隔 (秒，建议 ≥ 35)</label>
            <input
              type="number"
              min={10}
              value={interval}
              onChange={(e) => setIntervalSec(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">OCPU 核数</label>
            <input
              type="number"
              min={1}
              max={4}
              value={ocpus}
              onChange={(e) => setOcpus(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">内存 (GB)</label>
            <input
              type="number"
              min={1}
              max={24}
              value={mem}
              onChange={(e) => setMem(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">引导卷容量 (GB)</label>
            <input
              type="number"
              min={50}
              max={200}
              value={disk}
              onChange={(e) => setDisk(Number(e.target.value))}
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="text-xs text-slate-400">SSH 公钥（留空则使用账号默认公钥）</label>
            <input
              value={sshKey}
              onChange={(e) => setSshKey(e.target.value)}
              placeholder="ssh-ed25519 AAAA..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">Cloud-init 开机脚本（可选）</label>
            <input
              value={cloudInit}
              onChange={(e) => setCloudInit(e.target.value)}
              placeholder="#!/bin/bash ..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
            />
          </div>
        </div>

        <div className="flex justify-end">
          <button
            onClick={startGrab}
            disabled={starting || !accountId}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            {starting ? <Play className="h-4 w-4 animate-pulse" /> : <Rocket className="h-4 w-4" />}
            启动后台抢机
          </button>
        </div>
      </div>

      <div className="space-y-3">
        <h3 className="text-sm font-medium text-slate-300">抢机任务列表（每 4 秒自动刷新）</h3>
        {jobs.length === 0 ? (
          <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-500">
            暂无抢机任务
          </div>
        ) : (
          jobs.map((job) => (
            <div key={job.id} className="rounded-xl border border-slate-800 bg-slate-900/80 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2.5">
                  <span className="font-semibold text-white">{job.display_name}</span>
                  <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">
                    {job.account_name} · {job.region}
                  </span>
                  <span className="font-mono text-xs text-indigo-300">
                    {job.shape} ({job.ocpus}C/{job.memory_in_gbs}G)
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${
                      job.status === 'SUCCEEDED'
                        ? 'bg-emerald-500/20 text-emerald-400'
                        : job.status === 'RUNNING'
                          ? 'bg-sky-500/20 text-sky-400'
                          : 'bg-slate-700 text-slate-300'
                    }`}
                  >
                    {job.status} · 第 {job.attempts} 次
                  </span>
                </div>
                {job.status === 'RUNNING' && (
                  <button
                    onClick={() => stopJob(job.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-800 bg-rose-950/60 px-3 py-1 text-xs text-rose-300 hover:bg-rose-900/60"
                  >
                    <Square className="h-3 w-3" /> 停止
                  </button>
                )}
              </div>
              {job.public_ip && (
                <div className="rounded-lg bg-emerald-950/50 border border-emerald-800 px-3 py-2 text-xs text-emerald-300">
                  🎉 抢机成功！公网 IP: <code className="font-mono font-bold">{job.public_ip}</code>
                </div>
              )}
              <div className="max-h-40 overflow-y-auto rounded-lg bg-slate-950 p-3 font-mono text-xs text-slate-400 space-y-1">
                <div className="flex items-center gap-1.5 text-slate-500 mb-1">
                  <Terminal className="h-3.5 w-3.5" /> 实时日志
                </div>
                {job.logs.slice(-12).map((line, i) => (
                  <div key={i}>{line}</div>
                ))}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  )
}
