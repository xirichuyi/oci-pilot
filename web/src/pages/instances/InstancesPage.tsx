import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, Copy, Download, Globe, Play, Plus, Power, RefreshCw, Rocket, Server, Square } from 'lucide-react'
import { api, FleetInstance } from '../../api'
import { useApp } from '../../app/store'
import { fmtTime, shortAd, STATE_LABEL, stateTone, TRANSITIONAL } from '../../lib/format'
import { copyText, downloadFile, useFanout, useInterval } from '../../lib/hooks'
import { href, navigate, Route, setQuery } from '../../lib/router'
import { BulkBar, Copyable, EmptyState, ErrorsBanner, FilterGroup, FilterPanel, LoadProgress, PageHeader, SearchInput, StateBadge } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { Menu } from '../../ui/Menu'
import { useToast } from '../../ui/toast'
import { instPath, useInstanceActions } from './actions'
import { CreateInstanceDrawer } from './CreateInstanceDrawer'

const keyOf = (i: FleetInstance) => `${i.account_id}/${i.id}`

function facet<T>(rows: T[], get: (r: T) => string) {
  const m = new Map<string, number>()
  for (const r of rows) m.set(get(r), (m.get(get(r)) ?? 0) + 1)
  return Array.from(m.entries()).sort((a, b) => b[1] - a[1])
}

