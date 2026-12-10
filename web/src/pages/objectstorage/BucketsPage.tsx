import { useMemo, useState } from 'react'
import { Globe, Lock, Package, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { api2, BucketInfo, fmtBytes } from '../../api2'
import { useApp } from '../../app/store'
import { fmtTime } from '../../lib/format'
import { errMsg, useFanout } from '../../lib/hooks'
import { href, navigate, Route, setQuery } from '../../lib/router'
import { Badge, EmptyState, ErrorsBanner, Field, LoadProgress, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { Select } from '../../ui/Select'
import { useToast } from '../../ui/toast'
import { AccRegionFields, useAccRegion } from '../../ui/AccRegion'

type Row = BucketInfo & { account_id: string }
export const bucketPath = (r: { account_id: string; region: string; name: string }) =>
  `/storage/buckets/${r.account_id}/${r.region}/${encodeURIComponent(r.name)}`
export const ACCESS: Record<string, string> = { NoPublicAccess: '私有', ObjectRead: '公开（可列目录）', ObjectReadWithoutList: '公开（不可列目录）' }

export function BucketsPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const [accFilter, setAccFilter] = useState('ALL')
  const ids = app.scopedIds
  const { rows: rawRows, errors, loading, progress, reload } = useFanout('buckets', ids, (id) => api2.listBuckets(id))
  const rows = useMemo(
    () =>
      rawRows.filter(
        (r) =>
          (accFilter === 'ALL' || r.account_id === accFilter) &&
          (!q || `${r.name} ${app.accountName(r.account_id)}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [rawRows, accFilter, q, app],
  )
  const [create, setCreate] = useState(false)
  const [del, setDel] = useState<Row | null>(null)
  const [busy, setBusy] = useState(false)
  const total = rawRows.reduce((s, r) => s + (r.approximate_size ?? 0), 0)

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: '名称',
      lock: true,
      sortValue: (r) => r.name,
      cell: (r) => (
        <div>
          <a className="link font-medium" href={href(bucketPath(r))}>
            {r.name}
          </a>
          <span className="block text-[12px] text-ink-3">
            {app.accountName(r.account_id)} · {r.region}
          </span>
        </div>
      ),
    },
    {
      id: 'access',
      header: '访问',
      cell: (r) =>
        r.public_access_type === 'NoPublicAccess' ? (
          <Badge>
            <Lock className="h-3 w-3" /> 私有
          </Badge>
        ) : (
          <Badge tone="warn">
            <Globe className="h-3 w-3" /> 公开
          </Badge>
        ),
    },
    { id: 'tier', header: '存储层', cell: (r) => (r.storage_tier === 'Archive' ? '归档' : '标准') },
    { id: 'count', header: '对象数', align: 'right', sortValue: (r) => r.approximate_count ?? 0, cell: (r) => r.approximate_count ?? '—' },
    { id: 'size', header: '大小', align: 'right', sortValue: (r) => r.approximate_size ?? 0, cell: (r) => fmtBytes(r.approximate_size) },
    { id: 'created', header: '创建时间', sortValue: (r) => r.time_created, cell: (r) => <span className="text-ink-2">{fmtTime(r.time_created)}</span> },
  ]

  return (
    <>
      <PageHeader
        icon={Package}
        title="对象存储"
        description={`存放文件、备份、静态资源的存储桶。Always Free 包含标准 + 归档合计 20 GB 与每月 5 万次 API 请求。当前共用 ${fmtBytes(total)}（统计有延迟）。`}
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
            <button className="btn btn-primary" onClick={() => setCreate(true)}>
              <Plus /> 创建存储桶
            </button>
          </>
        }
      />
      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />
      {!loading && rawRows.length === 0 && errors.length === 0 ? (
        <EmptyState
          icon={Package}
          title="还没有存储桶"
          action={
            <button className="btn btn-primary" onClick={() => setCreate(true)}>
              <Plus /> 创建存储桶
            </button>
          }
        />
      ) : (
        <DataTable
          storageKey="buckets"
          rows={rows}
          columns={columns}
          rowKey={(r) => `${r.account_id}/${r.region}/${r.name}`}
          loading={loading && rawRows.length === 0}
          onRowClick={(r) => navigate(bucketPath(r))}
          defaultSort={{ id: 'name', dir: 1 }}
          toolbar={<SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="存储桶名称…" width={220} />}
          rowMenu={(r) => [{ label: '删除', icon: Trash2, danger: true, onSelect: () => setDel(r) }]}
        />
      )}
      <CreateBucketDialog open={create} onClose={() => setCreate(false)} onDone={() => reload()} />
      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除存储桶"
        description={del?.name}
        confirmLabel="删除"
        requireText={del?.name}
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={async () => {
          if (!del) return
          setBusy(true)
          try {
            await api2.deleteBucket(del.account_id, del.name, del.region)
            toast('已删除')
            setDel(null)
            reload()
          } catch (e) {
            toast(errMsg(e), { isErr: true })
          } finally {
            setBusy(false)
          }
        }}
      >
        <p className="text-ink-2">存储桶必须为空（没有对象和预授权链接）才能删除。</p>
      </ConfirmDialog>
    </>
  )
}

function CreateBucketDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const s = useAccRegion(open)
  const [name, setName] = useState('')
  const [pub, setPub] = useState(false)
  const [archive, setArchive] = useState(false)
  const [busy, setBusy] = useState(false)
  return (
    <Dialog
      open={open}
      title="创建存储桶"
      width={520}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !name.trim()}
            onClick={async () => {
              setBusy(true)
              try {
                await api2.createBucket(s.accountId, s.region, { name: name.trim(), public: pub, archive })
                toast('存储桶已创建')
                onDone()
                onClose()
                setName('')
              } catch (e) {
                toast(errMsg(e), { isErr: true })
              } finally {
                setBusy(false)
              }
            }}
          >
            创建
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <AccRegionFields s={s} />
        <Field label="名称" hint="字母、数字、- _ .，同一租户内唯一">
          <input className="input mono" value={name} onChange={(e) => setName(e.target.value)} data-autofocus />
        </Field>
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={pub} onChange={(e) => setPub(e.target.checked)} />
          <span>
            公开读取<span className="block text-[12px] text-ink-3">任何人都能通过链接下载对象（但不能列出目录）。也可以保持私有，用预授权链接分享单个文件。</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-[13px]">
          <input type="checkbox" className="mt-0.5" checked={archive} onChange={(e) => setArchive(e.target.checked)} />
          <span>
            归档存储层<span className="block text-[12px] text-ink-3">更便宜，但读取前需要先恢复（约 1 小时），适合长期冷备份。创建后不可更改。</span>
          </span>
        </label>
      </div>
    </Dialog>
  )
}
