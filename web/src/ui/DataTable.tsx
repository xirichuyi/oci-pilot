import { ReactNode, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, ChevronsUpDown, Columns3, MoreHorizontal, Rows3, Rows4 } from 'lucide-react'
import { usePersistent } from '../lib/hooks'
import { Menu, MenuItem } from './Menu'
import { Select } from './Select'

export interface Column<T> {
  id: string
  header: ReactNode
  /** Name used in the column picker (defaults to header when it is a string). */
  label?: string
  cell: (row: T) => ReactNode
  sortValue?: (row: T) => string | number | null | undefined
  align?: 'left' | 'right'
  width?: number | string
  /** Hidden until the user turns it on. */
  hidden?: boolean
  /** Always shown; not offered in the column picker. */
  lock?: boolean
}

type SortState = { id: string; dir: 1 | -1 } | null

export function DataTable<T>({
  rows,
  columns,
  rowKey,
  storageKey,
  selectable,
  selected = [],
  onSelect,
  onRowClick,
  rowMenu,
  loading,
  empty,
  toolbar,
  defaultSort = null,
  activeKey,
}: {
  rows: T[]
  columns: Column<T>[]
  rowKey: (row: T) => string
  storageKey: string
  selectable?: boolean
  selected?: string[]
  onSelect?: (ids: string[]) => void
  onRowClick?: (row: T) => void
  rowMenu?: (row: T) => MenuItem[]
  loading?: boolean
  empty?: ReactNode
  toolbar?: ReactNode
  defaultSort?: SortState
  activeKey?: string | null
}) {
  const [hiddenCols, setHiddenCols] = usePersistent<string[] | null>(`tbl:${storageKey}:hidden`, null)
  const [density, setDensity] = usePersistent<'comfortable' | 'compact'>('tbl:density', 'comfortable')
  const [pageSize, setPageSize] = usePersistent<number>(`tbl:${storageKey}:size`, 25)
  const [sort, setSort] = useState<SortState>(defaultSort)
  const [page, setPage] = useState(0)

  const hidden = useMemo(
    () => new Set(hiddenCols ?? columns.filter((c) => c.hidden).map((c) => c.id)),
    [hiddenCols, columns],
  )
  const visible = columns.filter((c) => c.lock || !hidden.has(c.id))

  const sorted = useMemo(() => {
    if (!sort) return rows
    const col = columns.find((c) => c.id === sort.id)
    if (!col?.sortValue) return rows
    const get = col.sortValue
    return [...rows].sort((a, b) => {
      const va = get(a)
      const vb = get(b)
      if (va === vb) return 0
      if (va === null || va === undefined || va === '') return 1
      if (vb === null || vb === undefined || vb === '') return -1
      if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * sort.dir
      return String(va).localeCompare(String(vb), 'zh-CN', { numeric: true }) * sort.dir
    })
  }, [rows, sort, columns])

  const pages = Math.max(1, Math.ceil(sorted.length / pageSize))
  const current = Math.min(page, pages - 1)
  const pageRows = sorted.slice(current * pageSize, current * pageSize + pageSize)

  useEffect(() => setPage(0), [rows.length, pageSize])

  const selSet = new Set(selected)
  const allKeys = sorted.map(rowKey)
  const allSelected = allKeys.length > 0 && allKeys.every((k) => selSet.has(k))
  const someSelected = !allSelected && allKeys.some((k) => selSet.has(k))

  const toggleAll = () => {
    if (!onSelect) return
    if (allSelected) onSelect(selected.filter((k) => !allKeys.includes(k)))
    else onSelect(Array.from(new Set([...selected, ...allKeys])))
  }
  const toggle = (k: string) => onSelect?.(selSet.has(k) ? selected.filter((x) => x !== k) : [...selected, k])

  const sortBy = (c: Column<T>) => {
    if (!c.sortValue) return
    setSort((s) => (s?.id !== c.id ? { id: c.id, dir: 1 } : s.dir === 1 ? { id: c.id, dir: -1 } : null))
  }

  const toggleCol = (id: string) => {
    const next = new Set(hidden)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    setHiddenCols(Array.from(next))
  }

  const colMenu: MenuItem[] = [
    { section: '显示列' },
    ...columns
      .filter((c) => !c.lock)
      .map((c) => ({
        label: `${hidden.has(c.id) ? '　' : '✓'} ${c.label ?? (typeof c.header === 'string' ? c.header : c.id)}`,
        onSelect: () => toggleCol(c.id),
      })),
    'sep',
    { label: '恢复默认列', onSelect: () => setHiddenCols(null) },
  ]

  const colCount = visible.length + (selectable ? 1 : 0) + (rowMenu ? 1 : 0)

  return (
    <div className="card flex min-w-0 flex-col overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">{toolbar}</div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-sm"
            title={density === 'compact' ? '切换为宽松行距' : '切换为紧凑行距'}
            onClick={() => setDensity(density === 'compact' ? 'comfortable' : 'compact')}
          >
            {density === 'compact' ? <Rows3 /> : <Rows4 />}
          </button>
          <Menu
            items={colMenu}
            width={200}
            trigger={(p) => (
              <button type="button" className="btn btn-ghost btn-icon btn-sm" title="选择显示的列" {...p}>
                <Columns3 />
              </button>
            )}
          />
        </div>
      </div>

      <div className="min-h-0 overflow-auto" style={{ maxHeight: 'calc(100vh - 260px)', minHeight: 160 }}>
        <table className={`tbl ${density === 'compact' ? 'compact' : ''}`}>
          <thead>
            <tr>
              {selectable && (
                <th style={{ width: 40, paddingRight: 0 }}>
                  <input
                    type="checkbox"
                    aria-label="全选"
                    checked={allSelected}
                    ref={(el) => {
                      if (el) el.indeterminate = someSelected
                    }}
                    onChange={toggleAll}
                  />
                </th>
              )}
              {visible.map((c) => {
                const active = sort?.id === c.id
                return (
                  <th key={c.id} style={{ width: c.width, textAlign: c.align ?? 'left' }} aria-sort={active ? (sort!.dir === 1 ? 'ascending' : 'descending') : undefined}>
                    {c.sortValue ? (
                      <button
                        type="button"
                        onClick={() => sortBy(c)}
                        className={`inline-flex items-center gap-1 hover:text-ink ${active ? 'text-ink' : ''} ${c.align === 'right' ? 'flex-row-reverse' : ''}`}
                      >
                        {c.header}
                        {active ? (
                          sort!.dir === 1 ? <ArrowUp className="h-3 w-3" /> : <ArrowDown className="h-3 w-3" />
                        ) : (
                          <ChevronsUpDown className="h-3 w-3 opacity-40" />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                  </th>
                )
              })}
              {rowMenu && <th style={{ width: 48 }} />}
            </tr>
          </thead>
          <tbody>
            {loading && rows.length === 0 ? (
              Array.from({ length: 5 }, (_, i) => (
                <tr key={i}>
                  <td colSpan={colCount}>
                    <div className="h-4 animate-pulse rounded bg-surface-3" style={{ width: `${70 - i * 8}%` }} />
                  </td>
                </tr>
              ))
            ) : pageRows.length === 0 ? (
              <tr>
                <td colSpan={colCount} className="py-14 text-center text-ink-3">
                  {empty ?? '没有符合条件的资源'}
                </td>
              </tr>
            ) : (
              pageRows.map((r) => {
                const k = rowKey(r)
                const isSel = selSet.has(k)
                return (
                  <tr
                    key={k}
                    className={`${isSel || activeKey === k ? 'is-selected' : ''} ${onRowClick ? 'is-clickable' : ''}`}
                    onClick={(e) => {
                      if (!onRowClick) return
                      const t = e.target as HTMLElement
                      if (t.closest('a,button,input,select,label,textarea')) return
                      onRowClick(r)
                    }}
                  >
                    {selectable && (
                      <td style={{ paddingRight: 0 }}>
                        <input type="checkbox" aria-label="选择" checked={isSel} onChange={() => toggle(k)} />
                      </td>
                    )}
                    {visible.map((c) => (
                      <td key={c.id} style={{ textAlign: c.align ?? 'left' }}>
                        {c.cell(r)}
                      </td>
                    ))}
                    {rowMenu && (
                      <td style={{ textAlign: 'right', paddingLeft: 0 }}>
                        <Menu
                          items={rowMenu(r)}
                          trigger={(p) => (
                            <button type="button" className="btn btn-ghost btn-icon btn-sm" aria-label="操作" {...p}>
                              <MoreHorizontal />
                            </button>
                          )}
                        />
                      </td>
                    )}
                  </tr>
                )
              })
            )}
          </tbody>
        </table>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-[12px] text-ink-3">
        <span>
          {selected.length > 0 && <span className="mr-2 font-medium text-accent">已选 {selected.length} 项 ·</span>}
          {sorted.length === 0 ? '0 项' : `第 ${current * pageSize + 1}–${current * pageSize + pageRows.length} 项，共 ${sorted.length} 项`}
        </span>
        <div className="flex items-center gap-2">
          <Select
            className="select input-sm"
            style={{ width: 'auto' }}
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            aria-label="每页条数"
          >
            {[10, 25, 50, 100].map((n) => (
              <option key={n} value={n}>
                每页 {n}
              </option>
            ))}
          </Select>
          <span>
            {current + 1} / {pages}
          </span>
          <button type="button" className="btn btn-icon btn-sm" disabled={current === 0} onClick={() => setPage(current - 1)} aria-label="上一页">
            <ChevronLeft />
          </button>
          <button type="button" className="btn btn-icon btn-sm" disabled={current >= pages - 1} onClick={() => setPage(current + 1)} aria-label="下一页">
            <ChevronRight />
          </button>
        </div>
      </div>
    </div>
  )
}
