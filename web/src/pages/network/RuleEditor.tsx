import { useEffect, useMemo, useState } from 'react'
import { Plus, RotateCcw, Save, Trash2, Unlock } from 'lucide-react'
import { api, SecurityListInfo } from '../../api'
import { errMsg } from '../../lib/hooks'
import { Field, Tabs } from '../../ui/bits'
import { Dialog, Drawer } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { Select } from '../../ui/Select'

export type Rule = Record<string, unknown>
type Dir = 'in' | 'out'

const PROTO: Record<string, string> = { '6': 'TCP', '17': 'UDP', '1': 'ICMP', '58': 'ICMPv6', all: '全部' }

function portRange(r: Rule) {
  const opts = (r.tcpOptions ?? r.udpOptions) as Rule | undefined
  const range = opts?.destinationPortRange as { min?: number; max?: number } | undefined
  if (!range) return '全部'
  return range.min === range.max ? String(range.min) : `${range.min}–${range.max}`
}

const isV6 = (cidr: string) => cidr.includes(':')

export function makeRule(dir: Dir, proto: string, cidr: string, min?: number, max?: number, description = ''): Rule {
  const num = proto === 'tcp' ? '6' : proto === 'udp' ? '17' : proto === 'icmp' ? (isV6(cidr) ? '58' : '1') : 'all'
  const rule: Rule = { protocol: num, isStateless: false, description }
  if (dir === 'in') Object.assign(rule, { source: cidr, sourceType: 'CIDR_BLOCK' })
  else Object.assign(rule, { destination: cidr, destinationType: 'CIDR_BLOCK' })
  if ((num === '6' || num === '17') && min) {
    rule[num === '6' ? 'tcpOptions' : 'udpOptions'] = { destinationPortRange: { min, max: max ?? min } }
  }
  return rule
}

const ruleKey = (r: Rule) => JSON.stringify([r.protocol, r.source ?? r.destination, portRange(r)])

/** Port groups applied as TCP ingress from the chosen source. */
const TEMPLATES: { id: string; label: string; ports: [number, number, string][] }[] = [
  { id: 'web', label: 'Web（80/443）', ports: [[80, 80, 'HTTP'], [443, 443, 'HTTPS']] },
  { id: 'ssh', label: 'SSH（22）', ports: [[22, 22, 'SSH']] },
  { id: 'rdp', label: '远程桌面（3389）', ports: [[3389, 3389, 'RDP']] },
  { id: 'proxy', label: '常见代理端口', ports: [[443, 443, 'TLS'], [8443, 8443, 'Alt TLS'], [8080, 8080, 'HTTP alt'], [1080, 1080, 'SOCKS'], [10000, 60000, 'High ports']] },
  { id: 'db', label: '数据库', ports: [[3306, 3306, 'MySQL'], [5432, 5432, 'PostgreSQL'], [6379, 6379, 'Redis'], [27017, 27017, 'MongoDB']] },
  { id: 'panel', label: '面板/运维', ports: [[8888, 8888, 'Panel'], [9090, 9090, 'Cockpit/Prometheus'], [3000, 3000, 'Grafana']] },
]

type Target = Pick<SecurityListInfo, 'id' | 'display_name' | 'region'> & {
  account_id: string
  ingress_rules: Rule[]
  egress_rules: Rule[]
}

