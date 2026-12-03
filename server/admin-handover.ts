import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { db } from './db.js'
import { forgetAccount } from './auth.js'

export const BUSINESS_OPERATOR = 'workspace_operator'
export const BUSINESS_PERMISSIONS = ['dashboard:*','report:*','account:*','product:*','collection:*','integration:*','performance:*','payroll:*','customer_ops:*','order:*','settlement:*']
export class HandoverError extends Error { constructor(public code:string,message:string){super(message)} }
export type HandoverRole = {id:string;code:string;name:string;permissions:string[]}
export type AdminCandidate = {id:string;email:string;display_name:string;status:string;tenant_id:string;tenant_name:string;tenant_slug:string;version:string;is_platform_admin:boolean;roles:HandoverRole[];shops:string[]}
export const isAdministrativeRole=(role:Pick<HandoverRole,'code'|'permissions'>)=>['super_admin','admin','platform_admin'].includes(role.code)||role.permissions.some(p=>p==='*'||p.startsWith('user:')||p.startsWith('workspace:'))
const candidatesSql=`SELECT u.id,u.email::text,u.display_name,u.status,u.tenant_id,u.updated_at::text AS version,u.is_platform_admin,
  t.name AS tenant_name,t.slug AS tenant_slug,
  coalesce((SELECT jsonb_agg(jsonb_build_object('id',r.id,'code',r.code,'name',r.name,'permissions',r.permissions) ORDER BY r.code,r.id)
    FROM user_roles ur JOIN roles r ON r.id=ur.role_id AND r.tenant_id=u.tenant_id WHERE ur.user_id=u.id),'[]') AS roles,
  ARRAY(SELECT DISTINCT display_name FROM integration_1688_connections WHERE tenant_id=u.tenant_id ORDER BY display_name) AS shops
  FROM users u JOIN tenants t ON t.id=u.tenant_id WHERE u.deleted_at IS NULL`
export async function adminCandidates(){
  return (await db.query<AdminCandidate>(candidatesSql+' ORDER BY t.created_at,u.created_at')).rows.filter(u=>u.is_platform_admin||u.roles.some(isAdministrativeRole))
}
export async function handoverRoles(tenantId:string){
  const roles=(await db.query<HandoverRole>('SELECT id,code,name,permissions FROM roles WHERE tenant_id=$1 ORDER BY name,id',[tenantId])).rows
  return [{code:BUSINESS_OPERATOR,name:'业务操作员（保留业务功能，无账号及跨区管理权限）'},...roles.filter(r=>r.code!==BUSINESS_OPERATOR&&!isAdministrativeRole(r)).map(r=>({code:r.code,name:r.name}))]
}
const inputSchema=z.object({
  oldUserId:z.string().uuid(),expectedVersion:z.string().min(1),expectedRoleIds:z.array(z.string().uuid()),
  email:z.string().trim().email().max(255).transform(v=>v.toLowerCase()),name:z.string().trim().min(1).max(80),
  password:z.string().min(12).refine(v=>Buffer.byteLength(v,'utf8')<=72,'密码 UTF-8 长度不能超过 72 字节。').refine(v=>/[A-Za-z]/.test(v)&&/\d/.test(v),'密码需包含字母和数字。'),
  businessRole:z.string().min(1),adminWorkspaceSlug:z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/).default('system-administration'),
}).strict()
export type HandoverInput=z.input<typeof inputSchema>

