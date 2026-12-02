import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buildApp } from '../server/app.js'
import { db } from '../server/db.js'
import { saveConnection } from '../server/integrations/1688.js'
import { recoverCollectionQueue, runCollectionQueueOnce } from '../server/integrations/1688-collection-queue.js'
import { cancelQueuedCollection } from '../server/integrations/collection-queue-controls.js'

const app=await buildApp(),tenants:string[]=[],originalFetch=globalThis.fetch
let external=0
globalThis.fetch=async()=>{external++;throw new Error('No platform or model request is allowed in queue recovery tests')}
try{
  for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['queue recovery fixture',`recovery-${randomUUID()}`])).rows[0].id)
  const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'恢复测试','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
  await db.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,credits)VALUES($1,$2,1000)',[actor,tenant])
  const shop=await saveConnection(tenant,actor,{aliId:`recovery-${randomUUID()}`,access_token:'fixture',expires_in:36000})
  await db.query('INSERT INTO integration_1688_agent_settings(tenant_id,connection_id,enabled)VALUES($1,$2,true)',[tenant,shop.id])
  await db.query('INSERT INTO integration_1688_collection_queue_settings(tenant_id,connection_id,enabled)VALUES($1,$2,true)',[tenant,shop.id])
  const auth=(permissions=['*'],tenantId=tenant)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'fixture',roles:[],permissions})}`})
  const api=(method:'GET'|'POST'|'DELETE',url:string,payload?:object,headers:Record<string,string>=auth())=>app.inject({method,url,headers,...(payload?{payload}:{})})
  const cancel=(id:string,headers=auth())=>api('POST',`/api/integrations/1688/agent/queue/${id}/cancel`,{confirmed:true},headers)
  const remove=(id:string,headers=auth())=>api('DELETE',`/api/product-collections/${id}`,undefined,headers)
  const retry=(id:string)=>api('POST',`/api/integrations/1688/agent/queue-jobs/retry`,{collectedProductIds:[id]})
  async function fixture(status='queued',phase='screening'){
    // No source category: if a test worker claims it, it must stop before contacting a platform or model.
    const source=(await db.query("INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,collected_by)VALUES($1,'1688',$2,'https://detail.1688.com/offer/1.html','恢复测试商品',$3)RETURNING id,updated_at,source_product_id",[tenant,randomUUID(),actor])).rows[0]
    const job=(await db.query("UPDATE integration_1688_collection_queue_jobs SET status=$2,phase=$3,available_at=now()+interval '1 day' WHERE collected_product_id=$1 RETURNING id",[source.id,status,phase])).rows[0]
    return {id:source.id,job:job.id,updated:source.updated_at,key:source.source_product_id}
  }
  const queued=await fixture()
  assert.equal((await cancel(queued.id,auth(['collection:read']))).statusCode,403)
  assert.equal((await api('POST',`/api/integrations/1688/agent/queue/${queued.id}/cancel`,{})).statusCode,400)
  assert.equal((await cancel(queued.id,auth(['*'],tenants[1]))).statusCode,404)
  assert.equal((await cancel(queued.id)).statusCode,200)
  assert.equal((await cancel(queued.id)).statusCode,200,'cancel is idempotent')
  assert.equal((await retry(queued.id)).json().data.queued[0],queued.id,'cancelled unpublished tasks can be retried')
  assert.equal((await remove(queued.id,auth(['collection:delete']))).statusCode,204,'deleting an unstarted job atomically removes its source and queue row')
  assert.equal((await db.query('SELECT 1 FROM integration_1688_collection_queue_jobs WHERE id=$1',[queued.job])).rows.length,0)

  const reupload=await fixture()
  await cancel(reupload.id)
  const key=(await api('POST','/api/product-collections/access-key')).json().data.key
  const upload=()=>api('POST','/api/product-collections/import',{source:'1688',sourceProductId:reupload.key,sourceUrl:'https://detail.1688.com/offer/1.html',title:'重新采集恢复任务',variants:[{label:'黑色',price:34.2,stock:10}]},{'x-collector-key':key})
  assert.equal((await upload()).json().data.queuedShop.id,shop.id,'re-uploading an unchanged-category cancelled source must enqueue again')
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='blocked' WHERE id=$1",[reupload.job])
  assert.equal((await upload()).json().data.queuedShop.id,shop.id,'re-uploading an unpublished failed source also starts a fresh attempt')
  assert.equal((await remove(reupload.id)).statusCode,204)

  const live=await fixture('processing')
  await db.query("UPDATE integration_1688_collection_queue_jobs SET worker_id=$2,lease_until=now()+interval '2 minutes' WHERE id=$1",[live.job,randomUUID()])
  assert.equal((await cancel(live.id)).statusCode,409)
  assert.equal((await remove(live.id)).json().error,'QUEUE_ACTIVE')
  const uncertain=await fixture('unknown','publishing')
  assert.equal((await cancel(uncertain.id)).statusCode,409)
  assert.equal((await remove(uncertain.id)).statusCode,409)
  assert.deepEqual((await retry(uncertain.id)).json().data.queued,[])

  const exhausted=await fixture(),next=await fixture()
  await db.query("UPDATE integration_1688_collection_queue_jobs SET attempts=3,available_at=now(),created_at=now()-interval '1 day' WHERE id=$1",[exhausted.job])
  await db.query('UPDATE integration_1688_collection_queue_jobs SET available_at=now() WHERE id=$1',[next.job])
  assert.equal(await runCollectionQueueOnce(),true,'an exhausted oldest row must not prevent later jobs being claimed')
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[next.job])).rows[0].status,'blocked')
  const listed=await api('GET','/api/product-collections')
  assert.equal(listed.json().data.find((p:any)=>p.id===exhausted.id).queue_status,'failed','reading the collection repairs legacy exhausted rows even without a worker')
  assert.equal((await retry(exhausted.id)).json().data.queued[0],exhausted.id)
  assert.equal((await remove(exhausted.id)).statusCode,204)

  const noLease=await fixture('processing'),expiredPublish=await fixture('processing','publishing')
  await db.query("UPDATE integration_1688_collection_queue_jobs SET lease_until=NULL,updated_at=now()-interval '5 minutes' WHERE id=ANY($1::uuid[])",[[noLease.job,expiredPublish.job]])
  await recoverCollectionQueue(tenant)
  const states=(await db.query('SELECT id,status FROM integration_1688_collection_queue_jobs WHERE id=ANY($1::uuid[])',[[noLease.job,expiredPublish.job]])).rows
  assert.equal(states.find(j=>j.id===noLease.job).status,'queued')
  assert.equal(states.find(j=>j.id===expiredPublish.job).status,'unknown')
  assert.equal((await remove(expiredPublish.id)).statusCode,409)
  assert.equal((await db.query('SELECT updated_at FROM collected_products WHERE id=$1',[noLease.id])).rows[0].updated_at.getTime(),noLease.updated.getTime(),'state repair does not invalidate source snapshots')
  assert.equal((await remove(noLease.id)).statusCode,204)

  const disconnected=await fixture()
  await db.query("UPDATE integration_1688_collection_queue_jobs SET updated_at=now()-interval '5 minutes' WHERE id=$1",[disconnected.job])
  await db.query("UPDATE integration_1688_connections SET status='reauthorize' WHERE id=$1",[shop.id])
  const queue=(await api('GET','/api/integrations/1688/agent/queue')).json().data.jobs.find((j:any)=>j.id===disconnected.job)
  assert.equal(queue.status,'blocked');assert.match(queue.message,/连接已失效/)
  await db.query("UPDATE integration_1688_connections SET status='connected' WHERE id=$1",[shop.id])
  assert.equal((await retry(disconnected.id)).json().data.queued[0],disconnected.id)
  assert.equal((await remove(disconnected.id)).statusCode,204)

  const protectedDraft=await fixture('blocked')
  const product=(await db.query("INSERT INTO products(tenant_id,sku,name)VALUES($1,$2,'已建档')RETURNING id",[tenant,randomUUID()])).rows[0].id
  const draft=(await db.query("INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body,status)VALUES($1,$2,$3,'1','cbu','{}','{}','unknown')RETURNING id",[tenant,shop.id,product])).rows[0].id
  await db.query('UPDATE integration_1688_collection_queue_jobs SET draft_id=$2 WHERE id=$1',[protectedDraft.job,draft])
  assert.equal((await remove(protectedDraft.id)).statusCode,409,'unknown draft cannot be hidden behind a blocked queue status')
  await db.query("UPDATE integration_1688_publish_drafts SET status='draft' WHERE id=$1",[draft])
  await db.query("INSERT INTO integration_1688_agent_jobs(tenant_id,connection_id,draft_id,actor_id,settings_revision,draft_revision,status)VALUES($1,$2,$3,$4,1,0,'analyzing')",[tenant,shop.id,draft,actor])
  assert.equal((await remove(protectedDraft.id)).statusCode,409,'a separate active Agent still protects the draft')

  const locked=await fixture(),client=await db.connect()
  try{
    await client.query('BEGIN');await client.query('SELECT id FROM collected_products WHERE id=$1 FOR UPDATE',[locked.id])
    await cancelQueuedCollection(client,tenant,locked.id)
    await client.query('UPDATE integration_1688_collection_queue_jobs SET available_at=now() WHERE id=$1',[locked.job])
    assert.equal(await runCollectionQueueOnce(),false,'claim skips a cancelling transaction, with no stale worker starting afterwards')
    await client.query('COMMIT')
  }finally{client.release()}
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[locked.job])).rows[0].status,'cancelled')
  assert.equal((await remove(locked.id,auth(['*'],tenants[1]))).statusCode,404)
  assert.equal(external,0)
  console.log(JSON.stringify({cancel:'ok',queuedDelete:'ok',retryCancelled:'ok',reupload:'ok',liveWorkerGuard:'ok',unknownPublishGuard:'ok',attemptLimitStarvation:'ok',nullLeaseRecovery:'ok',disconnectedShop:'ok',draftGuard:'ok',claimRace:'ok',permissions:'ok',tenantIsolation:'ok',externalCalls:external}))
}finally{
  globalThis.fetch=originalFetch
  for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}
  await app.close();await db.end()
}
