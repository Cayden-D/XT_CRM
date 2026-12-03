import { createHash } from 'node:crypto'
import sharp from 'sharp'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'
import { quotationAmounts, type QuoteHeader, type QuoteInput, type QuoteSelection, type QuoteSource, type Quotation } from '../../shared/catalog-quotation.js'

export async function cleanQuoteHeader(header:QuoteHeader):Promise<QuoteHeader>{
  if(!header.logoContent)return {...header,logoContent:null}
  try{
    if(!/^[A-Za-z0-9+/]+={0,2}$/.test(header.logoContent))throw new Error()
    const input=Buffer.from(header.logoContent,'base64')
    if(input.length>2_000_000)throw new Error()
    const image=sharp(input,{limitInputPixels:25_000_000,animated:false}),meta=await image.metadata()
    if(!['png','jpeg','webp'].includes(meta.format??''))throw new Error()
    const png=await image.rotate().resize({width:480,height:160,fit:'inside',withoutEnlargement:true}).png().toBuffer()
    return {...header,logoContent:png.toString('base64')}
  }catch{throw new IntegrationError('INVALID_LOGO','Logo 请使用不超过 2 MB 的 PNG、JPEG 或 WebP 图片。',400)}
}
const amount=(v:unknown):string|null=>v!=null&&/^\d+(\.\d{1,4})?$/.test(String(v))&&Number(v)<=1e9?String(v):null
const text=(v:unknown,max=500)=>String(v??'').slice(0,max)
export async function loadQuoteSources(tenantId:string,selected:QuoteSelection[],client:Pick<typeof db,'query'>=db):Promise<QuoteSource[]>{
  const sources:QuoteSource[]=[]
  for(const selection of selected){
    let source:Omit<QuoteSource,'version'>
    if(selection.kind==='product'){
      const p=(await client.query('SELECT id,name,sku,base_currency,base_price FROM products WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL',[selection.id,tenantId])).rows[0]
      if(!p)throw new IntegrationError('NOT_FOUND','所选产品已删除或不属于当前工作区。',404)
      const variants=(await client.query('SELECT id,label,unit_price FROM product_variants WHERE product_id=$1 AND tenant_id=$2 ORDER BY position,id',[p.id,tenantId])).rows
      source={...selection,name:p.name,sku:p.sku,currency:p.base_currency.trim(),unit:'件',price:amount(p.base_price),minQuantity:'1',variants:variants.map(v=>({key:v.id,label:v.label,sku:p.sku,price:amount(v.unit_price)}))}
    }else{
      const p=(await client.query(`SELECT id,title,offer_id,snapshot FROM integration_1688_listings WHERE id=$1 AND tenant_id=$2 AND status<>'deleted' AND coalesce(deletion_state,'') NOT IN ('deleted','deleting')`,[selection.id,tenantId])).rows[0]
      if(!p)throw new IntegrationError('NOT_FOUND','所选平台商品已删除或不属于当前工作区。',404)
      const snapshot=p.snapshot??{},sale=snapshot.saleInfo??{},skus=Array.isArray(snapshot.skuInfos)?snapshot.skuInfos:[]
      source={...selection,name:text(p.title,200),sku:text(snapshot.productCargoNumber||p.offer_id,80),currency:'CNY',unit:text(sale.unit||'件',20),price:amount(snapshot.referencePrice??sale.priceRanges?.[0]?.price),minQuantity:amount(sale.minOrderQuantity)||'1',variants:skus.map((v:any,i:number)=>({key:String(i),sku:text(v.skuCode||snapshot.productCargoNumber||p.offer_id,80),label:text((Array.isArray(v.attributes)?v.attributes:[]).map((a:any)=>`${a.attributeDisplayName||a.attributeName||''}: ${a.attributeValue||a.attributeValueName||''}`).join(' / ')||v.specId||`规格 ${i+1}`),price:amount(v.skuPrice??v.price??v.consignPrice)}))}
    }
    sources.push({...source,version:createHash('sha256').update(JSON.stringify(source)).digest('hex')})
  }
  return sources
}
export async function resolveQuotation(t:string,input:QuoteInput):Promise<Quotation>{
  const selected=[...new Map(input.lines.map(l=>[`${l.kind}:${l.id}`,{kind:l.kind,id:l.id}])).values()]
  const client=await db.connect()
  let sources:QuoteSource[]
  try{await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');sources=await loadQuoteSources(t,selected,client);await client.query('COMMIT')}catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
  const currencies=new Set(sources.map(s=>s.currency))
  if(currencies.size!==1)throw new IntegrationError('MIXED_CURRENCY','请将不同币种的产品分开导出报价单。',400)
  const lines=input.lines.map(l=>{
    const p=sources.find(s=>s.id===l.id&&s.kind===l.kind)!
    if(p.version!==l.version)throw new IntegrationError('SOURCE_CHANGED','产品资料已变更，请关闭报价窗口并重新选择产品。',409)
    const v=p.variants.find(v=>v.key===l.variantKey)
    if(p.variants.length?!v:l.variantKey!==null)throw new IntegrationError('INVALID_SKU','请选择有效的 SKU 规格。',400)
    return {name:p.name,sku:v?.sku||p.sku,specification:v?.label??'标准款',unit:p.unit,quantity:l.quantity,unitPrice:l.unitPrice}
  })
  let amounts:ReturnType<typeof quotationAmounts>
  try{amounts=quotationAmounts(lines)}catch{throw new IntegrationError('TOTAL_LIMIT','报价总额过大，请拆分报价单。',400)}
  return {...input,header:await cleanQuoteHeader(input.header),currency:sources[0].currency,lines:lines.map((l,i)=>({...l,amount:amounts.amounts[i]})),total:amounts.total}
}