/** Separate identity and workspace; only selected account roles change. No shop or business row is moved or removed. */
export async function replaceAdministrator(raw:HandoverInput){
  const parsed=inputSchema.safeParse(raw)
  if(!parsed.success)throw new HandoverError('INPUT_INVALID','输入不正确：邮箱需有效，密码至少 12 位、最多 72 字节且包含字母和数字。')
  const input=parsed.data,passwordHash=await bcrypt.hash(input.password,12),client=await db.connect()
  try{
    await client.query('BEGIN')
    await client.query("SELECT pg_advisory_xact_lock(hashtext('crm-system-administrator-handover'))")
    const locked=await client.query('SELECT id FROM users WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',[input.oldUserId])
    if(!locked.rows.length)throw new HandoverError('OLD_ACCOUNT_MISSING','原账号不存在，请重新运行并选择。')
    await client.query('SELECT user_id FROM user_roles WHERE user_id=$1 FOR UPDATE',[input.oldUserId])
    const old=(await client.query<AdminCandidate>(candidatesSql+' AND u.id=$1',[input.oldUserId])).rows[0]
    if(old.version!==input.expectedVersion||JSON.stringify(old.roles.map(r=>r.id).sort())!==JSON.stringify([...input.expectedRoleIds].sort()))throw new HandoverError('ACCOUNT_CHANGED','原账号或角色已发生变化，请重新读取后操作。')
    if(!old.is_platform_admin&&!old.roles.some(isAdministrativeRole))throw new HandoverError('NOT_ADMIN','所选账号已没有管理员权限，无需再次交接。')
    if((await client.query('SELECT 1 FROM users WHERE email=$1 LIMIT 1',[input.email])).rows.length)throw new HandoverError('EMAIL_TAKEN','新管理员邮箱已被系统账号使用，请填写一个新的独立邮箱。')
    let role:HandoverRole|undefined
    if(input.businessRole===BUSINESS_OPERATOR){
      await client.query("INSERT INTO roles(tenant_id,code,name,permissions,is_system)VALUES($1,$2,'业务操作员',$3,true)ON CONFLICT(tenant_id,code)DO NOTHING",[old.tenant_id,BUSINESS_OPERATOR,JSON.stringify(BUSINESS_PERMISSIONS)])
    }
    role=(await client.query<HandoverRole>('SELECT id,code,name,permissions FROM roles WHERE tenant_id=$1 AND code=$2 FOR SHARE',[old.tenant_id,input.businessRole])).rows[0]
    if(!role||isAdministrativeRole(role))throw new HandoverError('ROLE_INVALID','原账号降权后的角色不存在或仍包含管理权限。')
    if(role.code===BUSINESS_OPERATOR&&JSON.stringify([...role.permissions].sort())!==JSON.stringify([...BUSINESS_PERMISSIONS].sort()))throw new HandoverError('ROLE_CHANGED','业务操作员角色已有不同配置，请另选已核实的业务角色。')
    let workspace=(await client.query("SELECT id,settings,to_jsonb(t)->>'ali1688_owner_id' AS owner_id FROM tenants t WHERE slug=$1 FOR UPDATE",[input.adminWorkspaceSlug])).rows[0]
    if(workspace){
      if(workspace.settings?.systemAdministratorWorkspace!==true||workspace.owner_id)throw new HandoverError('WORKSPACE_TAKEN','系统管理工作区标识已被其他工作区使用，未修改原工作区。')
      const linked=(await client.query('SELECT 1 FROM integration_1688_connections WHERE tenant_id=$1 UNION ALL SELECT 1 FROM integration_1688_perf_connections WHERE tenant_id=$1 LIMIT 1',[workspace.id])).rows.length
      const registry=(await client.query("SELECT to_regclass('public.tenant_1688_shops') IS NOT NULL AS available")).rows[0].available
      if(linked||(registry&&(await client.query('SELECT 1 FROM tenant_1688_shops WHERE tenant_id=$1 LIMIT 1',[workspace.id])).rows.length))throw new HandoverError('WORKSPACE_BOUND','系统管理工作区已连接店铺，不能作为独立管理员工作区。')
    }else{
      workspace=(await client.query("INSERT INTO tenants(name,slug,default_currency,settings)VALUES('系统管理',$1,'CNY','{\"systemAdministratorWorkspace\":true}')RETURNING id",[input.adminWorkspaceSlug])).rows[0]
    }
    const created=(await client.query("INSERT INTO users(tenant_id,email,password_hash,display_name,status,is_platform_admin)VALUES($1,$2,$3,$4,'active',true)RETURNING id,email::text,tenant_id",[workspace.id,input.email,passwordHash,input.name])).rows[0]
    await client.query("INSERT INTO roles(tenant_id,code,name,permissions,is_system)VALUES($1,'super_admin','超级管理员','[\"*\"]',true)ON CONFLICT(tenant_id,code)DO NOTHING",[workspace.id])
    await client.query("INSERT INTO user_roles(user_id,role_id)SELECT $1,id FROM roles WHERE tenant_id=$2 AND code='super_admin'",[created.id,workspace.id])
    await client.query('DELETE FROM user_roles WHERE user_id=$1',[old.id])
    await client.query('INSERT INTO user_roles(user_id,role_id)VALUES($1,$2)',[old.id,role.id])
    // Do not revoke sessions or change any original credential. requireAuth refreshes old privileged JWTs from live roles.
    await client.query('UPDATE users SET is_platform_admin=false,updated_at=now() WHERE id=$1',[old.id])
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,before_data,after_data)VALUES($1,NULL,'user.admin_handover.retire','user',$2,$3,$4)",[old.tenant_id,old.id,JSON.stringify({roles:old.roles.map(r=>r.code),platformAdmin:old.is_platform_admin}),JSON.stringify({roles:[role.code],platformAdmin:false,replacementUserId:created.id,credentialsPreserved:true})])
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data)VALUES($1,NULL,'user.admin_handover.create','user',$2,$3)",[workspace.id,created.id,JSON.stringify({email:created.email,displayName:input.name,platformAdmin:true,previousUserId:old.id})])
    await client.query('COMMIT');forgetAccount(old.id)
    return {oldUserId:old.id,newUserId:created.id,email:created.email,adminWorkspaceId:workspace.id,adminWorkspaceSlug:input.adminWorkspaceSlug,businessRole:role.name}
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
