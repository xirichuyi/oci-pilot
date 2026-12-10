import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  Cloud,
  HardDrive,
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
  FreeTierAudit,
  HealthReport,
  InstanceInfo,
  SecurityListInfo,
} from './api'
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
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [healthMap, setHealthMap] = useState<Record<string, string>>({})
  const [toasts, setToasts] = useState<ToastItem[]>([])

  const [audit, setAudit] = useState<FreeTierAudit | null>(null)
  const [instances, setInstances] = useState<InstanceInfo[]>([])
  const [secLists, setSecLists] = useState<SecurityListInfo[]>([])
  const [volumes, setVolumes] = useState<BootVolumeInfo[]>([])
  const [loading, setLoading] = useState(false)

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
        if (prev && list.some((a) => a.id === prev)) return prev
        return list[0]?.id ?? null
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

  const loadAccountData = useCallback(
    async (accId: string, activeTab: Tab, silent = false) => {
      if (!silent) setLoading(true)
      try {
        if (activeTab === 'overview') {
          setAudit(await api.audit(accId))
        } else if (activeTab === 'instances') {
          setInstances(await api.listInstances(accId))
        } else if (activeTab === 'network') {
          setSecLists(await api.listSecurityLists(accId))
        } else if (activeTab === 'storage') {
          setVolumes(await api.listBootVolumes(accId))
        }
      } catch (e: unknown) {
        if (!silent) showToast(e instanceof Error ? e.message : String(e), { isErr: true })
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [showToast],
  )

  useEffect(() => {
    if (selectedAccountId && ['overview', 'instances', 'network', 'storage'].includes(tab)) {
      loadAccountData(selectedAccountId, tab)
    }
  }, [selectedAccountId, tab, loadAccountData])

  const handleHealthUpdate = useCallback((reports: HealthReport[]) => {
    const map: Record<string, string> = {}
    for (const r of reports) map[r.account_id] = r.status
    setHealthMap((prev) => ({ ...prev, ...map }))
  }, [])

  const activeAccount = accounts.find((a) => a.id === selectedAccountId) ?? null

  const navItems: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: 'overview', label: '总览探活', icon: Activity },
    { id: 'instances', label: '实例管理', icon: Server },
    { id: 'grabber', label: '自动抢机', icon: Rocket },
    { id: 'network', label: '安全组', icon: Shield },
    { id: 'storage', label: '存储备份', icon: HardDrive },
    { id: 'settings', label: '账号通知', icon: Settings },
  ]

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
            <span className="srf-tag">Oracle Cloud Control Plane</span>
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
              {activeAccount
                ? `${activeAccount.region}${activeAccount.user_email ? ` · ${activeAccount.user_email}` : ''}`
                : 'Oracle Cloud Infrastructure'}
            </p>
            <h1 className="srf-h1">
              {activeAccount ? activeAccount.tenancy_name || activeAccount.name : '未选择甲骨文租户'}
            </h1>
            <p className="srf-lede">
              {activeAccount && audit ? (
                <>
                  当前租户共有 <b>{audit.total_instances}</b> 台实例（<b>{audit.running_instances}</b> 台运行中），
                  已使用 <b>{audit.arm_ocpus_used}C / {audit.arm_memory_gb_used}G</b> ARM 免费额度与{' '}
                  <b>{audit.boot_volume_gb_used} GB</b> 引导卷存储。
                </>
              ) : (
                <>
                  基于纯 Rust RSA-SHA256 签名引擎与 React 打造的甲骨文云全功能控制面板：支持一键抢机、换 IP、升降配、放通安全组与多账号探活。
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

        {tab === 'overview' && (
          <OverviewTab
            accountId={selectedAccountId}
            audit={audit}
            loadingAudit={loading}
            onRefreshAudit={() => selectedAccountId && loadAccountData(selectedAccountId, 'overview')}
            onHealthUpdate={handleHealthUpdate}
            onToast={showToast}
          />
        )}
        {tab === 'instances' && (
          <InstancesTab
            accountId={selectedAccountId}
            instances={instances}
            loading={loading}
            onRefresh={(silent) => selectedAccountId && loadAccountData(selectedAccountId, 'instances', silent)}
            onToast={showToast}
          />
        )}
        {tab === 'grabber' && <GrabberTab accountId={selectedAccountId} onToast={showToast} />}
        {tab === 'network' && (
          <NetworkTab
            accountId={selectedAccountId}
            securityLists={secLists}
            loading={loading}
            onRefresh={() => selectedAccountId && loadAccountData(selectedAccountId, 'network')}
            onToast={showToast}
          />
        )}
        {tab === 'storage' && (
          <StorageTab
            accountId={selectedAccountId}
            volumes={volumes}
            loading={loading}
            onRefresh={() => selectedAccountId && loadAccountData(selectedAccountId, 'storage')}
            onToast={showToast}
          />
        )}
        {tab === 'settings' && (
          <SettingsTab accounts={accounts} onReloadAccounts={loadAccounts} onToast={showToast} />
        )}
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  )
}
