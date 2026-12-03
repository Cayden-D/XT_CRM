import { useEffect, useRef, useState } from 'react'
import { AlertCircle, LoaderCircle, Trash2, X } from 'lucide-react'

export type DeleteImpact = { removes: string[]; blocked: string | null; preserves?:string }
const message = (cause: unknown) => cause instanceof Error ? cause.message : '操作未完成，请稍后重试。'

/**
 * Confirms deleting a disabled shop connection: lists what goes with it (re-syncable data) or why it cannot go
 * (work that must be kept), as the server will decide the same way.
 */
export default function ConnectionDelete({ name, account, impact, remove, close, done, disableFirst=false }: {
  name: string; account: string | null; impact: () => Promise<DeleteImpact>; remove: () => Promise<unknown>; close: () => void; done: () => void; disableFirst?:boolean
}) {
  const [data, setData] = useState<DeleteImpact | null>(null), [busy, setBusy] = useState(false), [error, setError] = useState('')
  useEffect(() => { let live = true; impact().then(r => live && setData(r)).catch(cause => live && setError(message(cause))); return () => { live = false } }, [impact])
  const dialog=useRef<HTMLElement>(null),cancel=useRef<HTMLButtonElement>(null)
  useEffect(()=>{const previous=document.activeElement as HTMLElement|null,overflow=document.body.style.overflow;document.body.style.overflow='hidden';cancel.current?.focus();return()=>{document.body.style.overflow=overflow;previous?.focus()}},[])
  async function confirm() { setBusy(true); setError(''); try { await remove(); done() } catch (cause) { setError(message(cause)) } finally { setBusy(false) } }
  return <div className="dialog-layer shop-dialog"><button className="drawer-scrim" disabled={busy} onClick={close} aria-label="关闭对话框" />
    <section ref={dialog} role="dialog" aria-modal="true" aria-label="删除店铺连接" className="shop-modal" onKeyDown={event=>{
      if(event.key==='Escape'&&!busy){event.preventDefault();close()}
      if(event.key!=='Tab')return
      const fields=[...dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled)')??[]]
      if(event.shiftKey&&document.activeElement===fields[0]){event.preventDefault();fields.at(-1)?.focus()}
      else if(!event.shiftKey&&document.activeElement===fields.at(-1)){event.preventDefault();fields[0]?.focus()}
    }}><header><h2>删除店铺连接</h2><button title="关闭" disabled={busy} onClick={close}><X size={18} /></button></header>
      <div className="shop-modal-body">
        <p><strong>{name}</strong>{account && <small className="connection-delete-account">{account}</small>}</p>
        {!data && !error && <p className="shop-note"><LoaderCircle size={14} className="spin" /> 正在检查这个连接的数据…</p>}
        {data?.blocked && <p className="shop-local-error"><AlertCircle size={15} />{data.blocked}</p>}
        {data && !data.blocked && <>
          {disableFirst&&<p>确认后将先停用此连接，再删除系统内的店铺记录。</p>}
          <p>删除后无法恢复。{data.removes.length ? '以下本地数据会一起删除：' : '这个连接没有关联数据。'}</p>
          {data.removes.length > 0 && <ul className="connection-delete-list">{data.removes.map(line => <li key={line}>{line}</li>)}</ul>}
          <p className="shop-note">{data.preserves??'调用记录会保留；店铺在 1688 上的商品和订单不受影响。'}</p>
        </>}
        {error && <p className="shop-local-error" role="alert"><AlertCircle size={15} />{error}</p>}
      </div>
      <footer><button ref={cancel} className="shop-button" disabled={busy} onClick={close}>{data?.blocked ? '知道了' : '取消'}</button>
        {!data?.blocked && <button className="shop-button danger" disabled={!data || busy} onClick={() => void confirm()}>{busy ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />}{disableFirst?'停用并删除':'删除连接'}</button>}</footer>
    </section></div>
}
