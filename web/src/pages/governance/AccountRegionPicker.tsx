import { useApp } from '../../app/store'
import { Select } from '../../ui/Select'

/** Account + region selectors used by tenancy-level pages; follows the global scope by default. */
export function useAccountRegion(accParam: string | null, regionParam: string | null, opts: { allowAll?: boolean } = {}) {
  const app = useApp()
  const firstHealthy =
    app.accounts.find((a) => {
      const s = app.health[a.id]?.status
      return !s || s === 'ALIVE' || s === 'RATE_LIMITED'
    }) ?? app.accounts[0]

  const isMultiScope = app.scope === 'ALL' || app.scope.startsWith('GROUP:')
  let accountId = ''
  if (accParam === 'ALL' && opts.allowAll) {
    accountId = 'ALL'
  } else if (accParam && app.accounts.some((a) => a.id === accParam)) {
    accountId = accParam
  } else if (opts.allowAll && isMultiScope && app.scopedIds.length > 1) {
    accountId = 'ALL'
  } else if (!isMultiScope) {
    accountId = app.scope
  } else {
    accountId = firstHealthy?.id ?? ''
  }

  const account = accountId === 'ALL' ? undefined : app.accounts.find((a) => a.id === accountId)
  const regions = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const region = regionParam && regions.includes(regionParam) ? regionParam : regions[0] ?? ''
  return { accountId, account, regions, region }
}

export function AccountRegionPicker({
  accountId,
  region,
  regions,
  allowAll,
  onChange,
}: {
  accountId: string
  region: string
  regions: string[]
  allowAll?: boolean
  onChange: (patch: { acc?: string; region?: string | null }) => void
}) {
  const app = useApp()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        className="select input-sm w-auto"
        searchable
        value={accountId}
        onChange={(e) => onChange({ acc: e.target.value, region: null })}
        aria-label="账号"
      >
        {allowAll && app.scopedIds.length > 1 && <option value="ALL">全部范围 ({app.scopedIds.length} 个账号)</option>}
        {app.accounts.map((a) => {
          const st = app.health[a.id]?.status
          const offline = st === 'AUTH_FAILED' || st === 'ERROR'
          return (
            <option key={a.id} value={a.id} disabled={offline && a.id !== accountId}>
              {a.tenancy_name || a.name}
              {offline ? '（离线）' : ''}
            </option>
          )
        })}
      </Select>
      {accountId !== 'ALL' && regions.length > 0 && (
        <Select className="select input-sm w-auto" value={region} onChange={(e) => onChange({ region: e.target.value })} aria-label="区域">
          {regions.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </Select>
      )}
    </div>
  )
}
