import { ReactNode, useState } from 'react'
import { Check, Copy, Search, X } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { copyText } from '../lib/hooks'
import { STATE_LABEL, stateTone, Tone, TRANSITIONAL } from '../lib/format'
import { useToast } from './toast'

const TONE_CLASS: Record<Tone, string> = {
  good: 'badge-good',
  warn: 'badge-warn',
  bad: 'badge-bad',
  info: 'badge-info',
  neutral: '',
}

export function Badge({ tone = 'neutral', children, dot, pulse }: { tone?: Tone; children: ReactNode; dot?: boolean; pulse?: boolean }) {
  return (
    <span className={`badge ${TONE_CLASS[tone]}`}>
      {dot && <span className={`dot ${pulse ? 'dot-pulse' : ''}`} />}
      {children}
    </span>
  )
}

export function StateBadge({ state, label }: { state: string; label?: string }) {
  const tone = state === 'RUNNING_JOB' ? 'info' : stateTone(state)
  return (
    <Badge tone={tone} dot pulse={TRANSITIONAL.has(state) || state === 'RUNNING_JOB'}>
      {label ?? STATE_LABEL[state] ?? state}
    </Badge>
  )
}

export function PageHeader({
  title,
  description,
  actions,
  icon: Icon,
}: {
  title: ReactNode
  description?: ReactNode
  actions?: ReactNode
  icon?: LucideIcon
}) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3">
        {Icon && (
          <span className="mt-1 flex h-9 w-9 flex-none items-center justify-center rounded-[10px] bg-accent-soft text-accent">
            <Icon className="h-[18px] w-[18px]" />
          </span>
        )}
        <div className="min-w-0">
          <h1 className="text-[26px] font-semibold leading-tight">{title}</h1>
          {description && <p className="mt-1.5 max-w-[80ch] text-[13.5px] leading-relaxed text-ink-2">{description}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Tabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string; count?: number }[]
  value: T
  onChange: (id: T) => void
}) {
  return (
    <div role="tablist" className="mb-4 flex gap-1 overflow-x-auto border-b border-line">
      {tabs.map((t) => {
        const on = t.id === value
        return (
          <button
            key={t.id}
            role="tab"
            type="button"
            aria-selected={on}
            onClick={() => onChange(t.id)}
            className={`relative -mb-px flex h-10 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 text-[13px] font-medium transition-colors ${
              on ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink'
            }`}
          >
            {t.label}
            {t.count !== undefined && <span className="rounded-full bg-surface-3 px-1.5 text-[11px] text-ink-3">{t.count}</span>}
          </button>
        )
      })}
    </div>
  )
}

export function CopyButton({ text, label, className = '' }: { text: string; label?: string; className?: string }) {
  const [done, setDone] = useState(false)
  const toast = useToast()
  return (
    <button
      type="button"
      title={`复制 ${label ?? text}`}
      className={`inline-flex h-6 w-6 flex-none items-center justify-center rounded text-ink-3 hover:bg-surface-3 hover:text-ink ${className}`}
      onClick={(e) => {
        e.stopPropagation()
        copyText(text).then(() => {
          setDone(true)
          toast(`已复制${label ? ` ${label}` : ''}`)
          window.setTimeout(() => setDone(false), 1200)
        })
      }}
    >
      {done ? <Check className="h-3.5 w-3.5 text-good" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  )
}

/** Value with an inline copy button (IP, OCID, etc.). */
export function Copyable({ value, label, mono = true, truncate }: { value?: string | null; label?: string; mono?: boolean; truncate?: number }) {
  if (!value) return <span className="text-ink-3">—</span>
  const shown = truncate && value.length > truncate ? `${value.slice(0, 6)}…${value.slice(-(truncate - 7))}` : value
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <span className={`${mono ? 'mono' : ''} truncate`} title={value}>
        {shown}
      </span>
      <CopyButton text={value} label={label} />
    </span>
  )
}

export function KV({ items, cols = 2 }: { items: { k: string; v: ReactNode }[]; cols?: 1 | 2 }) {
  return (
    <dl className={`grid gap-x-8 ${cols === 2 ? 'md:grid-cols-2' : ''}`}>
      {items.map((it) => (
        <div key={it.k} className="flex min-w-0 items-start gap-4 border-b border-line py-2.5 last:border-b-0">
          <dt className="w-32 flex-none text-ink-3">{it.k}</dt>
          <dd className="min-w-0 flex-1 break-words">{it.v}</dd>
        </div>
      ))}
    </dl>
  )
}

