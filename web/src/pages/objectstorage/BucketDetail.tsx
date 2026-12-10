import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronRight, Copy, Download, File, Folder, FolderPlus, Link2, Pencil, Plus, RefreshCw, Trash2, Upload } from 'lucide-react'
import { getPilotToken } from '../../api'
import { api2, fmtBytes, LifecycleRule, ObjectEntry, ParInfo } from '../../api2'
import { useCrumb } from '../../app/Shell'
import { useApp } from '../../app/store'
import { fmtTime } from '../../lib/format'
import { copyText, errMsg, useAsync } from '../../lib/hooks'
import { href } from '../../lib/router'
import { Badge, EmptyState, ErrorBanner, Field, KV, Section, Tabs } from '../../ui/bits'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { ACCESS } from './BucketsPage'
import { Select } from '../../ui/Select'

type Tab = 'files' | 'pars' | 'lifecycle' | 'settings'
type Upload = { name: string; size: number; loaded: number; error?: string; done?: boolean }

export function BucketDetail({ accountId, region, bucket }: { accountId: string; region: string; bucket: string }) {
  const app = useApp()
  const toast = useToast()
  useCrumb(bucket)
  const [tab, setTab] = useState<Tab>('files')
  const info = useAsync(async () => (await api2.listBuckets(accountId, region)).find((b) => b.name === bucket) ?? null, [accountId, region, bucket])

  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <a className="btn btn-ghost btn-icon" href={href('/storage/buckets')} title="返回">
          <ArrowLeft />
        </a>
        <div className="min-w-0">
          <h1 className="truncate text-[26px] font-semibold">{bucket}</h1>
          <p className="text-[12px] text-ink-3">
            {app.accountName(accountId)} · {region} · {info.data ? ACCESS[info.data.public_access_type] ?? info.data.public_access_type : '…'}
          </p>
        </div>
      </div>
      {info.error && <ErrorBanner error={info.error} onRetry={() => info.reload()} />}
      <Tabs<Tab>
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'files', label: '文件' },
          { id: 'pars', label: '预授权链接' },
          { id: 'lifecycle', label: '生命周期' },
          { id: 'settings', label: '设置' },
        ]}
      />
      {tab === 'files' && <Files accountId={accountId} region={region} bucket={bucket} isPublic={info.data?.public_access_type !== 'NoPublicAccess'} />}
      {tab === 'pars' && <Pars accountId={accountId} region={region} bucket={bucket} />}
      {tab === 'lifecycle' && <Lifecycle accountId={accountId} region={region} bucket={bucket} />}
      {tab === 'settings' && info.data && (
        <Section title="访问权限">
          <KV
            items={[
              { k: '命名空间', v: <span className="mono">{info.data.namespace}</span> },
              { k: '存储层', v: info.data.storage_tier === 'Archive' ? '归档' : '标准' },
              { k: '对象数', v: info.data.approximate_count ?? '—' },
              { k: '大小', v: fmtBytes(info.data.approximate_size) },
              { k: '创建时间', v: fmtTime(info.data.time_created) },
            ]}
          />
          <div className="mt-4 flex flex-wrap gap-2">
            {Object.entries(ACCESS).map(([k, l]) => (
              <button
                key={k}
                className={`btn ${info.data?.public_access_type === k ? 'btn-primary' : ''}`}
                onClick={() =>
                  api2
                    .bucketAccess(accountId, bucket, region, k)
                    .then(() => (toast(`已改为：${l}`), info.reload(true)))
                    .catch((e) => toast(errMsg(e), { isErr: true }))
                }
              >
                {l}
              </button>
            ))}
          </div>
          <p className="mt-2 text-[12px] text-ink-3">公开后任何人都可以通过对象 URL 下载文件。只想分享个别文件时，建议保持私有并使用预授权链接。</p>
        </Section>
      )}
    </>
  )
}

