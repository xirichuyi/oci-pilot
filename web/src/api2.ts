import { enc, post, put, req, rq, withQ } from './api'

const del = (): RequestInit => ({ method: 'DELETE' })
const patch = (body: unknown): RequestInit => ({ method: 'PATCH', body: JSON.stringify(body) })

export interface BlockVolumeInfo {
  id: string
  display_name: string
  availability_domain: string
  size_in_gbs: number
  vpus_per_gb: number
  lifecycle_state: string
  time_created: string
  region: string
  attachment_id?: string | null
  attachment_state?: string | null
  attached_instance_id?: string | null
  attached_instance_name?: string | null
  device?: string | null
  attachment_type?: string | null
}

export interface BackupInfo {
  id: string
  kind: 'boot' | 'block'
  display_name: string
  source_id: string
  size_in_gbs: number
  unique_size_in_gbs: number
  lifecycle_state: string
  backup_type: string
  source_type: string
  time_created: string
  region: string
}

export interface CustomImageInfo {
  id: string
  display_name: string
  operating_system: string
  operating_system_version: string
  size_in_mbs: number
  lifecycle_state: string
  launch_mode: string
  base_image_id?: string | null
  time_created: string
  region: string
}

export type Point = [number, number]
export interface InstanceMetrics {
  range: string
  interval_sec: number
  cpu: Point[]
  memory: Point[]
  net_in: Point[]
  net_out: Point[]
  disk_read: Point[]
  disk_write: Point[]
  errors: string[]
  agent_note?: string | null
}

export interface IdleCheck {
  cpu_p95?: number | null
  memory_p95?: number | null
  samples: number
  verdict: 'IDLE' | 'OK' | 'UNKNOWN'
  note: string
}

export interface EgressItem {
  vnic_id: string
  instance_id?: string | null
  instance_name?: string | null
  bytes: number
  daily: Point[]
}
export interface EgressReport {
  region: string
  month_start: string
  total_bytes: number
  items: EgressItem[]
}
export interface FleetEgress {
  account_id: string
  account_name: string
  account_type?: string | null
  total_bytes: number
  regions: EgressReport[]
  error?: string | null
}
export interface EgressGuard {
  enabled: boolean
  account_threshold_gb: number
  instance_threshold_gb: number
  stop_instances: boolean
}

export interface BucketInfo {
  name: string
  namespace: string
  region: string
  public_access_type: string
  storage_tier: string
  versioning: string
  approximate_count?: number | null
  approximate_size?: number | null
  time_created: string
}
export interface ObjectEntry {
  name: string
  size: number
  time_modified: string
  storage_tier: string
}
export interface ObjectListing {
  prefix: string
  prefixes: string[]
  objects: ObjectEntry[]
  next_start?: string | null
  public_base_url: string
}
export interface ParInfo {
  id: string
  name: string
  object_name?: string | null
  access_type: string
  time_created: string
  time_expires: string
  url: string
}
export interface LifecycleRule {
  name: string
  action: 'DELETE' | 'ARCHIVE' | 'INFREQUENT_ACCESS'
  timeAmount: number
  timeUnit: 'DAYS' | 'YEARS'
  isEnabled: boolean
  target?: string
  objectNameFilter?: { inclusionPrefixes?: string[] } | null
}

export interface PrivateIpEntry {
  id: string
  ip_address: string
  is_primary: boolean
  display_name: string
  public_ip?: string | null
  public_ip_id?: string | null
  public_lifetime?: string | null
}
export interface VnicDetail {
  id: string
  display_name: string
  is_primary: boolean
  subnet_id: string
  subnet_cidr: string
  subnet_has_ipv6: boolean
  mac_address: string
  nsg_ids: string[]
  skip_source_dest_check: boolean
  private_ips: PrivateIpEntry[]
  ipv6s: { id: string; ip_address: string }[]
}
export interface NsgInfo {
  id: string
  display_name: string
  vcn_id: string
  vcn_name: string
  lifecycle_state: string
  time_created: string
  region: string
  ingress_rules: Record<string, unknown>[]
  egress_rules: Record<string, unknown>[]
  vnic_count: number
}
export interface VcnInfo {
  id: string
  display_name: string
  cidr_block: string
}

export interface SnapshotPolicy {
  id?: string
  account_id: string
  region: string
  volume_kind: 'boot' | 'block'
  volume_id: string
  volume_name: string
  every_hours: number
  at_hour?: number | null
  keep: number
  enabled: boolean
  last_run_at?: string | null
  last_result?: string | null
}

