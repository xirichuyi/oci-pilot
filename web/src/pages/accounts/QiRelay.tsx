import { useEffect, useRef, useState } from 'react'
import { CheckCircle2, Loader2, XCircle } from 'lucide-react'
import { deliverQuickImport } from '../../api'
import { errMsg } from '../../lib/hooks'
import { PasteImportData } from './QuickImport'

/** Console hosts allowed to hand a key over to this window. */
function fromConsole(origin: string) {
  try {
    const h = new URL(origin).hostname
    return /(^|\.)(oraclecloud\.com|oracle\.com)$/.test(h) && origin.startsWith('https://')
  } catch {
    return false
  }
}

/**
 * Opened by the bookmarklet when the console's CSP blocks direct requests to the panel:
 * receives the key by postMessage and delivers it to the quick-import session.
 * Works without the panel login (the session token is the credential).
 */
export function QiRelay({ token }: { token: string }) {
  const [state, setState] = useState<{ kind: 'wait' | 'busy' | 'ok' | 'err'; text: string }>({ kind: 'wait', text: '等待控制台页面发送数据…' })
  const got = useRef(false)

  useEffect(() => {
    const on = async (ev: MessageEvent) => {
      const d = ev.data
      if (!fromConsole(ev.origin) || !d || d.type !== 'oci-pilot-qi' || d.token !== token || !d.payload) return
      const reply = (msg: object) => (ev.source as Window | null)?.postMessage({ type: 'oci-pilot-qi-result', ...msg }, ev.origin)
      reply({ received: true })
      if (got.current) return
      got.current = true
      setState({ kind: 'busy', text: '已收到，正在验证密钥…' })
      try {
        const acc = await deliverQuickImport(token, { ...d.payload, source: 'bookmarklet' }, (n) =>
          setState({ kind: 'busy', text: `新密钥还没生效，10 秒后重试（${n}）…` }),
        )
        setState({ kind: 'ok', text: `导入成功：${acc.tenancy_name || acc.name}。可以关闭这个窗口了。` })
        reply({ ok: true, account: { name: acc.name, tenancy_name: acc.tenancy_name } })
      } catch (e) {
        got.current = false
        setState({ kind: 'err', text: errMsg(e) })
        reply({ error: errMsg(e) })
      }
    }
    window.addEventListener('message', on)
    return () => window.removeEventListener('message', on)
  }, [token])

  const Icon = state.kind === 'ok' ? CheckCircle2 : state.kind === 'err' ? XCircle : Loader2
  return (
    <div className="flex min-h-screen items-center justify-center bg-bg p-6">
      <div className="card w-full max-w-[460px] p-6">
        <h1 className="font-display text-[20px] font-semibold">OCI Pilot 快捷导入</h1>
        <p className={`mt-3 flex items-start gap-2 text-[13.5px] ${state.kind === 'ok' ? 'text-good' : state.kind === 'err' ? 'text-bad' : 'text-ink-2'}`}>
          <Icon className={`mt-0.5 h-4 w-4 shrink-0 ${state.kind === 'wait' || state.kind === 'busy' ? 'animate-spin' : ''}`} />
          {state.text}
        </p>
        {state.kind === 'wait' && !window.opener && (
          <div className="mt-4 text-[12.5px] text-ink-3">
            <p className="mb-2">这个窗口和控制台页面失去了联系（控制台的安全策略可能切断了窗口关联）。请在控制台的脚本窗口点「复制导入数据」，粘贴到这里：</p>
            <PasteImportData onDone={(a) => setState({ kind: 'ok', text: `导入成功：${a.tenancy_name || a.name}。可以关闭这个窗口了。` })} />
          </div>
        )}
      </div>
    </div>
  )
}
