import { useEffect, useState } from 'react'
import { Bell, KeyRound, Plus, Send, Trash2 } from 'lucide-react'
import { AccountSummary, api, NotifyConfig } from '../api'

interface Props {
  accounts: AccountSummary[]
  onReloadAccounts: () => void
  onToast: (msg: string, isErr?: boolean) => void
}

export function SettingsTab({ accounts, onReloadAccounts, onToast }: Props) {
  const [name, setName] = useState('')
  const [iniConfig, setIniConfig] = useState('')
  const [pem, setPem] = useState('')
  const [sshPub, setSshPub] = useState('')
  const [savingAcc, setSavingAcc] = useState(false)

  const [notify, setNotify] = useState<NotifyConfig>({
    telegram_bot_token: '',
    telegram_chat_id: '',
    webhook_url: '',
  })
  const [savingNotify, setSavingNotify] = useState(false)

  useEffect(() => {
    api.getNotify().then(setNotify).catch(() => {})
  }, [])

  const addAccount = async () => {
    if (!name.trim() || !iniConfig.trim() || !pem.trim()) {
      return onToast('请填写账号名称、OCI 配置文件内容和私钥 PEM', true)
    }
    setSavingAcc(true)
    try {
      await api.addAccount({
        name: name.trim(),
        ini_config: iniConfig,
        private_key_pem: pem,
        default_ssh_pub_key: sshPub.trim() || undefined,
      })
      onToast(`已导入账号「${name.trim()}」`)
      setName('')
      setIniConfig('')
      setPem('')
      setSshPub('')
      onReloadAccounts()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setSavingAcc(false)
    }
  }

  const removeAccount = async (acc: AccountSummary) => {
    if (!confirm(`确定移除账号「${acc.name}」吗？（仅从本地配置移除，不影响甲骨文云端）`)) return
    try {
      await api.deleteAccount(acc.id)
      onToast(`已移除账号「${acc.name}」`)
      onReloadAccounts()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    }
  }

  const saveNotify = async () => {
    setSavingNotify(true)
    try {
      await api.updateNotify(notify)
      onToast('通知配置已保存')
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setSavingNotify(false)
    }
  }

  const testNotify = async () => {
    try {
      const res = await api.testNotify()
      onToast(`测试结果: ${res.results.join(' | ')}`)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    }
  }

  return (
    <div className="space-y-8">
      <div className="space-y-4">
        <div>
          <h2 className="text-xl font-semibold text-white">多账号配置管理</h2>
          <p className="text-sm text-slate-400">
            直接粘贴甲骨文控制台的「配置文件预览」与私钥 PEM，数据仅保存在本机 <code>data/config.json</code>（权限 0600）
          </p>
        </div>

        {accounts.length > 0 && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {accounts.map((a) => (
              <div key={a.id} className="flex items-center justify-between rounded-xl border border-slate-800 bg-slate-900/75 p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <KeyRound className="h-4 w-4 text-indigo-400" />
                    <span className="font-medium text-white">{a.name}</span>
                    <span className="rounded bg-slate-800 px-2 py-0.5 text-xs text-slate-300">{a.region}</span>
                  </div>
                  <p className="mt-1 font-mono text-xs text-slate-500">{a.fingerprint}</p>
                </div>
                <button
                  onClick={() => removeAccount(a)}
                  className="rounded-lg border border-rose-800/70 bg-rose-950/40 p-2 text-rose-300 hover:bg-rose-900/60"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            ))}
          </div>
        )}

        <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-5 space-y-4">
          <h3 className="text-sm font-semibold text-white">导入新甲骨文账号</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="text-xs text-slate-400">账号备注名</label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如：法兰克福主号"
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400">默认 SSH 公钥（可选，抢机时自动注入）</label>
              <input
                value={sshPub}
                onChange={(e) => setSshPub(e.target.value)}
                placeholder="ssh-ed25519 AAAA..."
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 font-mono text-xs text-white"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="text-xs text-slate-400">OCI 配置文件内容（直接粘贴 ~/.oci/config）</label>
              <textarea
                rows={6}
                value={iniConfig}
                onChange={(e) => setIniConfig(e.target.value)}
                placeholder={'[DEFAULT]\nuser=ocid1.user...\nfingerprint=...\ntenancy=ocid1.tenancy...\nregion=eu-frankfurt-1'}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-white"
              />
            </div>
            <div>
              <label className="text-xs text-slate-400">API 私钥 PEM 内容</label>
              <textarea
                rows={6}
                value={pem}
                onChange={(e) => setPem(e.target.value)}
                placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 p-3 font-mono text-xs text-white"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              onClick={addAccount}
              disabled={savingAcc}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
            >
              <Plus className="h-4 w-4" /> 验证并保存账号
            </button>
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/75 p-5 space-y-4">
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5 text-indigo-400" />
          <h3 className="text-base font-semibold text-white">Telegram / Webhook 通知推送</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="text-xs text-slate-400">Telegram Bot Token</label>
            <input
              value={notify.telegram_bot_token}
              onChange={(e) => setNotify({ ...notify, telegram_bot_token: e.target.value })}
              placeholder="123456:ABC-DEF..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">Telegram Chat ID</label>
            <input
              value={notify.telegram_chat_id}
              onChange={(e) => setNotify({ ...notify, telegram_chat_id: e.target.value })}
              placeholder="123456789"
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
          <div>
            <label className="text-xs text-slate-400">Webhook URL（钉钉/飞书/企微，可选）</label>
            <input
              value={notify.webhook_url}
              onChange={(e) => setNotify({ ...notify, webhook_url: e.target.value })}
              placeholder="https://..."
              className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button
            onClick={testNotify}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-4 py-2 text-sm text-slate-200 hover:bg-slate-700"
          >
            <Send className="h-4 w-4" /> 发送测试消息
          </button>
          <button
            onClick={saveNotify}
            disabled={savingNotify}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-500 disabled:opacity-50"
          >
            保存通知设置
          </button>
        </div>
      </div>
    </div>
  )
}