export type DnsKind = 'cloudflare' | 'aliyun' | 'dnspod' | 'namecheap'
export interface DnsProvider {
  id?: string
  kind: DnsKind
  name: string
  key_id: string
  secret: string
}
export interface DdnsRecord {
  id?: string
  provider_id: string
  account_id: string
  region: string
  instance_id: string
  instance_name: string
  fqdn: string
  zone: string
  record_type: 'A' | 'AAAA'
  proxied: boolean
  enabled: boolean
  last_ip?: string | null
  last_sync_at?: string | null
  last_result?: string | null
}

export interface InstanceRef {
  account_id: string
  region: string
  instance_id: string
  instance_name: string
}
export type WfTrigger =
  | { type: 'schedule'; every_min: number; daily_at: string }
  | { type: 'instance_stopped' | 'egress_exceeded' | 'grab_succeeded' | 'ip_changed' | 'account_failed' }
export type WfAction =
  | { type: 'notify'; title: string; message: string }
  | { type: 'power'; action: string; target?: InstanceRef | null }
  | { type: 'change_ip'; target?: InstanceRef | null }
  | { type: 'ddns_sync' }
  | { type: 'webhook'; url: string; body: string }
export interface Workflow {
  id?: string
  name: string
  enabled: boolean
  trigger: WfTrigger
  account_ids: string[]
  instance_match: string
  actions: WfAction[]
  last_run_at?: string | null
  last_result?: string | null
}

const b = (id: string, bucket: string) => `/accounts/${id}/buckets/${enc(bucket)}`

