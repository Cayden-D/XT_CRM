import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buildApp } from '../server/app.js'
import { db } from '../server/db.js'
import { saveConnection } from '../server/integrations/1688.js'

// Deleting unused shop connections (product app and performance app): only disabled ones, never one holding work
// that must be kept, and only within the tenant. No platform call is involved.
const originalFetch = globalThis.fetch
globalThis.fetch = async () => { throw new Error('no network in this suite') }
const app = await buildApp(), tenants: string[] = []
try {
  for (let i = 0; i < 2; i++) tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id', ['删除连接测试', `conn-delete-${randomUUID().slice(0, 8)}`])).rows[0].id)
  const tenant = tenants[0]
  const actor = (await db.query("INSERT INTO users(tenant_id,email,password_hash,display_name,status)VALUES($1,$2,'x','店长','active')RETURNING id", [tenant, `${randomUUID()}@delete.test`])).rows[0].id
  const auth = (permissions: string[], t = tenant) => ({ authorization: `Bearer ${app.jwt.sign({ sub: actor, tenantId: t, email: 't', displayName: 't', roles: [], permissions })}` })
  const all = auth(['*'])
  const grant = () => ({ access_token: 'a', refresh_token: 'r', expires_in: 36000, aliId: `del-${randomUUID()}`, refresh_token_timeout: '20990101000000000+0800' })
  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, headers = all) => app.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) })

  // Product app: a duplicate authorization with synced listings and an unpublished draft.
  const shopBase = '/api/integrations/1688/connections'
  const spare = await saveConnection(tenant, actor, grant())
  const beforeRename=(await db.query('SELECT token_ciphertext,ali_id,status FROM integration_1688_connections WHERE id=$1',[spare.id])).rows[0]
  const rename=(payload:object,headers=all)=>app.inject({method:'PATCH',url:`${shopBase}/${spare.id}`,headers,payload})
  assert.equal((await rename({name:'新名称'},auth(['integration:read']))).statusCode,403)
  assert.equal((await rename({name:'新名称'},auth(['*'],tenants[1]))).statusCode,404)
  assert.equal((await rename({name:'   '})).statusCode,400)
  assert.equal((await rename({name:'x'.repeat(101)})).statusCode,400)
  assert.equal((await rename({name:'新名称',aliId:'123'})).statusCode,400)
  const renamed=await rename({name:'  本公司现货店铺  ',expectedName:spare.display_name})
  assert.equal(renamed.statusCode,200,renamed.body);assert.equal(renamed.json().data.display_name,'本公司现货店铺')
  assert.ok(!renamed.body.includes('token_ciphertext'))
  assert.deepEqual((await db.query('SELECT token_ciphertext,ali_id,status FROM integration_1688_connections WHERE id=$1',[spare.id])).rows[0],beforeRename)
  assert.equal((await rename({name:'过期编辑',expectedName:spare.display_name})).statusCode,409)
  const renamedAudit=(await db.query("SELECT before_data,after_data FROM audit_logs WHERE entity_id=$1 AND action='1688.connection.rename'",[spare.id])).rows[0]
  assert.equal(renamedAudit.before_data.displayName,spare.display_name);assert.equal(renamedAudit.after_data.displayName,'本公司现货店铺')
  await db.query("INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot) VALUES($1,$2,'111','同步商品','published','{}')", [tenant, spare.id])
  const product = (await db.query("INSERT INTO products(tenant_id,name,sku) VALUES($1,'测试产品',$2) RETURNING id", [tenant, `SKU-${randomUUID().slice(0, 6)}`])).rows[0].id
  await db.query("INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body) VALUES($1,$2,$3,'1','cbu','{}','{}')", [tenant, spare.id, product])
  // A connected shop cannot be deleted; it must be disabled first.
  const active = await call('DELETE', `${shopBase}/${spare.id}`)
  assert.equal(active.statusCode, 409); assert.equal(active.json().error, 'CONNECTION_ACTIVE')
  assert.equal((await call('POST', `${shopBase}/${spare.id}/disable`)).statusCode, 200)
  await db.query("UPDATE integration_1688_publish_drafts SET status='unknown' WHERE connection_id=$1",[spare.id])
  assert.equal((await call('DELETE',`${shopBase}/${spare.id}`)).json().error,'CONNECTION_BUSY')
  assert.equal((await app.inject({method:'DELETE',url:`${shopBase}/${spare.id}`,headers:all,payload:{deletePublishedRecords:true}})).json().error,'CONNECTION_BUSY')
  await db.query("UPDATE integration_1688_publish_drafts SET status='draft' WHERE connection_id=$1",[spare.id])
  const draft=(await db.query('SELECT id FROM integration_1688_publish_drafts WHERE connection_id=$1',[spare.id])).rows[0]
  const agent=(await db.query("INSERT INTO integration_1688_agent_jobs(tenant_id,connection_id,draft_id,settings_revision,draft_revision,status)VALUES($1,$2,$3,1,1,'analyzing')RETURNING id",[tenant,spare.id,draft.id])).rows[0]
  for(const status of ['analyzing','publishing','unknown']){
    await db.query('UPDATE integration_1688_agent_jobs SET status=$2 WHERE id=$1',[agent.id,status])
    assert.equal((await call('DELETE',`${shopBase}/${spare.id}`)).json().error,'CONNECTION_BUSY',status)
  }
  await db.query("UPDATE integration_1688_agent_jobs SET status='cancelled' WHERE id=$1",[agent.id])
  const source=(await db.query("INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title)VALUES($1,'1688','123','https://detail.1688.com/offer/123.html','删除保护测试')RETURNING id",[tenant])).rows[0]
  const queue=(await db.query("INSERT INTO integration_1688_collection_queue_jobs(tenant_id,connection_id,collected_product_id,source_updated_at,status)VALUES($1,$2,$3,now(),'processing')RETURNING id",[tenant,spare.id,source.id])).rows[0]
  for(const status of ['processing','unknown']){
    await db.query('UPDATE integration_1688_collection_queue_jobs SET status=$2 WHERE id=$1',[queue.id,status])
    assert.equal((await call('DELETE',`${shopBase}/${spare.id}`)).json().error,'CONNECTION_BUSY',status)
  }
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='cancelled' WHERE id=$1",[queue.id])
  const usage = (await call('GET', `${shopBase}/${spare.id}/usage`)).json().data
  assert.deepEqual([usage.status, usage.listings, usage.drafts, usage.published], ['disabled', 1, 1, 0])
  // Other tenants and people without manage permission cannot delete it.
  assert.equal((await call('DELETE', `${shopBase}/${spare.id}`, auth(['*'], tenants[1]))).statusCode, 404)
  assert.equal((await call('DELETE', `${shopBase}/${spare.id}`, auth(['integration:read']))).statusCode, 403)
  assert.equal((await call('DELETE', `${shopBase}/${spare.id}`)).statusCode, 200)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_listings WHERE connection_id=$1', [spare.id])).rows[0].n, 0)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_publish_drafts WHERE connection_id=$1', [spare.id])).rows[0].n, 0)
  assert.equal((await db.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id=$1 AND action='1688.connection.delete' AND entity_id=$2", [tenant, spare.id])).rows[0].n, 1)
  // Confirmed deletion also removes published records, without deleting system products or refunding old charges.
  const used = await saveConnection(tenant, actor, grant())
  const published=(await db.query("INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body,status,offer_id) VALUES($1,$2,$3,'1','cbu','{}','{}','published','222')RETURNING id", [tenant, used.id, product])).rows[0]
  const anotherProduct=(await db.query("INSERT INTO products(tenant_id,name,sku)VALUES($1,'已有平台ID的产品',$2)RETURNING id",[tenant,`KEEP-${randomUUID()}`])).rows[0].id
  await db.query("INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body,status,offer_id) VALUES($1,$2,$3,'1','cbu','{}','{}','failed','333')", [tenant, used.id, anotherProduct])
  await db.query("INSERT INTO integration_1688_agent_jobs(tenant_id,connection_id,draft_id,settings_revision,draft_revision,status)VALUES($1,$2,$3,1,1,'published')",[tenant,used.id,published.id])
  await db.query("INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot,product_id)VALUES($1,$2,'222','保留的线上商品','published','{}',$3)",[tenant,used.id,product])
  await db.query('INSERT INTO team_ai_settings(tenant_id,owner_user_id,credits)VALUES($1,$2,100)',[tenant,actor])
  await db.query("INSERT INTO team_credit_ledger(tenant_id,owner_user_id,delta,balance_after,reason,ref_id,note)VALUES($1,$2,-20,100,'publish',$3,'历史发布扣费')",[tenant,actor,published.id])
  const log=(await db.query("INSERT INTO integration_1688_operations(tenant_id,connection_id,api_name,outcome)VALUES($1,$2,'fixture.publish','success')RETURNING id",[tenant,used.id])).rows[0]
  await call('POST', `${shopBase}/${used.id}/disable`)
  const kept = await call('DELETE', `${shopBase}/${used.id}`)
  assert.equal(kept.statusCode, 409); assert.equal(kept.json().error, 'CONFIRM_PUBLISHED_DELETE')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_connections WHERE id=$1', [used.id])).rows[0].n, 1)
  const confirmed=await app.inject({method:'DELETE',url:`${shopBase}/${used.id}`,headers:all,payload:{deletePublishedRecords:true}})
  assert.equal(confirmed.statusCode,200,confirmed.body)
  for(const table of ['integration_1688_connections','integration_1688_publish_drafts','integration_1688_listings','integration_1688_agent_jobs']){
    const key=table==='integration_1688_connections'?'id':'connection_id'
    assert.equal((await db.query(`SELECT count(*)::int n FROM ${table} WHERE ${key}=$1`,[used.id])).rows[0].n,0,table)
  }
  assert.equal((await db.query('SELECT count(*)::int n FROM products WHERE id=$1',[product])).rows[0].n,1)
  assert.equal((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits,100)
  assert.equal((await db.query('SELECT count(*)::int n FROM team_credit_ledger WHERE ref_id=$1',[published.id])).rows[0].n,1)
  assert.equal((await db.query('SELECT connection_id FROM integration_1688_operations WHERE id=$1',[log.id])).rows[0].connection_id,null)
  const deleteAudit=(await db.query("SELECT after_data FROM audit_logs WHERE entity_id=$1 AND action='1688.connection.delete'",[used.id])).rows[0]
  assert.equal(deleteAudit.after_data.published,2)
  assert.equal(deleteAudit.after_data.deletePublishedRecords,true)

  // Performance app: synced buyers and orders go with it; a buyer with a follow-up keeps it.
  const perfBase = '/api/integrations/1688/performance/connections'
  const perf = await saveConnection(tenant, actor, grant(), Date.now(), 'performance')
  const buyer = (await db.query("INSERT INTO perf_buyers(tenant_id,connection_id,buyer_key) VALUES($1,$2,'buyer-x') RETURNING id", [tenant, perf.id])).rows[0].id
  await db.query("INSERT INTO perf_orders(tenant_id,connection_id,order_id,buyer_open_uid,status,total_amount,placed_at) VALUES($1,$2,'9001','buyer-x','success',10,now())", [tenant, perf.id])
  assert.match((await call('DELETE', `${perfBase}/${perf.id}`)).json().message, /请先停用/)
  await call('POST', `${perfBase}/${perf.id}/disable`)
  const followup = (await db.query("INSERT INTO cust_followups(tenant_id,buyer_id,method,content,need_follow_up) VALUES($1,$2,'other','回访',false) RETURNING id", [tenant, buyer])).rows[0].id
  const perfUsage = (await call('GET', `${perfBase}/${perf.id}/usage`)).json().data
  assert.deepEqual([perfUsage.orders, perfUsage.buyers, perfUsage.followups], [1, 1, 1])
  const blocked = await call('DELETE', `${perfBase}/${perf.id}`)
  assert.equal(blocked.statusCode, 409); assert.match(blocked.json().message, /1 条跟进记录/)
  await db.query('DELETE FROM cust_followups WHERE id=$1', [followup])
  assert.equal((await call('DELETE', `${perfBase}/${perf.id}`, auth(['performance:read']))).statusCode, 403)
  assert.equal((await call('DELETE', `${perfBase}/${perf.id}`)).statusCode, 200)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM perf_orders WHERE connection_id=$1', [perf.id])).rows[0].n, 0)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM perf_buyers WHERE id=$1', [buyer])).rows[0].n, 0)

  console.log(JSON.stringify({ renameWithoutToken:'ok',renameConflict:'ok',renameIdentityPreserved:'ok',busyWorkKept:'ok',mustDisableFirst: 'ok', productUsage: 'ok', productDelete: 'ok', publishedDeletedAfterConfirmation:'ok',productAndCreditLedgerKept:'ok',perfDelete: 'ok', followupsKept: 'ok', isolation: 'ok', permissions: 'ok', audited: 'ok' }))
} finally {
  globalThis.fetch = originalFetch
  for (const id of tenants) { await db.query('DELETE FROM audit_logs WHERE tenant_id=$1', [id]); await db.query('DELETE FROM integration_1688_publish_drafts WHERE tenant_id=$1', [id]); await db.query('DELETE FROM tenants WHERE id=$1', [id]) }
  await app.close(); await db.end()
}
