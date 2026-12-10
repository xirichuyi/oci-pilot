import { useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, Rocket } from 'lucide-react'
import { api, ImageInfo } from '../../api'
import { api2 } from '../../api2'
import { useApp } from '../../app/store'
import { shortAd } from '../../lib/format'
import { errMsg } from '../../lib/hooks'
import { navigate } from '../../lib/router'
import { Field } from '../../ui/bits'
import { Drawer } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { Select } from '../../ui/Select'

const SHAPES = [
  { id: 'VM.Standard.A1.Flex', label: 'Ampere A1（ARM）', flex: true, free: true, maxC: 4, memPerC: 6 },
  { id: 'VM.Standard.E2.1.Micro', label: 'AMD E2.1 Micro', flex: false, free: true, maxC: 1, memPerC: 1 },
  { id: 'VM.Standard.E4.Flex', label: 'AMD E4 Flex', flex: true, free: false, maxC: 64, memPerC: 16 },
  { id: 'VM.Standard.E5.Flex', label: 'AMD E5 Flex', flex: true, free: false, maxC: 94, memPerC: 16 },
  { id: 'VM.Standard3.Flex', label: 'Intel Standard3 Flex', flex: true, free: false, maxC: 32, memPerC: 16 },
]

function useLoad<T>(fn: () => Promise<T>, deps: unknown[], enabled: boolean) {
  const [data, setData] = useState<T | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!enabled) return
    let live = true
    setData(null)
    setError('')
    fn()
      .then((d) => live && setData(d))
      .catch((e) => live && setError(errMsg(e)))
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, enabled])
  return { data, error }
}

const CUSTOM = '__custom__'

