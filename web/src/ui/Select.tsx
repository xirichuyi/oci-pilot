import { Children, CSSProperties, Fragment, isValidElement, ReactNode, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Check, ChevronDown, Search } from 'lucide-react'

/**
 * Drop-in replacement for a native <select>: keeps the `<option>` children and the
 * `onChange={(e) => e.target.value}` contract, but draws its own popup so it matches
 * the console theme (the native list is painted by the OS and ignores page styles).
 */

type Opt = { value: string; label: string; disabled: boolean }

function textOf(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (isValidElement<{ children?: ReactNode }>(node)) return textOf(node.props.children)
  return ''
}

function collect(children: ReactNode, out: Opt[] = []): Opt[] {
  Children.forEach(children, (c) => {
    if (!isValidElement<{ children?: ReactNode; value?: string | number; disabled?: boolean }>(c)) return
    if (c.type === Fragment) return void collect(c.props.children, out)
    if (c.type === 'option') {
      const label = textOf(c.props.children)
      out.push({ value: c.props.value !== undefined ? String(c.props.value) : label, label, disabled: Boolean(c.props.disabled) })
    }
  })
  return out
}

export type SelectChange = { target: { value: string }; currentTarget: { value: string } }

export function Select({
  value,
  onChange,
  disabled,
  className = 'select',
  style,
  children,
  searchable,
  'aria-label': ariaLabel,
}: {
  value?: string | number
  onChange?: (e: SelectChange) => void
  disabled?: boolean
  className?: string
  style?: CSSProperties
  children?: ReactNode
  searchable?: boolean
  'aria-label'?: string
}) {
  const opts = useMemo(() => collect(children), [children])
  const cur = String(value ?? '')
  const selected = opts.find((o) => o.value === cur) ?? (value === undefined ? opts[0] : undefined)
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const [active, setActive] = useState(0)
  const [pos, setPos] = useState<CSSProperties>({})
  const btn = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const typed = useRef({ s: '', t: 0 })
  const id = useId()
  const showSearch = searchable ?? opts.length >= 6
  const visible = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return opts
    return opts.filter((o) => o.label.toLowerCase().includes(term) || o.value.toLowerCase().includes(term))
  }, [opts, q])

  const close = useCallback((refocus = true) => {
    setOpen(false)
    setQ('')
    if (refocus) btn.current?.focus()
  }, [])

  const choose = (o: Opt) => {
    if (o.disabled) return
    close()
    if (o.value !== cur) onChange?.({ target: { value: o.value }, currentTarget: { value: o.value } })
  }

  const openList = () => {
    if (disabled || !opts.length) return
    const i = opts.findIndex((o) => o.value === cur)
    setActive(i >= 0 ? i : opts.findIndex((o) => !o.disabled))
    setOpen(true)
  }

  useLayoutEffect(() => {
    if (!open || !btn.current) return
    const r = btn.current.getBoundingClientRect()
    const est = Math.min(opts.length * 32 + 10, 320)
    const below = window.innerHeight - r.bottom - 12
    const above = r.top - 12
    const up = est > below && above > below
    const maxHeight = Math.max(120, Math.min(320, up ? above : below))
    const minWidth = Math.max(r.width, 120)
    const left = Math.min(r.left, window.innerWidth - minWidth - 8)
    setPos(up ? { left, bottom: window.innerHeight - r.top + 4, minWidth, maxHeight } : { left, top: r.bottom + 4, minWidth, maxHeight })
  }, [open, opts.length])

  // Keep the highlighted option visible while moving with the keyboard.
  useEffect(() => {
    if (!open) return
    list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [open, active])

  useEffect(() => {
    if (!open) return
    const openedAt = performance.now()
    const onDown = (e: MouseEvent) => {
      if (!list.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) close(false)
    }
    const onScroll = (e: Event) => {
      if (performance.now() - openedAt > 300 && !list.current?.contains(e.target as Node)) close(false)
    }
    const onResize = () => close(false)
    document.addEventListener('mousedown', onDown)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onResize)
    return () => {
      document.removeEventListener('mousedown', onDown)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onResize)
    }
  }, [open, close])

  const move = (from: number, dir: 1 | -1) => {
    for (let k = 1; k <= opts.length; k++) {
      const i = (from + dir * k + opts.length) % opts.length
      if (!opts[i].disabled) return i
    }
    return from
  }

  const onKey = (e: React.KeyboardEvent) => {
    if (disabled) return
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
        e.preventDefault()
        openList()
      }
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      setActive((a) => move(a, e.key === 'ArrowDown' ? 1 : -1))
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault()
      setActive(e.key === 'Home' ? move(-1, 1) : move(opts.length, -1))
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      if (opts[active]) choose(opts[active])
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
      }
      close(e.key === 'Escape')
    } else if (e.key.length === 1) {
      // Type-ahead: jump to the first option starting with the typed text.
      const now = performance.now()
      typed.current = { s: (now - typed.current.t < 700 ? typed.current.s : '') + e.key.toLowerCase(), t: now }
      const i = opts.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.s))
      if (i >= 0) setActive(i)
    }
  }

  return (
    <>
      <button
        ref={btn}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={ariaLabel}
        disabled={disabled}
        onClick={() => (open ? close(false) : openList())}
        onKeyDown={onKey}
        className={`${className} ui-select`}
        style={style}
      >
        <span className={`min-w-0 flex-1 truncate text-left ${selected ? '' : 'text-ink-3'}`}>{selected?.label ?? '请选择'}</span>
        <ChevronDown className={`h-3.5 w-3.5 flex-none text-ink-3 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open &&
        createPortal(
          <div
            ref={list}
            id={id}
            role="listbox"
            onKeyDown={onKey}
            className="anim-pop fixed z-[80] overflow-hidden rounded-[12px] border border-line bg-raised"
            style={{ ...pos, boxShadow: 'var(--shadow-pop)' }}
          >
            {showSearch && (
              <div className="border-b border-line p-1.5" onMouseDown={(e) => e.stopPropagation()}>
                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2 h-3.5 w-3.5 -translate-y-1/2 text-ink-3" />
                  <input
                    autoFocus
                    value={q}
                    onChange={(e) => {
                      setQ(e.target.value)
                      setActive(0)
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.stopPropagation()
                        close(true)
                      } else if (e.key === 'Enter' && visible[active]) {
                        e.preventDefault()
                        choose(visible[active])
                      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault()
                        setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + visible.length) % Math.max(1, visible.length))
                      }
                    }}
                    placeholder="搜索选项…"
                    className="input input-sm"
                    style={{ paddingLeft: 26, height: 28, fontSize: 12 }}
                  />
                </div>
              </div>
            )}
            <div className="overflow-y-auto overscroll-contain p-1" style={{ maxHeight: showSearch ? 268 : 312 }}>
              {visible.map((o, i) => (
                <div
                  key={`${o.value}-${i}`}
                  data-i={i}
                  role="option"
                  aria-selected={o.value === cur}
                  aria-disabled={o.disabled || undefined}
                  onMouseEnter={() => !o.disabled && setActive(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(o)}
                  className={`flex min-h-8 cursor-pointer items-center gap-2 rounded-[8px] py-1.5 pr-2.5 pl-2 text-[13px] ${
                    o.disabled ? 'cursor-not-allowed opacity-40' : i === active ? 'bg-surface-3 text-ink' : 'text-ink'
                  }`}
                >
                  <Check className={`h-3.5 w-3.5 flex-none text-accent ${o.value === cur ? '' : 'invisible'}`} />
                  <span className="whitespace-nowrap">{o.label}</span>
                </div>
              ))}
              {visible.length === 0 && <div className="px-3 py-4 text-center text-[12px] text-ink-3">没有匹配项</div>}
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
