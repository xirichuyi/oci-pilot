import { useState } from 'react'
import { Globe, Plus, RefreshCw, Shield, Trash2 } from 'lucide-react'
import { FleetInstance } from '../../api'
import { api2, NsgInfo, VnicDetail } from '../../api2'
import { copyText, errMsg, useAsync } from '../../lib/hooks'
import { href } from '../../lib/router'
import { Badge, Copyable, ErrorBanner, Field, Section } from '../../ui/bits'
import { ConfirmDialog, Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'

export function VnicTab({ inst }: { inst: FleetInstance }) {
  const toast = useToast()
  const v = useAsync(() => api2.listVnics(inst.account_id, inst.id, inst.region), [inst.id])
  const nsgs = useAsync(() => api2.listNsgs(inst.account_id, inst.region), [inst.account_id, inst.region])
  const [add, setAdd] = useState<VnicDetail | null>(null)
  const [ip, setIp] = useState('')
  const [withPub, setWithPub] = useState(true)
  const [nsgFor, setNsgFor] = useState<VnicDetail | null>(null)
  const [nsgSel, setNsgSel] = useState<string[]>([])
  const [confirm, setConfirm] = useState<{ title: string; body: string; run: () => Promise<unknown> } | null>(null)
  const [busy, setBusy] = useState(false)

  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true)
    try {
      await fn()
      toast(ok)
      v.reload(true)
      return true
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      return false
    } finally {
      setBusy(false)
    }
  }
  const nsgName = (id: string) => (nsgs.data ?? []).find((n: NsgInfo) => n.id === id)?.display_name ?? id.slice(-8)
  const secondary = (v.data ?? []).flatMap((n) => n.private_ips.filter((p) => !p.is_primary))

  return (
    <div className="space-y-4">
      {v.error && <ErrorBanner error={v.error} onRetry={() => v.reload()} />}
      {v.loading && !v.data && <div className="h-40 animate-pulse rounded-lg bg-surface-3" />}
      {(v.data ?? []).map((n) => (
        <Section
          key={n.id}
          title={
            <span className="flex items-center gap-2">
              {n.display_name || 'VNIC'} {n.is_primary && <Badge tone="info">主网卡</Badge>}
              <span className="mono text-[12px] font-normal text-ink-3">{n.subnet_cidr}</span>
            </span>
          }
          actions={
            <button className="btn btn-sm" onClick={() => v.reload()}>
              <RefreshCw className={v.loading ? 'animate-spin' : ''} />
            </button>
          }
          pad={false}
        >
          <table className="tbl">
            <thead>
              <tr>
                <th>私网 IP</th>
                <th>公网 IP</th>
                <th>类型</th>
                <th className="w-px" />
              </tr>
            </thead>
            <tbody>
              {n.private_ips.map((p) => (
                <tr key={p.id}>
                  <td>
                    <span className="mono">{p.ip_address}</span> {p.is_primary ? <Badge>主</Badge> : <Badge tone="info">辅助</Badge>}
                  </td>
                  <td>{p.public_ip ? <Copyable value={p.public_ip} label="IP" /> : <span className="text-ink-3">无</span>}</td>
                  <td className="text-ink-2">{p.public_lifetime === 'RESERVED' ? '保留' : p.public_lifetime === 'EPHEMERAL' ? '临时' : '—'}</td>
                  <td className="text-right">
                    {!p.is_primary && (
                      <span className="inline-flex gap-1">
                        {p.public_lifetime !== 'RESERVED' && (
                          <button
                            className="btn btn-sm"
                            disabled={busy}
                            onClick={() => run(() => api2.setPublic(inst.account_id, p.id, inst.region, !p.public_ip), p.public_ip ? '已移除公网 IP' : '已分配公网 IP')}
                          >
                            {p.public_ip ? '移除公网' : '分配公网'}
                          </button>
                        )}
                        <button
                          className="btn btn-sm btn-danger-ghost"
                          disabled={busy}
                          onClick={() =>
                            setConfirm({
                              title: `删除辅助 IP ${p.ip_address}`,
                              body: '挂在它上面的临时公网 IP 会一起释放。',
                              run: () => api2.deletePrivateIp(inst.account_id, p.id, inst.region),
                            })
                          }
                        >
                          <Trash2 />
                        </button>
                      </span>
                    )}
                  </td>
                </tr>
              ))}
              {n.ipv6s.map((x) => (
                <tr key={x.id}>
                  <td colSpan={2}>
                    <Copyable value={x.ip_address} label="IPv6" />
                  </td>
                  <td className="text-ink-2">IPv6</td>
                  <td className="text-right">
                    <button
                      className="btn btn-sm btn-danger-ghost"
                      disabled={busy}
                      onClick={() => setConfirm({ title: `删除 IPv6 ${x.ip_address}`, body: '实例内对应的地址会失效。', run: () => api2.deleteIpv6(inst.account_id, x.id, inst.region) })}
                    >
                      <Trash2 />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="flex flex-wrap items-center gap-2 border-t border-line px-4 py-3">
            <button className="btn btn-sm" onClick={() => (setAdd(n), setIp(''), setWithPub(true))} disabled={busy}>
              <Plus /> 添加辅助 IP
            </button>
            {n.subnet_has_ipv6 ? (
              <button className="btn btn-sm" disabled={busy} onClick={() => run(() => api2.addIpv6(inst.account_id, n.id, inst.region), '已添加 IPv6 地址')}>
                <Globe /> 再加一个 IPv6
              </button>
            ) : (
              <span className="text-[12px] text-ink-3">子网未开通 IPv6，可在「…」菜单里一键开通。</span>
            )}
            <span className="ml-auto flex flex-wrap items-center gap-1.5 text-[12px]">
              <Shield className="h-3.5 w-3.5 text-ink-3" />
              {n.nsg_ids.length ? n.nsg_ids.map((id) => <Badge key={id}>{nsgName(id)}</Badge>) : <span className="text-ink-3">未关联网络安全组</span>}
              <button className="link" onClick={() => (setNsgFor(n), setNsgSel(n.nsg_ids))}>
                修改
              </button>
            </span>
          </div>
        </Section>
      ))}

      {secondary.length > 0 && (
        <Section title="让系统识别辅助 IP">
          <p className="mb-2 text-[13px] text-ink-2">Ubuntu / Debian 镜像不会自动配置辅助私网 IP，需要在实例内执行（重启后失效，持久化请写入 netplan）：</p>
          <pre className="mono overflow-x-auto rounded-md bg-surface-2 p-3 text-[12px]">
            {secondary.map((p) => `sudo ip addr add ${p.ip_address}/${(v.data?.[0]?.subnet_cidr ?? '/24').split('/')[1]} dev $(ip -o -4 route show to default | awk '{print $5}')`).join('\n')}
          </pre>
          <button
            className="btn btn-sm mt-2"
            onClick={() =>
              copyText(secondary.map((p) => `sudo ip addr add ${p.ip_address}/${(v.data?.[0]?.subnet_cidr ?? '/24').split('/')[1]} dev $(ip -o -4 route show to default | awk '{print $5}')`).join('\n')).then(() =>
                toast('已复制'),
              )
            }
          >
            复制命令
          </button>
        </Section>
      )}

      <Dialog
        open={Boolean(add)}
        title="添加辅助私网 IP"
        onClose={() => setAdd(null)}
        footer={
          <>
            <button className="btn" onClick={() => setAdd(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                if (!add) return
                if (await run(() => api2.addPrivateIp(inst.account_id, add.id, inst.region, { ip_address: ip.trim() || undefined, with_public: withPub }), '已添加辅助 IP')) setAdd(null)
              }}
            >
              添加
            </button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label="私网 IP（可选）" hint={`留空自动分配，需在子网 ${add?.subnet_cidr ?? ''} 内`}>
            <input className="input mono" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="自动分配" />
          </Field>
          <label className="flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={withPub} onChange={(e) => setWithPub(e.target.checked)} /> 同时分配一个临时公网 IP
          </label>
          <p className="text-[12px] text-ink-3">一块网卡最多 32 个辅助 IP。添加后需要在系统里配置该地址才能使用（页面下方有命令）。</p>
        </div>
      </Dialog>

      <Dialog
        open={Boolean(nsgFor)}
        title="关联网络安全组"
        onClose={() => setNsgFor(null)}
        footer={
          <>
            <button className="btn" onClick={() => setNsgFor(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy}
              onClick={async () => {
                if (!nsgFor) return
                if (await run(() => api2.setVnicNsgs(inst.account_id, nsgFor.id, inst.region, nsgSel), '已更新网络安全组')) setNsgFor(null)
              }}
            >
              保存
            </button>
          </>
        }
      >
        {(nsgs.data ?? []).length === 0 ? (
          <p className="text-ink-3">
            这个区域还没有网络安全组，先到{' '}
            <a className="link" href={href('/network/nsgs')}>
              网络安全组
            </a>{' '}
            创建。
          </p>
        ) : (
          <div className="space-y-1.5">
            {(nsgs.data ?? []).map((n) => (
              <label key={n.id} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-[13px]">
                <input type="checkbox" checked={nsgSel.includes(n.id)} onChange={() => setNsgSel(nsgSel.includes(n.id) ? nsgSel.filter((x) => x !== n.id) : [...nsgSel, n.id])} />
                <span className="flex-1">{n.display_name}</span>
                <span className="text-[12px] text-ink-3">
                  入 {n.ingress_rules.length} · 出 {n.egress_rules.length}
                </span>
              </label>
            ))}
            <p className="pt-1 text-[12px] text-ink-3">网络安全组与子网的安全列表叠加生效：任一放行即可通过。</p>
          </div>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(confirm)}
        tone="danger"
        title={confirm?.title ?? ''}
        confirmLabel="删除"
        busy={busy}
        onClose={() => setConfirm(null)}
        onConfirm={async () => {
          if (confirm && (await run(confirm.run, '已删除'))) setConfirm(null)
        }}
      >
        <p className="text-ink-2">{confirm?.body}</p>
      </ConfirmDialog>
    </div>
  )
}
