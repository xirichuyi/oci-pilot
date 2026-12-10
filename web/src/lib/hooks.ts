import { useCallback, useEffect, useRef, useState } from 'react'

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Fetch on mount / when deps change; reload(true) refreshes silently. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const reload = useCallback(async (silent = false) => {
    const id = ++seq.current
    if (!silent) setLoading(true)
    try {
      const res = await fn()
      if (id === seq.current) {
        setData(res)
        setError(null)
      }
    } catch (e) {
      if (id === seq.current) setError(errMsg(e))
    } finally {
      if (id === seq.current) setLoading(false)
    }
  }, deps)

  useEffect(() => {
    reload()
  }, [reload])

  return { data, setData, loading, error, reload }
}

/** useState that survives reloads via localStorage. */
export function usePersistent<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const raw = localStorage.getItem(key)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {}
  }, [key, value])
  return [value, setValue] as const
}

export function useInterval(fn: () => void, ms: number | null) {
  const saved = useRef(fn)
  saved.current = fn
  useEffect(() => {
    if (ms === null) return
    const id = window.setInterval(() => saved.current(), ms)
    return () => window.clearInterval(id)
  }, [ms])
}

export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useInterval(() => setNow(Date.now()), ms)
  return now
}

/** Run fn for every account with limited concurrency, collecting rows and per-account errors. */
export async function fanout<T>(
  accountIds: string[],
  fn: (accountId: string) => Promise<T[]>,
  limit = 6,
): Promise<{ rows: (T & { account_id: string })[]; errors: { account_id: string; error: string }[] }> {
  const rows: (T & { account_id: string })[] = []
  const errors: { account_id: string; error: string }[] = []
  let next = 0
  const worker = async () => {
    while (next < accountIds.length) {
      const id = accountIds[next++]
      try {
        const list = await fn(id)
        for (const r of list) rows.push({ ...r, account_id: id })
      } catch (e) {
        errors.push({ account_id: id, error: errMsg(e) })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, accountIds.length) }, worker))
  return { rows, errors }
}

export function copyText(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  const ta = document.createElement('textarea')
  ta.value = text
  document.body.appendChild(ta)
  ta.select()
  document.execCommand('copy')
  ta.remove()
  return Promise.resolve()
}

export function downloadFile(name: string, content: string, type = 'text/plain') {
  const url = URL.createObjectURL(new Blob([content], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  URL.revokeObjectURL(url)
}
