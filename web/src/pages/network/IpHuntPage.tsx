import { useMemo, useState } from 'react'
import { Copy, Crosshair, LifeBuoy, ListChecks, Plus, RefreshCw, Square, Trash2, Undo2 } from 'lucide-react'
import { api2 } from '../../api2'
import { api, TaskView } from '../../api'
import { useApp } from '../../app/store'
import { fmtAgo, fmtTime } from '../../lib/format'
import { copyText, errMsg, useAsync, useInterval, useNow } from '../../lib/hooks'
import { href, Route, setQuery } from '../../lib/router'
import { Badge, EmptyState, ErrorBanner, Field, KV, PageHeader, SearchInput } from '../../ui/bits'
import { Column, DataTable } from '../../ui/DataTable'
import { ConfirmDialog, Dialog, Drawer } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { instPath } from '../instances/actions'
import { useAccountInstances } from './ReservedIpsPage'
import { Select } from '../../ui/Select'

const STATUS: Record<TaskView['status'], { label: string; tone: 'info' | 'good' | 'bad' | 'neutral' }> = {
  RUNNING: { label: '运行中', tone: 'info' },
  SUCCEEDED: { label: '已完成', tone: 'good' },
  FAILED: { label: '失败', tone: 'bad' },
  STOPPED: { label: '已停止', tone: 'neutral' },
}
const statusOf = (t: TaskView) =>
  t.kind === 'IP_HUNT' && t.status === 'SUCCEEDED' ? { label: '已命中', tone: 'good' as const } : t.kind === 'IP_HUNT' && t.status === 'FAILED' ? { label: '未命中', tone: 'bad' as const } : STATUS[t.status]
const KIND: Record<TaskView['kind'], string> = { IP_HUNT: '刷 IP', RESCUE: '进入救援', RESCUE_EXIT: '结束救援' }

/** A RESCUE task whose boot volume is still on the helper (no later successful exit). */
export function openRescue(tasks: TaskView[], t: TaskView) {
  if (t.kind !== 'RESCUE' || t.status !== 'SUCCEEDED' || !t.result?.boot_volume_id) return false
  return !tasks.some((x) => x.kind === 'RESCUE_EXIT' && x.params.instance_id === t.params.instance_id && x.started_at > t.started_at && x.status !== 'FAILED')
}

