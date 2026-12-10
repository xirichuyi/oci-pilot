import { useState } from 'react'
import { Activity, AlertTriangle, CheckCircle2, Cpu, HardDrive, RefreshCw, Server, XCircle } from 'lucide-react'
import { api, FreeTierAudit, HealthReport } from '../api'

interface Props {
  accountId: string | null
  audit: FreeTierAudit | null
  loadingAudit: boolean
  onRefreshAudit: () => void
  onToast: (msg: string, isErr?: boolean) => void
}

function Meter({ label, used, limit, unit }: { label: string; used: number; limit: number; unit: string }) {
  const pct = Math.min(100, Math.round((used / Math.max(limit, 1)) * 100))
  const warn = pct >= 90
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <div className="flex items-center justify-between text-sm">
        <span className="text-slate-400">{label}</span>
        <span className={`font-mono font-semibold ${warn ? 'text-amber-400' : 'text-emerald-400'}`}>
          {used} / {limit} {unit}
        </span>
      </div>
      <div className="mt-3 h-2 w-full overflow-hidden rounded-full bg-slate-800">
        <div
          className={`h-full rounded-full transition-all ${warn ? 'bg-amber-500' : 'bg-indigo-500'}`}
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  )
}

export function OverviewTab({ accountId, audit, loadingAudit, onRefreshAudit, onToast }: Props) {
  const [reports, setReports] = useState<HealthReport[]>([])
  const [probing, setProbing] = useState(false)

  const runHealthAll = async () => {
    setProbing(true)
    try {
      const res = await api.healthAll()
      setReports(res)
      onToast(`已完成 ${res.length} 个账号探活`)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setProbing(false)
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold text-white">总览与账号探活</h2>
          <p className="text-sm text-slate-400">查看 Always Free 永久免费额度消耗，批量检测账号与 API 存活状态</p>
        </div>
        <div className="flex gap-2">
          {accountId && (
            <button
              onClick={onRefreshAudit}
              disabled={loadingAudit}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-800 px-3.5 py-2 text-sm font-medium text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              <RefreshCw className={`h-4 w-4 ${loadingAudit ? 'animate-spin' : ''}`} />
              刷新额度
            </button>
          )}
          <button
            onClick={runHealthAll}
            disabled={probing}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            <Activity className={`h-4 w-4 ${probing ? 'animate-pulse' : ''}`} />
            {probing ? '探活中...' : '一键全账号探活'}
          </button>
        </div>
      </div>

      {audit ? (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-4">
            <Meter label="ARM OCPU (A1.Flex)" used={audit.arm_ocpus_used} limit={audit.arm_ocpus_limit} unit="核" />
            <Meter label="ARM 内存 (A1.Flex)" used={audit.arm_memory_gb_used} limit={audit.arm_memory_gb_limit} unit="GB" />
            <Meter label="AMD 免费机型 (E2.Micro)" used={audit.amd_micro_used} limit={audit.amd_micro_limit} unit="台" />
            <Meter label="引导卷总容量" used={audit.boot_volume_gb_used} limit={audit.boot_volume_gb_limit} unit="GB" />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <Server className="h-8 w-8 text-indigo-400" />
              <div>
                <div className="text-xs text-slate-400">实例总数 / 运行中</div>
                <div className="text-lg font-semibold text-white">
                  {audit.total_instances} / <span className="text-emerald-400">{audit.running_instances}</span>
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <Cpu className="h-8 w-8 text-sky-400" />
              <div>
                <div className="text-xs text-slate-400">剩余免费 ARM 额度</div>
                <div className="text-lg font-semibold text-white">
                  {Math.max(0, audit.arm_ocpus_limit - audit.arm_ocpus_used)}C /{' '}
                  {Math.max(0, audit.arm_memory_gb_limit - audit.arm_memory_gb_used)}G
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-4">
              <HardDrive className={`h-8 w-8 ${audit.orphaned_volumes_count > 0 ? 'text-amber-400' : 'text-emerald-400'}`} />
              <div>
                <div className="text-xs text-slate-400">未挂载孤立引导卷</div>
                <div className="text-lg font-semibold text-white">
                  {audit.orphaned_volumes_count}{' '}
                  <span className="text-xs font-normal text-slate-400">
                    {audit.orphaned_volumes_count > 0 ? '（建议去存储页清理）' : '（无冗余）'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-dashed border-slate-800 p-8 text-center text-sm text-slate-400">
          {accountId ? '点击「刷新额度」加载当前账号免费资源使用情况' : '请先在「账号与通知」页面导入至少一个甲骨文账号'}
        </div>
      )}

      {reports.length > 0 && (
        <div className="space-y-3">
          <h3 className="text-sm font-medium text-slate-300">多账号探活结果</h3>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {reports.map((r) => (
              <div
                key={r.account_id}
                className="flex items-start justify-between rounded-xl border border-slate-800 bg-slate-900/80 p-4"
              >
                <div className="space-y-1">
                  <div className="flex items-center gap-2">
                    {r.status === 'ALIVE' ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                    ) : r.status === 'RATE_LIMITED' ? (
                      <AlertTriangle className="h-4 w-4 text-amber-400" />
                    ) : (
                      <XCircle className="h-4 w-4 text-rose-400" />
                    )}
                    <span className="font-medium text-white">{r.account_name}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">{r.region}</span>
                  </div>
                  <p className="text-xs text-slate-400">{r.message}</p>
                  {r.availability_domains.length > 0 && (
                    <p className="text-xs text-slate-500">可用域: {r.availability_domains.length} 个</p>
                  )}
                </div>
                <div className="text-right font-mono text-xs">
                  <div className={r.status === 'ALIVE' ? 'text-emerald-400' : 'text-rose-400'}>{r.status}</div>
                  <div className="text-slate-500">{r.latency_ms} ms</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
