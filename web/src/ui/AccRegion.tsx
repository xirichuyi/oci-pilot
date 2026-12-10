import { useEffect, useState } from 'react'
import { api } from '../api'
import { useApp } from '../app/store'
import { shortAd } from '../lib/format'
import { Field } from './bits'
import { Select } from './Select'

/** Account + region (+ availability domain) selection state for create dialogs. */
export function useAccRegion(open: boolean, opts: { withAd?: boolean; initialAccount?: string; initialRegion?: string } = {}) {
  const app = useApp()
  const [acc, setAcc] = useState('')
  const [region, setRegion] = useState('')
  const [ad, setAd] = useState('')
  const [ads, setAds] = useState<string[] | null>(null)
  useEffect(() => {
    if (open) {
      setAcc(opts.initialAccount ?? '')
      setRegion(opts.initialRegion ?? '')
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
  const firstHealthy =
    app.accounts.find((a) => {
      const s = app.health[a.id]?.status
      return !s || s === 'ALIVE' || s === 'RATE_LIMITED'
    }) ?? app.accounts[0]
  const scopedSingle = app.scope !== 'ALL' && !app.scope.startsWith('GROUP:') ? app.scope : null
  const accountId = acc || scopedSingle || firstHealthy?.id || ''
  const account = app.accounts.find((a) => a.id === accountId)
  const regions = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const reg = regions.includes(region) ? region : regions[0] ?? ''
  useEffect(() => {
    if (!open || !opts.withAd || !accountId || !reg) return
    let live = true
    setAds(null)
    api
      .listAds(accountId, reg)
      .then((l) => {
        if (!live) return
        setAds(l)
        setAd((cur) => (l.includes(cur) ? cur : l[0] ?? ''))
      })
      .catch(() => live && setAds([]))
    return () => {
      live = false
    }
  }, [open, opts.withAd, accountId, reg])
  return { accountId, account, regions, region: reg, ad, ads, setAcc: (v: string) => (setAcc(v), setRegion('')), setRegion, setAd }
}

export function AccRegionFields({ s, withAd }: { s: ReturnType<typeof useAccRegion>; withAd?: boolean }) {
  const app = useApp()
  return (
    <div className={`grid gap-3 ${withAd ? 'sm:grid-cols-3' : 'sm:grid-cols-2'}`}>
      <Field label="账号">
        <Select className="select" searchable value={s.accountId} onChange={(e) => s.setAcc(e.target.value)}>
          {app.accounts.map((a) => {
            const st = app.health[a.id]?.status
            const offline = st === 'AUTH_FAILED' || st === 'ERROR'
            return (
              <option key={a.id} value={a.id} disabled={offline && a.id !== s.accountId}>
                {a.tenancy_name || a.name}
                {offline ? '（离线）' : ''}
              </option>
            )
          })}
        </Select>
      </Field>
      <Field label="区域">
        <Select className="select" value={s.region} onChange={(e) => s.setRegion(e.target.value)}>
          {s.regions.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </Select>
      </Field>
      {withAd && (
        <Field label="可用域">
          <Select className="select" value={s.ad} onChange={(e) => s.setAd(e.target.value)} disabled={!s.ads}>
            {(s.ads ?? []).map((a) => (
              <option key={a} value={a}>
                {shortAd(a)}
              </option>
            ))}
          </Select>
        </Field>
      )}
    </div>
  )
}
