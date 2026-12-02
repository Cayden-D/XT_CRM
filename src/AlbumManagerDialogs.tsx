import { useEffect,useRef,useState,type FormEvent,type ReactNode } from 'react'
import { AlertCircle,ExternalLink,LoaderCircle,Upload,X } from 'lucide-react'
import { ApiError } from './api'
import { fileToBase64 } from './imageApi'
import { createShopAlbum,uploadShopAlbumPhoto,type AlbumType,type ShopPhoto } from './albumManagerApi'

export function AlbumDialog({title,children,close,busy=false}:{title:string;children:ReactNode;close:()=>void;busy?:boolean}){
 const ref=useRef<HTMLElement>(null)
 useEffect(()=>{const previous=document.activeElement as HTMLElement|null,scroll=document.body.style.overflow;document.body.style.overflow='hidden';ref.current?.querySelector<HTMLElement>('input,button')?.focus();return()=>{document.body.style.overflow=scroll;previous?.focus()}},[])
 return <div className="dialog-layer shop-dialog"><button className="drawer-scrim" disabled={busy} aria-label="关闭相册对话框" onClick={close}/><section className="shop-modal am-modal" ref={ref} role="dialog" aria-modal="true" aria-label={title} onKeyDown={e=>{
  if(e.key==='Escape'&&!busy){e.preventDefault();close()}
  if(e.key!=='Tab')return
  const fields=[...ref.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),textarea:not(:disabled),a[href]')??[]].filter(n=>n.getClientRects().length)
  if(!fields.length){e.preventDefault();return}
  if(e.shiftKey&&document.activeElement===fields[0]){e.preventDefault();fields.at(-1)?.focus()}else if(!e.shiftKey&&document.activeElement===fields.at(-1)){e.preventDefault();fields[0]?.focus()}
 }}><header><h2>{title}</h2><button disabled={busy} aria-label="关闭相册对话框" title="关闭" onClick={close}><X size={18}/></button></header>{children}</section></div>
}
export function CreateAlbumDialog({shop,close,saved}:{shop:string;close:()=>void;saved:(id:string)=>void}){
 const [name,setName]=useState(''),[description,setDescription]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
 async function submit(e:FormEvent){e.preventDefault();if(busy)return;setBusy(true);setError('');try{saved((await createShopAlbum(shop,name.trim(),description.trim())).data.id)}catch(e){setError(e instanceof Error?e.message:'新建失败。');setBusy(false)}}
 return <AlbumDialog title="新建店铺相册" close={close} busy={busy}><form onSubmit={e=>void submit(e)}><div className="shop-modal-body"><label>相册名称<input autoComplete="off" aria-label="相册名称" required maxLength={30} value={name} disabled={busy} onChange={e=>setName(e.target.value)}/></label><label>相册说明<textarea aria-label="相册说明" rows={3} maxLength={2000} value={description} disabled={busy} onChange={e=>setDescription(e.target.value)}/></label><p className="shop-note">在当前店铺新建自定义相册，默认仅店铺可管理。</p>{error&&<p className="shop-local-error" role="alert">{error}</p>}</div><footer><button className="shop-button" type="button" disabled={busy} onClick={close}>取消</button><button className="shop-button primary" disabled={busy||!name.trim()}>{busy&&<LoaderCircle size={15} className="spin"/>}新建相册</button></footer></form></AlbumDialog>
}

type UploadItem={id:string;file:File;status:'pending'|'uploading'|'done'|'failed'|'unknown';message?:string}
export function AlbumUploadDialog({shop,album,type,close,changed}:{shop:string;album:{id:string;name:string};type:AlbumType;close:()=>void;changed:()=>void}){
 const [items,setItems]=useState<UploadItem[]>([]),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const update=(id:string,status:UploadItem['status'],message?:string)=>setItems(rows=>rows.map(r=>r.id===id?{...r,status,message}:r))
 function choose(files:FileList|null){
  if(!files?.length)return
  if(files.length>20){setError('每次最多选择 20 张图片。');return}
  setError('');setItems(Array.from(files).map(file=>({id:crypto.randomUUID(),file,status:'pending'})))
 }
 async function upload(){
  if(busy)return;setBusy(true);setError('');let touched=false
  for(const item of items.filter(i=>i.status==='pending')){
   if(item.file.size>8*1024*1024){update(item.id,'failed','图片超过 8MB');continue}
   update(item.id,'uploading')
   try{const content=await fileToBase64(item.file);touched=true;await uploadShopAlbumPhoto(shop,album.id,item.file.name.replace(/\.[^.]+$/,'').slice(0,30)||'图片',content,type);update(item.id,'done')}
   catch(e){const unknown=!(e instanceof ApiError)||e.status>=500;update(item.id,unknown?'unknown':'failed',e instanceof Error?e.message:'上传未完成');if(unknown){setError('有图片上传结果未确认，后续上传已暂停。请关闭后刷新相册核对，再选择需要补传的图片。');break}}
  }
  setBusy(false);if(touched)changed()
 }
 const status={pending:'待上传',uploading:'上传中',done:'已上传',failed:'未上传',unknown:'结果待核对'}
 return <AlbumDialog title="上传店铺相册图片" close={close} busy={busy}><div className="shop-modal-body"><p>目标相册：<b>{album.name}</b></p><label>选择图片<input aria-label="选择上传图片" type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={busy} onChange={e=>choose(e.target.files)}/></label><p className="shop-note">每次最多 20 张，单张不超过 8MB。透明底转为白底，并转换为符合店铺相册大小限制的 JPEG。</p><ul className="am-upload-list" aria-live="polite">{items.map(i=><li key={i.id}><span title={i.file.name}>{i.file.name}</span><b>{status[i.status]}</b>{i.message&&<small>{i.message}</small>}</li>)}</ul>{error&&<p className="shop-local-error" role="alert"><AlertCircle size={15}/>{error}</p>}</div><footer><button className="shop-button" disabled={busy} onClick={close}>{items.some(i=>i.status==='done'||i.status==='unknown')?'关闭并查看相册':'取消'}</button><button className="shop-button primary" disabled={busy||!items.some(i=>i.status==='pending')} onClick={()=>void upload()}>{busy?<LoaderCircle size={15} className="spin"/>:<Upload size={15}/>}开始上传</button></footer></AlbumDialog>
}
export function PhotoPreview({photo,close}:{photo:ShopPhoto;close:()=>void}){
 const [copied,setCopied]=useState(false),[error,setError]=useState('')
 return <AlbumDialog title="相册图片预览" close={close}><div className="shop-modal-body"><div className="am-preview">{photo.url?<img src={photo.url} alt={photo.name} referrerPolicy="no-referrer"/>:<p>平台未返回可预览的图片地址。</p>}</div><h3>{photo.name}</h3><p className="shop-note">图片 ID {photo.id}{photo.width&&photo.height?` · ${photo.width} × ${photo.height}`:''}</p>{error&&<p role="alert" className="shop-local-error">{error}</p>}</div><footer><button className="shop-button" onClick={close}>关闭</button>{photo.url&&<><button className="shop-button" onClick={()=>void navigator.clipboard.writeText(photo.url!).then(()=>setCopied(true)).catch(()=>setError('复制失败，请通过原图页面复制地址。'))}>{copied?'已复制':'复制图片地址'}</button><a className="shop-button primary" href={photo.url} target="_blank" rel="noreferrer"><ExternalLink size={15}/>打开原图</a></>}</footer></AlbumDialog>
}
