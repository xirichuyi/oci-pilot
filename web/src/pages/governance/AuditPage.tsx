import { useMemo, useState } from 'react'
import { RefreshCw, ScrollText } from 'lucide-react'
import { api, AuditEvent } from '../../api'
import { useApp } from '../../app/store'
import { fmtTime } from '../../lib/format'
import { downloadFile, useFanout } from '../../lib/hooks'
import { Route, setQuery } from '../../lib/router'
import { Badge, EmptyState, ErrorsBanner, FilterGroup, FilterPanel, LoadProgress, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { AccountRegionPicker, useAccountRegion } from './AccountRegionPicker'

const RANGES = [
  [24, '24 小时'],
  [72, '3 天'],
  [168, '7 天'],
  [720, '30 天'],
] as const

/** Events worth highlighting when hunting for unauthorised changes. */
const SENSITIVE = /ApiKey|User|Policy|Group|AuthToken|Password|CustomerSecretKey|Terminate|DeleteInstance|SecurityList|Vcn/i

type AuditRow = AuditEvent & { account_id: string }

export function AuditPage({ route }: { route: Route }) {
  const app = useApp()
  const { accountId, regions, region } = useAccountRegion(route.query.get('acc'), route.query.get('region'), { allowAll: true })
  const isAll = accountId === 'ALL'
  const hours = Number(route.query.get('hours') ?? 72)
  const reads = route.query.get('reads') === '1'
  const q = route.query.get('q') ?? ''
  const src = (route.query.get('src') ?? '').split(',').filter(Boolean)
  const onlySensitive = route.query.get('sensitive') === '1'
  const [accs, setAccs] = useState<string[]>([])

  const targetIds = useMemo(() => (isAll ? app.scopedIds : accountId ? [accountId] : []), [isAll, app.scopedIds, accountId])
  const { rows: rawRows, errors, loading, progress, reload } = useFanout<AuditEvent>(
    `audit-${hours}-${reads}-${isAll ? 'all' : region}`,
    targetIds,
    (id) => {
      const a = app.accounts.find((x) => x.id === id)
      return api.auditEvents(id, hours, isAll ? a?.region ?? '' : region, reads)
    },
    [hours, reads, region, isAll],
  )

  const rows = useMemo<AuditRow[]>(() => {
    const term = q.trim().toLowerCase()
    return rawRows.filter((e) => {
      if (accs.length && !accs.includes(e.account_id)) return false
      if (src.length && !src.includes(e.source)) return false
      if (onlySensitive && !SENSITIVE.test(e.event_name)) return false
      return !term || `${app.accountName(e.account_id)} ${e.event_name} ${e.principal} ${e.ip} ${e.resource} ${e.user_agent}`.toLowerCase().includes(term)
    })
  }, [rawRows, accs, q, src, onlySensitive, app])

  const columns: Column<AuditRow>[] = [
    {
      id: 'time',
      header: '时间',
      lock: true,
      sortValue: (e) => e.time,
      cell: (e) => {
        const full = fmtTime(e.time)
        return (
          <span className="whitespace-nowrap text-[12px] text-ink-2" title={full}>
            {full.slice(5)}
          </span>
        )
      },
    },
    {
      id: 'account',
      header: '账号',
      hidden: !isAll,
      sortValue: (e) => app.accountName(e.account_id),
      cell: (e) => (
        <span className="block max-w-[120px] truncate text-ink-2" title={app.accountName(e.account_id)}>
          {app.accountName(e.account_id)}
        </span>
      ),
    },
    {
      id: 'event',
      header: '事件',
      sortValue: (e) => e.event_name,
      cell: (e) => (
        <span className="flex items-center gap-1.5">
          <span className={`max-w-[160px] truncate ${SENSITIVE.test(e.event_name) ? 'font-semibold' : ''}`} title={e.event_name}>
            {e.event_name || '—'}
          </span>
          {SENSITIVE.test(e.event_name) && <Badge tone="warn">敏感</Badge>}
        </span>
      ),
    },
    { id: 'action', header: '方法', cell: (e) => <span className="mono text-[12px]">{e.action}</span> },
    { id: 'principal', header: '操作者', sortValue: (e) => e.principal, cell: (e) => <span className="block max-w-[130px] truncate text-[12px]" title={e.principal}>{e.principal || '—'}</span> },
    { id: 'ip', header: '来源 IP', cell: (e) => <span className="mono text-[12px]">{e.ip || '—'}</span> },
    {
      id: 'status',
      header: '结果',
      sortValue: (e) => e.status,
      cell: (e) => <Badge tone={e.status.startsWith('2') ? 'good' : e.status ? 'bad' : 'neutral'}>{e.status || '—'}</Badge>,
    },
    { id: 'source', header: '服务', hidden: true, cell: (e) => e.source },
    { id: 'resource', header: '资源', hidden: true, cell: (e) => <span className="mono text-[12px]">{e.resource}</span> },
    { id: 'ua', header: '客户端', hidden: true, cell: (e) => <span className="block max-w-[260px] truncate text-[12px] text-ink-3">{e.user_agent}</span> },
  ]

  const sources = Array.from(new Set(rawRows.map((e) => e.source))).sort()
  const exportCsv = () => {
    const head = ['account', 'time', 'event', 'action', 'principal', 'ip', 'status', 'source', 'resource', 'user_agent']
    const esc = (v: string) => `"${v.replace(/"/g, '""')}"`
    const lines = rows.map((e) => [app.accountName(e.account_id), e.time, e.event_name, e.action, e.principal, e.ip, e.status, e.source, e.resource, e.user_agent].map(esc).join(','))
    downloadFile(`audit-${isAll ? 'all' : region}-${new Date().toISOString().slice(0, 10)}.csv`, '﻿' + [head.join(','), ...lines].join('\n'), 'text/csv')
  }

  return (
    <>
      <PageHeader
        icon={ScrollText}
        title="审计日志"
        description="租户根区间内的 API 调用记录（支持一次扫描全部账号，默认只显示写操作）。用来发现陌生 IP 增删密钥、改安全规则或删实例等非授权操作。"
        actions={
          <>
            <AccountRegionPicker allowAll accountId={accountId} region={region} regions={regions} onChange={(p) => setQuery(p)} />
            <button className="btn" onClick={() => reload()} disabled={loading}>
              <RefreshCw className={loading ? 'animate-spin' : ''} /> 刷新
            </button>
          </>
        }
      />
      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />
      {!accountId ? (
        <EmptyState icon={ScrollText} title="还没有账号" />
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel
            active={src.length > 0 || accs.length > 0 || onlySensitive || reads}
            onReset={() => {
              setAccs([])
              setQuery({ src: null, sensitive: null, reads: null })
            }}
          >
            <FilterGroup
              title="重点"
              value={onlySensitive ? ['s'] : []}
              onChange={(v) => setQuery({ sensitive: v.length ? '1' : null })}
              options={[{ id: 's', label: '只看敏感操作', count: rawRows.filter((e) => SENSITIVE.test(e.event_name)).length, tone: 'warn' as const }]}
            />
            {isAll && (
              <FilterGroup
                title="账号"
                value={accs}
                onChange={setAccs}
                options={targetIds
                  .map((id) => ({ id, label: app.accountName(id), count: rawRows.filter((e) => e.account_id === id).length }))
                  .filter((o) => o.count > 0)}
              />
            )}
            <FilterGroup
              title="读操作"
              value={reads ? ['r'] : []}
              onChange={(v) => setQuery({ reads: v.length ? '1' : null })}
              options={[{ id: 'r', label: '包含 GET 请求（量大）' }]}
            />
            <FilterGroup title="服务" multi value={src} onChange={(v) => setQuery({ src: v.join(',') || null })} options={sources.map((s) => ({ id: s, label: s, count: rawRows.filter((e) => e.source === s).length }))} />
          </FilterPanel>
          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="audit"
              rows={rows}
              columns={columns}
              rowKey={(e) => `${e.account_id}/${e.time}/${e.event_name}/${e.resource}/${e.ip}`}
              loading={loading}
              defaultSort={{ id: 'time', dir: -1 }}
              empty={`${RANGES.find((r) => r[0] === hours)?.[1] ?? ''}内没有符合条件的事件`}
              toolbar={
                <>
                  <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="事件、操作者、IP…" width={220} />
                  <div className="seg">
                    {RANGES.map(([h, l]) => (
                      <button key={h} type="button" aria-pressed={hours === h} onClick={() => setQuery({ hours: h === 72 ? null : String(h) })}>
                        {l}
                      </button>
                    ))}
                  </div>
                  <button className="btn btn-sm" onClick={exportCsv} disabled={!rows.length}>
                    导出 CSV
                  </button>
                </>
              }
            />
          </div>
        </div>
      )}
    </>
  )
}
