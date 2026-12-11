import { FormEvent, useEffect, useState } from 'react'
import { Cloud, Lock } from 'lucide-react'
import { api, getPilotToken, setPilotToken } from './api'
import { CommandPalette } from './app/CommandPalette'
import { Shell } from './app/Shell'
import { AppProvider } from './app/store'
import { errMsg } from './lib/hooks'
import { href, Route, useRoute } from './lib/router'
import { AccountDetail } from './pages/accounts/AccountDetail'
import { AccountsPage } from './pages/accounts/AccountsPage'
import { QiRelay } from './pages/accounts/QiRelay'
import { Dashboard } from './pages/Dashboard'
import { GrabberPage } from './pages/grabber/GrabberPage'
import { InstanceDetail } from './pages/instances/InstanceDetail'
import { InstancesPage } from './pages/instances/InstancesPage'
import { SecurityListsPage } from './pages/network/SecurityListsPage'
import { ReservedIpsPage } from './pages/network/ReservedIpsPage'
import { IpHuntPage } from './pages/network/IpHuntPage'
import { LimitsPage } from './pages/governance/LimitsPage'
import { AuditPage } from './pages/governance/AuditPage'
import { SecurityPage } from './pages/SecurityPage'
import { NotificationsPage, SystemPage } from './pages/SettingsPage'
import { BootVolumesPage } from './pages/storage/BootVolumesPage'
import { BlockVolumesPage } from './pages/storage/BlockVolumesPage'
import { BackupsPage } from './pages/storage/BackupsPage'
import { ImagesPage } from './pages/storage/ImagesPage'
import { BucketsPage } from './pages/objectstorage/BucketsPage'
import { BucketDetail } from './pages/objectstorage/BucketDetail'
import { NsgPage } from './pages/network/NsgPage'
import { TrafficPage } from './pages/monitoring/TrafficPage'
import { DdnsPage } from './pages/automation/DdnsPage'
import { WorkflowsPage } from './pages/automation/WorkflowsPage'
import { EmptyState } from './ui/bits'
import { ToastProvider } from './ui/toast'

function Page({ route }: { route: Route }) {
  const s = route.segments
  const key = route.path
  switch (s[0]) {
    case undefined:
      return <Dashboard />
    case 'compute':
      if (s[1] === 'instances' && s[2] && s[3]) return <InstanceDetail key={key} accountId={s[2]} instanceId={s[3]} />
      if (s[1] === 'instances') return <InstancesPage route={route} />
      if (s[1] === 'grabber') return <GrabberPage route={route} />
      if (s[1] === 'tasks') return <IpHuntPage key={route.query.get('kind') ?? ''} route={route} />
      break
    case 'network':
      if (s[1] === 'security-lists') return <SecurityListsPage route={route} />
      if (s[1] === 'reserved-ips') return <ReservedIpsPage route={route} />
      if (s[1] === 'ip-hunt') return <IpHuntPage route={route} />
      if (s[1] === 'nsgs') return <NsgPage route={route} />
      break
    case 'governance':
      if (s[1] === 'limits') return <LimitsPage route={route} />
      if (s[1] === 'audit') return <AuditPage route={route} />
      break
    case 'storage':
      if (s[1] === 'boot-volumes') return <BootVolumesPage key={route.query.get('orphaned') ?? ''} route={route} />
      if (s[1] === 'block-volumes') return <BlockVolumesPage route={route} />
      if (s[1] === 'backups') return <BackupsPage route={route} />
      if (s[1] === 'images') return <ImagesPage route={route} />
      if (s[1] === 'buckets' && s[2] && s[3] && s[4]) return <BucketDetail key={key} accountId={s[2]} region={s[3]} bucket={s[4]} />
      if (s[1] === 'buckets') return <BucketsPage route={route} />
      break
    case 'monitoring':
      if (s[1] === 'traffic') return <TrafficPage />
      break
    case 'automation':
      if (s[1] === 'ddns') return <DdnsPage />
      if (s[1] === 'workflows') return <WorkflowsPage />
      break
    case 'identity':
      if (s[1] === 'accounts' && s[2]) return <AccountDetail key={key} accountId={s[2]} />
      if (s[1] === 'accounts') return <AccountsPage key={`${route.query.get('status')}${route.query.get('quota')}`} route={route} />
      break
    case 'settings':
      if (s[1] === 'notifications') return <NotificationsPage />
      if (s[1] === 'system') return <SystemPage />
      if (s[1] === 'security') return <SecurityPage />
      break
  }
  return (
    <EmptyState
      title="页面不存在"
      action={
        <a className="btn" href={href('/')}>
          返回概览
        </a>
      }
    >
      {route.path}
    </EmptyState>
  )
}

