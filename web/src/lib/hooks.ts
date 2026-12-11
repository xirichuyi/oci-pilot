import { useCallback, useEffect, useRef, useState } from 'react'
import { wantFresh } from '../api'

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Fetch on mount / when deps change; reload(true) refreshes silently. */
export function useAsync<T>(fn: () => Promise<T>, deps: unknown[]) {
  const [data, setData] = useState<T | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  const load = useCallback(async (silent = false) => {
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
    // Callers pass their own dependency list for `fn`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps)

  // First load may use the server cache; any explicit reload (refresh button, after an action,
  // polling) asks for fresh data.
  useEffect(() => {
    load()
  }, [load])
  const reload = useCallback(
    (silent = false) => {
      wantFresh()
      return load(silent)
    },
    [load],
  )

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
    } catch {
    /* storage unavailable (e.g. private mode): ignore */
  }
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

export type FanoutError = { account_id: string; error: string }
export type FanoutResult<T> = { rows: (T & { account_id: string })[]; errors: FanoutError[] }

const fanoutCache = new Map<string, { at: number; rows: unknown[]; errors: FanoutError[] }>()
// Any successful write (see api.ts req) makes cached lists stale.
window.addEventListener('oci-data-changed', () => fanoutCache.clear())
export function clearFanoutCache(prefix?: string) {
  if (!prefix) {
    fanoutCache.clear()
    return
  }
  for (const k of fanoutCache.keys()) {
    if (k.startsWith(prefix)) fanoutCache.delete(k)
  }
}

/** Run fn for every account with limited concurrency, collecting rows and per-account errors. */
export async function fanout<T>(
  accountIds: string[],
  fn: (accountId: string) => Promise<T[]>,
  limit = 3,
  onProgress?: (state: { rows: (T & { account_id: string })[]; errors: FanoutError[]; done: number; total: number }) => void,
): Promise<FanoutResult<T>> {
  const rows: (T & { account_id: string })[] = []
  const errors: FanoutError[] = []
  let next = 0
  let done = 0
  const total = accountIds.length
  const worker = async () => {
    while (next < accountIds.length) {
      const i = next++
      const id = accountIds[i]
      // Spread account requests out so many tenancies don't hit the cloud API in the same instant.
      if (i > 0) await new Promise((r) => setTimeout(r, 150 + Math.random() * 300))
      try {
        const list = await fn(id)
        for (const r of list) rows.push({ ...r, account_id: id })
      } catch (e) {
        errors.push({ account_id: id, error: errMsg(e) })
      } finally {
        done++
        onProgress?.({ rows: rows.slice(), errors: errors.slice(), done, total })
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, accountIds.length) }, worker))
  return { rows, errors }
}

/**
 * Progressive multi-account fanout with short-TTL cache (default 30s):
 * - Renders rows as each account finishes instead of waiting for the slowest account.
 * - Shows cached results instantly when switching pages within TTL.
 * - Call reload() to force a fresh fetch (bypassing cache).
 */
export function useFanout<T>(
  cachePrefix: string,
  accountIds: string[],
  fn: (accountId: string) => Promise<T[]>,
  deps: unknown[] = [],
  ttlMs = 30_000,
) {
  const key = `${cachePrefix}:${accountIds.join(',')}`
  const cached = fanoutCache.get(key)
  const fresh = cached && Date.now() - cached.at < ttlMs

  const [rows, setRows] = useState<(T & { account_id: string })[]>(() =>
    fresh ? (cached.rows as (T & { account_id: string })[]) : [],
  )
  const [errors, setErrors] = useState<FanoutError[]>(() => (fresh ? cached.errors : []))
  const [loading, setLoading] = useState(!fresh && accountIds.length > 0)
  const [progress, setProgress] = useState({ done: fresh ? accountIds.length : 0, total: accountIds.length })
  const seq = useRef(0)

  const run = useCallback(
    async (force = false) => {
      const id = ++seq.current
      if (accountIds.length === 0) {
        setRows([])
        setErrors([])
        setProgress({ done: 0, total: 0 })
        setLoading(false)
        return
      }
      const hit = !force ? fanoutCache.get(key) : undefined
      if (hit && Date.now() - hit.at < ttlMs) {
        setRows(hit.rows as (T & { account_id: string })[])
        setErrors(hit.errors)
        setProgress({ done: accountIds.length, total: accountIds.length })
        setLoading(false)
        return
      }
      setLoading(true)
      setProgress({ done: 0, total: accountIds.length })
      if (!hit) {
        setRows([])
        setErrors([])
      }
      const res = await fanout(accountIds, fn, 6, (p) => {
        if (id !== seq.current) return
        setRows(p.rows)
        setErrors(p.errors)
        setProgress({ done: p.done, total: p.total })
      })
      if (id === seq.current) {
        fanoutCache.set(key, { at: Date.now(), rows: res.rows, errors: res.errors })
        setRows(res.rows)
        setErrors(res.errors)
        setProgress({ done: accountIds.length, total: accountIds.length })
        setLoading(false)
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, ttlMs, ...deps],
  )

  useEffect(() => {
    run(false)
  }, [run])

  const reload = useCallback(
    (_silent?: boolean) => {
      wantFresh()
      return run(true)
    },
    [run],
  )
  return { data: { rows, errors }, rows, errors, loading, progress, reload }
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
