import { ReactNode, useEffect, useRef, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

let openCount = 0

/** Esc-to-close, scroll lock and initial focus shared by Dialog and Drawer. */
function useOverlay(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  useEffect(() => {
    if (!open) return
    openCount++
    document.body.style.overflow = 'hidden'
    const prevFocus = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      // Only the top-most overlay reacts.
      const overlays = document.querySelectorAll('[data-overlay]')
      if (overlays[overlays.length - 1] === ref.current) {
        e.stopPropagation()
        closeRef.current()
      }
    }
    window.addEventListener('keydown', onKey)
    const t = window.setTimeout(() => {
      const el = ref.current?.querySelector<HTMLElement>('[data-autofocus], input:not([type=hidden]), textarea, select, [role=combobox]')
      ;(el ?? ref.current)?.focus()
    }, 30)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.clearTimeout(t)
      openCount--
      if (openCount === 0) document.body.style.overflow = ''
      prevFocus?.focus?.()
    }
  }, [open])

  return ref
}

export function Dialog({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  width = 480,
  tone,
}: {
  open: boolean
  title: ReactNode
  description?: ReactNode
  onClose: () => void
  children?: ReactNode
  footer?: ReactNode
  width?: number
  tone?: 'danger' | 'warn'
}) {
  const ref = useOverlay(open, onClose)
  if (!open) return null
  return createPortal(
    <div
      className="anim-fade fixed inset-0 z-[60] flex items-start justify-center overflow-y-auto p-4 pt-[12vh]"
      style={{ background: 'var(--overlay)' }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        data-overlay
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className="anim-pop w-full rounded-[14px] border border-line bg-surface outline-none"
        style={{ maxWidth: width, boxShadow: 'var(--shadow-pop)' }}
      >
        <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3">
          <div className="min-w-0">
            <h2 className={`text-[18px] font-semibold ${tone === 'danger' ? 'text-bad' : tone === 'warn' ? 'text-warn' : ''}`}>{title}</h2>
            {description && <div className="mt-1 text-[13px] text-ink-3">{description}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="btn btn-ghost btn-icon btn-sm -mr-1.5">
            <X />
          </button>
        </div>
        {children && <div className="px-5 pb-4">{children}</div>}
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line bg-surface-2 px-5 py-3 rounded-b-lg">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

export function Drawer({
  open,
  title,
  description,
  onClose,
  children,
  footer,
  width = 560,
}: {
  open: boolean
  title: ReactNode
  description?: ReactNode
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
}) {
  const ref = useOverlay(open, onClose)
  if (!open) return null
  return createPortal(
    <div
      className="anim-fade fixed inset-0 z-[55] flex justify-end"
      style={{ background: 'var(--overlay)' }}
      onMouseDown={(e) => e.target === e.currentTarget && onClose()}
    >
      <div
        ref={ref}
        data-overlay
        role="dialog"
        aria-modal="true"
        tabIndex={-1}
        className="flex h-full w-full flex-col border-l border-line bg-surface outline-none"
        style={{ maxWidth: width, boxShadow: 'var(--shadow-pop)', animation: 'slide-in-right 0.2s cubic-bezier(0.22,1,0.36,1)' }}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="text-[19px] font-semibold">{title}</h2>
            {description && <div className="mt-0.5 text-[13px] text-ink-3">{description}</div>}
          </div>
          <button type="button" onClick={onClose} aria-label="关闭" className="btn btn-ghost btn-icon btn-sm -mr-1.5">
            <X />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 border-t border-line bg-surface-2 px-5 py-3">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}

/** Confirmation with optional "type the name to confirm" guard for destructive actions. */
export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel = '确认',
  tone = 'primary',
  busy,
  onConfirm,
  onClose,
  children,
  requireText,
}: {
  open: boolean
  title: ReactNode
  description?: ReactNode
  confirmLabel?: string
  tone?: 'primary' | 'danger'
  busy?: boolean
  onConfirm: () => void
  onClose: () => void
  children?: ReactNode
  requireText?: string
}) {
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      onClose={onClose}
      tone={tone === 'danger' ? 'danger' : undefined}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <ConfirmButton tone={tone} busy={busy} label={confirmLabel} requireText={requireText} onConfirm={onConfirm} />
        </>
      }
    >
      {children}
      {requireText && <RequireTextField text={requireText} />}
    </Dialog>
  )
}

// The typed-confirmation value is shared through a tiny module-level store so the
// footer button and the body field (rendered in different places) stay in sync.
let typed = ''
const listeners = new Set<() => void>()
const setTyped = (v: string) => {
  typed = v
  listeners.forEach((l) => l())
}
const useTyped = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l)
      return () => listeners.delete(l)
    },
    () => typed,
  )

function RequireTextField({ text }: { text: string }) {
  const v = useTyped()
  useEffect(() => () => setTyped(''), [])
  return (
    <div className="mt-3">
      <label className="field-label">
        输入 <span className="mono rounded bg-surface-3 px-1 py-0.5 text-ink">{text}</span> 以确认
      </label>
      <input className="input mono" value={v} onChange={(e) => setTyped(e.target.value)} autoComplete="off" data-autofocus />
    </div>
  )
}

function ConfirmButton({
  tone,
  busy,
  label,
  requireText,
  onConfirm,
}: {
  tone: 'primary' | 'danger'
  busy?: boolean
  label: string
  requireText?: string
  onConfirm: () => void
}) {
  const v = useTyped()
  const blocked = Boolean(requireText) && v.trim() !== requireText
  return (
    <button type="button" className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`} disabled={busy || blocked} onClick={onConfirm}>
      {busy ? '处理中…' : label}
    </button>
  )
}
