import {createHash} from 'node:crypto'
import {categoryFields,categoryEmpty,categoryValue} from '../../shared/1688-category-values.js'
import {callProductApi,IntegrationError,parseBusinessData} from './1688.js'
import {db} from '../db.js'
type Json=Record<string,any>
const canonical=(v:any):any=>Array.isArray(v)?v.map(canonical):v&&typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(k=>[k,canonical(v[k])])):v
export const fingerprint=(v:any)=>createHash('sha256').update(JSON.stringify(canonical(v))).digest('hex')
/** Ignore filled values, but retain option IDs and type/visibility/constraint changes. */
export function ruleFingerprint(schema:Json){
 const clean=(v:any):any=>Array.isArray(v)?v.map(clean):v&&typeof v==='object'?Object.fromEntries(Object.entries(v).filter(([k])=>!(k==='value'&&v.uiType)).map(([k,x])=>[k,k==='fields'&&x&&typeof x==='object'?clean(Object.fromEntries(Object.entries(x).filter(([n])=>n!=='value'))):clean(x)])):v
 return fingerprint(clean(schema.data?.catProp??{}))
}
export async function rememberCategoryRules(connectionId:string,catId:string,scene:string,schema:Json){
 const data=structuredClone(schema.data?.catProp??{})
 if(data.fields){delete data.fields.value;for(const f of data.fields.dataSource??[])delete f.value}
 const old=(await db.query('SELECT rule_data,schema_hash,changes FROM integration_1688_category_rule_checks WHERE connection_id=$1 AND cat_id=$2 AND scene=$3',[connectionId,catId,scene])).rows[0]
 const changes=old?.schema_hash===ruleFingerprint(schema)?old.changes:old?reconcileCategoryValues({data:{catProp:old.rule_data}},{data:{catProp:data}},{}).changes:{baseline:true,added:[],removed:[],changed:[],remapped:[],invalid:[]}
 await db.query(`INSERT INTO integration_1688_category_rule_checks AS previous(connection_id,cat_id,scene,schema_hash,rule_data,changes)VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(connection_id,cat_id,scene) DO UPDATE SET schema_hash=excluded.schema_hash,rule_data=excluded.rule_data,changes=CASE WHEN previous.schema_hash=excluded.schema_hash THEN previous.changes ELSE excluded.changes END,checked_at=now()`,[connectionId,catId,scene,ruleFingerprint(schema),JSON.stringify(data),JSON.stringify(changes)])
 return changes
}
const normalized=(v:unknown)=>String(v??'').trim().toLocaleLowerCase().replace(/\s/g,'')
export function reconcileCategoryValues(previous:Json,current:Json,values:Json){
 const old=categoryFields(previous),fields=categoryFields(current),catProp:Json={},remapped:string[]=[],invalid:Array<{name:string;label:string;reason:string}>=[]
 if(Array.isArray(values.catProp?.custom))catProp.custom=structuredClone(values.catProp.custom)
 const added=fields.filter(f=>!old.some(p=>p.name===f.name)).map(f=>String(f.label||f.name))
 const removed=old.filter(f=>!fields.some(p=>p.name===f.name)).map(f=>String(f.label||f.name))
 const changed=fields.filter(f=>{const prior=old.find(p=>p.name===f.name);return prior&&fingerprint(prior)!==fingerprint(f)}).map(f=>String(f.label||f.name))
 const used=new Set<string>()
 for(const field of fields){
  if(!field?.name||field.visible===false||field.readonly===true)continue
  const sameId=field.propertyId==null?[]:old.filter(p=>p.propertyId!=null&&String(p.propertyId)===String(field.propertyId))
  const byName=old.filter(p=>p.name===field.name&&(!p.label||!field.label||normalized(p.label)===normalized(field.label)))
  const byLabel=old.filter(p=>normalized(p.label)===normalized(field.label))
  const candidates=sameId.length?sameId:byName.length?byName:byLabel
  // Ambiguous old fields cannot be silently moved to a new attribute.
  if(candidates.length!==1)continue
  const prior=candidates[0],input=values.catProp?.[prior.name]
  if(categoryEmpty(input,field))continue
  if(used.has(prior.name)){invalid.push({name:field.name,label:field.label||field.name,reason:'旧属性对应多个新字段，需人工核对'});continue}
  used.add(prior.name)
  const checked=categoryValue(field,input)
  if(checked.error){invalid.push({name:field.name,label:field.label||field.name,reason:checked.error});continue}
  catProp[field.name]=checked.value
  if(prior.name!==field.name||fingerprint(input)!==fingerprint(checked.value))remapped.push(String(field.label||field.name))
 }
 const next:Json={...values}
 if(values.catProp!==undefined||Object.keys(catProp).length)next.catProp=catProp
 return {values:next,changes:{added,removed,changed,remapped,invalid}}
}

