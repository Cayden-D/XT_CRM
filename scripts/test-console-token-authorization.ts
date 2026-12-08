import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
process.env.ALI1688_APP_KEY='console-product-app';process.env.ALI1688_APP_SECRET='console-product-secret'
process.env.ALI1688_PERFORMANCE_APP_KEY='console-performance-app';process.env.ALI1688_PERFORMANCE_APP_SECRET='console-performance-secret';process.env.ALI1688_PERFORMANCE_REDIRECT_URI='https://fixture.local/oauth/performance'
process.env.ALI1688_TOKEN_ENCRYPTION_KEY='12'.repeat(32)
const [{buildApp},{db},integration,{config}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/config.js')])
const {consoleTokenDiagnostic,consoleTokenFailure}=await import('../server/integrations/1688-console-token.js')
delete process.env.ALI1688_REDIRECT_URI;delete config.ALI1688_REDIRECT_URI
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[],calls:string[]=[],revoked=new Set<string>()
const productToken='console-product-token-111111',replacement='console-product-token-222222',another='console-product-token-333333'
let rejection:Record<string,unknown>|undefined,holdReject:(()=>Promise<void>)|undefined,allowPlatform=false
const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200})
globalThis.fetch=async(input,init)=>{
 assert.ok(allowPlatform,'saving a permanent Token must never contact the platform')
 const url=new URL(String(input));assert.equal(url.origin,'https://gw.open.1688.com');assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error');assert.ok(!url.search)
 assert.ok(url.pathname.includes('/com.alibaba.product/alibaba.product.list.get/'),'optional connection tests must not call account.basic or OAuth')
 const params=init?.body as URLSearchParams,token=params.get('access_token')!
 assert.equal(params.get('pageSize'),'1');assert.equal(params.get('pageNo'),'1')
 assert.equal(params.get('_aop_signature'),integration.signApi(url.pathname.split('/openapi/')[1],Object.fromEntries(params),'console-product-secret'))
 calls.push(token)
 if(rejection)return response(rejection)
 if(revoked.has(token)&&holdReject)await holdReject()
 if(revoked.has(token))return response({error_code:'invalid_access_token',error_message:`provider echoes secret ${token}`})
 return response({result:{pageResult:{resultList:[],totalRecords:0}}})
}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['console token fixture',`console-${randomUUID()}`])).rows[0].id)
 const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'存储测试','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
 const auth=(permissions=['*'],tenantId=tenant)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'fixture',roles:[],permissions})}`})
 const api=(method:'GET'|'POST',url:string,payload?:object,headers=auth())=>app.inject({method,url,headers,...(payload?{payload}:{})})
 const base='/api/integrations/1688',post=(token:string,connectionId?:string,name?:string,headers=auth())=>api('POST',`${base}/authorizations/token`,{token,...(connectionId?{connectionId}:{}),...(name?{name}:{})},headers)
 const stored=async(id:string)=>(await db.query('SELECT * FROM integration_1688_connections WHERE id=$1',[id])).rows[0]
 assert.equal((await post(productToken,undefined,undefined,auth(['integration:read']))).statusCode,403)
 for(const token of ['', 'short', 'https://fixture.local/token', `${productToken}\nquery`,`${productToken} other`])assert.equal((await post(token)).statusCode,400)
 const malformedJson=await app.inject({method:'POST',url:`${base}/authorizations/token`,headers:{...auth(),'content-type':'application/json'},payload:`{"token":"${productToken}" broken`})
 assert.equal(malformedJson.statusCode,400);assert.ok(!malformedJson.body.includes(productToken))
 const created=await post(`  ${productToken}  `,undefined,'商品测试店铺')
 assert.equal(created.statusCode,201,created.body)
 const product=created.json().data
 assert.equal(product.authorization_type,'console_token');assert.equal(product.ali_id,null);assert.equal(product.access_expires_at,null);assert.equal(product.refresh_expires_at,null)
 assert.equal(product.display_name,'商品测试店铺');assert.equal(product.member_capability,'unknown');assert.equal(product.last_tested_at,null)
 assert.ok(!created.body.includes(productToken));assert.ok(!created.body.includes('token_ciphertext'));assert.ok(!created.body.includes('token_fingerprint'))
 let encrypted=(await stored(product.id)).token_ciphertext
 assert.ok(!encrypted.includes(productToken));assert.equal((await integration.decryptGrant(encrypted)).access_token,productToken)
 assert.equal((await post(productToken)).json().data.id,product.id)
 const parallel=await Promise.all(Array.from({length:4},()=>post(productToken)))
 assert.ok(parallel.every(r=>r.statusCode===201&&r.json().data.id===product.id),'concurrent retries must not duplicate connections')
 assert.equal((await post(productToken,product.id,undefined,auth(['*'],tenants[1]))).statusCode,404)
 assert.equal((await post(productToken,undefined,undefined,auth(['*'],tenants[1]))).json().error,'ALREADY_BOUND')
 const other=(await post(another)).json().data
 assert.notEqual(other.id,product.id);assert.match(other.display_name,/商品店铺/)
 assert.equal((await post(another,product.id)).json().error,'ALREADY_BOUND')
 const updated=await post(replacement,product.id)
 assert.equal(updated.statusCode,201,updated.body);assert.equal(updated.json().data.id,product.id);assert.equal(updated.json().data.display_name,'商品测试店铺')
 encrypted=(await stored(product.id)).token_ciphertext
 assert.equal((await integration.decryptGrant(encrypted)).access_token,replacement)
 assert.equal((await api('POST',`${base}/connections/${product.id}/refresh`)).statusCode,409)
 // Existing store identity and linked data survive a direct Token update or OAuth conversion.
 const legacy=await integration.saveConnection(tenant,actor,{access_token:'oauth-fixture-access',refresh_token:'oauth-fixture-refresh',expires_in:36000,aliId:'9007199254740993123',resource_owner:'fixture-owner'})
 const converted=await post('legacy-console-token-444444',legacy.id)
 assert.equal(converted.statusCode,201,converted.body);assert.equal(converted.json().data.id,legacy.id);assert.equal(converted.json().data.ali_id,'9007199254740993123');assert.equal(converted.json().data.authorization_type,'console_token')
 assert.equal(converted.json().data.display_name,'fixture-owner');assert.equal(converted.json().data.access_expires_at,null)
 // An older local OAuth import must not leave expiry/refresh metadata when this Token is saved again.
 await integration.saveConnection(tenant,actor,{access_token:'legacy-imported-oauth',refresh_token:'legacy-imported-refresh',expires_in:36000,aliId:'9007199254740993123'})
 assert.equal((await post('legacy-console-token-444444')).json().error,'TOKEN_CONNECTION_EXISTS')
 const savedAgain=await post('legacy-console-token-444444',legacy.id)
 assert.equal(savedAgain.json().data.id,legacy.id);assert.equal(savedAgain.json().data.authorization_type,'console_token');assert.equal(savedAgain.json().data.access_expires_at,null);assert.equal(savedAgain.json().data.refresh_expires_at,null)
 await db.query('UPDATE integration_1688_connections SET app_key=$2 WHERE id=$1',[legacy.id,'other-app'])
 assert.equal((await post('legacy-console-token-555555',legacy.id)).json().error,'APP_MISMATCH')
 await db.query('UPDATE integration_1688_connections SET app_key=$2 WHERE id=$1',[legacy.id,'console-product-app'])
 // Local persistence failure must roll back the secret, metadata and audit together.
 await db.query(`ALTER TABLE audit_logs ADD CONSTRAINT console_token_fixture_failure CHECK (tenant_id<>'${tenant}'::uuid OR action<>'1688.console_token.save') NOT VALID`)
 try{
  const before=await stored(product.id),failed=await post('rollback-console-token-666666',product.id,'应回滚的名称')
  assert.equal(failed.statusCode,503,failed.body);assert.equal(failed.json().error,'TOKEN_DATABASE_CONSTRAINT');assert.equal(failed.json().details.stage,'audit');assert.equal(failed.json().details.sqlState,'23514')
  const after=await stored(product.id);assert.equal(after.token_ciphertext,before.token_ciphertext);assert.equal(after.display_name,before.display_name);assert.ok(!failed.body.includes('rollback-console-token-666666'))
 }finally{await db.query('ALTER TABLE audit_logs DROP CONSTRAINT console_token_fixture_failure')}
 // A partially applied 078 (column exists but deduplication index is missing) used to get the same generic error.
 await db.query('DROP INDEX product_console_token_unique')
 try{
  const missingIndex=await post('missing-index-token-777777')
  assert.equal(missingIndex.statusCode,503,missingIndex.body);assert.equal(missingIndex.json().error,'TOKEN_DATABASE_NOT_READY')
  assert.equal(missingIndex.json().details.sqlState,'42P10');assert.equal(missingIndex.json().details.stage,'persist');assert.match(missingIndex.json().message,/078/)
 }finally{await db.query('CREATE UNIQUE INDEX product_console_token_unique ON integration_1688_connections(app_key,token_fingerprint) WHERE token_fingerprint IS NOT NULL')}
 // Reproduce an audit write permission error using a trigger confined to this isolated test database.
 await db.query(`CREATE FUNCTION console_token_permission_fixture() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
   IF NEW.tenant_id='${tenant}'::uuid AND NEW.action='1688.console_token.save' THEN
     RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='fixture echoes ${productToken}';
   END IF;RETURN NEW;END $$`)
 await db.query('CREATE TRIGGER console_token_permission_fixture BEFORE INSERT ON audit_logs FOR EACH ROW EXECUTE FUNCTION console_token_permission_fixture()')
 try{
  const before=await stored(product.id),denied=await post('permission-token-888888',product.id)
  assert.equal(denied.statusCode,503,denied.body);assert.equal(denied.json().error,'TOKEN_DATABASE_PERMISSION_DENIED')
  assert.equal(denied.json().details.sqlState,'42501');assert.equal(denied.json().details.stage,'audit');assert.ok(!denied.body.includes(productToken))
  assert.equal((await stored(product.id)).token_ciphertext,before.token_ciphertext)
 }finally{
  await db.query('DROP TRIGGER console_token_permission_fixture ON audit_logs');await db.query('DROP FUNCTION console_token_permission_fixture()')
 }
 const unsafe=Object.assign(new Error(productToken),{code:productToken,detail:productToken,query:productToken,constraint:productToken})
 assert.deepEqual(consoleTokenDiagnostic(unsafe),{stage:'save'});assert.ok(!consoleTokenFailure(unsafe).message.includes(productToken))
 const diagnostics=(await db.query("SELECT error_code FROM integration_1688_operations WHERE tenant_id=$1 AND request_id IS NOT NULL AND api_name='console_token.save' AND outcome='failed'",[tenant])).rows
 assert.ok(diagnostics.some(r=>r.error_code==='TOKEN_DATABASE_NOT_READY.42P10'));assert.ok(diagnostics.some(r=>r.error_code==='TOKEN_DATABASE_PERMISSION_DENIED.42501'))
 assert.equal((await api('POST',`${base}/authorizations`)).statusCode,410)
 assert.equal((await api('POST',`${base}/authorizations/complete`,{callbackUrl:'https://fixture.local/?code=old&state=old'})).statusCode,410)
 assert.equal((await api('POST',`${base}/performance/authorizations/token`,{token:productToken})).statusCode,410)
 assert.equal((await api('GET',`${base}/connections`)).json().configured,true)
 assert.equal(calls.length,0,'all saves, updates, retries, errors and retired authorization methods require zero platform calls')
 allowPlatform=true
 const check=await api('POST',`${base}/connections/${product.id}/test`)
 assert.equal(check.statusCode,200,check.body);assert.equal(calls.at(-1),replacement)
 assert.ok((await stored(product.id)).last_tested_at);assert.equal((await stored(product.id)).ali_id,null)
 for(const [code,message] of [['gw.APIACLDecline','AppKey is not allowed(acl)'],['401','Invalid signature'],['403','Permission denied']] as const){
  rejection={error_code:code,error_message:message};await assert.rejects(integration.testMember(product.id,tenant,actor))
  assert.equal((await stored(product.id)).status,'connected','permission/signature failures must not invalidate stored tokens')
 }
 rejection=undefined;revoked.add(replacement)
 await assert.rejects(integration.testMember(product.id,tenant,actor));assert.equal((await stored(product.id)).status,'reauthorize')
 revoked.delete(replacement);await post(replacement,product.id);revoked.add(replacement)
 let release!:()=>void,started!:()=>void
 const entered=new Promise<void>(resolve=>{started=resolve}),paused=new Promise<void>(resolve=>{release=resolve})
 holdReject=async()=>{started();await paused}
 const staleRequest=integration.testMember(product.id,tenant,actor).then(()=>null,error=>error)
 await entered
 assert.equal((await post(productToken,product.id)).statusCode,201)
 release();assert.ok(await staleRequest);holdReject=undefined
 assert.equal((await stored(product.id)).status,'connected','an old failed request must not invalidate the replacement')
 assert.equal((await stored(product.id)).last_tested_at,null,'an old failed test must not mark a replacement as tested')
 const publicList=await api('GET',`${base}/connections`)
 for(const secret of [productToken,replacement,'oauth-fixture-access'])assert.ok(!publicList.body.includes(secret))
 const logs=(await db.query('SELECT after_data::text AS body FROM audit_logs WHERE tenant_id=$1',[tenant])).rows
 for(const row of logs)for(const secret of [productToken,replacement])assert.ok(!row.body.includes(secret))
 assert.ok(!JSON.stringify(logs).includes((await stored(product.id)).token_fingerprint))
 console.log(JSON.stringify({directEncryptedSave:'ok',zeroPlatformCallsOnSave:'ok',unknownIdentityRemainsNull:'ok',optionalProductConnectionTest:'ok',noOAuthRefresh:'ok',noTokenExposure:'ok',concurrentIdempotency:'ok',transactionRollback:'ok',legacyConversion:'ok',permissions:'ok',tenantIsolation:'ok',rotationRace:'ok',livePlatformCalls:0}))
}finally{
 globalThis.fetch=originalFetch
 for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}
 await app.close();await db.end()
}
