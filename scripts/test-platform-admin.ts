import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { buildApp } from '../server/app.js'
import { db } from '../server/db.js'
import { saveAdminAccount } from '../server/admin-account.js'

// Isolated real database; system identity and workspace scope never require a 1688 request.
const originalFetch=globalThis.fetch
let platformCalls=0
globalThis.fetch=async()=>{platformCalls++;throw new Error('No external calls in system administration')}
const app=await buildApp(),tenants:string[]=[],marker=randomUUID().slice(0,8),password='Admin-fixture-2026'
try{
  const [a,b]=await Promise.all(['a','b'].map(async suffix=>{
    const slug=`platform-${marker}-${suffix}`,row=(await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',[`工作区 ${suffix}`,slug])).rows[0]
    tenants.push(row.id);return {id:row.id as string,slug}
  }))
  const global=await saveAdminAccount({email:`system-${marker}@test.local`,password,name:'系统管理员',tenantSlug:a.slug,platformAdmin:true})
  const local=await saveAdminAccount({email:`local-${marker}@test.local`,password,name:'工作区管理员',tenantSlug:a.slug})
  const other=await saveAdminAccount({email:`other-${marker}@test.local`,password,name:'其他工作区管理员',tenantSlug:b.slug})
  await assert.rejects(saveAdminAccount({email:global.email,password,name:'重复系统邮箱',tenantSlug:b.slug,platformAdmin:true}),{code:'23505'})
  assert.equal((await db.query('SELECT count(*)::int n FROM users WHERE email=$1',[global.email])).rows[0].n,1,'failed provisioning rolls back')
  const login=async(email:string,tenant?:string)=>{
    const r=await app.inject({method:'POST',url:'/api/auth/login',payload:{email,password,...(tenant?{tenant}:{})}})
    assert.equal(r.statusCode,200,r.body);return r.json().token as string
  }
  const token=await login(global.email),localToken=await login(local.email,a.slug)
  const call=(method:'GET'|'POST'|'PATCH',url:string,bearer=token,workspace?:string,payload?:object)=>app.inject({method,url,headers:{authorization:`Bearer ${bearer}`,...(workspace?{'x-workspace-id':workspace}:{})},...(payload?{payload}:{})})
  const me=await call('GET','/api/auth/me')
  assert.equal(me.json().user.platformAdmin,true);assert.equal(me.json().user.tenantId,a.id)
  const workspaces=(await call('GET','/api/auth/workspaces')).json().data
  assert.ok(workspaces.some((w:{id:string})=>w.id===a.id));assert.ok(workspaces.some((w:{id:string})=>w.id===b.id))
  assert.equal((await call('GET','/api/auth/workspaces',localToken)).statusCode,403,'workspace super_admin and wildcard do not grant global access')
  assert.equal((await call('GET','/api/auth/me',localToken,b.id)).statusCode,403)
  assert.equal((await call('POST','/api/auth/workspace',localToken,undefined,{tenantId:b.id})).statusCode,403)
  assert.equal((await call('GET','/api/auth/me',token,'not-a-uuid')).statusCode,400)
  assert.equal((await call('GET','/api/auth/me',token,randomUUID())).statusCode,404)
  const scoped=(await call('GET','/api/auth/me',token,b.id)).json().user
  assert.equal(scoped.tenantId,b.id);assert.equal(scoped.homeTenantId,a.id);assert.equal(scoped.sub,global.id)
  assert.deepEqual(scoped.permissions,['*'])
  assert.equal((await call('POST','/api/auth/workspace',token,undefined,{tenantId:b.id})).statusCode,200)
  const localTwin=await saveAdminAccount({email:global.email,password,name:'同邮箱普通账号',tenantSlug:b.slug})
  const twinToken=await login(global.email,b.slug)
  assert.equal((await call('GET','/api/auth/me',twinToken)).json().user.sub,localTwin.id)
  assert.equal((await call('GET','/api/auth/me',twinToken)).json().user.platformAdmin,false)
  assert.equal((await db.query("SELECT count(*)::int n FROM audit_logs WHERE actor_id=$1 AND tenant_id=$2 AND action='workspace.switch'",[global.id,b.id])).rows[0].n,1)
  const created=await call('POST','/api/products',token,b.id,{sku:`SYS-${marker}`,name:'系统管理员在工作区 B 新建产品',basePrice:5})
  assert.equal(created.statusCode,201,created.body)
  const productId=created.json().data.id
  assert.equal((await db.query('SELECT tenant_id FROM products WHERE id=$1',[productId])).rows[0].tenant_id,b.id)
  assert.equal((await call('GET',`/api/products/${productId}`)).statusCode,404,'home workspace remains isolated by default')
  assert.equal((await call('GET',`/api/products/${productId}`,token,b.id)).statusCode,200)
  assert.equal((await call('GET',`/api/products/${productId}`,localToken)).statusCode,404)
  const actor=(await db.query("SELECT actor_id FROM audit_logs WHERE action='product.create' AND entity_id=$1",[productId])).rows[0]
  assert.equal(actor.actor_id,global.id)
  const team=(await call('GET','/api/users/team',token,b.id)).json().data
  assert.equal(team.unlimited,true,'global identity works with team-based models and credits across workspaces')
  assert.equal((await call('POST',`/api/users/${other.id}/password`,token,b.id,{password:'Changed-fixture-2026'})).statusCode,200)
  const verifier=randomBytes(32).toString('base64url'),challenge=createHash('sha256').update(verifier).digest('base64url')
  assert.equal((await call('POST','/api/product-collections/connect/approve',token,b.id,{challenge})).statusCode,200)
  const redeemed=await app.inject({method:'POST',url:'/api/product-collections/connect/redeem',payload:{verifier,client:'extension'}})
  assert.equal(redeemed.statusCode,200,redeemed.body)
  const collectorKey=redeemed.json().data.key as string
  const collectorSession=()=>app.inject({method:'GET',url:'/api/product-collections/session',headers:{'x-collector-key':collectorKey}})
  assert.equal((await collectorSession()).statusCode,200)
  assert.equal((await db.query('SELECT tenant_id FROM product_collector_keys WHERE user_id=$1',[global.id])).rows[0].tenant_id,b.id,'collector credential stays in its approved workspace')
  assert.equal((await call('PATCH',`/api/users/${global.id}`,localToken,undefined,{displayName:'越权修改'})).statusCode,403)
  assert.equal((await call('PATCH',`/api/users/${local.id}`,localToken,undefined,{is_platform_admin:true})).statusCode,400,'capability cannot be self-granted')
  const preflight=await app.inject({method:'OPTIONS',url:'/api/auth/me',headers:{origin:'http://127.0.0.1:5173','access-control-request-method':'GET','access-control-request-headers':'authorization,x-workspace-id'}})
  assert.ok(preflight.headers['access-control-allow-headers']?.toString().toLowerCase().includes('x-workspace-id'))
  // Same account ID, original workspace and relationships survive changing the administrator's login email.
  const changed=await saveAdminAccount({userId:global.id,email:`renamed-${marker}@test.local`,password,name:'新系统管理员',tenantSlug:a.slug})
  assert.equal(changed.id,global.id);assert.equal(changed.is_platform_admin,true)
  assert.equal((await db.query('SELECT tenant_id FROM users WHERE id=$1',[global.id])).rows[0].tenant_id,a.id)
  const renamedToken=await login(changed.email)
  await db.query('UPDATE users SET is_platform_admin=false WHERE id=$1',[global.id])
  assert.equal((await collectorSession()).statusCode,401,'cross-workspace collector authority is withdrawn too')
  assert.equal((await call('GET','/api/auth/workspaces',renamedToken)).statusCode,403,'global revocation takes effect without waiting for cached account state')
  assert.equal((await call('GET','/api/auth/me',renamedToken,b.id)).statusCode,403)
  await db.query('UPDATE users SET is_platform_admin=true,status=\'disabled\' WHERE id=$1',[global.id])
  assert.equal((await call('GET','/api/auth/me',renamedToken,b.id)).statusCode,401)
  assert.equal(platformCalls,0)
  console.log(JSON.stringify({passwordLoginWithout1688:'ok',allWorkspaces:'ok',explicitScope:'ok',tenantDataIsolation:'ok',scopedWritesAndAudit:'ok',ordinaryAdminDenied:'ok',teamContext:'ok',collectorScope:'ok',protectedGlobalAccount:'ok',sameIdEmailChange:'ok',revocation:'ok',cors:'ok',platformCalls}))
}finally{
  globalThis.fetch=originalFetch
  for(const id of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[id]);await db.query('DELETE FROM tenants WHERE id=$1',[id])}
  await app.close();await db.end()
}
