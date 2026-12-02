import { useRef, useState } from 'react'
import { ImagePlus, LoaderCircle, Plus, Trash2, X } from 'lucide-react'
import { fileToBase64 } from './imageApi'
import { uploadLibraryImage, type LibraryVariantInput } from './productLibraryApi'
import { financials } from '../shared/product-library'

export const formatMoney=(n:number|null,currency='CNY')=>n==null?'未录入':new Intl.NumberFormat('zh-CN',{style:'currency',currency,minimumFractionDigits:2,maximumFractionDigits:4}).format(n)
export function MoneyInput({label,value,onChange,inherit=false,required=false}:{label:string;value:number|null;onChange:(v:number|null)=>void;inherit?:boolean;required?:boolean}){
  return <label><span>{label}</span><input aria-label={label} type="number" min="0" max="1000000000" step="0.0001" required={required} value={value??''} placeholder={inherit?'继承默认值':'未录入'} onChange={e=>onChange(e.target.value===''?null:Number(e.target.value))}/></label>
}
export function ImagePicker({label,refs,urls,onChange,max=20,onBusy}:{label:string;refs:string[];urls:Record<string,string>;onChange:(refs:string[],urls:Record<string,string>)=>void;max?:number;onBusy?:(busy:boolean)=>void}){
  const file=useRef<HTMLInputElement>(null),[link,setLink]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('')
  async function upload(files:FileList|null){
    if(!files?.length)return
    setBusy(true);onBusy?.(true);setError('')
    const next=[...refs],previews={...urls}
    try{for(const f of Array.from(files)){
      if(next.length>=max)throw new Error(`最多添加 ${max} 张图片。`)
      if(f.size>8*1024*1024)throw new Error('单张图片不能超过 8MB。')
      const image=(await uploadLibraryImage(await fileToBase64(f))).data
      next.push(image.ref);previews[image.ref]=image.url
      onChange([...next],{...previews})
    }}catch(e){setError(e instanceof Error?e.message:'图片上传失败。')}finally{setBusy(false);onBusy?.(false);if(file.current)file.current.value=''}
  }
  function add(){try{const u=new URL(link);if(u.protocol!=='https:'||u.username||u.password)throw new Error();if(refs.length>=max)throw new Error();onChange([...refs,u.href],urls);setLink('');setError('')}catch{setError(`请输入 HTTPS 图片地址，最多 ${max} 张。`)}}
  return <div className="pl-image-picker"><b>{label}</b><div className="pl-image-strip">
    {refs.map((ref,i)=><div className="pl-image-thumb" key={`${ref}-${i}`}><img src={urls[ref]??(ref.startsWith('https:')?ref:undefined)} alt={`${label} ${i+1}`} referrerPolicy="no-referrer"/><button type="button" disabled={busy} aria-label={`移除${label} ${i+1}`} onClick={()=>onChange(refs.filter((_,n)=>n!==i),urls)}><X size={12}/></button></div>)}
    <button type="button" className="pl-upload" disabled={busy||refs.length>=max} onClick={()=>file.current?.click()}>{busy?<LoaderCircle size={18} className="spin"/>:<ImagePlus size={18}/>}上传图片</button>
  </div><input ref={file} className="pl-file" type="file" accept="image/png,image/jpeg,image/webp" multiple={max>1} onChange={e=>void upload(e.target.files)} aria-label={`上传${label}`}/>
    <div className="pl-image-link"><input aria-label={`${label}地址`} type="url" placeholder="或粘贴 HTTPS 图片地址" value={link} onChange={e=>setLink(e.target.value)}/><button type="button" disabled={busy||!link.trim()||refs.length>=max} onClick={add}>添加</button></div>
    {error&&<p className="pl-error" role="alert">{error}</p>}
  </div>
}
const attrsText=(attrs:Record<string,string>)=>Object.entries(attrs).map(([k,v])=>`${k}: ${v}`).join('; ')
export function parseSkuAttributes(text:string){
  const entries=text.split(/[;；\n]/).map(s=>s.trim()).filter(Boolean).map(s=>{const i=s.search(/[:：]/);if(i<1||!s.slice(i+1).trim())throw new Error('SKU 属性请按“颜色: 黑色; 尺寸: M”填写。');return [s.slice(0,i).trim(),s.slice(i+1).trim()]})
  if(new Set(entries.map(([k])=>k.toLowerCase())).size!==entries.length)throw new Error('同一 SKU 的属性名称不能重复。')
  return Object.fromEntries(entries)
}
export function VariantFields({value,index,onChange,onRemove,defaults,urls,setUrls,currency,onBusy}:{value:LibraryVariantInput;index:number;onChange:(v:LibraryVariantInput)=>void;onRemove:()=>void;defaults:{salePrice:number;costPrice:number|null;taxFee:number|null;otherFee:number|null};urls:Record<string,string>;setUrls:(v:Record<string,string>)=>void;currency:string;onBusy?:(busy:boolean)=>void}){
  const [attrs,setAttrs]=useState(attrsText(value.attributes)),[error,setError]=useState('')
  const set=(key:keyof LibraryVariantInput,v:unknown)=>onChange({...value,[key]:v})
  const money=financials({salePrice:value.salePrice,costPrice:value.costPrice??defaults.costPrice,taxFee:value.taxFee??defaults.taxFee,otherFee:value.otherFee??defaults.otherFee})
  return <fieldset className="pl-variant"><legend>SKU {index+1}</legend><div className="pl-variant-top"><label><span>规格名称 *</span><input aria-label={`SKU ${index+1} 名称`} value={value.label} onChange={e=>set('label',e.target.value)} required maxLength={500}/></label><button className="pl-icon" type="button" aria-label={`移除 SKU ${index+1}`} onClick={onRemove}><Trash2 size={16}/></button></div>
    <label><span>SKU 属性</span><input aria-label={`SKU ${index+1} 属性`} placeholder="颜色: 黑色; 尺寸: M" value={attrs} onChange={e=>{const text=e.target.value;setAttrs(text);try{set('attributes',parseSkuAttributes(text));setError('');e.target.setCustomValidity('')}catch{setError('请按“名称: 内容”填写，用分号分隔。');e.target.setCustomValidity('SKU 属性格式不正确')}}}/></label>
    {error&&<p className="pl-error">{error}</p>}
    <div className="pl-fields pl-five"><MoneyInput label={`SKU ${index+1} 售价`} value={value.salePrice} required onChange={v=>set('salePrice',v??0)}/><MoneyInput label={`SKU ${index+1} 成本`} value={value.costPrice} inherit onChange={v=>set('costPrice',v)}/><MoneyInput label={`SKU ${index+1} 税费`} value={value.taxFee} inherit onChange={v=>set('taxFee',v)}/><MoneyInput label={`SKU ${index+1} 其他费用`} value={value.otherFee} inherit onChange={v=>set('otherFee',v)}/><label><span>库存</span><input aria-label={`SKU ${index+1} 库存`} type="number" min="0" step="0.0001" value={value.stock??''} onChange={e=>set('stock',e.target.value===''?null:Number(e.target.value))}/></label></div>
    <div className="pl-variant-bottom"><span className={money.profit!=null&&money.profit<0?'pl-loss':''}>单件预估利润 <strong>{formatMoney(money.profit,currency)}</strong>{money.margin!=null?` · ${money.margin}%`:''}</span><small>成本、税费、其他费用留空时使用产品默认值</small></div>
    <ImagePicker label={`SKU ${index+1} 图片`} refs={value.image?[value.image]:[]} urls={urls} onBusy={onBusy} max={1} onChange={(refs,previews)=>{set('image',refs[0]??null);setUrls(previews)}}/>
  </fieldset>
}
