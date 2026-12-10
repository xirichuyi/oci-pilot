import { useEffect, useState } from 'react'
import { HardDrive, Image, LifeBuoy } from 'lucide-react'
import { FleetInstance } from '../../api'
import { api2, BlockVolumeInfo } from '../../api2'
import { shortAd } from '../../lib/format'
import { errMsg } from '../../lib/hooks'
import { navigate } from '../../lib/router'
import { MenuItem } from '../../ui/Menu'
import { Field } from '../../ui/bits'
import { Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { useAccountInstances } from '../network/ReservedIpsPage'
import { Select } from '../../ui/Select'

/** Rescue mode, custom image, block volume attach. */
export function useExtraActions(onChanged: (silent?: boolean) => void) {
  const toast = useToast()
  const [rescue, setRescue] = useState<FleetInstance | null>(null)
  const [helper, setHelper] = useState('')
  const [image, setImage] = useState<FleetInstance | null>(null)
  const [imgName, setImgName] = useState('')
  const [attach, setAttach] = useState<FleetInstance | null>(null)
  const [vols, setVols] = useState<BlockVolumeInfo[] | null>(null)
  const [volId, setVolId] = useState('')
  const [busy, setBusy] = useState(false)

  const peers = useAccountInstances(rescue?.account_id ?? '', rescue?.region ?? '')
  const helpers = (peers ?? []).filter((i) => rescue && i.id !== rescue.id && i.availability_domain === rescue.availability_domain && i.lifecycle_state === 'RUNNING')

  useEffect(() => {
    if (!attach) return
    setVols(null)
    setVolId('')
    api2
      .listBlockVolumes(attach.account_id, attach.region)
      .then((v) => setVols(v.filter((x) => !x.attachment_id && x.lifecycle_state === 'AVAILABLE' && x.availability_domain === attach.availability_domain)))
      .catch((e) => (toast(errMsg(e), { isErr: true }), setVols([])))
  }, [attach, toast])

  const run = async (fn: () => Promise<unknown>, ok: string, close: () => void) => {
    setBusy(true)
    try {
      await fn()
      toast(ok)
      close()
      window.setTimeout(() => onChanged(true), 1500)
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const items = (inst: FleetInstance, b: boolean): MenuItem[] => [
    { label: '挂载块存储卷', icon: HardDrive, disabled: b, onSelect: () => setAttach(inst) },
    { label: '创建自定义镜像', icon: Image, disabled: b, onSelect: () => (setImage(inst), setImgName(`${inst.display_name}-${new Date().toISOString().slice(0, 10)}`)) },
    { label: '救援模式', icon: LifeBuoy, disabled: b, hint: '引导卷挂到另一台机器修复', onSelect: () => (setRescue(inst), setHelper('')) },
  ]

  const dialogs = (
    <>
      <Dialog
        open={Boolean(rescue)}
        title="救援模式"
        width={560}
        onClose={() => setRescue(null)}
        footer={
          <>
            <button className="btn" onClick={() => setRescue(null)}>
              取消
            </button>
            <button
              className="btn btn-danger"
              disabled={busy || !helper}
              onClick={() => {
                if (!rescue) return
                const h = helpers.find((x) => x.id === helper)
                run(
                  () =>
                    api2.startRescue({
                      account_id: rescue.account_id,
                      region: rescue.region,
                      mode: 'enter',
                      instance_id: rescue.id,
                      instance_name: rescue.display_name,
                      helper_id: helper,
                      helper_name: h?.display_name ?? '',
                    }),
                  '救援任务已开始，进度在「后台任务」里查看',
                  () => {
                    setRescue(null)
                    navigate('/compute/tasks?kind=RESCUE')
                  },
                )
              }}
            >
              <LifeBuoy /> 开始救援
            </button>
          </>
        }
      >
        {rescue && (
          <div className="space-y-3 text-[13px]">
            <p className="text-ink-2">
              用于系统起不来、SSH 被锁、防火墙误封等情况。面板会依次：关闭「{rescue.display_name}」→ 分离它的引导卷 → 作为数据盘挂到救援机上。你在救援机里挂载磁盘修复文件后，到「后台任务」点「结束救援」即可装回并开机。
            </p>
            <Field label={`救援机（必须与故障实例同在 ${shortAd(rescue.availability_domain)} 且正在运行）`}>
              <Select className="select" value={helper} onChange={(e) => setHelper(e.target.value)} disabled={!peers}>
                <option value="">{peers ? (helpers.length ? '选择救援机…' : '没有符合条件的实例') : '加载中…'}</option>
                {helpers.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.display_name} {i.public_ip ? `· ${i.public_ip}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
            <p className="rounded-md bg-warn-soft px-3 py-2 text-[12px] text-warn">救援期间故障实例保持关机。数据不会被修改，但请在救援机里操作完后先 umount 再结束救援。</p>
          </div>
        )}
      </Dialog>

      <Dialog
        open={Boolean(image)}
        title="创建自定义镜像"
        onClose={() => setImage(null)}
        footer={
          <>
            <button className="btn" onClick={() => setImage(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !imgName.trim()}
              onClick={() => image && run(() => api2.createImage(image.account_id, image.region, image.id, imgName.trim()), '镜像创建中，完成后可在「存储 › 自定义镜像」查看', () => setImage(null))}
            >
              创建
            </button>
          </>
        }
      >
        <Field label="镜像名称">
          <input className="input" value={imgName} onChange={(e) => setImgName(e.target.value)} data-autofocus />
        </Field>
        <p className="mt-3 text-[12px] text-ink-3">创建期间实例会被短暂停止并自动恢复（通常 5–20 分钟）。自定义镜像可在创建实例、重装系统时使用。</p>
      </Dialog>

      <Dialog
        open={Boolean(attach)}
        title="挂载块存储卷"
        onClose={() => setAttach(null)}
        footer={
          <>
            <button className="btn" onClick={() => setAttach(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || !volId}
              onClick={() => attach && run(() => api2.attachVolume(attach.account_id, volId, attach.region, attach.id), '已提交挂载，完成后在实例内执行 lsblk 查看新磁盘', () => setAttach(null))}
            >
              挂载
            </button>
          </>
        }
      >
        <Field label="可用的块存储卷（同可用域、未挂载）">
          <Select className="select" value={volId} onChange={(e) => setVolId(e.target.value)} disabled={!vols}>
            <option value="">{vols ? (vols.length ? '选择卷…' : '没有可挂载的卷') : '加载中…'}</option>
            {(vols ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.display_name} · {v.size_in_gbs} GB
              </option>
            ))}
          </Select>
        </Field>
        <button type="button" className="link mt-2 text-[12px]" onClick={() => (setAttach(null), navigate('/storage/block-volumes?create=1'))}>
          新建块存储卷
        </button>
      </Dialog>
    </>
  )

  return { items, dialogs }
}
