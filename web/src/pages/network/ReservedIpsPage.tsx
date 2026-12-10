import { useEffect, useMemo, useState } from 'react'
import { Copy, Globe, Link2, Plus, RefreshCw, Trash2, Unlink } from 'lucide-react'
import { api, InstanceInfo, PublicIpInfo } from '../../api'
import { useApp } from '../../app/store'
import { fmtTime } from '../../lib/format'
import { copyText, errMsg, useFanout } from '../../lib/hooks'
import { href, Route, setQuery } from '../../lib/router'
import { Badge, EmptyState, ErrorsBanner, Field, FilterGroup, FilterPanel, LoadProgress, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { instPath } from '../instances/actions'
import { Select } from '../../ui/Select'

type Row = PublicIpInfo & { account_id: string }

export function ReservedIpsPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const [status, setStatus] = useState<string[]>([])
  const [regions, setRegions] = useState<string[]>([])
  const [accFilter, setAccFilter] = useState('ALL')
  const [create, setCreate] = useState(false)
  const [bind, setBind] = useState<Row | null>(null)
  const [unbind, setUnbind] = useState<Row | null>(null)
  const [giveEphemeral, setGiveEphemeral] = useState(true)
  const [del, setDel] = useState<Row | null>(null)
  const [busy, setBusy] = useState(false)

  const ids = app.scopedIds
  const { rows, errors, loading, progress, reload } = useFanout('public-ips', ids, (id) => api.listPublicIps(id))

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return rows.filter((r) => {
      if (accFilter !== 'ALL' && r.account_id !== accFilter) return false
      if (status.length && !status.includes(r.assigned_instance_id ? 'bound' : 'free')) return false
      if (regions.length && !regions.includes(r.region)) return false
      return !term || `${r.ip_address} ${r.display_name} ${r.assigned_instance_name ?? ''} ${app.accountName(r.account_id)}`.toLowerCase().includes(term)
    })
  }, [rows, q, accFilter, status, regions, app])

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
      id: 'ip',
      header: 'IP 地址',
      lock: true,
      sortValue: (r) => r.ip_address,
      cell: (r) => (
        <div>
          <span className="mono font-medium">{r.ip_address}</span>
          <span className="block text-[12px] text-ink-3">{r.display_name}</span>
        </div>
      ),
    },
    {
      id: 'bound',
      header: '绑定实例',
      sortValue: (r) => r.assigned_instance_name ?? '',
      cell: (r) =>
        r.assigned_instance_id ? (
          <a className="link" href={href(instPath({ account_id: r.account_id, id: r.assigned_instance_id }))}>
            {r.assigned_instance_name || '实例'}
          </a>
        ) : (
          <Badge tone="warn">空闲</Badge>
        ),
    },
    { id: 'region', header: '区域', sortValue: (r) => r.region, cell: (r) => <span className="text-ink-2">{r.region}</span> },
    { id: 'account', header: '账号', hidden: ids.length <= 1, sortValue: (r) => app.accountName(r.account_id), cell: (r) => app.accountName(r.account_id) },
    { id: 'state', header: '状态', hidden: true, cell: (r) => r.lifecycle_state },
    { id: 'created', header: '创建时间', sortValue: (r) => r.time_created, cell: (r) => <span className="text-ink-2">{fmtTime(r.time_created)}</span> },
  ]

  return (
    <>
      <PageHeader
        icon={Globe}
        title="保留公网 IP"
        description="保留 IP 不随实例终止而释放，可以在同区域的实例之间随时换绑，实现业务 IP 不变的迁移。空闲的保留 IP 也会占用配额。"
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
              <Plus /> 创建保留 IP
            </button>
          </>
        }
      />
      <LoadProgress done={progress.done} total={progress.total} loading={loading} />
      <ErrorsBanner errors={errors} label={app.accountName} onRetry={reload} />

      {!loading && rows.length === 0 && errors.length === 0 ? (
        <EmptyState
          icon={Globe}
          title="还没有保留 IP"
          action={
            <button className="btn btn-primary" onClick={() => setCreate(true)}>
              <Plus /> 创建保留 IP
            </button>
          }
        >
          也可以在实例的「…」菜单里选择「绑定保留 IP」，一步完成创建与绑定。
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel
            active={status.length + regions.length > 0}
            onReset={() => {
              setStatus([])
              setRegions([])
            }}
          >
            <FilterGroup
              title="绑定状态"
              value={status}
              onChange={setStatus}
              options={[
                { id: 'bound', label: '已绑定', count: rows.filter((r) => r.assigned_instance_id).length, tone: 'good' as const },
                { id: 'free', label: '空闲', count: rows.filter((r) => !r.assigned_instance_id).length, tone: 'warn' as const },
              ]}
            />
            <FilterGroup
              title="区域"
              value={regions}
              onChange={setRegions}
              options={Array.from(new Set(rows.map((r) => r.region))).map((id) => ({ id, label: id, count: rows.filter((r) => r.region === id).length }))}
            />
          </FilterPanel>
          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="reserved-ips"
              rows={filtered}
              columns={columns}
              rowKey={(r) => r.id}
              loading={loading}
              defaultSort={{ id: 'ip', dir: 1 }}
              rowMenu={(r) => [
                { label: '复制 IP', icon: Copy, onSelect: () => copyText(r.ip_address).then(() => toast(`已复制 ${r.ip_address}`)) },
                { label: r.assigned_instance_id ? '换绑到其他实例' : '绑定到实例', icon: Link2, onSelect: () => setBind(r) },
                { label: '解绑', icon: Unlink, disabled: !r.assigned_instance_id, onSelect: () => setUnbind(r) },
                'sep',
                { label: '释放', icon: Trash2, danger: true, onSelect: () => setDel(r) },
              ]}
              toolbar={<SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="IP、名称、实例…" width={240} />}
            />
          </div>
        </div>
      )}

      <CreateIpDialog open={create} onClose={() => setCreate(false)} onDone={() => reload(true)} />
      <BindDialog target={bind} onClose={() => setBind(null)} onDone={() => reload(true)} />

      <ConfirmDialog
        open={Boolean(unbind)}
        title="解绑保留 IP"
        description={unbind ? `${unbind.ip_address} ← ${unbind.assigned_instance_name}` : undefined}
        confirmLabel="解绑"
        busy={busy}
        onClose={() => setUnbind(null)}
        onConfirm={async () => {
          if (!unbind) return
          if (await run(() => api.unassignPublicIp(unbind.account_id, unbind.id, giveEphemeral, unbind.region), `已解绑 ${unbind.ip_address}`)) setUnbind(null)
        }}
      >
        <label className="flex items-start gap-2.5">
          <input type="checkbox" className="mt-0.5" checked={giveEphemeral} onChange={(e) => setGiveEphemeral(e.target.checked)} />
          <span>
            <span className="font-medium">给实例分配一个新的临时公网 IP</span>
            <span className="block text-[12px] text-ink-3">不勾选的话，实例解绑后将没有公网 IPv4。</span>
          </span>
        </label>
      </ConfirmDialog>

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="释放保留 IP"
        description={del?.ip_address}
        confirmLabel="释放"
        requireText={del?.ip_address}
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={async () => {
          if (!del) return
          if (await run(() => api.deletePublicIp(del.account_id, del.id, del.region), `已释放 ${del.ip_address}`)) setDel(null)
        }}
      >
        <p className="text-ink-2">释放后这个地址会回到云厂商的地址池，基本不可能再拿回来。{del?.assigned_instance_name && `绑定的实例「${del.assigned_instance_name}」会失去公网 IPv4。`}</p>
      </ConfirmDialog>
    </>
  )
}