/** Each Agent run refreshes rules in the exact shop/category/scene; no global cache can leak shop-specific choices. */
export async function refreshAgentCategoryRules(draft:Json,tenant:string,actor:string,requestId:string){
 const args=draft.scene==='industry'?{scene:draft.scene,bizParam:{industryCategoryId:draft.cat_id}}:{scene:draft.scene,catId:draft.cat_id}
 const latest=parseBusinessData(await callProductApi(draft.connection_id,tenant,actor,'alibaba.new.product.getSchema',args,requestId)) as Json
 if(!latest?.global||!latest.data||!latest.data.title||!latest.data.primaryPicture)throw new IntegrationError('INVALID_SCHEMA','平台未返回完整的当前发布规则，本次未提交。',502)
 const returnedCat=latest.global.systemParam?.catId
 if(returnedCat!=null&&String(returnedCat)!==String(draft.cat_id))throw new IntegrationError('SCHEMA_CATEGORY_CHANGED','平台返回的类目与草稿不同，请重新核对类目。',409)
 await rememberCategoryRules(draft.connection_id,String(draft.cat_id),draft.scene,latest)
 // Sale choices define SKU identities, prices and stocks. Keep the enriched sub-schema only when its base rules match.
 if(fingerprint(latest.data.saleProp??null)!==fingerprint(draft.platform_schema.data?.saleProp??null)&&draft.data_body.formValues.skuTable?.length)throw new IntegrationError('SCHEMA_SALE_CHANGED','平台销售规格规则已变化，请重新获取销售规格并核对 SKU 映射后发布。',409)
 const sku=latest.data.skuTable
 if(sku?.supportLevelProp===true||sku?.fields?.supportLevelProp===true){
  const partial=parseBusinessData(await callProductApi(draft.connection_id,tenant,actor,'alibaba.new.product.getSubSchema',{...args,catId:draft.cat_id,dataBody:{global:latest.global,data:{skuTable:{}}}},requestId)) as Json
  if(partial.reload===true)throw new IntegrationError('SCHEMA_RELOAD_REQUIRED','平台要求重新加载规则，请重新运行任务。',409)
  if(!Array.isArray(partial.data?.skuTable?.fields?.column))throw new IntegrationError('INVALID_SCHEMA','平台没有返回有效的 SKU 级联规则。',502)
  latest.data.skuTable={...sku,...partial.data.skuTable,fields:{...sku.fields,...partial.data.skuTable.fields}}
 }
 const reconciled=reconcileCategoryValues(draft.platform_schema,latest,draft.data_body.formValues)
 const values:Json={...reconciled.values}
 // New defaults are only accepted for empty non-commercial fields. Product prices, stock and images are never reset.
 const commercial=new Set(['title','primaryPicture','description','saleProp','skuTable','priceRange','quotationType','beginAmount','officialLogistics'])
 for(const [name,node] of Object.entries(latest.data) as [string,Json][]){if(name==='catProp'||commercial.has(name)||values[name]!=null)continue;if(node.fields?.value!==undefined)values[name]=node.fields.value}
 const body={...draft.data_body,global:latest.global,formValues:values},oldHash=fingerprint(draft.platform_schema),newHash=fingerprint(latest)
 const report={checkedAt:new Date().toISOString(),previousHash:oldHash,currentHash:newHash,...reconciled.changes}
 if(oldHash===newHash&&fingerprint(body)===fingerprint(draft.data_body))return {draft,report}
 const saved=(await db.query("UPDATE integration_1688_publish_drafts SET platform_schema=$4,data_body=$5,revision=revision+1,updated_at=now() WHERE id=$1 AND tenant_id=$2 AND revision=$3 AND status IN ('draft','failed') RETURNING *",[draft.id,tenant,draft.revision,JSON.stringify(latest),JSON.stringify(body)])).rows[0]
 if(!saved)throw new IntegrationError('DRAFT_CONFLICT','读取平台规则期间草稿已被修改，请重新打开。',409)
 return {draft:saved,report}
}
