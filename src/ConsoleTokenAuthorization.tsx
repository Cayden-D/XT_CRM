import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle, KeyRound, LoaderCircle, X } from 'lucide-react'
import { ApiError, request } from './api'

type Connection={id:string;name:string}
export default function ConsoleTokenAuthorization({connection,close,saved}:{connection?:Connection|null;close:()=>void;saved:()=>void}){
  const [token,setToken]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[diagnostic,setDiagnostic]=useState('')
  const dialog=useRef<HTMLElement>(null),secret=useRef<HTMLInputElement>(null)
  const title=`商品应用 Token ${connection?'更新':'授权'}`
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,scroll=document.body.style.overflow
    document.body.style.overflow='hidden';secret.current?.focus()
    return()=>{document.body.style.overflow=scroll;previous?.focus()}
  },[])
  async function submit(e:FormEvent){
    e.preventDefault();if(busy)return
    setBusy(true);setError('');setDiagnostic('')
    try{
      await request('/api/integrations/1688/authorizations/token',{method:'POST',body:JSON.stringify({token:token.trim(),...(connection?{connectionId:connection.id}:{})})})
      setToken('');saved()
    }catch(cause){
      setError(cause instanceof Error?cause.message:'Token 验证失败，请重试。')
      const details=cause instanceof ApiError?cause.details:null
      if(details&&typeof details==='object'&&'requestId' in details&&typeof details.requestId==='string'&&/^[A-Za-z0-9-]{1,80}$/.test(details.requestId))setDiagnostic(details.requestId)
      setBusy(false)
    }
  }
  return <div className="dialog-layer shop-dialog"><button className="drawer-scrim" aria-label="关闭 Token 授权" disabled={busy} onClick={close}/><section ref={dialog} className="shop-modal" role="dialog" aria-modal="true" aria-label={title} onKeyDown={e=>{
    if(e.key==='Escape'&&!busy){e.preventDefault();close()}
    if(e.key!=='Tab')return
    const fields=[...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')??[]]
    if(e.shiftKey&&document.activeElement===fields[0]){e.preventDefault();fields.at(-1)?.focus()}
    else if(!e.shiftKey&&document.activeElement===fields.at(-1)){e.preventDefault();fields[0]?.focus()}
  }}><header><h2>{title}</h2><button title="关闭" aria-label="关闭 Token 授权" disabled={busy} onClick={close}><X size={18}/></button></header>
    <form onSubmit={e=>void submit(e)}><div className="shop-modal-body">
      {connection&&<p>更新店铺：<b>{connection.name}</b></p>}
      <p>在 1688 开放平台当前应用的「多用户授权」中，复制用户已确认授权后的「已授权token」。</p>
      <label>已授权 Token<input ref={secret} aria-label="已授权 Token" type="password" value={token} required minLength={16} maxLength={2048} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} onChange={e=>setToken(e.target.value)} placeholder="粘贴控制台的已授权token"/></label>
      <p className="shop-note">请使用商品应用的 Token。系统验证所属账号后建立连接，Token 由服务器加密保存；有效期由平台管理。</p>
      {error&&<p className="shop-local-error" role="alert"><AlertCircle size={15}/>{error}</p>}
      {diagnostic&&<p className="shop-note">诊断编号：{diagnostic}。排查时请提供此编号及错误代码，无需提供 Token。</p>}
    </div><footer><button type="button" className="shop-button" disabled={busy} onClick={close}>取消</button><button type="submit" className="shop-button primary" disabled={busy||!token.trim()}>{busy?<LoaderCircle size={16} className="spin"/>:<KeyRound size={16}/>}验证并{connection?'更新':'授权'}</button></footer></form>
  </section></div>
}
