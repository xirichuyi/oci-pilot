export interface AccountSummary {
  id: string
  name: string
  tenancy_name?: string | null
  user_email?: string | null
  user: string
  fingerprint: string
  tenancy: string
  region: string
  compartment_id?: string | null
  has_private_key: boolean
  default_ssh_pub_key?: string | null
}

export interface HealthReport {
  account_id: string
  account_name: string
  region: string
  status: 'ALIVE' | 'AUTH_FAILED' | 'RATE_LIMITED' | 'ERROR'
  http_status: number
  latency_ms: number
  availability_domains: string[]
  message: string
}

export interface FreeTierAudit {
  arm_ocpus_used: number
  arm_ocpus_limit: number
  arm_memory_gb_used: number
  arm_memory_gb_limit: number
  amd_micro_used: number
  amd_micro_limit: number
  boot_volume_gb_used: number
  boot_volume_gb_limit: number
  orphaned_volumes_count: number
  total_instances: number
  running_instances: number
}

export interface InstanceInfo {
  id: string
  display_name: string
  lifecycle_state: string
  shape: string
  ocpus: number
  memory_in_gbs: number
  availability_domain: string
  region: string
  time_created: string
  public_ip?: string | null
  private_ip?: string | null
  ipv6?: string | null
  vnic_id?: string | null
}

export interface ApiKeyInfo {
  key_id: string
  fingerprint: string
  time_created: string
  lifecycle_state: string
  is_current: boolean
}

export interface ImageInfo {
  id: string
  display_name: string
  operating_system: string
  operating_system_version: string
}

export interface SecurityListInfo {
  id: string
  display_name: string
  vcn_id: string
  ingress_count: number
  egress_count: number
  ingress_rules: Record<string, unknown>[]
  egress_rules: Record<string, unknown>[]
}

export interface BootVolumeInfo {
  id: string
  display_name: string
  availability_domain: string
  size_in_gbs: number
  vpus_per_gb: number
  lifecycle_state: string
  is_orphaned: boolean
  time_created: string
}

export interface GrabJobView {
  id: string
  account_id: string
  account_name: string
  region: string
  display_name: string
  shape: string
  ocpus: number
  memory_in_gbs: number
  boot_volume_gb: number
  interval_sec: number
  status: 'RUNNING' | 'SUCCEEDED' | 'STOPPED' | 'FAILED'
  attempts: number
  started_at: string
  next_retry_at?: string | null
  last_error?: string | null
  created_instance_id?: string | null
  public_ip?: string | null
  logs: string[]
}

export interface NotifyConfig {
  telegram_bot_token: string
  telegram_chat_id: string
  webhook_url: string
}

export interface FleetAccountItem {
  account: AccountSummary
  health: HealthReport
  audit?: FreeTierAudit | null
}

export interface FleetSummary {
  total_accounts: number
  alive_accounts: number
  total_instances: number
  running_instances: number
  arm_ocpus_free: number
  arm_memory_gb_free: number
  orphaned_volumes: number
  active_grab_jobs: number
}

export interface FleetOverviewResp {
  summary: FleetSummary
  accounts: FleetAccountItem[]
}

export interface FleetInstance extends InstanceInfo {
  account_id: string
  account_name: string
  tenancy_name?: string | null
  user_email?: string | null
}

export function getPilotToken(): string {
  try {
    return localStorage.getItem('oci-pilot-token') || ''
  } catch {
    return ''
  }
}

export function setPilotToken(token: string) {
  try {
    if (token) localStorage.setItem('oci-pilot-token', token)
    else localStorage.removeItem('oci-pilot-token')
  } catch {}
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getPilotToken()
  const res = await fetch(`/api${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { 'X-Pilot-Token': token } : {}),
      ...(init?.headers || {}),
    },
    ...init,
  })
  const data = await res.json().catch(() => ({}))
  if (res.status === 401 && !path.startsWith('/auth/')) {
    window.dispatchEvent(new CustomEvent('oci-auth-required'))
  }
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`)
  }
  return data as T
}

