import { useEffect, useMemo, useState } from 'react'
import { Bell, CheckCircle2, KeyRound, Mail, Plus, RefreshCw, Send, Trash2, Upload } from 'lucide-react'
import { AccountSummary, api, NotifyConfig } from '../api'
import { Modal } from './ui/Primitives'

interface ToastOpts {
  isErr?: boolean
  actionLabel?: string
  onAction?: () => void
}

interface Props {
  accounts: AccountSummary[]
  onReloadAccounts: () => void
  onToast: (msg: string, opts?: ToastOpts) => void
}

function previewIni(text: string) {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('[')) continue
    const idx = trimmed.indexOf('=')
    if (idx > 0) {
      const k = trimmed.slice(0, idx).trim().toLowerCase()
      const v = trimmed.slice(idx + 1).split('#')[0].trim()
      out[k] = v
    }
  }
  return out
}

export function SettingsTab({ accounts, onReloadAccounts, onToast }: Props) {
  const [name, setName] = useState('')
  const [iniConfig, setIniConfig] = useState('')
  const [pem, setPem] = useState('')
  const [sshPub, setSshPub] = useState('')
  const [savingAcc, setSavingAcc] = useState(false)
  const [importMode, setImportMode] = useState<'single' | 'batch'>('single')
  const [batchFiles, setBatchFiles] = useState<{ stem: string; ini?: string; pem?: string }[]>([])
  const [syncingId, setSyncingId] = useState<string | null>(null)
  const [removeTarget, setRemoveTarget] = useState<AccountSummary | null>(null)

  const [notify, setNotify] = useState<NotifyConfig>({
    telegram_bot_token: '',
    telegram_chat_id: '',
    webhook_url: '',
  })
  const [savingNotify, setSavingNotify] = useState(false)

  useEffect(() => {
    api.getNotify().then(setNotify).catch(() => {})
  }, [])

  const parsed = useMemo(() => previewIni(iniConfig), [iniConfig])
  const iniValid = Boolean(parsed.user && parsed.fingerprint && parsed.tenancy && parsed.region)
  const pemValid = /BEGIN (RSA )?PRIVATE KEY/.test(pem)

  const readFileInto = (file: File | undefined, setter: (v: string) => void, label: string) => {
    if (!file) return
    const reader = new FileReader()
    reader.onload = () => {
      setter(String(reader.result || ''))
      onToast(`已读取${label}：${file.name}`)
    }
    reader.readAsText(file)
  }

  const handleBatchFiles = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return
    const map = new Map<string, { stem: string; ini?: string; pem?: string }>()
    for (const f of Array.from(fileList)) {
      const content = await f.text()
      const stem = f.name.replace(/\.(pem|key|conf|cfg|ini|txt)$/i, '')
      const entry = map.get(stem) || { stem }
      if (/BEGIN (RSA )?PRIVATE KEY/.test(content)) {
        entry.pem = content
      } else if (/tenancy\s*=/.test(content)) {
        entry.ini = content
      }
      map.set(stem, entry)
    }
    const list = Array.from(map.values())
    setBatchFiles(list)
    const ready = list.filter((x) => x.ini && x.pem).length
    onToast(`已识别 ${list.length} 组文件，其中 ${ready} 组配对完整可直接导入`)
  }

  const runBatchImport = async () => {
    const ready = batchFiles.filter((x) => x.ini && x.pem)
    if (ready.length === 0) return onToast('没有配对完整的配置与私钥（请确保同名 .ini/.conf 和 .pem 同时拖入）', { isErr: true })
    setSavingAcc(true)
    try {
      const res = await api.batchAddAccounts(
        ready.map((x) => ({
          ini_config: x.ini!,
          private_key_pem: x.pem!,
          default_ssh_pub_key: sshPub.trim() || undefined,
        })),
      )
      onToast(
        `批量导入完成：成功 ${res.added.length} 个${res.failed.length ? `，失败 ${res.failed.length} 个` : ''}`,
      )
      setBatchFiles([])
      onReloadAccounts()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setSavingAcc(false)
    }
  }

  const addAccount = async () => {
    if (!iniValid || !pemValid) {
      return onToast('请确保 OCI 配置包含 user/fingerprint/tenancy/region 且私钥为有效 PEM 格式', { isErr: true })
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
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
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
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setSyncingId(null)
    }
  }

  const confirmRemoveAccount = async () => {
    if (!removeTarget) return
    try {
      await api.deleteAccount(removeTarget.id)
      onToast(`已移除账号「${removeTarget.tenancy_name || removeTarget.name}」`)
      setRemoveTarget(null)
      onReloadAccounts()
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }

  const saveNotify = async () => {
    setSavingNotify(true)
    try {
      await api.updateNotify(notify)
      onToast('通知配置已保存')
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    } finally {
      setSavingNotify(false)
    }
  }

  const testNotify = async () => {
    try {
      const res = await api.testNotify()
      onToast(`测试结果: ${res.results.join(' | ')}`)
    } catch (e: unknown) {
      onToast(e instanceof Error ? e.message : String(e), { isErr: true })
    }
  }

  return (
    <div className="space-y-6">
      <section className="srf-card srf-pad srf-reveal space-y-5" style={{ '--i': 1 } as React.CSSProperties}>
        <header className="srf-chead">
          <div>
            <h2 className="srf-ctitle">多账号管理</h2>
            <p className="srf-csub">
              支持直接拖拽上传 <code>.pem</code> 私钥与配置文件，导入时自动通过 OCI Identity API 拉取租户名与邮箱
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
                  <button onClick={() => setRemoveTarget(a)} className="srf-btn srf-btn-danger srf-btn-sm">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="rounded-xl border p-5 space-y-4" style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-well)' }}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">导入甲骨文账号</h3>
            <div role="group" className="srf-seg">
              <button type="button" aria-pressed={importMode === 'single'} onClick={() => setImportMode('single')}>
                单个导入
              </button>
              <button type="button" aria-pressed={importMode === 'batch'} onClick={() => setImportMode('batch')}>
                多文件批量导入 (10+)
              </button>
            </div>
          </div>

          {importMode === 'batch' ? (
            <div className="space-y-4">
              <div
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault()
                  handleBatchFiles(e.dataTransfer.files)
                }}
                className="rounded-xl border-2 border-dashed p-8 text-center"
                style={{ borderColor: 'var(--srf-line-strong)', background: 'var(--srf-raised)' }}
              >
                <Upload className="mx-auto h-7 w-7 mb-2" style={{ color: 'var(--srf-accent)' }} />
                <p className="text-sm font-medium">一次性拖入多个 OCI 配置文件和 .pem 私钥</p>
                <p className="mt-1 text-xs" style={{ color: 'var(--srf-ink-3)' }}>
                  同名文件会自动配对（例如 <code>acc1.conf</code> + <code>acc1.pem</code>），导入时并发自动拉取租户名与邮箱
                </p>
                <label className="srf-btn srf-btn-sm mt-4 inline-flex cursor-pointer">
                  选择多个文件
                  <input type="file" multiple className="hidden" onChange={(e) => handleBatchFiles(e.target.files)} />
                </label>
              </div>

              {batchFiles.length > 0 && (
                <div className="space-y-2">
                  {batchFiles.map((f) => {
                    const ok = Boolean(f.ini && f.pem)
                    return (
                      <div
                        key={f.stem}
                        className="flex items-center justify-between rounded-lg border px-3 py-2 text-xs"
                        style={{ borderColor: 'var(--srf-line)', background: 'var(--srf-raised)' }}
                      >
                        <span className="font-mono font-medium">{f.stem}</span>
                        <span className={`srf-badge ${ok ? 'good' : 'warn'}`}>
                          {ok ? '✓ 配置 + 私钥已配对' : f.ini ? '缺少 .pem 私钥' : '缺少配置文件'}
                        </span>
                      </div>
                    )
                  })}
                  <div className="flex justify-end pt-2">
                    <button onClick={runBatchImport} disabled={savingAcc} className="srf-btn srf-btn-primary">
                      <Plus className="h-4 w-4" />
                      {savingAcc ? '并发导入并拉取租户信息中...' : `一键批量导入 (${batchFiles.filter((x) => x.ini && x.pem).length} 个)`}
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <>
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
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                readFileInto(e.dataTransfer.files[0], setIniConfig, '配置文件')
              }}
            >
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
                  OCI 配置文件（支持粘贴或拖拽上传）
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1 text-xs hover:underline" style={{ color: 'var(--srf-accent)' }}>
                  <Upload className="h-3 w-3" /> 选择文件
                  <input type="file" className="hidden" onChange={(e) => readFileInto(e.target.files?.[0], setIniConfig, '配置文件')} />
                </label>
              </div>
              <textarea
                rows={6}
                value={iniConfig}
                onChange={(e) => setIniConfig(e.target.value)}
                placeholder={'[DEFAULT]\nuser=ocid1.user...\nfingerprint=...\ntenancy=ocid1.tenancy...\nregion=eu-frankfurt-1'}
                className="srf-textarea mt-1 font-mono text-xs"
              />
              {iniConfig.trim() && (
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
                  <span style={{ color: iniValid ? 'var(--srf-good)' : 'var(--srf-warn)' }} className="inline-flex items-center gap-1">
                    {iniValid && <CheckCircle2 className="h-3 w-3" />}
                    {iniValid ? `已识别区域 ${parsed.region}` : '缺少 user / fingerprint / tenancy / region 字段'}
                  </span>
                </div>
              )}
            </div>

            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault()
                readFileInto(e.dataTransfer.files[0], setPem, '私钥文件')
              }}
            >
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium" style={{ color: 'var(--srf-ink-2)' }}>
                  API 私钥 PEM（支持粘贴或拖拽 .pem）
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1 text-xs hover:underline" style={{ color: 'var(--srf-accent)' }}>
                  <Upload className="h-3 w-3" /> 选择 .pem
                  <input type="file" accept=".pem,.key" className="hidden" onChange={(e) => readFileInto(e.target.files?.[0], setPem, '私钥文件')} />
                </label>
              </div>
              <textarea
                rows={6}
                value={pem}
                onChange={(e) => setPem(e.target.value)}
                placeholder={'-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----'}
                className="srf-textarea mt-1 font-mono text-xs"
              />
              {pem.trim() && (
                <div className="mt-1.5 text-[11px]" style={{ color: pemValid ? 'var(--srf-good)' : 'var(--srf-bad)' }}>
                  {pemValid ? '✓ 检测到有效的 PEM 私钥头部' : '未检测到 BEGIN PRIVATE KEY 头部'}
                </div>
              )}
            </div>
          </div>

          <div className="flex justify-end">
            <button onClick={addAccount} disabled={savingAcc || !iniValid || !pemValid} className="srf-btn srf-btn-primary">
              <Plus className="h-4 w-4" />
              {savingAcc ? '正在验证并获取租户信息...' : '验证并导入账号'}
            </button>
          </div>
          </>
          )}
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

      <Modal
        open={Boolean(removeTarget)}
        title="移除本地账号配置"
        subtitle={`将从 OCI Pilot 中移除「${removeTarget?.tenancy_name || removeTarget?.name || ''}」`}
        onClose={() => setRemoveTarget(null)}
        footer={
          <>
            <button onClick={() => setRemoveTarget(null)} className="srf-btn">取消</button>
            <button onClick={confirmRemoveAccount} className="srf-btn srf-btn-danger">确认移除</button>
          </>
        }
      >
        <p className="text-sm" style={{ color: 'var(--srf-ink-2)' }}>
          仅移除本机保存的 API 配置，不会影响甲骨文云端账号或已运行的实例。
        </p>
      </Modal>
    </div>
  )
}
