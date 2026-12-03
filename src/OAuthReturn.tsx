import { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, LoaderCircle } from 'lucide-react'
import { completePerformanceAuthorization } from './performanceApi'

/**
 * 1688 sends the browser back to the configured callback address (this site) with ?code=…&state=… after the shop owner
 * authorizes. This page finishes the authorization by itself — no copying of addresses — and returns to 店铺授权.
 * Only the performance app uses browser authorization. Old product callbacks are rejected locally.
 */
const KEY = 'crm:1688-authorization'
export const rememberAuthorization = () => { try { sessionStorage.setItem(KEY, 'performance') } catch { /* server validates the performance state */ } }
export const isAuthorizationReturn = (search = window.location.search) => { const q = new URLSearchParams(search); return (q.has('code') && q.has('state')) || (q.has('error') && q.has('state')) }

const SETTINGS = '#/settings/shops'
// The address bar already shows 店铺授权 (the code was taken out of it), and a same-address replace does not reload: reload then.
const backToSettings = () => {
  const target = `${window.location.origin}/${SETTINGS}`
  if (window.location.href === target) window.location.reload()
  else window.location.replace(target)
}

export default function OAuthReturn() {
  const [state, setState] = useState<{ kind: 'working' | 'done' | 'failed'; text: string }>({ kind: 'working', text: '正在完成 1688 授权…' })
  const started = useRef(false)
  useEffect(() => {
    if (started.current) return
    started.current = true
    const query = new URLSearchParams(window.location.search)
    // The callback address exactly as 1688 called it (the server checks it against the configured one).
    const callbackUrl = `${window.location.origin}${window.location.pathname}${window.location.search}`
    let app: string | null = null
    try { app = sessionStorage.getItem(KEY); sessionStorage.removeItem(KEY) } catch { /* ignore */ }
    // The code is single-use: take it out of the address bar at once, so a reload cannot send it again.
    window.history.replaceState(null, '', `${window.location.origin}/${SETTINGS}`)
    if (query.has('error')) { setState({ kind: 'failed', text: '已取消 1688 授权，未连接任何店铺。' }); return }
    if (app === 'product') { setState({ kind: 'failed', text: '商品应用已改为仅支持 Token 授权，请返回店铺授权页使用控制台的“已授权token”。' }); return }
    void completePerformanceAuthorization(callbackUrl).then(() => {
      setState({ kind: 'done', text: '绩效应用授权完成，请在店铺授权页点击「验证」确认主账号。正在返回…' })
      setTimeout(backToSettings, 1500)
    }).catch(cause => {
      setState({ kind: 'failed', text: cause instanceof Error ? cause.message : '授权未完成，请回到店铺授权页重新发起。' })
    })
  }, [])
  return <div className="app-loading oauth-return">
    {state.kind === 'working' ? <LoaderCircle size={28} className="spin" /> : state.kind === 'done' ? <CheckCircle2 size={28} color="#16a34a" /> : <AlertCircle size={28} color="#c2410c" />}
    <p>{state.text}</p>
    {state.kind === 'failed' && <button className="shop-button primary" onClick={backToSettings}>返回店铺授权</button>}
  </div>
}
