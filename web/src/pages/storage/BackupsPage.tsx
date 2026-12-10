import { useMemo, useState } from 'react'
import { Archive, CalendarClock, Pencil, Play, RefreshCw, RotateCcw, Trash2 } from 'lucide-react'
import { api } from '../../api'
import { api2, BackupInfo, SnapshotPolicy } from '../../api2'
import { useApp } from '../../app/store'
import { fmtAgo, fmtTime, shortAd } from '../../lib/format'
import { errMsg, useAsync, useFanout } from '../../lib/hooks'
import { Route, setQuery } from '../../lib/router'
import { Badge, EmptyState, ErrorsBanner, Field, LoadProgress, PageHeader, SearchInput, Section, StateBadge, Tabs } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { SnapshotPolicyDialog } from './SnapshotPolicyDialog'
import { Select } from '../../ui/Select'

type Row = BackupInfo & { account_id: string }
const FREE_BACKUPS = 5
const freqLabel = (h: number) => (h === 24 ? '每天' : h === 168 ? '每周' : h % 24 === 0 ? `每 ${h / 24} 天` : `每 ${h} 小时`)

export function BackupsPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const tab = (route.query.get('tab') as 'backups' | 'policies') || 'backups'
  const q = route.query.get('q') ?? ''
  const ids = app.scopedIds
  const [accFilter, setAccFilter] = useState('ALL')
  const b = useFanout('backups', ids, (id) => api2.listBackups(id))
  const pol = useAsync(() => api2.listSnapshotPolicies(), [])
  const [restore, setRestore] = useState<Row | null>(null)
  const [ads, setAds] = useState<string[] | null>(null)
  const [ad, setAd] = useState('')
  const [rname, setRname] = useState('')
  const [del, setDel] = useState<Row | null>(null)
  const [editPol, setEditPol] = useState<SnapshotPolicy | null>(null)
  const [delPol, setDelPol] = useState<SnapshotPolicy | null>(null)
  const [busy, setBusy] = useState(false)

  const rows = b.rows
  const filtered = rows.filter(
    (r) =>
      (accFilter === 'ALL' || r.account_id === accFilter) &&
      (!q || `${r.display_name} ${app.accountName(r.account_id)}`.toLowerCase().includes(q.toLowerCase())),
  )
  const perAccount = useMemo(() => {
    const m = new Map<string, number>()
    rows.forEach((r) => m.set(r.account_id, (m.get(r.account_id) ?? 0) + 1))
    return m
  }, [rows])
  const over = Array.from(perAccount.entries()).filter(([id, n]) => n > FREE_BACKUPS && app.accounts.find((a) => a.id === id)?.account_type === 'FREE')

  const run = async (fn: () => Promise<unknown>, ok: string, after?: () => void) => {
    setBusy(true)
    try {
      await fn()
      toast(ok)
      after?.()
      return true
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      return false
    } finally {
      setBusy(false)
    }
  }

  const openRestore = (r: Row) => {
    setRestore(r)
    setRname(`${r.display_name}-restore`)
    setAds(null)
    api
      .listAds(r.account_id, r.region)
      .then((l) => (setAds(l), setAd(l[0] ?? '')))
      .catch(() => setAds([]))
  }

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: '名称',
      lock: true,
      sortValue: (r) => r.display_name,
      cell: (r) => (
        <div>
          <span className="font-medium">{r.display_name}</span>
          <span className="block text-[12px] text-ink-3">
            {app.accountName(r.account_id)} · {r.region}
          </span>
        </div>
      ),
    },
    { id: 'kind', header: '类型', cell: (r) => <Badge tone={r.kind === 'boot' ? 'info' : 'neutral'}>{r.kind === 'boot' ? '引导卷' : '块存储卷'}</Badge> },
    { id: 'state', header: '状态', sortValue: (r) => r.lifecycle_state, cell: (r) => <StateBadge state={r.lifecycle_state} /> },
    { id: 'size', header: '卷大小', align: 'right', sortValue: (r) => r.size_in_gbs, cell: (r) => `${r.size_in_gbs} GB` },
    { id: 'unique', header: '实际占用', align: 'right', sortValue: (r) => r.unique_size_in_gbs, cell: (r) => `${r.unique_size_in_gbs} GB` },
    {
      id: 'src',
      header: '方式',
      cell: (r) => (
        <span className="text-ink-2">
          {r.backup_type === 'FULL' ? '全量' : '增量'} · {r.display_name.startsWith('auto-') ? '定时' : r.source_type === 'SCHEDULED' ? '策略' : '手动'}
        </span>
      ),
    },
    { id: 'created', header: '创建时间', sortValue: (r) => r.time_created, cell: (r) => <span className="text-ink-2">{fmtTime(r.time_created)}</span> },
  ]

  const policies = (pol.data ?? []).filter(
    (p) => ids.includes(p.account_id) && (accFilter === 'ALL' || p.account_id === accFilter),
  )

  return (
    <>
      <PageHeader
        icon={Archive}
        title="备份"
        description="引导卷与块存储卷的备份，以及面板按计划自动创建 / 轮换的定时快照。"
        actions={
          <>
            {ids.length > 1 && (
              <Select className="select input-sm w-auto" value={accFilter} onChange={(e) => setAccFilter(e.target.value)} aria-label="按账号筛选">
                <option value="ALL">全部账号 ({ids.length})</option>
                {ids.map((id) => (
                  <option key={id} value={id}>
                    {app.accountName(id)}
                  </option>
                ))}
              </Select>
            )}
            <button className="btn" onClick={() => (b.reload(), pol.reload())} disabled={b.loading}>
              <RefreshCw className={b.loading ? 'animate-spin' : ''} /> 刷新
            </button>
          </>
        }
      />
      <Tabs
        value={tab}
        onChange={(t) => setQuery({ tab: t === 'backups' ? null : t })}
        tabs={[
          { id: 'backups', label: '备份', count: rows.length },
          { id: 'policies', label: '定时快照', count: policies.length },
        ]}
      />
      <LoadProgress done={b.progress.done} total={b.progress.total} loading={b.loading} />
      <ErrorsBanner errors={b.errors} label={app.accountName} onRetry={b.reload} />
      {over.length > 0 && (
        <div className="mb-4 rounded-lg border border-warn/30 bg-warn-soft px-4 py-2.5 text-[13px] text-warn">
          {over.map(([id, n]) => `${app.accountName(id)} 有 ${n} 份备份`).join('、')}，超出 Always Free 的 {FREE_BACKUPS} 份免费额度，超出部分会计费。
        </div>
      )}

      {tab === 'backups' ? (
        !b.loading && rows.length === 0 ? (
          <EmptyState icon={Archive} title="还没有备份">
            在引导卷或块存储卷的「…」菜单里选择「立即备份」或「定时快照」。
          </EmptyState>
        ) : (
          <DataTable
            storageKey="backups"
            rows={filtered}
            columns={columns}
            rowKey={(r) => `${r.account_id}/${r.id}`}
            loading={b.loading && !b.data}
            defaultSort={{ id: 'created', dir: -1 }}
            toolbar={<SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、账号…" width={220} />}
            rowMenu={(r) => [
              { label: '恢复为新卷', icon: RotateCcw, disabled: r.lifecycle_state !== 'AVAILABLE', onSelect: () => openRestore(r) },
              'sep',
              { label: '删除', icon: Trash2, danger: true, onSelect: () => setDel(r) },
            ]}
          />
        )
      ) : (
        <Section pad={false}>
          {policies.length === 0 ? (
            <p className="px-4 py-10 text-center text-ink-3">还没有定时快照策略。在「引导卷」或「块存储卷」的「…」菜单里选择「定时快照」。</p>
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>卷</th>
                  <th>频率</th>
                  <th>保留</th>
                  <th>状态</th>
                  <th>上次执行</th>
                  <th className="w-px" />
                </tr>
              </thead>
              <tbody>
                {policies.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <span className="font-medium">{p.volume_name}</span>
                      <span className="block text-[12px] text-ink-3">
                        {p.volume_kind === 'boot' ? '引导卷' : '块存储卷'} · {app.accountName(p.account_id)} · {p.region}
                      </span>
                    </td>
                    <td>
                      {freqLabel(p.every_hours)}
                      {p.every_hours >= 24 && p.at_hour != null && <span className="text-ink-3"> {String(p.at_hour).padStart(2, '0')}:00</span>}
                    </td>
                    <td>{p.keep} 份</td>
                    <td>{p.enabled ? <Badge tone="good">启用</Badge> : <Badge>暂停</Badge>}</td>
                    <td className="max-w-[320px]">
                      {p.last_run_at ? (
                        <>
                          <span className="text-ink-2">{fmtAgo(p.last_run_at)}</span>
                          <span className={`block truncate text-[12px] ${p.last_result?.startsWith('失败') ? 'text-bad' : 'text-ink-3'}`} title={p.last_result ?? ''}>
                            {p.last_result}
                          </span>
                        </>
                      ) : (
                        <span className="text-ink-3">尚未执行</span>
                      )}
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <button className="btn btn-sm btn-ghost" title="立即执行" disabled={busy} onClick={() => run(() => api2.runSnapshotPolicy(p.id!), '已创建备份', () => (pol.reload(true), b.reload(true)))}>
                        <Play />
                      </button>
                      <button className="btn btn-sm btn-ghost" title="编辑" onClick={() => setEditPol(p)}>
                        <Pencil />
                      </button>
                      <button className="btn btn-sm btn-ghost text-bad" title="删除" onClick={() => setDelPol(p)}>
                        <Trash2 />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="border-t border-line px-4 py-2.5 text-[12px] text-ink-3">
            <CalendarClock className="mr-1 inline h-3.5 w-3.5" />
            由面板后台按北京时间执行（面板需保持运行），备份名以 auto- 开头；超出保留份数时自动删除最旧的。
          </p>
        </Section>
      )}

      <Dialog
        open={Boolean(restore)}
        title="恢复为新卷"
        onClose={() => setRestore(null)}
        footer={
          <>
            <button className="btn" onClick={() => setRestore(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !ad}
              onClick={() =>
                restore &&
                run(
                  () => api2.restoreBackup(restore.account_id, restore.id, restore.region, { kind: restore.kind, availability_domain: ad, display_name: rname.trim() }),
                  restore.kind === 'boot' ? '正在恢复为新引导卷，可在「引导卷」页面查看，再用「重装系统」或救援模式使用' : '正在恢复为新块存储卷',
                  () => setRestore(null),
                )
              }
            >
              恢复
            </button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="新卷名称">
            <input className="input" value={rname} onChange={(e) => setRname(e.target.value)} />
          </Field>
          <Field label="可用域">
            <Select className="select" value={ad} onChange={(e) => setAd(e.target.value)} disabled={!ads}>
              {(ads ?? []).map((a) => (
                <option key={a} value={a}>
                  {shortAd(a)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="mt-3 text-[12px] text-ink-3">恢复会创建一个新卷，不会覆盖原卷；新卷同样占用 200 GB 免费存储额度。</p>
      </Dialog>

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除备份"
        description={del?.display_name}
        confirmLabel="删除"
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={() => del && run(() => api2.deleteBackup(del.account_id, del.id, del.region, del.kind), '已删除', () => (setDel(null), b.reload(true)))}
      >
        <p className="text-ink-2">删除后无法恢复。</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(delPol)}
        tone="danger"
        title="删除定时快照策略"
        description={delPol?.volume_name}
        confirmLabel="删除"
        onClose={() => setDelPol(null)}
        onConfirm={() => delPol && run(() => api2.deleteSnapshotPolicy(delPol.id!), '已删除策略', () => (setDelPol(null), pol.reload(true)))}
      >
        <p className="text-ink-2">已创建的备份会保留，需要的话请在「备份」里手动删除。</p>
      </ConfirmDialog>

      <SnapshotPolicyDialog policy={editPol} onClose={() => setEditPol(null)} onSaved={() => pol.reload(true)} />
    </>
  )
}
