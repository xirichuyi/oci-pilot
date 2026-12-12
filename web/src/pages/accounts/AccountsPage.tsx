import { useEffect, useMemo, useState } from 'react'
import { Activity, Download, ExternalLink, FolderTree, Globe, Pencil, Plus, RefreshCw, Rocket, Server, Shield, Trash2, Users } from 'lucide-react'
import { AccountSummary, api, FreeTierAudit, HealthReport } from '../../api'
import { useApp } from '../../app/store'
import { fmtAgo, fmtTime, STATE_LABEL, stateTone } from '../../lib/format'
import { downloadFile, errMsg, useNow } from '../../lib/hooks'
import { href, navigate, Route, setQuery } from '../../lib/router'
import { Badge, BulkBar, Copyable, EmptyState, FilterGroup, FilterPanel, PageHeader, SearchInput, StateBadge } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { MenuItem } from '../../ui/Menu'
import { ConfirmDialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { CreateGrabDrawer } from '../grabber/CreateGrabDrawer'
import { ImportDrawer } from './ImportDrawer'
import { EditAccountDrawer } from './EditAccountDrawer'

interface Row {
  account: AccountSummary
  health?: HealthReport
  audit?: FreeTierAudit | null
}

const armFree = (a?: FreeTierAudit | null) => (a ? Math.max(0, a.arm_ocpus_limit - a.arm_ocpus_used) : null)

function accountAge(iso?: string | null): string {
  if (!iso) return ''
  const ms = Date.now() - Date.parse(iso)
  if (!Number.isFinite(ms) || ms < 0) return ''
  const days = Math.floor(ms / 86_400_000)
  if (days >= 365) {
    const y = Math.floor(days / 365)
    const m = Math.floor((days % 365) / 30)
    return m > 0 ? `${y}年${m}月` : `${y}年`
  }
  return `${days}天`
}

export function AccountsPage({ route }: { route: Route }) {
  const app = useApp()
  const lite = app.edition === 'lite'
  const toast = useToast()
  const now = useNow(15000)
  const q = route.query.get('q') ?? ''
  const importOpen = route.query.get('import') === '1'
  const [status, setStatus] = useState<string[]>(() => (route.query.get('status') === 'issue' ? ['ISSUE'] : []))
  const [types, setTypes] = useState<string[]>([])
  const [groups, setGroups] = useState<string[]>([])
  const [quota, setQuota] = useState<string[]>(() => (route.query.get('quota') ? [route.query.get('quota')!] : []))
  const [regions, setRegions] = useState<string[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [grabIds, setGrabIds] = useState<string[] | null>(null)
  const [openPorts, setOpenPorts] = useState<string[] | null>(null)
  const [groupModal, setGroupModal] = useState<string[] | null>(null)
  const [groupInput, setGroupInput] = useState('')
  const [proxyModal, setProxyModal] = useState<string[] | null>(null)
  const [proxyInput, setProxyInput] = useState('')
  const [remove, setRemove] = useState<AccountSummary | null>(null)
  const [edit, setEdit] = useState<AccountSummary | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!app.fleet && !app.fleetLoading) app.reloadFleet(true)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const rows = useMemo<Row[]>(() => {
    const byId = new Map(app.fleet?.accounts.map((f) => [f.account.id, f]) ?? [])
    return app.accounts.map((a) => ({ account: a, health: app.health[a.id] ?? byId.get(a.id)?.health, audit: byId.get(a.id)?.audit }))
  }, [app.accounts, app.fleet, app.health])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return rows.filter(({ account: a, health: h, audit }) => {
      if (status.length) {
        const s = h?.status ?? 'UNKNOWN'
        const ok = status.some((x) => (x === 'ISSUE' ? h && s !== 'ALIVE' : x === s))
        if (!ok) return false
      }
      if (regions.length && !regions.includes(a.region)) return false
      if (types.length && !types.includes(a.account_type ?? 'UNKNOWN')) return false
      if (groups.length && !groups.includes((a.group || '').trim() || '__NONE__')) return false
      if (quota.includes('arm') && !((armFree(audit) ?? 0) >= 1)) return false
      if (quota.includes('storage') && !(audit && audit.boot_volume_gb_used >= 180)) return false
      if (quota.includes('orphan') && !(audit && audit.orphaned_volumes_count > 0)) return false
      return !term || `${a.tenancy_name ?? ''} ${a.name} ${a.user_email ?? ''} ${a.region} ${a.group ?? ''} ${a.fingerprint}`.toLowerCase().includes(term)
    })
  }, [rows, q, status, regions, quota, types, groups])

  const probe = async (ids: string[]) => {
    setBusy(true)
    const res = await Promise.allSettled(ids.map((id) => api.healthOne(id)))
    const ok = res.flatMap((r) => (r.status === 'fulfilled' ? [r.value] : []))
    app.mergeHealth(ok)
    const alive = ok.filter((r) => r.status === 'ALIVE').length
    toast(`探活完成：${alive} / ${ids.length} 个账号正常`, { isErr: alive < ids.length })
    setBusy(false)
  }

  const sync = async (a: AccountSummary) => {
    try {
      const u = await api.syncAccount(a.id)
      toast(`已同步：${u.tenancy_name || '—'} · ${u.user_email || '—'}`)
      app.reloadAccounts()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    }
  }

  const doOpenPorts = async () => {
    if (!openPorts) return
    setBusy(true)
    try {
      const res = await api.fleetBatchOpenPorts(openPorts)
      const ok = res.results.filter((r) => r.ok).length
      toast(`已放通 ${ok} / ${res.results.length} 个账号的安全列表`, { isErr: ok < res.results.length })
      setOpenPorts(null)
      setSelected([])
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const doBatchGroup = async () => {
    if (!groupModal) return
    setBusy(true)
    try {
      const g = groupInput.trim() || null
      const res = await api.batchSetGroup(groupModal, g)
      toast(g ? `已将 ${res.updated} 个账号移入分组「${g}」` : `已清除 ${res.updated} 个账号的分组`)
      setGroupModal(null)
      setGroupInput('')
      setSelected([])
      app.reloadAccounts()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const doBatchProxy = async () => {
    if (!proxyModal) return
    setBusy(true)
    try {
      const proxies = proxyInput
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean)
      const res = await api.batchSetProxy(proxyModal, proxies)
      toast(
        proxies.length === 0
          ? `已清除 ${res.updated} 个账号的代理设置`
          : `已为 ${res.updated} 个账号分配代理（池大小 ${res.pool_size}）`,
      )
      setProxyModal(null)
      setProxyInput('')
      setSelected([])
      app.reloadAccounts()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const doBatchSync = async (ids: string[]) => {
    setBusy(true)
    try {
      const res = await api.batchSyncAccounts(ids)
      toast(`批量同步完成：${res.synced} 成功${res.failed ? `，${res.failed} 失败` : ''}`, { isErr: res.failed > 0 })
      setSelected([])
      app.reloadAccounts()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const exportCsv = () => {
    const list = selected.length ? filtered.filter((r) => selected.includes(r.account.id)) : filtered
    const head = ['tenancy_name', 'email', 'region', 'group', 'account_type', 'trial_days_left', 'created_at', 'proxy', 'status', 'instances', 'boot_gb']
    const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
    const lines = list.map(({ account: a, health: h, audit: au }) =>
      [
        a.tenancy_name || a.name,
        a.user_email || '',
        a.home_region || a.region,
        a.group || '',
        a.account_type || '',
        a.trial_days_left ?? '',
        a.created_at || '',
        a.proxy || '',
        h?.status || '',
        au ? `${au.running_instances}/${au.total_instances}` : '',
        au?.boot_volume_gb_used ?? '',
      ]
        .map(esc)
        .join(','),
    )
    downloadFile(`oci-accounts-${new Date().toISOString().slice(0, 10)}.csv`, '\ufeff' + [head.join(','), ...lines].join('\n'), 'text/csv')
  }

  const doRemove = async () => {
    if (!remove) return
    setBusy(true)
    try {
      await api.deleteAccount(remove.id)
      toast(`已移除「${remove.tenancy_name || remove.name}」`)
      setRemove(null)
      if (app.scope === remove.id) app.setScope('ALL')
      app.reloadAccounts()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const viewInstances = (id: string) => {
    app.setScope(id)
    navigate('/compute/instances')
  }

  const menu = ({ account: a }: Row): MenuItem[] => [
    { label: '查看详情', icon: ExternalLink, onSelect: () => navigate(`/identity/accounts/${encodeURIComponent(a.id)}`) },
    { label: '查看实例', icon: Server, onSelect: () => viewInstances(a.id) },
    { label: '编辑（代理、公钥…）', icon: Pencil, onSelect: () => setEdit(a) },
    'sep',
    { label: '创建抢机任务', icon: Rocket, onSelect: () => setGrabIds([a.id]) },
    { label: '放通全部端口', icon: Shield, onSelect: () => setOpenPorts([a.id]) },
    { label: '探活', icon: Activity, onSelect: () => probe([a.id]) },
    ...(lite ? [] : [{ label: '同步租户名与邮箱', icon: RefreshCw, onSelect: () => sync(a) }]),
    'sep',
    { label: '移除账号', icon: Trash2, danger: true, onSelect: () => setRemove(a) },
  ]

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: '账号',
      lock: true,
      sortValue: (r) => r.account.tenancy_name || r.account.name,
      cell: ({ account: a }) => (
        <div className="min-w-0">
          <a className="link block max-w-[155px] truncate" title={a.tenancy_name || a.name} href={href(`/identity/accounts/${encodeURIComponent(a.id)}`)}>
            {a.tenancy_name || a.name}
          </a>
          <span className="block max-w-[155px] truncate text-[11px] text-ink-3" title={a.user_email || a.name}>{a.user_email || a.name}</span>
        </div>
      ),
    },
    {
      id: 'type',
      header: '类型',
      sortValue: (r) => r.account.account_type ?? 'Z',
      cell: ({ account: a }) => (
        <span className="flex items-center gap-1 whitespace-nowrap">
          {a.account_type === 'FREE' ? (
            <Badge tone="good">免费</Badge>
          ) : a.account_type === 'TRIAL' ? (
            <Badge tone={a.trial_days_left != null && a.trial_days_left <= 3 ? 'bad' : a.trial_days_left != null && a.trial_days_left <= 7 ? 'warn' : 'info'}>
              试用{a.trial_days_left != null ? ` ${a.trial_days_left}天` : ''}
            </Badge>
          ) : a.account_type === 'PAYG' || a.account_type === 'PAID' ? (
            <Badge tone="info">PAYG</Badge>
          ) : (
            <Badge>未知</Badge>
          )}
          {a.proxy && <Badge>代理</Badge>}
        </span>
      ),
    },
    {
      id: 'health',
      header: '状态',
      sortValue: (r) => r.health?.status ?? 'ZZ',
      cell: ({ health: h }) =>
        h ? (
          <span className="flex items-center gap-1.5" title={h.message}>
            <StateBadge state={h.status} />
            <span className="mono text-[11px] text-ink-3">{h.latency_ms}ms</span>
          </span>
        ) : (
          <span className="text-ink-3">未检测</span>
        ),
    },
    {
      id: 'region',
      header: '区域',
      sortValue: (r) => r.account.region,
      cell: ({ account: a }) => (
        <span className="block max-w-[115px] truncate text-[12px] text-ink-2" title={a.subscribed_regions?.join('\n') || a.home_region || a.region}>
          {a.home_region || a.region}
          {(a.subscribed_regions?.length ?? 0) > 1 && <span className="ml-0.5 text-[11px] text-ink-3">+{a.subscribed_regions.length - 1}</span>}
        </span>
      ),
    },
    {
      id: 'instances',
      header: '实例',
      align: 'right',
      sortValue: (r) => r.audit?.total_instances ?? -1,
      cell: ({ account: a, audit }) =>
        audit ? (
          <button type="button" className="hover:text-accent hover:underline" onClick={() => viewInstances(a.id)} title="运行中 / 全部">
            <b>{audit.running_instances}</b>
            <span className="text-ink-3"> / {audit.total_instances}</span>
          </button>
        ) : (
          <span className="text-ink-3">—</span>
        ),
    },
    {
      id: 'arm',
      header: 'ARM 剩余',
      align: 'right',
      sortValue: (r) => armFree(r.audit) ?? -1,
      cell: ({ audit }) =>
        audit ? (
          <span className={`mono ${armFree(audit)! > 0 ? 'text-good' : 'text-ink-3'}`}>
            {armFree(audit)}C / {Math.max(0, audit.arm_memory_gb_limit - audit.arm_memory_gb_used)}G
          </span>
        ) : (
          <span className="text-ink-3">—</span>
        ),
    },
    {
      id: 'storage',
      header: '引导卷',
      sortValue: (r) => r.audit?.boot_volume_gb_used ?? -1,
      cell: ({ audit }) => {
        if (!audit) return <span className="text-ink-3">—</span>
        const pct = Math.min(1, audit.boot_volume_gb_used / audit.boot_volume_gb_limit)
        return (
          <div className="w-[88px]">
            <div className="flex justify-between text-[12px]">
              <span>{audit.boot_volume_gb_used} GB</span>
              {audit.orphaned_volumes_count > 0 && <span className="text-warn">孤立 {audit.orphaned_volumes_count}</span>}
            </div>
            <div className="mt-1 h-1 overflow-hidden rounded-full bg-surface-3">
              <div className={`h-full ${pct >= 0.9 ? 'bg-warn' : 'bg-accent'}`} style={{ width: `${pct * 100}%` }} />
            </div>
          </div>
        )
      },
    },
    {
      id: 'created',
      header: '注册时间',
      sortValue: (r) => r.account.created_at ?? '',
      cell: ({ account: a }) => {
        if (!a.created_at) return <span className="text-ink-3">—</span>
        const age = accountAge(a.created_at)
        return (
          <div className="whitespace-nowrap" title={fmtTime(a.created_at)}>
            <span className="block text-[12px] text-ink-2">{a.created_at.slice(0, 10)}</span>
            {age && <span className="text-[11px] text-ink-3">{age}</span>}
          </div>
        )
      },
    },
    { id: 'fingerprint', header: '密钥指纹', hidden: true, cell: (r) => <Copyable value={r.account.fingerprint} label="指纹" truncate={20} /> },
    { id: 'tenancy', header: '租户 OCID', hidden: true, cell: (r) => <Copyable value={r.account.tenancy} label="租户 OCID" truncate={20} /> },
  ]

  const healthOpts = ['ALIVE', 'AUTH_FAILED', 'RATE_LIMITED', 'ERROR']
    .map((s) => ({ id: s, label: STATE_LABEL[s], count: rows.filter((r) => r.health?.status === s).length, tone: stateTone(s) }))
    .filter((o) => o.count > 0)
  const unknown = rows.filter((r) => !r.health).length
  const regionOpts = Array.from(new Set(rows.map((r) => r.account.region)))
    .sort()
    .map((id) => ({ id, label: id, count: rows.filter((r) => r.account.region === id).length }))

  return (
    <>
      <PageHeader
        icon={Users}
        title="租户账号"
        description={
          <>
            已导入 {app.accounts.length} 个云账号。
            {app.fleetAt && <span> 健康和额度数据更新于 {fmtAgo(new Date(app.fleetAt).toISOString(), now)}。</span>}
          </>
        }
        actions={
          <>
            <button className="btn" onClick={() => app.reloadFleet()} disabled={app.fleetLoading}>
              <RefreshCw className={app.fleetLoading ? 'animate-spin' : ''} /> {app.fleetLoading ? '巡检中…' : '巡检全部'}
            </button>
            <button className="btn btn-primary" onClick={() => setQuery({ import: '1' })}>
              <Plus /> 导入账号
            </button>
          </>
        }
      />

      {app.accountsLoaded && app.accounts.length === 0 ? (
        <EmptyState
          icon={Users}
          title="还没有导入账号"
          action={
            <button className="btn btn-primary" onClick={() => setQuery({ import: '1' })}>
              <Plus /> 导入账号
            </button>
          }
        >
          支持单个导入，或一次拖入多个配置文件和私钥批量导入。
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel
            active={status.length + regions.length + quota.length + types.length + groups.length > 0}
            onReset={() => {
              setTypes([])
              setGroups([])
              setStatus([])
              setRegions([])
              setQuota([])
            }}
          >
            <FilterGroup
              title="状态"
              value={status}
              onChange={setStatus}
              options={[
                ...healthOpts,
                ...(healthOpts.some((o) => o.id !== 'ALIVE') ? [{ id: 'ISSUE', label: '全部异常', count: rows.filter((r) => r.health && r.health.status !== 'ALIVE').length, tone: 'bad' as const }] : []),
                ...(unknown ? [{ id: 'UNKNOWN', label: '未检测', count: unknown }] : []),
              ]}
            />
            <FilterGroup
              title="额度"
              value={quota}
              onChange={setQuota}
              options={[
                { id: 'arm', label: '有 ARM 剩余', count: rows.filter((r) => (armFree(r.audit) ?? 0) >= 1).length },
                { id: 'storage', label: '存储接近上限', count: rows.filter((r) => r.audit && r.audit.boot_volume_gb_used >= 180).length },
                { id: 'orphan', label: '有孤立卷', count: rows.filter((r) => r.audit && r.audit.orphaned_volumes_count > 0).length },
              ]}
            />
            <FilterGroup
              title="账号类型"
              value={types}
              onChange={setTypes}
              options={[
                { id: 'FREE', label: '永久免费', count: rows.filter((r) => r.account.account_type === 'FREE').length },
                { id: 'TRIAL', label: '30天试用', count: rows.filter((r) => r.account.account_type === 'TRIAL').length },
                { id: 'PAYG', label: 'PAYG 付费', count: rows.filter((r) => r.account.account_type === 'PAYG' || r.account.account_type === 'PAID').length },
                { id: 'UNKNOWN', label: '未知', count: rows.filter((r) => !r.account.account_type || r.account.account_type === 'UNKNOWN').length },
              ].filter((o) => o.count > 0)}
            />
            <FilterGroup
              title="分组"
              value={groups}
              onChange={setGroups}
              options={[
                ...app.groups.map((g) => ({ id: g.name, label: g.name, count: g.count })),
                ...(rows.some((r) => !(r.account.group || '').trim())
                  ? [{ id: '__NONE__', label: '未分组', count: rows.filter((r) => !(r.account.group || '').trim()).length }]
                  : []),
              ]}
            />
            <FilterGroup title="区域" value={regions} onChange={setRegions} options={regionOpts} />
          </FilterPanel>

          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="accounts"
              rows={filtered}
              columns={columns}
              rowKey={(r) => r.account.id}
              loading={!app.accountsLoaded}
              selectable
              selected={selected}
              onSelect={setSelected}
              rowMenu={menu}
              defaultSort={{ id: 'name', dir: 1 }}
              toolbar={
                <>
                  <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="租户、邮箱、区域、指纹…" width={220} />
                  {!lite && (
                    <button className="btn btn-sm" onClick={exportCsv} disabled={filtered.length === 0}>
                      <Download /> 导出 CSV
                    </button>
                  )}
                  <BulkBar count={selected.length} onClear={() => setSelected([])}>
                    <button
                      className="btn btn-sm"
                      onClick={() => {
                        setGroupInput('')
                        setGroupModal(selected)
                      }}
                    >
                      <FolderTree /> 设分组
                    </button>
                    {!lite && (
                      <>
                        <button
                          className="btn btn-sm"
                          onClick={() => {
                            setProxyInput('')
                            setProxyModal(selected)
                          }}
                        >
                          <Globe /> 设代理
                        </button>
                        <button className="btn btn-sm" disabled={busy} onClick={() => doBatchSync(selected)}>
                          <RefreshCw /> 同步
                        </button>
                      </>
                    )}
                    <button className="btn btn-sm" onClick={() => setGrabIds(selected)}>
                      <Rocket /> 抢机
                    </button>
                    <button className="btn btn-sm" onClick={() => setOpenPorts(selected)}>
                      <Shield /> 放通端口
                    </button>
                    <button className="btn btn-sm" disabled={busy} onClick={() => probe(selected)}>
                      <Activity /> 探活
                    </button>
                  </BulkBar>
                </>
              }
            />
          </div>
        </div>
      )}

      <ImportDrawer
        open={importOpen}
        onClose={() => setQuery({ import: null })}
        onImported={() => {
          app.reloadAccounts()
          app.reloadFleet(true)
        }}
      />
      <EditAccountDrawer account={edit} onClose={() => setEdit(null)} />
      <CreateGrabDrawer open={Boolean(grabIds)} initialIds={grabIds ?? undefined} onClose={() => setGrabIds(null)} onCreated={() => navigate('/compute/grabber')} />

      <ConfirmDialog
        open={Boolean(groupModal)}
        title="批量设置分组"
        description={groupModal && `已选 ${groupModal.length} 个账号，设好分组后可在右上角「范围」按分组切换`}
        confirmLabel="保存分组"
        busy={busy}
        onClose={() => setGroupModal(null)}
        onConfirm={doBatchGroup}
      >
        <div className="space-y-3">
          <input
            autoFocus
            value={groupInput}
            onChange={(e) => setGroupInput(e.target.value)}
            placeholder="输入分组名（如：欧洲、生产、客户A；留空清除分组）"
            className="input"
          />
          {app.groups.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {app.groups.map((g) => (
                <button key={g.name} type="button" className="btn btn-sm" onClick={() => setGroupInput(g.name)}>
                  {g.name} ({g.count})
                </button>
              ))}
            </div>
          )}
        </div>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(proxyModal)}
        title="批量设置出口代理"
        description={proxyModal && `已选 ${proxyModal.length} 个账号。填 1 行统一使用，填多行按顺序轮询分配，留空清除代理。`}
        confirmLabel="保存代理"
        busy={busy}
        onClose={() => setProxyModal(null)}
        onConfirm={doBatchProxy}
      >
        <textarea
          rows={4}
          autoFocus
          value={proxyInput}
          onChange={(e) => setProxyInput(e.target.value)}
          placeholder={'socks5://user:pass@host1:1080\nhttp://host2:8080'}
          className="textarea mono"
        />
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(openPorts)}
        title="放通全部端口"
        description={openPorts && `${openPorts.length} 个账号下的全部安全列表`}
        confirmLabel="确认放通"
        busy={busy}
        onClose={() => setOpenPorts(null)}
        onConfirm={doOpenPorts}
      >
        <p className="text-ink-2">将对每个安全列表写入 0.0.0.0/0 全协议的入站和出站规则。适合新账号快速放行。</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(remove)}
        tone="danger"
        title="移除账号"
        description={remove ? remove.tenancy_name || remove.name : undefined}
        confirmLabel="移除"
        busy={busy}
        onClose={() => setRemove(null)}
        onConfirm={doRemove}
      >
        <p className="text-ink-2">只删除本面板保存的 API 配置，不影响云端账号和正在运行的实例。</p>
      </ConfirmDialog>
    </>
  )
}