export function RuleEditor({
  target,
  accountName,
  onClose,
  onSaved,
  onSave,
  limit = 200,
}: {
  target: Target | null
  accountName: string
  onClose: () => void
  onSaved: () => void
  /** Custom persistence (e.g. network security groups); defaults to the security list API. */
  onSave?: (ingress: Rule[], egress: Rule[]) => Promise<unknown>
  limit?: number
}) {
  const toast = useToast()
  const [tab, setTab] = useState<Dir>('in')
  const [ingress, setIngress] = useState<Rule[]>([])
  const [egress, setEgress] = useState<Rule[]>([])
  const [adding, setAdding] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (target) {
      setIngress(target.ingress_rules)
      setEgress(target.egress_rules)
      setTab('in')
    }
  }, [target])

  const dirty = useMemo(
    () => target !== null && (JSON.stringify(ingress) !== JSON.stringify(target.ingress_rules) || JSON.stringify(egress) !== JSON.stringify(target.egress_rules)),
    [ingress, egress, target],
  )

  const rules = tab === 'in' ? ingress : egress
  const setRules = tab === 'in' ? setIngress : setEgress

  const addRules = (dir: Dir, list: Rule[]) => {
    const set = dir === 'in' ? setIngress : setEgress
    set((prev) => {
      const seen = new Set(prev.map(ruleKey))
      return [...prev, ...list.filter((r) => !seen.has(ruleKey(r)))]
    })
  }

  const openAll = (v6: boolean) => {
    addRules('in', [makeRule('in', 'all', '0.0.0.0/0', undefined, undefined, 'Allow all ingress'), ...(v6 ? [makeRule('in', 'all', '::/0', undefined, undefined, 'Allow all IPv6 ingress')] : [])])
    addRules('out', [makeRule('out', 'all', '0.0.0.0/0', undefined, undefined, 'Allow all egress'), ...(v6 ? [makeRule('out', 'all', '::/0', undefined, undefined, 'Allow all IPv6 egress')] : [])])
  }

  const save = async () => {
    if (!target) return
    setSaving(true)
    try {
      if (ingress.length + egress.length > limit) throw new Error(`规则总数不能超过 ${limit} 条`)
      if (onSave) await onSave(ingress, egress)
      else await api.replaceRules(target.account_id, target.id, ingress, egress, target.region)
      toast(`已保存：入站 ${ingress.length} 条，出站 ${egress.length} 条`)
      onSaved()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setSaving(false)
    }
  }

  const close = () => {
    if (dirty && !window.confirm('有未保存的规则修改，确定放弃吗？')) return
    onClose()
  }

  return (
    <>
      <Drawer
        open={Boolean(target)}
        onClose={close}
        width={760}
        title={target?.display_name ?? ''}
        description={target ? `${accountName} · ${target.region}` : undefined}
        footer={
          <>
            {dirty && <span className="mr-auto text-[12px] text-warn">有未保存的修改</span>}
            {dirty && (
              <button className="btn" onClick={() => target && (setIngress(target.ingress_rules), setEgress(target.egress_rules))}>
                <RotateCcw /> 撤销修改
              </button>
            )}
            <button className="btn btn-primary" onClick={save} disabled={!dirty || saving}>
              <Save /> {saving ? '保存中…' : '保存规则'}
            </button>
          </>
        }
      >
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <button className="btn btn-sm btn-primary" onClick={() => setAdding(true)}>
            <Plus /> 添加规则
          </button>
          <button className="btn btn-sm" onClick={() => openAll(false)}>
            <Unlock /> 全部放行（IPv4）
          </button>
          <button className="btn btn-sm" onClick={() => openAll(true)}>
            <Unlock /> 全部放行（IPv4 + IPv6）
          </button>
        </div>
        <div className="mb-3 flex flex-wrap items-center gap-1.5 text-[12px]">
          <span className="text-ink-3">快捷模板（入站 TCP，任意来源）：</span>
          {TEMPLATES.map((t) => (
            <button key={t.id} className="btn btn-sm btn-ghost" onClick={() => addRules('in', t.ports.map(([a, b, d]) => makeRule('in', 'tcp', '0.0.0.0/0', a, b, d)))}>
              {t.label}
            </button>
          ))}
        </div>

        <Tabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'in', label: '入站规则', count: ingress.length },
            { id: 'out', label: '出站规则', count: egress.length },
          ]}
        />
        {rules.length === 0 ? (
          <p className="py-8 text-center text-ink-3">没有{tab === 'in' ? '入站' : '出站'}规则{tab === 'out' ? '，实例将无法访问外网' : ''}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-line">
            <table className="tbl">
              <thead>
                <tr>
                  <th>{tab === 'in' ? '来源' : '目标'}</th>
                  <th>协议</th>
                  <th>目标端口</th>
                  <th>说明</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rules.map((r, i) => {
                  const cidr = String(r.source ?? r.destination ?? '—')
                  const proto = String(r.protocol ?? 'all')
                  const open = cidr === '0.0.0.0/0' || cidr === '::/0'
                  return (
                    <tr key={i}>
                      <td className={`mono ${open ? 'text-warn' : ''}`}>{cidr}</td>
                      <td>{PROTO[proto] ?? proto}</td>
                      <td className="mono">{proto === '6' || proto === '17' ? portRange(r) : proto === 'all' ? '全部' : '—'}</td>
                      <td className="max-w-[200px] truncate text-ink-3">{String(r.description ?? '') || '—'}</td>
                      <td className="w-px text-right">
                        <button className="btn btn-icon btn-ghost btn-sm" aria-label="删除规则" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                          <Trash2 className="text-bad" />
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-3 text-[12px] text-ink-3">修改先在本地暂存，点击「保存规则」后一次性写入 OCI。Ubuntu 镜像自带 iptables 规则，系统内也需要放行对应端口。</p>
      </Drawer>

      <AddRuleDialog
        open={adding}
        defaultDir={tab}
        onClose={() => setAdding(false)}
        onAdd={(dir, r) => {
          addRules(dir, [r])
          setTab(dir)
          setAdding(false)
        }}
      />
    </>
  )
}

function AddRuleDialog({ open, defaultDir, onClose, onAdd }: { open: boolean; defaultDir: Dir; onClose: () => void; onAdd: (dir: Dir, r: Rule) => void }) {
  const toast = useToast()
  const [dir, setDir] = useState<Dir>(defaultDir)
  const [proto, setProto] = useState('tcp')
  const [from, setFrom] = useState('443')
  const [to, setTo] = useState('')
  const [cidr, setCidr] = useState('0.0.0.0/0')
  const [desc, setDesc] = useState('')

  useEffect(() => {
    if (open) setDir(defaultDir)
  }, [open, defaultDir])

  const submit = () => {
    const c = cidr.trim()
    if (!/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(c)) return toast('CIDR 格式不正确，例如 0.0.0.0/0 或 ::/0', { isErr: true })
    let min: number | undefined
    let max: number | undefined
    if (proto === 'tcp' || proto === 'udp') {
      if (from.trim()) {
        min = Number(from)
        max = to.trim() ? Number(to) : min
        if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 65535 || max < min) return toast('端口范围需在 1–65535 之间', { isErr: true })
      }
    }
    onAdd(dir, makeRule(dir, proto, c, min, max, desc.trim()))
  }

  const hasPorts = proto === 'tcp' || proto === 'udp'
  return (
    <Dialog
      open={open}
      title="添加规则"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit}>
            添加到列表
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="seg">
          <button type="button" aria-pressed={dir === 'in'} onClick={() => setDir('in')}>
            入站
          </button>
          <button type="button" aria-pressed={dir === 'out'} onClick={() => setDir('out')}>
            出站
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="协议">
            <Select className="select" value={proto} onChange={(e) => setProto(e.target.value)}>
              <option value="tcp">TCP</option>
              <option value="udp">UDP</option>
              <option value="icmp">ICMP</option>
              <option value="all">全部协议</option>
            </Select>
          </Field>
          <Field label={dir === 'in' ? '来源 CIDR' : '目标 CIDR'}>
            <input className="input mono" value={cidr} onChange={(e) => setCidr(e.target.value)} />
          </Field>
          {hasPorts && (
            <>
              <Field label="起始端口" hint="留空表示全部端口">
                <input className="input mono" value={from} onChange={(e) => setFrom(e.target.value)} inputMode="numeric" />
              </Field>
              <Field label="结束端口" hint="留空表示单个端口">
                <input className="input mono" value={to} onChange={(e) => setTo(e.target.value)} inputMode="numeric" placeholder={from} />
              </Field>
            </>
          )}
          <Field label="说明" className="col-span-2">
            <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="可选" />
          </Field>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {['0.0.0.0/0', '::/0'].map((c) => (
            <button key={c} type="button" className="btn btn-sm btn-ghost mono" onClick={() => setCidr(c)}>
              {c}
            </button>
          ))}
          {[
            ['SSH', '22'],
            ['HTTP', '80'],
            ['HTTPS', '443'],
            ['RDP', '3389'],
          ].map(([l, p]) => (
            <button
              key={l}
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setProto('tcp')
                setFrom(p)
                setTo('')
                setDesc(l)
              }}
            >
              {l} {p}
            </button>
          ))}
        </div>
      </div>
    </Dialog>
  )
}
