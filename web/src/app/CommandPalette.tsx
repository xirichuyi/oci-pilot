import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowRight, CornerDownLeft, Moon, Plus, RefreshCw, Rocket, Search, Server, Sun, Users } from 'lucide-react'
import type { LucideIcon } from 'lucide-react'
import { navigate } from '../lib/router'
import { ALL_NAV } from './Shell'
import { useApp } from './store'

interface Cmd {
  id: string
  group: string
  label: string
  sub?: string
  icon: LucideIcon
  keywords: string
  run: () => void
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const app = useApp()
  const [q, setQ] = useState('')
  const [idx, setIdx] = useState(0)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (open) {
      setQ('')
      setIdx(0)
    }
  }, [open])

  const commands = useMemo<Cmd[]>(() => {
    const out: Cmd[] = []
    for (const n of ALL_NAV.filter((n) => app.edition === 'full' || n.lite))
      out.push({ id: `nav:${n.path}`, group: '前往', label: n.label, sub: n.desc, icon: n.icon, keywords: `${n.label} ${n.group ?? ''} ${n.desc}`, run: () => navigate(n.path) })
    out.push(
      { id: 'act:grab', group: '操作', label: '创建抢机任务', icon: Rocket, keywords: 'create grab 抢机 新建 arm', run: () => navigate('/compute/grabber?create=1') },
      { id: 'act:import', group: '操作', label: '导入云账号', icon: Plus, keywords: 'import account 导入 添加', run: () => navigate('/identity/accounts?import=1') },
      { id: 'act:probe', group: '操作', label: '巡检全部账号', icon: RefreshCw, keywords: 'probe health 探活 巡检 刷新', run: () => app.reloadFleet() },
      {
        id: 'act:theme',
        group: '操作',
        label: app.theme === 'dark' ? '切换到浅色主题' : '切换到深色主题',
        icon: app.theme === 'dark' ? Sun : Moon,
        keywords: 'theme dark light 主题 深色 浅色',
        run: () => app.setTheme(app.theme === 'dark' ? 'light' : 'dark'),
      },
      { id: 'act:scope-all', group: '操作', label: '账号范围切换为全部账号', icon: Users, keywords: 'scope all 范围 全部', run: () => app.setScope('ALL') },
    )
    for (const a of app.accounts)
      out.push({
        id: `acc:${a.id}`,
        group: '账号',
        label: a.tenancy_name || a.name,
        sub: `${a.region}${a.user_email ? ` · ${a.user_email}` : ''}`,
        icon: Users,
        keywords: `${a.tenancy_name ?? ''} ${a.name} ${a.user_email ?? ''} ${a.region}`,
        run: () => navigate(`/identity/accounts/${encodeURIComponent(a.id)}`),
      })
    for (const i of app.instanceCache)
      out.push({
        id: `inst:${i.account_id}:${i.id}`,
        group: '实例',
        label: i.display_name,
        sub: [i.public_ip, i.tenancy_name || i.account_name, i.region].filter(Boolean).join(' · '),
        icon: Server,
        keywords: `${i.display_name} ${i.public_ip ?? ''} ${i.ipv6 ?? ''} ${i.private_ip ?? ''} ${i.tenancy_name ?? ''} ${i.account_name} ${i.shape}`,
        run: () => navigate(`/compute/instances/${encodeURIComponent(i.account_id)}/${encodeURIComponent(i.id)}`),
      })
    return out
  }, [app])

  const results = useMemo(() => {
    const term = q.trim().toLowerCase()
    if (!term) return commands.filter((c) => c.group !== '实例' && c.group !== '账号').concat(commands.filter((c) => c.group === '账号').slice(0, 5))
    const words = term.split(/\s+/)
    const hits = commands.filter((c) => {
      const hay = `${c.label} ${c.keywords}`.toLowerCase()
      return words.every((w) => hay.includes(w))
    })
    // Always offer a full-text instance search as the last option.
    hits.push({
      id: 'search:instances',
      group: '搜索',
      label: `在实例中搜索 “${q.trim()}”`,
      sub: '按名称、IP、租户、规格过滤实例列表',
      icon: Search,
      keywords: '',
      run: () => navigate(`/compute/instances?q=${encodeURIComponent(q.trim())}`),
    })
    return hits.slice(0, 40)
  }, [commands, q])

  useEffect(() => setIdx(0), [q])
  useEffect(() => {
    listRef.current?.querySelector(`[data-idx="${idx}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [idx])

  if (!open) return null

  const exec = (c?: Cmd) => {
    if (!c) return
    onClose()
    c.run()
  }

  let lastGroup = ''
  return createPortal(
    <div className="anim-fade fixed inset-0 z-[90] flex items-start justify-center p-4 pt-[14vh]" style={{ background: 'var(--overlay)' }} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="anim-pop w-full max-w-[600px] overflow-hidden rounded-[14px] border border-line bg-raised" style={{ boxShadow: 'var(--shadow-pop)' }} role="dialog" aria-label="命令面板">
        <div className="flex items-center gap-2.5 border-b border-line px-4">
          <Search className="h-4 w-4 text-ink-3" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="搜索实例名 / IP / 账号 / 功能…"
            className="h-12 flex-1 bg-transparent text-[15px] outline-none placeholder:text-ink-3"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setIdx((i) => Math.min(results.length - 1, i + 1))
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                setIdx((i) => Math.max(0, i - 1))
              } else if (e.key === 'Enter') {
                e.preventDefault()
                exec(results[idx])
              } else if (e.key === 'Escape') {
                e.preventDefault()
                onClose()
              }
            }}
          />
          <kbd className="kbd">Esc</kbd>
        </div>
        <div ref={listRef} className="max-h-[52vh] overflow-y-auto p-1.5">
          {results.map((c, i) => {
            const header = c.group !== lastGroup ? c.group : null
            lastGroup = c.group
            const Icon = c.icon
            return (
              <div key={c.id}>
                {header && <div className="px-2.5 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-ink-3">{header}</div>}
                <button
                  type="button"
                  data-idx={i}
                  onMouseMove={() => setIdx(i)}
                  onClick={() => exec(c)}
                  className={`flex w-full items-center gap-3 rounded-md px-2.5 py-2 text-left ${i === idx ? 'bg-accent-soft' : ''}`}
                >
                  <Icon className={`h-4 w-4 flex-none ${i === idx ? 'text-accent' : 'text-ink-3'}`} />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{c.label}</span>
                    {c.sub && <span className="block truncate text-[12px] text-ink-3">{c.sub}</span>}
                  </span>
                  {i === idx ? <CornerDownLeft className="h-3.5 w-3.5 text-ink-3" /> : <ArrowRight className="h-3.5 w-3.5 text-transparent" />}
                </button>
              </div>
            )
          })}
        </div>
        <div className="flex items-center gap-4 border-t border-line bg-surface-2 px-4 py-2 text-[11px] text-ink-3">
          <span className="flex items-center gap-1">
            <kbd className="kbd">↑</kbd>
            <kbd className="kbd">↓</kbd> 选择
          </span>
          <span className="flex items-center gap-1">
            <kbd className="kbd">Enter</kbd> 打开
          </span>
          <span className="ml-auto">实例结果来自最近一次加载的实例列表</span>
        </div>
      </div>
    </div>,
    document.body,
  )
}