export function CreateInstanceDrawer({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const app = useApp()
  const toast = useToast()
  const [acc, setAcc] = useState('')
  const [region, setRegion] = useState('')
  const [ad, setAd] = useState('')
  const [shape, setShape] = useState(SHAPES[0].id)
  const [ocpus, setOcpus] = useState(1)
  const [mem, setMem] = useState(6)
  const [os, setOs] = useState('')
  const [imageId, setImageId] = useState('')
  const [subnet, setSubnet] = useState('')
  const [disk, setDisk] = useState(50)
  const [vpus, setVpus] = useState(10)
  const [name, setName] = useState('')
  const [ssh, setSsh] = useState('')
  const [cloudInit, setCloudInit] = useState('')
  const [publicIp, setPublicIp] = useState(true)
  const [advanced, setAdvanced] = useState(false)
  const [busy, setBusy] = useState(false)
  const [capacityErr, setCapacityErr] = useState('')

  const accountId = acc || ((app.scope !== 'ALL' && app.scopedIds[0]) || app.accounts[0]?.id || '')
  const account = app.accounts.find((a) => a.id === accountId)
  const regionOpts = account?.subscribed_regions?.length ? account.subscribed_regions : account ? [account.region] : []
  const reg = regionOpts.includes(region) ? region : regionOpts[0] ?? ''
  const spec = SHAPES.find((s) => s.id === shape)!

  const ads = useLoad(() => api.listAds(accountId, reg), [accountId, reg], open && Boolean(accountId && reg))
  const oses = useLoad(() => api.listOs(accountId, shape, reg), [accountId, reg, shape], open && Boolean(accountId && reg))
  const customs = useLoad(() => api2.listImages(accountId, reg), [accountId, reg], open && Boolean(accountId && reg))
  const customAvail = (customs.data ?? []).filter((i) => i.lifecycle_state === 'AVAILABLE')
  const images = useLoad<ImageInfo[]>(
    () =>
      os === CUSTOM
        ? Promise.resolve(customAvail.map((i) => ({ id: i.id, display_name: `${i.display_name}（${i.operating_system} ${i.operating_system_version}）` }) as ImageInfo))
        : api.listImages(accountId, shape, reg, os),
    [accountId, reg, shape, os, customs.data],
    open && Boolean(accountId && reg && os),
  )
  const subnets = useLoad(() => api.listSubnets(accountId, reg), [accountId, reg], open && Boolean(accountId && reg))

  useEffect(() => {
    if (ads.data && !ads.data.includes(ad)) setAd(ads.data[0] ?? '')
  }, [ads.data, ad])
  useEffect(() => {
    if (oses.data && !oses.data.includes(os) && os !== CUSTOM) setOs(oses.data.find((o) => o === 'Canonical Ubuntu') ?? oses.data[0] ?? '')
  }, [oses.data, os])
  useEffect(() => {
    if (images.data) setImageId(images.data.find((i) => !i.display_name.includes('Minimal'))?.id ?? images.data[0]?.id ?? '')
  }, [images.data])
  useEffect(() => {
    if (subnets.data && !subnets.data.some((s) => s.id === subnet)) setSubnet(subnets.data.find((s) => !s.prohibit_public_ip)?.id ?? subnets.data[0]?.id ?? '')
  }, [subnets.data, subnet])
  useEffect(() => {
    if (!spec.flex) {
      setOcpus(1)
      setMem(1)
    } else if (ocpus > spec.maxC) setOcpus(spec.maxC)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shape])
  useEffect(() => {
    if (open) setCapacityErr('')
  }, [open])

  const autoName = useMemo(() => `${shape.includes('A1') ? 'arm' : 'amd'}-${ocpus}c${mem}g-${new Date().toISOString().slice(5, 10).replace('-', '')}`, [shape, ocpus, mem])

  const submit = async () => {
    if (!ad || !imageId) return toast('可用域或镜像还没加载好', { isErr: true })
    setBusy(true)
    setCapacityErr('')
    try {
      const r = await api.createInstance(accountId, reg, {
        display_name: name.trim() || autoName,
        availability_domain: ad,
        shape,
        ocpus: spec.flex ? ocpus : undefined,
        memory_in_gbs: spec.flex ? mem : undefined,
        image_id: imageId,
        subnet_id: subnet || undefined,
        boot_volume_gb: disk,
        boot_volume_vpus_per_gb: vpus,
        ssh_public_key: ssh.trim() || undefined,
        cloud_init_script: cloudInit.trim() || undefined,
        assign_public_ip: publicIp,
      })
      toast(`已提交创建「${r.displayName}」，几分钟后进入运行状态`)
      onCreated()
      onClose()
    } catch (e) {
      const msg = errMsg(e)
      if (/capacity|资源不足/i.test(msg)) setCapacityErr(msg)
      else toast(msg, { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const noSubnet = subnets.data && subnets.data.length === 0
  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={640}
      title="创建实例"
      description="立即尝试创建一次。热门规格（如 ARM）经常没货，没货时可以一键转为后台抢机任务。"
      footer={
        <>
          <span className="mr-auto text-[12px] text-ink-3">
            {reg} · {shortAd(ad || '—')} · {spec.flex ? `${ocpus}C/${mem}G` : '1C/1G'} · {disk}GB
          </span>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={busy || !imageId || !ad || Boolean(noSubnet)}>
            <Plus /> {busy ? '创建中…' : '创建'}
          </button>
        </>
      }
    >
      <div className="space-y-6">
        {capacityErr && (
          <div className="rounded-lg border border-warn/30 bg-warn-soft p-3 text-[13px]">
            <p className="text-warn">{capacityErr}</p>
            <button
              className="btn btn-sm btn-primary mt-2"
              onClick={() => {
                onClose()
                navigate(`/compute/grabber?create=1&accounts=${encodeURIComponent(accountId)}`)
              }}
            >
              <Rocket /> 转为抢机任务
            </button>
          </div>
        )}

        <section>
          <h3 className="mb-2 text-[13px] font-semibold">1. 位置</h3>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label="账号">
              <Select className="select" value={accountId} onChange={(e) => (setAcc(e.target.value), setRegion(''))}>
                {app.accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.tenancy_name || a.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="区域">
              <Select className="select" value={reg} onChange={(e) => setRegion(e.target.value)}>
                {regionOpts.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </Select>
            </Field>
            <Field label="可用域">
              <Select className="select" value={ad} onChange={(e) => setAd(e.target.value)} disabled={!ads.data}>
                {(ads.data ?? []).map((a) => (
                  <option key={a} value={a}>
                    {shortAd(a)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {ads.error && <p className="mt-1 text-[12px] text-bad">{ads.error}</p>}
        </section>

        <section>
          <h3 className="mb-2 text-[13px] font-semibold">2. 规格</h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {SHAPES.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setShape(s.id)}
                className={`flex items-center justify-between rounded-lg border px-3 py-2 text-left ${shape === s.id ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'}`}
              >
                <span>
                  <span className="block text-[13px] font-semibold">{s.label}</span>
                  <span className="mono block text-[11px] text-ink-3">{s.id}</span>
                </span>
                {s.free ? <span className="badge badge-good">免费可用</span> : account?.account_type === 'FREE' ? <span className="badge">需付费账号</span> : null}
              </button>
            ))}
          </div>
          {spec.flex && (
            <div className="mt-3 grid grid-cols-2 gap-3">
              <Field label={`OCPU：${ocpus}`}>
                <input
                  type="range"
                  min={1}
                  max={spec.maxC}
                  value={ocpus}
                  onChange={(e) => {
                    const c = Number(e.target.value)
                    setOcpus(c)
                    setMem(c * spec.memPerC)
                  }}
                  className="w-full"
                />
              </Field>
              <Field label="内存 (GB)">
                <input type="number" className="input" min={1} value={mem} onChange={(e) => setMem(Number(e.target.value))} />
              </Field>
            </div>
          )}
        </section>

        <section>
          <h3 className="mb-2 text-[13px] font-semibold">3. 镜像与磁盘</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="操作系统">
              <Select className="select" value={os} onChange={(e) => setOs(e.target.value)} disabled={!oses.data}>
                {(oses.data ?? []).map((o) => (
                  <option key={o}>{o}</option>
                ))}
                {customAvail.length > 0 && <option value={CUSTOM}>我的自定义镜像（{customAvail.length}）</option>}
              </Select>
            </Field>
            <Field label="镜像版本">
              <Select className="select" value={imageId} onChange={(e) => setImageId(e.target.value)} disabled={!images.data}>
                {(images.data ?? []).map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.display_name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="引导卷 (GB)" hint="全部引导卷合计 200 GB 内免费">
              <input type="number" className="input" min={47} max={32768} value={disk} onChange={(e) => setDisk(Number(e.target.value))} />
            </Field>
            <Field label="磁盘性能（VPU/GB）" hint="10 = 均衡，免费；更高需付费">
              <Select className="select" value={vpus} onChange={(e) => setVpus(Number(e.target.value))}>
                <option value={10}>10 · 均衡</option>
                <option value={20}>20 · 高性能</option>
                <option value={30}>30 · 超高性能</option>
              </Select>
            </Field>
          </div>
          {oses.error && <p className="mt-1 text-[12px] text-bad">{oses.error}</p>}
          <p className="mt-2 text-[12px] text-ink-3">需要 Debian、Windows 等其他系统时，可以先用 Ubuntu 创建，再到实例「重装系统」或自行 DD。</p>
        </section>

        <section>
          <h3 className="mb-2 text-[13px] font-semibold">4. 网络与登录</h3>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="子网">
              <Select className="select" value={subnet} onChange={(e) => setSubnet(e.target.value)} disabled={!subnets.data}>
                {(subnets.data ?? []).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.display_name} · {s.cidr_block}
                    {s.prohibit_public_ip ? '（私有）' : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="实例名称">
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder={autoName} />
            </Field>
          </div>
          {noSubnet && <p className="mt-2 text-[12px] text-warn">该区域还没有子网，请先到「网络 › 安全列表」点击「初始化网络」。</p>}
          <label className="mt-3 flex items-center gap-2 text-[13px]">
            <input type="checkbox" checked={publicIp} onChange={(e) => setPublicIp(e.target.checked)} /> 分配公网 IPv4
          </label>
          <button type="button" className="mt-4 inline-flex items-center gap-1 text-[13px] font-medium text-ink-2 hover:text-ink" onClick={() => setAdvanced((v) => !v)}>
            {advanced ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
            SSH 公钥与初始化脚本
          </button>
          {advanced && (
            <div className="mt-3 space-y-3">
              <Field label="SSH 公钥" hint={account?.default_ssh_pub_key ? '留空则使用账号的默认公钥' : '账号没有默认公钥，建议填写'}>
                <textarea rows={3} className="textarea mono" value={ssh} onChange={(e) => setSsh(e.target.value)} placeholder="ssh-ed25519 AAAA…" />
              </Field>
              <Field label="Cloud-init 脚本" hint="首次开机时执行，例如开启 root 密码登录、安装软件">
                <textarea rows={5} className="textarea mono" value={cloudInit} onChange={(e) => setCloudInit(e.target.value)} placeholder={'#!/bin/bash\n…'} />
              </Field>
            </div>
          )}
        </section>
      </div>
    </Drawer>
  )
}
