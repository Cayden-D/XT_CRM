import { createHash, randomUUID } from 'node:crypto'
import { db } from '../db.js'
import { appCredentials, encryptGrant, IntegrationError, publicConnectionColumns, type Grant } from './1688.js'

type TokenInput={token:string;connectionId?:string;name?:string}
/** Persist an already authorized access token. No platform request, token exchange or identity lookup occurs here. */
export async function saveConsoleToken(tenantId:string,actorId:string,input:TokenInput,requestId:string){
  const {appKey}=appCredentials('product')
  const fingerprint=createHash('sha256').update(`${appKey}\0${input.token}`).digest('hex')
  const client=await db.connect()
  try{
    await client.query('BEGIN')
    const existing=input.connectionId?(await client.query('SELECT id,app_key,ali_id,member_id,login_id FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[input.connectionId,tenantId])).rows[0]:null
    if(input.connectionId&&!existing)throw new IntegrationError('NOT_FOUND','店铺连接不存在。',404)
    if(existing&&existing.app_key!==appKey)throw new IntegrationError('APP_MISMATCH','店铺连接属于其他商品应用，请核对应用配置。',409)
    const grant:Grant={access_token:input.token,expires_in:0,...(existing?.ali_id?{aliId:existing.ali_id}:{}),...(existing?.member_id?{memberId:existing.member_id}:{}),...(existing?.login_id?{resource_owner:existing.login_id}:{})}
    const ciphertext=await encryptGrant(grant)
    let row
    if(existing){
      row=(await client.query(`UPDATE integration_1688_connections SET token_ciphertext=$3,token_fingerprint=$4,
        display_name=coalesce($5,display_name),authorization_type='console_token',access_expires_at=NULL,refresh_expires_at=NULL,
        status='connected',member_capability='unknown',last_tested_at=NULL,last_refreshed_at=NULL,updated_at=now()
        WHERE id=$1 AND tenant_id=$2 RETURNING ${publicConnectionColumns}`,[existing.id,tenantId,ciphertext,fingerprint,input.name??null])).rows[0]
    }else{
      const id=randomUUID()
      row=(await client.query(`INSERT INTO integration_1688_connections(id,tenant_id,app_key,ali_id,display_name,token_ciphertext,token_fingerprint,authorization_type,created_by)
        VALUES($1,$2,$3,NULL,$4,$5,$6,'console_token',$7)
        ON CONFLICT(app_key,token_fingerprint) WHERE token_fingerprint IS NOT NULL DO UPDATE SET
          token_ciphertext=excluded.token_ciphertext,display_name=coalesce($8,integration_1688_connections.display_name),
          authorization_type='console_token',access_expires_at=NULL,refresh_expires_at=NULL,last_refreshed_at=NULL,
          status='connected',member_capability='unknown',last_tested_at=NULL,updated_at=now()
        WHERE integration_1688_connections.tenant_id=excluded.tenant_id
        RETURNING ${publicConnectionColumns}`,[id,tenantId,appKey,input.name??`商品店铺 ${id.slice(0,6)}`,ciphertext,fingerprint,actorId,input.name??null])).rows[0]
      if(!row)throw new IntegrationError('ALREADY_BOUND','此 Token 已保存到其他店铺连接。',409)
    }
    // Metadata and operation records commit with the secret; audit never contains the secret or its digest.
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'1688.console_token.save','1688_connection',$3,$4,$5)",[tenantId,actorId,row.id,JSON.stringify({purpose:'product',authorizationType:'console_token'}),requestId])
    await client.query("INSERT INTO integration_1688_operations(tenant_id,connection_id,actor_id,api_name,outcome,duration_ms,request_id,app_purpose)VALUES($1,$2,$3,'console_token.save','success',0,$4,'product')",[tenantId,row.id,actorId,requestId])
    await client.query('COMMIT')
    return row
  }catch(error){
    await client.query('ROLLBACK')
    if(error&&typeof error==='object'&&'code' in error&&error.code==='23505'&&'constraint' in error&&error.constraint==='product_console_token_unique')throw new IntegrationError('ALREADY_BOUND','此 Token 已保存到其他店铺连接，请从原连接更新。',409)
    throw error
  }finally{client.release()}
}

export function consoleTokenFailure(error:unknown){
  if(error instanceof IntegrationError&&['NOT_CONFIGURED','KEY_MISSING','KEY_INVALID','NOT_FOUND','APP_MISMATCH','ALREADY_BOUND'].includes(error.code))return error
  const code=error&&typeof error==='object'&&'code' in error?String(error.code):''
  if(['42703','42P01','23502'].includes(code))return new IntegrationError('TOKEN_DATABASE_NOT_READY','服务器数据库结构尚未升级，请执行全部待执行迁移（包含 078）后重启 API。',503)
  return new IntegrationError('TOKEN_SAVE_FAILED','Token 保存失败，请联系管理员核对数据库和令牌加密配置。',503)
}
