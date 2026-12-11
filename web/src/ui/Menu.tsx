import { ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { LucideIcon } from 'lucide-react'

export type MenuItem =
  | {
      label: string
      icon?: LucideIcon
      onSelect: () => void
      danger?: boolean
      disabled?: boolean
      hint?: string
    }
  | { section: string }
  | 'sep'

/**
 * Dropdown menu rendered in a portal with fixed positioning, so it is never
 * clipped by scrolling table containers. Arrow keys move, Enter selects, Esc closes.
 */
export function Menu({
  items,
  trigger,
  align = 'end',
  width = 208,
}: {
  items: MenuItem[]
  trigger: (props: { onClick: (e: React.MouseEvent) => void; 'aria-expanded': boolean; ref: React.Ref<HTMLButtonElement> }) => ReactNode
  align?: 'start' | 'end'
  width?: number
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<React.CSSProperties>({})
  const btn = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)

  const close = useCallback(() => setOpen(false), [])

  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const est = items.reduce<number>((h, it) => h + (it === 'sep' ? 9 : typeof it === 'object' && 'section' in it ? 26 : 32), 10)
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    // Open downward when it fits (or when there is more room below); otherwise upward. Long menus scroll.
    const up = est > below && above > below
    const left = align === 'end' ? Math.max(8, r.right - width) : Math.min(r.left, window.innerWidth - width - 8)
    const maxHeight = Math.max(160, up ? above : below)
    setPos(up ? { left, bottom: window.innerHeight - r.top + 4, maxHeight } : { left, top: r.bottom + 4, maxHeight })
    // `items` is a new array on every render; only its size affects the estimate.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, align, width, items.length])

  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!panel.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) close()
    }
    // Ignore scrolls right after opening (the browser may scroll the trigger into view).
    const openedAt = performance.now()
    const onScroll = (e: Event) => {
      if (performance.now() - openedAt < 300) return
      if (!panel.current?.contains(e.target as Node)) close()
    }
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', close)
    const t = window.setTimeout(() => panel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus(), 0)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', close)
      window.clearTimeout(t)
    }
  }, [open, close])

  const onKey = (e: React.KeyboardEvent) => {
    const buttons = Array.from(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement)
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      buttons[(i + 1) % buttons.length]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      buttons[(i - 1 + buttons.length) % buttons.length]?.focus()
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault()
      e.stopPropagation()
      close()
      btn.current?.focus()
    }
  }

  return (
    <>
      {trigger({
        ref: btn,
        'aria-expanded': open,
        onClick: (e) => {
          e.stopPropagation()
          setOpen((v) => !v)
        },
      })}
      {open &&
        createPortal(
          <div
            ref={panel}
            role="menu"
            onKeyDown={onKey}
            onClick={(e) => e.stopPropagation()}
            className="anim-pop fixed z-[70] overflow-y-auto overscroll-contain rounded-[12px] border border-line bg-raised p-1"
            style={{ ...pos, width, boxShadow: 'var(--shadow-pop)' }}
          >
            {items.map((it, i) => {
              if (it === 'sep') return <div key={i} className="my-1 border-t border-line" />
              if ('section' in it)
                return (
                  <div key={i} className="px-2.5 pt-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-ink-3">
                    {it.section}
                  </div>
                )
              const Icon = it.icon
              return (
                <button
                  key={i}
                  type="button"
                  role="menuitem"
                  disabled={it.disabled}
                  title={it.hint}
                  onClick={() => {
                    close()
                    it.onSelect()
                  }}
                  className={`flex h-8 w-full items-center gap-2.5 rounded-[8px] px-2.5 text-left text-[13px] outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-40 ${
                    it.danger ? 'text-bad hover:bg-bad-soft focus:bg-bad-soft' : 'text-ink hover:bg-surface-3 focus:bg-surface-3'
                  }`}
                >
                  {Icon && <Icon className={`h-[15px] w-[15px] flex-none ${it.danger ? '' : 'text-ink-3'}`} />}
                  <span className="truncate">{it.label}</span>
                </button>
              )
            })}
          </div>,
          document.body,
        )}
    </>
  )
}