export const api = {
  listAccounts: () => req<AccountSummary[]>('/accounts'),
  addAccount: (payload: {
    name?: string
    ini_config: string
    private_key_pem: string
    default_ssh_pub_key?: string
  }) => req<AccountSummary>('/accounts', { method: 'POST', body: JSON.stringify(payload) }),
  syncAccount: (id: string) => req<AccountSummary>(`/accounts/${id}/sync`, { method: 'POST' }),
  deleteAccount: (id: string) => req(`/accounts/${id}`, { method: 'DELETE' }),

  healthAll: () => req<HealthReport[]>('/health'),
  healthOne: (id: string) => req<HealthReport>(`/accounts/${id}/health`),
  audit: (id: string) => req<FreeTierAudit>(`/accounts/${id}/audit`),

  listInstances: (id: string) => req<InstanceInfo[]>(`/accounts/${id}/instances`),
  instanceAction: (id: string, instId: string, action: string) =>
    req(`/accounts/${id}/instances/${instId}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  resizeInstance: (id: string, instId: string, ocpus: number, memory_in_gbs: number) =>
    req(`/accounts/${id}/instances/${instId}/resize`, {
      method: 'PUT',
      body: JSON.stringify({ ocpus, memory_in_gbs }),
    }),
  changeIp: (id: string, instId: string) =>
    req<{ old_ip?: string; new_ip: string; tcp_reachable: boolean; tcp_latency_ms?: number | null }>(
      `/accounts/${id}/instances/${instId}/change-ip`,
      { method: 'POST' },
    ),
  enableIpv6: (id: string, instId: string) =>
    req<{ ipv6: string; alreadyEnabled: boolean }>(`/accounts/${id}/instances/${instId}/enable-ipv6`, {
      method: 'POST',
    }),
  listImages: (id: string, shape: string) =>
    req<ImageInfo[]>(`/accounts/${id}/images?shape=${encodeURIComponent(shape)}`),
  reinstallOs: (id: string, instId: string, image_id: string, boot_volume_gb = 50) =>
    req<{ status: string; message: string }>(`/accounts/${id}/instances/${instId}/reinstall`, {
      method: 'POST',
      body: JSON.stringify({ image_id, boot_volume_gb }),
    }),
  createConsole: (id: string, instId: string, ssh_public_key: string) =>
    req<{ connectionString?: string; vncConnectionString?: string }>(
      `/accounts/${id}/instances/${instId}/console`,
      { method: 'POST', body: JSON.stringify({ ssh_public_key }) },
    ),
  listApiKeys: (id: string) => req<ApiKeyInfo[]>(`/accounts/${id}/api-keys`),
  deleteApiKey: (id: string, fp: string) =>
    req(`/accounts/${id}/api-keys/${encodeURIComponent(fp)}`, { method: 'DELETE' }),
  authStatus: () => req<{ locked: boolean }>('/auth/status'),
  authLogin: (password: string) =>
    req<{ ok: boolean; token: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ password }),
    }),
  getSystemSettings: () => req<{ monitor_interval_min: number; has_panel_password: boolean }>('/settings/system'),
  updateSystemSettings: (payload: { monitor_interval_min: number; panel_password?: string }) =>
    req<{ monitor_interval_min: number; has_panel_password: boolean }>('/settings/system', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  terminateInstance: (id: string, instId: string, preserveBootVolume = false) =>
    req(`/accounts/${id}/instances/${instId}?preserve_boot_volume=${preserveBootVolume}`, {
      method: 'DELETE',
    }),

  listSecurityLists: (id: string) => req<SecurityListInfo[]>(`/accounts/${id}/security-lists`),
  openAllPorts: (id: string, slId: string) =>
    req(`/accounts/${id}/security-lists/${slId}/open-all`, { method: 'POST' }),
  addPortRule: (
    id: string,
    slId: string,
    payload: { protocol: string; port_min: number; port_max: number; cidr?: string; description?: string },
  ) =>
    req(`/accounts/${id}/security-lists/${slId}/add-port`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  initNetwork: (id: string) => req(`/accounts/${id}/network/init`, { method: 'POST' }),

  listBootVolumes: (id: string) => req<BootVolumeInfo[]>(`/accounts/${id}/boot-volumes`),
  resizeBootVolume: (id: string, bvId: string, size_in_gbs: number) =>
    req(`/accounts/${id}/boot-volumes/${bvId}/resize`, {
      method: 'PUT',
      body: JSON.stringify({ size_in_gbs }),
    }),
  deleteBootVolume: (id: string, bvId: string) =>
    req(`/accounts/${id}/boot-volumes/${bvId}`, { method: 'DELETE' }),
  backupBootVolume: (id: string, bvId: string) =>
    req(`/accounts/${id}/boot-volumes/${bvId}/backup`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  listGrabJobs: () => req<GrabJobView[]>('/grabber/jobs'),
  startGrabJob: (payload: {
    account_id: string
    display_name: string
    shape: string
    ocpus: number
    memory_in_gbs: number
    boot_volume_gb: number
    interval_sec: number
    os_filter?: string
    ssh_public_key?: string
    cloud_init_script?: string
  }) => req<GrabJobView>('/grabber/jobs', { method: 'POST', body: JSON.stringify(payload) }),
  stopGrabJob: (jobId: string) => req(`/grabber/jobs/${jobId}/stop`, { method: 'POST' }),
  deleteGrabJob: (jobId: string) => req(`/grabber/jobs/${jobId}`, { method: 'DELETE' }),

  getNotify: () => req<NotifyConfig>('/notify'),
  updateNotify: (cfg: NotifyConfig) =>
    req<NotifyConfig>('/notify', { method: 'PUT', body: JSON.stringify(cfg) }),
  testNotify: () => req<{ results: string[] }>('/notify/test', { method: 'POST' }),

  fleetOverview: () => req<FleetOverviewResp>('/fleet/overview'),
  fleetInstances: () => req<FleetInstance[]>('/fleet/instances'),
  fleetBatchGrab: (payload: {
    account_ids: string[]
    display_name: string
    shape: string
    ocpus: number
    memory_in_gbs: number
    boot_volume_gb: number
    interval_sec: number
    os_filter?: string
    ssh_public_key?: string
    cloud_init_script?: string
  }) =>
    req<{ started: GrabJobView[]; failed: { account: string; error: string }[] }>('/fleet/grab', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  fleetBatchOpenPorts: (account_ids: string[]) =>
    req<{ results: { account: string; ok: boolean; opened_lists?: number; error?: string }[] }>(
      '/fleet/open-all-ports',
      { method: 'POST', body: JSON.stringify({ account_ids }) },
    ),
  batchAddAccounts: (
    items: { name?: string; ini_config: string; private_key_pem: string; default_ssh_pub_key?: string }[],
  ) =>
    req<{ added: AccountSummary[]; failed: { index: number; name: string; error: string }[] }>(
      '/accounts/batch',
      { method: 'POST', body: JSON.stringify({ items }) },
    ),
}
