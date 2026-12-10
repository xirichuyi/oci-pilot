import { useEffect, useState } from 'react'
import { CalendarClock } from 'lucide-react'
import { api2, SnapshotPolicy } from '../../api2'
import { errMsg } from '../../lib/hooks'
import { Field } from '../../ui/bits'
import { Dialog } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { Select } from '../../ui/Select'

export type SnapshotTarget = { account_id: string; region: string; volume_kind: 'boot' | 'block'; volume_id: string; volume_name: string }

const FREQ = [
  [6, '每 6 小时'],
  [12, '每 12 小时'],
  [24, '每天'],
  [72, '每 3 天'],
  [168, '每周'],
] as const

/** Create (target) or edit (policy) a scheduled snapshot policy. */
export function SnapshotPolicyDialog({
  target,
  policy,
  onClose,
  onSaved,
}: {
  target?: SnapshotTarget | null
  policy?: SnapshotPolicy | null
  onClose: () => void
  onSaved?: () => void
}) {
  const toast = useToast()
  const open = Boolean(target || policy)
  const [every, setEvery] = useState(24)
  const [hour, setHour] = useState<number | null>(3)
  const [keep, setKeep] = useState(3)
  const [enabled, setEnabled] = useState(true)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!open) return
    setEvery(policy?.every_hours ?? 24)
    setHour(policy ? policy.at_hour ?? null : 3)
    setKeep(policy?.keep ?? 3)
    setEnabled(policy?.enabled ?? true)
  }, [open, policy])

  const save = async () => {
    setBusy(true)
    try {
      const at_hour = every >= 24 ? hour : null
      if (policy?.id) await api2.updateSnapshotPolicy(policy.id, { ...policy, every_hours: every, at_hour, keep, enabled })
      else if (target) await api2.createSnapshotPolicy({ ...target, every_hours: every, at_hour, keep, enabled })
      toast(policy ? '策略已更新' : '定时快照已开启，可在「存储 › 备份」查看')
      onSaved?.()
      onClose()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const name = policy?.volume_name ?? target?.volume_name
  return (
    <Dialog
      open={open}
      title={policy ? '编辑定时快照' : '定时快照'}
      width={480}
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          <button className="btn btn-primary" onClick={save} disabled={busy}>
            <CalendarClock /> 保存
          </button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-[13px] text-ink-2">卷：{name}</p>
        <div className="grid grid-cols-2 gap-3">
          <Field label="频率">
            <Select className="select" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
              {FREQ.map(([h, l]) => (
                <option key={h} value={h}>
                  {l}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="执行时间（北京时间）">
            <Select className="select" value={hour ?? ''} disabled={every < 24} onChange={(e) => setHour(e.target.value === '' ? null : Number(e.target.value))}>
              <option value="">任意</option>
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>
                  {String(h).padStart(2, '0')}:00
                </option>
              ))}
            </Select>
          </Field>
          <Field label="保留最近几份" hint="超出的自动删除（只删本策略创建的）">
            <input type="number" className="input" min={1} max={50} value={keep} onChange={(e) => setKeep(Number(e.target.value))} />
          </Field>
          <Field label="状态">
            <label className="flex h-8 items-center gap-2 text-[13px]">
              <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> 启用
            </label>
          </Field>
        </div>
        <p className="rounded-md bg-warn-soft px-3 py-2 text-[12px] text-warn">
          Always Free 账号全部卷备份合计只有 5 份免费，超出按存储计费。多个卷都开定时快照时请把保留份数设小一些。
        </p>
      </div>
    </Dialog>
  )
}
