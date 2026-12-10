import { useMemo, useState } from 'react'
import { Image, Pencil, RefreshCw, Trash2 } from 'lucide-react'
import { api2, CustomImageInfo } from '../../api2'
import { useApp } from '../../app/store'
import { fmtTime } from '../../lib/format'
import { errMsg, useFanout } from '../../lib/hooks'
import { Route, setQuery } from '../../lib/router'
import { EmptyState, ErrorsBanner, Field, LoadProgress, PageHeader, SearchInput, StateBadge } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { Select } from '../../ui/Select'
import { useToast } from '../../ui/toast'

type Row = CustomImageInfo & { account_id: string }

export function ImagesPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const [accFilter, setAccFilter] = useState('ALL')
  const ids = app.scopedIds
  const { rows: rawRows, errors, loading, progress, reload } = useFanout('images', ids, (id) => api2.listImages(id))
  const rows = useMemo(
    () =>
      rawRows.filter(
        (r) =>
          (accFilter === 'ALL' || r.account_id === accFilter) &&
          (!q || `${r.display_name} ${r.operating_system} ${app.accountName(r.account_id)}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [rawRows, accFilter, q, app],
  )
  const [ren, setRen] = useState<Row | null>(null)
  const [name, setName] = useState('')
  const [del, setDel] = useState<Row | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try {
      await fn()
      toast(ok)
      reload()
      return true
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      return false
    } finally {
      setBusy(false)
    }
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
    { id: 'state', header: '状态', cell: (r) => <StateBadge state={r.lifecycle_state} /> },
    { id: 'os', header: '系统', sortValue: (r) => r.operating_system, cell: (r) => `${r.operating_system} ${r.operating_system_version}` },
    { id: 'size', header: '大小', align: 'right', sortValue: (r) => r.size_in_mbs, cell: (r) => (r.size_in_mbs ? `${(r.size_in_mbs / 1024).toFixed(1)} GB` : '—') },
    { id: 'created', header: '创建时间', sortValue: (r) => r.time_created, cell: (r) => <span className="text-ink-2">{fmtTime(r.time_created)}</span> },
  ]

  return (
    <>
      <PageHeader
        icon={Image}
        title="自定义镜像"
        description="从现有实例制作的系统镜像，可用于创建实例或重装系统，把配置好的环境快速复制到新机器。"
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
            <button className="btn" onClick={() => reload()} disabled={loading}>
              <RefreshCw className={loading ? 'animate-spin' : ''} /> 刷新
            </button>
          </>
        }
      />
      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />
      {!loading && rawRows.length === 0 && errors.length === 0 ? (
        <EmptyState icon={Image} title="还没有自定义镜像">
          在实例的「…」菜单里选择「创建自定义镜像」。
        </EmptyState>
      ) : (
        <DataTable
          storageKey="images"
          rows={rows}
          columns={columns}
          rowKey={(r) => `${r.account_id}/${r.id}`}
          loading={loading && rawRows.length === 0}
          defaultSort={{ id: 'created', dir: -1 }}
          toolbar={<SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、系统…" width={220} />}
          rowMenu={(r) => [
            { label: '重命名', icon: Pencil, onSelect: () => (setRen(r), setName(r.display_name)) },
            'sep',
            { label: '删除', icon: Trash2, danger: true, onSelect: () => setDel(r) },
          ]}
        />
      )}
      <Dialog
        open={Boolean(ren)}
        title="重命名镜像"
        onClose={() => setRen(null)}
        footer={
          <>
            <button className="btn" onClick={() => setRen(null)}>
              取消
            </button>
            <button className="btn btn-primary" disabled={busy || !name.trim()} onClick={async () => ren && (await run(() => api2.renameImage(ren.account_id, ren.id, ren.region, name.trim()), '已重命名')) && setRen(null)}>
              保存
            </button>
          </>
        }
      >
        <Field label="名称">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
        </Field>
      </Dialog>
      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除镜像"
        description={del?.display_name}
        confirmLabel="删除"
        requireText={del?.display_name}
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={async () => del && (await run(() => api2.deleteImage(del.account_id, del.id, del.region), '已删除')) && setDel(null)}
      >
        <p className="text-ink-2">已用该镜像创建的实例不受影响。</p>
      </ConfirmDialog>
    </>
  )
}
