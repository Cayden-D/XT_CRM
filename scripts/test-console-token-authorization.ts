import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import {gatewayFailure,safeGatewayCode} from '../server/integrations/1688-gateway-diagnostics.js'
process.env.ALI1688_APP_KEY='console-product-app';process.env.ALI1688_APP_SECRET='console-product-secret';process.env.ALI1688_REDIRECT_URI='https://fixture.local/oauth/product'
process.env.ALI1688_PERFORMANCE_APP_KEY='console-performance-app';process.env.ALI1688_PERFORMANCE_APP_SECRET='console-performance-secret';process.env.ALI1688_PERFORMANCE_REDIRECT_URI='https://fixture.local/oauth/performance'
process.env.ALI1688_TOKEN_ENCRYPTION_KEY='12'.repeat(32)
const [{buildApp},{db},integration,{config}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/config.js')])
// Product Token authorization must work without an OAuth callback configuration.
delete process.env.ALI1688_REDIRECT_URI;delete config.ALI1688_REDIRECT_URI
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[],calls:{purpose:string;api:string}[]=[],revoked=new Set<string>()
const productToken='console-product-token-111111',replacement='console-product-token-222222',otherAccount='console-product-token-333333'
const identity='9007199254740993123'
let rejection:Record<string,unknown>|undefined
let malformed=false
let holdReject:(()=>Promise<void>)|undefined
const response=(body:unknown)=>new Response(JSON.stringify(body),{status:200})
globalThis.fetch=async(input,init)=>{
 const url=new URL(String(input));assert.equal(url.origin,'https://gw.open.1688.com');assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error');assert.ok(!url.search)
 const params=init?.body as URLSearchParams,token=params.get('access_token'),purpose=url.pathname.endsWith('/console-product-app')?'product':'performance'
 const api=url.pathname.includes('alibaba.account.basic')?'basic':url.pathname.includes('alibaba.subAccount.list')?'subAccounts':'unexpected'
 assert.notEqual(api,'unexpected','console tokens must never be submitted to OAuth refresh')
 const appKey=purpose==='product'?process.env.ALI1688_APP_KEY:process.env.ALI1688_PERFORMANCE_APP_KEY
 const secret=purpose==='product'?process.env.ALI1688_APP_SECRET:process.env.ALI1688_PERFORMANCE_APP_SECRET
 assert.ok(url.pathname.endsWith(`/${appKey}`))
 assert.equal(params.get('_aop_signature'),integration.signApi(url.pathname.split('/openapi/')[1],Object.fromEntries(params),secret!))
 calls.push({purpose,api})
 if(rejection)return response(rejection)
 assert.equal(purpose,'product');const valid=[productToken,replacement,otherAccount]
 if(token&&revoked.has(token)&&holdReject)await holdReject()
 if(!token||!valid.includes(token)||revoked.has(token))return response({error_code:'invalid_access_token',error_message:`provider echoes secret ${token}`})
 if(api==='basic')return response({result:{toReturn:[{companyName:'控制台测试店铺',userId:malformed?undefined:token===otherAccount?'8888888888888':identity,loginId:'fixture-main',memberId:'fixture-member'}]}})
 throw new Error('Product console authorization must only read the basic account API')
}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['console token fixture',`console-${randomUUID()}`])).rows[0].id)
 const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'授权测试','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
 const auth=(permissions=['*'],tenantId=tenant)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'fixture',roles:[],permissions})}`})
 const api=(method:'GET'|'POST',url:string,payload?:object,headers:Record<string,string>=auth())=>app.inject({method,url,headers,...(payload?{payload}:{})})
 const base='/api/integrations/1688',post=(purpose:'product'|'performance',token:string,connectionId?:string,headers=auth())=>api('POST',`${base}${purpose==='performance'?'/performance':''}/authorizations/token`,{token,...(connectionId?{connectionId}:{})},headers)
 assert.equal((await post('product',productToken,undefined,auth(['integration:read']))).statusCode,403)
 assert.equal((await post('performance',productToken,undefined,auth(['integration:manage']))).statusCode,403)
 for(const token of ['', 'short', 'https://fixture.local/token', `${productToken}\nquery`,`${productToken} other`])assert.equal((await post('product',token)).statusCode,400)
 const beforeCalls=calls.length
 const malformedJson=await app.inject({method:'POST',url:`${base}/authorizations/token`,headers:{...auth(),'content-type':'application/json'},payload:`{"token":"${productToken}" broken`})
 assert.equal(malformedJson.statusCode,400);assert.ok(!malformedJson.body.includes(productToken));assert.equal(calls.length,beforeCalls)
 const echoedCredential='fixture_invalid_access_token_timestamp_123'
 assert.equal(gatewayFailure('401',{error_message:`Rejected: ${echoedCredential}`},[echoedCredential]),'unknown','echoed credentials must not influence error classification')
 assert.equal(safeGatewayCode(echoedCredential,[echoedCredential]),'PLATFORM_ERROR')
 // Official saved signature documentation, independent of the request-signing fixture.
 assert.equal(integration.signApi('param2/1/system/currentTime/1000000',{b:'2',a:'1'},'test123'),'33E54F4F7B989E3E0E912D3FBD2F1A03CA7CCE88')
 const failed=await post('product','secret-invalid-token-12345')
 assert.equal(failed.json().error,'TOKEN_REJECTED');assert.ok(failed.json().details.requestId);
 assert.equal(failed.statusCode,400);assert.ok(!failed.body.includes('secret-invalid-token-12345'))
 assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_connections WHERE tenant_id=$1',[tenant])).rows[0].n,0)
 malformed=true;assert.equal((await post('product',productToken)).json().error,'TOKEN_IDENTITY_MISSING');malformed=false
 const created=await post('product',`  ${productToken}  `)
 assert.equal(created.statusCode,201,created.body)
 const product=created.json().data
 assert.equal(product.authorization_type,'console_token');assert.equal(product.ali_id,identity);assert.equal(product.access_expires_at,null);assert.equal(product.refresh_expires_at,null)
 assert.equal(product.display_name,'控制台测试店铺');assert.equal(product.member_capability,'available')
 assert.ok(!created.body.includes(productToken));assert.ok(!created.body.includes('token_ciphertext'))
 let encrypted=(await db.query('SELECT token_ciphertext FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].token_ciphertext
 assert.ok(!encrypted.includes(productToken));assert.equal((await integration.decryptGrant(encrypted)).access_token,productToken)
 assert.equal((await post('product',productToken)).json().data.id,product.id,'idempotent authorization retains the existing connection')
 encrypted=(await db.query('SELECT token_ciphertext FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].token_ciphertext
 const force=await api('POST',`${base}/connections/${product.id}/refresh`)
 assert.equal(force.statusCode,409);assert.match(force.body,/更新 Token/)
 assert.equal((await db.query('SELECT status FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].status,'connected','forcing refresh must not invalidate a console token')
 const check=await api('POST',`${base}/connections/${product.id}/test`);assert.equal(check.statusCode,200,check.body)
 // Numeric gateway codes alone do not distinguish token, signature, permission or clock errors.
 for(const [code,message,expected,status] of [
  ['401','Invalid signature','TOKEN_SIGNATURE_INVALID',400],
  ['400','Request timestamp expired','TOKEN_REQUEST_EXPIRED',400],
  ['403','Permission denied','TOKEN_ACCOUNT_PERMISSION_DENIED',403],
  ['401','Unspecified gateway rejection','TOKEN_PLATFORM_REJECTED',400],
  ['401','Invalid access_token','TOKEN_REJECTED',400],
  ['gw.QosLimit','quota exceeded','TOKEN_VERIFICATION_RATE_LIMIT',429],
  ['404','No such API','TOKEN_VERIFICATION_API_UNAVAILABLE',400],
  ['400','Invalid appKey','TOKEN_APP_INVALID',400],
  ['401','Missing access_token','TOKEN_NOT_RECOGNIZED',400],
  [productToken,`provider echoes ${productToken}`,'TOKEN_PLATFORM_REJECTED',400],
 ] as const){
  rejection={error_code:code,error_message:`${message}; provider echoes ${productToken}`}
  const rejected=await post('product',productToken,product.id)
  assert.equal(rejected.statusCode,status,rejected.body);assert.equal(rejected.json().error,expected,rejected.body)
  assert.ok(!rejected.body.includes(productToken));assert.ok(rejected.json().details.requestId)
  if(expected!=='TOKEN_REJECTED'){
   await assert.rejects(integration.testMember(product.id,tenant,actor))
   assert.equal((await db.query('SELECT status FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].status,'connected',`${expected} must not invalidate the stored Token`)
  }
 }
 rejection=undefined
 // A database/migration error and its failed operation log must still produce a useful response.
 const query=db.query
 try{
  db.query=((...args:unknown[])=>{
   const sql=String(args[0])
   if(sql.includes('INSERT INTO integration_1688_connections')||sql.includes('INSERT INTO integration_1688_operations'))return Promise.reject(Object.assign(new Error('fixture migration missing'),{code:'42703'}))
   return (query as Function).apply(db,args)
  }) as typeof db.query
  const databaseFailure=await post('product',productToken)
  assert.equal(databaseFailure.statusCode,503,databaseFailure.body)
  assert.equal(databaseFailure.json().error,'TOKEN_DATABASE_NOT_READY');assert.equal(databaseFailure.json().details.stage,'save')
  assert.ok(!databaseFailure.body.includes(productToken))
 }finally{db.query=query}

 const mismatch=await post('product',otherAccount,product.id)
 assert.equal(mismatch.statusCode,409);assert.equal(mismatch.json().error,'TOKEN_IDENTITY_MISMATCH')
 assert.equal((await db.query('SELECT token_ciphertext FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].token_ciphertext,encrypted)
 assert.equal((await post('product',productToken,product.id,auth(['*'],tenants[1]))).statusCode,404)
 assert.equal((await post('product',productToken,undefined,auth(['*'],tenants[1]))).json().error,'ALREADY_BOUND')
 await db.query("UPDATE integration_1688_connections SET status='disabled' WHERE id=$1",[product.id])
 const updated=await post('product',replacement,product.id)
 assert.equal(updated.json().data.id,product.id);assert.equal(updated.json().data.status,'connected')
 encrypted=(await db.query('SELECT token_ciphertext FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].token_ciphertext
 assert.equal((await integration.decryptGrant(encrypted)).access_token,replacement)
 // Retired routes reject even well-formed old requests before any gateway or state mutation.
 let before=calls.length
 const oldState='retired-product-state'
 await db.query("INSERT INTO integration_1688_oauth_states(state_hash,tenant_id,created_by,app_key,redirect_uri,expires_at)VALUES($1,$2,$3,$4,$5,now()+interval '10 minutes')",[integration.stateHash(oldState),tenant,actor,'console-product-app','https://fixture.local/oauth/product'])
 assert.equal((await api('POST',`${base}/authorizations`)).statusCode,410)
 assert.equal((await api('POST',`${base}/authorizations/complete`,{callbackUrl:`https://fixture.local/oauth/product?code=old&state=${oldState}`})).statusCode,410)
 assert.equal((await post('performance',productToken)).statusCode,410)
 const malformedPerf=await app.inject({method:'POST',url:`${base}/performance/authorizations/token`,headers:{...auth(),'content-type':'application/json'},payload:`{"token":"${productToken}" broken`})
 assert.equal(malformedPerf.statusCode,400);assert.ok(!malformedPerf.body.includes(productToken))
 assert.equal(calls.length,before,'retired methods never call the platform')
 assert.equal((await db.query('SELECT consumed_at FROM integration_1688_oauth_states WHERE state_hash=$1',[integration.stateHash(oldState)])).rows[0].consumed_at,null)
 assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_perf_connections WHERE tenant_id=$1',[tenant])).rows[0].n,0)
 assert.equal((await api('GET',`${base}/connections`)).json().configured,true,'product config does not require a redirect URI')
 revoked.add(replacement)
 await assert.rejects(integration.testMember(product.id,tenant,actor))
 assert.equal((await db.query('SELECT status FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].status,'reauthorize')
 revoked.delete(replacement);await post('product',replacement,product.id);revoked.add(replacement)
 let release!:()=>void,started!:()=>void
 const entered=new Promise<void>(resolve=>{started=resolve}),paused=new Promise<void>(resolve=>{release=resolve})
 holdReject=async()=>{started();await paused}
 const staleRequest=integration.testMember(product.id,tenant,actor).then(()=>null,error=>error)
 await entered
 assert.equal((await post('product',productToken,product.id)).statusCode,201)
 release();assert.ok(await staleRequest);holdReject=undefined
 assert.equal((await db.query('SELECT status FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].status,'connected','an in-flight old-token error must not invalidate its replacement')
 // Existing product OAuth connections can be converted in place by entering their console Token.
 const oauth=await integration.saveConnection(tenant,actor,{access_token:'oauth-fixture-access',refresh_token:'oauth-fixture-refresh',expires_in:36000,aliId:identity})
 assert.equal(oauth.id,product.id);assert.equal(oauth.authorization_type,'oauth')
 before=calls.length;assert.equal((await api('POST',`${base}/connections/${product.id}/refresh`)).statusCode,409);assert.equal(calls.length,before)
 const converted=await post('product',productToken,product.id)
 assert.equal(converted.json().data.id,product.id);assert.equal(converted.json().data.authorization_type,'console_token')
 const publicList=await api('GET',`${base}/connections`)
 for(const secret of [productToken,replacement,'oauth-fixture-access'])assert.ok(!publicList.body.includes(secret))
 const logs=(await db.query('SELECT after_data::text AS body FROM audit_logs WHERE tenant_id=$1',[tenant])).rows
 for(const row of logs)for(const secret of [productToken,replacement])assert.ok(!row.body.includes(secret))
 const operations=(await db.query('SELECT api_name,error_code FROM integration_1688_operations WHERE tenant_id=$1',[tenant])).rows
 assert.ok(!JSON.stringify(operations).includes('secret-invalid-token-12345'))
 console.log(JSON.stringify({consoleToken:'ok',gatewayDiagnostics:'ok',officialSignatureVector:'ok',databaseFailure:'ok',nonTokenRejectionsPreserveConnection:'ok',noOAuthRefresh:'ok',accountVerification:'ok',retiredMethodsBlocked:'ok',productWithoutRedirect:'ok',purposeIsolation:'ok',encryptedStorage:'ok',noTokenExposure:'ok',idempotency:'ok',updateIdentityGuard:'ok',rejectedTokenState:'ok',rotationRace:'ok',legacyConversion:'ok',permissions:'ok',tenantIsolation:'ok',livePlatformCalls:0,mockedRequests:calls.length}))
}finally{
 globalThis.fetch=originalFetch
 for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}
 await app.close();await db.end()
}
