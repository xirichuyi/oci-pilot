import { useCallback, useEffect, useRef, useState } from 'react'
import { Bookmark, CheckCircle2, Copy, Loader2, RefreshCw, Terminal, TriangleAlert } from 'lucide-react'
import { api, deliverQuickImport, type AccountSummary } from '../../api'
import { copyText, errMsg } from '../../lib/hooks'
import { Tabs } from '../../ui/bits'
import { useToast } from '../../ui/toast'
import { bookmarkletHref, consoleSnippet } from './consoleBookmarklet'

type Status = Awaited<ReturnType<typeof api.quickImportStatus>>

function isPrivateHost(h: string) {
  return /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$|.*\.local$)/.test(h)
}

function Steps({ items }: { items: React.ReactNode[] }) {
  return (
    <ol className="space-y-2 text-[13px]">
      {items.map((it, i) => (
        <li key={i} className="flex gap-2.5">
          <span className="mt-[1px] flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-surface-3 text-[11px] font-semibold text-ink-2">{i + 1}</span>
          <div className="min-w-0 flex-1">{it}</div>
        </li>
      ))}
    </ol>
  )
}

function CodeBox({ text, label = '复制' }: { text: string; label?: string }) {
  const toast = useToast()
  return (
    <div className="mt-1.5 flex items-stretch gap-2">
      <code className="mono min-w-0 flex-1 overflow-x-auto whitespace-nowrap rounded-[8px] border border-line bg-surface-2 px-2.5 py-2 text-[11.5px]">{text}</code>
      <button className="btn shrink-0" onClick={() => copyText(text).then(() => toast('已复制'))}>
        <Copy /> {label}
      </button>
    </div>
  )
}

/** Parses data copied by the bookmarklet's "复制导入数据" button. */
function parsePasted(s: string): { token: string; ini_config: string; private_key_pem: string } | null {
  try {
    const d = JSON.parse(s.trim())
    if (typeof d.oci_pilot_qi === 'string' && typeof d.ini_config === 'string' && typeof d.private_key_pem === 'string') {
      return { token: d.oci_pilot_qi, ini_config: d.ini_config, private_key_pem: d.private_key_pem }
    }
  } catch {
    /* not JSON */
  }
  return null
}