export function IpHuntPage({ route }: { route: Route }) {
  const app = useApp()
  const toast = useToast()
  const now = useNow(1000)
  const q = route.query.get('q') ?? ''
  const kind = route.query.get('kind') ?? (route.path.startsWith('/network/ip-hunt') ? 'IP_HUNT' : '')
  const [view, setView] = useState<string | null>(null)
  const [create, setCreate] = useState(false)
  const [del, setDel] = useState<TaskView | null>(null)

  const { data, loading, error, reload } = useAsync(() => api.listTasks(), [])
  useInterval(() => reload(true), 4000)

  const rows = useMemo(() => {
    const term = q.trim().toLowerCase()
    return (data ?? [])
      .filter((t) => !kind || t.kind.startsWith(kind))
      .filter((t) => app.scopedIds.includes(t.account_id))
      .filter((t) => !term || `${t.title} ${t.account_name} ${(t.params.cidrs ?? []).join(' ')} ${t.result?.ip ?? ''}`.toLowerCase().includes(term))
  }, [data, q, app.scopedIds, kind])

  const exitRescue = (t: TaskView) =>
    api2
      .startRescue({
        account_id: t.account_id,
        region: t.region,
        mode: 'exit',
        instance_id: t.params.instance_id,
        instance_name: t.params.instance_name,
        helper_id: t.result?.helper_id ?? t.params.helper_id ?? '',
        helper_name: t.result?.helper_name ?? t.params.helper_name ?? '',
        boot_volume_id: t.result?.boot_volume_id,
        attachment_id: t.result?.attachment_id,
      })
      .then(() => (toast('已开始结束救援：卸载磁盘 → 装回引导卷 → 开机'), reload(true)))
      .catch((e) => toast(errMsg(e), { isErr: true }))
  const current = rows.find((t) => t.id === view) ?? null

  const stop = (t: TaskView) =>
    api
      .stopTask(t.id)
      .then(() => (toast('任务已停止'), reload(true)))
      .catch((e) => toast(errMsg(e), { isErr: true }))

  const columns: Column<TaskView>[] = [
    {
      id: 'title',
      header: '实例',
      lock: true,
      sortValue: (t) => t.params.instance_name,
      cell: (t) => (
        <div>
          <button className="link text-left" onClick={() => setView(t.id)}>
            {t.params.instance_name || t.params.instance_id.slice(-10)}
          </button>
          <span className="block text-[12px] text-ink-3">
            {t.account_name} · {t.region}
          </span>
        </div>
      ),
    },
    { id: 'kind', header: '类型', sortValue: (t) => t.kind, cell: (t) => <Badge tone={t.kind === 'IP_HUNT' ? 'info' : 'warn'}>{KIND[t.kind]}</Badge> },
    {
      id: 'status',
      header: '状态',
      sortValue: (t) => t.status,
      cell: (t) => (
        <span className="flex items-center gap-1">
          <Badge tone={statusOf(t).tone} dot pulse={t.status === 'RUNNING'}>
            {statusOf(t).label}
          </Badge>
          {openRescue(data ?? [], t) && <Badge tone="warn">救援中</Badge>}
        </span>
      ),
    },
    {
      id: 'cidrs',
      header: '目标',
      cell: (t) =>
        t.kind === 'IP_HUNT' ? (
          <span className="mono text-[12px]">{(t.params.cidrs ?? []).join(', ')}</span>
        ) : (
          <span className="text-[12px] text-ink-2">救援机 {t.params.helper_name}</span>
        ),
    },
    { id: 'attempts', header: '进度', align: 'right', sortValue: (t) => t.attempts, cell: (t) => (t.kind === 'IP_HUNT' ? `${t.attempts} / ${t.params.max_attempts}` : '—') },
    {
      id: 'ip',
      header: '最新 IP',
      cell: (t) =>
        t.result?.ip ? (
          <span className={`mono ${t.result.hit ? 'font-semibold text-good' : 'text-ink-2'}`}>{t.result.ip}</span>
        ) : (
          <span className="text-ink-3">—</span>
        ),
    },
    {
      id: 'next',
      header: '下次尝试',
      cell: (t) => {
        if (t.status !== 'RUNNING' || !t.next_run_at) return <span className="text-ink-3">—</span>
        const s = Math.max(0, Math.round((new Date(t.next_run_at).getTime() - now) / 1000))
        return <span className="mono">{s}s</span>
      },
    },
    { id: 'started', header: '开始于', sortValue: (t) => t.started_at, cell: (t) => <span className="text-ink-2">{fmtAgo(t.started_at, now)}</span> },
  ]

  return (
    <>
      <PageHeader
        icon={ListChecks}
        title="后台任务"
        description="定向刷 IP（反复更换临时公网 IP 直到落入指定网段）与救援模式等长时间运行的操作。刷 IP 任务在服务重启后自动续跑，完成时推送通知。"
        actions={
          <>
            <button className="btn" onClick={() => reload()} disabled={loading}>
              <RefreshCw className={loading ? 'animate-spin' : ''} /> 刷新
            </button>
            <button className="btn btn-primary" onClick={() => setCreate(true)}>
              <Plus /> 新建刷 IP 任务
            </button>
          </>
        }
      />
      {error && <ErrorBanner error={error} onRetry={() => reload()} />}
      {!loading && rows.length === 0 ? (
        <EmptyState
          icon={Crosshair}
          title="还没有后台任务"
          action={
            <button className="btn btn-primary" onClick={() => setCreate(true)}>
              <Plus /> 新建任务
            </button>
          }
        >
          在实例的「…」菜单里选择「定向刷 IP」或「救援模式」也会在这里出现。
        </EmptyState>
      ) : (
        <DataTable
          storageKey="ip-hunt"
          rows={rows}
          columns={columns}
          rowKey={(t) => t.id}
          loading={loading && !data}
          onRowClick={(t) => setView(t.id)}
          activeKey={view ?? undefined}
          defaultSort={{ id: 'started', dir: -1 }}
          rowMenu={(t) => [
            ...(openRescue(data ?? [], t) ? [{ label: '结束救援（装回引导卷并开机）', icon: Undo2, onSelect: () => exitRescue(t) }] : []),
            { label: '复制最新 IP', icon: Copy, disabled: !t.result?.ip, onSelect: () => copyText(t.result?.ip ?? '').then(() => toast('已复制')) },
            { label: '停止', icon: Square, disabled: t.status !== 'RUNNING', onSelect: () => stop(t) },
            'sep',
            { label: '删除', icon: Trash2, danger: true, onSelect: () => setDel(t) },
          ]}
          toolbar={
            <>
              <SearchInput value={q} onChange={(v) => setQuery({ q: v })} placeholder="实例、账号、网段、IP…" width={220} />
              <div className="seg">
                {[
                  ['', '全部'],
                  ['IP_HUNT', '刷 IP'],
                  ['RESCUE', '救援'],
                ].map(([k, l]) => (
                  <button key={k} type="button" aria-pressed={kind === k} onClick={() => setQuery({ kind: k || null })}>
                    {l}
                  </button>
                ))}
              </div>
            </>
          }
        />
      )}

      <Drawer
        open={Boolean(current)}
        onClose={() => setView(null)}
        width={620}
        title={current?.title ?? ''}
        description={current ? `${current.account_name} · ${current.region}` : undefined}
        footer={
          current?.status === 'RUNNING' ? (
            <button className="btn" onClick={() => current && stop(current)}>
              <Square /> 停止任务
            </button>
          ) : current && openRescue(data ?? [], current) ? (
            <button className="btn btn-primary" onClick={() => exitRescue(current)}>
              <LifeBuoy /> 结束救援
            </button>
          ) : undefined
        }
      >
        {current && (
          <>
            <KV
              items={[
                { k: '状态', v: <Badge tone={statusOf(current).tone}>{statusOf(current).label}</Badge> },
                { k: '实例', v: <a className="link" href={href(instPath({ account_id: current.account_id, id: current.params.instance_id }))}>{current.params.instance_name}</a> },
                ...(current.kind === 'IP_HUNT'
                  ? [
                      { k: '目标网段', v: <span className="mono">{(current.params.cidrs ?? []).join(', ')}</span> },
                      { k: '进度', v: `${current.attempts} / ${current.params.max_attempts}，间隔 ${current.params.interval_sec}s` },
                      { k: '最新 IP', v: current.result?.ip ? <span className="mono">{current.result.ip}{current.result.hit ? `（命中 ${current.result.hit}）` : ''}</span> : '—' },
                    ]
                  : [{ k: '救援机', v: current.params.helper_name || '—' }]),
                { k: '开始时间', v: fmtTime(current.started_at) },
                ...(current.last_error ? [{ k: '最近错误', v: <span className="text-bad">{current.last_error}</span> }] : []),
              ]}
            />
            <div className="mt-4 mb-1.5 text-[12px] font-semibold text-ink-2">运行日志</div>
            <pre className="mono max-h-[420px] overflow-auto rounded-lg bg-[#0d1117] p-3 text-[11.5px] leading-relaxed text-[#c9d1d9]">
              {current.logs.slice().reverse().join('\n') || '暂无日志'}
            </pre>
          </>
        )}
      </Drawer>

      <NewHuntDialog open={create} onClose={() => setCreate(false)} onDone={() => reload(true)} />

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除任务"
        description={del?.title}
        confirmLabel="删除"
        onClose={() => setDel(null)}
        onConfirm={() => {
          if (!del) return
          api
            .deleteTask(del.id)
            .then(() => (toast('已删除'), reload(true)))
            .catch((e) => toast(errMsg(e), { isErr: true }))
            .finally(() => setDel(null))
        }}
      >
        <p className="text-ink-2">运行中的任务会先停止。</p>
      </ConfirmDialog>
    </>
  )
}

function NewHuntDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const app = useApp()
  const toast = useToast()
  const [acc, setAcc] = useState('')
  const [region, setRegion] = useState('')
  const [inst, setInst] = useState('')
  const [cidrs, setCidrs] = useState('')
  const [max, setMax] = useState(30)
  const [interval, setIntervalSec] = useState(30)
  const [busy, setBusy] = useState(false)
  const accountId = acc || ((app.scope !== 'ALL' && app.scopedIds[0]) || app.accounts[0]?.id || '')
  const account = app.accounts.find((a) => a.id === accountId)
  const regionOpts = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const reg = regionOpts.includes(region) ? region : regionOpts[0] ?? ''
  const instances = useAccountInstances(open ? accountId : '', reg)
  const chosen = instances?.find((i) => i.id === inst)

  const submit = async () => {
    const list = cidrs.split(/[\s,，]+/).map((c) => c.trim()).filter(Boolean)
    if (!chosen) return toast('请选择实例', { isErr: true })
    if (!list.length) return toast('请填写目标网段', { isErr: true })
    setBusy(true)
    try {
      await api.startIpHunt({ account_id: accountId, region: reg, instance_id: chosen.id, instance_name: chosen.display_name, cidrs: list, max_attempts: max, interval_sec: interval })
      toast('任务已启动')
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
      title="新建刷 IP 任务"
      width={540}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy}>
            <Crosshair /> {busy ? '启动中…' : '开始'}
          </button>
        </>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="账号">
          <Select className="select" value={accountId} onChange={(e) => (setAcc(e.target.value), setInst(''))}>
            {app.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.tenancy_name || a.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="区域">
          <Select className="select" value={reg} onChange={(e) => (setRegion(e.target.value), setInst(''))}>
            {regionOpts.map((r) => (
              <option key={r}>{r}</option>
            ))}
          </Select>
        </Field>
        <Field label="实例" className="sm:col-span-2">
          <Select className="select" value={inst} onChange={(e) => setInst(e.target.value)} disabled={!instances}>
            <option value="">{instances ? '选择实例…' : '加载中…'}</option>
            {(instances ?? []).map((i) => (
              <option key={i.id} value={i.id}>
                {i.display_name} {i.public_ip ? `· ${i.public_ip}` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="目标网段" hint="每行或逗号分隔，例如 129.146.0.0/16" className="sm:col-span-2">
          <textarea rows={3} className="textarea mono" value={cidrs} onChange={(e) => setCidrs(e.target.value)} />
        </Field>
        <Field label="最多尝试次数">
          <input type="number" className="input" min={1} max={500} value={max} onChange={(e) => setMax(Number(e.target.value))} />
        </Field>
        <Field label="间隔（秒）">
          <input type="number" className="input" min={10} value={interval} onChange={(e) => setIntervalSec(Number(e.target.value))} />
        </Field>
      </div>
    </Dialog>
  )
}
