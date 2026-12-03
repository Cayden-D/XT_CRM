import { saleDimensions, mapReviewedVariants } from '../../shared/1688-skus.js'
import { fillPublishTemplate } from './1688-publish-template.js'
import { resolveLibraryImages } from './product-library-images.js'
import { db } from '../db.js'
import { callProductApi, IntegrationError, parseBusinessData } from './1688.js'
import { collectedCategoryDefaults } from './1688-collected-attributes.js'
import { loadReviewedVariants } from './1688-collected-skus.js'

/** 1688 is wholesale: the minimum order and the first quantity tier must be at least 2 (CHK_WHOLESALE_BEGIN_AMOUNT_LIMIT). */
export const MIN_WHOLESALE=2
/** Quantity tiers raised to the wholesale minimum; a tier that lands on the same quantity replaces the one before it. */
export function wholesaleRanges<T extends {pricerange_beginAmount:number}>(rows:T[]):T[]{
  const out:T[]=[]
  for(const row of rows){
    const begin=Math.max(MIN_WHOLESALE,Math.trunc(Number(row.pricerange_beginAmount)||0)),last=out[out.length-1]
    if(last&&begin<last.pricerange_beginAmount)continue
    const next={...row,pricerange_beginAmount:begin}
    if(last&&begin===last.pricerange_beginAmount)out[out.length-1]=next;else out.push(next)
  }
  return out
}
import { fillFromProductData, loadProductData } from './product-attributes.js'

type Json=Record<string,any>
/** The platform's description value with the picture-and-text part filled in; its other parts (smart detail, size-table settings) are kept. */
function withDetail(platform:unknown,content:string){
  const base=platform&&typeof platform==='object'&&!Array.isArray(platform)?platform as Json:{}
  const list=Array.isArray(base.detailList)&&base.detailList.length?base.detailList:[{id:'0',title:'图文详情',isRequired:true}]
  return {...base,detailList:list.map((item:Json,index:number)=>index===0?{...item,content,contentUrl:null}:item)}
}
export async function createDraftFromProduct(input:{tenantId:string;actorId:string;requestId:string;connectionId:string;product:Json;catId:string;scene:'cbu'|'popular'|'industry'|'processing';reuse?:boolean;quantityPricing?:boolean}){
  const {tenantId,actorId,requestId,connectionId,product:storedProduct,catId,scene}=input
  const product=(await resolveLibraryImages([storedProduct],tenantId))[0]
  if(input.reuse){
    const existing=(await db.query('SELECT * FROM integration_1688_publish_drafts WHERE tenant_id=$1 AND connection_id=$2 AND product_id=$3',[tenantId,connectionId,product.id])).rows[0]
    if(existing){if(!['draft','failed'].includes(existing.status))throw new IntegrationError('DRAFT_EXISTS','该商品已有不可自动重试的发布记录。',409);return existing}
  }
  const args=scene==='industry'?{scene,bizParam:{industryCategoryId:catId}}:{scene,catId}
  const schema=parseBusinessData(await callProductApi(connectionId,tenantId,actorId,'alibaba.new.product.getSchema',args,requestId)) as Json
  if(!schema.data||!schema.global)throw new IntegrationError('INVALID_SCHEMA','平台规则缺少表单字段或发布上下文。')
  const defaults=Object.fromEntries(Object.entries(schema.data).filter(([,node])=>(node as Json).fields?.value!==undefined).map(([key,node])=>[key,(node as Json).fields.value]))
  const source=(await db.query('SELECT * FROM collected_products WHERE tenant_id=$1 AND product_id=$2 ORDER BY updated_at DESC LIMIT 1',[tenantId,product.id])).rows[0]||null
  const category=collectedCategoryDefaults(schema,source)
  const maxImages=Number(schema.data.primaryPicture?.fields?.maxItems||10)
  // Quantity tiers of the product (from the collected ladder or entered by hand), lowest quantity first; at most three.
  const tiers=(await db.query('SELECT min_quantity,unit_price FROM product_prices WHERE product_id=$1 AND tenant_id=$2 AND customer_level IS NULL ORDER BY min_quantity LIMIT 3',[product.id,tenantId])).rows
  const formValues:Json={...defaults,title:product.name,primaryPicture:{imageList:(product.images||[]).slice(0,maxImages).map((url:string)=>({url}))},description:withDetail(defaults.description,product.description||''),...(schema.data.priceRange?{priceRange:tiers.length?wholesaleRanges(tiers.map(t=>({pricerange_beginAmount:Number(t.min_quantity),pricerange_price:Number(t.unit_price)}))):[{pricerange_beginAmount:MIN_WHOLESALE,pricerange_price:Number(product.base_price)}]}:{}),...(Object.keys(category).length?{catProp:{...(defaults.catProp||{}),...category}}:{})}
  const variants=await loadReviewedVariants(tenantId,product.id)
  if(input.quantityPricing){
    if(variants.length||!schema.data.priceRange)throw new IntegrationError('QUANTITY_QUOTE_UNSUPPORTED','该商品或平台类目不支持无 SKU 按数量报价，请人工核对。',400)
    const fields=schema.data.quotationType?.fields,current=formValues.quotationType
    const selected=current&&typeof current==='object'?current.value:current
    if(fields){
      const choice=Array.isArray(fields.dataSource)?fields.dataSource.find((v:Json)=>String(v.value)==='2'):null
      if((Array.isArray(fields.dataSource)&&fields.dataSource.length&&!choice)||((fields.readonly===true||fields.visible===false)&&String(selected??'2')!=='2'))throw new IntegrationError('QUANTITY_QUOTE_UNSUPPORTED','该类目当前只能按规格报价，请人工核对销售规格。',400)
      if(fields.readonly!==true&&fields.visible!==false)formValues.quotationType={value:choice?.value??'2',text:choice?.text??'按产品数量报价'}
    }
  }
  const dimensions=saleDimensions(schema)
  const mapping=Object.fromEntries(dimensions.filter(d=>variants.length&&variants.every(v=>typeof v.attributes?.[d.label]==='string'&&v.attributes[d.label].trim())).map(d=>[d.name,d.label]))
  if(variants.length&&Object.keys(mapping).length){
    try{Object.assign(formValues,mapReviewedVariants(dimensions,variants,mapping))}catch{
      // Leave ambiguous mappings for explicit review; publishing checks coverage.
    }
  }
  // Confirmed product data comes before the shop-wide template, which only fills what is still empty.
  const withProduct=fillFromProductData(schema,formValues,await loadProductData(tenantId,product.id))
  const body={global:schema.global,formValues:await fillPublishTemplate(tenantId,schema,withProduct)}
  const row=(await db.query('INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body,created_by)VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(connection_id,product_id) DO NOTHING RETURNING *',[tenantId,connectionId,product.id,catId,scene,JSON.stringify(schema),JSON.stringify(body),actorId])).rows[0]
  if(!row)throw new IntegrationError('DRAFT_EXISTS','该产品在这个店铺已有发布草稿，请打开原草稿。',409)
  return row
}
