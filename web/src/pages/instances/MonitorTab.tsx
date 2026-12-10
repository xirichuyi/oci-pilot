import { useState } from 'react'
import { Activity, AlertTriangle, CheckCircle2, HelpCircle, RefreshCw } from 'lucide-react'
import { FleetInstance } from '../../api'
import { api2, fmtBytes } from '../../api2'
import { errMsg, useAsync } from '../../lib/hooks'
import { ErrorBanner } from '../../ui/bits'
import { LineChart } from '../../ui/LineChart'
import { useToast } from '../../ui/toast'

const RANGES = [
  ['1h', '1 小时'],
  ['6h', '6 小时'],
  ['24h', '24 小时'],
  ['7d', '7 天'],
  ['30d', '30 天'],
] as const

const pct = (v: number) => `${v.toFixed(v >= 10 ? 0 : 1)}%`
const rate = (v: number) => `${fmtBytes(v)}/s`

export function MonitorTab({ inst }: { inst: FleetInstance }) {
  const toast = useToast()
  const [range, setRange] = useState('24h')
  const m = useAsync(() => api2.metrics(inst.account_id, inst.id, inst.region, range, inst.vnic_id), [inst.id, range])
  const idle = useAsync(() => api2.idleCheck(inst.account_id, inst.id, inst.region, inst.shape), [inst.id])
  const [enabling, setEnabling] = useState(false)
  const d = m.data
  const perSec = (pts: [number, number][]) => pts.map(([t, v]) => [t, v / (d?.interval_sec || 60)] as [number, number])
  const agentEmpty = d && !d.cpu.length

  const IdleIcon = idle.data?.verdict === 'IDLE' ? AlertTriangle : idle.data?.verdict === 'OK' ? CheckCircle2 : HelpCircle
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <div className="seg">
          {RANGES.map(([id, l]) => (
            <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)}>
              {l}
            </button>
          ))}
        </div>
        <button className="btn btn-sm" onClick={() => (m.reload(), idle.reload())} disabled={m.loading}>
          <RefreshCw className={m.loading ? 'animate-spin' : ''} /> 刷新
        </button>
        <span className="text-[12px] text-ink-3">数据来自云监控，约有 1–5 分钟延迟</span>
      </div>

      {m.error && <ErrorBanner error={m.error} onRetry={() => m.reload()} />}

      <div
        className={`flex items-start gap-3 rounded-lg border px-4 py-3 ${
          idle.data?.verdict === 'IDLE' ? 'border-warn/40 bg-warn-soft' : 'border-line bg-surface'
        }`}
      >
        <IdleIcon className={`mt-0.5 h-4 w-4 flex-none ${idle.data?.verdict === 'IDLE' ? 'text-warn' : idle.data?.verdict === 'OK' ? 'text-good' : 'text-ink-3'}`} />
        <div className="text-[13px]">
          <div className="font-semibold">
            闲置回收检测：{idle.loading ? '检测中…' : idle.data?.verdict === 'IDLE' ? '有被回收的风险' : idle.data?.verdict === 'OK' ? '正常' : '无法判断'}
          </div>
          <div className="text-ink-2">{idle.data?.note ?? (idle.error ? errMsg(idle.error) : '')}</div>
          <div className="mt-0.5 text-[12px] text-ink-3">
            Always Free 实例在 7 天内 CPU（95 百分位）低于 20%{inst.shape.includes('A1') ? '、且内存低于 20%' : ''} 时可能被云厂商回收。按量付费账号不受此限制。
          </div>
        </div>
      </div>

      {agentEmpty && d?.agent_note && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface-2 px-4 py-3 text-[13px]">
          <Activity className="h-4 w-4 flex-none text-ink-3" />
          <span className="min-w-0 flex-1 text-ink-2">{d.agent_note}</span>
          {d.agent_note.includes('一键开启') && (
            <button
              className="btn btn-sm"
              disabled={enabling}
              onClick={async () => {
                setEnabling(true)
                try {
                  await api2.enableMonitoring(inst.account_id, inst.id, inst.region)
                  toast('已开启监控插件，几分钟后开始有数据')
                } catch (e) {
                  toast(errMsg(e), { isErr: true })
                } finally {
                  setEnabling(false)
                }
              }}
            >
              开启监控插件
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <LineChart
          title="CPU 使用率"
          series={[{ name: 'CPU', color: 'var(--series-1)', points: d?.cpu ?? [] }]}
          format={pct}
          yMax={100}
          intervalSec={d?.interval_sec ?? 300}
          empty={m.loading ? '加载中…' : '没有 CPU 数据'}
        />
        <LineChart
          title="内存使用率"
          series={[{ name: '内存', color: 'var(--series-1)', points: d?.memory ?? [] }]}
          format={pct}
          yMax={100}
          intervalSec={d?.interval_sec ?? 300}
          empty={m.loading ? '加载中…' : '没有内存数据'}
        />
        <LineChart
          title="网络吞吐"
          series={[
            { name: '入站', color: 'var(--series-1)', points: perSec(d?.net_in ?? []) },
            { name: '出站', color: 'var(--series-2)', points: perSec(d?.net_out ?? []) },
          ]}
          format={rate}
          intervalSec={d?.interval_sec ?? 300}
          empty={m.loading ? '加载中…' : '没有网络数据'}
        />
        <LineChart
          title="磁盘吞吐"
          series={[
            { name: '读', color: 'var(--series-1)', points: d?.disk_read ?? [] },
            { name: '写', color: 'var(--series-2)', points: d?.disk_write ?? [] },
          ]}
          format={rate}
          intervalSec={d?.interval_sec ?? 300}
          empty={m.loading ? '加载中…' : '没有磁盘数据'}
        />
      </div>
      {d && (d.net_in.length > 0 || d.net_out.length > 0) && (
        <p className="text-[12px] text-ink-3">
          所选时段合计：入站 {fmtBytes(d.net_in.reduce((a, p) => a + p[1], 0))}，出站 {fmtBytes(d.net_out.reduce((a, p) => a + p[1], 0))}。
        </p>
      )}
    </div>
  )
}
