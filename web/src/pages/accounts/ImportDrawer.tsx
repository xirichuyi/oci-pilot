import { useCallback, useMemo, useState } from 'react'
import { CheckCircle2, FileUp, Plus, Upload, XCircle } from 'lucide-react'
import { api } from '../../api'
import { errMsg } from '../../lib/hooks'
import { Field, Tabs } from '../../ui/bits'
import { Drawer } from '../../ui/overlay'
import { useToast } from '../../ui/toast'
import { QuickImport } from './QuickImport'

function parseIni(text: string) {
  const out: Record<string, string> = {}
  for (const line of text.split(/\r?\n/)) {
    const t = line.trim()
    if (!t || t.startsWith('#') || t.startsWith('[')) continue
    const i = t.indexOf('=')
    if (i > 0) out[t.slice(0, i).trim().toLowerCase()] = t.slice(i + 1).split('#')[0].trim()
  }
  return out
}

const isPem = (s: string) => /BEGIN (RSA )?PRIVATE KEY/.test(s)

function DropText({
  label,
  value,
  onChange,
  placeholder,
  accept,
  status,
}: {
  label: string
  value: string
  onChange: (v: string) => void
  placeholder: string
  accept?: string
  status?: { ok: boolean; text: string } | null
}) {
  const [over, setOver] = useState(false)
  const read = (f?: File) => f && f.text().then(onChange)
  return (
    <div
      onDragOver={(e) => {
        e.preventDefault()
        setOver(true)
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault()
        setOver(false)
        read(e.dataTransfer.files[0])
      }}
    >
      <div className="mb-1.5 flex items-center justify-between">
        <span className="field-label mb-0">{label}</span>
        <label className="link inline-flex cursor-pointer items-center gap-1 text-[12px]">
          <Upload className="h-3 w-3" /> 选择文件
          <input type="file" accept={accept} className="hidden" onChange={(e) => read(e.target.files?.[0])} />
        </label>
      </div>
      <textarea
        rows={7}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className={`textarea mono ${over ? 'border-accent' : ''}`}
        style={{ fontSize: 11.5 }}
      />
      {status && (
        <p className={`mt-1 flex items-center gap-1 text-[12px] ${status.ok ? 'text-good' : 'text-warn'}`}>
          {status.ok ? <CheckCircle2 className="h-3 w-3" /> : <XCircle className="h-3 w-3" />}
          {status.text}
        </p>
      )}
    </div>
  )
}

