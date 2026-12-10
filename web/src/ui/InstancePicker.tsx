import { api, FleetInstance } from '../api'
import { InstanceRef } from '../api2'
import { useApp } from '../app/store'
import { useAsync } from '../lib/hooks'
import { Select } from './Select'

/** Fleet-wide instance list, shared by the automation pages. */
export function useFleetInstances() {
  return useAsync(() => api.fleetInstances(), [])
}

export const refOf = (i: FleetInstance): InstanceRef => ({ account_id: i.account_id, region: i.region, instance_id: i.id, instance_name: i.display_name })

export function InstancePicker({
  list,
  value,
  onChange,
  allowEmpty,
  emptyLabel = '选择实例…',
}: {
  list: FleetInstance[] | null
  value: string
  onChange: (i: FleetInstance | null) => void
  allowEmpty?: boolean
  emptyLabel?: string
}) {
  const app = useApp()
  const live = (list ?? []).filter((i) => i.lifecycle_state !== 'TERMINATED')
  return (
    <Select className="select" value={value} disabled={!list} onChange={(e) => onChange(live.find((i) => i.id === e.target.value) ?? null)}>
      {(allowEmpty || !value) && <option value="">{list ? emptyLabel : '加载实例中…'}</option>}
      {live.map((i) => (
        <option key={i.id} value={i.id}>
          {i.display_name} · {app.accountName(i.account_id)} · {i.region}
        </option>
      ))}
    </Select>
  )
}
