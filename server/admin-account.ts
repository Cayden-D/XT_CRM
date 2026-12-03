import bcrypt from 'bcryptjs'
import { db } from './db.js'

/** Host-side account maintenance: capability changes are never accepted through tenant account-management APIs. */
export async function saveAdminAccount(input:{email:string;password:string;name:string;tenantSlug:string;userId?:string;platformAdmin?:boolean}) {
  const passwordHash=await bcrypt.hash(input.password,12),client=await db.connect()
  try {
    await client.query('BEGIN')
    const workspace=(await client.query('SELECT id FROM tenants WHERE slug=$1',[input.tenantSlug])).rows[0]
    if(!workspace)throw new Error('工作区不存在，请检查 CRM_TENANT_SLUG。')
    const before=(await client.query(`SELECT id,email::text,display_name,is_platform_admin FROM users WHERE tenant_id=$1 AND ${input.userId?'id=$2':'email=$2'} FOR UPDATE`,[workspace.id,input.userId??input.email])).rows[0]
    if(input.userId&&!before)throw new Error('指定管理员不属于此工作区，请检查账号 ID 和工作区标识。')
    const after=before
      ?(await client.query("UPDATE users SET email=$2,password_hash=$3,display_name=$4,is_platform_admin=coalesce($5,is_platform_admin),status='active',deleted_at=NULL,sessions_revoked_at=now(),updated_at=now() WHERE id=$1 RETURNING id,email::text,display_name,is_platform_admin",[before.id,input.email,passwordHash,input.name,input.platformAdmin??null])).rows[0]
      :(await client.query("INSERT INTO users(tenant_id,email,password_hash,display_name,is_platform_admin,status)VALUES($1,$2,$3,$4,$5,'active')RETURNING id,email::text,display_name,is_platform_admin",[workspace.id,input.email,passwordHash,input.name,input.platformAdmin??false])).rows[0]
    const role=(await client.query("INSERT INTO roles(tenant_id,code,name,permissions,is_system)VALUES($1,'super_admin','超级管理员','[\"*\"]',true)ON CONFLICT(tenant_id,code)DO UPDATE SET is_system=true RETURNING id",[workspace.id])).rows[0]
    await client.query('INSERT INTO user_roles(user_id,role_id)VALUES($1,$2)ON CONFLICT DO NOTHING',[after.id,role.id])
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,before_data,after_data)VALUES($1,NULL,'user.admin_provision','user',$2,$3,$4)",[workspace.id,after.id,before?JSON.stringify(before):null,JSON.stringify(after)])
    await client.query('COMMIT')
    return after as {id:string;email:string;display_name:string;is_platform_admin:boolean}
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}
