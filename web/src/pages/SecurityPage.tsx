import { useEffect, useState } from 'react'
import QRCode from 'qrcode'
import { Download, KeyRound, Plus, RefreshCw, Save, ShieldCheck, Smartphone, Upload } from 'lucide-react'
import { api, BackupEnvelope } from '../api'
import { useApp } from '../app/store'
import { fmtAgo, fmtTime } from '../lib/format'
import { downloadFile, errMsg, useAsync } from '../lib/hooks'
import { Badge, CopyButton, ErrorBanner, Field, PageHeader, Section } from '../ui/bits'
import { ConfirmDialog, Dialog } from '../ui/overlay'
import { useToast } from '../ui/toast'
import { Select } from '../ui/Select'

export function SecurityPage() {
  const toast = useToast()
  const app = useApp()
  const lite = app.edition === 'lite'
  const sec = useAsync(() => api.getSecurity(), [])
  const backups = useAsync(() => api.listBackups(), [])
  const s = sec.data

  // 2FA
  const [setup, setSetup] = useState<{ secret: string; uri: string; qr: string } | null>(null)
  const [code, setCode] = useState('')
  const [disableOpen, setDisableOpen] = useState(false)

  // tokens
  const [newToken, setNewToken] = useState<{ open: boolean; name: string; value?: string }>({ open: false, name: '' })
  const [revoke, setRevoke] = useState<{ id: string; name: string } | null>(null)

  // key + backup
  const [rotateOpen, setRotateOpen] = useState(false)
  const [exportPw, setExportPw] = useState('')
  const [importFile, setImportFile] = useState<BackupEnvelope | null>(null)
  const [importName, setImportName] = useState('')
  const [importPw, setImportPw] = useState('')
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge')
  const [busy, setBusy] = useState(false)

  const run = async <T,>(fn: () => Promise<T>, ok?: string) => {
    setBusy(true)
    try {
      const r = await fn()
      if (ok) toast(ok)
      sec.reload(true)
      return r
    } catch (e) {
      toast(errMsg(e), { isErr: true })
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const startSetup = async () => {
    const r = await run(() => api.totpSetup())
    if (r) setSetup({ ...r, qr: await QRCode.toDataURL(r.uri, { margin: 1, width: 200 }) })
    setCode('')
  }

  useEffect(() => {
    if (!setup) setCode('')
  }, [setup])

  const apiTokens = s?.tokens.filter((t) => t.kind === 'api') ?? []
  const sessions = s?.tokens.filter((t) => t.kind === 'session') ?? []

  return (
    <>
      <PageHeader icon={ShieldCheck} title="安全与备份" description={lite ? '登录保护、凭证加密、自动备份与配置迁移。' : '登录保护、外部 API 访问令牌、凭证加密与配置迁移。'} />
      {sec.error && <ErrorBanner error={sec.error} onRetry={() => sec.reload()} />}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <Section
          title={
            <span className="flex items-center gap-2">
              <Smartphone className="h-4 w-4 text-ink-3" /> 两步验证（TOTP）{s?.totp_enabled ? <Badge tone="good">已开启</Badge> : <Badge>未开启</Badge>}
            </span>
          }
        >
          <p className="text-[13px] text-ink-2">登录时除密码外还需输入验证器 App（Google Authenticator、1Password、Authy 等）生成的 6 位动态码。</p>
          {!s?.has_password && <p className="mt-2 text-[12px] text-warn">需要先在「系统设置」中设置面板密码。</p>}
          <div className="mt-3 flex justify-end">
            {s?.totp_enabled ? (
              <button className="btn btn-danger-ghost" onClick={() => setDisableOpen(true)}>
                关闭两步验证
              </button>
            ) : (
              <button className="btn btn-primary" onClick={startSetup} disabled={busy || !s?.has_password}>
                开启两步验证
              </button>
            )}
          </div>
        </Section>

        <Section
          title={
            <span className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-ink-3" /> 凭证加密
            </span>
          }
        >
          <p className="text-[13px] text-ink-2">
            全部 {s?.encrypted_accounts ?? '—'} 个账号的 API 私钥与代理地址都用 AES-256-GCM 加密存储，接口只返回指纹与状态，不会返回私钥。
          </p>
          <div className="mt-3 flex items-center justify-between gap-3 rounded-md bg-surface-2 px-3 py-2 text-[12px]">
            <span>
              主密钥指纹 <span className="mono">{s?.master_key_fingerprint ?? '—'}</span>
              {s?.master_key_from_env && <span className="ml-2 text-ink-3">（来自环境变量）</span>}
            </span>
            {!lite && (
              <button className="btn btn-sm" onClick={() => setRotateOpen(true)} disabled={!s || s.master_key_from_env}>
                <RefreshCw /> 轮换主密钥
              </button>
            )}
          </div>
        </Section>

        {/* Lite edition: external API tokens are for automation users. */}
        {!lite && (
          <Section
            title="API 访问令牌"
            actions={
              <button className="btn btn-sm btn-primary" onClick={() => setNewToken({ open: true, name: '' })} disabled={!s?.has_password}>
                <Plus /> 新建令牌
              </button>
            }
            pad={false}
          >
            <p className="border-b border-line px-4 py-2.5 text-[12px] text-ink-3">
              供 n8n、青龙面板、Home Assistant 等外部程序调用本面板的 REST API。请求头带 <span className="mono">Authorization: Bearer 令牌</span>
              即可，所有页面上的操作都有对应接口。{!s?.has_password && ' 面板未设置密码时接口无需令牌。'}
            </p>
            {apiTokens.length === 0 ? (
              <p className="px-4 py-6 text-center text-ink-3">还没有令牌</p>
            ) : (
              <table className="tbl">
                <tbody>
                  {apiTokens.map((t) => (
                    <tr key={t.id}>
                      <td>
                        <span className="font-medium">{t.name}</span>
                        <span className="mono ml-2 text-[12px] text-ink-3">{t.prefix}…</span>
                      </td>
                      <td className="text-[12px] text-ink-3">{t.last_used_at ? `最近使用 ${fmtAgo(t.last_used_at)}` : '从未使用'}</td>
                      <td className="w-px text-right">
                        <button className="btn btn-sm btn-danger-ghost" onClick={() => setRevoke({ id: t.id, name: t.name })}>
                          吊销
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </Section>
        )}

        <Section
          title={`登录会话（${sessions.length}）`}
          pad={false}
          actions={
            sessions.length > 1 ? (
              <button className="btn btn-sm" disabled={busy} onClick={() => run(() => api.revokeOtherSessions(), '已退出其他所有设备')}>
                退出其他设备
              </button>
            ) : undefined
          }
        >
          <p className="px-4 pt-3 text-[12px] text-ink-3">
            {s?.session_idle_days ?? 7} 天不用自动退出，最长保持 {s?.session_max_days ?? 30} 天。同一 IP 连续输错 {s?.login_max_fails ?? 5} 次密码或验证码会被锁定{' '}
            {s?.login_lock_minutes ?? 15} 分钟，并发送通知。
          </p>
          {sessions.length === 0 ? (
            <p className="px-4 py-6 text-center text-ink-3">没有会话</p>
          ) : (
            <table className="tbl">
              <tbody>
                {sessions.map((t) => (
                  <tr key={t.id}>
                    <td className="text-[12px]">
                      登录于 {fmtTime(t.created_at)} {t.current && <Badge tone="good">当前设备</Badge>}
                    </td>
                    <td className="text-[12px] text-ink-3">{t.last_used_at ? `活跃 ${fmtAgo(t.last_used_at)}` : '—'}</td>
                    <td className="text-[12px] text-ink-3">{t.expires_at ? `${fmtTime(t.expires_at)} 过期` : ''}</td>
                    <td className="w-px text-right">
                      {!t.current && (
                        <button className="btn btn-sm btn-ghost" onClick={() => run(() => api.revokeToken(t.id), '已注销该会话')}>
                          注销
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section
          title="自动备份"
          pad={false}
          actions={
            <button
              className="btn btn-sm"
              disabled={busy}
              onClick={async () => {
                if (await run(() => api.runBackup(), '已备份')) backups.reload(true)
              }}
            >
              <Save /> 立即备份
            </button>
          }
        >
          <p className="px-4 pt-3 text-[12px] text-ink-3">
            每天自动把配置、主密钥和任务状态复制到服务器的 <code className="mono">{backups.data?.dir ?? 'data/backups'}</code>，保留最近 {backups.data?.keep ?? 7} 份。用于误操作或文件损坏时恢复：停止服务后把对应文件夹里的文件复制回{' '}
            <code className="mono">data/</code> 即可。它和原数据在同一块磁盘上，异地保存请用下面的「加密备份导出」。
          </p>
          {backups.error && <p className="px-4 py-3 text-[12px] text-bad">{backups.error}</p>}
          {backups.data && backups.data.items.length === 0 ? (
            <p className="px-4 py-6 text-center text-ink-3">还没有备份（服务启动约 2 分钟后会自动备份一次）</p>
          ) : (
            <table className="tbl">
              <tbody>
                {backups.data?.items.map((b, i) => (
                  <tr key={b.name}>
                    <td className="text-[12px]">
                      {b.created_at ? fmtTime(b.created_at) : b.name} {i === 0 && <Badge tone="good">最新</Badge>}
                    </td>
                    <td className="text-[12px] text-ink-3">{b.files.join('、')}</td>
                    <td className="text-right text-[12px] text-ink-3">{(b.bytes / 1024).toFixed(1)} KB</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </Section>

        <Section title="加密备份导出">
          <p className="mb-3 text-[13px] text-ink-2">导出全部账号（含私钥）、代理、通知渠道与巡检规则，用你设置的备份密码加密（PBKDF2 + AES-256-GCM），可在另一台机器导入。</p>
          <Field label="备份密码" hint="至少 8 位。忘记密码将无法恢复备份。">
            <input type="password" className="input" value={exportPw} onChange={(e) => setExportPw(e.target.value)} autoComplete="new-password" />
          </Field>
          <div className="mt-3 flex justify-end">
            <button
              className="btn btn-primary"
              disabled={busy || exportPw.length < 8}
              onClick={async () => {
                const env = await run(() => api.backupExport(exportPw))
                if (env) {
                  downloadFile(`oci-pilot-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(env, null, 2), 'application/json')
                  toast('备份已下载')
                  setExportPw('')
                }
              }}
            >
              <Download /> 导出备份
            </button>
          </div>
        </Section>

        <Section title="从备份导入">
          <label className="flex cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-3 py-3 hover:border-ink-3">
            <Upload className="h-4 w-4 text-accent" />
            <span className="min-w-0 flex-1 truncate text-[13px]">{importName || '选择备份文件（.json）'}</span>
            <input
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={async (e) => {
                const f = e.target.files?.[0]
                if (!f) return
                try {
                  const env = JSON.parse(await f.text()) as BackupEnvelope
                  if (env.format !== 'oci-pilot-backup') throw new Error('不是 OCI Pilot 备份文件')
                  setImportFile(env)
                  setImportName(`${f.name} · ${fmtTime(env.created_at)}`)
                } catch (err) {
                  toast(errMsg(err), { isErr: true })
                }
              }}
            />
          </label>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <Field label="备份密码">
              <input type="password" className="input" value={importPw} onChange={(e) => setImportPw(e.target.value)} />
            </Field>
            <Field label="导入方式">
              <Select className="select" value={importMode} onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}>
                <option value="merge">合并：只添加新账号</option>
                <option value="replace">覆盖：替换账号、通知与巡检设置</option>
              </Select>
            </Field>
          </div>
          <div className="mt-3 flex justify-end">
            <button
              className={importMode === 'replace' ? 'btn btn-danger' : 'btn btn-primary'}
              disabled={busy || !importFile || !importPw}
              onClick={async () => {
                if (!importFile) return
                const r = await run(() => api.backupImport(importPw, importFile, importMode))
                if (r) {
                  toast(`导入完成：新增 ${r.added} 个账号${r.skipped ? `，跳过 ${r.skipped} 个已存在的账号` : ''}`)
                  setImportFile(null)
                  setImportName('')
                  setImportPw('')
                  app.reloadAccounts()
                  app.reloadFleet(true)
                }
              }}
            >
              <Upload /> 导入
            </button>
          </div>
        </Section>
      </div>

      <Dialog
        open={Boolean(setup)}
        title="开启两步验证"
        width={460}
        onClose={() => setSetup(null)}
        footer={
          <>
            <button className="btn" onClick={() => setSetup(null)}>
              取消
            </button>
            <button
              className="btn btn-primary"
              disabled={busy || code.trim().length !== 6}
              onClick={async () => {
                if (await run(() => api.totpEnable(code), '两步验证已开启，下次登录需要输入验证码')) setSetup(null)
              }}
            >
              验证并开启
            </button>
          </>
        }
      >
        {setup && (
          <div className="space-y-3">
            <p className="text-[13px] text-ink-2">1. 用验证器 App 扫描二维码，或手动输入密钥：</p>
            <div className="flex items-center gap-4">
              <img src={setup.qr} alt="TOTP 二维码" className="h-[150px] w-[150px] rounded-md border border-line bg-white p-1" />
              <div className="min-w-0">
                <div className="mono break-all rounded-md bg-surface-2 px-2 py-1.5 text-[12px]">{setup.secret}</div>
                <CopyButton text={setup.secret} label="复制密钥" className="mt-1.5" />
              </div>
            </div>
            <Field label="2. 输入 App 显示的 6 位验证码">
              <input
                className="input mono text-center tracking-[0.3em]"
                inputMode="numeric"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                data-autofocus
              />
            </Field>
          </div>
        )}
      </Dialog>

      <Dialog
        open={disableOpen}
        title="关闭两步验证"
        onClose={() => setDisableOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setDisableOpen(false)}>
              取消
            </button>
            <button
              className="btn btn-danger"
              disabled={busy || code.length !== 6}
              onClick={async () => {
                if (await run(() => api.totpDisable(code), '已关闭两步验证')) {
                  setDisableOpen(false)
                  setCode('')
                }
              }}
            >
              关闭
            </button>
          </>
        }
      >
        <Field label="当前验证码">
          <input className="input mono text-center tracking-[0.3em]" inputMode="numeric" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} data-autofocus />
        </Field>
      </Dialog>

      <Dialog
        open={newToken.open}
        title={newToken.value ? '令牌已创建' : '新建 API 令牌'}
        onClose={() => setNewToken({ open: false, name: '' })}
        footer={
          newToken.value ? (
            <button className="btn btn-primary" onClick={() => setNewToken({ open: false, name: '' })}>
              我已保存
            </button>
          ) : (
            <>
              <button className="btn" onClick={() => setNewToken({ open: false, name: '' })}>
                取消
              </button>
              <button
                className="btn btn-primary"
                disabled={busy || !newToken.name.trim()}
                onClick={async () => {
                  const r = await run(() => api.createApiToken(newToken.name.trim()))
                  if (r) setNewToken((t) => ({ ...t, value: r.token }))
                }}
              >
                创建
              </button>
            </>
          )
        }
      >
        {newToken.value ? (
          <div className="space-y-3">
            <p className="text-[13px] text-warn">令牌只显示这一次，请立即复制保存。</p>
            <div className="mono break-all rounded-md bg-surface-2 px-3 py-2 text-[12px]">{newToken.value}</div>
            <CopyButton text={newToken.value} label="复制令牌" />
            <pre className="mono overflow-x-auto rounded-md bg-surface-2 p-2 text-[11px] text-ink-2">{`curl -H "Authorization: Bearer ${newToken.value.slice(0, 10)}…" \\\n  ${location.origin}/api/fleet/instances`}</pre>
          </div>
        ) : (
          <Field label="名称" hint="用于区分调用方，例如 n8n、ha">
            <input className="input" value={newToken.name} onChange={(e) => setNewToken({ ...newToken, name: e.target.value })} data-autofocus />
          </Field>
        )}
      </Dialog>

      <ConfirmDialog
        open={Boolean(revoke)}
        tone="danger"
        title="吊销令牌"
        description={revoke?.name}
        confirmLabel="吊销"
        onClose={() => setRevoke(null)}
        onConfirm={async () => {
          if (revoke && (await run(() => api.revokeToken(revoke.id), '令牌已吊销'))) setRevoke(null)
        }}
      >
        <p className="text-ink-2">使用这个令牌的程序会立刻无法访问。</p>
      </ConfirmDialog>

      <ConfirmDialog
        open={rotateOpen}
        title="轮换主密钥"
        confirmLabel="轮换"
        busy={busy}
        onClose={() => setRotateOpen(false)}
        onConfirm={async () => {
          if (await run(() => api.rotateMasterKey(), '主密钥已轮换，全部凭证已用新密钥重新加密')) setRotateOpen(false)
        }}
      >
        <p className="text-ink-2">生成新的主密钥并重新加密全部凭证。旧密钥文件会保留为 master.key.old-时间戳，确认无误后可手动删除。</p>
      </ConfirmDialog>
    </>
  )
}
