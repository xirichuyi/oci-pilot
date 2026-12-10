import { useMemo, useState } from 'react'
import { Eye, Network, RefreshCw, ShieldCheck, Unlock } from 'lucide-react'
import { api, SecurityListInfo } from '../../api'
import { useApp } from '../../app/store'
import { errMsg, fanout, useAsync } from '../../lib/hooks'
import { href, Route, setQuery } from '../../lib/router'
import { BulkBar, Copyable, EmptyState, ErrorBanner, Field, FilterGroup, FilterPanel, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { RuleEditor } from './RuleEditor'
import { useToast } from '../../ui/toast'
import { Select } from '../../ui/Select'

type Row = SecurityListInfo & { account_id: string }
const keyOf = (r: Row) => `${r.account_id}/${r.id}`

export function SecurityListsPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const q = route.query.get('q') ?? ''
  const [accs, setAccs] = useState<string[]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [regions, setRegions] = useState<string[]>([])
  const [view, setView] = useState<Row | null>(null)
  const [openV6, setOpenV6] = useState(false)
  const [openAll, setOpenAll] = useState<Row[] | null>(null)
  const [initOpen, setInitOpen] = useState(false)
  const [busy, setBusy] = useState(false)

  const ids = app.scopedIds
  const { data, loading, error, reload } = useAsync(() => fanout(ids, (id) => api.listSecurityLists(id)), [ids.join(',')])
  const rows = useMemo(() => data?.rows ?? [], [data])

  const filtered = useMemo(() => {
    const term = q.trim().toLowerCase()
    return rows.filter((r) => {
      if (accs.length && !accs.includes(r.account_id)) return false
      if (regions.length && !regions.includes(r.region)) return false
      return !term || `${r.display_name} ${app.accountName(r.account_id)} ${r.vcn_id}`.toLowerCase().includes(term)
    })
  }, [rows, q, accs, regions, app])

  const isOpenAll = (r: Row) => r.ingress_rules.some((x) => x.source === '0.0.0.0/0' && String(x.protocol) === 'all')

  const columns: Column<Row>[] = [
    {
      id: 'name',
      header: '名称',
      lock: true,
      sortValue: (r) => r.display_name,
      cell: (r) => (
        <button type="button" className="link max-w-[260px] truncate text-left" onClick={() => setView(r)}>
          {r.display_name}
        </button>
      ),
    },
    {
      id: 'account',
      header: '账号',
      hidden: app.scope !== 'ALL',
      sortValue: (r) => app.accountName(r.account_id),
      cell: (r) => (
        <a className="text-ink-2 hover:text-accent hover:underline" href={href(`/identity/accounts/${encodeURIComponent(r.account_id)}`)}>
          {app.accountName(r.account_id)}
        </a>
      ),
    },
    { id: 'region', header: '区域', sortValue: (r) => r.region, cell: (r) => <span className="text-ink-2">{r.region}</span> },
    { id: 'ingress', header: '入站规则', align: 'right', sortValue: (r) => r.ingress_count, cell: (r) => r.ingress_count },
    { id: 'egress', header: '出站规则', align: 'right', sortValue: (r) => r.egress_count, cell: (r) => r.egress_count },
    {
      id: 'exposure',
      header: '暴露情况',
      sortValue: (r) => (isOpenAll(r) ? 1 : 0),
      cell: (r) => (isOpenAll(r) ? <span className="badge badge-warn">全端口开放</span> : <span className="badge">按规则放行</span>),
    },
    { id: 'vcn', header: 'VCN', hidden: true, cell: (r) => <Copyable value={r.vcn_id} label="VCN OCID" truncate={20} /> },
    { id: 'ocid', header: 'OCID', hidden: true, cell: (r) => <Copyable value={r.id} label="OCID" truncate={20} /> },
  ]

  const doOpenAll = async () => {
    if (!openAll) return
    setBusy(true)
    const results = await Promise.allSettled(openAll.map((r) => api.openAllPorts(r.account_id, r.id, r.region, openV6)))
    const ok = results.filter((x) => x.status === 'fulfilled').length
    toast(`已放通 ${ok} / ${openAll.length} 个安全列表的全部端口`, { isErr: ok < openAll.length })
    setBusy(false)
    setOpenAll(null)
    setSelected([])
    reload(true)
  }

  const selectedRows = filtered.filter((r) => selected.includes(keyOf(r)))

  return (
    <>
      <PageHeader
        icon={ShieldCheck}
        title="安全列表"
        description="VCN 子网的防火墙规则，覆盖账号的全部订阅区域。点击名称编辑规则；新区域可用「初始化网络」一键创建 VCN、网关、路由与公网子网。"
        actions={
          <>
            <button className="btn" onClick={() => reload()} disabled={loading}>
              <RefreshCw className={loading ? 'animate-spin' : ''} /> 刷新
            </button>
            <button className="btn btn-primary" onClick={() => setInitOpen(true)}>
              <Network /> 初始化网络
            </button>
          </>
        }
      />

      {error && <ErrorBanner error={error} onRetry={() => reload()} />}
      {data && data.errors.length > 0 && (
        <div className="mb-4 rounded-lg border border-warn/30 bg-warn-soft px-4 py-2.5 text-[13px] text-warn">
          {data.errors.length} 个账号加载失败：{data.errors.map((e) => app.accountName(e.account_id)).join('、')}
        </div>
      )}

      {!loading && rows.length === 0 ? (
        <EmptyState
          icon={ShieldCheck}
          title="没有找到安全列表"
          action={
            <button className="btn btn-primary" onClick={() => setInitOpen(true)}>
              <Network /> 初始化网络
            </button>
          }
        >
          这个范围内的账号还没有 VCN。
        </EmptyState>
      ) : (
        <div className="flex flex-col gap-4 lg:flex-row">
          <FilterPanel
            active={accs.length + regions.length > 0}
            onReset={() => {
              setAccs([])
              setRegions([])
            }}
          >
            {app.scope === 'ALL' && (
              <FilterGroup
                title="账号"
                value={accs}
                onChange={setAccs}
                options={Array.from(new Set(rows.map((r) => r.account_id))).map((id) => ({ id, label: app.accountName(id), count: rows.filter((r) => r.account_id === id).length }))}
              />
            )}
            <FilterGroup
              title="区域"
              value={regions}
              onChange={setRegions}
              options={Array.from(new Set(rows.map((r) => r.region)))
                .sort()
                .map((id) => ({ id, label: id, count: rows.filter((r) => r.region === id).length }))}
            />
          </FilterPanel>
          <div className="min-w-0 flex-1">
            <DataTable
              storageKey="security-lists"
              rows={filtered}
              columns={columns}
              rowKey={keyOf}
              loading={loading}
              selectable
              selected={selected}
              onSelect={setSelected}
              defaultSort={{ id: 'name', dir: 1 }}
              rowMenu={(r) => [
                { label: '编辑规则', icon: Eye, onSelect: () => setView(r) },
                'sep',
                { label: '放通全部端口', icon: Unlock, onSelect: () => setOpenAll([r]) },
              ]}
              toolbar={
                <>
                  <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="名称、账号、VCN…" width={240} />
                  <BulkBar count={selectedRows.length} onClear={() => setSelected([])}>
                    <button className="btn btn-sm" onClick={() => setOpenAll(selectedRows)}>
                      <Unlock /> 放通全部端口
                    </button>
                  </BulkBar>
                </>
              }
            />
          </div>
        </div>
      )}

      <RuleEditor
        target={view}
        accountName={view ? app.accountName(view.account_id) : ''}
        onClose={() => setView(null)}
        onSaved={() => {
          setView(null)
          reload(true)
        }}
      />

      <ConfirmDialog
        open={Boolean(openAll)}
        title="放通全部端口"
        description={openAll && (openAll.length === 1 ? openAll[0].display_name : `${openAll.length} 个安全列表`)}
        confirmLabel="确认放通"
        busy={busy}
        onClose={() => setOpenAll(null)}
        onConfirm={doOpenAll}
      >
        <p className="text-ink-2">将写入以下规则，任何来源都能访问实例的所有端口：</p>
        <ul className="mono mt-2 space-y-1 rounded-md bg-surface-2 px-3 py-2">
          <li>入站 0.0.0.0/0 · 全部协议</li>
          <li>出站 0.0.0.0/0 · 全部协议</li>
          {openV6 && <li>入站 / 出站 ::/0 · 全部协议</li>}
        </ul>
        <label className="mt-2 flex items-center gap-2">
          <input type="checkbox" checked={openV6} onChange={(e) => setOpenV6(e.target.checked)} /> 同时放行 IPv6（::/0）
        </label>
        <p className="mt-1 text-[12px] text-warn">会覆盖该安全列表现有的全部规则。</p>
        <p className="mt-2 text-[12px] text-ink-3">Ubuntu 镜像内置 iptables 规则，仍需在系统内执行 iptables -F 或放行对应端口。</p>
      </ConfirmDialog>

      <InitNetworkDialog open={initOpen} onClose={() => setInitOpen(false)} onDone={() => reload(true)} />
    </>
  )
}

function InitNetworkDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const app = useApp()
  const toast = useToast()
  const [acc, setAcc] = useState('')
  const [region, setRegion] = useState('')
  const [busy, setBusy] = useState(false)
  const value = acc || (app.scope !== 'ALL' ? app.scope : app.accounts[0]?.id ?? '')
  const account = app.accounts.find((a) => a.id === value)
  const regionOpts = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const reg = regionOpts.includes(region) ? region : regionOpts[0] ?? ''

  const submit = async () => {
    if (!value) return
    setBusy(true)
    try {
      await api.initNetwork(value, reg)
      toast(`已在 ${reg} 为「${app.accountName(value)}」创建 VCN、互联网网关、路由表和公网子网`)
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
      title="初始化网络"
      description="为新账号一键创建可直接使用的公网网络环境。"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !value}>
            {busy ? '创建中…' : '开始创建'}
          </button>
        </>
      }
    >
      <Field label="账号">
        <Select className="select" value={value} onChange={(e) => setAcc(e.target.value)}>
          {app.accounts.map((a) => (
            <option key={a.id} value={a.id}>
              {a.tenancy_name || a.name} · {a.region}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="区域" className="mt-3">
        <Select className="select" value={reg} onChange={(e) => setRegion(e.target.value)}>
          {regionOpts.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </Select>
      </Field>
      <ul className="mt-3 list-disc space-y-1 pl-5 text-[12px] text-ink-2">
        <li>VCN（10.0.0.0/16）</li>
        <li>互联网网关与默认路由</li>
        <li>公网子网（10.0.0.0/24）</li>
      </ul>
    </Dialog>
  )
}
