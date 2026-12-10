import { useEffect, useMemo, useRef, useState } from 'react'

export interface ChartSeries {
  name: string
  /** CSS colour, e.g. var(--series-1) */
  color: string
  /** [unix seconds, value] */
  points: [number, number][]
}

const H = 170
const PAD = { r: 12, t: 10, b: 22 }

function niceMax(v: number) {
  if (v <= 0) return 1
  const p = 10 ** Math.floor(Math.log10(v))
  const n = v / p
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p
}

const fmtTick = (t: number, span: number) => {
  const d = new Date(t * 1000)
  const p = (n: number) => String(n).padStart(2, '0')
  return span > 2 * 86400 ? `${d.getMonth() + 1}/${d.getDate()}` : `${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * Minimal responsive SVG line chart: 2px lines, hairline grid, crosshair tooltip
 * listing every series at the hovered time. One y-axis only.
 */
export function LineChart({
  title,
  series,
  format,
  yMax,
  intervalSec,
  empty,
}: {
  title: string
  series: ChartSeries[]
  format: (v: number) => string
  yMax?: number
  intervalSec: number
  empty?: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [w, setW] = useState(600)
  const [hover, setHover] = useState<number | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setW(Math.max(240, e.contentRect.width)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const xs = useMemo(() => Array.from(new Set(series.flatMap((s) => s.points.map((p) => p[0])))).sort((a, b) => a - b), [series])
  const has = xs.length > 0
  const t0 = xs[0] ?? 0
  const t1 = xs[xs.length - 1] ?? 1
  const span = Math.max(1, t1 - t0)
  const vmax = yMax ?? niceMax(Math.max(0, ...series.flatMap((s) => s.points.map((p) => p[1]))) * 1.1)
  // Left gutter sized to the widest y label so long units ("5.88 KB/s") never clip.
  const padL = Math.ceil(Math.max(28, ...[0, 0.5, 1].map((f) => format(vmax * f).length * 6.4)) + 10)
  const iw = w - padL - PAD.r
  const ih = H - PAD.t - PAD.b
  const x = (t: number) => padL + ((t - t0) / span) * iw
  const y = (v: number) => PAD.t + ih - (Math.min(v, vmax) / vmax) * ih

  const path = (pts: [number, number][]) => {
    let d = ''
    pts.forEach(([t, v], i) => {
      const gap = i > 0 && t - pts[i - 1][0] > intervalSec * 2.5
      d += `${i === 0 || gap ? 'M' : 'L'}${x(t).toFixed(1)},${y(v).toFixed(1)}`
    })
    return d
  }

  const stats = series.map((s) => {
    const v = s.points.map((p) => p[1])
    return {
      last: v.length ? v[v.length - 1] : null,
      avg: v.length ? v.reduce((a, b) => a + b, 0) / v.length : null,
      max: v.length ? Math.max(...v) : null,
    }
  })

  const ht = hover != null ? xs[hover] : null
  const onMove = (clientX: number) => {
    const r = ref.current?.getBoundingClientRect()
    if (!r || !has) return
    const t = t0 + ((clientX - r.left - padL) / iw) * span
    let best = 0
    xs.forEach((v, i) => {
      if (Math.abs(v - t) < Math.abs(xs[best] - t)) best = i
    })
    setHover(best)
  }
  const ticks = [0, 0.25, 0.5, 0.75, 1]
  const xticks = has ? [0, 0.25, 0.5, 0.75, 1].map((f) => t0 + f * span) : []

  return (
    <div className="card p-4">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h4 className="text-[13px] font-semibold">{title}</h4>
        {has && (
          <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[12px] text-ink-2">
            {series.map((s, i) => (
              <span key={s.name} className="flex items-center gap-1.5">
                {series.length > 1 && <span className="inline-block h-[2px] w-3 rounded" style={{ background: s.color }} />}
                {series.length > 1 && <span>{s.name}</span>}
                <span>
                  当前 <b className="text-ink">{stats[i].last != null ? format(stats[i].last!) : '—'}</b>
                </span>
                <span className="text-ink-3">
                  均 {stats[i].avg != null ? format(stats[i].avg!) : '—'} · 峰 {stats[i].max != null ? format(stats[i].max!) : '—'}
                </span>
              </span>
            ))}
          </div>
        )}
      </div>
      <div
        ref={ref}
        className="relative outline-none"
        tabIndex={has ? 0 : -1}
        role="img"
        aria-label={`${title}折线图`}
        onPointerMove={(e) => onMove(e.clientX)}
        onPointerLeave={() => setHover(null)}
        onKeyDown={(e) => {
          if (!has) return
          if (e.key === 'ArrowRight') setHover((h) => Math.min(xs.length - 1, (h ?? -1) + 1))
          if (e.key === 'ArrowLeft') setHover((h) => Math.max(0, (h ?? xs.length) - 1))
          if (e.key === 'Escape') setHover(null)
        }}
        onBlur={() => setHover(null)}
      >
        {!has ? (
          <div className="flex items-center justify-center text-[12px] text-ink-3" style={{ height: H }}>
            {empty ?? '没有数据'}
          </div>
        ) : (
          <svg width={w} height={H} className="block">
            {ticks.map((f) => (
              <g key={f}>
                <line x1={padL} x2={w - PAD.r} y1={PAD.t + ih * (1 - f)} y2={PAD.t + ih * (1 - f)} stroke="var(--line)" strokeWidth={1} />
                <text x={padL - 6} y={PAD.t + ih * (1 - f) + 3.5} textAnchor="end" fontSize={10.5} fill="var(--ink-3)">
                  {format(vmax * f)}
                </text>
              </g>
            ))}
            {xticks.map((t, i) => (
              <text key={i} x={x(t)} y={H - 6} textAnchor={i === 0 ? 'start' : i === xticks.length - 1 ? 'end' : 'middle'} fontSize={10.5} fill="var(--ink-3)">
                {fmtTick(t, span)}
              </text>
            ))}
            {series.map((s) => (
              <path key={s.name} d={path(s.points)} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
            ))}
            {ht != null && (
              <>
                <line x1={x(ht)} x2={x(ht)} y1={PAD.t} y2={PAD.t + ih} stroke="var(--ink-3)" strokeWidth={1} />
                {series.map((s) => {
                  const p = s.points.find((q) => q[0] === ht)
                  return p ? <circle key={s.name} cx={x(ht)} cy={y(p[1])} r={4} fill={s.color} stroke="var(--surface)" strokeWidth={2} /> : null
                })}
              </>
            )}
          </svg>
        )}
        {ht != null && (
          <div
            className="pointer-events-none absolute top-1 z-10 min-w-[150px] rounded-md border border-line bg-surface px-2.5 py-1.5 text-[12px] shadow-md"
            style={x(ht) > w / 2 ? { right: w - x(ht) + 10 } : { left: x(ht) + 10 }}
          >
            <div className="mb-0.5 text-ink-3">{new Date(ht * 1000).toLocaleString('zh-CN', { hour12: false })}</div>
            {series.map((s) => {
              const p = s.points.find((q) => q[0] === ht)
              return (
                <div key={s.name} className="flex items-center gap-2">
                  <span className="inline-block h-[2px] w-3 rounded" style={{ background: s.color }} />
                  <b>{p ? format(p[1]) : '—'}</b>
                  <span className="text-ink-3">{s.name}</span>
                </div>
              )
            })}
          </div>
        )}
      </div>
    </div>
  )
}
