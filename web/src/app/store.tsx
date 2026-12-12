import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AccountSummary, api, FleetInstance, FleetOverviewResp, HealthReport } from '../api'
import { errMsg, usePersistent } from '../lib/hooks'
import { useToast } from '../ui/toast'

export type Theme = 'light' | 'dark'

interface AppState {
  accounts: AccountSummary[]
  accountsLoaded: boolean
  reloadAccounts: () => Promise<void>
  accountName: (id: string) => string

  /** 'ALL', 'GROUP:<name>', or an account id — the console-wide scope. */
  scope: string
  setScope: (id: string) => void
  scopedIds: string[]
  groups: { name: string; count: number }[]
  /** 'lite' hides advanced menus (setting in 系统设置; Docker defaults to lite) */
  edition: 'full' | 'lite'
  setEdition: (e: 'full' | 'lite') => Promise<void>

  health: Record<string, HealthReport>
  mergeHealth: (reports: HealthReport[]) => void

  fleet: FleetOverviewResp | null
  fleetLoading: boolean
  fleetAt: number | null
  reloadFleet: (silent?: boolean) => Promise<void>

  /** Last instance list seen anywhere; feeds the command palette. */
  instanceCache: FleetInstance[]
  setInstanceCache: (list: FleetInstance[]) => void

  theme: Theme
  setTheme: (t: Theme) => void
}

const Ctx = createContext<AppState | null>(null)

export function useApp() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useApp outside provider')
  return v
}

export function AppProvider({ children }: { children: ReactNode }) {
  const toast = useToast()
  const [accounts, setAccounts] = useState<AccountSummary[]>([])
  const [accountsLoaded, setAccountsLoaded] = useState(false)
  const [scope, setScopeRaw] = usePersistent<string>('oci-pilot-scope', 'ALL')
  const [health, setHealth] = useState<Record<string, HealthReport>>({})
  const [fleet, setFleet] = useState<FleetOverviewResp | null>(null)
  const [fleetLoading, setFleetLoading] = useState(false)
  const [fleetAt, setFleetAt] = useState<number | null>(null)
  const [instanceCache, setInstanceCache] = useState<FleetInstance[]>([])
  const fleetReq = useRef<Promise<void> | null>(null)

  const [theme, setThemeRaw] = useState<Theme>(() => (document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light'))

  const setTheme = useCallback((t: Theme) => {
    const root = document.documentElement
    root.classList.add('theme-anim')
    root.dataset.theme = t
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#15181e' : '#ffffff')
    try {
      localStorage.setItem('oci-pilot-theme', t)
    } catch {
    /* storage unavailable (e.g. private mode): ignore */
  }
    window.setTimeout(() => root.classList.remove('theme-anim'), 260)
    setThemeRaw(t)
  }, [])

  const reloadAccounts = useCallback(async () => {
    try {
      const list = await api.listAccounts()
      setAccounts(list)
      setScopeRaw((prev) => {
        if (prev === 'ALL') return prev
        if (prev.startsWith('GROUP:')) {
          const g = prev.slice(6)
          return list.some((a) => (a.group || '').trim() === g) ? prev : 'ALL'
        }
        return list.some((a) => a.id === prev) ? prev : 'ALL'
      })
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setAccountsLoaded(true)
    }
  }, [toast, setScopeRaw])

  const mergeHealth = useCallback((reports: HealthReport[]) => {
    setHealth((prev) => {
      const next = { ...prev }
      for (const r of reports) next[r.account_id] = r
      return next
    })
  }, [])

  const reloadFleet = useCallback(
    async (silent = false) => {
      // Share one in-flight request between callers (dashboard + sidebar + accounts page).
      if (fleetReq.current) return fleetReq.current
      const run = (async () => {
        setFleetLoading(true)
        try {
          const res = await api.fleetOverview()
          setFleet(res)
          setFleetAt(Date.now())
          mergeHealth(res.accounts.map((a) => a.health))
        } catch (e) {
          if (!silent) toast(errMsg(e), { isErr: true })
        } finally {
          setFleetLoading(false)
          fleetReq.current = null
        }
      })()
      fleetReq.current = run
      return run
    },
    [mergeHealth, toast],
  )

  useEffect(() => {
    reloadAccounts()
  }, [reloadAccounts])

  const accountName = useCallback(
    (id: string) => {
      const a = accounts.find((x) => x.id === id)
      return a ? a.tenancy_name || a.name : id
    },
    [accounts],
  )

  const groups = useMemo(() => {
    const map = new Map<string, number>()
    for (const a of accounts) {
      const g = (a.group || '').trim()
      if (g) map.set(g, (map.get(g) ?? 0) + 1)
    }
    return Array.from(map.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({ name, count }))
  }, [accounts])

  const scopedIds = useMemo(() => {
    if (scope === 'ALL') return accounts.map((a) => a.id)
    if (scope.startsWith('GROUP:')) {
      const g = scope.slice(6)
      return accounts.filter((a) => (a.group || '').trim() === g).map((a) => a.id)
    }
    return accounts.some((a) => a.id === scope) ? [scope] : []
  }, [scope, accounts])

  const [edition, setEditionState] = useState<'full' | 'lite'>('full')
  useEffect(() => {
    api
      .getSystemSettings()
      .then((s) => setEditionState(s.edition === 'lite' ? 'lite' : 'full'))
      .catch(() => {})
  }, [])
  const setEdition = useCallback(async (e: 'full' | 'lite') => {
    await api.updateSystemSettings({ edition: e })
    setEditionState(e)
  }, [])

  // A scope that points at a deleted account or an emptied group falls back to all accounts.
  useEffect(() => {
    if (accountsLoaded && scope !== 'ALL' && scopedIds.length === 0) setScopeRaw('ALL')
  }, [accountsLoaded, scope, scopedIds.length, setScopeRaw])

  const value: AppState = {
    accounts,
    accountsLoaded,
    reloadAccounts,
    accountName,
    scope,
    setScope: setScopeRaw,
    scopedIds,
    groups,
    edition,
    setEdition,
    health,
    mergeHealth,
    fleet,
    fleetLoading,
    fleetAt,
    reloadFleet,
    instanceCache,
    setInstanceCache,
    theme,
    setTheme,
  }

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}
