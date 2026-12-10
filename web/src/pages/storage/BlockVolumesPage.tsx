import { useEffect, useMemo, useState } from 'react'
import { Archive, CalendarClock, Database, Link2, Maximize2, Plus, RefreshCw, Trash2, Unlink } from 'lucide-react'
import { api2, BlockVolumeInfo } from '../../api2'
import { useApp } from '../../app/store'
import { fmtTime, shortAd } from '../../lib/format'
import { errMsg, useFanout } from '../../lib/hooks'
import { href, Route, setQuery } from '../../lib/router'
import { Badge, EmptyState, ErrorsBanner, Field, FilterGroup, FilterPanel, LoadProgress, PageHeader, SearchInput, StateBadge } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { AccRegionFields, useAccRegion } from '../../ui/AccRegion'
import { useAccountInstances } from '../network/ReservedIpsPage'
import { instPath } from '../instances/actions'
import { SnapshotPolicyDialog, SnapshotTarget } from './SnapshotPolicyDialog'
import { Select } from '../../ui/Select'

type Row = BlockVolumeInfo & { account_id: string }
const PERF: Record<number, string> = { 0: '低成本', 10: '均衡', 20: '高性能', 30: '超高性能' }

export function BlockVolumesPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const creating = route.query.get('create') === '1'
  const [att, setAtt] = useState<string[]>([])
  const [accFilter, setAccFilter] = useState('ALL')
  const [edit, setEdit] = useState<Row | null>(null)
  const [size, setSize] = useState(50)
  const [vpus, setVpus] = useState(10)
  const [attachFor, setAttachFor] = useState<Row | null>(null)
  const [attachInst, setAttachInst] = useState('')
  const [detach, setDetach] = useState<Row | null>(null)
  const [del, setDel] = useState<Row | null>(null)
  const [snap, setSnap] = useState<SnapshotTarget | null>(null)
  const [busy, setBusy] = useState(false)

  const ids = app.scopedIds
  const { rows, errors, loading, progress, reload } = useFanout('block-volumes', ids, (id) => api2.listBlockVolumes(id))
  const filtered = useMemo(() => {
    const t = q.trim().toLowerCase()
    return rows.filter((r) => {
      if (accFilter !== 'ALL' && r.account_id !== accFilter) return false
      if (att.length && !att.includes(r.attachment_id ? 'on' : 'off')) return false
      return !t || `${r.display_name} ${r.attached_instance_name ?? ''} ${app.accountName(r.account_id)} ${r.region}`.toLowerCase().includes(t)
    })
  }, [rows, q, att, accFilter, app])

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try {
      await fn()
      toast(ok)
      window.setTimeout(() => reload(), 1500)
      return true
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      return false
    } finally {
      setBusy(false)
    }
  }

  const peers = useAccountInstances(attachFor?.account_id ?? '', attachFor?.region ?? '')
  const attachable = (peers ?? []).filter((i) => attachFor && i.availability_domain === attachFor.availability_domain && i.lifecycle_state !== 'TERMINATED')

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
    { id: 'state', header: '状态', sortValue: (r) => r.lifecycle_state, cell: (r) => <StateBadge state={r.lifecycle_state} /> },
    { id: 'size', header: '容量', align: 'right', sortValue: (r) => r.size_in_gbs, cell: (r) => `${r.size_in_gbs} GB` },
    { id: 'perf', header: '性能', cell: (r) => <span className="text-ink-2">{PERF[r.vpus_per_gb] ?? `${r.vpus_per_gb} VPU`}</span> },
    {
      id: 'att',
      header: '挂载到',
      sortValue: (r) => r.attached_instance_name ?? '',
      cell: (r) =>
        r.attached_instance_id ? (
          <span>
            <a className="link" href={href(instPath({ account_id: r.account_id, id: r.attached_instance_id }))}>
              {r.attached_instance_name ?? r.attached_instance_id.slice(-8)}
            </a>
            {r.attachment_state !== 'ATTACHED' && <span className="ml-1 text-[12px] text-ink-3">{r.attachment_state}</span>}
            {r.device && <span className="mono ml-1 text-[12px] text-ink-3">{r.device}</span>}
          </span>
        ) : (
          <Badge>未挂载</Badge>
        ),
    },
    { id: 'ad', header: '可用域', cell: (r) => shortAd(r.availability_domain) },
    { id: 'created', header: '创建时间', sortValue: (r) => r.time_created, cell: (r) => <span className="text-ink-2">{fmtTime(r.time_created)}</span> },
  ]

  return (
    <>
      <PageHeader
        icon={Database}
        title="块存储卷"
        description="可挂载到实例的数据盘，与引导卷共享 Always Free 的 200 GB 总额度。卷只能挂到同一可用域的实例。"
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
            <button className="btn btn-primary" onClick={() => setQuery({ create: '1' })}>
              <Plus /> 创建块存储卷
            </button>
          </>
        }
      />
      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />
      {!loading && rows.length === 0 && errors.length === 0 ? (
        <EmptyState
          icon={Database}
          title="还没有块存储卷"
          action={
            <button className="btn btn-primary" onClick={() => setQuery({ create: '1' })}>
              <Plus /> 创建块存储卷
            </button>
          }
        >
          引导卷空间不够时，可以单独创建数据盘挂到实例上。
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel active={att.length > 0} onReset={() => setAtt([])}>
            <FilterGroup
              title="挂载"
              value={att}
              onChange={setAtt}
              options={[
                { id: 'on', label: '已挂载', count: rows.filter((r) => r.attachment_id).length },
                { id: 'off', label: '未挂载', count: rows.filter((r) => !r.attachment_id).length },
              ]}
            />
          </FilterPanel>
          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="block-volumes"
              rows={filtered}
              columns={columns}
              rowKey={(r) => `${r.account_id}/${r.id}`}
              loading={loading && rows.length === 0}
              defaultSort={{ id: 'created', dir: -1 }}
              toolbar={<SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、实例、账号…" width={220} />}
              rowMenu={(r) => [
                r.attachment_id
                  ? { label: '卸载', icon: Unlink, onSelect: () => setDetach(r) }
                  : { label: '挂载到实例', icon: Link2, onSelect: () => (setAttachFor(r), setAttachInst('')) },
                { label: '扩容 / 调整性能', icon: Maximize2, onSelect: () => (setEdit(r), setSize(r.size_in_gbs), setVpus(r.vpus_per_gb)) },
                'sep',
                { label: '立即备份', icon: Archive, onSelect: () => run(() => api2.createBackup(r.account_id, r.region, { kind: 'block', volume_id: r.id, display_name: `${r.display_name}-${new Date().toISOString().slice(0, 10)}` }), '已开始备份') },
                { label: '定时快照…', icon: CalendarClock, onSelect: () => setSnap({ account_id: r.account_id, region: r.region, volume_kind: 'block', volume_id: r.id, volume_name: r.display_name }) },
                'sep',
                { label: '删除', icon: Trash2, danger: true, disabled: Boolean(r.attachment_id), hint: r.attachment_id ? '先卸载' : undefined, onSelect: () => setDel(r) },
              ]}
            />
          </div>
        </div>
      )}

      <CreateVolumeDialog open={creating} onClose={() => setQuery({ create: null })} onDone={() => window.setTimeout(() => reload(true), 1500)} />

      <Dialog
        open={Boolean(edit)}
        title="扩容 / 调整性能"
        onClose={() => setEdit(null)}
        footer={
          <>
            <button className="btn" onClick={() => setEdit(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !edit || size < edit.size_in_gbs}
              onClick={async () => {
                if (!edit) return
                const p: { size_in_gbs?: number; vpus_per_gb?: number } = {}
                if (size !== edit.size_in_gbs) p.size_in_gbs = size
                if (vpus !== edit.vpus_per_gb) p.vpus_per_gb = vpus
                if (await run(() => api2.updateBlockVolume(edit.account_id, edit.id, edit.region, p), '已提交，扩容后需要在系统内扩展分区')) setEdit(null)
              }}
            >
              保存
            </button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-3">
          <Field label="容量 (GB)" hint="只能扩大，不能缩小">
            <input type="number" className="input" min={edit?.size_in_gbs} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </Field>
          <Field label="性能">
            <Select className="select" value={vpus} onChange={(e) => setVpus(Number(e.target.value))}>
              {[0, 10, 20, 30].map((v) => (
                <option key={v} value={v}>
                  {PERF[v]}（{v} VPU/GB）
                </option>
              ))}
            </Select>
          </Field>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(attachFor)}
        title="挂载到实例"
        onClose={() => setAttachFor(null)}
        footer={
          <>
            <button className="btn" onClick={() => setAttachFor(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !attachInst}
              onClick={async () => {
                if (attachFor && (await run(() => api2.attachVolume(attachFor.account_id, attachFor.id, attachFor.region, attachInst), '已提交挂载，在实例内执行 lsblk 查看'))) setAttachFor(null)
              }}
            >
              挂载
            </button>
          </>
        }
      >
        <Field label={`实例（${attachFor ? shortAd(attachFor.availability_domain) : ''}）`}>
          <Select className="select" value={attachInst} onChange={(e) => setAttachInst(e.target.value)} disabled={!peers}>
            <option value="">{peers ? (attachable.length ? '选择实例…' : '同可用域没有实例') : '加载中…'}</option>
            {attachable.map((i) => (
              <option key={i.id} value={i.id}>
                {i.display_name}
              </option>
            ))}
          </Select>
        </Field>
        <p className="mt-2 text-[12px] text-ink-3">以半虚拟化（paravirtualized）方式挂载，无需在实例内执行 iSCSI 命令。</p>
      </Dialog>

      <ConfirmDialog
        open={Boolean(detach)}
        title="卸载块存储卷"
        description={detach?.display_name}
        confirmLabel="卸载"
        busy={busy}
        onClose={() => setDetach(null)}
        onConfirm={async () => {
          if (detach?.attachment_id && (await run(() => api2.detachVolume(detach.account_id, detach.attachment_id!, detach.region), '已提交卸载'))) setDetach(null)
        }}
      >
        <p className="text-ink-2">请先在实例内 umount 该磁盘并从 /etc/fstab 移除，否则可能导致数据损坏或开机卡住。</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除块存储卷"
        description={del?.display_name}
        confirmLabel="删除"
        requireText={del?.display_name}
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={async () => {
          if (del && (await run(() => api2.deleteBlockVolume(del.account_id, del.id, del.region), '已删除'))) setDel(null)
        }}
      >
        <p className="text-ink-2">卷上的数据将永久丢失（已有的备份不受影响）。</p>
      </ConfirmDialog>

      <SnapshotPolicyDialog target={snap} onClose={() => setSnap(null)} />
    </>
  )
}

function CreateVolumeDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const s = useAccRegion(open, { withAd: true })
  const [name, setName] = useState('')
  const [size, setSize] = useState(50)
  const [vpus, setVpus] = useState(10)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (open) setName(`data-${new Date().toISOString().slice(5, 10).replace('-', '')}`)
  }, [open])
  return (
    <Dialog
      open={open}
      title="创建块存储卷"
      width={560}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !s.ad || !name.trim()}
            onClick={async () => {
              setBusy(true)
              try {
                await api2.createBlockVolume(s.accountId, s.region, { availability_domain: s.ad, display_name: name.trim(), size_in_gbs: size, vpus_per_gb: vpus })
                toast('块存储卷创建中')
                onDone()
                onClose()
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
        <AccRegionFields s={s} withAd />
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="名称">
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
          </Field>
          <Field label="容量 (GB)" hint="最小 50 GB">
            <input type="number" className="input" min={50} value={size} onChange={(e) => setSize(Number(e.target.value))} />
          </Field>
          <Field label="性能">
            <Select className="select" value={vpus} onChange={(e) => setVpus(Number(e.target.value))}>
              {[0, 10, 20, 30].map((v) => (
                <option key={v} value={v}>
                  {PERF[v]}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <p className="text-[12px] text-ink-3">Always Free：引导卷 + 块存储卷合计 200 GB 内免费，超出按量计费。</p>
      </div>
    </Dialog>
  )
}