function Console() {
  const route = useRoute()
  const [palette, setPalette] = useState(false)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = t.closest('input,textarea,select,[contenteditable=true]')
      if ((e.key === 'k' || e.key === 'K') && (e.metaKey || e.ctrlKey)) {
        e.preventDefault()
        setPalette((v) => !v)
      } else if (e.key === '/' && !typing && !document.querySelector('[data-overlay]')) {
        e.preventDefault()
        setPalette(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  return (
    <Shell route={route} onOpenPalette={() => setPalette(true)}>
      <Page route={route} />
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </Shell>
  )
}

function Login({ onUnlocked, totp }: { onUnlocked: () => void; totp: boolean }) {
  const [pw, setPw] = useState('')
  const [code, setCode] = useState('')
  const [needCode, setNeedCode] = useState(totp)
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setErr('')
    try {
      const res = await api.authLogin(pw, needCode ? code : undefined)
      setPilotToken(res.token)
      onUnlocked()
    } catch (e) {
      const msg = errMsg(e) || '密码错误'
      if (msg.includes('验证码')) setNeedCode(true)
      setErr(msg)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-bg p-4">
      <form onSubmit={submit} className="card anim-pop w-full max-w-[360px] p-6" style={{ boxShadow: 'var(--shadow-pop)' }}>
        <div className="mb-5 flex items-center gap-2.5">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-[var(--accent-ink)]">
            <Cloud className="h-5 w-5" />
          </span>
          <div>
            <h1 className="text-[16px] font-semibold leading-tight">OCI Pilot</h1>
            <p className="text-[12px] text-ink-3">面板已锁定，请登录</p>
          </div>
        </div>
        <label className="field-label" htmlFor="pw">
          访问密码
        </label>
        <input id="pw" type="password" autoFocus className="input" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" />
        {needCode && (
          <>
            <label className="field-label mt-3" htmlFor="code">
              两步验证码
            </label>
            <input
              id="code"
              className="input mono text-center tracking-[0.3em]"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
            />
          </>
        )}
        {err && <p className="mt-2 text-[12px] text-bad">{err}</p>}
        <button type="submit" className="btn btn-primary mt-4 w-full" disabled={busy || !pw || (needCode && code.length !== 6)}>
          <Lock /> {busy ? '验证中…' : '登录'}
        </button>
      </form>
    </div>
  )
}

export default function App() {
  const [locked, setLocked] = useState<boolean | null>(null)
  const [totp, setTotp] = useState(false)

  useEffect(() => {
    const onAuth = () => setLocked(true)
    window.addEventListener('oci-auth-required', onAuth)
    api
      .authStatus()
      .then((s) => {
        setTotp(s.totp)
        setLocked(s.locked && !getPilotToken())
      })
      .catch(() => setLocked(false))
    return () => window.removeEventListener('oci-auth-required', onAuth)
  }, [])

  // Quick-import relay window opened by the console bookmarklet: token-gated, no panel login needed.
  const relay = /^#\/qi\/([0-9a-f]{48})$/.exec(window.location.hash)
  if (relay) return <QiRelay token={relay[1]} />

  if (locked === null) return null

  return (
    <ToastProvider>
      {locked ? (
        <Login totp={totp} onUnlocked={() => setLocked(false)} />
      ) : (
        <AppProvider>
          <Console />
        </AppProvider>
      )}
    </ToastProvider>
  )
}
