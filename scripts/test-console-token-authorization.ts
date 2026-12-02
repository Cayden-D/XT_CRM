import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
process.env.ALI1688_APP_KEY='console-product-app';process.env.ALI1688_APP_SECRET='console-product-secret';process.env.ALI1688_REDIRECT_URI='https://fixture.local/oauth/product'
process.env.ALI1688_PERFORMANCE_APP_KEY='console-performance-app';process.env.ALI1688_PERFORMANCE_APP_SECRET='console-performance-secret';process.env.ALI1688_PERFORMANCE_REDIRECT_URI='https://fixture.local/oauth/performance'
process.env.ALI1688_TOKEN_ENCRYPTION_KEY='12'.repeat(32)
const [{buildApp},{db},integration]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[],calls:{purpose:string;api:string}[]=[],revoked=new Set<string>()
const productToken='console-product-token-111111',replacement='console-product-token-222222',otherAccount='console-product-token-333333',perfToken='console-performance-token-111111',subToken='console-performance-token-sub',perfReplacement='console-performance-replacement'
const identity='9007199254740993123'
let malformed=false,sub=false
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
 const valid=purpose==='product'?[productToken,replacement,otherAccount]:[perfToken,subToken,perfReplacement]
 if(token&&revoked.has(token)&&holdReject)await holdReject()
 if(!token||!valid.includes(token)||revoked.has(token))return response({error_code:'invalid_access_token',error_message:`provider echoes secret ${token}`})
 if(api==='basic')return response({result:{toReturn:[{companyName:'控制台测试店铺',userId:malformed?undefined:token===otherAccount?'8888888888888':identity,loginId:token===subToken?'fixture:cs':'fixture-main',memberId:'fixture-member'}]}})
 return response({result:{mainUserId:sub?'7777777':identity,mainLoginId:'fixture-main',subAccountList:[{loginId:'fixture:cs'}]}})
}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['console token fixture',`console-${randomUUID()}`])).rows[0].id)
 const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'授权测试','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
 const auth=(permissions=['*'],tenantId=tenant)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'fixture',roles:[],permissions})}`})
 const api=(method:'GET'|'POST',url:string,payload?:object,headers:Record<string,string>=auth())=>app.inject({method,url,headers,...(payload?{payload}:{})})
 const base='/api/integrations/1688',post=(purpose:'product'|'performance',token:string,connectionId?:string,headers=auth())=>api('POST',`${base}${purpose==='performance'?'/performance':''}/authorizations/token`,{token,...(connectionId?{connectionId}:{})},headers)
 assert.equal((await post('product',productToken,undefined,auth(['integration:read']))).statusCode,403)
 assert.equal((await post('performance',perfToken,undefined,auth(['integration:manage']))).statusCode,403)
 for(const token of ['', 'short', 'https://fixture.local/token', `${productToken}\nquery`,`${productToken} other`])assert.equal((await post('product',token)).statusCode,400)
 const beforeCalls=calls.length
 const malformedJson=await app.inject({method:'POST',url:`${base}/authorizations/token`,headers:{...auth(),'content-type':'application/json'},payload:`{"token":"${productToken}" broken`})
 assert.equal(malformedJson.statusCode,400);assert.ok(!malformedJson.body.includes(productToken));assert.equal(calls.length,beforeCalls)
 const failed=await post('product','secret-invalid-token-12345')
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
 assert.equal((await post('performance',productToken)).statusCode,400,'a product token cannot authorize the performance app')
 const perfResult=await post('performance',perfToken)
 assert.equal(perfResult.statusCode,201,perfResult.body)
 const perf=perfResult.json().data
 assert.equal(perf.ali_id,identity);assert.equal(perf.account_role,'main');assert.equal(perf.sub_account_count,1);assert.equal(perf.authorization_type,'console_token')
 sub=true;assert.equal((await post('performance',subToken)).json().error,'SUB_ACCOUNT_GRANT');sub=false
 assert.notEqual(product.id,perf.id)
 const {callPerformanceApi}=await import('../server/integrations/1688-performance.js')
 await callPerformanceApi(perf.id,tenant,actor,'alibaba.account.basic')
 revoked.add(perfToken)
 await assert.rejects(callPerformanceApi(perf.id,tenant,actor,'alibaba.account.basic'))
 assert.equal((await db.query('SELECT status FROM integration_1688_perf_connections WHERE id=$1',[perf.id])).rows[0].status,'reauthorize')
 assert.equal((await db.query('SELECT status FROM integration_1688_connections WHERE id=$1',[product.id])).rows[0].status,'connected')
 revoked.delete(perfToken);await post('performance',perfToken,perf.id);revoked.add(perfToken)
 let release!:()=>void,started!:()=>void
 const entered=new Promise<void>(resolve=>{started=resolve}),paused=new Promise<void>(resolve=>{release=resolve})
 holdReject=async()=>{started();await paused}
 const staleRequest=callPerformanceApi(perf.id,tenant,actor,'alibaba.account.basic').then(()=>null,error=>error)
 await entered
 assert.equal((await post('performance',perfReplacement,perf.id)).statusCode,201)
 release();assert.ok(await staleRequest);holdReject=undefined
 assert.equal((await db.query('SELECT status FROM integration_1688_perf_connections WHERE id=$1',[perf.id])).rows[0].status,'connected','an in-flight old-token error must not invalidate its replacement')
 // Replacing a console connection with the existing OAuth flow restores normal expiry/refresh behavior.
 const oauth=await integration.saveConnection(tenant,actor,{access_token:'oauth-fixture-access',refresh_token:'oauth-fixture-refresh',expires_in:36000,aliId:identity})
 assert.equal(oauth.id,product.id);assert.equal(oauth.authorization_type,'oauth');assert.ok(oauth.access_expires_at)
 const publicList=await api('GET',`${base}/connections`)
 for(const secret of [productToken,replacement,perfToken,'oauth-fixture-access'])assert.ok(!publicList.body.includes(secret))
 const logs=(await db.query('SELECT after_data::text AS body FROM audit_logs WHERE tenant_id=$1',[tenant])).rows
 for(const row of logs)for(const secret of [productToken,replacement,perfToken])assert.ok(!row.body.includes(secret))
 const operations=(await db.query('SELECT api_name,error_code FROM integration_1688_operations WHERE tenant_id=$1',[tenant])).rows
 assert.ok(!JSON.stringify(operations).includes('secret-invalid-token-12345'))
 console.log(JSON.stringify({consoleToken:'ok',noOAuthRefresh:'ok',accountVerification:'ok',mainAccount:'ok',purposeIsolation:'ok',encryptedStorage:'ok',noTokenExposure:'ok',idempotency:'ok',updateIdentityGuard:'ok',rejectedTokenState:'ok',rotationRace:'ok',oauthCompatibility:'ok',permissions:'ok',tenantIsolation:'ok',livePlatformCalls:0,mockedRequests:calls.length}))
}finally{
 globalThis.fetch=originalFetch
 for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}
 await app.close();await db.end()
}
