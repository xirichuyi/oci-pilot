export function fmtTime(iso?: string | null) {
  if (!iso) return '—'
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function fmtAgo(iso?: string | null, now = Date.now()) {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return iso
  const s = Math.round((now - t) / 1000)
  if (s < 60) return `${Math.max(0, s)} 秒前`
  if (s < 3600) return `${Math.floor(s / 60)} 分钟前`
  if (s < 86400) return `${Math.floor(s / 3600)} 小时前`
  return `${Math.floor(s / 86400)} 天前`
}

export const shortOcid = (id?: string | null) => (id ? (id.length > 24 ? `…${id.slice(-12)}` : id) : '—')

export const shortAd = (ad: string) => ad.replace(/^[A-Za-z0-9]+:/, '')

export const TRANSITIONAL = new Set(['STARTING', 'STOPPING', 'PROVISIONING', 'UPDATING', 'TERMINATING', 'CREATING_IMAGE', 'MOVING'])

export const STATE_LABEL: Record<string, string> = {
  RUNNING: '运行中',
  STOPPED: '已停止',
  STARTING: '启动中',
  STOPPING: '停止中',
  PROVISIONING: '预配中',
  UPDATING: '更新中',
  TERMINATING: '终止中',
  TERMINATED: '已终止',
  AVAILABLE: '可用',
  ALIVE: '正常',
  AUTH_FAILED: '认证失败',
  RATE_LIMITED: '限流',
  ERROR: '异常',
  SUCCEEDED: '已成功',
  FAILED: '失败',
}

export type Tone = 'good' | 'warn' | 'bad' | 'info' | 'neutral'

export function stateTone(state: string): Tone {
  if (['RUNNING', 'ALIVE', 'SUCCEEDED', 'AVAILABLE'].includes(state)) return 'good'
  if (['AUTH_FAILED', 'ERROR', 'FAILED'].includes(state)) return 'bad'
  if (state === 'RATE_LIMITED' || TRANSITIONAL.has(state)) return 'warn'
  return 'neutral'
}
