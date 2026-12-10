import { useMemo, useState } from 'react'
import { Archive, CalendarClock, HardDrive, Maximize2, RefreshCw, Trash2 } from 'lucide-react'
import { SnapshotPolicyDialog, SnapshotTarget } from './SnapshotPolicyDialog'
import { api, BootVolumeInfo } from '../../api'
import { useApp } from '../../app/store'
import { fmtTime, shortAd } from '../../lib/format'
import { errMsg, useFanout } from '../../lib/hooks'
import { href, Route, setQuery } from '../../lib/router'
import { Badge, BulkBar, Copyable, EmptyState, ErrorsBanner, Field, FilterGroup, FilterPanel, LoadProgress, Meter, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'

type Row = BootVolumeInfo & { account_id: string }
const keyOf = (r: Row) => `${r.account_id}/${r.id}`
const FREE_GB = 200

export function BootVolumesPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const [attach, setAttach] = useState<string[]>(() => (route.query.get('orphaned') === '1' ? ['orphan'] : []))
  const [accs, setAccs] = useState<string[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [expandQuota, setExpandQuota] = useState(false)
  const [resize, setResize] = useState<Row | null>(null)
  const [size, setSize] = useState(100)
  const [del, setDel] = useState<Row[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [snap, setSnap] = useState<SnapshotTarget | null>(null)

  const ids = app.scopedIds
  const { rows, errors, loading, progress, reload } = useFanout('boot-volumes', ids, (id) => api.listBootVolumes(id))

  const usage = useMemo(() => {
    const m = new Map<string, number>()
    for (const r of rows) m.set(r.account_id, (m.get(r.account_id) ?? 0) + r.size_in_gbs)
    return m
  }, [rows])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return rows.filter((r) => {
      if (attach.length && !attach.includes(r.is_orphaned ? 'orphan' : 'attached')) return false
      if (accs.length && !accs.includes(r.account_id)) return false
      return !term || `${r.display_name} ${app.accountName(r.account_id)} ${r.availability_domain}`.toLowerCase().includes(term)
    })
  }, [rows, q, attach, accs, app])

  const backup = async (r: Row) => {
    try {
      await api.backupBootVolume(r.account_id, r.id, r.region)
      toast(`已开始为「${r.display_name}」创建快照`)
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    }
  }

  const doResize = async () => {
    if (!resize) return
    if (size <= resize.size_in_gbs) return toast('新容量必须大于当前容量（OCI 不支持缩容）', { isErr: true })
    setBusy(true)
    try {
      await api.resizeBootVolume(resize.account_id, resize.id, size, resize.region)
      toast(`「${resize.display_name}」已扩容到 ${size} GB`)
      setResize(null)
      reload()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const doDelete = async () => {
    if (!del) return
    setBusy(true)
    const res = await Promise.allSettled(del.map((r) => api.deleteBootVolume(r.account_id, r.id, r.region)))
    const ok = res.filter((x) => x.status === 'fulfilled').length
    const freed = del.filter((_, i) => res[i].status === 'fulfilled').reduce((s, r) => s + r.size_in_gbs, 0)
    toast(`已删除 ${ok} / ${del.length} 个孤立卷，释放 ${freed} GB`, { isErr: ok < del.length })
    setBusy(false)
    setDel(null)
    setSelected([])
    reload()
  }

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: '名称',
      lock: true,
      sortValue: (r) => r.display_name,
      cell: (r) => (
        <div className="min-w-0">
          <span className="block max-w-[170px] truncate font-medium" title={r.display_name}>
            {r.display_name}
          </span>
          <span className="text-[11px] text-ink-3">{shortAd(r.availability_domain)}</span>
        </div>
      ),
    },
    {
      id: 'attach',
      header: '挂载',
      sortValue: (r) => (r.is_orphaned ? 0 : 1),
      cell: (r) => (r.is_orphaned ? <Badge tone="warn" dot>孤立</Badge> : <Badge tone="good" dot>已挂载</Badge>),
    },
    {
      id: 'account',
      header: '账号',
      hidden: ids.length <= 1,
      sortValue: (r) => app.accountName(r.account_id),
      cell: (r) => (
        <a className="block max-w-[130px] truncate text-ink-2 hover:text-accent hover:underline" title={app.accountName(r.account_id)} href={href(`/identity/accounts/${encodeURIComponent(r.account_id)}`)}>
          {app.accountName(r.account_id)}
        </a>
      ),
    },
    { id: 'size', header: '容量', align: 'right', sortValue: (r) => r.size_in_gbs, cell: (r) => `${r.size_in_gbs}G` },
    { id: 'vpu', header: 'VPU', align: 'right', sortValue: (r) => r.vpus_per_gb, cell: (r) => r.vpus_per_gb },
    { id: 'state', header: '生命周期', hidden: true, sortValue: (r) => r.lifecycle_state, cell: (r) => <span className="text-ink-2">{r.lifecycle_state}</span> },
    {
      id: 'created',
      header: '创建时间',
      sortValue: (r) => r.time_created,
      cell: (r) => {
        const full = fmtTime(r.time_created)
        return (
          <span className="whitespace-nowrap text-[12px] text-ink-2" title={full}>
            {full.slice(0, 10)}
          </span>
        )
      },
    },
    { id: 'ocid', header: 'OCID', hidden: true, cell: (r) => <Copyable value={r.id} label="OCID" truncate={20} /> },
  ]

  const selectedRows = filtered.filter((r) => selected.includes(keyOf(r)))
  const orphanSel = selectedRows.filter((r) => r.is_orphaned)
  const orphanCount = rows.filter((r) => r.is_orphaned).length
  const projected = resize ? (usage.get(resize.account_id) ?? 0) - resize.size_in_gbs + size : 0

  return (
    <>
      <PageHeader
        icon={HardDrive}
        title="引导卷"
        description="每个账号的引导卷合计 200 GB 以内免费。实例终止或重装后留下的孤立卷会继续占用额度。"
        actions={
          <button className="btn" onClick={() => reload()} disabled={loading}>
            <RefreshCw className={loading ? 'animate-spin' : ''} /> 刷新
          </button>
        }
      />

      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />

      {ids.length === 1 && rows.length > 0 && (
        <div className="card mb-4 max-w-md p-4">
          <div className="mb-2 flex items-center justify-between text-[12px]">
            <span className="font-semibold text-ink-2">免费存储额度 · {app.accountName(ids[0])}</span>
            <span className="text-ink-3">单号上限 {FREE_GB} GB</span>
          </div>
          <Meter used={usage.get(ids[0]) ?? 0} limit={FREE_GB} unit="GB" />
        </div>
      )}

      {ids.length > 1 && rows.length > 0 && (() => {
        const failedIds = new Set(errors.map((e) => e.account_id))
        const perAcc = ids
          .map((id) => ({ id, name: app.accountName(id), used: usage.get(id) ?? 0, failed: failedIds.has(id) }))
          .sort((a, b) => (a.failed !== b.failed ? (a.failed ? 1 : -1) : b.used - a.used))
        const okAccs = perAcc.filter((a) => !a.failed)
        const totalUsed = okAccs.reduce((s, a) => s + a.used, 0)
        const totalLimit = okAccs.length * FREE_GB
        const overCnt = okAccs.filter((a) => a.used > FREE_GB).length
        const nearCnt = okAccs.filter((a) => a.used >= 180 && a.used <= FREE_GB).length
        const alertAccs = perAcc.filter((a) => a.failed || a.used >= 180)
        // Compact alert-first mode when > 3 accounts: default to showing only alert accounts (or top 3 if none)
        const compactMode = perAcc.length > 3
        const shown = expandQuota
          ? perAcc
          : compactMode
            ? alertAccs.length > 0
              ? alertAccs.slice(0, 8)
              : []
            : perAcc
        return (
          <div className="card mb-4 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-[13px]">
                <span className="font-semibold text-ink">多账号免费存储额度</span>
                <span className="text-ink-2">
                  总计 <b>{totalUsed}</b> / {totalLimit} GB（{okAccs.length} 个正常账号 × {FREE_GB} GB
                  {failedIds.size > 0 ? `，${failedIds.size} 个加载失败` : ''}）
                </span>
                {overCnt > 0 && <Badge tone="bad" dot>{overCnt} 个超 200G</Badge>}
                {nearCnt > 0 && <Badge tone="warn" dot>{nearCnt} 个接近上限</Badge>}
                {compactMode && !expandQuota && alertAccs.length === 0 && (
                  <Badge tone="good" dot>全部健康</Badge>
                )}
              </div>
              {compactMode && (
                <button type="button" className="link text-[12px]" onClick={() => setExpandQuota((v) => !v)}>
                  {expandQuota
                    ? '收起正常账号'
                    : alertAccs.length > 0
                      ? `展开全部 ${perAcc.length} 个账号`
                      : `查看全部 ${perAcc.length} 个账号`}
                </button>
              )}
            </div>
            {shown.length > 0 && (
              <div className={`mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 ${expandQuota && perAcc.length > 8 ? 'max-h-60 overflow-y-auto pr-1' : ''}`}>
                {shown.map((a) => {
                  const active = accs.length === 1 && accs[0] === a.id
                  return (
                    <button
                      key={a.id}
                      type="button"
                      disabled={a.failed}
                      onClick={() => setAccs(active ? [] : [a.id])}
                      className={`rounded-lg border p-2.5 text-left transition-colors ${
                        a.failed
                          ? 'cursor-not-allowed border-bad/25 bg-bad-soft/30 opacity-75'
                          : active
                            ? 'border-accent bg-accent-soft/40'
                            : 'border-line bg-surface-2 hover:border-line-strong'
                      }`}
                    >
                      <div className="mb-1 flex items-center justify-between gap-2 text-[12px]">
                        <span className="truncate font-medium text-ink">{a.name}</span>
                        {a.failed ? (
                          <span className="flex-none text-[11px] font-semibold text-bad">加载失败</span>
                        ) : a.used > FREE_GB ? (
                          <span className="flex-none text-[11px] font-semibold text-bad">超额</span>
                        ) : null}
                      </div>
                      {a.failed ? (
                        <div className="py-1 text-[12px] text-ink-3">无法获取引导卷用量</div>
                      ) : (
                        <Meter used={a.used} limit={FREE_GB} unit="GB" />
                      )}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )
      })()}

      {!loading && rows.length === 0 && errors.length === 0 ? (
        <EmptyState icon={HardDrive} title="没有引导卷">
          这个范围内的账号还没有创建过实例。
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel active={attach.length + accs.length > 0} onReset={() => (setAttach([]), setAccs([]))}>
            <FilterGroup
              title="挂载状态"
              value={attach}
              onChange={setAttach}
              options={[
                { id: 'attached', label: '已挂载', count: rows.length - orphanCount, tone: 'good' },
                { id: 'orphan', label: '孤立', count: orphanCount, tone: 'warn' },
              ]}
            />
            {ids.length > 1 && (
              <FilterGroup
                title="账号（已用 / 200 GB）"
                value={accs}
                onChange={setAccs}
                options={Array.from(usage.entries())
                  .sort((a, b) => b[1] - a[1])
                  .map(([id, gb]) => ({ id, label: `${app.accountName(id)}  ${gb}G`, tone: gb > FREE_GB ? 'bad' : gb >= 180 ? 'warn' : undefined }))}
              />
            )}
          </FilterPanel>
          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="boot-volumes"
              rows={filtered}
              columns={columns}
              rowKey={keyOf}
              loading={loading}
              selectable
              selected={selected}
              onSelect={setSelected}
              defaultSort={{ id: 'attach', dir: 1 }}
              rowMenu={(r) => [
                {
                  label: '扩容',
                  icon: Maximize2,
                  onSelect: () => {
                    setSize(Math.min(200, r.size_in_gbs + 50))
                    setResize(r)
                  },
                },
                { label: '立即备份', icon: Archive, onSelect: () => backup(r) },
                { label: '定时快照…', icon: CalendarClock, onSelect: () => setSnap({ account_id: r.account_id, region: r.region, volume_kind: 'boot', volume_id: r.id, volume_name: r.display_name }) },
                'sep',
                { label: '删除', icon: Trash2, danger: true, disabled: !r.is_orphaned, hint: r.is_orphaned ? undefined : '只能删除未挂载的孤立卷', onSelect: () => setDel([r]) },
              ]}
              toolbar={
                <>
                  <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、账号、可用域…" width={240} />
                  <BulkBar count={selectedRows.length} onClear={() => setSelected([])}>
                    <button className="btn btn-sm btn-danger-ghost" disabled={!orphanSel.length} onClick={() => setDel(orphanSel)}>
                      <Trash2 /> 删除孤立卷（{orphanSel.length}）
                    </button>
                  </BulkBar>
                </>
              }
            />
          </div>
        </div>
      )}

      <Dialog
        open={Boolean(resize)}
        title="扩容引导卷"
        description={resize && `${resize.display_name} · 当前 ${resize.size_in_gbs} GB（只能调大）`}
        onClose={() => setResize(null)}
        footer={
          <>
            <button className="btn" onClick={() => setResize(null)}>
              取消
            </button>
            <button className="btn btn-primary" onClick={doResize} disabled={busy || !resize || size <= resize.size_in_gbs}>
              扩容到 {size} GB
            </button>
          </>
        }
      >
        <div className="mb-3 flex gap-2">
          {[100, 150, 200].map((n) => (
            <button key={n} type="button" className={`btn btn-sm ${size === n ? 'btn-primary' : ''}`} disabled={!resize || n <= resize.size_in_gbs} onClick={() => setSize(n)}>
              {n} GB
            </button>
          ))}
        </div>
        <Field label="新容量 (GB)">
          <input type="number" min={(resize?.size_in_gbs ?? 50) + 1} max={32768} value={size} onChange={(e) => setSize(Number(e.target.value))} className="input" />
        </Field>
        <p className={`mt-3 rounded-md px-3 py-2 text-[12px] ${projected > FREE_GB ? 'bg-warn-soft text-warn' : 'bg-surface-2 text-ink-2'}`}>
          扩容后该账号引导卷合计 <b>{projected} / {FREE_GB} GB</b>
          {projected > FREE_GB ? '，超出免费额度会产生费用。' : '，仍在免费额度内。'}
        </p>
        <p className="mt-2 text-[12px] text-ink-3">扩容后需要在系统内扩展分区（如 growpart + resize2fs），或重启让 cloud-init 自动扩展。</p>
      </Dialog>

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除孤立引导卷"
        description={del && `将永久删除 ${del.length} 个卷，释放 ${del.reduce((s, r) => s + r.size_in_gbs, 0)} GB。`}
        confirmLabel="删除"
        busy={busy}
        requireText={del && del.length === 1 ? del[0].display_name : del ? `删除 ${del.length} 个` : undefined}
        onClose={() => setDel(null)}
        onConfirm={doDelete}
      >
        <p className="text-ink-2">数据无法恢复，如需保留请先创建快照。</p>
      </ConfirmDialog>
      <SnapshotPolicyDialog target={snap} onClose={() => setSnap(null)} />
    </>
  )
}