export function Section({ title, actions, children, pad = true }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; pad?: boolean }) {
  return (
    <section className="card">
      {(title || actions) && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-5 py-3.5">
          <h2 className="text-[17px] font-semibold">{title}</h2>
          {actions && <div className="flex items-center gap-2">{actions}</div>}
        </div>
      )}
      <div className={pad ? 'px-5 py-4' : ''}>{children}</div>
    </section>
  )
}

export function SearchInput({
  value,
  onChange,
  placeholder,
  width = 260,
}: {
  value: string
  onChange: (v: string) => void
  placeholder?: string
  width?: number
}) {
  return (
    <div className="relative" style={{ width }}>
      <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="input input-sm"
        style={{ paddingLeft: 28, paddingRight: value ? 26 : 10 }}
        onKeyDown={(e) => e.key === 'Escape' && value && (e.stopPropagation(), onChange(''))}
      />
      {value && (
        <button type="button" aria-label="清空" onClick={() => onChange('')} className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-ink-3 hover:text-ink">
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  )
}

/** Left-hand filter column used by list pages (OCI's "list scope" panel). */
export function FilterPanel({ children, onReset, active }: { children: ReactNode; onReset?: () => void; active?: boolean }) {
  return (
    <aside className="w-full flex-none lg:w-[220px]">
      <div className="card p-3 lg:sticky lg:top-4">
        <div className="mb-1 flex items-center justify-between">
          <span className="text-[12px] font-semibold uppercase tracking-wide text-ink-3">筛选</span>
          {active && onReset && (
            <button type="button" className="link text-[12px]" onClick={onReset}>
              清除
            </button>
          )}
        </div>
        <div className="space-y-4">{children}</div>
      </div>
    </aside>
  )
}

export function FilterGroup<T extends string>({
  title,
  options,
  value,
  onChange,
  multi = true,
}: {
  title: string
  options: { id: T; label: string; count?: number; tone?: Tone }[]
  value: T[]
  onChange: (v: T[]) => void
  multi?: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  if (options.length === 0) return null
  const shown = expanded ? options : options.slice(0, 6)
  return (
    <div>
      <div className="mb-1.5 text-[12px] font-semibold text-ink-2">{title}</div>
      <div className="space-y-0.5">
        {shown.map((o) => {
          const on = value.includes(o.id)
          return (
            <label key={o.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-[13px] hover:bg-surface-2">
              <input
                type={multi ? 'checkbox' : 'radio'}
                checked={on}
                onChange={() => onChange(multi ? (on ? value.filter((x) => x !== o.id) : [...value, o.id]) : on ? [] : [o.id])}
              />
              {o.tone && <span className={`dot ${o.tone === 'good' ? 'text-good' : o.tone === 'bad' ? 'text-bad' : o.tone === 'warn' ? 'text-warn' : 'text-ink-3'}`} />}
              <span className="min-w-0 flex-1 truncate" title={o.label}>
                {o.label}
              </span>
              {o.count !== undefined && <span className="text-[11px] text-ink-3">{o.count}</span>}
            </label>
          )
        })}
      </div>
      {options.length > 6 && (
        <button type="button" className="link mt-1 text-[12px]" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '收起' : `显示全部 ${options.length} 项`}
        </button>
      )}
    </div>
  )
}

export function BulkBar({ count, onClear, children }: { count: number; onClear: () => void; children: ReactNode }) {
  if (count === 0) return null
  return (
    <div className="anim-pop flex flex-wrap items-center gap-2 rounded-md bg-accent-soft px-2.5 py-1">
      <span className="text-[12px] font-semibold text-accent">已选 {count} 项</span>
      <span className="h-4 w-px bg-line-strong" />
      {children}
      <button type="button" className="btn btn-ghost btn-sm" onClick={onClear}>
        取消选择
      </button>
    </div>
  )
}

export function Meter({ used, limit, unit, warnAt = 0.9 }: { used: number; limit: number; unit?: string; warnAt?: number }) {
  const rawPct = limit > 0 ? Math.round((used / limit) * 100) : 0
  const pct = limit > 0 ? Math.min(1, used / limit) : 0
  const tone = used > limit ? 'bg-bad' : pct >= warnAt ? 'bg-warn' : 'bg-accent'
  return (
    <div>
      <div className="flex items-baseline justify-between text-[12px]">
        <span>
          <span className="text-[15px] font-semibold text-ink">{used}</span>
          <span className="text-ink-3">
            {' '}
            / {limit} {unit}
          </span>
        </span>
        <span className={used > limit ? 'font-semibold text-bad' : 'text-ink-3'}>{rawPct}%</span>
      </div>
      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-surface-3">
        <div className={`h-full rounded-full ${tone} transition-[width] duration-500`} style={{ width: `${pct * 100}%` }} />
      </div>
    </div>
  )
}

export function EmptyState({ icon: Icon, title, children, action }: { icon?: LucideIcon; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="card flex flex-col items-center px-6 py-14 text-center">
      {Icon && (
        <span className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-surface-3 text-ink-3">
          <Icon className="h-5 w-5" />
        </span>
      )}
      <h3 className="font-display text-[19px] font-semibold">{title}</h3>
      {children && <div className="mt-1 max-w-md text-[13px] text-ink-3">{children}</div>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

export function ErrorBanner({ error, onRetry }: { error: string; onRetry?: () => void }) {
  return (
    <div className="mb-4 flex items-start gap-3 rounded-lg border border-bad/30 bg-bad-soft px-4 py-3 text-[13px] text-bad">
      <span className="min-w-0 flex-1 break-words">{error}</span>
      {onRetry && (
        <button type="button" className="btn btn-sm" onClick={onRetry}>
          重试
        </button>
      )}
    </div>
  )
}

/** Collapsible summary banner for multi-account load failures (prevents screen-flooding). */
export function ErrorsBanner({
  errors,
  label,
  onRetry,
}: {
  errors: { label?: string; account_id?: string; region?: string; error: string }[]
  label?: (accountId: string) => string
  onRetry?: () => void
}) {
  const [open, setOpen] = useState(false)
  if (!errors.length) return null
  if (errors.length === 1) {
    const e = errors[0]
    const who = e.label ?? (e.account_id && label ? label(e.account_id) : e.account_id ?? '')
    const prefix = [who, e.region].filter(Boolean).join(' · ')
    return <ErrorBanner error={prefix ? `${prefix}: ${e.error}` : e.error} onRetry={onRetry} />
  }
  return (
    <div className="mb-4 rounded-lg border border-bad/30 bg-bad-soft px-4 py-2.5 text-[13px] text-bad">
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={() => setOpen((v) => !v)} className="flex min-w-0 flex-1 items-center gap-2 text-left font-medium hover:underline">
          <span>{errors.length} 个账号/区域加载失败</span>
          <span className="text-[12px] font-normal opacity-80">{open ? '收起明细 ▲' : '展开明细 ▼'}</span>
        </button>
        {onRetry && (
          <button type="button" className="btn btn-sm" onClick={onRetry}>
            重试
          </button>
        )}
      </div>
      {open && (
        <ul className="mt-2.5 max-h-52 space-y-1 overflow-y-auto border-t border-bad/20 pt-2 text-[12px]">
          {errors.map((e, i) => {
            const who = e.label ?? (e.account_id && label ? label(e.account_id) : e.account_id ?? '')
            const prefix = [who, e.region].filter(Boolean).join(' · ')
            return (
              <li key={i} className="break-words">
                {prefix && <strong className="mr-1.5">{prefix}:</strong>}
                <span className="opacity-90">{e.error}</span>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export function LoadProgress({ done, total, loading }: { done: number; total: number; loading: boolean }) {
  if (!loading || total <= 1) return null
  const pct = Math.min(100, Math.round((done / Math.max(1, total)) * 100))
  return (
    <div className="mb-3 flex items-center gap-3 rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-[12px] text-ink-2">
      <span>
        正在陆续加载账号：{done} / {total}
      </span>
      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3">
        <div className="h-full rounded-full bg-accent transition-[width] duration-300" style={{ width: `${pct}%` }} />
      </div>
    </div>
  )
}

export function Field({ label, hint, children, className = '' }: { label: ReactNode; hint?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <div className={className}>
      <label className="field-label">{label}</label>
      {children}
      {hint && <p className="field-hint">{hint}</p>}
    </div>
  )
}
