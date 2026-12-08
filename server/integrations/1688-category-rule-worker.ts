import {randomUUID} from 'node:crypto'
import {config} from '../config.js'
import {db} from '../db.js'
import {callProductApi,parseBusinessData} from './1688.js'
import {rememberCategoryRules} from './1688-category-rules.js'
const backoff=new Map<string,number>()
/** Read one previously encountered shop/category/scene per tick, at most once per day. No AI or product writes. */
export async function checkOneCategoryRule(){
 const client=await db.connect()
 let currentKey:string|undefined
 try{
  await client.query('BEGIN')
  if(!(await client.query("SELECT pg_try_advisory_xact_lock(hashtext('1688-category-rule-check')) locked")).rows[0].locked)return false
  for(const [key,until] of backoff)if(until<Date.now())backoff.delete(key)
  const row=(await client.query(`SELECT r.*,c.tenant_id,c.created_by FROM integration_1688_category_rule_checks r JOIN integration_1688_connections c ON c.id=r.connection_id WHERE r.checked_at<now()-interval '1 day' AND c.status='connected' AND c.created_by IS NOT NULL AND NOT((r.connection_id::text||':'||r.cat_id||':'||r.scene)=ANY($1::text[])) ORDER BY r.checked_at LIMIT 1`,[[...backoff.keys()]])).rows[0]
  if(!row)return false
  currentKey=`${row.connection_id}:${row.cat_id}:${row.scene}`
  const args=row.scene==='industry'?{scene:row.scene,bizParam:{industryCategoryId:row.cat_id}}:{scene:row.scene,catId:row.cat_id}
  const schema=parseBusinessData(await callProductApi(row.connection_id,row.tenant_id,row.created_by,'alibaba.new.product.getSchema',args,randomUUID()))
  if(!Array.isArray((schema as any).data?.catProp?.fields?.dataSource))throw Error('Category rule check returned no attributes')
  await rememberCategoryRules(row.connection_id,row.cat_id,row.scene,schema)
  await client.query('COMMIT');return true
 }catch(error){if(currentKey)backoff.set(currentKey,Date.now()+3_600_000);throw error}finally{await client.query('ROLLBACK').catch(()=>{});client.release()}
}
export function startCategoryRuleChecks(onError:(error:unknown)=>void){
 if(config.ATTRIBUTE_RULE_CHECKS_ENABLED!=='true')return async()=>{}
 let stopped=false,current:Promise<void>|null=null
 const tick=()=>{if(stopped||current)return;current=checkOneCategoryRule().then(()=>{},onError).finally(()=>{current=null})}
 const timer=setInterval(tick,60_000);timer.unref();tick()
 return async()=>{stopped=true;clearInterval(timer);await current}
}
