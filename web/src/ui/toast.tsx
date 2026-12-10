import { createContext, ReactNode, useCallback, useContext, useState } from 'react'
import { AlertCircle, CheckCircle2, X } from 'lucide-react'

export interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface ToastItem extends ToastOpts {
  id: string
  msg: string
}

type ToastFn = (msg: string, opts?: ToastOpts) => void
const Ctx = createContext<ToastFn>(() => {})
export const useToast = () => useContext(Ctx)

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([])
  const dismiss = useCallback((id: string) => setItems((p) => p.filter((t) => t.id !== id)), [])

  const toast = useCallback<ToastFn>(
    (msg, opts) => {
      const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`
      setItems((p) => [...p.slice(-3), { id, msg, ...opts }])
      window.setTimeout(() => dismiss(id), opts?.isErr ? 9000 : opts?.actionLabel ? 8000 : 4500)
    },
    [dismiss],
  )

  return (
    <Ctx.Provider value={toast}>
      {children}
      <div className="pointer-events-none fixed right-4 bottom-4 z-[80] flex w-[min(380px,calc(100vw-2rem))] flex-col gap-2">
        {items.map((t) => (
          <div
            key={t.id}
            role={t.isErr ? 'alert' : 'status'}
            className="anim-pop pointer-events-auto flex items-start gap-2.5 rounded-[12px] border border-line bg-raised px-3.5 py-3"
            style={{ boxShadow: 'var(--shadow-pop)' }}
          >
            {t.isErr ? (
              <AlertCircle className="mt-px h-4 w-4 flex-none text-bad" />
            ) : (
              <CheckCircle2 className="mt-px h-4 w-4 flex-none text-good" />
            )}
            <div className="min-w-0 flex-1">
              <p className="break-words text-[13px] leading-snug">{t.msg}</p>
              {t.actionLabel && t.onAction && (
                <button
                  type="button"
                  className="link mt-1.5 text-[12px]"
                  onClick={() => {
                    t.onAction?.()
                    dismiss(t.id)
                  }}
                >
                  {t.actionLabel}
                </button>
              )}
            </div>
            <button type="button" aria-label="关闭通知" onClick={() => dismiss(t.id)} className="text-ink-3 hover:text-ink">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}
