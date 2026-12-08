import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ImagePlus, RefreshCw, Save, Trash2 } from 'lucide-react'
import type { ShopDetailAppend } from '../shared/shop-detail-append'
import { getDetailAppendShops, saveDetailAppend, uploadDetailAppend } from './shopDetailAppendApi'
import './shopDetailAppend.css'
const message=(e:unknown)=>e instanceof Error?e.message:'详情模板操作失败。'
export function DetailAppendPreview({shop}:{shop:ShopDetailAppend}){
 const images=shop.enabled?shop.images.filter(i=>i.enabled):[]
 if(!images.length)return null
 return <details className="sda-preview"><summary>发布时在商品详情末尾追加 · {shop.display_name} · {images.length} 张</summary><p>商品原详情结束后，按以下顺序追加。模板不会写回产品原详情。</p><div>{images.map((image,i)=><figure key={image.id}><img src={image.url} alt={image.name} loading="lazy" referrerPolicy="no-referrer"/><figcaption>{i+1}. {image.name}</figcaption></figure>)}</div></details>
}
function ShopEditor({initial,editable}:{initial:ShopDetailAppend;editable:boolean}){
 const [current,setCurrent]=useState(initial),[images,setImages]=useState(initial.images),[enabled,setEnabled]=useState(initial.enabled),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
 const input=useRef<HTMLInputElement>(null)
 const dirty=enabled!==current.enabled||JSON.stringify(images)!==JSON.stringify(current.images)
 const adopt=(s:ShopDetailAppend)=>{setCurrent(s);setImages(s.images);setEnabled(s.enabled)}
 const next={...current,images,enabled}
 async function save(){setBusy(true);setError('');setNotice('');try{adopt((await saveDetailAppend(next)).data);setNotice('已保存，仅用于此店铺后续发布。')}catch(e){setError(message(e))}finally{setBusy(false)}}
 async function upload(files:File[]){
  if(!files.length)return
  if(files.length+images.length>20){setError('每个店铺最多配置 20 张追加图片。');return}
  if(files.some(f=>f.size>8*1024*1024||!['image/jpeg','image/png','image/webp'].includes(f.type))){setError('请选择不超过 8 MB 的 PNG、JPG 或 WebP 图片。');return}
  setBusy(true);setError('');setNotice('');let saved=current
  try{for(const file of files){const content=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file)});saved=(await uploadDetailAppend(current.id,saved.revision,file.name.replace(/\.[^.]+$/,'').slice(0,80)||'公司信息',content)).data;adopt(saved)}setNotice('图片已上传到此店铺相册。请勾选“启用追加”并保存。')}catch(e){setError(message(e))}finally{setBusy(false)}
 }
 const move=(i:number,offset:number)=>setImages(rows=>{const next=[...rows];[next[i],next[i+offset]]=[next[i+offset],next[i]];return next})
 return <details className="sda-shop"><summary><strong>{current.display_name}</strong><span>{current.enabled?`已启用 · ${current.images.filter(i=>i.enabled).length} 张`:'未启用'}</span></summary>
 <div className="sda-editor" aria-label={`${current.display_name} 详情追加模板`} aria-busy={busy}>
  <label className="sda-check"><input type="checkbox" checked={enabled} disabled={!editable||busy||!images.length} onChange={e=>setEnabled(e.target.checked)}/>启用追加</label>
  <p className="shop-note">上传后按顺序追加，可用于公司信息、实力展示、定制说明等。原详情及其他店铺不变；已发布商品不自动修改。</p>
  <ol className="sda-images">{images.map((image,i)=><li key={image.id}><img src={image.url} alt={image.name} loading="lazy" referrerPolicy="no-referrer"/><div><label>图片名称<input aria-label={`第 ${i+1} 张追加图片名称 ${current.display_name}`} value={image.name} maxLength={80} disabled={!editable||busy} onChange={e=>setImages(rows=>rows.map(row=>row.id===image.id?{...row,name:e.target.value}:row))}/></label><label className="sda-check"><input type="checkbox" checked={image.enabled} disabled={!editable||busy} onChange={e=>setImages(rows=>rows.map(row=>row.id===image.id?{...row,enabled:e.target.checked}:row))}/>使用此图</label></div>{editable&&<div className="sda-actions"><button type="button" className="shop-button" aria-label={`上移追加图片 ${i+1}`} disabled={busy||i===0} onClick={()=>move(i,-1)}><ArrowUp size={16}/></button><button type="button" className="shop-button" aria-label={`下移追加图片 ${i+1}`} disabled={busy||i===images.length-1} onClick={()=>move(i,1)}><ArrowDown size={16}/></button><button type="button" className="shop-button" aria-label={`移除追加图片 ${i+1}`} disabled={busy} onClick={()=>{setImages(images.filter(row=>row.id!==image.id));if(images.length===1)setEnabled(false)}}><Trash2 size={16}/></button></div>}</li>)}</ol>
  {!images.length&&<p className="shop-note">此店铺尚未设置追加图片。</p>}
  {editable&&<div className="sda-actions"><input ref={input} type="file" hidden multiple accept="image/jpeg,image/png,image/webp" onChange={e=>{void upload([...e.target.files??[]]);e.target.value=''}}/><button type="button" className="shop-button" disabled={busy||dirty||images.length>=20||current.status!=='connected'} onClick={()=>input.current?.click()}><ImagePlus size={16}/>上传追加图片</button><button type="button" className="shop-button primary" disabled={busy||!dirty||images.some(i=>!i.name.trim())||(enabled&&!images.some(i=>i.enabled))} onClick={()=>void save()}><Save size={16}/>保存此店铺</button>{dirty&&<button type="button" className="shop-button" disabled={busy} onClick={()=>adopt(current)}>撤销修改</button>}</div>}
  {editable&&<p className="shop-note">PNG / JPG / WebP，每张最大 8 MB，最多 20 张。请先保存当前调整，再继续上传。移除模板图片不会删除相册或已发布商品的图片。</p>}
  <DetailAppendPreview shop={next}/>
  {error&&<p className="shop-local-error" role="alert">{error}</p>}{notice&&<p className="shop-note" role="status">{notice}</p>}
 </div></details>
}
export default function ShopDetailAppendTemplates({editable}:{editable:boolean}){
 const [shops,setShops]=useState<ShopDetailAppend[]>([]),[loading,setLoading]=useState(true),[error,setError]=useState('')
 async function load(){setLoading(true);setError('');try{setShops((await getDetailAppendShops()).data)}catch(e){setError(message(e))}finally{setLoading(false)}}
 useEffect(()=>{void load()},[])
 return <section className="sda-settings" aria-label="店铺详情图追加模板"><div className="settings-head"><h3>详情图追加模板</h3><button className="ui-link" disabled={loading} onClick={()=>void load()} aria-label="刷新详情追加模板"><RefreshCw size={14}/>刷新</button></div><p className="shop-note">按店铺独立绑定，手动发布与自动上架均在详情末尾追加。展开对应店铺后上传图片，勾选启用并保存。</p>{loading?<p role="status">正在读取店铺模板…</p>:error?<p className="shop-local-error" role="alert">{error}</p>:!shops.length?<p className="shop-note">请先添加商品店铺连接。</p>:shops.map(shop=><ShopEditor key={`${shop.id}:${shop.revision}`} initial={shop} editable={editable}/>)}</section>
}
