import { useState } from 'react'
import { CheckCircle2, Globe2, KeyRound, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react'
import { api2, DdnsRecord, DnsKind, DnsProvider } from '../../api2'
import { useApp } from '../../app/store'
import { fmtAgo } from '../../lib/format'
import { errMsg, useAsync } from '../../lib/hooks'
import { Badge, ErrorBanner, Field, PageHeader, Section } from '../../ui/bits'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { InstancePicker, useFleetInstances } from '../../ui/InstancePicker'
import { Select } from '../../ui/Select'

const KINDS: Record<DnsKind, { label: string; key: string; secret: string; hint: string }> = {
  cloudflare: { label: 'Cloudflare', key: '（不需要）', secret: 'API Token', hint: '在 Cloudflare 控制台创建 API Token，权限选「区域 · DNS · 编辑」。' },
  aliyun: { label: '阿里云 DNS', key: 'AccessKey ID', secret: 'AccessKey Secret', hint: '建议用 RAM 子账号，只授予 AliyunDNSFullAccess。' },
  dnspod: { label: 'DNSPod（腾讯云）', key: 'SecretId', secret: 'SecretKey', hint: '腾讯云 API 密钥，建议用子账号只授予 QcloudDNSPodFullAccess。' },
  namecheap: { label: 'Namecheap', key: '（不需要）', secret: 'Dynamic DNS 密码', hint: '在域名的 Advanced DNS 页开启 Dynamic DNS 后获得；只支持 A 记录，记录需先在 Namecheap 建好。' },
}
const EMPTY_P: DnsProvider = { kind: 'cloudflare', name: '', key_id: '', secret: '' }

export function DdnsPage() {
  const app = useApp()
  const toast = useToast()
  const provs = useAsync(() => api2.listDnsProviders(), [])
  const recs = useAsync(() => api2.listDdns(), [])
  const fleet = useFleetInstances()
  const [p, setP] = useState<DnsProvider | null>(null)
  const [r, setR] = useState<DdnsRecord | null>(null)
  const [verify, setVerify] = useState<DnsProvider | null>(null)
  const [zone, setZone] = useState('')
  const [verifyRes, setVerifyRes] = useState('')
  const [del, setDel] = useState<{ title: string; run: () => Promise<unknown> } | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true)
    try {
      const v = await fn()
      if (ok) toast(ok)
      provs.reload(true)
      recs.reload(true)
      return v ?? true
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      return false
    } finally {
      setBusy(false)
    }
  }
  const provName = (id: string) => provs.data?.find((x) => x.id === id)?.name ?? '（已删除）'
  const kindOf = (id: string) => provs.data?.find((x) => x.id === id)?.kind

  return (
    <>
      <PageHeader
        icon={Globe2}
        title="动态域名"
        description="实例公网 IP 变化（换 IP、重建、刷 IP 命中）后自动更新 DNS 记录。面板每 5 分钟核对一次，换 IP 后立即同步。"
        actions={
          <button className="btn" onClick={() => (provs.reload(), recs.reload())} disabled={recs.loading}>
            <RefreshCw className={recs.loading ? 'animate-spin' : ''} /> 刷新
          </button>
        }
      />
      {(provs.error || recs.error) && <ErrorBanner error={provs.error ?? recs.error ?? ""} />}

      <Section
        title="域名记录"
        pad={false}
        actions={
          <button
            className="btn btn-sm btn-primary"
            disabled={!provs.data?.length}
            title={provs.data?.length ? '' : '先添加 DNS 服务商'}
            onClick={() =>
              setR({ provider_id: provs.data?.[0]?.id ?? '', account_id: '', region: '', instance_id: '', instance_name: '', fqdn: '', zone: '', record_type: 'A', proxied: false, enabled: true })
            }
          >
            <Plus /> 添加记录
          </button>
        }
      >
        {(recs.data ?? []).length === 0 ? (
          <p className="px-4 py-8 text-center text-ink-3">{provs.data?.length ? '还没有记录。' : '先在下方添加一个 DNS 服务商，再添加记录。'}</p>
        ) : (
          <table className="tbl">
            <thead>
              <tr>
                <th>域名</th>
                <th>实例</th>
                <th>当前解析</th>
                <th>上次同步</th>
                <th className="w-px" />
              </tr>
            </thead>
            <tbody>
              {(recs.data ?? []).map((x) => (
                <tr key={x.id}>
                  <td>
                    <span className="mono font-medium">{x.fqdn}</span> <Badge>{x.record_type}</Badge> {!x.enabled && <Badge>暂停</Badge>}
                    {x.proxied && <Badge tone="info">代理</Badge>}
                    <span className="block text-[12px] text-ink-3">{provName(x.provider_id)}</span>
                  </td>
                  <td>
                    {x.instance_name}
                    <span className="block text-[12px] text-ink-3">
                      {app.accountName(x.account_id)} · {x.region}
                    </span>
                  </td>
                  <td className="mono">{x.last_ip ?? '—'}</td>
                  <td className="max-w-[280px]">
                    {x.last_sync_at ? <span className="text-ink-2">{fmtAgo(x.last_sync_at)}</span> : <span className="text-ink-3">尚未同步</span>}
                    {x.last_result && (
                      <span className={`block truncate text-[12px] ${x.last_result.startsWith('失败') ? 'text-bad' : 'text-ink-3'}`} title={x.last_result}>
                        {x.last_result}
                      </span>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <button className="btn btn-sm" disabled={busy} onClick={() => run(() => api2.syncDdns(x.id!), '已同步')}>
                      立即同步
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => setR(x)}>
                      <Pencil />
                    </button>
                    <button className="btn btn-sm btn-ghost text-bad" onClick={() => setDel({ title: `删除记录 ${x.fqdn}`, run: () => api2.deleteDdns(x.id!) })}>
                      <Trash2 />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <div className="h-4" />
      <Section
        title="DNS 服务商"
        pad={false}
        actions={
          <button className="btn btn-sm" onClick={() => setP({ ...EMPTY_P })}>
            <KeyRound /> 添加服务商
          </button>
        }
      >
        {(provs.data ?? []).length === 0 ? (
          <p className="px-4 py-8 text-center text-ink-3">支持 Cloudflare、阿里云、DNSPod、Namecheap。密钥加密保存在面板本地。</p>
        ) : (
          <table className="tbl">
            <tbody>
              {(provs.data ?? []).map((x) => (
                <tr key={x.id}>
                  <td className="font-medium">{x.name}</td>
                  <td className="text-ink-2">{KINDS[x.kind]?.label ?? x.kind}</td>
                  <td className="mono text-[12px] text-ink-3">{x.key_id ? `${x.key_id.slice(0, 6)}…` : ''}</td>
                  <td className="whitespace-nowrap text-right">
                    <button className="btn btn-sm" onClick={() => (setVerify(x), setZone(''), setVerifyRes(''))}>
                      <CheckCircle2 /> 测试
                    </button>
                    <button className="btn btn-sm btn-ghost" onClick={() => setP(x)}>
                      <Pencil />
                    </button>
                    <button className="btn btn-sm btn-ghost text-bad" onClick={() => setDel({ title: `删除服务商 ${x.name}`, run: () => api2.deleteDnsProvider(x.id!) })}>
                      <Trash2 />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Section>

      <Dialog
        open={Boolean(p)}
        title={p?.id ? '编辑 DNS 服务商' : '添加 DNS 服务商'}
        width={520}
        onClose={() => setP(null)}
        footer={
          <>
            <button className="btn" onClick={() => setP(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !p?.name.trim() || !p?.secret}
              onClick={async () => {
                if (!p) return
                if (await run(() => (p.id ? api2.updateDnsProvider(p.id, p) : api2.createDnsProvider(p)), '已保存')) setP(null)
              }}
            >
              保存
            </button>
          </>
        }
      >
        {p && (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <Field label="类型">
                <Select className="select" value={p.kind} disabled={Boolean(p.id)} onChange={(e) => setP({ ...p, kind: e.target.value as DnsKind })}>
                  {Object.entries(KINDS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v.label}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="名称">
                <input className="input" value={p.name} onChange={(e) => setP({ ...p, name: e.target.value })} placeholder="例如 我的 CF" />
              </Field>
            </div>
            {(p.kind === 'aliyun' || p.kind === 'dnspod') && (
              <Field label={KINDS[p.kind].key}>
                <input className="input mono" value={p.key_id} onChange={(e) => setP({ ...p, key_id: e.target.value })} autoComplete="off" />
              </Field>
            )}
            <Field label={KINDS[p.kind].secret} hint={p.id ? '不修改请保持 ***' : undefined}>
              <input className="input mono" type="password" value={p.secret} onChange={(e) => setP({ ...p, secret: e.target.value })} autoComplete="new-password" />
            </Field>
            <p className="text-[12px] text-ink-3">{KINDS[p.kind].hint}</p>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(r)}
        title={r?.id ? '编辑域名记录' : '添加域名记录'}
        width={560}
        onClose={() => setR(null)}
        footer={
          <>
            <button className="btn" onClick={() => setR(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !r?.instance_id || !r?.fqdn.trim() || !r?.zone.trim()}
              onClick={async () => {
                if (!r) return
                const body = { ...r, fqdn: r.fqdn.trim().replace(/\.$/, ''), zone: r.zone.trim().replace(/\.$/, '') }
                if (await run(() => (r.id ? api2.updateDdns(r.id, body) : api2.createDdns(body)), '已保存，正在同步')) setR(null)
              }}
            >
              保存
            </button>
          </>
        }
      >
        {r && (
          <div className="space-y-3">
            <Field label="实例">
              <InstancePicker
                list={fleet.data}
                value={r.instance_id}
                onChange={(i) => i && setR({ ...r, account_id: i.account_id, region: i.region, instance_id: i.id, instance_name: i.display_name })}
              />
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="DNS 服务商">
                <Select className="select" value={r.provider_id} onChange={(e) => setR({ ...r, provider_id: e.target.value })}>
                  {(provs.data ?? []).map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="记录类型">
                <Select className="select" value={r.record_type} onChange={(e) => setR({ ...r, record_type: e.target.value as 'A' | 'AAAA' })}>
                  <option value="A">A（IPv4）</option>
                  <option value="AAAA" disabled={kindOf(r.provider_id) === 'namecheap'}>
                    AAAA（IPv6）
                  </option>
                </Select>
              </Field>
              <Field label="完整域名">
                <input
                  className="input mono"
                  value={r.fqdn}
                  placeholder="vps.example.com"
                  onChange={(e) => {
                    const fqdn = e.target.value
                    const parts = fqdn.split('.').filter(Boolean)
                    setR({ ...r, fqdn, zone: !r.zone || r.zone === r.fqdn.split('.').slice(-2).join('.') ? parts.slice(-2).join('.') : r.zone })
                  }}
                />
              </Field>
              <Field label="根域名 (Zone)" hint="如 example.com；.co.uk 等请手动修改">
                <input className="input mono" value={r.zone} onChange={(e) => setR({ ...r, zone: e.target.value })} />
              </Field>
            </div>
            <div className="flex flex-wrap gap-4 text-[13px]">
              {kindOf(r.provider_id) === 'cloudflare' && (
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={r.proxied} onChange={(e) => setR({ ...r, proxied: e.target.checked })} /> 开启 Cloudflare 代理（橙色云朵）
                </label>
              )}
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={r.enabled} onChange={(e) => setR({ ...r, enabled: e.target.checked })} /> 启用
              </label>
            </div>
            <p className="text-[12px] text-ink-3">记录不存在时会自动创建，使用服务商默认 TTL。</p>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(verify)}
        title={`测试 ${verify?.name ?? ''}`}
        onClose={() => setVerify(null)}
        footer={
          <button
            className="btn btn-primary"
            disabled={busy || !zone.trim()}
            onClick={async () => {
              if (!verify) return
              const v = await run(() => api2.verifyDnsProvider(verify.id!, zone.trim()))
              if (v && typeof v === 'object') setVerifyRes((v as { result: string }).result)
            }}
          >
            测试
          </button>
        }
      >
        <Field label="根域名" hint="只读取该域名的信息，不会修改任何记录">
          <input className="input mono" value={zone} onChange={(e) => setZone(e.target.value)} placeholder="example.com" data-autofocus />
        </Field>
        {verifyRes && <p className="mt-3 rounded-md bg-surface-2 px-3 py-2 text-[13px]">{verifyRes}</p>}
      </Dialog>

      <ConfirmDialog
        open={Boolean(del)}
        tone="danger"
        title={del?.title ?? ''}
        confirmLabel="删除"
        busy={busy}
        onClose={() => setDel(null)}
        onConfirm={async () => del && (await run(del.run, '已删除')) && setDel(null)}
      >
        <p className="text-ink-2">已经存在的 DNS 记录不会被删除。</p>
      </ConfirmDialog>
    </>
  )
}
