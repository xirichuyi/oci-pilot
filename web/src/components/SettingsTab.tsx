import { useEffect, useState } from 'react'
import { Bell, KeyRound, Mail, Plus, RefreshCw, Send, Trash2 } from 'lucide-react'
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
  const [syncingId, setSyncingId] = useState<string | null>(null)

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
    if (!iniConfig.trim() || !pem.trim()) {
      return onToast('请粘贴 OCI 配置文件内容和私钥 PEM（备注名可留空，会自动获取租户名和邮箱）', true)
    }
    setSavingAcc(true)
    try {
      const created = await api.addAccount({
        name: name.trim() || undefined,
        ini_config: iniConfig,
        private_key_pem: pem,
        default_ssh_pub_key: sshPub.trim() || undefined,
      })
      onToast(
        `导入成功！租户：${created.tenancy_name || created.name}${created.user_email ? ` (${created.user_email})` : ''}`,
      )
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

  const syncAccount = async (acc: AccountSummary) => {
    setSyncingId(acc.id)
    try {
      const updated = await api.syncAccount(acc.id)
      onToast(`已同步：租户 ${updated.tenancy_name || '-'} · 邮箱 ${updated.user_email || '-'}`)
      onReloadAccounts()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), true)
    } finally {
      setSyncingId(null)
    }
  }

  const removeAccount = async (acc: AccountSummary) => {
    if (!confirm(`确定移除账号「${acc.tenancy_name || acc.name}」吗？（仅从本地配置移除，不影响甲骨文云端）`)) return
    try {
      await api.deleteAccount(acc.id)
      onToast(`已移除账号`)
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
    <div className="space-y-6">
      <section className="srf-card srf-pad srf-reveal space-y-5" style={{ '--i': 1 } as React.CSSProperties}>
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">多账号管理</h2>
            <p className="srf-csub">
              粘贴 OCI 配置与私钥后，系统自动通过 OCI Identity API 拉取「租户名」与「账号邮箱」，仅保存在本地 0600 权限文件中
            </p>
          </div>
        </header>

        {accounts.length > 0 && (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {accounts.map((a) => (
              <div
                key={a.id}
                className="flex items-start justify-between gap-3 rounded-xl border p-4"
                style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-raised)' }}
              >
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <KeyRound className="h-4 w-4" style={{ color: 'var(--srf-accent)' }} />
                    <span className="font-semibold">{a.tenancy_name || a.name}</span>
                    <span className="srf-badge">{a.region}</span>
                  </div>
                  {a.user_email && (
                    <div className="flex items-center gap-1.5 text-xs" style={{ color: 'var(--srf-ink-2)' }}>
                      <Mail className="h-3.5 w-3.5" style={{ color: 'var(--srf-ink-3)' }} />
                      {a.user_email}
                    </div>
                  )}
                  <p className="font-mono text-[11px]" style={{ color: 'var(--srf-ink-3)' }}>
                    指纹: {a.fingerprint}
                  </p>
                </div>
                <div className="flex gap-1.5">
                  <button
                    title="重新同步租户名与邮箱"
                    disabled={syncingId === a.id}
                    onClick={() => syncAccount(a)}
                    className="srf-btn srf-btn-sm"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingId === a.id ? 'animate-spin' : ''}`} />
                  </button>
                  <button onClick={() => removeAccount(a)} className="srf-btn srf-btn-danger srf-btn-sm">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="rounded-xl border p-5 space-y-4" style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-well)' }}>
          <h3 className="text-sm font-semibold">导入新甲骨文账号</h3>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
                自定义备注名（可选，留空自动获取租户名）
              </label>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="留空自动使用 OCI 租户名"
                className="srf-input mt-1"
              />
            </div>
            <div>
              <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
                默认 SSH 公钥（可选，抢机时自动注入）
              </label>
              <input
                value={sshPub}
                onChange={(e) => setSshPub(e.target.value)}
                placeholder="ssh-ed25519 AAAA..."
                className="srf-input mt-1 font-mono text-xs"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div>
              <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
                OCI 配置文件内容（直接粘贴 ~/.oci/config）
              </label>
              <textarea
                rows={6}
                value={iniConfig}
                onChange={(e) => setIniConfig(e.target.value)}
                placeholder={'[DEFAULT]\nuser=ocid1.user...\nfingerprint=...\ntenancy=ocid1.tenancy...\nregion=eu-frankfurt-1'}
                className="srf-textarea mt-1 font-mono text-xs"
              />
            </div>
            <div>
              <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
                API 私钥 PEM 内容
              </label>
              <textarea
                rows={6}
                value={pem}
                onChange={(e) => setPem(e.target.value)}
                placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
                className="srf-textarea mt-1 font-mono text-xs"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button onClick={addAccount} disabled={savingAcc} className="srf-btn srf-btn-primary">
              <Plus className="h-4 w-4" />
              {savingAcc ? '正在验证并获取租户信息...' : '验证并导入账号'}
            </button>
          </div>
        </div>
      </section>

      <section className="srf-card srf-pad srf-reveal space-y-4" style={{ '--i': 2 } as React.CSSProperties}>
        <div className="flex items-center gap-2">
          <Bell className="h-5 w-5" style={{ color: 'var(--srf-accent)' }} />
          <h3 className="srf-ctitle">Telegram / Webhook 通知推送</h3>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>Telegram Bot Token</label>
            <input
              value={notify.telegram_bot_token}
              onChange={(e) => setNotify({ ...notify, telegram_bot_token: e.target.value })}
              placeholder="123456:ABC-DEF..."
              className="srf-input mt-1"
            />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>Telegram Chat ID</label>
            <input
              value={notify.telegram_chat_id}
              onChange={(e) => setNotify({ ...notify, telegram_chat_id: e.target.value })}
              placeholder="123456789"
              className="srf-input mt-1"
            />
          </div>
          <div>
            <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>Webhook URL（可选）</label>
            <input
              value={notify.webhook_url}
              onChange={(e) => setNotify({ ...notify, webhook_url: e.target.value })}
              placeholder="https://..."
              className="srf-input mt-1"
            />
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <button onClick={testNotify} className="srf-btn">
            <Send className="h-4 w-4" /> 发送测试消息
          </button>
          <button onClick={saveNotify} disabled={savingNotify} className="srf-btn srf-btn-primary">
            保存通知设置
          </button>
        </div>
      </section>
    </div>
  )
}
