import {db} from '../db.js'
import {callProductApi,IntegrationError,parseBusinessData} from './1688.js'
import {categoryFields,categoryEmpty,categoryValue} from '../../shared/1688-category-values.js'
import {ruleFingerprint,rememberCategoryRules,fingerprint} from './1688-category-rules.js'
import {collectedCategoryDefaults} from './1688-collected-attributes.js'
import {attributeFacts,attributePictures,fillRequiredAttributes} from './1688-attribute-fill.js'
import {defaultBrand} from './brands.js'
import {teamOf} from './teams.js'
import {withTextModel} from '../llm/qwen.js'
type Json=Record<string,any>
export type ReviewContext={tenantId:string;actorId:string;requestId:string}
export const reviewColumns='id,listing_id,status,revision,scene,cat_id,proposals,report,message,created_at,updated_at'
const conflict=(message:string)=>new IntegrationError('ATTRIBUTE_REVIEW_STALE',message,409)
export async function reviewListing(ctx:ReviewContext,id:string){
 const row=(await db.query("SELECT l.*,c.status connection_status FROM integration_1688_listings l JOIN integration_1688_connections c ON c.id=l.connection_id WHERE l.id=$1 AND l.tenant_id=$2 AND c.tenant_id=$2",[id,ctx.tenantId])).rows[0]
 if(!row)throw new IntegrationError('NOT_FOUND','商品不存在。',404)
 if(row.deletion_state!=='active'||row.connection_status!=='connected')throw conflict('店铺已停用或商品不可操作，请重新加载。')
 return row
}
export async function liveAttributeState(ctx:ReviewContext,listing:Json,scene:string){
 const raw=await callProductApi(listing.connection_id,ctx.tenantId,ctx.actorId,'alibaba.product.get',{productID:listing.offer_id,webSite:'1688'},ctx.requestId) as Json
 const info=raw.productInfo??raw.result?.productInfo
 if(String(info?.productID??'')!==String(listing.offer_id)||!/^\d{1,20}$/.test(String(info?.categoryID??'')))throw new IntegrationError('ATTRIBUTE_READ_FAILED','平台没有返回当前店铺商品的有效详情。',502)
 const catId=String(info.categoryID),args=scene==='industry'?{scene,offerId:listing.offer_id,bizParam:{industryCategoryId:catId}}:{scene,catId,offerId:listing.offer_id}
 let schema=parseBusinessData(await callProductApi(listing.connection_id,ctx.tenantId,ctx.actorId,'alibaba.new.product.getSchema',args,ctx.requestId)) as Json
 if(!schema.global||!Array.isArray(schema.data?.catProp?.fields?.dataSource))throw new IntegrationError('ATTRIBUTE_SCHEMA_FAILED','平台没有返回可编辑的类目属性规则。',502)
 if(schema.data.catProp.fields.readonly||schema.data.catProp.fields.visible===false)throw new IntegrationError('ATTRIBUTE_READONLY','平台当前不允许编辑该商品的类目属性。',409)
 const returned=schema.global.systemParam?.catId
 if(returned!=null&&String(returned)!==catId)throw conflict('商品类目与编辑规则不一致，请核对发布场景。')
 const values:Json=Object.fromEntries(Object.entries(schema.data).filter(([,node])=>(node as Json)?.fields?.value!==undefined).map(([k,node])=>[k,(node as Json).fields.value]))
 values.title=info.subject;values.primaryPicture={imageList:(info.image?.images??[]).map((url:string)=>({url}))};values.description={detailList:[{content:info.description??''}]}
 values.catProp={...values.catProp}
 const rows=(Array.isArray(info.attributes)?info.attributes:[]).map((a:Json)=>({attrName:a.attributeName,attrNameId:String(a.attributeID??''),attrValue:a.value??a.attributeValue,attrValueIds:a.valueID==null?[]:[String(a.valueID)]}))
 const sourced=collectedCategoryDefaults(schema,{source:'1688',source_category_id:catId,source_category_attributes:rows})
 for(const f of categoryFields(schema)){
  if(categoryEmpty(values.catProp[f.name])&&f.value!==undefined)values.catProp[f.name]=f.value
  if(categoryEmpty(values.catProp[f.name])&&sourced[f.name]!==undefined)values.catProp[f.name]=sourced[f.name]
  // A nonempty raw platform value is not missing, even if its old enum ID no longer matches.
  const present=rows.filter((r:Json)=>String(r.attrNameId)===String(f.propertyId??f.name?.replace(/^p-/,''))||r.attrName===f.label)
  if(categoryEmpty(values.catProp[f.name])&&present.some((r:Json)=>String(r.attrValue??'').trim()))values.catProp[f.name]={value:present[0].attrValueIds[0]??'existing',text:present.map((r:Json)=>r.attrValue).join('、')}
 }
 const component=schema.data.catProp
 if(component.supportLevelProp===true||component.fields.supportLevelProp===true){
  const partial=parseBusinessData(await callProductApi(listing.connection_id,ctx.tenantId,ctx.actorId,'alibaba.new.product.getSubSchema',{...args,catId,dataBody:{global:schema.global,data:{catProp:values.catProp}}},ctx.requestId)) as Json
  if(partial.reload===true)throw conflict('平台要求重新读取完整编辑规则，请重试扫描。')
  if(!Array.isArray(partial.data?.catProp?.fields?.dataSource))throw new IntegrationError('ATTRIBUTE_SCHEMA_FAILED','级联属性规则没有完整返回。',502)
  schema={...schema,data:{...schema.data,catProp:{...component,...partial.data.catProp,fields:{...component.fields,...partial.data.catProp.fields}}}}
 }
 return {info,catId,schema,values,hash:ruleFingerprint(schema)}
}
export async function scanAttributeReview(ctx:ReviewContext,listingId:string,scene:string){
 const listing=await reviewListing(ctx,listingId),client=await db.connect();let id:string
 try{
  await client.query('BEGIN');await client.query('SELECT id FROM integration_1688_connections WHERE id=$1 FOR UPDATE',[listing.connection_id]);await client.query('SELECT id FROM integration_1688_listings WHERE id=$1 FOR UPDATE',[listingId])
  await client.query("UPDATE integration_1688_attribute_reviews SET status='failed',message='上次只读扫描中断，可重新扫描。',updated_at=now() WHERE listing_id=$1 AND status='analyzing' AND updated_at<now()-interval '15 minutes'",[listingId])
  if((await client.query("SELECT id FROM integration_1688_attribute_reviews WHERE listing_id=$1 AND status IN ('analyzing','applying','unknown')",[listingId])).rowCount)throw new IntegrationError('ATTRIBUTE_REVIEW_BUSY','此商品已有扫描或待核对更新，请先查看任务。',409)
  await client.query("UPDATE integration_1688_attribute_reviews SET status='stale',revision=revision+1,message='已有新扫描，请使用最新建议。',updated_at=now() WHERE listing_id=$1 AND status='review'",[listingId])
  id=(await client.query("INSERT INTO integration_1688_attribute_reviews(tenant_id,listing_id,connection_id,actor_id,status,scene)VALUES($1,$2,$3,$4,'analyzing',$5)RETURNING id",[ctx.tenantId,listingId,listing.connection_id,ctx.actorId,scene])).rows[0].id
  await client.query('COMMIT')
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
 try{
  const live=await liveAttributeState(ctx,listing,scene),changes=await rememberCategoryRules(listing.connection_id,live.catId,scene,live.schema)
  const product=listing.product_id?(await db.query('SELECT * FROM products WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL',[listing.product_id,ctx.tenantId])).rows[0]:null
  const source=listing.product_id?(await db.query('SELECT * FROM collected_products WHERE tenant_id=$1 AND product_id=$2 ORDER BY updated_at DESC LIMIT 1',[ctx.tenantId,listing.product_id])).rows[0]:null
  const variants=listing.product_id?(await db.query('SELECT label,attributes FROM product_variants WHERE product_id=$1 AND tenant_id=$2',[listing.product_id,ctx.tenantId])).rows:[]
  const attrs=Object.fromEntries((live.info.attributes??[]).map((a:Json)=>[a.attributeName,String(a.value??a.attributeValue??'')]))
  const brand=await defaultBrand(ctx.tenantId,listing.connection_id),facts=attributeFacts({...product,name:live.info.subject,description:live.info.description,specifications:{...attrs,...product?.specifications}},variants,source??null,brand?.name)
  const fields=categoryFields(live.schema).filter(f=>f.visible!==false&&!f.readonly),missing=fields.filter(f=>categoryEmpty(live.values.catProp[f.name]))
  const team=await teamOf(ctx.tenantId,ctx.actorId)
  const filled=await withTextModel(team.textModel,()=>fillRequiredAttributes(live.schema,live.values,facts,attributePictures(live.values)))
  const proposals=filled.filled.filter(f=>missing.some(m=>m.name===f.name)&&!categoryEmpty(filled.values.catProp[f.name])).map(f=>({...f,required:missing.find(m=>m.name===f.name)?.required===true,before:null,after:filled.values.catProp[f.name]}))
  let quality:Json|null=null,qualityMessage=''
  try{
   const q=await callProductApi(listing.connection_id,ctx.tenantId,ctx.actorId,'com.alibaba.cbu.offer.quality.advice.query',{productID:listing.offer_id},ctx.requestId) as Json
   const result=q.result??q
   if(result.success!==true)throw Error('quality unavailable')
   const data=result.result??{},advice=data.isvQualityAdviceModel
   if(advice?.offerId!=null&&String(advice.offerId)!==String(listing.offer_id))throw Error('quality offer mismatch')
   quality={starLevel:data.starLevel??null,advice:(advice?.offerQualityInfoModels??[]).map((a:Json)=>({title:String(a.title??'').slice(0,200),advice:String(a.advice??'').slice(0,500),component:String(a.compName??'')}))}
  }catch{qualityMessage='平台质量建议暂不可用；已按当前编辑规则检查缺失属性。'}
  const report={rules:changes,checkedAt:new Date().toISOString(),total:fields.length,missing:missing.map(f=>({name:f.name,label:f.label,required:f.required===true})),refused:filled.refused,quality,qualityMessage}
  await db.query("UPDATE integration_1688_attribute_reviews SET status='review',cat_id=$2,schema_hash=$3,proposals=$4,report=$5,message=$6,updated_at=now() WHERE id=$1",[id,live.catId,live.hash,JSON.stringify(proposals),JSON.stringify(report),`发现 ${missing.length} 项缺失，生成 ${proposals.length} 项建议；尚未修改平台商品。`])
  await db.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'1688.attributes.scan','1688_listing',$3,$4,$5)",[ctx.tenantId,ctx.actorId,listingId,JSON.stringify({reviewId:id,missing:missing.length,suggestions:proposals.length}),ctx.requestId])
 }catch(e){await db.query("UPDATE integration_1688_attribute_reviews SET status='failed',message=$2,updated_at=now() WHERE id=$1",[id,e instanceof IntegrationError?e.message:'属性扫描失败，请检查模型及接口配置后重试。']);throw e}
 return (await db.query(`SELECT ${reviewColumns} FROM integration_1688_attribute_reviews WHERE id=$1`,[id])).rows[0]
}