export function useAccountInstances(accountId: string, region: string) {
  const [list, setList] = useState<InstanceInfo[] | null>(null)
  useEffect(() => {
    if (!accountId || !region) return
    let live = true
    setList(null)
    api
      .listInstances(accountId, region)
      .then((l) => live && setList(l.filter((i) => i.lifecycle_state !== 'TERMINATED')))
      .catch(() => live && setList([]))
    return () => {
      live = false
    }
  }, [accountId, region])
  return list
}

function CreateIpDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const app = useApp()
  const toast = useToast()
  const [acc, setAcc] = useState('')
  const [region, setRegion] = useState('')
  const [name, setName] = useState('')
  const [inst, setInst] = useState('')
  const [busy, setBusy] = useState(false)
  const accountId = acc || ((app.scope !== 'ALL' && app.scopedIds[0]) || app.accounts[0]?.id || '')
  const account = app.accounts.find((a) => a.id === accountId)
  const regionOpts = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const reg = regionOpts.includes(region) ? region : regionOpts[0] ?? ''
  const instances = useAccountInstances(open ? accountId : '', reg)

  const submit = async () => {
    setBusy(true)
    try {
      const ip = await api.createPublicIp(accountId, reg, name.trim() || undefined, inst || undefined)
      toast(`已创建保留 IP ${ip.ipAddress}${inst ? ' 并完成绑定' : ''}`)
      onDone()
      onClose()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={open}
      title="创建保留公网 IP"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !accountId || !reg}>
            {busy ? '创建中…' : '创建'}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="账号">
          <Select className="select" value={accountId} onChange={(e) => setAcc(e.target.value)}>
            {app.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.tenancy_name || a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="区域">
          <Select className="select" value={reg} onChange={(e) => setRegion(e.target.value)}>
            {regionOpts.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        </Field>
        <Field label="名称" className="sm:col-span-2">
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="可选，例如 web-main" />
        </Field>
        <Field label="立即绑定到实例" hint="可选，会释放该实例当前的临时 IP" className="sm:col-span-2">
          <Select className="select" value={inst} onChange={(e) => setInst(e.target.value)} disabled={!instances}>
            <option value="">不绑定</option>
            {(instances ?? []).map((i) => (
              <option key={i.id} value={i.id}>
                {i.display_name} {i.public_ip ? `· ${i.public_ip}` : ''}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </Dialog>
  )
}

function BindDialog({ target, onClose, onDone }: { target: Row | null; onClose: () => void; onDone: () => void }) {
  const toast = useToast()
  const [inst, setInst] = useState('')
  const [busy, setBusy] = useState(false)
  const instances = useAccountInstances(target?.account_id ?? '', target?.region ?? '')

  const submit = async () => {
    if (!target || !inst) return
    setBusy(true)
    try {
      await api.assignPublicIp(target.account_id, target.id, inst, target.region)
      toast(`已将 ${target.ip_address} 绑定到新实例`)
      onDone()
      onClose()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Dialog
      open={Boolean(target)}
      title={target?.assigned_instance_id ? '换绑保留 IP' : '绑定保留 IP'}
      description={target?.ip_address}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !inst}>
            <Link2 /> {busy ? '绑定中…' : '绑定'}
          </button>
        </>
      }
    >
      <Field label="目标实例" hint="同区域实例。目标实例当前的临时公网 IP 会被释放。">
        {instances === null ? (
          <div className="h-8 animate-pulse rounded-md bg-surface-3" />
        ) : (
          <Select className="select" value={inst} onChange={(e) => setInst(e.target.value)}>
            <option value="">选择实例…</option>
            {instances
              .filter((i) => i.id !== target?.assigned_instance_id)
              .map((i) => (
                <option key={i.id} value={i.id}>
                  {i.display_name} {i.public_ip ? `· ${i.public_ip}` : ''}
                </option>
              ))}
          </Select>
        )}
      </Field>
    </Dialog>
  )
}