export const api2 = {
  // block storage
  listBlockVolumes: (id: string, region?: string) => req<BlockVolumeInfo[]>(withQ(`/accounts/${id}/block-volumes`, rq(region))),
  createBlockVolume: (id: string, region: string, p: { availability_domain: string; display_name: string; size_in_gbs: number; vpus_per_gb: number }) =>
    req(withQ(`/accounts/${id}/block-volumes`, rq(region)), post(p)),
  updateBlockVolume: (id: string, vid: string, region: string, p: { display_name?: string; size_in_gbs?: number; vpus_per_gb?: number }) =>
    req(withQ(`/accounts/${id}/block-volumes/${vid}`, rq(region)), put(p)),
  deleteBlockVolume: (id: string, vid: string, region: string) => req(withQ(`/accounts/${id}/block-volumes/${vid}`, rq(region)), del()),
  attachVolume: (id: string, vid: string, region: string, instance_id: string, read_only = false) =>
    req(withQ(`/accounts/${id}/block-volumes/${vid}/attach`, rq(region)), post({ instance_id, read_only })),
  detachVolume: (id: string, att: string, region: string) => req(withQ(`/accounts/${id}/volume-attachments/${att}`, rq(region)), del()),
  listBackups: (id: string, region?: string) => req<BackupInfo[]>(withQ(`/accounts/${id}/backups`, rq(region))),
  createBackup: (id: string, region: string, p: { kind: 'boot' | 'block'; volume_id: string; display_name: string; full?: boolean }) =>
    req(withQ(`/accounts/${id}/backups`, rq(region)), post(p)),
  deleteBackup: (id: string, bid: string, region: string, kind: string) =>
    req(withQ(`/accounts/${id}/backups/${bid}`, rq(region), `kind=${kind}`), del()),
  restoreBackup: (id: string, bid: string, region: string, p: { kind: string; availability_domain: string; display_name: string }) =>
    req(withQ(`/accounts/${id}/backups/${bid}/restore`, rq(region)), post(p)),
  listImages: (id: string, region?: string) => req<CustomImageInfo[]>(withQ(`/accounts/${id}/custom-images`, rq(region))),
  createImage: (id: string, region: string, instance_id: string, display_name: string) =>
    req(withQ(`/accounts/${id}/custom-images`, rq(region)), post({ instance_id, display_name })),
  deleteImage: (id: string, img: string, region: string) => req(withQ(`/accounts/${id}/custom-images/${img}`, rq(region)), del()),
  renameImage: (id: string, img: string, region: string, display_name: string) =>
    req(withQ(`/accounts/${id}/custom-images/${img}`, rq(region)), patch({ display_name })),

  // monitoring
  metrics: (id: string, inst: string, region: string, range: string, vnic?: string | null) =>
    req<InstanceMetrics>(withQ(`/accounts/${id}/instances/${inst}/metrics`, rq(region), `range=${range}`, vnic ? `vnic_id=${enc(vnic)}` : '')),
  idleCheck: (id: string, inst: string, region: string, shape: string) =>
    req<IdleCheck>(withQ(`/accounts/${id}/instances/${inst}/idle-check`, rq(region), `shape=${enc(shape)}`)),
  enableMonitoring: (id: string, inst: string, region: string) => req(withQ(`/accounts/${id}/instances/${inst}/enable-monitoring`, rq(region)), post()),
  accountEgress: (id: string, region?: string) => req<EgressReport[]>(withQ(`/accounts/${id}/egress`, rq(region))),
  fleetEgress: () => req<FleetEgress[]>('/fleet/egress'),
  getEgressGuard: () => req<EgressGuard>('/automation/egress-guard'),
  putEgressGuard: (g: EgressGuard) => req<EgressGuard>('/automation/egress-guard', put(g)),

  // object storage
  listBuckets: (id: string, region?: string) => req<BucketInfo[]>(withQ(`/accounts/${id}/buckets`, rq(region))),
  createBucket: (id: string, region: string, p: { name: string; public: boolean; archive: boolean }) => req(withQ(`/accounts/${id}/buckets`, rq(region)), post(p)),
  deleteBucket: (id: string, bucket: string, region: string) => req(withQ(b(id, bucket), rq(region)), del()),
  bucketAccess: (id: string, bucket: string, region: string, public_access_type: string) =>
    req(withQ(`${b(id, bucket)}/access`, rq(region)), put({ public_access_type })),
  listObjects: (id: string, bucket: string, region: string, prefix: string, start?: string | null) =>
    req<ObjectListing>(withQ(`${b(id, bucket)}/objects`, rq(region), `prefix=${enc(prefix)}`, start ? `start=${enc(start)}` : '')),
  deleteObject: (id: string, bucket: string, region: string, name: string) =>
    req<{ deleted: number }>(withQ(`${b(id, bucket)}/objects`, rq(region), `name=${enc(name)}`), del()),
  createFolder: (id: string, bucket: string, region: string, prefix: string) => req(withQ(`${b(id, bucket)}/folder`, rq(region)), post({ prefix })),
  renameObject: (id: string, bucket: string, region: string, from: string, to: string) =>
    req(withQ(`${b(id, bucket)}/rename`, rq(region)), post({ from, to })),
  downloadUrl: (id: string, bucket: string, region: string, name: string) =>
    req<{ url: string; expires: string }>(withQ(`${b(id, bucket)}/download`, rq(region), `name=${enc(name)}`)),
  uploadUrl: (id: string, bucket: string, region: string, name: string) => `/api${withQ(`${b(id, bucket)}/upload`, rq(region), `name=${enc(name)}`)}`,
  listPars: (id: string, bucket: string, region: string) => req<ParInfo[]>(withQ(`${b(id, bucket)}/pars`, rq(region))),
  createPar: (id: string, bucket: string, region: string, p: { name: string; object_name?: string; access_type: string; expires_hours: number }) =>
    req<ParInfo>(withQ(`${b(id, bucket)}/pars`, rq(region)), post(p)),
  deletePar: (id: string, bucket: string, region: string, parId: string) => req(withQ(`${b(id, bucket)}/pars`, rq(region), `par_id=${enc(parId)}`), del()),
  getLifecycle: (id: string, bucket: string, region: string) => req<{ items: LifecycleRule[] }>(withQ(`${b(id, bucket)}/lifecycle`, rq(region))),
  putLifecycle: (id: string, bucket: string, region: string, items: LifecycleRule[]) =>
    req(withQ(`${b(id, bucket)}/lifecycle`, rq(region)), put({ items })),

  // network
  listVnics: (id: string, inst: string, region: string) => req<VnicDetail[]>(withQ(`/accounts/${id}/instances/${inst}/vnics`, rq(region))),
  addPrivateIp: (id: string, vnic: string, region: string, p: { ip_address?: string; with_public: boolean }) =>
    req<{ private_ip: string; public_ip?: string }>(withQ(`/accounts/${id}/vnics/${vnic}/private-ips`, rq(region)), post(p)),
  deletePrivateIp: (id: string, pid: string, region: string) => req(withQ(`/accounts/${id}/private-ips/${pid}`, rq(region)), del()),
  setPublic: (id: string, pid: string, region: string, on: boolean) =>
    req<{ public_ip?: string }>(withQ(`/accounts/${id}/private-ips/${pid}/public`, rq(region)), post({ on })),
  addIpv6: (id: string, vnic: string, region: string) => req<{ ip_address: string }>(withQ(`/accounts/${id}/vnics/${vnic}/ipv6`, rq(region)), post()),
  deleteIpv6: (id: string, v6: string, region: string) => req(withQ(`/accounts/${id}/ipv6/${v6}`, rq(region)), del()),
  setVnicNsgs: (id: string, vnic: string, region: string, nsg_ids: string[]) => req(withQ(`/accounts/${id}/vnics/${vnic}/nsgs`, rq(region)), put({ nsg_ids })),
  listVcns: (id: string, region: string) => req<VcnInfo[]>(withQ(`/accounts/${id}/vcns`, rq(region))),
  listNsgs: (id: string, region?: string) => req<NsgInfo[]>(withQ(`/accounts/${id}/nsgs`, rq(region))),
  createNsg: (id: string, region: string, vcn_id: string, display_name: string) => req(withQ(`/accounts/${id}/nsgs`, rq(region)), post({ vcn_id, display_name })),
  deleteNsg: (id: string, nid: string, region: string) => req(withQ(`/accounts/${id}/nsgs/${nid}`, rq(region)), del()),
  replaceNsgRules: (id: string, nid: string, region: string, ingress: Record<string, unknown>[], egress: Record<string, unknown>[]) =>
    req(withQ(`/accounts/${id}/nsgs/${nid}/rules`, rq(region)), put({ ingress, egress })),

  // rescue
  startRescue: (p: {
    account_id: string
    region: string
    mode: 'enter' | 'exit'
    instance_id: string
    instance_name: string
    helper_id: string
    helper_name: string
    boot_volume_id?: string
    attachment_id?: string
  }) => req('/tasks/rescue', post(p)),

  // automation
  listSnapshotPolicies: () => req<SnapshotPolicy[]>('/automation/snapshots'),
  createSnapshotPolicy: (p: SnapshotPolicy) => req<SnapshotPolicy>('/automation/snapshots', post(p)),
  updateSnapshotPolicy: (id: string, p: SnapshotPolicy) => req<SnapshotPolicy>(`/automation/snapshots/${id}`, put(p)),
  deleteSnapshotPolicy: (id: string) => req(`/automation/snapshots/${id}`, del()),
  runSnapshotPolicy: (id: string) => req<{ result: string }>(`/automation/snapshots/${id}/run`, post()),
  listDnsProviders: () => req<DnsProvider[]>('/automation/dns-providers'),
  createDnsProvider: (p: DnsProvider) => req<DnsProvider>('/automation/dns-providers', post(p)),
  updateDnsProvider: (id: string, p: DnsProvider) => req<DnsProvider>(`/automation/dns-providers/${id}`, put(p)),
  deleteDnsProvider: (id: string) => req(`/automation/dns-providers/${id}`, del()),
  verifyDnsProvider: (id: string, zone: string) => req<{ result: string }>(`/automation/dns-providers/${id}/verify`, post({ zone })),
  listDdns: () => req<DdnsRecord[]>('/automation/ddns'),
  createDdns: (r: DdnsRecord) => req<DdnsRecord>('/automation/ddns', post(r)),
  updateDdns: (id: string, r: DdnsRecord) => req<DdnsRecord>(`/automation/ddns/${id}`, put(r)),
  deleteDdns: (id: string) => req(`/automation/ddns/${id}`, del()),
  syncDdns: (id: string) => req<DdnsRecord>(`/automation/ddns/${id}/sync`, post()),
  listWorkflows: () => req<Workflow[]>('/automation/workflows'),
  createWorkflow: (w: Workflow) => req<Workflow>('/automation/workflows', post(w)),
  updateWorkflow: (id: string, w: Workflow) => req<Workflow>(`/automation/workflows/${id}`, put(w)),
  deleteWorkflow: (id: string) => req(`/automation/workflows/${id}`, del()),
  runWorkflow: (id: string) => req<{ result: string }>(`/automation/workflows/${id}/run`, post()),
}

export const fmtBytes = (n?: number | null) => {
  if (n == null || !isFinite(n)) return '—'
  const u = ['B', 'KB', 'MB', 'GB', 'TB']
  let i = 0
  let v = n
  while (v >= 1024 && i < u.length - 1) {
    v /= 1024
    i++
  }
  return `${v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(v >= 10 ? 1 : 2)} ${u[i]}`
}