export function InstancesPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const { scope, scopedIds, accounts, accountName } = app
  const q = route.query.get('q') ?? ''
  const [states, setStates] = useState<string[]>(() => route.query.get('state')?.split(',').filter(Boolean) ?? [])
  const [regions, setRegions] = useState<string[]>([])
  const [accs, setAccs] = useState<string[]>([])
  const [shapes, setShapes] = useState<string[]>([])
  const [selected, setSelected] = useState<string[]>([])

  const { rows, errors, loading, progress, reload } = useFanout<FleetInstance>(
    'instances',
    scopedIds,
    async (id) => {
      const acc = accounts.find((a) => a.id === id)
      const list = await api.listInstances(id)
      return list.map((i) => ({
        ...i,
        account_id: id,
        account_name: acc?.name ?? '',
        tenancy_name: acc?.tenancy_name,
        user_email: acc?.user_email,
      }))
    },
    [accounts.length],
  )

  useEffect(() => {
    if (rows.length) app.setInstanceCache(rows)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows])

  useEffect(() => setSelected([]), [scope])

  const transitional = rows.some((i) => TRANSITIONAL.has(i.lifecycle_state))
  useInterval(() => reload(), transitional ? 5000 : null)

  const actions = useInstanceActions(reload)

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return rows.filter((i) => {
      if (states.length && !states.includes(i.lifecycle_state)) return false
      if (regions.length && !regions.includes(i.region)) return false
      if (accs.length && !accs.includes(i.account_id)) return false
      if (shapes.length && !shapes.includes(i.shape)) return false
      if (!term) return true
      return `${i.display_name} ${i.shape} ${i.public_ip ?? ''} ${i.ipv6 ?? ''} ${i.private_ip ?? ''} ${i.tenancy_name ?? ''} ${i.account_name} ${i.user_email ?? ''} ${i.region} ${i.id}`
        .toLowerCase()
        .includes(term)
    })
  }, [rows, q, states, regions, accs, shapes])

  const selectedRows = filtered.filter((i) => selected.includes(keyOf(i)))
  const exportRows = selectedRows.length ? selectedRows : filtered

  const exportSsh = () => {
    const withIp = exportRows.filter((i) => i.public_ip)
    if (!withIp.length) return toast('没有带公网 IP 的实例', { isErr: true })
    const text = withIp
      .map((i) => {
        const alias = `${i.tenancy_name || i.account_name}-${i.display_name}`.replace(/[^a-zA-Z0-9_-]/g, '-')
        return `Host ${alias}\n  HostName ${i.public_ip}\n  User ubuntu\n  # ${i.region} · ${i.shape}`
      })
      .join('\n\n')
    copyText(text).then(() => toast(`已复制 ${withIp.length} 台实例的 ~/.ssh/config`))
  }

  const exportCsv = () => {
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const head = ['Account', 'Region', 'Name', 'State', 'Shape', 'OCPU', 'MemoryGB', 'PublicIP', 'IPv6', 'PrivateIP', 'AD', 'Created', 'OCID']
    const body = exportRows.map((i) =>
      [i.tenancy_name || i.account_name, i.region, i.display_name, i.lifecycle_state, i.shape, i.ocpus, i.memory_in_gbs, i.public_ip, i.ipv6, i.private_ip, i.availability_domain, i.time_created, i.id]
        .map(esc)
        .join(','),
    )
    downloadFile(`oci-instances-${new Date().toISOString().slice(0, 10)}.csv`, '﻿' + [head.join(','), ...body].join('\n'), 'text/csv;charset=utf-8')
    toast(`已导出 ${exportRows.length} 台实例`)
  }

  const isAll = scopedIds.length > 1

  const columns: Column<FleetInstance>[] = [
    {
      id: 'name',
      header: '名称',
      lock: true,
      sortValue: (i) => i.display_name,
      cell: (i) => (
        <div className="min-w-0">
          <a href={href(instPath(i))} className="link block max-w-[240px] truncate" title={i.display_name}>
            {i.display_name}
          </a>
          <span className="text-[12px] text-ink-3">{shortAd(i.availability_domain)}</span>
        </div>
      ),
    },
    { id: 'state', header: '状态', sortValue: (i) => i.lifecycle_state, cell: (i) => <StateBadge state={i.lifecycle_state} /> },
    {
      id: 'account',
      header: '账号',
      hidden: !isAll,
      sortValue: (i) => i.tenancy_name || i.account_name,
      cell: (i) => (
        <a href={href(`/identity/accounts/${encodeURIComponent(i.account_id)}`)} className="block max-w-[180px] truncate text-ink-2 hover:text-accent hover:underline" title={i.user_email ?? undefined}>
          {i.tenancy_name || i.account_name}
        </a>
      ),
    },
    { id: 'region', header: '区域', sortValue: (i) => i.region, cell: (i) => <span className="text-ink-2">{i.region}</span> },
    {
      id: 'public_ip',
      header: '公网 IPv4',
      sortValue: (i) => i.public_ip,
      cell: (i) => <Copyable value={i.public_ip} label="IP" />,
    },
    {
      id: 'ipv6',
      header: 'IPv6',
      sortValue: (i) => i.ipv6,
      cell: (i) =>
        i.ipv6 ? (
          <Copyable value={i.ipv6} label="IPv6" truncate={22} />
        ) : (
          <button type="button" className="link inline-flex items-center gap-1 text-[12px]" disabled={actions.isBusy(i.id)} onClick={() => actions.enableIpv6(i)}>
            <Globe className="h-3 w-3" /> 开通
          </button>
        ),
    },
    { id: 'private_ip', header: '私网 IP', hidden: true, sortValue: (i) => i.private_ip, cell: (i) => <Copyable value={i.private_ip} label="私网 IP" /> },
    { id: 'shape', header: '规格', sortValue: (i) => i.shape, cell: (i) => <span className="mono text-ink-2">{i.shape.replace('VM.Standard.', '')}</span> },
    {
      id: 'size',
      header: 'OCPU / 内存',
      align: 'right',
      sortValue: (i) => i.ocpus * 1000 + i.memory_in_gbs,
      cell: (i) => (
        <span className="whitespace-nowrap">
          {i.ocpus} <span className="text-ink-3">C</span> / {i.memory_in_gbs} <span className="text-ink-3">GB</span>
        </span>
      ),
    },
    { id: 'created', header: '创建时间', hidden: true, sortValue: (i) => i.time_created, cell: (i) => <span className="text-ink-2">{fmtTime(i.time_created)}</span> },
    { id: 'ocid', header: 'OCID', hidden: true, cell: (i) => <Copyable value={i.id} label="OCID" truncate={20} /> },
  ]

  const anyFilter = states.length + regions.length + accs.length + shapes.length > 0

  return (
    <>
      <PageHeader
        icon={Server}
        title="实例"
        description={
          <>
            {scope === 'ALL' ? `全部 ${accounts.length} 个账号` : scope.startsWith('GROUP:') ? `分组「${scope.slice(6)}」的 ${scopedIds.length} 个账号` : `账号「${accountName(scope)}」`}下的计算实例。点名称查看详情，行尾 ⋯ 打开全部操作。
            {transitional && <span className="ml-1 text-warn">有实例在状态切换中，每 5 秒自动刷新。</span>}
          </>
        }
        actions={
          <>
            <button className="btn" onClick={() => reload()} disabled={loading}>
              <RefreshCw className={loading ? 'animate-spin' : ''} /> 刷新
            </button>
            <Menu
              items={[
                { label: `导出 CSV（${selectedRows.length ? `已选 ${selectedRows.length}` : `当前 ${filtered.length}`} 台）`, icon: Download, onSelect: exportCsv },
                { label: '复制 ~/.ssh/config', icon: Copy, onSelect: exportSsh },
              ]}
              width={240}
              trigger={(p) => (
                <button className="btn" {...p}>
                  <Download /> 导出
                </button>
              )}
            />
            <Menu
              align="end"
              width={230}
              items={[
                { label: '立即创建', icon: Plus, hint: '尝试一次，适合有货的规格', onSelect: () => setQuery({ create: '1' }) },
                { label: '抢机（后台持续重试）', icon: Rocket, hint: '适合 ARM 等经常缺货的规格', onSelect: () => navigate(`/compute/grabber?create=1${scope === 'ALL' ? '' : `&accounts=${encodeURIComponent(scopedIds.join(','))}`}`) },
              ]}
              trigger={(p) => (
                <button className="btn btn-primary" {...p}>
                  <Plus /> 创建实例 <ChevronDown />
                </button>
              )}
            />
          </>
        }
      />

      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={accountName} onRetry={reload} />

      {!loading && rows.length === 0 && errors.length === 0 ? (
        <EmptyState
          icon={Server}
          title="这个范围内还没有实例"
          action={
            <>
              <button className="btn" onClick={() => setQuery({ create: '1' })}>
                <Plus /> 立即创建
              </button>
              <button className="btn btn-primary" onClick={() => navigate('/compute/grabber?create=1')}>
                <Rocket /> 创建抢机任务
              </button>
            </>
          }
        >
          Always Free 的 ARM 实例经常缺货，可以用抢机任务在后台自动重试创建。
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel
            active={anyFilter}
            onReset={() => {
              setStates([])
              setRegions([])
              setAccs([])
              setShapes([])
            }}
          >
            <FilterGroup
              title="状态"
              value={states}
              onChange={setStates}
              options={facet(rows, (i) => i.lifecycle_state).map(([id, n]) => ({ id, label: STATE_LABEL[id] ?? id, count: n, tone: stateTone(id) }))}
            />
            {isAll && (
              <FilterGroup
                title="账号"
                value={accs}
                onChange={setAccs}
                options={facet(rows, (i) => i.account_id).map(([id, n]) => ({ id, label: accountName(id), count: n }))}
              />
            )}
            <FilterGroup title="区域" value={regions} onChange={setRegions} options={facet(rows, (i) => i.region).map(([id, n]) => ({ id, label: id, count: n }))} />
            <FilterGroup title="规格" value={shapes} onChange={setShapes} options={facet(rows, (i) => i.shape).map(([id, n]) => ({ id, label: id.replace('VM.Standard.', ''), count: n }))} />
          </FilterPanel>

          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="instances"
              rows={filtered}
              columns={columns}
              rowKey={keyOf}
              loading={loading}
              selectable
              selected={selected}
              onSelect={setSelected}
              rowMenu={(i) => actions.menu(i, { withOpen: true })}
              defaultSort={{ id: 'name', dir: 1 }}
              empty={q || anyFilter ? '没有符合筛选条件的实例' : '暂无实例'}
              toolbar={
                <>
                  <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、IP、租户、规格、OCID…" width={280} />
                  <BulkBar count={selectedRows.length} onClear={() => setSelected([])}>
                    <button className="btn btn-sm" onClick={() => actions.power(selectedRows.filter((i) => i.lifecycle_state === 'STOPPED'), 'START')}>
                      <Play /> 启动
                    </button>
                    <button className="btn btn-sm" onClick={() => actions.askPower(selectedRows.filter((i) => i.lifecycle_state === 'RUNNING'), 'SOFTSTOP')}>
                      <Square /> 停止
                    </button>
                    <button className="btn btn-sm" onClick={() => actions.askPower(selectedRows.filter((i) => i.lifecycle_state === 'RUNNING'), 'SOFTRESET')}>
                      <Power /> 重启
                    </button>
                    <button className="btn btn-sm" onClick={exportSsh}>
                      <Copy /> SSH Config
                    </button>
                  </BulkBar>
                </>
              }
            />
          </div>
        </div>
      )}
      {actions.dialogs}
      <CreateInstanceDrawer open={route.query.get('create') === '1'} onClose={() => setQuery({ create: null })} onCreated={() => window.setTimeout(() => reload(true), 2000)} />
    </>
  )
}
