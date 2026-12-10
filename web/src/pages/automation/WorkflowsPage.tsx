import { useEffect, useState } from 'react'
import { ArrowDown, ArrowUp, Pencil, Play, Plus, RefreshCw, Trash2, Workflow as WfIcon, Zap } from 'lucide-react'
import { api2, WfAction, WfTrigger, Workflow } from '../../api2'
import { useApp } from '../../app/store'
import { fmtAgo } from '../../lib/format'
import { errMsg, useAsync } from '../../lib/hooks'
import { Badge, EmptyState, ErrorBanner, Field, PageHeader, Section } from '../../ui/bits'
import { ConfirmDialog, Drawer } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { InstancePicker, refOf, useFleetInstances } from '../../ui/InstancePicker'
import { Select } from '../../ui/Select'

type TType = WfTrigger['type']
type AType = WfAction['type']

const TRIGGERS: Record<TType, string> = {
  schedule: '定时',
  instance_stopped: '实例意外停机',
  egress_exceeded: '流量超限',
  grab_succeeded: '抢机成功',
  ip_changed: '公网 IP 变化',
  account_failed: '账号连接失败',
}
const ACTIONS: Record<AType, string> = {
  notify: '发送通知',
  power: '开关机',
  change_ip: '更换公网 IP',
  ddns_sync: '同步动态域名',
  webhook: '调用 Webhook',
}
const POWER: Record<string, string> = { START: '开机', SOFTSTOP: '关机', SOFTRESET: '重启', STOP: '强制关机', RESET: '强制重启' }

const newAction = (t: AType): WfAction =>
  t === 'notify'
    ? { type: 'notify', title: '', message: '' }
    : t === 'power'
      ? { type: 'power', action: 'START', target: null }
      : t === 'change_ip'
        ? { type: 'change_ip', target: null }
        : t === 'webhook'
          ? { type: 'webhook', url: '', body: '' }
          : { type: 'ddns_sync' }

const EMPTY: Workflow = { name: '', enabled: true, trigger: { type: 'instance_stopped' }, account_ids: [], instance_match: '', actions: [{ type: 'notify', title: '', message: '' }] }

function triggerText(t: WfTrigger) {
  if (t.type !== 'schedule') return TRIGGERS[t.type]
  if (t.daily_at) return `每天 ${t.daily_at}`
  const m = t.every_min
  return m % 1440 === 0 ? `每 ${m / 1440} 天` : m % 60 === 0 ? `每 ${m / 60} 小时` : `每 ${m} 分钟`
}
function actionText(a: WfAction) {
  if (a.type === 'power') return `${POWER[a.action] ?? a.action}${a.target ? ` ${a.target.instance_name}` : ''}`
  if (a.type === 'change_ip') return `换 IP${a.target ? ` ${a.target.instance_name}` : ''}`
  return ACTIONS[a.type]
}

