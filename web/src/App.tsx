import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  Cloud,
  HardDrive,
  Lock,
  Moon,
  Rocket,
  Server,
  Settings,
  Shield,
  Sun,
} from 'lucide-react'
import {
  AccountSummary,
  api,
  BootVolumeInfo,
  FleetInstance,
  FleetOverviewResp,
  FreeTierAudit,
  getPilotToken,
  HealthReport,
  SecurityListInfo,
  setPilotToken,
} from './api'
import { FleetOverviewTab } from './components/FleetOverviewTab'
import { OverviewTab } from './components/OverviewTab'
import { InstancesTab } from './components/InstancesTab'
import { GrabberTab } from './components/GrabberTab'
import { NetworkTab, StorageTab } from './components/NetworkStorageTabs'
import { SettingsTab } from './components/SettingsTab'
import { AccountSwitcher, ToastItem, ToastStack } from './components/ui/Primitives'

type Tab = 'overview' | 'instances' | 'grabber' | 'network' | 'storage' | 'settings'
type Theme = 'light' | 'dark'

function useTheme(): [Theme, (t: Theme) => void] {
  const [theme, setTheme] = useState<Theme>(() =>
    document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
  )

  const choose = useCallback((t: Theme) => {
    const root = document.documentElement
    root.classList.add('srf-theme-anim')
    root.dataset.theme = t
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', t === 'dark' ? '#141310' : '#f3f1eb')
    try {
      localStorage.setItem('oci-pilot-theme', t)
    } catch {}
    window.setTimeout(() => root.classList.remove('srf-theme-anim'), 320)
    setTheme(t)
  }, [])

  return [theme, choose]
}