function Files({ accountId, region, bucket, isPublic }: { accountId: string; region: string; bucket: string; isPublic: boolean }) {
  const toast = useToast()
  const [prefix, setPrefix] = useState('')
  const [start, setStart] = useState<string | null>(null)
  const list = useAsync(() => api2.listObjects(accountId, bucket, region, prefix, start), [accountId, bucket, region, prefix, start])
  const [uploads, setUploads] = useState<Upload[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const [mkdir, setMkdir] = useState(false)
  const [dirName, setDirName] = useState('')
  const [ren, setRen] = useState<ObjectEntry | null>(null)
  const [newName, setNewName] = useState('')
  const [del, setDel] = useState<string | null>(null)
  const [share, setShare] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [dragging, setDragging] = useState(false)

  useEffect(() => setStart(null), [prefix])

  const upload = (files: FileList | File[]) => {
    const arr = Array.from(files)
    if (!arr.length) return
    setUploads((u) => [...u.filter((x) => !x.done), ...arr.map((f) => ({ name: prefix + f.name, size: f.size, loaded: 0 }))])
    let pending = arr.length
    arr.forEach((f) => {
      const name = prefix + f.name
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', api2.uploadUrl(accountId, bucket, region, name))
      const tok = getPilotToken()
      if (tok) xhr.setRequestHeader('X-Pilot-Token', tok)
      xhr.setRequestHeader('Content-Type', f.type || 'application/octet-stream')
      xhr.upload.onprogress = (e) => setUploads((u) => u.map((x) => (x.name === name ? { ...x, loaded: e.loaded } : x)))
      xhr.onloadend = () => {
        let err: string | undefined
        if (xhr.status < 200 || xhr.status >= 300) {
          try {
            err = JSON.parse(xhr.responseText).error
          } catch {
            err = `HTTP ${xhr.status}`
          }
        }
        setUploads((u) => u.map((x) => (x.name === name ? { ...x, loaded: x.size, done: true, error: err } : x)))
        if (--pending === 0) list.reload(true)
      }
      xhr.send(f)
    })
  }

  const download = async (name: string) => {
    try {
      const r = await api2.downloadUrl(accountId, bucket, region, name)
      window.open(r.url, '_blank', 'noopener')
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    }
  }

  const crumbs = prefix.split('/').filter(Boolean)
  const d = list.data
  const active = uploads.filter((u) => !u.done || u.error)

  return (
    <div
      onDragOver={(e) => (e.preventDefault(), setDragging(true))}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault()
        setDragging(false)
        upload(e.dataTransfer.files)
      }}
    >
      <Section pad={false}>
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2">
          <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-[13px]">
            <button className="link" onClick={() => setPrefix('')}>
              {bucket}
            </button>
            {crumbs.map((c, i) => (
              <span key={i} className="flex items-center gap-1">
                <ChevronRight className="h-3.5 w-3.5 text-ink-3" />
                <button className="link" onClick={() => setPrefix(crumbs.slice(0, i + 1).join('/') + '/')}>
                  {c}
                </button>
              </span>
            ))}
          </nav>
          <button className="btn btn-sm" onClick={() => list.reload()} disabled={list.loading}>
            <RefreshCw className={list.loading ? 'animate-spin' : ''} />
          </button>
          <button className="btn btn-sm" onClick={() => (setMkdir(true), setDirName(''))}>
            <FolderPlus /> 新建目录
          </button>
          <button className="btn btn-sm btn-primary" onClick={() => fileRef.current?.click()}>
            <Upload /> 上传文件
          </button>
          <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => (e.target.files && upload(e.target.files), (e.target.value = ''))} />
        </div>
        {active.length > 0 && (
          <div className="space-y-1.5 border-b border-line bg-surface-2 px-4 py-2">
            {active.map((u) => (
              <div key={u.name} className="text-[12px]">
                <div className="flex justify-between gap-2">
                  <span className="truncate">{u.name}</span>
                  <span className={u.error ? 'text-bad' : 'text-ink-3'}>{u.error ?? `${fmtBytes(u.loaded)} / ${fmtBytes(u.size)}`}</span>
                </div>
                {!u.error && (
                  <div className="mt-0.5 h-1 overflow-hidden rounded bg-surface-3">
                    <div className="h-full bg-accent transition-[width]" style={{ width: `${u.size ? (u.loaded / u.size) * 100 : 100}%` }} />
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {list.error && (
          <div className="p-3">
            <ErrorBanner error={list.error} onRetry={() => list.reload()} />
          </div>
        )}
        <div className={dragging ? 'outline-2 outline-dashed outline-accent' : ''}>
          {d && d.prefixes.length === 0 && d.objects.length === 0 ? (
            <EmptyState icon={Folder} title="这里还没有文件">
              点「上传文件」，或把文件拖到这里。
            </EmptyState>
          ) : (
            <table className="tbl">
              <thead>
                <tr>
                  <th>名称</th>
                  <th className="text-right">大小</th>
                  <th>修改时间</th>
                  <th className="w-px" />
                </tr>
              </thead>
              <tbody>
                {list.loading && !d && (
                  <tr>
                    <td colSpan={4} className="py-8 text-center text-ink-3">
                      加载中…
                    </td>
                  </tr>
                )}
                {(d?.prefixes ?? []).map((p) => (
                  <tr key={p} className="cursor-pointer hover:bg-surface-2" onClick={() => setPrefix(p)}>
                    <td>
                      <span className="flex items-center gap-2">
                        <Folder className="h-4 w-4 text-accent" />
                        {p.slice(prefix.length)}
                      </span>
                    </td>
                    <td className="text-right text-ink-3">—</td>
                    <td />
                    <td className="text-right" onClick={(e) => e.stopPropagation()}>
                      <button className="btn btn-sm btn-ghost text-bad" title="删除整个目录" onClick={() => setDel(p)}>
                        <Trash2 />
                      </button>
                    </td>
                  </tr>
                ))}
                {(d?.objects ?? []).map((o) => (
                  <tr key={o.name}>
                    <td>
                      <span className="flex items-center gap-2">
                        <File className="h-4 w-4 text-ink-3" />
                        <button className="link text-left" onClick={() => download(o.name)}>
                          {o.name.slice(prefix.length)}
                        </button>
                        {o.storage_tier && o.storage_tier !== 'Standard' && <Badge>{o.storage_tier}</Badge>}
                      </span>
                    </td>
                    <td className="text-right">{fmtBytes(o.size)}</td>
                    <td className="text-ink-2">{fmtTime(o.time_modified)}</td>
                    <td className="whitespace-nowrap text-right">
                      <button className="btn btn-sm btn-ghost" title="下载" onClick={() => download(o.name)}>
                        <Download />
                      </button>
                      {isPublic && d && (
                        <button
                          className="btn btn-sm btn-ghost"
                          title="复制公开链接"
                          onClick={() => copyText(d.public_base_url + encodeURIComponent(o.name)).then(() => toast('已复制公开链接'))}
                        >
                          <Copy />
                        </button>
                      )}
                      <button className="btn btn-sm btn-ghost" title="生成分享链接" onClick={() => setShare(o.name)}>
                        <Link2 />
                      </button>
                      <button className="btn btn-sm btn-ghost" title="重命名" onClick={() => (setRen(o), setNewName(o.name))}>
                        <Pencil />
                      </button>
                      <button className="btn btn-sm btn-ghost text-bad" title="删除" onClick={() => setDel(o.name)}>
                        <Trash2 />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
        {d?.next_start && (
          <div className="border-t border-line px-4 py-2 text-center">
            <button className="btn btn-sm" onClick={() => setStart(d.next_start ?? null)}>
              下一页
            </button>
          </div>
        )}
      </Section>
      <p className="mt-2 text-[12px] text-ink-3">上传经由面板中转到对象存储（单文件最大 50 GB）；下载使用 15 分钟有效的临时链接直连。</p>

      <Dialog
        open={mkdir}
        title="新建目录"
        onClose={() => setMkdir(false)}
        footer={
          <>
            <button className="btn" onClick={() => setMkdir(false)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !dirName.trim()}
              onClick={async () => {
                setBusy(true)
                try {
                  await api2.createFolder(accountId, bucket, region, prefix + dirName.trim().replace(/^\/+|\/+$/g, '') + '/')
                  setMkdir(false)
                  list.reload(true)
                } catch (e) {
                  toast(errMsg(e), { isErr: true })
                } finally {
                  setBusy(false)
                }
              }}
            >
              创建
            </button>
          </>
        }
      >
        <Field label={`目录名（位于 /${prefix}）`}>
          <input className="input" value={dirName} onChange={(e) => setDirName(e.target.value)} data-autofocus />
        </Field>
      </Dialog>

      <Dialog
        open={Boolean(ren)}
        title="重命名"
        onClose={() => setRen(null)}
        footer={
          <>
            <button className="btn" onClick={() => setRen(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !newName.trim() || newName === ren?.name}
              onClick={async () => {
                if (!ren) return
                setBusy(true)
                try {
                  await api2.renameObject(accountId, bucket, region, ren.name, newName.trim())
                  setRen(null)
                  list.reload(true)
                } catch (e) {
                  toast(errMsg(e), { isErr: true })
                } finally {
                  setBusy(false)
                }
              }}
            >
              保存
            </button>
          </>
        }
      >
        <Field label="完整对象名" hint="可以包含 / 来移动到其他目录">
          <input className="input mono" value={newName} onChange={(e) => setNewName(e.target.value)} data-autofocus />
        </Field>
      </Dialog>

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title={del?.endsWith('/') ? '删除目录' : '删除文件'}
        description={del ?? ''}
        confirmLabel="删除"
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={async () => {
          if (!del) return
          setBusy(true)
          try {
            const r = await api2.deleteObject(accountId, bucket, region, del)
            toast(`已删除 ${r.deleted} 个对象`)
            setDel(null)
            list.reload(true)
          } catch (e) {
            toast(errMsg(e), { isErr: true })
          } finally {
            setBusy(false)
          }
        }}
      >
        <p className="text-ink-2">{del?.endsWith('/') ? '目录下的全部文件都会被删除，无法恢复。' : '删除后无法恢复。'}</p>
      </ConfirmDialog>

      <ParDialog accountId={accountId} region={region} bucket={bucket} objectName={share} onClose={() => setShare(null)} />
    </div>
  )
}

const PAR_TYPES: Record<string, string> = {
  ObjectRead: '下载此文件',
  ObjectWrite: '上传 / 覆盖此文件',
  ObjectReadWrite: '读写此文件',
  AnyObjectRead: '读取整个存储桶',
  AnyObjectWrite: '向存储桶上传',
  AnyObjectReadWrite: '读写整个存储桶',
}
const EXPIRES = [
  [1, '1 小时'],
  [24, '1 天'],
  [168, '7 天'],
  [720, '30 天'],
  [8760, '1 年'],
] as const

function ParDialog({
  accountId,
  region,
  bucket,
  objectName,
  bucketLevel,
  onClose,
  onCreated,
}: {
  accountId: string
  region: string
  bucket: string
  objectName: string | null
  bucketLevel?: boolean
  onClose: () => void
  onCreated?: () => void
}) {
  const toast = useToast()
  const open = objectName !== null || Boolean(bucketLevel)
  const [type, setType] = useState('ObjectRead')
  const [hours, setHours] = useState(168)
  const [obj, setObj] = useState('')
  const [url, setUrl] = useState('')
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setUrl('')
    setObj(objectName ?? '')
    setType(objectName ? 'ObjectRead' : 'AnyObjectRead')
  }, [open, objectName])
  const anyType = type.startsWith('Any')
  return (
    <Dialog
      open={open}
      title={url ? '链接已生成' : '创建预授权链接'}
      width={560}
      onClose={onClose}
      footer={
        url ? (
          <button className="btn btn-primary" onClick={onClose}>
            完成
          </button>
        ) : (
          <>
            <button className="btn" onClick={onClose}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || (!anyType && !obj.trim())}
              onClick={async () => {
                setBusy(true)
                try {
                  const r = await api2.createPar(accountId, bucket, region, {
                    name: `share-${(obj || 'bucket').split('/').pop()}-${Date.now().toString(36)}`,
                    object_name: anyType ? undefined : obj.trim(),
                    access_type: type,
                    expires_hours: hours,
                  })
                  setUrl(r.url)
                  onCreated?.()
                } catch (e) {
                  toast(errMsg(e), { isErr: true })
                } finally {
                  setBusy(false)
                }
              }}
            >
              生成链接
            </button>
          </>
        )
      }
    >
      {url ? (
        <div className="space-y-3">
          <p className="text-[13px] text-warn">链接只显示这一次，拿到链接的任何人都能访问，请妥善保存。</p>
          <div className="mono break-all rounded-md bg-surface-2 px-3 py-2 text-[12px]">{url}</div>
          <button className="btn btn-sm" onClick={() => copyText(url).then(() => toast('已复制'))}>
            <Copy /> 复制链接
          </button>
        </div>
      ) : (
        <div className="space-y-3">
          <Field label="权限">
            <Select className="select" value={type} onChange={(e) => setType(e.target.value)}>
              {Object.entries(PAR_TYPES).map(([k, l]) => (
                <option key={k} value={k}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          {!anyType && (
            <Field label="对象名">
              <input className="input mono" value={obj} onChange={(e) => setObj(e.target.value)} />
            </Field>
          )}
          <Field label="有效期">
            <div className="seg">
              {EXPIRES.map(([h, l]) => (
                <button key={h} type="button" aria-pressed={hours === h} onClick={() => setHours(h)}>
                  {l}
                </button>
              ))}
            </div>
          </Field>
        </div>
      )}
    </Dialog>
  )
}

function Pars({ accountId, region, bucket }: { accountId: string; region: string; bucket: string }) {
  const toast = useToast()
  const list = useAsync(() => api2.listPars(accountId, bucket, region), [accountId, bucket, region])
  const [create, setCreate] = useState(false)
  const [del, setDel] = useState<ParInfo | null>(null)
  const now = Date.now()
  return (
    <Section
      title="预授权链接"
      pad={false}
      actions={
        <button className="btn btn-sm btn-primary" onClick={() => setCreate(true)}>
          <Plus /> 新建链接
        </button>
      }
    >
      <p className="border-b border-line px-4 py-2.5 text-[12px] text-ink-3">无需登录即可访问的临时链接，可分享单个文件或开放上传。链接地址只在创建时显示一次；面板上传 / 下载时自动生成的临时链接也会出现在这里，过期后自动失效。</p>
      {list.error && (
        <div className="p-3">
          <ErrorBanner error={list.error} onRetry={() => list.reload()} />
        </div>
      )}
      {(list.data ?? []).length === 0 ? (
        <p className="px-4 py-8 text-center text-ink-3">{list.loading ? '加载中…' : '没有预授权链接'}</p>
      ) : (
        <table className="tbl">
          <thead>
            <tr>
              <th>名称</th>
              <th>权限</th>
              <th>对象</th>
              <th>到期</th>
              <th className="w-px" />
            </tr>
          </thead>
          <tbody>
            {(list.data ?? []).map((p) => {
              const expired = new Date(p.time_expires).getTime() < now
              return (
                <tr key={p.id}>
                  <td>{p.name}</td>
                  <td>{PAR_TYPES[p.access_type] ?? p.access_type}</td>
                  <td className="mono max-w-[240px] truncate text-[12px]">{p.object_name ?? '整个存储桶'}</td>
                  <td className={expired ? 'text-ink-3' : ''}>
                    {fmtTime(p.time_expires)} {expired && <Badge>已过期</Badge>}
                  </td>
                  <td className="text-right">
                    <button className="btn btn-sm btn-ghost text-bad" onClick={() => setDel(p)}>
                      <Trash2 />
                    </button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      )}
      <ParDialog accountId={accountId} region={region} bucket={bucket} objectName={null} bucketLevel={create} onClose={() => setCreate(false)} onCreated={() => list.reload(true)} />
      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title="删除预授权链接"
        description={del?.name}
        confirmLabel="删除"
        onClose={() => setDel(null)}
        onConfirm={() =>
          del &&
          api2
            .deletePar(accountId, bucket, region, del.id)
            .then(() => (toast('链接已失效'), setDel(null), list.reload(true)))
            .catch((e) => toast(errMsg(e), { isErr: true }))
        }
      >
        <p className="text-ink-2">使用这个链接的人将立刻无法访问。</p>
      </ConfirmDialog>
    </Section>
  )
}

function Lifecycle({ accountId, region, bucket }: { accountId: string; region: string; bucket: string }) {
  const toast = useToast()
  const lc = useAsync(() => api2.getLifecycle(accountId, bucket, region), [accountId, bucket, region])
  const [rules, setRules] = useState<LifecycleRule[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (lc.data) setRules(lc.data.items ?? [])
  }, [lc.data])
  const dirty = JSON.stringify(rules) !== JSON.stringify(lc.data?.items ?? [])
  const set = (i: number, p: Partial<LifecycleRule>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...p } : r)))

  return (
    <Section
      title="生命周期规则"
      actions={
        <>
          <button
            className="btn btn-sm"
            onClick={() =>
              setRules([...rules, { name: `rule-${rules.length + 1}`, action: 'DELETE', timeAmount: 30, timeUnit: 'DAYS', isEnabled: true, target: 'objects', objectNameFilter: null }])
            }
          >
            <Plus /> 添加规则
          </button>
          <button
            className="btn btn-sm btn-primary"
            disabled={busy || !dirty}
            onClick={async () => {
              setBusy(true)
              try {
                await api2.putLifecycle(accountId, bucket, region, rules)
                toast('生命周期规则已保存')
                lc.reload(true)
              } catch (e) {
                toast(errMsg(e), { isErr: true })
              } finally {
                setBusy(false)
              }
            }}
          >
            保存
          </button>
        </>
      }
    >
      <p className="mb-3 text-[12px] text-ink-3">按对象的修改时间自动删除或转入归档，例如「backup/ 目录下超过 30 天的文件自动删除」。首次使用需要租户里有允许对象存储服务管理对象的策略，缺少时保存会提示具体需要添加的语句。</p>
      {lc.error && <ErrorBanner error={lc.error} onRetry={() => lc.reload()} />}
      {rules.length === 0 ? (
        <p className="py-6 text-center text-ink-3">{lc.loading ? '加载中…' : '没有规则'}</p>
      ) : (
        <div className="space-y-2">
          {rules.map((r, i) => (
            <div key={i} className="grid grid-cols-1 items-end gap-2 rounded-lg border border-line p-3 sm:grid-cols-[1fr_1fr_140px_110px_auto_auto]">
              <Field label="名称">
                <input className="input" value={r.name} onChange={(e) => set(i, { name: e.target.value })} />
              </Field>
              <Field label="目录前缀（留空 = 全部）">
                <input
                  className="input mono"
                  value={r.objectNameFilter?.inclusionPrefixes?.join(',') ?? ''}
                  onChange={(e) => {
                    const v = e.target.value.split(',').map((x) => x.trim()).filter(Boolean)
                    set(i, { objectNameFilter: v.length ? { inclusionPrefixes: v } : null })
                  }}
                  placeholder="backup/"
                />
              </Field>
              <Field label="动作">
                <Select className="select" value={r.action} onChange={(e) => set(i, { action: e.target.value as LifecycleRule['action'] })}>
                  <option value="DELETE">删除</option>
                  <option value="ARCHIVE">转入归档</option>
                  <option value="INFREQUENT_ACCESS">转入低频</option>
                </Select>
              </Field>
              <Field label="超过（天）">
                <input type="number" className="input" min={1} value={r.timeAmount} onChange={(e) => set(i, { timeAmount: Number(e.target.value), timeUnit: 'DAYS' })} />
              </Field>
              <label className="flex h-8 items-center gap-1.5 text-[13px]">
                <input type="checkbox" checked={r.isEnabled} onChange={(e) => set(i, { isEnabled: e.target.checked })} /> 启用
              </label>
              <button className="btn btn-sm btn-ghost text-bad" onClick={() => setRules(rules.filter((_, j) => j !== i))}>
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
      )}
    </Section>
  )
}
