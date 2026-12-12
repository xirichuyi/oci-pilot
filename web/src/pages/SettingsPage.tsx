import { useEffect, useState } from 'react'
import { Bell, Lock, Monitor, Moon, Send, Settings, Sun } from 'lucide-react'
import { api, NotifyConfig, setPilotToken, SystemSettings } from '../api'
import { useApp } from '../app/store'
import { errMsg } from '../lib/hooks'
import { Badge, Field, PageHeader, Section } from '../ui/bits'
import { useToast } from '../ui/toast'
import { UpdateSection } from './system/Update'
import { Select } from '../ui/Select'

const EMPTY: NotifyConfig = {
  telegram_bot_token: '',
  telegram_chat_id: '',
  webhook_url: '',
  bark_url: '',
  serverchan_key: '',
  pushplus_token: '',
  dingtalk_webhook: '',
  feishu_webhook: '',
  wecom_webhook: '',
  smtp_host: '',
  smtp_port: 0,
  smtp_security: 'tls',
  smtp_user: '',
  smtp_password: '',
  smtp_from: '',
  smtp_to: '',
  telegram_commands: false,
}

type StrKey = { [K in keyof NotifyConfig]: NotifyConfig[K] extends string ? K : never }[keyof NotifyConfig]

type Channel = { key: StrKey; label: string; placeholder: string; hint?: string; mono?: boolean }
const CHANNELS: { id: string; title: string; fields: Channel[] }[] = [
  {
    id: 'tg',
    title: 'Telegram',
    fields: [
      { key: 'telegram_bot_token', label: 'Bot Token', placeholder: '123456:ABC-DEF…', hint: '在 @BotFather 创建机器人后获得' },
      { key: 'telegram_chat_id', label: 'Chat ID', placeholder: '123456789', hint: '个人或群组 ID，可通过 @userinfobot 查询' },
    ],
  },
  { id: 'bark', title: 'Bark（iOS）', fields: [{ key: 'bark_url', label: '推送地址', placeholder: 'https://api.day.app/你的Key', hint: '在 Bark App 首页复制，也支持自建服务器地址' }] },
  { id: 'sc', title: 'Server酱', fields: [{ key: 'serverchan_key', label: 'SendKey', placeholder: 'SCT… 或 sctp…', hint: '同时支持 Turbo 版与 Server酱³' }] },
  { id: 'pp', title: 'PushPlus', fields: [{ key: 'pushplus_token', label: 'Token', placeholder: '32 位 token' }] },
  { id: 'dd', title: '钉钉机器人', fields: [{ key: 'dingtalk_webhook', label: 'Webhook', placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=…', hint: '安全设置请选「自定义关键词」并填 OCI' }] },
  { id: 'fs', title: '飞书机器人', fields: [{ key: 'feishu_webhook', label: 'Webhook', placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/…' }] },
  { id: 'wc', title: '企业微信机器人', fields: [{ key: 'wecom_webhook', label: 'Webhook', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=…' }] },
  { id: 'wh', title: '自定义 Webhook', fields: [{ key: 'webhook_url', label: 'URL', placeholder: 'https://…', hint: 'POST JSON：{ title, text, msgtype, content.text }' }] },
  {
    id: 'smtp',
    title: '邮件（SMTP）',
    fields: [
      { key: 'smtp_host', label: 'SMTP 服务器', placeholder: 'smtp.qq.com' },
      { key: 'smtp_user', label: '用户名', placeholder: 'you@example.com' },
      { key: 'smtp_password', label: '密码 / 授权码', placeholder: 'QQ、163 邮箱请使用授权码' },
      { key: 'smtp_from', label: '发件人（可选）', placeholder: '默认同用户名，可写成 OCI Pilot <you@example.com>' },
      { key: 'smtp_to', label: '收件人', placeholder: '多个用逗号分隔' },
    ],
  },
]

export function NotificationsPage() {
  const toast = useToast()
  const [cfg, setCfg] = useState<NotifyConfig>(EMPTY)
  const [saved, setSaved] = useState<NotifyConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [results, setResults] = useState<string[] | null>(null)

  useEffect(() => {
    api
      .getNotify()
      .then((c) => {
        const full = { ...EMPTY, ...c }
        setCfg(full)
        setSaved(full)
      })
      .catch((e) => toast(errMsg(e), { isErr: true }))
  }, [toast])

  const dirty = saved !== null && JSON.stringify(cfg) !== JSON.stringify(saved)

  const save = async () => {
    setBusy(true)
    try {
      const c = await api.updateNotify(cfg)
      setSaved({ ...EMPTY, ...c })
      toast('通知设置已保存')
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const test = async () => {
    setTesting(true)
    try {
      if (dirty) setSaved({ ...EMPTY, ...(await api.updateNotify(cfg)) })
      const r = await api.testNotify()
      setResults(r.results)
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setTesting(false)
    }
  }

  const enabled = (c: (typeof CHANNELS)[number]) =>
    Boolean(saved && c.fields.filter((f) => !f.label.includes('可选') && f.key !== 'smtp_user' && f.key !== 'smtp_password').every((f) => String(saved[f.key] ?? '').trim()))

  return (
    <>
      <PageHeader
        icon={Bell}
        title="通知"
        description="抢机成功、刷 IP 命中、账号异常、实例意外停机等事件会推送到下面所有已配置的渠道。"
        actions={
          <>
            <button className="btn" onClick={test} disabled={testing}>
              <Send /> {testing ? '发送中…' : '发送测试消息'}
            </button>
            <button className="btn btn-primary" onClick={save} disabled={busy || !dirty}>
              保存
            </button>
          </>
        }
      />
      {results && (
        <div className="mb-4 rounded-lg border border-line bg-surface p-3 text-[13px]">
          <div className="mb-1 font-semibold">测试结果</div>
          <ul className="space-y-0.5">
            {results.map((r) => (
              <li key={r} className={r.includes(': OK') ? 'text-good' : 'text-bad'}>
                {r}
              </li>
            ))}
          </ul>
        </div>
      )}
      {dirty && <p className="mb-3 text-[12px] text-warn">有未保存的更改</p>}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        {CHANNELS.map((c) => (
          <Section
            key={c.id}
            title={
              <span className="flex items-center gap-2">
                {c.title} {enabled(c) ? <Badge tone="good">已启用</Badge> : <Badge>未配置</Badge>}
              </span>
            }
          >
            <div className="space-y-3">
              {c.fields.map((f) => (
                <Field key={f.key} label={f.label} hint={f.hint}>
                  <input
                    className="input mono"
                    type={f.key === 'smtp_password' ? 'password' : 'text'}
                    value={cfg[f.key]}
                    onChange={(e) => setCfg({ ...cfg, [f.key]: e.target.value })}
                    placeholder={f.placeholder}
                  />
                </Field>
              ))}
              {c.id === 'smtp' && (
                <div className="grid grid-cols-2 gap-3">
                  <Field label="加密方式">
                    <Select className="select" value={cfg.smtp_security || 'tls'} onChange={(e) => setCfg({ ...cfg, smtp_security: e.target.value })}>
                      <option value="tls">SSL/TLS（465）</option>
                      <option value="starttls">STARTTLS（587）</option>
                      <option value="none">不加密（25）</option>
                    </Select>
                  </Field>
                  <Field label="端口" hint="留空用默认端口">
                    <input
                      type="number"
                      className="input"
                      value={cfg.smtp_port || ''}
                      onChange={(e) => setCfg({ ...cfg, smtp_port: Number(e.target.value) || 0 })}
                      placeholder={cfg.smtp_security === 'starttls' ? '587' : cfg.smtp_security === 'none' ? '25' : '465'}
                    />
                  </Field>
                </div>
              )}
              {c.id === 'tg' && (
                <label className="flex items-start gap-2.5 rounded-md bg-surface-2 px-3 py-2.5">
                  <input type="checkbox" className="mt-0.5" checked={cfg.telegram_commands} onChange={(e) => setCfg({ ...cfg, telegram_commands: e.target.checked })} />
                  <span>
                    <span className="font-medium">启用双向指令</span>
                    <span className="block text-[12px] text-ink-3">
                      在 Telegram 里发 /list、/status、/jobs、/traffic，点按钮即可开关机、重启、换 IP。只响应上面这个 Chat ID。若这个机器人还被其他程序用 getUpdates 或 Webhook 接收消息，会互相冲突。
                    </span>
                  </span>
                </label>
              )}
            </div>
          </Section>
        ))}
      </div>
    </>
  )
}

export function SystemPage() {
  const app = useApp()
  const toast = useToast()
  const [s, setS] = useState<SystemSettings | null>(null)
  const [interval, setIntervalMin] = useState(0)
  const [watch, setWatch] = useState({ alert_unexpected_stop: true, auto_restart: false })
  const [pw, setPw] = useState('')
  const [pw2, setPw2] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    api
      .getSystemSettings()
      .then((r) => {
        setS(r)
        setIntervalMin(r.monitor_interval_min)
        setWatch(r.watch)
      })
      .catch((e) => toast(errMsg(e), { isErr: true }))
  }, [toast])

  const save = async (patch: Parameters<typeof api.updateSystemSettings>[0], ok: string) => {
    setBusy(true)
    try {
      const res = await api.updateSystemSettings(patch)
      if (patch.panel_password !== undefined) {
        setPilotToken(res.token ?? '')
        setPw('')
        setPw2('')
      }
      setS(res)
      toast(ok)
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const hasPw = s?.has_panel_password
  return (
    <>
      <PageHeader icon={Settings} title="系统设置" />
      <div className="max-w-2xl space-y-4">
        <Section title="定时巡检">
          <Field label="巡检频率" hint="后台定时探测全部账号；发现账号失效或实例异常时通过「通知」推送">
            <Select className="select" value={interval} onChange={(e) => setIntervalMin(Number(e.target.value))}>
              <option value={0}>关闭</option>
              <option value={5}>每 5 分钟</option>
              <option value={15}>每 15 分钟</option>
              <option value={30}>每 30 分钟</option>
              <option value={60}>每 60 分钟</option>
              <option value={180}>每 3 小时</option>
            </Select>
          </Field>
          <div className="mt-4 space-y-2.5">
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-0.5" checked={watch.alert_unexpected_stop} onChange={(e) => setWatch({ ...watch, alert_unexpected_stop: e.target.checked })} />
              <span>
                <span className="font-medium">实例意外停机告警</span>
                <span className="block text-[12px] text-ink-3">实例从运行中变为停止、且 30 分钟内没有从面板操作过时推送告警（例如被云厂商回收或宿主机故障）。</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5">
              <input type="checkbox" className="mt-0.5" checked={watch.auto_restart} onChange={(e) => setWatch({ ...watch, auto_restart: e.target.checked })} />
              <span>
                <span className="font-medium">自动拉起</span>
                <span className="block text-[12px] text-ink-3">发现上述情况时自动发送开机指令。</span>
              </span>
            </label>
          </div>
          {interval === 0 && (watch.alert_unexpected_stop || watch.auto_restart) && <p className="mt-3 text-[12px] text-warn">巡检关闭时以上两项不会生效。</p>}
          <div className="mt-4 flex justify-end">
            <button className="btn btn-primary" onClick={() => save({ monitor_interval_min: interval, watch }, '巡检设置已保存')} disabled={busy}>
              保存
            </button>
          </div>
        </Section>

        <Section title={<span className="flex items-center gap-2">面板密码 {hasPw ? <Badge tone="good">已开启</Badge> : <Badge tone="warn">未设置</Badge>}</span>}>
          {s?.password_from_env ? (
            <p className="text-[13px] text-ink-2">密码由环境变量 OCI_PILOT_PASSWORD 提供，请在服务配置中修改。</p>
          ) : (
            <>
              <p className="mb-3 text-[12px] text-ink-3">登录密码至少 8 位。修改密码会让其他浏览器的登录全部失效，当前浏览器保持登录。忘记密码时，在服务器上运行 oci-pilot reset-password。</p>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={hasPw ? '新密码' : '密码'}>
                  <input type="password" className="input" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" />
                </Field>
                <Field label="确认密码">
                  <input type="password" className="input" value={pw2} onChange={(e) => setPw2(e.target.value)} autoComplete="new-password" />
                </Field>
              </div>
              {pw && pw.length < 8 && <p className="mt-2 text-[12px] text-bad">至少 8 位</p>}
              {pw && pw2 && pw !== pw2 && <p className="mt-2 text-[12px] text-bad">两次输入的密码不一致</p>}
              <div className="mt-3 flex justify-end gap-2">
                <button className="btn btn-primary" onClick={() => save({ panel_password: pw.trim() }, hasPw ? '密码已更新' : '密码已设置')} disabled={busy || pw.trim().length < 8 || pw !== pw2}>
                  <Lock /> {hasPw ? '修改密码' : '设置密码'}
                </button>
              </div>
            </>
          )}
        </Section>

        <UpdateSection />

        <Section title="界面模式">
          <p className="mb-3 text-[12px] text-ink-3">
            精简版只保留日常用得到的菜单：概览、实例、抢机、安全列表、保留 IP、引导卷、流量、账号与设置。其余功能没有删除，切回完整版即可使用。
          </p>
          <div className="grid grid-cols-2 gap-2 sm:max-w-md">
            {(
              [
                ['lite', '精简版', '个人使用，菜单少、上手快'],
                ['full', '完整版', '全部功能：刷 IP、工作流、对象存储、审计…'],
              ] as const
            ).map(([id, label, sub]) => (
              <button
                key={id}
                className={`flex flex-col justify-start rounded-[10px] border px-3 py-2.5 text-left ${app.edition === id ? 'border-accent bg-accent-soft' : 'border-line hover:border-line-strong'}`}
                onClick={() =>
                  app
                    .setEdition(id)
                    .then(() => toast(`已切换到${label}`))
                    .catch((e) => toast(errMsg(e), { isErr: true }))
                }
              >
                <span className="block text-[13px] font-medium">{label}</span>
                <span className="block text-[11.5px] text-ink-3">{sub}</span>
              </button>
            ))}
          </div>
        </Section>

        <Section title="外观">
          <div className="grid grid-cols-3 gap-2 sm:max-w-md">
            {(
              [
                ['light', '浅色', Sun],
                ['dark', '深色', Moon],
                ['system', '跟随系统', Monitor],
              ] as const
            ).map(([id, label, Icon]) => {
              const on = id === app.theme
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => app.setTheme(id === 'system' ? (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : id)}
                  className={`flex flex-col items-center gap-1.5 rounded-lg border px-3 py-3 text-[12px] font-medium transition-colors ${
                    on ? 'border-accent bg-accent-soft text-accent' : 'border-line hover:border-line-strong'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  {label}
                </button>
              )
            })}
          </div>
          <p className="mt-3 text-[12px] text-ink-3">表格的显示列、行距、每页条数和侧边栏折叠状态会自动记住。</p>
        </Section>
      </div>
    </>
  )
}
