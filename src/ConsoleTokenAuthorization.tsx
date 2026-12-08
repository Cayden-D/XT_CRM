import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle, KeyRound, LoaderCircle, X } from 'lucide-react'
import { ApiError, request } from './api'

type Connection={id:string;name:string;aliId?:string|null}
type WorkspaceShops={data:Array<{aliId:string;label:string;connectionId?:string|null;status?:string|null}>;defaultAliId:string|null;restricted:boolean;canAddShop?:boolean}
export default function ConsoleTokenAuthorization({connection,close,saved}:{connection?:Connection|null;close:()=>void;saved:()=>void}){
  const [token,setToken]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[diagnostic,setDiagnostic]=useState(''),[name,setName]=useState(connection?.name??'')
  const [shops,setShops]=useState<WorkspaceShops['data']>([]),[aliId,setAliId]=useState(''),[loadingShops,setLoadingShops]=useState(true),[shopLoadFailed,setShopLoadFailed]=useState(false),[reload,setReload]=useState(0)
  const [canAddShop,setCanAddShop]=useState(false),[manual,setManual]=useState(false),[newAliId,setNewAliId]=useState('')
  const dialog=useRef<HTMLElement>(null),secret=useRef<HTMLInputElement>(null)
  const title=`商品应用 Token ${connection?'更新':'保存'}`
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,scroll=document.body.style.overflow
    document.body.style.overflow='hidden';secret.current?.focus()
    return()=>{document.body.style.overflow=scroll;previous?.focus()}
  },[])
  useEffect(()=>{
    let active=true
    setLoadingShops(true);setShopLoadFailed(false);setError('')
    void request<WorkspaceShops>('/api/integrations/1688/authorizations/token/shops').then(result=>{
      if(!active)return
      setShops(result.data);setAliId(connection?.aliId??'');setCanAddShop(result.canAddShop===true)
      if(!dialog.current?.contains(document.activeElement))secret.current?.focus()
    }).catch(cause=>{if(active){setShopLoadFailed(true);setError(cause instanceof Error?cause.message:'工作区店铺配置读取失败，请重试。')}}).finally(()=>{if(active)setLoadingShops(false)})
    return()=>{active=false}
  },[connection?.aliId,reload])
  const available=shops.filter(shop=>!shop.connectionId||shop.connectionId===connection?.id)
  async function submit(e:FormEvent){
    e.preventDefault();if(busy||loadingShops||shopLoadFailed||(manual&&!/^[1-9]\d{0,29}$/.test(newAliId.trim())))return
    setBusy(true);setError('');setDiagnostic('')
    try{
      const chosenId=manual?newAliId.trim():aliId
      await request('/api/integrations/1688/authorizations/token',{method:'POST',body:JSON.stringify({token:token.trim(),...(name.trim()?{name:name.trim()}:{}),...(chosenId?{aliId:chosenId}:{}),...(manual?{addShop:true}:{}),...(connection?{connectionId:connection.id}:{})})})
      setToken('');saved()
    }catch(cause){
      setError(cause instanceof Error?cause.message:'Token 保存失败，请重试。')
      const details=cause instanceof ApiError?cause.details:null
      if(details&&typeof details==='object'&&'requestId' in details&&typeof details.requestId==='string'&&/^[A-Za-z0-9-]{1,80}$/.test(details.requestId))setDiagnostic(details.requestId)
      setBusy(false)
    }
  }
  return <div className="dialog-layer shop-dialog"><button className="drawer-scrim" aria-label="关闭 Token 保存" disabled={busy} onClick={close}/><section ref={dialog} className="shop-modal" role="dialog" aria-modal="true" aria-label={title} onKeyDown={e=>{
    if(e.key==='Escape'&&!busy){e.preventDefault();close()}
    if(e.key!=='Tab')return
    const fields=[...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),select:not(:disabled)')??[]]
    if(e.shiftKey&&document.activeElement===fields[0]){e.preventDefault();fields.at(-1)?.focus()}
    else if(!e.shiftKey&&document.activeElement===fields.at(-1)){e.preventDefault();fields[0]?.focus()}
  }}><header><h2>{title}</h2><button title="关闭" aria-label="关闭 Token 保存" disabled={busy} onClick={close}><X size={18}/></button></header>
    <form onSubmit={e=>void submit(e)}><div className="shop-modal-body">
      {connection&&<p>更新店铺：<b>{connection.name}</b></p>}
      <p>在 1688 开放平台当前应用的「多用户授权」中，复制用户已确认授权后的「已授权token」。</p>
      {!manual&&shops.length>0&&<label>所属店铺<select aria-label="所属店铺" required value={aliId} disabled={busy||Boolean(connection?.aliId)} onChange={e=>setAliId(e.target.value)}><option value="">请选择工作区店铺</option>{shops.map(shop=><option key={shop.aliId} value={shop.aliId} disabled={Boolean(shop.connectionId&&shop.connectionId!==connection?.id)}>{shop.label} · {shop.aliId}{shop.connectionId&&shop.connectionId!==connection?.id?'（已保存，请从原记录更新）':''}</option>)}</select></label>}
      {!connection&&canAddShop&&!loadingShops&&!shopLoadFailed&&<button type="button" className="shop-button" disabled={busy} onClick={()=>{setManual(v=>!v);setError('');setDiagnostic('')}}>{manual?'从已有店铺选择':'手动添加新店铺'}</button>}
      {manual&&<><label>1688 主账号数字 ID<input aria-label="1688 主账号数字 ID" value={newAliId} required pattern="[1-9][0-9]{0,29}" maxLength={30} inputMode="numeric" autoComplete="off" disabled={busy} onChange={e=>setNewAliId(e.target.value)} placeholder="填写此 Token 对应的主账号数字 ID"/></label><p className="shop-note">将此店铺添加到当前工作区。请填写 Token 对应的 1688 主账号数字 ID，不要填写商品 ID 或店铺名称。系统仅保存本地归属和 Token；已归属其他工作区的账号不能在此添加。</p></>}
      {!manual&&shops.length>0&&<p className="shop-note">这里列出当前工作区已授权的店铺账号。请选择 Token 实际所属的店铺，系统按此归属保存商品与任务。</p>}
      {!manual&&shops.length>0&&<p className="shop-note">支持同时保存多个店铺。新增请选择尚未保存的所属账号；更新已有店铺请从原记录点“更新 Token”。店铺名称仅用于显示，不决定账号归属。</p>}
      {!connection&&!manual&&shops.length>0&&!available.length&&<p className="shop-note" role="status">当前工作区的店铺账号均已保存。{canAddShop?'列表外的店铺可点击“手动添加新店铺”；已有店铺请从原记录更新 Token。':'新增其他账号需先由管理员加入工作区授权范围。'}</p>}
      <label>店铺名称（可选）<input aria-label="店铺名称（可选）" value={name} maxLength={100} disabled={busy} onChange={e=>setName(e.target.value)} placeholder="例如：本公司现货店铺"/></label>
      <label>已授权 Token<input ref={secret} aria-label="已授权 Token" type="password" value={token} required minLength={16} maxLength={2048} autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={busy} onChange={e=>setToken(e.target.value)} placeholder="粘贴控制台的已授权token"/></label>
      <p className="shop-note">此 Token 已在平台完成授权。系统仅加密保存，调用商品 API 时直接携带；不再请求平台授权或刷新令牌。更新时请填写当前店铺的 Token。</p>
      {error&&<p className="shop-local-error" role="alert"><AlertCircle size={15}/>{error}</p>}
      {shopLoadFailed&&<button type="button" className="shop-button" onClick={()=>setReload(value=>value+1)}>重新读取店铺</button>}
      {diagnostic&&<p className="shop-note">诊断编号：{diagnostic}。排查时请提供此编号及错误代码，无需提供 Token。</p>}
    </div><footer><button type="button" className="shop-button" disabled={busy} onClick={close}>取消</button><button type="submit" className="shop-button primary" disabled={busy||loadingShops||shopLoadFailed||!token.trim()||(manual?!/^[1-9]\d{0,29}$/.test(newAliId.trim()):shops.length>0&&!aliId)}>{busy||loadingShops?<LoaderCircle size={16} className="spin"/>:<KeyRound size={16}/>}{connection?'更新 Token':'保存 Token'}</button></footer></form>
  </section></div>
}
