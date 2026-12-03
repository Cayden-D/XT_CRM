import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { buildApp } from '../server/app.js'
import { db } from '../server/db.js'
import { saveAdminAccount } from '../server/admin-account.js'
import { adminCandidates, BUSINESS_OPERATOR, replaceAdministrator } from '../server/admin-handover.js'
import { saveConnection } from '../server/integrations/1688.js'

assert.match(process.env.DB_NAME??'',/(?:_qa_|_test|^test_)/,'Use an explicitly selected isolated database')
const app=await buildApp(),marker=randomUUID().slice(0,8),tenants:string[]=[],originalFetch=globalThis.fetch
let platformCalls=0
globalThis.fetch=async()=>{platformCalls++;throw Error('No platform calls during account handover')}
try{
  const slug=`handover-${marker}`
  const tenant=(await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['原业务工作区',slug])).rows[0].id
  tenants.push(tenant)
  const old=await saveAdminAccount({email:`old-${marker}@test.local`,password:'Original-pass-2026',name:'义乌市拓洋',tenantSlug:slug,platformAdmin:true})
  const retained=await saveAdminAccount({email:`other-${marker}@test.local`,password:'Retained-pass-2026',name:'不参与交接的管理员',tenantSlug:slug,platformAdmin:true})
  const product=(await db.query("INSERT INTO products(tenant_id,sku,name)VALUES($1,$2,'保留的产品')RETURNING id",[tenant,`KEEP-${marker}`])).rows[0].id
  const shop=await saveConnection(tenant,old.id,{aliId:`handover-${marker}`,access_token:'fixture-access',refresh_token:'fixture-refresh',expires_in:36000})
  const beforeUser=(await db.query("SELECT to_jsonb(u)-'updated_at'-'is_platform_admin' AS data FROM users u WHERE id=$1",[old.id])).rows[0].data
  const beforeShop=(await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[shop.id])).rows[0].data
  const login=async(email:string,password:string,workspace?:string)=>app.inject({method:'POST',url:'/api/auth/login',payload:{email,password,...(workspace?{tenant:workspace}:{})}})
  const logged=await login(old.email,'Original-pass-2026',slug)
  assert.equal(logged.statusCode,200)
  const oldToken=logged.json().token
  const call=(method:'GET'|'POST',url:string,token=oldToken,payload?:object,workspace?:string)=>app.inject({method,url,headers:{authorization:`Bearer ${token}`,...(workspace?{'x-workspace-id':workspace}:{})},...(payload?{payload}:{})})
  assert.equal((await call('GET','/api/users')).statusCode,200,'prime the account cache while it is privileged')
  const candidate=(await adminCandidates()).find(c=>c.id===old.id)!
  const input={oldUserId:old.id,expectedVersion:candidate.version,expectedRoleIds:candidate.roles.map(r=>r.id),email:`new-${marker}@test.local`,name:'独立系统管理员',password:'New-admin-pass-2026',businessRole:BUSINESS_OPERATOR,adminWorkspaceSlug:`system-admin-${marker}`}
  await assert.rejects(replaceAdministrator({...input,expectedVersion:'stale'}),{code:'ACCOUNT_CHANGED'})
  await assert.rejects(replaceAdministrator({...input,email:old.email}),{code:'EMAIL_TAKEN'})
  await assert.rejects(replaceAdministrator({...input,businessRole:'super_admin'}),{code:'ROLE_INVALID'})
  // Failure late in the transaction must leave the original administrator and every fixture unchanged.
  await assert.rejects(replaceAdministrator({...input,adminWorkspaceSlug:slug}),{code:'WORKSPACE_TAKEN'})
  assert.equal((await db.query('SELECT count(*)::int n FROM users WHERE email=$1',[input.email])).rows[0].n,0)
  assert.equal((await db.query('SELECT is_platform_admin FROM users WHERE id=$1',[old.id])).rows[0].is_platform_admin,true)
  const result=await replaceAdministrator(input)
  tenants.push(result.adminWorkspaceId)
  assert.notEqual(result.newUserId,old.id);assert.notEqual(result.adminWorkspaceId,tenant)
  // last_login_at was intentionally updated by the login test, not by the handover operation.
  const afterUser=(await db.query("SELECT to_jsonb(u)-'updated_at'-'is_platform_admin' AS data FROM users u WHERE id=$1",[old.id])).rows[0].data
  delete beforeUser.last_login_at;delete afterUser.last_login_at
  assert.deepEqual(afterUser,beforeUser,'original password, email, status, sessions and account associations stay intact')
  assert.deepEqual((await db.query('SELECT to_jsonb(c) AS data FROM integration_1688_connections c WHERE id=$1',[shop.id])).rows[0].data,beforeShop)
  assert.equal((await db.query('SELECT tenant_id FROM products WHERE id=$1',[product])).rows[0].tenant_id,tenant)
  assert.equal((await db.query('SELECT is_platform_admin FROM users WHERE id=$1',[retained.id])).rows[0].is_platform_admin,true)
  assert.deepEqual((await db.query('SELECT r.code FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=$1',[old.id])).rows.map(r=>r.code),[BUSINESS_OPERATOR])
  const liveMe=await call('GET','/api/auth/me')
  assert.equal(liveMe.statusCode,200,'old session continues without changing login credentials')
  assert.deepEqual(liveMe.json().user.roles,[BUSINESS_OPERATOR]);assert.equal(liveMe.json().user.platformAdmin,false)
  assert.equal((await call('GET','/api/users')).statusCode,403,'the already-issued administrator JWT loses its old wildcard immediately')
  assert.equal((await call('GET','/api/auth/workspaces')).statusCode,403)
  assert.equal((await call('GET','/api/auth/me',oldToken,undefined,result.adminWorkspaceId)).statusCode,403)
  assert.equal((await call('GET',`/api/products/${product}`)).statusCode,200,'old session can continue business in its own workspace')
  assert.equal((await login(old.email,'Original-pass-2026',slug)).statusCode,200,'original password remains valid')
  const newLogin=await login(input.email,input.password)
  assert.equal(newLogin.statusCode,200,newLogin.body)
  const newToken=newLogin.json().token
  assert.equal((await call('GET','/api/auth/workspaces',newToken)).statusCode,200)
  assert.equal((await call('GET','/api/users',newToken,undefined,tenant)).statusCode,200)
  assert.equal((await call('GET',`/api/products/${product}`,newToken,undefined,tenant)).statusCode,200)
  const independent=(await db.query("SELECT to_jsonb(t)->>'ali1688_owner_id' AS owner_id,settings FROM tenants t WHERE id=$1",[result.adminWorkspaceId])).rows[0]
  assert.equal(independent.owner_id,null);assert.equal(independent.settings.systemAdministratorWorkspace,true)
  assert.equal((await db.query('SELECT count(*)::int n FROM integration_1688_connections WHERE tenant_id=$1',[result.adminWorkspaceId])).rows[0].n,0)
  const audits=(await db.query("SELECT before_data,after_data FROM audit_logs WHERE action LIKE 'user.admin_handover.%' AND entity_id=ANY($1::uuid[])",[[old.id,result.newUserId]])).rows
  assert.equal(audits.length,2);assert.ok(!JSON.stringify(audits).includes(input.password));assert.ok(!JSON.stringify(audits).includes('password_hash'))
  await assert.rejects(replaceAdministrator(input),{code:'ACCOUNT_CHANGED'})
  const address=await app.listen({host:'127.0.0.1',port:0}),port=new URL(address).port,cliEmail=`cli-${marker}@test.local`
  await new Promise<void>((resolve,reject)=>{
    const child=spawn('python3',['scripts/test-replace-admin-cli.py',retained.id,cliEmail,input.adminWorkspaceSlug],{env:{...process.env,API_PORT:port},stdio:['ignore','pipe','pipe']})
    let report='';child.stdout.on('data',data=>{report+=data});child.stderr.on('data',data=>{report+=data})
    child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(new Error(`CLI fixture failed (${code}): ${report}`)))
  })
  assert.equal((await login(cliEmail,'CliHiddenFixture-2026')).statusCode,200)
  assert.equal((await login(retained.email,'Retained-pass-2026',slug)).statusCode,200)
  assert.equal((await db.query('SELECT is_platform_admin FROM users WHERE id=$1',[retained.id])).rows[0].is_platform_admin,false)
  assert.equal(platformCalls,0)
  console.log(JSON.stringify({separateAdminIdentity:'ok',originalCredentialsAndSessions:'preserved',businessAndShopConnections:'preserved',staleAdminJwtDemoted:'immediate',globalLogin:'ok',oldBusinessAccess:'ok',rollback:'ok',conflicts:'ok',auditRedaction:'ok',otherAdminsUnchanged:'ok',interactiveCli:'ok',platformCalls}))
}finally{globalThis.fetch=originalFetch;for(const id of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[id]);await db.query('DELETE FROM tenants WHERE id=$1',[id])}await app.close();await db.end()}
