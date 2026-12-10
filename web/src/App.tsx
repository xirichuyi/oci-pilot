import { useCallback, useEffect, useState } from 'react'
import {
  Activity,
  Cloud,
  HardDrive,
  Rocket,
  Server,
  Settings,
  Shield,
} from 'lucide-react'
import {
  AccountSummary,
  api,
  BootVolumeInfo,
  FreeTierAudit,
  InstanceInfo,
  SecurityListInfo,
} from './api'
import { OverviewTab } from './components/OverviewTab'
import { InstancesTab } from './components/InstancesTab'
import { GrabberTab } from './components/GrabberTab'
import { NetworkTab, StorageTab } from './components/NetworkStorageTabs'
import { SettingsTab } from './components/SettingsTab'

type Tab = 'overview' | 'instances' | 'grabber' | 'network' | 'storage' | 'settings'

export default function App() {
  const [tab, setTab] = useState<Tab>('overview')
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [selectedAccountId, setSelectedAccountId] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; isErr?: boolean } | null>(null)

  const [audit, setAudit] = useState<FreeTierAudit | null>(null)
  const [instances, setInstances] = useState<InstanceInfo[]>([])
  const [secLists, setSecLists] = useState<SecurityListInfo[]>([])
  const [volumes, setVolumes] = useState<BootVolumeInfo[]>([])
  const [loading, setLoading] = useState(false)

  const showToast = useCallback((msg: string, isErr = false) => {
    setToast({ msg, isErr })
    setTimeout(() => setToast(null), 4000)
  }, [])

  const loadAccounts = useCallback(async () => {
    try {
      const list = await api.listAccounts()
      setAccounts(list)
      setSelectedAccountId((prev) => {
        if (prev && list.some((a) => a.id === prev)) return prev
        return list[0]?.id ?? null
      })
    } catch (e: unknown) {
      showToast(e instanceof Error ? e.message : String(e), true)
    }
  }, [showToast])

  useEffect(() => {
    loadAccounts()
  }, [loadAccounts])

  const loadAccountData = useCallback(
    async (accId: string, activeTab: Tab) => {
      setLoading(true)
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
        showToast(e instanceof Error ? e.message : String(e), true)
      } finally {
        setLoading(false)
      }
    },
    [showToast],
  )

  useEffect(() => {
    if (selectedAccountId && ['overview', 'instances', 'network', 'storage'].includes(tab)) {
      loadAccountData(selectedAccountId, tab)
    }
  }, [selectedAccountId, tab, loadAccountData])

  const navItems: { id: Tab; label: string; icon: typeof Activity }[] = [
    { id: 'overview', label: '总览与探活', icon: Activity },
    { id: 'instances', label: '实例管理', icon: Server },
    { id: 'grabber', label: '自动抢机', icon: Rocket },
    { id: 'network', label: '网络与安全组', icon: Shield },
    { id: 'storage', label: '存储与备份', icon: HardDrive },
    { id: 'settings', label: '账号与通知', icon: Settings },
  ]

  return (
    <div className="flex min-h-screen bg-slate-950 text-slate-100">
      <aside className="w-64 shrink-0 border-r border-slate-800/80 bg-slate-900/50 p-4 flex flex-col justify-between">
        <div className="space-y-6">
          <div className="flex items-center gap-2.5 px-2 pt-1">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-lg shadow-indigo-600/30">
              <Cloud className="h-5 w-5" />
            </div>
            <div>
              <div className="font-bold tracking-tight text-white">OCI Pilot</div>
              <div className="text-[11px] text-slate-400">Rust + React 甲骨文控制面板</div>
            </div>
          </div>

          <div>
            <label className="px-2 text-[11px] font-medium uppercase tracking-wider text-slate-500">
              当前账号
            </label>
            <select
              value={selectedAccountId || ''}
              onChange={(e) => setSelectedAccountId(e.target.value || null)}
              className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200"
            >
              {accounts.length === 0 && <option value="">未配置账号</option>}
              {accounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} ({a.region})
                </option>
              ))}
            </select>
          </div>

          <nav className="space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon
              const active = tab === item.id
              return (
                <button
                  key={item.id}
                  onClick={() => setTab(item.id)}
                  className={`flex w-full items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition ${
                    active
                      ? 'bg-indigo-600/20 text-indigo-300 border border-indigo-500/30'
                      : 'text-slate-400 hover:bg-slate-800/60 hover:text-slate-200 border border-transparent'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {item.label}
                </button>
              )
            })}
          </nav>
        </div>

        <div className="rounded-lg border border-slate-800 bg-slate-950/60 p-3 text-[11px] text-slate-500">
          OCI REST API v20160918
          <br />
          纯 Rust RSA-SHA256 签名引擎
        </div>
      </aside>

      <main className="flex-1 overflow-y-auto p-6 lg:p-8">
        <div className="mx-auto max-w-5xl">
          {tab === 'overview' && (
            <OverviewTab
              accountId={selectedAccountId}
              audit={audit}
              loadingAudit={loading}
              onRefreshAudit={() => selectedAccountId && loadAccountData(selectedAccountId, 'overview')}
              onToast={showToast}
            />
          )}
          {tab === 'instances' && (
            <InstancesTab
              accountId={selectedAccountId}
              instances={instances}
              loading={loading}
              onRefresh={() => selectedAccountId && loadAccountData(selectedAccountId, 'instances')}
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
        </div>
      </main>

      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 rounded-xl border px-4 py-3 text-sm shadow-xl ${
            toast.isErr
              ? 'border-rose-700 bg-rose-950/95 text-rose-200'
              : 'border-emerald-700 bg-emerald-950/95 text-emerald-200'
          }`}
        >
          {toast.msg}
        </div>
      )}
    </div>
  )
}