export function PasteImportData({ onDone }: { onDone: (a: AccountSummary) => void }) {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState('')
  const [err, setErr] = useState('')
  const data = parsePasted(text)
  const go = async () => {
    if (!data) return
    setErr('')
    setBusy('正在验证…')
    try {
      const acc = await deliverQuickImport(data.token, { ini_config: data.ini_config, private_key_pem: data.private_key_pem, source: 'paste' }, (n) =>
        setBusy(`新密钥还没生效，10 秒后重试（${n}）…`),
      )
      setText('')
      onDone(acc)
    } catch (e) {
      setErr(errMsg(e))
    } finally {
      setBusy('')
    }
  }
  return (
    <div>
      <textarea
        className="textarea mono"
        rows={3}
        style={{ fontSize: 11 }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder='{"oci_pilot_qi":"…","ini_config":"…","private_key_pem":"…"}'
      />
      <div className="mt-1.5 flex items-center gap-2">
        <button className="btn" disabled={!data || !!busy} onClick={go}>
          {busy ? <Loader2 className="animate-spin" /> : <CheckCircle2 />} 导入
        </button>
        <span className={`text-[12px] ${err ? 'text-bad' : 'text-ink-3'}`}>{err || busy || (text.trim() && !data ? '不是书签脚本复制出来的数据' : '')}</span>
      </div>
    </div>
  )
}

export function QuickImport({ onImported }: { onImported: (a: AccountSummary) => void }) {
  const toast = useToast()
  const [method, setMethod] = useState<'cloudshell' | 'bookmarklet'>('cloudshell')
  const [session, setSession] = useState<{ token: string; command: string } | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [createErr, setCreateErr] = useState('')
  const linkRef = useRef<HTMLAnchorElement>(null)
  const origin = window.location.origin
  const privateHost = isPrivateHost(window.location.hostname)

  const create = useCallback(async () => {
    setCreateErr('')
    setStatus(null)
    try {
      const s = await api.quickImportCreate(origin)
      setSession({ token: s.token, command: s.command })
    } catch (e) {
      setCreateErr(errMsg(e))
    }
  }, [origin])

  useEffect(() => {
    create()
  }, [create])

  // React refuses javascript: URLs in JSX, so set the bookmarklet's href directly.
  useEffect(() => {
    if (linkRef.current && session) linkRef.current.setAttribute('href', bookmarkletHref(origin, session.token))
  }, [session, origin, method])

  const done = status?.status === 'done'
  useEffect(() => {
    if (!session || done) return
    let stop = false
    const poll = async () => {
      try {
        const s = await api.quickImportStatus(session.token)
        if (stop) return
        setStatus(s)
        if (s.status === 'done' && s.account) {
          toast(`已导入「${s.account.tenancy_name || s.account.name}」${s.account.user_email ? `（${s.account.user_email}）` : ''}`)
          onImported(s.account)
        }
      } catch {
        /* keep polling */
      }
    }
    poll()
    const t = setInterval(poll, 2500)
    return () => {
      stop = true
      clearInterval(t)
    }
  }, [session, done, onImported, toast])

  const st = status?.status
  const left = status?.expires_in ?? 1800
  const banner =
    st === 'importing' ? (
      <span className="flex items-center gap-1.5 text-accent">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> 已收到密钥，正在验证{status?.attempts && status.attempts > 1 ? `（第 ${status.attempts} 次，新密钥生效需要几十秒）` : '…'}
      </span>
    ) : st === 'failed' ? (
      <span className="text-bad">导入失败：{status?.error}</span>
    ) : st === 'expired' ? (
      <span className="text-warn">导入链接已过期</span>
    ) : st === 'done' ? (
      <span className="flex items-center gap-1.5 text-good">
        <CheckCircle2 className="h-3.5 w-3.5" /> 导入成功
      </span>
    ) : (
      <span className="flex items-center gap-1.5 text-ink-3">
        <Loader2 className="h-3.5 w-3.5 animate-spin" /> 等待控制台那边完成…（链接 {Math.ceil(left / 60)} 分钟内有效，只能用一次）
        {status?.error && <span className="text-warn">上次尝试：{status.error}</span>}
      </span>
    )

  return (
    <div className="space-y-4">
      <p className="text-[13px] text-ink-2">
        登录云控制台后一键创建 API 密钥并导入，不用手动下载私钥、复制配置。只会<b>新增</b>一个 API 密钥，不会改动已有的密钥；每个用户最多 3 个 API 密钥。
      </p>
      <Tabs
        value={method}
        onChange={setMethod}
        tabs={[
          { id: 'cloudshell', label: 'Cloud Shell 命令（推荐）' },
          { id: 'bookmarklet', label: '书签脚本（实验）' },
        ]}
      />

      {createErr && <p className="text-[12.5px] text-bad">{createErr}</p>}

      {session && method === 'cloudshell' && (
        <>
          {privateHost && (
            <p className="flex gap-1.5 rounded-[8px] bg-warn-soft px-3 py-2 text-[12.5px] text-warn">
              <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              当前面板地址 {origin} 是内网地址，Cloud Shell 连不上。请用公网地址打开面板后再生成命令，或改用书签脚本。
            </p>
          )}
          <Steps
            items={[
              <>登录云控制台，点击右上角的「Cloud Shell」图标（<Terminal className="inline h-3.5 w-3.5" />），等终端准备好。</>,
              <>
                复制下面的命令，粘贴到 Cloud Shell 里回车：
                <CodeBox text={session.command} />
              </>,
              <>看到「导入成功」后回到这里，账号会自动出现在列表里。新密钥生效通常要等几十秒，命令会自动重试。</>,
            ]}
          />
        </>
      )}

      {session && method === 'bookmarklet' && (
        <>
          <p className="text-[12.5px] text-ink-3">
            书签脚本在控制台页面里生成密钥、自动填入公钥并读取配置。控制台改版可能导致自动填写失效，这时脚本窗口里可以手动复制公钥、粘贴配置。
          </p>
          <Steps
            items={[
              <>
                把这个按钮拖到浏览器书签栏：
                <div className="mt-1.5 flex flex-wrap items-center gap-2">
                  <a
                    ref={linkRef}
                    className="btn btn-primary cursor-grab"
                    onClick={(e) => {
                      e.preventDefault()
                      toast('请把按钮拖到书签栏，在控制台页面点击它', { isErr: true })
                    }}
                  >
                    <Bookmark /> 导入到 OCI Pilot
                  </a>
                  <button className="btn" onClick={() => copyText(consoleSnippet(origin, session.token)).then(() => toast('脚本已复制'))}>
                    <Copy /> 复制脚本
                  </button>
                </div>
                <p className="mt-1 text-[12px] text-ink-3">书签只能用一次。如果书签点了没反应，打开控制台页面的开发者工具（F12 → Console），粘贴「复制脚本」的内容回车。</p>
              </>,
              <>登录云控制台，打开右上角头像 →「我的配置文件」→「API 密钥」→「添加 API 密钥」，选择「粘贴公共密钥」。</>,
              <>点击书签。脚本会生成密钥并填入公钥，然后点控制台里的「添加」。</>,
              <>出现「配置文件预览」后脚本会自动读取并发送到面板，这里会显示导入结果。</>,
            ]}
          />
          <details className="rounded-[10px] border border-line px-3 py-2 text-[12.5px]">
            <summary className="cursor-pointer text-ink-2">脚本提示「复制导入数据」？粘贴到这里</summary>
            <div className="mt-2">
              <PasteImportData onDone={(a) => onImported(a)} />
            </div>
          </details>
        </>
      )}

      {session && (
        <div className="flex items-center justify-between gap-3 rounded-[10px] border border-line bg-surface-2 px-3 py-2.5 text-[12.5px]">
          <div className="min-w-0">{banner}</div>
          {(st === 'failed' || st === 'expired') && (
            <button className="btn btn-sm shrink-0" onClick={create}>
              <RefreshCw /> 重新生成
            </button>
          )}
        </div>
      )}
    </div>
  )
}