export function ImportDrawer({ open, onClose, onImported }: { open: boolean; onClose: () => void; onImported: () => void }) {
  const toast = useToast()
  const [mode, setMode] = useState<'console' | 'single' | 'batch'>('console')
  const [name, setName] = useState('')
  const [ini, setIni] = useState('')
  const [pem, setPem] = useState('')
  const [ssh, setSsh] = useState('')
  const [proxy, setProxy] = useState('')
  const [files, setFiles] = useState<{ stem: string; ini?: string; pem?: string }[]>([])
  const [over, setOver] = useState(false)
  const [busy, setBusy] = useState(false)

  const parsed = useMemo(() => parseIni(ini), [ini])
  const iniOk = Boolean(parsed.user && parsed.fingerprint && parsed.tenancy && parsed.region)
  const missing = ['user', 'fingerprint', 'tenancy', 'region'].filter((k) => !parsed[k])
  const ready = files.filter((f) => f.ini && f.pem)

  const loadFiles = async (list: FileList | null) => {
    if (!list?.length) return
    const map = new Map(files.map((f) => [f.stem, { ...f }]))
    for (const f of Array.from(list)) {
      const content = await f.text()
      const stem = f.name.replace(/\.(pem|key|conf|cfg|ini|txt|config)$/i, '')
      const entry = map.get(stem) ?? { stem }
      if (isPem(content)) entry.pem = content
      else if (/tenancy\s*=/.test(content)) entry.ini = content
      map.set(stem, entry)
    }
    setFiles(Array.from(map.values()))
  }

  const reset = () => {
    setName('')
    setIni('')
    setPem('')
    setFiles([])
  }

  const submit = async () => {
    setBusy(true)
    try {
      if (mode === 'single') {
        const a = await api.addAccount({ name: name.trim() || undefined, ini_config: ini, private_key_pem: pem, default_ssh_pub_key: ssh.trim() || undefined, proxy: proxy.trim() || undefined })
        toast(`已导入「${a.tenancy_name || a.name}」${a.user_email ? `（${a.user_email}）` : ''}`)
      } else {
        const res = await api.batchAddAccounts(ready.map((f) => ({ ini_config: f.ini!, private_key_pem: f.pem!, default_ssh_pub_key: ssh.trim() || undefined, proxy: proxy.trim() || undefined })))
        toast(`成功导入 ${res.added.length} 个账号${res.failed.length ? `，失败 ${res.failed.length} 个：${res.failed.map((f) => `${f.name}（${f.error}）`).join('；')}` : ''}`, {
          isErr: res.added.length === 0,
        })
        if (!res.added.length) return
      }
      reset()
      onImported()
      onClose()
    } catch (e) {
      toast(errMsg(e), { isErr: true })
    } finally {
      setBusy(false)
    }
  }

  const quickDone = useCallback(() => {
    onImported()
    onClose()
  }, [onImported, onClose])

  const canSubmit = mode === 'single' ? iniOk && isPem(pem) : ready.length > 0

  return (
    <Drawer
      open={open}
      onClose={onClose}
      width={640}
      title="导入账号"
      description="使用 OCI API 签名密钥导入。导入前会验证密钥能否登录，并自动获取租户名、邮箱、已订阅区域和账号类型；私钥加密存储。"
      footer={
        <>
          <button className="btn" onClick={onClose}>
            取消
          </button>
          {mode !== 'console' && (
            <button className="btn btn-primary" onClick={submit} disabled={busy || !canSubmit}>
              <Plus /> {busy ? '验证并导入中…' : mode === 'single' ? '验证并导入' : `导入 ${ready.length} 个账号`}
            </button>
          )}
        </>
      }
    >
      <Tabs
        value={mode}
        onChange={setMode}
        tabs={[
          { id: 'console', label: '从控制台快捷导入' },
          { id: 'single', label: '单个导入' },
          { id: 'batch', label: '批量导入（多文件）' },
        ]}
      />

      {mode === 'console' ? (
        open && <QuickImport onImported={quickDone} />
      ) : mode === 'single' ? (
        <div className="space-y-4">
          <DropText
            label="OCI 配置（~/.oci/config）"
            value={ini}
            onChange={setIni}
            placeholder={'[DEFAULT]\nuser=ocid1.user.oc1..\nfingerprint=aa:bb:..\ntenancy=ocid1.tenancy.oc1..\nregion=ap-tokyo-1'}
            status={ini.trim() ? (iniOk ? { ok: true, text: `已识别区域 ${parsed.region}` } : { ok: false, text: `缺少 ${missing.join('、')}` }) : null}
          />
          <DropText
            label="API 私钥（.pem）"
            value={pem}
            onChange={setPem}
            accept=".pem,.key"
            placeholder={'-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----'}
            status={pem.trim() ? (isPem(pem) ? { ok: true, text: '私钥格式正确' } : { ok: false, text: '没有找到 BEGIN PRIVATE KEY' }) : null}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="备注名" hint="留空则使用租户名">
              <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field label="默认 SSH 公钥" hint="抢机和重装时默认注入">
              <input className="input mono" value={ssh} onChange={(e) => setSsh(e.target.value)} placeholder="ssh-ed25519 AAAA…" />
            </Field>
            <Field label="出口代理（可选）" hint="该账号的 API 请求经过此代理" className="sm:col-span-2">
              <input className="input mono" value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="socks5h://user:pass@host:1080" />
            </Field>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          <label
            onDragOver={(e) => {
              e.preventDefault()
              setOver(true)
            }}
            onDragLeave={() => setOver(false)}
            onDrop={(e) => {
              e.preventDefault()
              setOver(false)
              loadFiles(e.dataTransfer.files)
            }}
            className={`flex cursor-pointer flex-col items-center rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors ${
              over ? 'border-accent bg-accent-soft' : 'border-line-strong hover:border-ink-3'
            }`}
          >
            <FileUp className="mb-2 h-7 w-7 text-accent" />
            <span className="font-medium">把多个配置文件和 .pem 私钥一起拖到这里</span>
            <span className="mt-1 text-[12px] text-ink-3">按文件名自动配对，例如 tokyo.conf + tokyo.pem。也可以点击选择。</span>
            <input type="file" multiple className="hidden" onChange={(e) => loadFiles(e.target.files)} />
          </label>

          {files.length > 0 && (
            <div className="overflow-hidden rounded-lg border border-line">
              <table className="tbl">
                <thead>
                  <tr>
                    <th>文件名</th>
                    <th>配置</th>
                    <th>私钥</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {files.map((f) => (
                    <tr key={f.stem}>
                      <td className="mono">{f.stem}</td>
                      <td>{f.ini ? <CheckCircle2 className="h-4 w-4 text-good" /> : <XCircle className="h-4 w-4 text-ink-3" />}</td>
                      <td>{f.pem ? <CheckCircle2 className="h-4 w-4 text-good" /> : <XCircle className="h-4 w-4 text-ink-3" />}</td>
                      <td className="text-right">
                        <button type="button" className="link text-[12px]" onClick={() => setFiles(files.filter((x) => x.stem !== f.stem))}>
                          移除
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <Field label="默认 SSH 公钥（应用于本次导入的全部账号）">
            <input className="input mono" value={ssh} onChange={(e) => setSsh(e.target.value)} placeholder="ssh-ed25519 AAAA…" />
          </Field>
          <Field label="出口代理（可选，应用于本次导入的全部账号）" hint="建议每个账号用不同代理，导入后可在账号「编辑」里单独修改">
            <input className="input mono" value={proxy} onChange={(e) => setProxy(e.target.value)} placeholder="socks5h://user:pass@host:1080" />
          </Field>
        </div>
      )}
    </Drawer>
  )
}