export async function approveAttributeReview(ctx:ReviewContext,id:string,revision:number,names:string[]){
 const review=(await db.query('SELECT * FROM integration_1688_attribute_reviews WHERE id=$1 AND tenant_id=$2',[id,ctx.tenantId])).rows[0]
 if(!review)throw new IntegrationError('NOT_FOUND','补齐任务不存在。',404)
 if(review.status!=='review'||review.revision!==revision)throw conflict('任务已变更或已提交，请重新加载。')
 if(!names.length||new Set(names).size!==names.length||names.some(n=>!review.proposals.some((p:Json)=>p.name===n)))throw new IntegrationError('ATTRIBUTE_SELECTION_INVALID','请勾选本次扫描生成的建议。',400)
 const listing=await reviewListing(ctx,review.listing_id),live=await liveAttributeState(ctx,listing,review.scene)
 const patch:Json={}
 if(live.catId!==review.cat_id||live.hash!==review.schema_hash)throw conflict('类目属性规则已经变化，请重新扫描生成建议。')
 for(const name of names){
  const field=categoryFields(live.schema).find(f=>f.name===name),proposal=review.proposals.find((p:Json)=>p.name===name)
  if(!field||field.readonly||field.visible===false||!categoryEmpty(live.values.catProp[name]))throw conflict(`属性 ${proposal.label} 已有值或不可编辑，请重新扫描。`)
  const checked=categoryValue(field,proposal.after)
  if(checked.error||checked.value===undefined)throw conflict(`属性 ${proposal.label} 不再符合当前规则，请重新扫描。`)
  patch[name]=checked.value
 }
 const client=await db.connect()
 try{
  await client.query('BEGIN')
  const connection=(await client.query('SELECT status FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[review.connection_id,ctx.tenantId])).rows[0]
  if(connection?.status!=='connected')throw conflict('店铺连接已停用，请重新加载。')
  const locked=(await client.query('SELECT deletion_state FROM integration_1688_listings WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[review.listing_id,ctx.tenantId])).rows[0]
  if(locked?.deletion_state!=='active')throw conflict('商品已删除或不可操作。')
  if((await client.query("SELECT id FROM integration_1688_attribute_reviews WHERE listing_id=$1 AND status IN ('analyzing','applying','unknown')",[review.listing_id])).rowCount)throw conflict('已有任务正在执行或等待核对，请勿重复提交。')
  const claimed=await client.query("UPDATE integration_1688_attribute_reviews SET status='applying',selected_names=$4,revision=revision+1,updated_at=now(),message='正在提交选中的缺失属性。' WHERE id=$1 AND tenant_id=$2 AND status='review' AND revision=$3 RETURNING id",[id,ctx.tenantId,revision,JSON.stringify(names)])
  if(!claimed.rowCount)throw conflict('任务已被其他人提交，请重新加载。')
  await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'1688.attributes.confirm','1688_listing',$3,$4,$5)",[ctx.tenantId,ctx.actorId,review.listing_id,JSON.stringify({reviewId:id,names}),ctx.requestId]);await client.query('COMMIT')
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
 let accepted=false
 try{
  const args=review.scene==='industry'?{scene:review.scene,bizParam:{industryCategoryId:review.cat_id}}:{scene:review.scene,catId:review.cat_id}
  const response=await callProductApi(review.connection_id,ctx.tenantId,ctx.actorId,'product.increment.editInfo',{...args,offerId:listing.offer_id,dataBody:{formValues:{catProp:patch}}},ctx.requestId) as Json
  if(response.success!==true)throw new IntegrationError('ATTRIBUTE_UPDATE_UNKNOWN','平台没有明确确认更新，请回读核对。',409)
  accepted=true
  await verifyAttributeReview(ctx,{...review,selected_names:names},listing)
 }catch(e){
  const rejected=!accepted&&e instanceof IntegrationError&&e.statusCode===400
  await db.query("UPDATE integration_1688_attribute_reviews SET status=$2,message=$3,updated_at=now() WHERE id=$1 AND status='applying'",[id,rejected?'failed':'unknown',rejected?e.message:'更新结果尚未回读确认，请点击核对结果；系统不会自动重发。'])
 }
 return (await db.query(`SELECT ${reviewColumns} FROM integration_1688_attribute_reviews WHERE id=$1`,[id])).rows[0]
}
export async function verifyAttributeReview(ctx:ReviewContext,review:Json,listing:Json){
 const live=await liveAttributeState(ctx,listing,review.scene)
 const matches=review.selected_names.every((name:string)=>{
  const field=categoryFields(live.schema).find(f=>f.name===name),expected=review.proposals.find((p:Json)=>p.name===name)?.after
  if(!field||expected===undefined||categoryEmpty(live.values.catProp[name]))return false
  const actual=categoryValue(field,live.values.catProp[name]),wanted=categoryValue(field,expected)
  return !actual.error&&!wanted.error&&actual.value!==undefined&&wanted.value!==undefined&&fingerprint(actual.value)===fingerprint(wanted.value)
 })
 if(!matches)throw new IntegrationError('ATTRIBUTE_UPDATE_UNVERIFIED','平台已受理，但选中属性尚未全部回读成功，请稍后核对。',409)
 await db.query("UPDATE integration_1688_attribute_reviews SET status='applied',message='所选属性已更新，并通过平台回读确认。',updated_at=now() WHERE id=$1 AND tenant_id=$2",[review.id,ctx.tenantId])
 await db.query('UPDATE integration_1688_listings SET snapshot=$3,synced_at=now() WHERE id=$1 AND tenant_id=$2',[listing.id,ctx.tenantId,JSON.stringify(live.info)])
 await db.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'1688.attributes.verified','1688_listing',$3,$4,$5)",[ctx.tenantId,ctx.actorId,listing.id,JSON.stringify({reviewId:review.id,names:review.selected_names}),ctx.requestId])
}
