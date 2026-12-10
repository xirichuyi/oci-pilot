import { ReactNode, useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Copy, Search, X } from 'lucide-react'
import { AccountSummary } from '../../api'

export interface ToastItem {
  id: string
  msg: string
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

export function Modal({
  open,
  title,
  subtitle,
  onClose,
  children,
  footer,
}: {
  open: boolean
  title: string
  subtitle?: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
}) {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose])

  if (!open) return null
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="srf-card srf-reveal w-full max-w-md overflow-hidden"
        style={{ background: 'var(--srf-raised)', boxShadow: 'var(--srf-tip-shadow)' }}
      >
        <div
          className="flex items-start justify-between gap-3 border-b px-6 py-4"
          style={{ borderColor: 'var(--srf-line)' }}
        >
          <div>
            <h3 className="srf-ctitle">{title}</h3>
            {subtitle && <p className="srf-csub">{subtitle}</p>}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭"
            className="srf-btn srf-btn-sm"
            style={{ padding: '4px 6px' }}
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-6 py-5">{children}</div>
        {footer && (
          <div
            className="flex items-center justify-end gap-2 border-t px-6 py-3.5"
            style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-well)' }}
          >
            {footer}
          </div>
        )}
      </div>
    </div>
  )
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[]
  onDismiss: (id: string) => void
}) {
  if (toasts.length === 0) return null
  return (
    <div className="fixed bottom-5 right-5 z-50 flex w-full max-w-sm flex-col gap-2.5">
      {toasts.map((t) => (
        <div
          key={t.id}
          className="srf-reveal flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm"
          style={{
            background: 'var(--srf-raised)',
            borderColor: t.isErr ? 'var(--srf-bad)' : 'var(--srf-good)',
            boxShadow: 'var(--srf-tip-shadow)',
          }}
        >
          <div className="min-w-0 flex-1 space-y-2">
            <div
              className="break-all font-medium leading-snug"
              style={{ color: t.isErr ? 'var(--srf-bad)' : 'var(--srf-ink)' }}
            >
              {t.msg}
            </div>
            {t.actionLabel && t.onAction && (
              <button
                type="button"
                onClick={t.onAction}
                className="srf-btn srf-btn-sm"
                style={{ padding: '3px 9px' }}
              >
                <Copy className="h-3 w-3" /> {t.actionLabel}
              </button>
            )}
          </div>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            aria-label="关闭通知"
            style={{ color: 'var(--srf-ink-3)' }}
            className="mt-0.5 hover:opacity-80"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ))}
    </div>
  )
}

export function SkeletonBlock({ className = '' }: { className?: string }) {
  return (
    <div
      className={`animate-pulse rounded-lg ${className}`}
      style={{ background: 'var(--srf-well)' }}
    />
  )
}

export function SkeletonKpis() {
  return (
    <div className="srf-kpis">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="srf-kpi">
          <SkeletonBlock className="h-4 w-28" />
          <SkeletonBlock className="mt-2 h-8 w-36" />
          <SkeletonBlock className="mt-2 h-2 w-full" />
          <SkeletonBlock className="mt-1 h-3 w-24" />
        </div>
      ))}
    </div>
  )
}

export function SkeletonTable() {
  return (
    <div className="srf-card srf-pad space-y-3">
      <SkeletonBlock className="h-6 w-40" />
      <SkeletonBlock className="h-10 w-full" />
      <SkeletonBlock className="h-12 w-full" />
      <SkeletonBlock className="h-12 w-full" />
      <SkeletonBlock className="h-12 w-full" />
    </div>
  )
}

