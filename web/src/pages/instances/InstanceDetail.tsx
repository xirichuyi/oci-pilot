import { useState } from 'react'
import { ArrowLeft, ChevronDown, Globe, Play, Power, RefreshCw, RotateCw, Server, Square, Terminal } from 'lucide-react'
import { api, FleetInstance } from '../../api'
import { useCrumb } from '../../app/Shell'
import { useApp } from '../../app/store'
import { fmtTime, shortAd, TRANSITIONAL } from '../../lib/format'
import { useAsync, useInterval } from '../../lib/hooks'
import { href } from '../../lib/router'
import { Copyable, CopyButton, EmptyState, ErrorBanner, KV, Section, StateBadge, Tabs } from '../../ui/bits'
import { Menu } from '../../ui/Menu'
import { sshCmd, useInstanceActions } from './actions'
import { MonitorTab } from './MonitorTab'
import { VnicTab } from './VnicTab'

type Tab = 'info' | 'monitor' | 'network' | 'vnics' | 'connect'

export function InstanceDetail({ accountId, instanceId }: { accountId: string; instanceId: string }) {
  const { accounts, edition } = useApp()
  const acc = accounts.find((a) => a.id === accountId)
  const [tab, setTab] = useState<Tab>('info')

  const { data, loading, error, reload } = useAsync<FleetInstance | null>(async () => {
    const list = await api.listInstances(accountId)
    const i = list.find((x) => x.id === instanceId)
    return i ? { ...i, account_id: accountId, account_name: acc?.name ?? '', tenancy_name: acc?.tenancy_name, user_email: acc?.user_email } : null
  }, [accountId, instanceId, acc?.name])

  const inst = data
  useCrumb(inst?.display_name ?? null)
  const transitional = inst ? TRANSITIONAL.has(inst.lifecycle_state) : false
  useInterval(() => reload(true), transitional ? 4000 : null)

  const actions = useInstanceActions(reload)

  if (loading && !inst) {
    return (
      <div className="space-y-4">
        <div className="h-16 animate-pulse rounded-lg bg-surface-3" />
        <div className="h-72 animate-pulse rounded-lg bg-surface-3" />
      </div>
    )
  }

  if (!inst) {
    return (
      <>
        {error && <ErrorBanner error={error} onRetry={() => reload()} />}
        <EmptyState
          icon={Server}
          title="找不到这台实例"
          action={
            <a className="btn" href={href('/compute/instances')}>
              <ArrowLeft /> 返回实例列表
            </a>
          }
        >
          它可能已被终止，或所属账号已移除。
        </EmptyState>
      </>
    )
  }

  const busy = actions.isBusy(inst.id)
  const running = inst.lifecycle_state === 'RUNNING'
  const stopped = inst.lifecycle_state === 'STOPPED'

  return (
    <>
      {/* Resource header */}
      <div className="mb-5 flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
        <div className="flex min-w-0 items-start gap-3.5">
          <div className="flex h-12 w-12 flex-none items-center justify-center rounded-xl bg-accent-soft text-accent">
            <Server className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="truncate text-[26px] font-semibold leading-tight">{inst.display_name}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-ink-3">
              <StateBadge state={inst.lifecycle_state} />
              <span className="mono">{inst.shape}</span>
              <span>{inst.region}</span>
              <a href={href(`/identity/accounts/${encodeURIComponent(accountId)}`)} className="hover:text-accent hover:underline">
                {inst.tenancy_name || inst.account_name}
              </a>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {stopped ? (
            <button className="btn btn-primary" disabled={busy} onClick={() => actions.power([inst], 'START')}>
              <Play /> 启动
            </button>
          ) : (
            <button className="btn" disabled={busy || !running} onClick={() => actions.askPower([inst], 'SOFTSTOP')}>
              <Square /> 停止
            </button>
          )}
          <button className="btn" disabled={busy || !running} onClick={() => actions.askPower([inst], 'SOFTRESET')}>
            <Power /> 重启
          </button>
          <button className="btn" disabled={busy} onClick={() => actions.changeIp(inst)}>
            <RotateCw className={busy ? 'animate-spin' : ''} /> 换 IP
          </button>
          <Menu
            items={actions.menu(inst)}
            width={220}
            trigger={(p) => (
              <button className="btn" {...p}>
                更多操作 <ChevronDown />
              </button>
            )}
          />
          <button className="btn btn-ghost btn-icon" title="刷新" onClick={() => reload()}>
            <RefreshCw className={loading ? 'animate-spin' : ''} />
          </button>
        </div>
      </div>

      {error && <ErrorBanner error={error} onRetry={() => reload()} />}

      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'info', label: '实例信息' },
          { id: 'monitor', label: '监控' },
          { id: 'network', label: '网络' },
          ...(edition === 'full' ? [{ id: 'vnics' as Tab, label: '网卡与 IP' }] : []),
          { id: 'connect', label: '连接' },
        ]}
      />

      {tab === 'info' && (
        <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
          <div className="xl:col-span-2">
            <Section title="基本信息">
              <KV
                items={[
                  { k: 'OCID', v: <Copyable value={inst.id} label="OCID" truncate={34} /> },
                  { k: '状态', v: <StateBadge state={inst.lifecycle_state} /> },
                  { k: '可用域', v: shortAd(inst.availability_domain) },
                  { k: '区域', v: inst.region },
                  { k: '创建时间', v: fmtTime(inst.time_created) },
                  { k: '所属账号', v: inst.tenancy_name || inst.account_name },
                  { k: '账号邮箱', v: inst.user_email || '—' },
                ]}
              />
            </Section>
          </div>
          <Section title="规格">
            <KV
              cols={1}
              items={[
                { k: '规格', v: <span className="mono">{inst.shape}</span> },
                { k: 'OCPU', v: inst.ocpus },
                { k: '内存', v: `${inst.memory_in_gbs} GB` },
              ]}
            />
            {inst.shape.includes('Flex') && (
              <button className="btn btn-sm mt-3" disabled={busy} onClick={() => actions.openResize(inst)}>
                调整配置
              </button>
            )}
          </Section>
        </div>
      )}

      {tab === 'monitor' && <MonitorTab inst={inst} />}
      {tab === 'vnics' && <VnicTab inst={inst} />}

      {tab === 'network' && (
        <Section title="主 VNIC">
          <KV
            items={[
              {
                k: '公网 IPv4',
                v: (
                  <span className="flex flex-wrap items-center gap-2">
                    <Copyable value={inst.public_ip} label="IP" />
                    <button className="btn btn-sm" disabled={busy} onClick={() => actions.changeIp(inst)}>
                      <RotateCw /> 更换
                    </button>
                  </span>
                ),
              },
              {
                k: 'IPv6',
                v: inst.ipv6 ? (
                  <Copyable value={inst.ipv6} label="IPv6" />
                ) : (
                  <button className="btn btn-sm" disabled={busy} onClick={() => actions.enableIpv6(inst)}>
                    <Globe /> 开通 IPv6
                  </button>
                ),
              },
              { k: '私网 IP', v: <Copyable value={inst.private_ip} label="私网 IP" /> },
              { k: 'VNIC OCID', v: <Copyable value={inst.vnic_id} label="VNIC OCID" truncate={34} /> },
            ]}
          />
          <p className="mt-3 text-[12px] text-ink-3">
            端口放行在{' '}
            <a className="link" href={href('/network/security-lists')}>
              网络 › 安全列表
            </a>{' '}
            中管理。
          </p>
        </Section>
      )}

      {tab === 'connect' && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Section title="SSH">
            {inst.public_ip ? (
              <div className="space-y-3">
                <div className="flex items-center gap-2 rounded-md border border-line bg-surface-2 px-3 py-2">
                  <code className="mono min-w-0 flex-1 truncate">{sshCmd(inst)}</code>
                  <CopyButton text={sshCmd(inst)} label="SSH 命令" />
                </div>
                <p className="text-[12px] text-ink-3">默认用户：Ubuntu 镜像为 ubuntu，Oracle Linux 为 opc。</p>
              </div>
            ) : (
              <p className="text-ink-3">这台实例没有公网 IPv4。</p>
            )}
          </Section>
          <Section title="串口控制台">
            <p className="mb-3 text-ink-2">SSH 失联、防火墙或网络配置出错时，可通过串口直接进入系统终端救援。</p>
            <button className="btn" disabled={busy} onClick={() => actions.openConsole(inst)}>
              <Terminal /> 创建串口连接
            </button>
          </Section>
        </div>
      )}

      {actions.dialogs}
    </>
  )
}