export default function App() {
  const [theme, setTheme] = useTheme()
  const [tab, setTab] = useState<Tab>('overview')
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string>('ALL')
  const [healthMap, setHealthMap] = useState<Record<string, string>>({})
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const [fleet, setFleet] = useState<FleetOverviewResp | null>(null)
  const [audit, setAudit] = useState<FreeTierAudit | null>(null)
  const [instances, setInstances] = useState<FleetInstance[]>([])
  const [secLists, setSecLists] = useState<SecurityListInfo[]>([])
  const [volumes, setVolumes] = useState<BootVolumeInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [locked, setLocked] = useState(false)
  const [loginPw, setLoginPw] = useState('')
  const [loginErr, setLoginErr] = useState('')

  useEffect(() => {
    const onAuthReq = () => setLocked(true)
    window.addEventListener('oci-auth-required', onAuthReq)
    api
      .authStatus()
      .then((s) => {
        if (s.locked && !getPilotToken()) setLocked(true)
      })
      .catch(() => {})
    return () => window.removeEventListener('oci-auth-required', onAuthReq)
  }, [])

  const submitLogin = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoginErr('')
    try {
      const res = await api.authLogin(loginPw)
      setPilotToken(res.token)
      setLocked(false)
      setLoginPw('')
      loadAccounts()
    } catch (err: unknown) {
      setLoginErr(err instanceof Error ? err.message : '密码错误')
    }
  }

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  const showToast = useCallback(
    (msg: string, opts?: { isErr?: boolean; actionLabel?: string; onAction?: () => void }) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setToasts((prev) => [...prev.slice(-3), { id, msg, ...opts }])
      if (!opts?.isErr) {
        setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id))
        }, opts?.actionLabel ? 8000 : 4500)
      }
    },
    [],
  )

  const loadAccounts = useCallback(async () => {
    try {
      const list = await api.listAccounts()
      setAccounts(list)
      setSelectedAccountId((prev) => {
        if (prev === 'ALL') return 'ALL'
        if (list.some((a) => a.id === prev)) return prev
        return 'ALL'
      })
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }, [showToast])

  useEffect(() => {
    loadAccounts()
  }, [loadAccounts])

  const handleSelectAccount = useCallback((id: string) => {
    setSelectedAccountId(id)
    setAudit(null)
    setInstances([])
    setSecLists([])
    setVolumes([])
  }, [])

  const handleHealthUpdate = useCallback((reports: HealthReport[]) => {
    const map: Record<string, string> = {}
    for (const r of reports) map[r.account_id] = r.status
    setHealthMap((prev) => ({ ...prev, ...map }))
  }, [])

  const loadData = useCallback(
    async (accId: string, activeTab: Tab, silent = false) => {
      if (!silent) setLoading(true)
      try {
        if (activeTab === 'overview') {
          if (accId === 'ALL') {
            const res = await api.fleetOverview()
            setFleet(res)
            handleHealthUpdate(res.accounts.map((a) => a.health))
          } else {
            setAudit(await api.audit(accId))
          }
        } else if (activeTab === 'instances') {
          if (accId === 'ALL') {
            setInstances(await api.fleetInstances())
          } else {
            const acc = accounts.find((a) => a.id === accId)
            const list = await api.listInstances(accId)
            setInstances(
              list.map((i) => ({
                ...i,
                account_id: accId,
                account_name: acc?.name || '',
                tenancy_name: acc?.tenancy_name,
                user_email: acc?.user_email,
              })),
            )
          }
        } else if (activeTab === 'network' && accId !== 'ALL') {
          setSecLists(await api.listSecurityLists(accId))
        } else if (activeTab === 'storage' && accId !== 'ALL') {
          setVolumes(await api.listBootVolumes(accId))
        }
      } catch (e: unknown) {
        if (!silent) showToast(e instanceof Error ? e.message : String(e), { isErr: true })
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [accounts, handleHealthUpdate, showToast],
  )

  useEffect(() => {
    if (['overview', 'instances', 'network', 'storage'].includes(tab)) {
      loadData(selectedAccountId, tab)
    }
  }, [selectedAccountId, tab, loadData])

  const isFleet = selectedAccountId === 'ALL'
  const activeAccount = isFleet ? null : accounts.find((a) => a.id === selectedAccountId) ?? null

  const navItems: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: 'overview', label: isFleet ? '舰队总览' : '单号总览', icon: Activity },
    { id: 'instances', label: isFleet ? '全局实例池' : '实例管理', icon: Server },
    { id: 'grabber', label: '批量抢机', icon: Rocket },
    { id: 'network', label: '安全组', icon: Shield },
    { id: 'storage', label: '存储备份', icon: HardDrive },
    { id: 'settings', label: '账号通知', icon: Settings },
  ]

  if (locked) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <form onSubmit={submitLogin} className="srf-card srf-pad srf-reveal w-full max-w-sm space-y-4">
          <div className="flex items-center gap-2.5">
            <span className="srf-logo">
              <Lock className="h-4 w-4" />
            </span>
            <div>
              <h1 className="srf-ctitle">OCI Pilot 已锁定</h1>
              <p className="srf-csub">请输入面板访问密码解锁</p>
            </div>
          </div>
          <input
            type="password"
            autoFocus
            value={loginPw}
            onChange={(e) => setLoginPw(e.target.value)}
            placeholder="输入访问密码..."
            className="srf-input"
          />
          {loginErr && (
            <p className="text-xs" style={{ color: 'var(--srf-bad)' }}>
              {loginErr}
            </p>
          )}
          <button type="submit" className="srf-btn srf-btn-primary w-full">
            解锁进入控制台
          </button>
        </form>
      </div>
    )
  }

  return (
    <div className="min-h-screen">
      <header className="srf-top">
        <div className="srf-top-in">
          <div className="srf-brand">
            <span className="srf-logo">
              <Cloud className="h-4 w-4" />
            </span>
            <span className="srf-name">OCI Pilot</span>
            <span aria-hidden="true" className="srf-vr" />
            <span className="srf-tag">Oracle Cloud Fleet Control</span>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <AccountSwitcher
              accounts={accounts}
              selectedId={selectedAccountId}
              healthMap={healthMap}
              onSelect={handleSelectAccount}
              onAddNew={() => setTab('settings')}
            />

            <div role="group" aria-label="Theme" className="srf-seg">
              <button type="button" aria-pressed={theme === 'light'} onClick={() => setTheme('light')}>
                <Sun className="h-3.5 w-3.5" />
                Day
              </button>
              <button type="button" aria-pressed={theme === 'dark'} onClick={() => setTheme('dark')}>
                <Moon className="h-3.5 w-3.5" />
                Night
              </button>
            </div>
          </div>
        </div>
      </header>

      <main className="srf-main space-y-6">
        <div className="srf-reveal flex flex-wrap items-end justify-between gap-4" style={{ '--i': 0 } as React.CSSProperties}>
          <div>
            <p className="srf-eyebrow">
              {isFleet
                ? `Fleet Mode · ${accounts.length} 个甲骨文账号`
                : activeAccount
                  ? `${activeAccount.region}${activeAccount.user_email ? ` · ${activeAccount.user_email}` : ''}`
                  : 'Oracle Cloud Infrastructure'}
            </p>
            <h1 className="srf-h1">
              {isFleet ? '全账号舰队控制台' : activeAccount?.tenancy_name || activeAccount?.name || '未选择账号'}
            </h1>
            <p className="srf-lede">
              {isFleet && fleet ? (
                <>
                  当前纳管 <b>{fleet.summary.total_accounts}</b> 个甲骨文账号（<b>{fleet.summary.alive_accounts}</b> 个存活），
                  共 <b>{fleet.summary.running_instances}</b> 台运行中实例，全局剩余 <b>{fleet.summary.arm_ocpus_free}C / {fleet.summary.arm_memory_gb_free}G</b> 免费 ARM 额度可一键批量开抢。
                </>
              ) : activeAccount && audit ? (
                <>
                  当前租户共有 <b>{audit.total_instances}</b> 台实例（<b>{audit.running_instances}</b> 台运行中），
                  已使用 <b>{audit.arm_ocpus_used}C / {audit.arm_memory_gb_used}G</b> ARM 免费额度与{' '}
                  <b>{audit.boot_volume_gb_used} GB</b> 引导卷存储。
                </>
              ) : (
                <>
                  面向多账号规模设计的甲骨文云全功能控制面板：并发巡检、跨号秒搜 IP、一键批量抢机与批量放通安全组。
                </>
              )}
            </p>
          </div>

          <nav role="group" aria-label="Sections" className="srf-seg overflow-x-auto">
            {navItems.map((item) => {
              const Icon = item.icon
              return (
                <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>
                  <Icon className="h-3.5 w-3.5" />
                  {item.label}
                </button>
              )
            })}
          </nav>
        </div>

        {tab === 'overview' &&
          (isFleet ? (
            <FleetOverviewTab
              fleet={fleet}
              loading={loading}
              onRefresh={() => loadData('ALL', 'overview')}
              onInspectAccount={(id) => {
                handleSelectAccount(id)
                setTab('instances')
              }}
              onGoGrabber={() => setTab('grabber')}
              onToast={showToast}
            />
          ) : (
            <OverviewTab
              accountId={selectedAccountId}
              audit={audit}
              loadingAudit={loading}
              onRefreshAudit={() => loadData(selectedAccountId, 'overview')}
              onHealthUpdate={handleHealthUpdate}
              onToast={showToast}
            />
          ))}

        {tab === 'instances' && (
          <InstancesTab
            isFleetMode={isFleet}
            instances={instances}
            loading={loading}
            onRefresh={(silent) => loadData(selectedAccountId, 'instances', silent)}
            onToast={showToast}
          />
        )}

        {tab === 'grabber' && (
          <GrabberTab accounts={accounts} selectedAccountId={selectedAccountId} onToast={showToast} />
        )}

        {tab === 'network' &&
          (isFleet ? (
            <div className="srf-card srf-pad text-sm space-y-2" style={{ color: 'var(--srf-ink-2)' }}>
              <p className="font-semibold">安全组精细规则管理需指定单个账号</p>
              <p className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                如需对十几个账号<strong>一键批量放通全端口</strong>，请直接在「舰队总览」勾选目标账号后点击「批量放通全端口」；如需单号精细添加端口规则，请在顶部切换器选择具体账号。
              </p>
            </div>
          ) : (
            <NetworkTab
              accountId={selectedAccountId}
              securityLists={secLists}
              loading={loading}
              onRefresh={() => loadData(selectedAccountId, 'network')}
              onToast={showToast}
            />
          ))}

        {tab === 'storage' &&
          (isFleet ? (
            <div className="srf-card srf-pad text-sm space-y-2" style={{ color: 'var(--srf-ink-2)' }}>
              <p className="font-semibold">引导卷扩容与快照需指定单个账号</p>
              <p className="text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                请在顶部切换器选择具体账号，或在「舰队总览」查看各账号存储占用与孤立卷数量后点击「进入管理」。
              </p>
            </div>
          ) : (
            <StorageTab
              accountId={selectedAccountId}
              volumes={volumes}
              loading={loading}
              onRefresh={() => loadData(selectedAccountId, 'storage')}
              onToast={showToast}
            />
          ))}

        {tab === 'settings' && (
          <SettingsTab
            accounts={accounts}
            onReloadAccounts={() => {
              loadAccounts()
              if (selectedAccountId === 'ALL') loadData('ALL', 'overview')
            }}
            onToast={showToast}
          />
        )}
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}
