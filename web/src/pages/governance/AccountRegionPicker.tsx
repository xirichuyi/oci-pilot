import { useApp } from '../../app/store'
import { Select } from '../../ui/Select'

/** Account + region selectors used by tenancy-level pages; follows the global scope by default. */
export function useAccountRegion(accParam: string | null, regionParam: string | null) {
  const app = useApp()
  const accountId = accParam && app.accounts.some((a) => a.id === accParam) ? accParam : app.scope !== 'ALL' ? app.scope : app.accounts[0]?.id ?? ''
  const account = app.accounts.find((a) => a.id === accountId)
  const regions = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const region = regionParam && regions.includes(regionParam) ? regionParam : regions[0] ?? ''
  return { accountId, account, regions, region }
}

export function AccountRegionPicker({
  accountId,
  region,
  regions,
  onChange,
}: {
  accountId: string
  region: string
  regions: string[]
  onChange: (patch: { acc?: string; region?: string | null }) => void
}) {
  const app = useApp()
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select className="select input-sm w-auto" value={accountId} onChange={(e) => onChange({ acc: e.target.value, region: null })} aria-label="账号">
        {app.accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.tenancy_name || a.name}
          </option>
        ))}
      </Select>
      <Select className="select input-sm w-auto" value={region} onChange={(e) => onChange({ region: e.target.value })} aria-label="区域">
        {regions.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </Select>
    </div>
  )
}
