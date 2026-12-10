import { useState } from 'react'
import { Gauge, RefreshCw, Search } from 'lucide-react'
import { api, LimitRow } from '../../api'
import { errMsg, useAsync } from '../../lib/hooks'
import { Route, setQuery } from '../../lib/router'
import { EmptyState, ErrorBanner, Meter, PageHeader, SearchInput, Section, Tabs } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { useToast } from '../../ui/toast'
import { AccountRegionPicker, useAccountRegion } from './AccountRegionPicker'

const SERVICES = [
  ['compute', '计算'],
  ['block-storage', '块存储'],
  ['vcn', '网络'],
  ['object-storage', '对象存储'],
  ['load-balancer', '负载均衡'],
  ['database', '数据库'],
] as const

const fmtNum = (n: number, name: string) => (name === 'storage-bytes' ? `${(n / 1024 ** 3).toFixed(n >= 1024 ** 3 ? 0 : 2)} GB` : Number.isInteger(n) ? String(n) : n.toFixed(2))

export function LimitsPage({ route }: { route: Route }) {
  const toast = useToast()
  const { accountId, account, regions, region } = useAccountRegion(route.query.get('acc'), route.query.get('region'))
  const tab = (route.query.get('tab') as 'key' | 'all') || 'key'
  const service = route.query.get('service') || 'compute'
  const q = route.query.get('q') ?? ''
  const [usage, setUsage] = useState<Record<string, { used: number; available: number } | 'loading'>>({})

  const key = useAsync(() => (accountId && tab === 'key' ? api.limits(accountId, region) : Promise.resolve(null)), [accountId, region, tab])
  const all = useAsync(() => (accountId && tab === 'all' ? api.limits(accountId, region, service) : Promise.resolve(null)), [accountId, region, tab, service])

  const rowKey = (r: LimitRow) => `${r.service}/${r.name}/${r.availability_domain ?? ''}`
  const loadUsage = async (r: LimitRow) => {
    const k = rowKey(r)
    setUsage((u) => ({ ...u, [k]: 'loading' }))
    try {
      const res = await api.limitUsage(accountId, r.service, r.name, region, r.availability_domain)
      setUsage((u) => ({ ...u, [k]: res }))
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      setUsage((u) => {
        const n = { ...u }
        delete n[k]
        return n
      })
    }
  }

  const allRows = (all.data ?? []).filter((r) => !q || r.name.includes(q.toLowerCase()))
  const columns: Column<LimitRow>[] = [
    { id: 'name', header: '限额名称', lock: true, sortValue: (r) => r.name, cell: (r) => <span className="mono text-[12px]">{r.name}</span> },
    { id: 'scope', header: '范围', cell: (r) => <span className="text-ink-2">{r.availability_domain ? r.availability_domain.replace(/^[^:]+:/, '') : r.scope}</span> },
    { id: 'limit', header: '上限', align: 'right', sortValue: (r) => r.limit, cell: (r) => <b>{fmtNum(r.limit, r.name)}</b> },
    {
      id: 'usage',
      header: '已用 / 可用',
      align: 'right',
      cell: (r) => {
        const u = usage[rowKey(r)]
        if (!u)
          return (
            <button className="link text-[12px]" onClick={() => loadUsage(r)}>
              查询用量
            </button>
          )
        if (u === 'loading') return <span className="text-ink-3">查询中…</span>
        return (
          <span className="mono">
            {fmtNum(u.used, r.name)} / {fmtNum(u.available, r.name)}
          </span>
        )
      },
    },
  ]

  return (
    <>
      <PageHeader
        icon={Gauge}
        title="服务限额"
        description={
          <>
            租户在每个区域的资源配额与当前用量。{account?.account_type === 'FREE' && '这是 Always Free 账号，付费规格的限额为 0。'}
          </>
        }
        actions={
          <>
            <AccountRegionPicker accountId={accountId} region={region} regions={regions} onChange={(p) => setQuery(p)} />
            <button className="btn" onClick={() => (tab === 'key' ? key.reload() : all.reload())} disabled={key.loading || all.loading}>
              <RefreshCw className={key.loading || all.loading ? 'animate-spin' : ''} /> 刷新
            </button>
          </>
        }
      />

      {!accountId ? (
        <EmptyState icon={Gauge} title="还没有账号" />
      ) : (
        <>
          <Tabs
            value={tab}
            onChange={(t) => setQuery({ tab: t === 'key' ? null : t })}
            tabs={[
              { id: 'key', label: '常用限额' },
              { id: 'all', label: '全部限额' },
            ]}
          />
          {tab === 'key' ? (
            <>
              {key.error && <ErrorBanner error={key.error} onRetry={() => key.reload()} />}
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
                {key.loading && !key.data
                  ? Array.from({ length: 6 }, (_, i) => <div key={i} className="card h-[92px] animate-pulse" />)
                  : (key.data ?? []).map((r) => (
                      <div key={rowKey(r)} className="card p-4">
                        <div className="mb-1 flex items-baseline justify-between gap-2">
                          <span className="truncate text-[13px] font-semibold">{r.label ?? r.name}</span>
                          <span className="mono flex-none text-[11px] text-ink-3">{r.name}</span>
                        </div>
                        {r.limit === 0 ? (
                          <p className="pt-2 text-[12px] text-ink-3">上限为 0（未开通）</p>
                        ) : r.used == null ? (
                          <p className="pt-2 text-[12px] text-ink-3">上限 {fmtNum(r.limit, r.name)}，用量不可查询</p>
                        ) : r.name === 'storage-bytes' ? (
                          <Meter used={Math.round(r.used / 1024 ** 3)} limit={Math.round(r.limit / 1024 ** 3)} unit="GB" />
                        ) : (
                          <Meter used={r.used} limit={r.limit} />
                        )}
                      </div>
                    ))}
              </div>
              <p className="mt-3 text-[12px] text-ink-3">
                「区域上限」才是实际能用的总量；「各可用域合计」是每个可用域单独的上限之和，通常大于区域上限。
              </p>
            </>
          ) : (
            <Section pad={false}>
              <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
                <div className="seg">
                  {SERVICES.map(([id, label]) => (
                    <button key={id} type="button" aria-pressed={service === id} onClick={() => setQuery({ service: id })}>
                      {label}
                    </button>
                  ))}
                </div>
                <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="限额名称…" width={200} />
                <span className="ml-auto flex items-center gap-1 text-[12px] text-ink-3">
                  <Search className="h-3 w-3" /> 只列出上限大于 0 的项目
                </span>
              </div>
              {all.error && (
                <div className="p-3">
                  <ErrorBanner error={all.error} onRetry={() => all.reload()} />
                </div>
              )}
              <DataTable storageKey="limits-all" rows={allRows} columns={columns} rowKey={rowKey} loading={all.loading} defaultSort={{ id: 'name', dir: 1 }} />
            </Section>
          )}
        </>
      )}
    </>
  )
}
