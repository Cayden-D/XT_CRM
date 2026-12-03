import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle, LoaderCircle, Save, X } from 'lucide-react'
import { renameShopConnection } from './1688Api'

export default function ConnectionRename({connection,close,saved}:{connection:{id:string;name:string};close:()=>void;saved:()=>void}){
  const [name,setName]=useState(connection.name),[busy,setBusy]=useState(false),[error,setError]=useState('')
  const dialog=useRef<HTMLElement>(null),input=useRef<HTMLInputElement>(null)
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow
    document.body.style.overflow='hidden';input.current?.focus();input.current?.select()
    return()=>{document.body.style.overflow=overflow;previous?.focus()}
  },[])
  async function submit(event:FormEvent){
    event.preventDefault();if(busy||!name.trim())return
    setBusy(true);setError('')
    try{await renameShopConnection(connection.id,name.trim(),connection.name);saved()}
    catch(cause){setError(cause instanceof Error?cause.message:'店铺名称保存失败，请重试。');setBusy(false)}
  }
  return <div className="dialog-layer shop-dialog"><button className="drawer-scrim" disabled={busy} onClick={close} aria-label="关闭店铺改名"/>
    <section ref={dialog} className="shop-modal" role="dialog" aria-modal="true" aria-label="修改店铺名称" onKeyDown={event=>{
      if(event.key==='Escape'&&!busy){event.preventDefault();close()}
      if(event.key!=='Tab')return
      const fields=[...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled)')??[]]
      if(event.shiftKey&&document.activeElement===fields[0]){event.preventDefault();fields.at(-1)?.focus()}
      else if(!event.shiftKey&&document.activeElement===fields.at(-1)){event.preventDefault();fields[0]?.focus()}
    }}><header><h2>修改店铺名称</h2><button aria-label="关闭店铺改名" disabled={busy} onClick={close}><X size={18}/></button></header>
      <form onSubmit={event=>void submit(event)}><div className="shop-modal-body"><p className="shop-note">修改店铺在系统内的显示名称。</p>
        <label>店铺名称<input ref={input} aria-label="店铺名称" value={name} onChange={event=>setName(event.target.value)} required maxLength={100} disabled={busy}/></label>
        {error&&<p className="shop-local-error" role="alert"><AlertCircle size={15}/>{error}</p>}
      </div><footer><button className="shop-button" type="button" disabled={busy} onClick={close}>取消</button><button className="shop-button primary" disabled={busy||!name.trim()||name.trim()===connection.name}>{busy?<LoaderCircle size={16} className="spin"/>:<Save size={16}/>}保存名称</button></footer></form>
    </section></div>
}
