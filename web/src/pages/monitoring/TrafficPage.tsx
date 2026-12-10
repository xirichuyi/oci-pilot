import { useEffect, useMemo, useState } from 'react'
import { Gauge, RefreshCw, Save } from 'lucide-react'
import { api } from '../../api'
import { api2, EgressGuard, fmtBytes } from '../../api2'
import { useApp } from '../../app/store'
import { errMsg, useAsync } from '../../lib/hooks'
import { href } from '../../lib/router'
import { ErrorBanner, ErrorsBanner, Field, PageHeader, Section } from '../../ui/bits'
import { Select } from '../../ui/Select'
import { useToast } from '../../ui/toast'
import { instPath } from '../instances/actions'

const FREE_TB = 10
const GB = 1e9

export function TrafficPage() {
  const app = useApp()
  const toast = useToast()
  const fe = useAsync(() => api2.fleetEgress(), [])
  const fu = useAsync(() => api.fleetUsage(), [])
  const g = useAsync(() => api2.getEgressGuard(), [])
  const [guard, setGuard] = useState<EgressGuard | null>(null)
  const [accFilter, setAccFilter] = useState('ALL')
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (g.data) setGuard(g.data)
  }, [g.data])

  const scopedRows = useMemo(
    () => (fe.data ?? []).filter((a) => app.scopedIds.includes(a.account_id)),
    [fe.data, app.scopedIds],
  )
  const rows = useMemo(
    () => (accFilter === 'ALL' ? scopedRows : scopedRows.filter((a) => a.account_id === accFilter)),
    [scopedRows, accFilter],
  )
  const total = rows.reduce((s, a) => s + a.total_bytes, 0)
  const monthStart = rows.flatMap((a) => a.regions)[0]?.month_start
  const dirty = guard && g.data && JSON.stringify(guard) !== JSON.stringify(g.data)

  return (
    <>
      <PageHeader
        icon={Gauge}
        title="流量"
        description={`本月（${monthStart ? monthStart.slice(0, 10) : '月初'} 起，UTC）各账号的出站流量。Always Free 每账号每月 ${FREE_TB} TB 免费出站，超出按量计费；数据来自云监控，约有数小时延迟。`}
        actions={
          <>
            {scopedRows.length > 1 && (
              <Select className="select input-sm w-auto" value={accFilter} onChange={(e) => setAccFilter(e.target.value)} aria-label="按账号筛选">
                <option value="ALL">全部账号 ({scopedRows.length})</option>
                {scopedRows.map((a) => (
                  <option key={a.account_id} value={a.account_id}>
                    {a.account_name}
                  </option>
                ))}
              </Select>
            )}
            <button className="btn" onClick={() => fe.reload()} disabled={fe.loading}>
              <RefreshCw className={fe.loading ? 'animate-spin' : ''} /> 刷新
            </button>
          </>
        }
      />
      {fe.error && <ErrorBanner error={fe.error} onRetry={() => fe.reload()} />}
      <ErrorsBanner
        errors={rows.filter((a) => a.error).map((a) => ({ account_id: a.account_id, error: a.error! }))}
        label={app.accountName}
        onRetry={() => fe.reload()}
      />

      <div className="mb-4 grid gap-4 lg:grid-cols-[1fr_360px]">
        <Section title={`合计 ${fmtBytes(total)}`} pad={false}>
          {fe.loading && !fe.data ? (
            <div className="m-4 h-32 animate-pulse rounded bg-surface-3" />
          ) : rows.length === 0 ? (
            <p className="px-4 py-8 text-center text-ink-3">没有账号</p>
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>账号 / 实例</th>
                  <th className="text-right">本月出站</th>
                  <th className="w-[38%]">占免费额度</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((a) => {
                  const pct = (a.total_bytes / (FREE_TB * 1e12)) * 100
                  const items = a.regions.flatMap((r) => r.items.map((i) => ({ ...i, region: r.region }))).sort((x, y) => y.bytes - x.bytes)
                  return [
                    <tr key={a.account_id} className="bg-surface-2">
                      <td className="font-medium">
                        {a.account_name}
                        {a.error && <span className="block text-[12px] font-normal text-bad">{a.error}</span>}
                      </td>
                      <td className="text-right font-medium tabular-nums">{fmtBytes(a.total_bytes)}</td>
                      <td>
                        <div className="flex items-center gap-2">
                          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
                            <div className={`h-full rounded-full ${pct >= 90 ? 'bg-bad' : pct >= 70 ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${Math.min(100, Math.max(pct, pct > 0 ? 0.5 : 0))}%` }} />
                          </div>
                          <span className="w-14 text-right text-[12px] tabular-nums text-ink-2">{pct < 0.01 && pct > 0 ? '<0.01' : pct.toFixed(2)}%</span>
                        </div>
                      </td>
                    </tr>,
                    ...items.map((i) => (
                      <tr key={i.vnic_id}>
                        <td className="pl-8">
                          {i.instance_id ? (
                            <a className="link" href={href(instPath({ account_id: a.account_id, id: i.instance_id }))}>
                              {i.instance_name ?? i.instance_id.slice(-8)}
                            </a>
                          ) : (
                            <span className="text-ink-3">已删除的网卡 …{i.vnic_id.slice(-6)}</span>
                          )}
                          <span className="ml-2 text-[12px] text-ink-3">{i.region}</span>
                        </td>
                        <td className="text-right tabular-nums text-ink-2">{fmtBytes(i.bytes)}</td>
                        <td />
                      </tr>
                    )),
                  ]
                })}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="流量熔断">
          {g.error && <ErrorBanner error={g.error} onRetry={() => g.reload()} />}
          {guard && (
            <div className="space-y-3">
              <label className="flex items-center gap-2 text-[13px] font-medium">
                <input type="checkbox" checked={guard.enabled} onChange={(e) => setGuard({ ...guard, enabled: e.target.checked })} /> 启用（每小时检查一次）
              </label>
              <Field label="账号月出站超过 (GB) 时告警" hint="10 TB ≈ 10000 GB；留些余量，监控数据有延迟">
                <input type="number" className="input" min={0} value={guard.account_threshold_gb} onChange={(e) => setGuard({ ...guard, account_threshold_gb: Number(e.target.value) })} />
              </Field>
              <Field label="单个实例超过 (GB) 时告警" hint="0 = 不检查单个实例">
                <input type="number" className="input" min={0} value={guard.instance_threshold_gb} onChange={(e) => setGuard({ ...guard, instance_threshold_gb: Number(e.target.value) })} />
              </Field>
              <label className="flex items-start gap-2 text-[13px]">
                <input type="checkbox" className="mt-0.5" checked={guard.stop_instances} onChange={(e) => setGuard({ ...guard, stop_instances: e.target.checked })} />
                <span>
                  超限后自动关机
                  <span className="block text-[12px] text-ink-3">账号超限时关闭该账号下有出站流量的实例；实例超限时只关闭该实例。关机会被标记为手动操作，保活不会再把它拉起。</span>
                </span>
              </label>
              <p className="text-[12px] text-ink-3">告警走「设置 › 通知」中的渠道，每个账号 / 实例每月只提醒一次；也可在「自动化 › 工作流」里用「流量超限」触发器做更多动作。</p>
              <button
                className="btn btn-primary"
                disabled={!dirty || saving}
                onClick={async () => {
                  setSaving(true)
                  try {
                    await api2.putEgressGuard(guard)
                    toast('已保存')
                    g.reload(true)
                  } catch (e) {
                    toast(errMsg(e), { isErr: true })
                  } finally {
                    setSaving(false)
                  }
                }}
              >
                <Save /> 保存
              </button>
              {guard.account_threshold_gb * GB > FREE_TB * 1e12 && <p className="text-[12px] text-warn">阈值高于 10 TB 免费额度，触发前可能已经产生费用。</p>}
            </div>
          )}
        </Section>
      </div>

      {fu.data && fu.data.length > 0 && (() => {
        const scopedUsage = fu.data.filter((u) => app.scopedIds.includes(u.account_id) && (accFilter === 'ALL' || u.account_id === accFilter))
        if (!scopedUsage.length) return null
        const totalCost = scopedUsage.reduce((s, u) => s + (u.error ? 0 : u.total_cost), 0)
        return (
          <Section
            title={`本月账单费用（合计 ${totalCost.toFixed(2)} ${scopedUsage[0]?.currency || 'USD'}）`}
            actions={
              <button className="btn btn-sm" onClick={() => fu.reload()} disabled={fu.loading}>
                <RefreshCw className={fu.loading ? 'animate-spin' : ''} /> 刷新费用
              </button>
            }
            pad={false}
          >
            <table className="tbl">
              <thead>
                <tr>
                  <th>账号</th>
                  <th>服务明细</th>
                  <th className="text-right">本月费用</th>
                </tr>
              </thead>
              <tbody>
                {scopedUsage.map((u) => (
                  <tr key={u.account_id}>
                    <td className="font-medium">{u.account_name}</td>
                    <td className="text-[12px] text-ink-3">
                      {u.error ? (
                        <span className="text-bad">{u.error.slice(0, 80)}</span>
                      ) : u.items.length > 0 ? (
                        u.items.map((it) => `${it.service} ${it.cost.toFixed(2)}`).join(' · ')
                      ) : (
                        '无计费项'
                      )}
                    </td>
                    <td className={`text-right font-medium tabular-nums ${u.total_cost > 0 ? 'text-warn' : 'text-good'}`}>
                      {u.error ? '—' : `${u.total_cost.toFixed(2)} ${u.currency}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Section>
        )
      })()}
    </>
  )
}
