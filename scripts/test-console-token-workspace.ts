import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
// This suite deliberately installs a deployment-specific trigger fixture. Never run it against a business database.
assert.match(process.env.DB_NAME??'',/(?:_qa_|_test|^test_)/,'Run workspace regression in an explicitly selected isolated test database')
process.env.ALI1688_APP_KEY='workspace-product-app';process.env.ALI1688_APP_SECRET='workspace-product-secret';process.env.ALI1688_TOKEN_ENCRYPTION_KEY='34'.repeat(32)
const [{buildApp},{db},{decryptGrant},{consoleTokenFailure}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/integrations/1688-console-token.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[],actors:string[]=[]
let platformCalls=0
globalThis.fetch=async()=>{platformCalls++;throw new Error('Workspace Token saves must not call the platform')}
const main='99100000001',second='99100000002',other='99100000003',concurrent='99100000004'
const rootToken='workspace-root-token-fixture',otherToken='workspace-other-token-fixture'
try{
 await db.query(await readFile(new URL('./fixtures/1688-workspace-owner.sql',import.meta.url),'utf8'))
 for(let i=0;i<2;i++){
  const tenant=(await db.query('INSERT INTO tenants(name,slug,ali1688_owner_id)VALUES($1,$2,$3)RETURNING id',['workspace fixture',`workspace-${randomUUID()}`,i===0?main:second])).rows[0].id
  tenants.push(tenant)
  actors.push((await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'workspace fixture','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id)
 }
 await db.query('INSERT INTO tenant_1688_shops(tenant_id,ali_id)VALUES($1,$2),($1,$3),($1,$4),($5,$6)',[tenants[0],main,other,concurrent,tenants[1],second])
 const auth=(i=0,permissions=['*'])=>({authorization:`Bearer ${app.jwt.sign({sub:actors[i],tenantId:tenants[i],email:'fixture',displayName:'fixture',roles:[],permissions})}`})
 const post=(body:object,i=0)=>app.inject({method:'POST',url:'/api/integrations/1688/authorizations/token',headers:auth(i),payload:body})
 const shops=await app.inject({method:'GET',url:'/api/integrations/1688/authorizations/token/shops',headers:auth()})
 assert.equal(shops.statusCode,200,shops.body);assert.equal(shops.json().defaultAliId,main);assert.equal(shops.json().restricted,true)
 assert.deepEqual(new Set(shops.json().data.map((s:{aliId:string})=>s.aliId)),new Set([main,other,concurrent]));assert.ok(!shops.body.includes(second))
 assert.equal((await app.inject({method:'GET',url:'/api/integrations/1688/authorizations/token/shops',headers:auth(0,['integration:read'])})).statusCode,403)
 assert.equal((await post({token:rootToken,name:'没有选择账号'})).json().error,'TOKEN_WORKSPACE_SHOP_REQUIRED')
 const saved=await post({token:rootToken,name:'工作区主店铺',aliId:main})
 assert.equal(saved.statusCode,201,saved.body);assert.equal(saved.json().data.ali_id,main)
 const id=saved.json().data.id
 const beforeAccidental=(await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[id])).rows[0].data
 const accidental=await post({token:'workspace-accidental-new-token-fixture',name:'新店名称',aliId:main})
 assert.equal(accidental.statusCode,409,accidental.body);assert.equal(accidental.json().error,'TOKEN_CONNECTION_EXISTS')
 assert.deepEqual((await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[id])).rows[0].data,beforeAccidental,'adding the same shop cannot silently rotate or rename it')
 const rotated=await post({token:'workspace-replacement-token-fixture',connectionId:id})
 assert.equal(rotated.statusCode,201,rotated.body);assert.equal(rotated.json().data.id,id,'an explicit update keeps its connection id')
 assert.equal(rotated.json().data.display_name,'工作区主店铺')
 const beforeSecond=(await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[id])).rows[0].data
 const alternate=await post({token:otherToken,aliId:other,name:'工作区第二店铺'})
 assert.equal(alternate.statusCode,201,alternate.body);assert.equal(alternate.json().data.ali_id,other)
 assert.deepEqual((await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[id])).rows[0].data,beforeSecond,'a new shop keeps the first shop and its credential intact')
 assert.equal((await post({token:otherToken})).json().data.id,alternate.json().data.id,'a duplicate Token must keep its saved shop instead of being moved to the default')
 assert.equal((await post({token:'workspace-mismatch-token-fixture',connectionId:alternate.json().data.id,aliId:main})).statusCode,409)
 assert.equal((await post({token:'workspace-forbidden-token-fixture',aliId:second})).statusCode,403)
 assert.equal((await post({token:otherToken},1)).statusCode,409)
 assert.equal((await post({token:'workspace-cross-connection-token',connectionId:id},1)).statusCode,404)
 const available=await app.inject({method:'GET',url:'/api/integrations/1688/authorizations/token/shops',headers:auth()})
 assert.equal(available.json().data.find((s:any)=>s.aliId===main).connectionId,id)
 assert.equal(available.json().data.find((s:any)=>s.aliId===other).connectionId,alternate.json().data.id)
 assert.equal(available.json().data.find((s:any)=>s.aliId===concurrent).connectionId,null)
 assert.equal((await post({token:otherToken,name:'重复提交不应改名'})).json().error,'TOKEN_CONNECTION_EXISTS')
 assert.equal((await post({token:otherToken,aliId:main})).statusCode,409,'a duplicate credential cannot be moved to another saved shop')
 const concurrentResults=await Promise.all(Array.from({length:4},(_,i)=>post({token:`workspace-parallel-token-fixture-${i}`,aliId:concurrent})))
 assert.deepEqual(concurrentResults.map(r=>r.statusCode).sort(),[201,409,409,409])
 assert.ok(concurrentResults.filter(r=>r.statusCode===409).every(r=>r.json().error==='TOKEN_CONNECTION_EXISTS'))
 const winner=concurrentResults.findIndex(r=>r.statusCode===201),winnerId=concurrentResults[winner].json().data.id
 const winnerBefore=(await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[winnerId])).rows[0].data
 const repeats=await Promise.all(Array.from({length:4},()=>post({token:`workspace-parallel-token-fixture-${winner}`,aliId:concurrent})))
 assert.ok(repeats.every(r=>r.statusCode===201&&r.json().data.id===winnerId))
 assert.deepEqual((await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[winnerId])).rows[0].data,winnerBefore)
 assert.equal(Number((await db.query('SELECT count(*) n FROM integration_1688_connections WHERE tenant_id=$1',[tenants[0]])).rows[0].n),3,'three shop records coexist')
 const firstBeforeUpdate=(await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[id])).rows[0].data
 const updatedSecond=await post({token:'workspace-second-rotated-token-fixture',connectionId:alternate.json().data.id})
 assert.equal(updatedSecond.statusCode,201,updatedSecond.body)
 assert.deepEqual((await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[id])).rows[0].data,firstBeforeUpdate,'updating the second shop keeps the first token unchanged')
 const encrypted=(await db.query('SELECT token_ciphertext FROM integration_1688_connections WHERE id=$1',[id])).rows[0].token_ciphertext
 assert.equal((await decryptGrant(encrypted)).aliId,main)
 await assert.rejects(db.query("INSERT INTO integration_1688_connections(tenant_id,app_key,ali_id,display_name,token_ciphertext,authorization_type)VALUES($1,'guard-fixture',NULL,'fixture','fixture','console_token')",[tenants[0]]),error=>{
  const e=error as {code:string;constraint:string};assert.equal(e.code,'23514');assert.equal(e.constraint,'crm_1688_workspace_owner');assert.equal(consoleTokenFailure(error).code,'TOKEN_WORKSPACE_SHOP_FORBIDDEN');return true
 })
 await db.query('UPDATE tenants SET ali1688_owner_id=NULL WHERE id=$1',[tenants[1]])
 await db.query('INSERT INTO tenant_1688_shops(tenant_id,ali_id)VALUES($1,$2)',[tenants[1],'99100000005'])
 const ambiguous=await post({token:'workspace-selection-required-token'},1)
 assert.equal(ambiguous.statusCode,400,ambiguous.body);assert.equal(ambiguous.json().error,'TOKEN_WORKSPACE_SHOP_REQUIRED')
 assert.equal(platformCalls,0)
 console.log(JSON.stringify({workspaceGuardReproduced:'ok',defaultOwner:'ok',authorizedShopSelection:'ok',existingConnectionPreserved:'ok',noImplicitOverwrite:'ok',multipleConnectionsCoexist:'ok',duplicateIsReadOnly:'ok',credentialOwnershipStable:'ok',concurrency:'ok',crossWorkspaceBlocked:'ok',guardNotDisabled:'ok',platformCalls:0}))
}finally{
 globalThis.fetch=originalFetch
 for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}
 await app.close();await db.end()
}