export function AccountSwitcher({
  accounts,
  selectedId,
  healthMap,
  onSelect,
  onAddNew,
}: {
  accounts: AccountSummary[]
  selectedId: string
  healthMap: Record<string, string>
  onSelect: (id: string) => void
  onAddNew: () => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const ref = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    return () => document.removeEventListener('mousedown', onDoc)
  }, [])

  const isAll = selectedId === 'ALL'
  const active = isAll ? null : accounts.find((a) => a.id === selectedId)
  const filtered = accounts.filter((a) => {
    const term = q.trim().toLowerCase()
    if (!term) return true
    return `${a.tenancy_name || ''} ${a.name} ${a.user_email || ''} ${a.region}`.toLowerCase().includes(term)
  })

  const dotClass = (id: string) => {
    const s = healthMap[id]
    if (s === 'ALIVE') return 'good'
    if (s === 'RATE_LIMITED') return 'warn'
    if (s === 'AUTH_FAILED' || s === 'ERROR') return 'bad'
    return ''
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="srf-btn"
        style={{ minWidth: 230, justifyContent: 'space-between', padding: '6px 12px' }}
      >
        <span className="flex items-center gap-2 truncate">
          {isAll ? (
            <>
              <span className="srf-dot good" />
              <span className="truncate font-medium">全部账号 · 舰队模式 ({accounts.length})</span>
            </>
          ) : active ? (
            <>
              <span className={`srf-dot ${dotClass(active.id)}`} />
              <span className="truncate font-medium">{active.tenancy_name || active.name}</span>
              <span className="text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                {active.region}
              </span>
            </>
          ) : (
            <span className="truncate font-medium">未配置账号</span>
          )}
        </span>
        <ChevronDown className="h-3.5 w-3.5 shrink-0" style={{ color: 'var(--srf-ink-3)' }} />
      </button>

      {open && (
        <div
          className="srf-card srf-reveal absolute right-0 mt-2 w-80 overflow-hidden z-50"
          style={{ background: 'var(--srf-raised)', boxShadow: 'var(--srf-tip-shadow)' }}
        >
          {accounts.length > 3 && (
            <div className="border-b p-2.5" style={{ borderColor: 'var(--srf-line)' }}>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5"
                  style={{ color: 'var(--srf-ink-3)' }}
                />
                <input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="搜索租户名、邮箱或区域..."
                  className="srf-input pl-8"
                  style={{ padding: '5px 8px 5px 28px', fontSize: 12 }}
                />
              </div>
            </div>
          )}

          <div className="max-h-64 overflow-y-auto p-1.5 space-y-0.5">
            <button
              type="button"
              onClick={() => {
                onSelect('ALL')
                setOpen(false)
              }}
              className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition"
              style={{
                background: isAll ? 'var(--srf-accent-soft)' : 'transparent',
              }}
            >
              <div>
                <div className="flex items-center gap-2">
                  <span className="srf-dot good" />
                  <span className="text-sm font-semibold">全部账号（舰队视图）</span>
                </div>
                <div className="pl-4 text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                  全局巡检、跨号搜 IP、批量抢机与批量放通
                </div>
              </div>
              {isAll && <Check className="h-4 w-4 shrink-0" style={{ color: 'var(--srf-accent)' }} />}
            </button>

            <div className="my-1 border-t" style={{ borderColor: 'var(--srf-line)' }} />

            {filtered.map((a) => {
              const isSel = a.id === selectedId
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => {
                    onSelect(a.id)
                    setOpen(false)
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left transition"
                  style={{
                    background: isSel ? 'var(--srf-accent-soft)' : 'transparent',
                  }}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`srf-dot ${dotClass(a.id)}`} />
                      <span className="truncate text-sm font-medium">{a.tenancy_name || a.name}</span>
                      <span className="text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                        {a.region}
                      </span>
                    </div>
                    {a.user_email && (
                      <div className="truncate pl-4 text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                        {a.user_email}
                      </div>
                    )}
                  </div>
                  {isSel && <Check className="h-4 w-4 shrink-0" style={{ color: 'var(--srf-accent)' }} />}
                </button>
              )
            })}
          </div>

          <div className="border-t p-2" style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-well)' }}>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                onAddNew()
              }}
              className="srf-btn srf-btn-sm w-full"
            >
              + 批量 / 单个导入甲骨文账号
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
