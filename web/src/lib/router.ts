import { useEffect, useState } from 'react'

// Minimal hash router: #/path/segments?query. Hash routing keeps deep links,
// back/forward and refresh working without any server-side route config.

export interface Route {
  path: string
  segments: string[]
  query: URLSearchParams
}

function parse(): Route {
  const raw = window.location.hash.replace(/^#/, '') || '/'
  const qi = raw.indexOf('?')
  const p = qi >= 0 ? raw.slice(0, qi) : raw
  const q = qi >= 0 ? raw.slice(qi + 1) : ''
  const path = (p.startsWith('/') ? p : `/${p}`).replace(/\/+$/, '') || '/'
  return {
    path,
    segments: path.split('/').filter(Boolean).map(decodeURIComponent),
    query: new URLSearchParams(q),
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse)
  useEffect(() => {
    const on = () => setRoute(parse())
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}

export const href = (to: string) => `#${to}`

export function navigate(to: string, opts: { replace?: boolean } = {}) {
  if (opts.replace) {
    history.replaceState(null, '', href(to))
    window.dispatchEvent(new HashChangeEvent('hashchange'))
  } else {
    window.location.hash = to
  }
}

/** Replace some query params on the current route, keeping the path. */
export function setQuery(patch: Record<string, string | null | undefined>) {
  const { path, query } = parse()
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === '') query.delete(k)
    else query.set(k, v)
  }
  const qs = query.toString()
  navigate(qs ? `${path}?${qs}` : path, { replace: true })
}
