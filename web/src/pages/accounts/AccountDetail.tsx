import { useState } from 'react'
import { Activity, ArrowLeft, ChevronDown, Crosshair, Gauge, HardDrive, KeyRound, Pencil, RefreshCw, Rocket, ScrollText, Server, Shield, Trash2, Users } from 'lucide-react'
import { api, ApiKeyInfo, HealthReport } from '../../api'
import { useCrumb } from '../../app/Shell'
import { useApp } from '../../app/store'
import { fmtTime, shortAd } from '../../lib/format'
import { errMsg, useAsync } from '../../lib/hooks'
import { href, navigate } from '../../lib/router'
import { Badge, Copyable, EmptyState, ErrorBanner, KV, Meter, Section, StateBadge, Tabs } from '../../ui/bits'
import { Menu } from '../../ui/Menu'
import { ConfirmDialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { CreateGrabDrawer } from '../grabber/CreateGrabDrawer'
import { EditAccountDrawer } from './EditAccountDrawer'

type Tab = 'overview' | 'config' | 'keys' | 'health'

export function AccountDetail({ accountId }: { accountId: string }) {
  const app = useApp()
  const toast = useToast()
  const acc = app.accounts.find((a) => a.id === accountId)
  const [tab, setTab] = useState<Tab>('overview')
  const [grab, setGrab] = useState(false)
  const [editing, setEditing] = useState(false)
  const [remove, setRemove] = useState(false)
  const [delKey, setDelKey] = useState<ApiKeyInfo | null>(null)
  const [probing, setProbing] = useState(false)

  useCrumb(acc ? acc.tenancy_name || acc.name : null)

  const audit = useAsync(() => api.audit(accountId), [accountId])
  const usage = useAsync(() => api.accountUsage(accountId), [accountId])
  const keys = useAsync<ApiKeyInfo[] | null>(() => (tab === 'keys' ? api.listApiKeys(accountId) : Promise.resolve(null)), [accountId, tab === 'keys'])
  const history = useAsync(() => (tab === 'health' ? api.healthHistory(accountId) : Promise.resolve(null)), [accountId, tab === 'health'])
  const health: HealthReport | undefined = app.health[accountId]

  if (!acc) {
    if (!app.accountsLoaded) return <div className="h-40 animate-pulse rounded-lg bg-surface-3" />
    return (
      <EmptyState
        icon={Users}
        title="找不到这个账号"
        action={
          <a className="btn" href={href('/identity/accounts')}>
            <ArrowLeft /> 返回账号列表
          </a>
        }
      >
        它可能已经被移除。
      </EmptyState>
    )
  }

  const probe = async () => {
    setProbing(true)
    try {
      const r = await api.healthOne(accountId)
      app.mergeHealth([r])
      toast(r.status === 'ALIVE' ? `账号正常，延迟 ${r.latency_ms}ms` : `${r.status}：${r.message}`, { isErr: r.status !== 'ALIVE' })
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setProbing(false)
    }
  }

  const sync = async () => {
    try {
      const u = await api.syncAccount(accountId)
      toast(`已同步：${u.tenancy_name || '—'} · ${u.user_email || '—'}`)
      app.reloadAccounts()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    }
  }

  const doRemove = async () => {
    try {
      await api.deleteAccount(accountId)
      toast(`已移除「${acc.tenancy_name || acc.name}」`)
      if (app.scope === accountId) app.setScope('ALL')
      await app.reloadAccounts()
      navigate('/identity/accounts')
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    }
  }

  const doDelKey = async () => {
    if (!delKey) return
    try {
      await api.deleteApiKey(accountId, delKey.fingerprint)
      toast('已删除 API 密钥')
      keys.setData((prev) => prev?.filter((k) => k.fingerprint !== delKey.fingerprint) ?? null)
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setDelKey(null)
    }
  }

  const a = audit.data
  const inScope = app.scope === accountId

  return (
    <>
      <div className="mb-5 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          <div className="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Users className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[26px] font-semibold leading-tight">{acc.tenancy_name || acc.name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-3">
              {health ? <StateBadge state={health.status} /> : <Badge>未检测</Badge>}
              <span>{acc.region}</span>
              {acc.user_email && <span>{acc.user_email}</span>}
              {acc.account_type === 'FREE' && <Badge tone="good">永久免费</Badge>}
              {acc.account_type === 'TRIAL' && (
                <Badge tone={acc.trial_days_left != null && acc.trial_days_left <= 3 ? 'bad' : 'info'}>
                  30 天试用{acc.trial_days_left != null ? `（剩 ${acc.trial_days_left} 天）` : ''}
                </Badge>
              )}
              {(acc.account_type === 'PAYG' || acc.account_type === 'PAID') && <Badge tone="info">PAYG 付费</Badge>}
              {acc.created_at && (
                <span title={fmtTime(acc.created_at)}>
                  注册于 {acc.created_at.slice(0, 10)}（{Math.max(0, Math.floor((Date.now() - Date.parse(acc.created_at)) / 86_400_000))} 天）
                </span>
              )}
              {acc.proxy && <Badge>代理</Badge>}
              {inScope && <Badge tone="info">当前范围</Badge>}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="btn"
            onClick={() => {
              app.setScope(accountId)
              navigate('/compute/instances')
            }}
          >
            <Server /> 查看实例
          </button>
          <button className="btn btn-primary" onClick={() => setGrab(true)}>
            <Rocket /> 抢机
          </button>
          <Menu
            width={220}
            items={[
              { label: inScope ? '已是当前范围' : '设为当前账号范围', icon: Crosshair, disabled: inScope, onSelect: () => app.setScope(accountId) },
              { label: '编辑（代理、公钥…）', icon: Pencil, onSelect: () => setEditing(true) },
              { label: '服务限额', icon: Gauge, onSelect: () => navigate(`/governance/limits?acc=${encodeURIComponent(accountId)}`) },
              { label: '审计日志', icon: ScrollText, onSelect: () => navigate(`/governance/audit?acc=${encodeURIComponent(accountId)}`) },
              { label: '探活', icon: Activity, onSelect: probe },
              { label: '同步租户名与邮箱', icon: RefreshCw, onSelect: sync },
              {
                label: '放通全部端口',
                icon: Shield,
                onSelect: () =>
                  api
                    .fleetBatchOpenPorts([accountId])
                    .then((r) => toast(r.results[0]?.ok ? '已放通全部安全列表' : r.results[0]?.error || '放通失败', { isErr: !r.results[0]?.ok }))
                    .catch((e) => toast(errMsg(e), { isErr: true })),
              },
              {
                label: '查看引导卷',
                icon: HardDrive,
                onSelect: () => {
                  app.setScope(accountId)
                  navigate('/storage/boot-volumes')
                },
              },
              'sep',
              { label: '移除账号', icon: Trash2, danger: true, onSelect: () => setRemove(true) },
            ]}
            trigger={(p) => (
              <button className="btn" {...p}>
                更多操作 <ChevronDown />
              </button>
            )}
          />
        </div>
      </div>

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'overview', label: '额度与资源' },
          { id: 'config', label: '配置信息' },
          { id: 'keys', label: 'API 密钥' },
          { id: 'health', label: '健康检查' },
        ]}
      />

      {tab === 'overview' && (
        <>
          {audit.error && <ErrorBanner error={audit.error} onRetry={() => audit.reload()} />}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
            {[
              { t: 'ARM OCPU', node: a && <Meter used={a.arm_ocpus_used} limit={a.arm_ocpus_limit} unit="OCPU" /> },
              { t: 'ARM 内存', node: a && <Meter used={a.arm_memory_gb_used} limit={a.arm_memory_gb_limit} unit="GB" /> },
              { t: '引导卷存储', node: a && <Meter used={a.boot_volume_gb_used} limit={a.boot_volume_gb_limit} unit="GB" /> },
              { t: 'AMD Micro', node: a && <Meter used={a.amd_micro_used} limit={a.amd_micro_limit} unit="台" /> },
            ].map((c) => (
              <div key={c.t} className="card p-4">
                <div className="mb-3 text-[12px] font-semibold text-ink-2">{c.t}</div>
                {c.node ?? <div className="h-9 animate-pulse rounded bg-surface-3" />}
              </div>
            ))}
          </div>
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            <Stat label="实例" value={a ? `${a.running_instances} / ${a.total_instances}` : '—'} sub="运行中 / 全部" to={() => (app.setScope(accountId), navigate('/compute/instances'))} />
            <Stat
              label="孤立引导卷"
              value={a ? String(a.orphaned_volumes_count) : '—'}
              sub={a && a.orphaned_volumes_count > 0 ? '可清理以释放额度' : '无'}
              tone={a && a.orphaned_volumes_count > 0 ? 'warn' : undefined}
              to={() => (app.setScope(accountId), navigate('/storage/boot-volumes?orphaned=1'))}
            />
            <Stat
              label="ARM 剩余"
              value={a ? `${Math.max(0, a.arm_ocpus_limit - a.arm_ocpus_used)}C / ${Math.max(0, a.arm_memory_gb_limit - a.arm_memory_gb_used)}G` : '—'}
              sub="可用于创建新实例"
              tone={a && a.arm_ocpus_limit - a.arm_ocpus_used >= 1 ? 'good' : undefined}
              to={() => setGrab(true)}
            />
          </div>
          <div className="mt-4">
            <Section
              title={`本月费用（${usage.data?.month ?? '当月'}）`}
              actions={
                <button className="btn btn-sm btn-ghost" onClick={() => usage.reload()} disabled={usage.loading}>
                  <RefreshCw className={usage.loading ? 'animate-spin' : ''} /> 刷新费用
                </button>
              }
            >
              {usage.loading && !usage.data ? (
                <div className="h-12 animate-pulse rounded bg-surface-3" />
              ) : usage.error ? (
                <p className="text-[12px] text-ink-3">无法获取 Usage API 账单（部分账号需开启 Usage 权限）：{usage.error}</p>
              ) : usage.data ? (
                <div className="space-y-2">
                  <div className="flex items-baseline gap-2">
                    <span className={`text-[24px] font-semibold tabular-nums ${usage.data.total_cost > 0 ? 'text-warn' : 'text-good'}`}>
                      {usage.data.total_cost.toFixed(2)} {usage.data.currency}
                    </span>
                    <span className="text-[12px] text-ink-3">
                      {usage.data.total_cost === 0 ? '本月暂无计费项' : `共 ${usage.data.items.length} 项服务`}
                    </span>
                  </div>
                  {usage.data.items.length > 0 && (
                    <div className="flex flex-wrap gap-2 pt-1">
                      {usage.data.items.map((it) => (
                        <Badge key={it.service} tone="neutral">
                          {it.service}: {it.cost.toFixed(2)} {it.currency}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              ) : null}
            </Section>
          </div>
          <div className="mt-3 flex justify-end">
            <button className="btn btn-sm btn-ghost" onClick={() => audit.reload()} disabled={audit.loading}>
              <RefreshCw className={audit.loading ? 'animate-spin' : ''} /> 刷新额度
            </button>
          </div>
        </>
      )}

      {tab === 'config' && (
        <Section
          title="API 签名配置"
          actions={
            <button className="btn btn-sm" onClick={() => setEditing(true)}>
              <Pencil /> 编辑
            </button>
          }
        >
          <KV
            items={[
              { k: '备注名', v: acc.name },
              { k: '租户名', v: acc.tenancy_name || '—' },
              { k: '登录邮箱', v: acc.user_email || '—' },
              {
                k: '注册时间',
                v: acc.created_at
                  ? `${fmtTime(acc.created_at)}（已注册 ${Math.max(0, Math.floor((Date.now() - Date.parse(acc.created_at)) / 86_400_000))} 天）`
                  : '—',
              },
              {
                k: '账号类型',
                v:
                  acc.account_type === 'FREE' ? (
                    <Badge tone="good">永久免费</Badge>
                  ) : acc.account_type === 'TRIAL' ? (
                    <Badge tone={acc.trial_days_left != null && acc.trial_days_left <= 3 ? 'bad' : 'info'}>
                      30 天试用{acc.trial_days_left != null ? `（剩 ${acc.trial_days_left} 天）` : ''}
                    </Badge>
                  ) : acc.account_type === 'PAYG' || acc.account_type === 'PAID' ? (
                    <Badge tone="info">PAYG 按量付费</Badge>
                  ) : (
                    '未知'
                  ),
              },
              { k: '主区域', v: acc.home_region || acc.region },
              { k: '已订阅区域', v: (acc.subscribed_regions?.length ? acc.subscribed_regions : [acc.region]).join('、') },
              { k: '出口代理', v: acc.proxy ? <span className="mono">{acc.proxy}</span> : '直连' },
              ...(acc.note ? [{ k: '备注', v: acc.note }] : []),
              { k: '用户 OCID', v: <Copyable value={acc.user} label="用户 OCID" truncate={36} /> },
              { k: '租户 OCID', v: <Copyable value={acc.tenancy} label="租户 OCID" truncate={36} /> },
              { k: '区间 OCID', v: <Copyable value={acc.compartment_id} label="区间 OCID" truncate={36} /> },
              { k: '密钥指纹', v: <Copyable value={acc.fingerprint} label="指纹" /> },
              { k: '私钥', v: acc.has_private_key ? <Badge tone="good">已保存</Badge> : <Badge tone="bad">缺失</Badge> },
              { k: '默认 SSH 公钥', v: acc.default_ssh_pub_key ? <Copyable value={acc.default_ssh_pub_key} label="SSH 公钥" truncate={36} /> : '—' },
            ]}
          />
        </Section>
      )}

      {tab === 'keys' && (
        <Section
          title="云端 API 密钥"
          actions={
            <button className="btn btn-sm" onClick={() => keys.reload()} disabled={keys.loading}>
              <RefreshCw className={keys.loading ? 'animate-spin' : ''} /> 刷新
            </button>
          }
          pad={false}
        >
          <p className="border-b border-line px-4 py-2.5 text-[12px] text-ink-3">
            该用户在 OCI 上绑定的全部 API 密钥。接手别人的账号后，建议删除原主人留下的旧密钥。当前面板使用的密钥不能删除。
          </p>
          {keys.error && (
            <div className="p-4">
              <ErrorBanner error={keys.error} onRetry={() => keys.reload()} />
            </div>
          )}
          <table className="tbl">
            <thead>
              <tr>
                <th>指纹</th>
                <th>状态</th>
                <th>创建时间</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {keys.loading && !keys.data ? (
                <tr>
                  <td colSpan={4}>
                    <div className="h-4 w-2/3 animate-pulse rounded bg-surface-3" />
                  </td>
                </tr>
              ) : (
                (keys.data ?? []).map((k) => (
                  <tr key={k.fingerprint}>
                    <td>
                      <span className="flex items-center gap-2">
                        <KeyRound className="h-3.5 w-3.5 text-ink-3" />
                        <Copyable value={k.fingerprint} label="指纹" />
                        {k.is_current && <Badge tone="info">当前使用</Badge>}
                      </span>
                    </td>
                    <td className="text-ink-2">{k.lifecycle_state}</td>
                    <td className="text-ink-2">{fmtTime(k.time_created)}</td>
                    <td className="text-right">
                      {!k.is_current && (
                        <button className="btn btn-sm btn-danger-ghost" onClick={() => setDelKey(k)}>
                          <Trash2 /> 删除
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </Section>
      )}

      {tab === 'health' && (
        <div className="space-y-4">
          <Section
            title="API 连通性"
            actions={
              <button
                className="btn btn-sm btn-primary"
                onClick={async () => {
                  await probe()
                  history.reload(true)
                }}
                disabled={probing}
              >
                <Activity className={probing ? 'animate-pulse' : ''} /> {probing ? '检测中…' : '立即探活'}
              </button>
            }
          >
            {health ? (
              <KV
                items={[
                  { k: '状态', v: <StateBadge state={health.status} /> },
                  { k: 'HTTP 状态码', v: health.http_status },
                  { k: '响应延迟', v: `${health.latency_ms} ms` },
                  { k: '说明', v: health.message },
                  { k: '可用域', v: health.availability_domains.length ? health.availability_domains.map(shortAd).join('、') : '—' },
                ]}
              />
            ) : (
              <p className="py-6 text-center text-ink-3">还没有检测结果，点击右上角「立即探活」。</p>
            )}
          </Section>

          <Section
            title="巡检历史（最近 30 次）"
            actions={
              history.data && history.data.consecutive_failures > 0 ? (
                <Badge tone="bad" dot>连续失败 {history.data.consecutive_failures} 次</Badge>
              ) : history.data?.last_ok_at ? (
                <span className="text-[12px] text-ink-3">最近正常：{fmtTime(history.data.last_ok_at)}</span>
              ) : null
            }
            pad={false}
          >
            {history.data && history.data.records.length > 0 ? (
              <table className="tbl">
                <thead>
                  <tr>
                    <th>时间</th>
                    <th>状态</th>
                    <th className="text-right">HTTP</th>
                    <th className="text-right">延迟</th>
                    <th>说明</th>
                  </tr>
                </thead>
                <tbody>
                  {[...history.data.records].reverse().map((rec, i) => (
                    <tr key={`${rec.at}-${i}`}>
                      <td className="whitespace-nowrap text-[12px] text-ink-2">{fmtTime(rec.at)}</td>
                      <td><StateBadge state={rec.status} /></td>
                      <td className="text-right mono text-[12px] text-ink-2">{rec.http_status || '—'}</td>
                      <td className="text-right mono text-[12px] text-ink-2">{rec.latency_ms}ms</td>
                      <td className="max-w-[260px] truncate text-[12px] text-ink-3" title={rec.message}>{rec.message || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="px-4 py-6 text-center text-[13px] text-ink-3">暂无巡检历史记录。</p>
            )}
          </Section>
        </div>
      )}

      <EditAccountDrawer account={editing ? acc : null} onClose={() => setEditing(false)} />
      <CreateGrabDrawer open={grab} initialIds={[accountId]} onClose={() => setGrab(false)} onCreated={() => navigate('/compute/grabber')} />
      <ConfirmDialog
        open={remove}
        tone="danger"
        title="移除账号"
        description={acc.tenancy_name || acc.name}
        confirmLabel="移除"
        onClose={() => setRemove(false)}
        onConfirm={doRemove}
      >
        <p className="text-ink-2">只删除本面板保存的 API 配置，不影响云端账号和正在运行的实例。</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={Boolean(delKey)}
        tone="danger"
        title="删除云端 API 密钥"
        description={delKey?.fingerprint}
        confirmLabel="删除密钥"
        onClose={() => setDelKey(null)}
        onConfirm={doDelKey}
      >
        <p className="text-ink-2">使用这个密钥的程序会立即失去访问权限。</p>
      </ConfirmDialog>
    </>
  )
}

function Stat({ label, value, sub, tone, to }: { label: string; value: string; sub?: string; tone?: 'good' | 'warn'; to?: () => void }) {
  return (
    <button type="button" onClick={to} className="card p-4 text-left transition-colors hover:border-line-strong">
      <div className="text-[12px] font-semibold text-ink-2">{label}</div>
      <div className={`mt-1 text-[22px] font-semibold ${tone === 'good' ? 'text-good' : tone === 'warn' ? 'text-warn' : ''}`}>{value}</div>
      {sub && <div className="text-[12px] text-ink-3">{sub}</div>}
    </button>
  )
}
