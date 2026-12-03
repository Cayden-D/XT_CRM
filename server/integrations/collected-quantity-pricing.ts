import { IntegrationError } from './1688.js'

type Source={currency?:string;price_min?:unknown;price_max?:unknown;attributes?:Record<string,unknown>;sku_props?:unknown}
const positive=(value:unknown)=>value!=null&&String(value).trim()!==''&&Number.isFinite(Number(value))&&Number(value)>0&&Number(value)<1e14?Number(value):null
/** Exact full-price tiers emitted by the collector. Add-on prices and partial/unrecognized text are not quotes. */
export function ladderTiers(text:unknown){
  if(typeof text!=='string'||!text.trim())return []
  const tiers:Array<{price:number;quantity:number}>=[]
  for(const part of text.split(/\s*\/\s*/)){
    const match=part.trim().match(/^[¥￥]\s*(\d+(?:\.\d{1,4})?)\s*\((\d+)\s*(?:pieces?|件|套)\)$/i)
    if(!match)return []
    const price=positive(match[1]),quantity=Number(match[2])
    if(price==null||!Number.isSafeInteger(quantity)||quantity<1||quantity>1e9)return []
    const prior=tiers.find(t=>t.quantity===quantity)
    if(prior&&prior.price!==price)return []
    if(!prior)tiers.push({price,quantity})
  }
  return tiers.sort((a,b)=>a.quantity-b.quantity).slice(0,3)
}
/** Fill missing collected product-level bounds without changing the raw snapshot or guessing a price from SKUs. */
export function collectedPriceBounds(source:Source){
  const min=positive(source.price_min),max=positive(source.price_max)
  if(source.currency!=='CNY')return {min,max}
  const tiers=ladderTiers(source.attributes?.['阶梯价格'])
  let inferred:number[]=tiers.map(t=>t.price)
  if(!inferred.length&&typeof source.attributes?.['价格区间']==='string'){
    const match=source.attributes['价格区间'].trim().match(/^[¥￥]?\s*(\d+(?:\.\d{1,4})?)(?:\s*[~～—-]\s*[¥￥]?\s*(\d+(?:\.\d{1,4})?))?$/)
    if(match){const lo=positive(match[1]),hi=positive(match[2]??match[1]);if(lo!=null&&hi!=null&&hi>=lo)inferred=[lo,hi]}
  }
  const inferredMin=inferred.length?Math.min(...inferred):null,inferredMax=inferred.length?Math.max(...inferred):null
  return {min:min??inferredMin??(source.price_min==null?max:null),max:max??inferredMax??(source.price_max==null?min:null)}
}
/** A real no-SKU product uses quantity pricing; missing combinations are never turned into a fictitious default SKU. */
export function quantityQuote(source:Source){
  if(source.currency!=='CNY')throw new IntegrationError('QUEUE_PRICE','自动上品需要人民币报价，请人工核对币种。',400)
  if(Array.isArray(source.sku_props)&&source.sku_props.some(p=>Array.isArray(p?.values)&&p.values.length))throw new IntegrationError('QUEUE_SKU','来源有销售规格但未采集到 SKU 组合，请重新采集或人工核对。',400)
  const tiers=ladderTiers(source.attributes?.['阶梯价格'])
  if(tiers.length)return {price:tiers[0].price,tiers}
  const invalidBound=[source.price_min,source.price_max].some(v=>v!=null&&positive(v)==null)
  const {min,max}=collectedPriceBounds(source)
  if(invalidBound||min==null||max==null||min!==max)throw new IntegrationError('QUEUE_PRICE','无 SKU 商品需要明确的单一售价或完整阶梯报价；当前价格缺失或区间不明确，请人工核对。',400)
  return {price:min,tiers:[]}
}