export function WorkflowsPage() {
  const app = useApp()
  const toast = useToast()
  const list = useAsync(() => api2.listWorkflows(), [])
  const [edit, setEdit] = useState<Workflow | null>(null)
  const [del, setDel] = useState<Workflow | null>(null)
  const [running, setRunning] = useState<string | null>(null)

  const runNow = async (w: Workflow) => {
    setRunning(w.id!)
    try {
      const r = await api2.runWorkflow(w.id!)
      toast(r.result, { isErr: r.result.includes('✗') })
      list.reload(true)
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setRunning(null)
    }
  }

  return (
    <>
      <PageHeader
        icon={WfIcon}
        title="工作流"
        description="「当……时，做……」的自动化规则，例如实例意外停机时通知并开机、每天定时换 IP 并同步域名、流量超限时调用 Webhook。"
        actions={
          <>
            <button className="btn" onClick={() => list.reload()} disabled={list.loading}>
              <RefreshCw className={list.loading ? 'animate-spin' : ''} /> 刷新
            </button>
            <button className="btn btn-primary" onClick={() => setEdit(structuredClone(EMPTY))}>
              <Plus /> 新建工作流
            </button>
          </>
        }
      />
      {list.error && <ErrorBanner error={list.error} onRetry={() => list.reload()} />}
      {!list.loading && (list.data ?? []).length === 0 ? (
        <EmptyState
          icon={Zap}
          title="还没有工作流"
          action={
            <button className="btn btn-primary" onClick={() => setEdit(structuredClone(EMPTY))}>
              <Plus /> 新建工作流
            </button>
          }
        >
          保活、通知这些基础功能已内置；工作流用来组合更多动作。
        </EmptyState>
      ) : (
        <Section pad={false}>
          <table className="tbl">
            <thead>
              <tr>
                <th>名称</th>
                <th>当</th>
                <th>执行</th>
                <th>上次运行</th>
                <th className="w-px" />
              </tr>
            </thead>
            <tbody>
              {(list.data ?? []).map((w) => (
                <tr key={w.id}>
                  <td>
                    <span className="font-medium">{w.name}</span> {!w.enabled && <Badge>暂停</Badge>}
                    {(w.account_ids.length > 0 || w.instance_match) && (
                      <span className="block text-[12px] text-ink-3">
                        {w.account_ids.map((a) => app.accountName(a)).join('、')}
                        {w.instance_match && ` 实例名含「${w.instance_match}」`}
                      </span>
                    )}
                  </td>
                  <td>
                    <Badge tone="info">{triggerText(w.trigger)}</Badge>
                  </td>
                  <td className="text-ink-2">{w.actions.map(actionText).join(' → ')}</td>
                  <td className="max-w-[300px]">
                    {w.last_run_at ? <span className="text-ink-2">{fmtAgo(w.last_run_at)}</span> : <span className="text-ink-3">从未</span>}
                    {w.last_result && (
                      <span className={`block truncate text-[12px] ${w.last_result.includes('✗') ? 'text-bad' : 'text-ink-3'}`} title={w.last_result}>
                        {w.last_result}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <button className="btn btn-sm" disabled={running === w.id} onClick={() => runNow(w)} title="用测试事件立即运行一次">
                      <Play /> 运行
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => setEdit(structuredClone(w))}>
                      <Pencil />
                    </button>
                    <button className="btn btn-sm btn-ghost text-bad" onClick={() => setDel(w)}>
                      <Trash2 />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>
      )}

      <Editor wf={edit} onClose={() => setEdit(null)} onSaved={() => (setEdit(null), list.reload(true))} />

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除工作流"
        description={del?.name}
        confirmLabel="删除"
        onClose={() => setDel(null)}
        onConfirm={() =>
          del &&
          api2
            .deleteWorkflow(del.id!)
            .then(() => (toast('已删除'), setDel(null), list.reload(true)))
            .catch((e) => toast(errMsg(e), { isErr: true }))
        }
      />
    </>
  )
}

function Editor({ wf, onClose, onSaved }: { wf: Workflow | null; onClose: () => void; onSaved: () => void }) {
  const app = useApp()
  const toast = useToast()
  const fleet = useFleetInstances()
  const [w, setW] = useState<Workflow | null>(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => setW(wf), [wf])
  const cur = w

  const set = (p: Partial<Workflow>) => cur && setW({ ...cur, ...p })
  const setAction = (i: number, a: WfAction) => cur && set({ actions: cur.actions.map((x, j) => (j === i ? a : x)) })
  const move = (i: number, d: number) => {
    if (!cur) return
    const a = [...cur.actions]
    ;[a[i], a[i + d]] = [a[i + d], a[i]]
    set({ actions: a })
  }
  const isSchedule = cur?.trigger.type === 'schedule'

  const save = async () => {
    if (!cur) return
    setBusy(true)
    try {
      const body = { ...cur, name: cur.name.trim() || triggerText(cur.trigger) }
      if (cur.id) await api2.updateWorkflow(cur.id, body)
      else await api2.createWorkflow(body)
      toast('已保存')
      onSaved()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  return (
    <Drawer
      open={Boolean(wf)}
      onClose={onClose}
      width={640}
      title={wf?.id ? '编辑工作流' : '新建工作流'}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy || !cur?.actions.length}>
            保存
          </button>
        </>
      }
    >
      {cur && (
        <div className="space-y-5">
          <div className="grid grid-cols-[1fr_auto] items-end gap-3">
            <Field label="名称">
              <input className="input" value={cur.name} onChange={(e) => set({ name: e.target.value })} placeholder={triggerText(cur.trigger)} />
            </Field>
            <label className="flex h-8 items-center gap-2 text-[13px]">
              <input type="checkbox" checked={cur.enabled} onChange={(e) => set({ enabled: e.target.checked })} /> 启用
            </label>
          </div>

          <fieldset className="space-y-3 rounded-lg border border-line p-4">
            <legend className="px-1 text-[13px] font-semibold">当</legend>
            <Field label="触发条件">
              <Select
                className="select"
                value={cur.trigger.type}
                onChange={(e) => {
                  const t = e.target.value as TType
                  set({ trigger: t === 'schedule' ? { type: 'schedule', every_min: 0, daily_at: '04:00' } : { type: t } })
                }}
              >
                {Object.entries(TRIGGERS).map(([k, l]) => (
                  <option key={k} value={k}>
                    {l}
                  </option>
                ))}
              </Select>
            </Field>
            {cur.trigger.type === 'schedule' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label="每天固定时间（北京时间）">
                  <input
                    type="time"
                    className="input"
                    value={cur.trigger.daily_at}
                    onChange={(e) => set({ trigger: { type: 'schedule', every_min: 0, daily_at: e.target.value } })}
                  />
                </Field>
                <Field label="或者每隔（分钟）" hint="填了间隔就忽略固定时间">
                  <input
                    type="number"
                    className="input"
                    min={0}
                    value={cur.trigger.every_min || ''}
                    placeholder="不使用"
                    onChange={(e) => {
                      const m = Number(e.target.value) || 0
                      set({ trigger: { type: 'schedule', every_min: m, daily_at: m ? '' : '04:00' } })
                    }}
                  />
                </Field>
              </div>
            )}
            {!isSchedule && (
              <>
                <Field label="只限这些账号（不选 = 全部）">
                  <div className="flex flex-wrap gap-1.5">
                    {app.accounts.map((a) => {
                      const on = cur.account_ids.includes(a.id)
                      return (
                        <button
                          key={a.id}
                          type="button"
                          className={`btn btn-sm ${on ? 'btn-primary' : ''}`}
                          onClick={() => set({ account_ids: on ? cur.account_ids.filter((x) => x !== a.id) : [...cur.account_ids, a.id] })}
                        >
                          {a.tenancy_name || a.name}
                        </button>
                      )
                    })}
                  </div>
                </Field>
                <Field label="实例名包含（可选）">
                  <input className="input" value={cur.instance_match} onChange={(e) => set({ instance_match: e.target.value })} placeholder="例如 web" />
                </Field>
              </>
            )}
          </fieldset>

          <fieldset className="space-y-3 rounded-lg border border-line p-4">
            <legend className="px-1 text-[13px] font-semibold">依次执行</legend>
            {cur.actions.map((a, i) => (
              <div key={i} className="space-y-2 rounded-md bg-surface-2 p-3">
                <div className="flex items-center gap-2">
                  <span className="w-5 text-center text-[12px] font-semibold text-ink-3">{i + 1}</span>
                  <Select className="select flex-1" value={a.type} onChange={(e) => setAction(i, newAction(e.target.value as AType))}>
                    {Object.entries(ACTIONS).map(([k, l]) => (
                      <option key={k} value={k}>
                        {l}
                      </option>
                    ))}
                  </Select>
                  <button className="btn btn-sm btn-ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="上移">
                    <ArrowUp />
                  </button>
                  <button className="btn btn-sm btn-ghost" disabled={i === cur.actions.length - 1} onClick={() => move(i, 1)} aria-label="下移">
                    <ArrowDown />
                  </button>
                  <button className="btn btn-sm btn-ghost text-bad" onClick={() => set({ actions: cur.actions.filter((_, j) => j !== i) })} aria-label="删除">
                    <Trash2 />
                  </button>
                </div>
                {a.type === 'notify' && (
                  <div className="space-y-2 pl-7">
                    <input className="input" value={a.title} onChange={(e) => setAction(i, { ...a, title: e.target.value })} placeholder="标题（留空用默认）" />
                    <textarea className="input min-h-[64px]" value={a.message} onChange={(e) => setAction(i, { ...a, message: e.target.value })} placeholder="内容（留空用默认）" />
                  </div>
                )}
                {(a.type === 'power' || a.type === 'change_ip') && (
                  <div className="grid gap-2 pl-7 sm:grid-cols-[140px_1fr]">
                    {a.type === 'power' ? (
                      <Select className="select" value={a.action} onChange={(e) => setAction(i, { ...a, action: e.target.value })}>
                        {Object.entries(POWER).map(([k, l]) => (
                          <option key={k} value={k}>
                            {l}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <span className="self-center text-[13px] text-ink-2">目标实例</span>
                    )}
                    <InstancePicker
                      list={fleet.data}
                      value={a.target?.instance_id ?? ''}
                      allowEmpty
                      emptyLabel={isSchedule ? '选择实例（定时触发必须指定）' : '触发事件里的实例'}
                      onChange={(inst) => setAction(i, { ...a, target: inst ? refOf(inst) : null })}
                    />
                  </div>
                )}
                {a.type === 'webhook' && (
                  <div className="space-y-2 pl-7">
                    <input className="input mono" value={a.url} onChange={(e) => setAction(i, { ...a, url: e.target.value })} placeholder="https://…（POST JSON）" />
                    <textarea className="input mono min-h-[64px] text-[12px]" value={a.body} onChange={(e) => setAction(i, { ...a, body: e.target.value })} placeholder="请求体（留空 = 事件 JSON）" />
                  </div>
                )}
                {a.type === 'ddns_sync' && <p className="pl-7 text-[12px] text-ink-3">立即核对并更新所有启用的动态域名记录。</p>}
              </div>
            ))}
            <div className="flex flex-wrap gap-1.5">
              {(Object.keys(ACTIONS) as AType[]).map((t) => (
                <button key={t} className="btn btn-sm" onClick={() => set({ actions: [...cur.actions, newAction(t)] })}>
                  <Plus /> {ACTIONS[t]}
                </button>
              ))}
            </div>
            <p className="text-[12px] text-ink-3">
              某一步失败时后续步骤不再执行。通知、Webhook 内容可使用变量：<span className="mono">{'{account} {region} {instance} {ip} {event} {detail} {time}'}</span>
            </p>
          </fieldset>
        </div>
      )}
    </Drawer>
  )
}
