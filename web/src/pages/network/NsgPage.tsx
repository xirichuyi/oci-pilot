import { useEffect, useMemo, useState } from 'react'
import { Plus, RefreshCw, ShieldHalf, Trash2 } from 'lucide-react'
import { api2, NsgInfo, VcnInfo } from '../../api2'
import { useApp } from '../../app/store'
import { fmtTime } from '../../lib/format'
import { errMsg, useFanout } from '../../lib/hooks'
import { Route, setQuery } from '../../lib/router'
import { EmptyState, ErrorsBanner, Field, LoadProgress, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { AccRegionFields, useAccRegion } from '../../ui/AccRegion'
import { RuleEditor } from './RuleEditor'
import { Select } from '../../ui/Select'

type Row = NsgInfo & { account_id: string }

export function NsgPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const [accFilter, setAccFilter] = useState('ALL')
  const ids = app.scopedIds
  const { rows: rawRows, errors, loading, progress, reload } = useFanout('nsgs', ids, (id) => api2.listNsgs(id))
  const rows = useMemo(
    () =>
      rawRows.filter(
        (r) =>
          (accFilter === 'ALL' || r.account_id === accFilter) &&
          (!q || `${r.display_name} ${r.vcn_name} ${app.accountName(r.account_id)}`.toLowerCase().includes(q.toLowerCase())),
      ),
    [rawRows, accFilter, q, app],
  )
  const [edit, setEdit] = useState<Row | null>(null)
  const [create, setCreate] = useState(false)
  const [del, setDel] = useState<Row | null>(null)

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: '名称',
      lock: true,
      sortValue: (r) => r.display_name,
      cell: (r) => (
        <div>
          <button className="link text-left font-medium" onClick={() => setEdit(r)}>
            {r.display_name}
          </button>
          <span className="block text-[12px] text-ink-3">
            {app.accountName(r.account_id)} · {r.region}
          </span>
        </div>
      ),
    },
    { id: 'vcn', header: 'VCN', cell: (r) => r.vcn_name || '—' },
    { id: 'in', header: '入站规则', align: 'right', sortValue: (r) => r.ingress_rules.length, cell: (r) => r.ingress_rules.length },
    { id: 'out', header: '出站规则', align: 'right', sortValue: (r) => r.egress_rules.length, cell: (r) => r.egress_rules.length },
    { id: 'vnics', header: '关联网卡', align: 'right', sortValue: (r) => r.vnic_count, cell: (r) => r.vnic_count },
    { id: 'created', header: '创建时间', sortValue: (r) => r.time_created, cell: (r) => <span className="text-ink-2">{fmtTime(r.time_created)}</span> },
  ]

  return (
    <>
      <PageHeader
        icon={ShieldHalf}
        title="网络安全组"
        description="作用在单块网卡上的防火墙规则，比安全列表更精细：同一子网里的不同实例可以开放不同端口。在实例「网卡与 IP」页里关联。"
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
              <Plus /> 创建安全组
            </button>
          </>
        }
      />
      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />
      {!loading && rawRows.length === 0 && errors.length === 0 ? (
        <EmptyState
          icon={ShieldHalf}
          title="还没有网络安全组"
          action={
            <button className="btn btn-primary" onClick={() => setCreate(true)}>
              <Plus /> 创建安全组
            </button>
          }
        />
      ) : (
        <DataTable
          storageKey="nsgs"
          rows={rows}
          columns={columns}
          rowKey={(r) => `${r.account_id}/${r.id}`}
          loading={loading && rawRows.length === 0}
          onRowClick={setEdit}
          defaultSort={{ id: 'name', dir: 1 }}
          toolbar={<SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、VCN…" width={220} />}
          rowMenu={(r) => [{ label: '删除', icon: Trash2, danger: true, onSelect: () => setDel(r) }]}
        />
      )}
      <RuleEditor
        target={edit}
        accountName={edit ? app.accountName(edit.account_id) : ''}
        limit={120}
        onClose={() => setEdit(null)}
        onSave={(ingress, egress) => api2.replaceNsgRules(edit!.account_id, edit!.id, edit!.region, ingress, egress)}
        onSaved={() => {
          setEdit(null)
          reload()
        }}
      />
      <CreateNsgDialog open={create} onClose={() => setCreate(false)} onDone={() => reload()} />
      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除网络安全组"
        description={del?.display_name}
        confirmLabel="删除"
        onClose={() => setDel(null)}
        onConfirm={() =>
          del &&
          api2
            .deleteNsg(del.account_id, del.id, del.region)
            .then(() => (toast('已删除'), setDel(null), reload()))
            .catch((e) => toast(errMsg(e), { isErr: true }))
        }
      >
        <p className="text-ink-2">需要先在所有关联网卡上取消这个安全组。</p>
      </ConfirmDialog>
    </>
  )
}

function CreateNsgDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const s = useAccRegion(open)
  const [vcns, setVcns] = useState<VcnInfo[] | null>(null)
  const [vcn, setVcn] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open || !s.accountId || !s.region) return
    setVcns(null)
    api2
      .listVcns(s.accountId, s.region)
      .then((l) => (setVcns(l), setVcn(l[0]?.id ?? '')))
      .catch(() => setVcns([]))
  }, [open, s.accountId, s.region])
  return (
    <Dialog
      open={open}
      title="创建网络安全组"
      width={520}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button
            className="btn btn-primary"
            disabled={busy || !vcn || !name.trim()}
            onClick={async () => {
              setBusy(true)
              try {
                await api2.createNsg(s.accountId, s.region, vcn, name.trim())
                toast('已创建，点击名称添加规则')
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
        <Field label="VCN">
          <Select className="select" value={vcn} onChange={(e) => setVcn(e.target.value)} disabled={!vcns}>
            {vcns?.length === 0 && <option value="">该区域没有 VCN</option>}
            {(vcns ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.display_name} · {v.cidr_block}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="名称">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="例如 web-ports" />
        </Field>
      </div>
    </Dialog>
  )
}
