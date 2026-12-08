import { createHash, randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { appCredentials, encryptGrant, IntegrationError, publicConnectionColumns, type Grant } from './1688.js'
import { consoleTokenWorkspaceShops } from './1688-workspace-shops.js'

type TokenInput={token:string;connectionId?:string;name?:string;aliId?:string;addShop?:boolean}
type SaveStep='configuration'|'connect'|'transaction'|'lookup'|'workspace'|'encrypt'|'persist'|'audit'|'operation'|'commit'|'save'
type SaveDiagnostic={stage:SaveStep;sqlState?:string;systemCode?:string;constraint?:string}
const failures=new WeakMap<object,SaveDiagnostic>()
const systemCodes=new Set(['EACCES','EPERM','EROFS','ENOENT','ENOSPC','EIO','ECONNREFUSED','ECONNRESET','ETIMEDOUT','ENOTFOUND','EHOSTUNREACH','EPIPE'])
const knownConstraints=new Set(['crm_1688_workspace_owner','product_console_token_unique','product_connection_identity','product_connection_token_expiry','product_token_fingerprint_format','integration_1688_connections_created_by_fkey','integration_1688_connections_tenant_id_fkey','audit_logs_actor_id_fkey','audit_logs_tenant_id_fkey','integration_1688_operations_actor_id_fkey','integration_1688_operations_tenant_id_fkey','integration_1688_operations_app_purpose_check'])
/** Only short identifiers and static stages survive. Never return/log error messages, SQL, detail, paths or credentials. */
export function consoleTokenDiagnostic(error:unknown,stage:SaveStep='save'):SaveDiagnostic{
  if(!error||typeof error!=='object')return {stage}
  const recorded=failures.get(error)
  if(recorded)return recorded
  const code='code' in error&&typeof error.code==='string'?error.code:''
  const constraint='constraint' in error&&typeof error.constraint==='string'?error.constraint:''
  return {stage,...(systemCodes.has(code)?{systemCode:code}:/^[A-Z0-9]{5}$/.test(code)?{sqlState:code}:{}),...(knownConstraints.has(constraint)?{constraint}:{})}
}

/** Persist an already authorized access token. No platform request, token exchange or identity lookup occurs here. */
export async function saveConsoleToken(tenantId:string,actorId:string,input:TokenInput,requestId:string){
  let client:PoolClient|undefined,stage:SaveStep='configuration',transaction=false,discardClient=false
  try{
    if(input.addShop&&(input.connectionId||!input.aliId||!/^[1-9]\d{0,29}$/.test(input.aliId)))throw new IntegrationError('TOKEN_SHOP_INPUT_INVALID','手动新增时请填写 Token 对应的 1688 主账号数字 ID，且不能选择更新已有连接。',400)
    const {appKey}=appCredentials('product')
    const fingerprint=createHash('sha256').update(`${appKey}\0${input.token}`).digest('hex')
    stage='connect';client=await db.connect()
    stage='transaction';await client.query('BEGIN');transaction=true
    stage='lookup'
    await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`console-token-value:${appKey}:${fingerprint}`])
    let existing=input.connectionId?(await client.query('SELECT id,tenant_id,app_key,ali_id,member_id,login_id,authorization_type FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[input.connectionId,tenantId])).rows[0]:null
    if(input.connectionId&&!existing)throw new IntegrationError('NOT_FOUND','店铺连接不存在。',404)
    if(existing&&existing.app_key!==appKey)throw new IntegrationError('APP_MISMATCH','店铺连接属于其他商品应用，请核对应用配置。',409)
    if(!existing)existing=(await client.query('SELECT id,tenant_id,app_key,ali_id,member_id,login_id,authorization_type FROM integration_1688_connections WHERE app_key=$1 AND token_fingerprint=$2 FOR UPDATE',[appKey,fingerprint])).rows[0]??null
    if(existing&&existing.tenant_id!==tenantId)throw new IntegrationError('ALREADY_BOUND','此 Token 已保存到其他店铺连接。',409)
    stage='workspace'
    const workspace=await consoleTokenWorkspaceShops(tenantId,client)
    const aliId=input.aliId??existing?.ali_id??(workspace.data.length===1?workspace.defaultAliId:null)
    if(workspace.restricted&&!aliId)throw new IntegrationError('TOKEN_WORKSPACE_SHOP_REQUIRED','请选择此 Token 所属的工作区店铺。',400)
    const listed=workspace.data.some(shop=>shop.aliId===aliId)
    if(existing&&input.addShop&&existing.ali_id!==aliId)throw new IntegrationError('TOKEN_CONNECTION_EXISTS','此 Token 已有店铺记录，不能通过手动新增改变它的所属账号。请从原记录更新。',409)
    if(input.addShop){
      if(!workspace.canAddShop)throw new IntegrationError('TOKEN_SHOP_REGISTRY_NOT_READY','手动新增店铺所需的数据库结构尚未就绪，请先执行迁移 083。',503)
      // An account may be registered concurrently through different applications/workspaces.
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`workspace-shop:${aliId}`])
      const occupied=await client.query(`SELECT 1 FROM tenants t WHERE t.id<>$1 AND to_jsonb(t)->>'ali1688_owner_id'=$2
        UNION ALL SELECT 1 FROM tenant_1688_shops WHERE tenant_id<>$1 AND ali_id=$2
        UNION ALL SELECT 1 FROM integration_1688_connections WHERE tenant_id<>$1 AND ali_id=$2 LIMIT 1`,[tenantId,aliId])
      if(occupied.rowCount)throw new IntegrationError('TOKEN_SHOP_ALREADY_ASSIGNED','该店铺账号已归属其他工作区，不能在这里重复添加或转移。',409)
      // Unrestricted legacy workspaces keep their existing behavior, including updates to unknown-account Tokens.
      // Restricted workspaces explicitly register the new account before the existing DB ownership guard runs.
      if(workspace.restricted&&!listed)await client.query('INSERT INTO tenant_1688_shops(ali_id,tenant_id)VALUES($1,$2) ON CONFLICT(ali_id) DO NOTHING',[aliId,tenantId])
    }
    if((workspace.restricted||input.aliId)&&!listed&&!input.addShop&&!(existing?.ali_id===aliId&&!workspace.restricted))throw new IntegrationError('TOKEN_WORKSPACE_SHOP_FORBIDDEN','当前工作区未允许此店铺账号，请选择已有店铺或使用“手动添加新店铺”。',403)
    if(existing?.ali_id&&input.aliId&&existing.ali_id!==input.aliId)throw new IntegrationError('TOKEN_WORKSPACE_IDENTITY_MISMATCH','不能通过更新 Token 改变原连接的店铺归属，请从对应店铺连接保存。',409)
    if(existing&&!input.connectionId){
      if(existing.authorization_type!=='console_token')throw new IntegrationError('TOKEN_CONNECTION_EXISTS','此店铺已有连接，请在原店铺记录中使用“更新 Token”。添加其他店铺请选择不同的所属账号。',409)
      // A repeated submission of the same credential is read-only: it cannot rename or move the saved shop.
      const saved=(await client.query(`SELECT ${publicConnectionColumns} FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2`,[existing.id,tenantId])).rows[0]
      if((input.name&&input.name!==saved.display_name)||saved.status!=='connected')throw new IntegrationError('TOKEN_CONNECTION_EXISTS','此 Token 已有店铺记录，请从原记录更新。添加新店铺需选择不同的所属账号，并填写该店铺自己的 Token。',409)
      stage='commit';await client.query('COMMIT');transaction=false;return saved
    }
    if(!existing&&aliId){
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`console-token-shop:${appKey}:${aliId}`])
      existing=(await client.query('SELECT id,tenant_id,app_key,ali_id,member_id,login_id,authorization_type FROM integration_1688_connections WHERE app_key=$1 AND ali_id=$2 FOR UPDATE',[appKey,aliId])).rows[0]??null
      if(existing&&existing.tenant_id!==tenantId)throw new IntegrationError('ALREADY_BOUND','此店铺账号已保存在其他工作区。',409)
      if(existing)throw new IntegrationError('TOKEN_CONNECTION_EXISTS','此店铺已有连接，新增不会替换它。请从原记录使用“更新 Token”，或选择其他所属店铺。',409)
    }
    const grant:Grant={access_token:input.token,expires_in:0,...(aliId?{aliId}:{}),...(existing?.member_id?{memberId:existing.member_id}:{}),...(existing?.login_id?{resource_owner:existing.login_id}:{})}
    stage='encrypt'
    const ciphertext=await encryptGrant(grant)
    stage='persist'
    let row
    if(existing){
      row=(await client.query(`UPDATE integration_1688_connections SET token_ciphertext=$3,token_fingerprint=$4,
        display_name=coalesce($5,display_name),authorization_type='console_token',access_expires_at=NULL,refresh_expires_at=NULL,
        ali_id=$6,status='connected',member_capability='unknown',last_tested_at=NULL,last_refreshed_at=NULL,updated_at=now()
        WHERE id=$1 AND tenant_id=$2 RETURNING ${publicConnectionColumns}`,[existing.id,tenantId,ciphertext,fingerprint,input.name??null,aliId??null])).rows[0]
    }else{
      const id=randomUUID()
      row=(await client.query(`INSERT INTO integration_1688_connections(id,tenant_id,app_key,ali_id,display_name,token_ciphertext,token_fingerprint,authorization_type,created_by)
        VALUES($1,$2,$3,$8,$4,$5,$6,'console_token',$7)
        ON CONFLICT(app_key,token_fingerprint) WHERE token_fingerprint IS NOT NULL DO NOTHING
        RETURNING ${publicConnectionColumns}`,[id,tenantId,appKey,input.name??`商品店铺 ${id.slice(0,6)}`,ciphertext,fingerprint,actorId,aliId??null])).rows[0]
      if(!row)throw new IntegrationError('ALREADY_BOUND','此 Token 已保存到其他店铺连接。',409)
    }
    // Metadata and operation records commit with the secret; audit never contains the secret or its digest.
    stage='audit'
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'1688.console_token.save','1688_connection',$3,$4,$5)",[tenantId,actorId,row.id,JSON.stringify({purpose:'product',authorizationType:'console_token',...(input.addShop?{manualShop:true,aliId}:{} )}),requestId])
    stage='operation'
    await client.query("INSERT INTO integration_1688_operations(tenant_id,connection_id,actor_id,api_name,outcome,duration_ms,request_id,app_purpose)VALUES($1,$2,$3,'console_token.save','success',0,$4,'product')",[tenantId,row.id,actorId,requestId])
    stage='commit'
    await client.query('COMMIT');transaction=false
    return row
  }catch(error){
    // Preserve the first failure even when a disconnected client also rejects ROLLBACK.
    if(client&&transaction)await client.query('ROLLBACK').catch(()=>{discardClient=true})
    const diagnostic=consoleTokenDiagnostic(error,stage)
    if(error&&typeof error==='object')failures.set(error,diagnostic)
    if(diagnostic.sqlState==='23505'&&diagnostic.constraint==='product_console_token_unique'){
      const conflict=new IntegrationError('ALREADY_BOUND','此 Token 已保存到其他店铺连接，请从原连接更新。',409)
      failures.set(conflict,diagnostic);throw conflict
    }
    throw error
  }finally{client?.release(discardClient)}
}

export function consoleTokenFailure(error:unknown){
  if(error instanceof IntegrationError&&['NOT_CONFIGURED','KEY_MISSING','KEY_INVALID','NOT_FOUND','APP_MISMATCH','ALREADY_BOUND','TOKEN_WORKSPACE_SHOP_REQUIRED','TOKEN_WORKSPACE_SHOP_FORBIDDEN','TOKEN_WORKSPACE_IDENTITY_MISMATCH','TOKEN_CONNECTION_EXISTS','TOKEN_SHOP_INPUT_INVALID','TOKEN_SHOP_REGISTRY_NOT_READY','TOKEN_SHOP_ALREADY_ASSIGNED'].includes(error.code))return error
  const diagnostic=consoleTokenDiagnostic(error),code=diagnostic.sqlState
  const steps:Record<SaveStep,string>={configuration:'应用配置',connect:'数据库连接',transaction:'开启事务',lookup:'读取连接',workspace:'工作区店铺映射',encrypt:'令牌加密',persist:'保存连接',audit:'写入审计',operation:'写入调用记录',commit:'提交事务',save:'保存'}
  const suffix=`（步骤：${steps[diagnostic.stage]}${code?`，数据库代码：${code}`:diagnostic.systemCode?`，系统代码：${diagnostic.systemCode}`:''}）`
  if(code&&['42703','42P01','23502','42P10','42704'].includes(code))return new IntegrationError('TOKEN_DATABASE_NOT_READY',`数据库结构或 Token 去重索引不完整，请核对迁移 078 已在 API 实际连接的数据库完整执行。${suffix}`,503)
  if(code==='42501')return new IntegrationError('TOKEN_DATABASE_PERMISSION_DENIED',`数据库账号缺少读写权限，请核对工作区配置、连接表、审计表、调用记录表及相关序列权限。${suffix}`,503)
  if(code==='23503')return new IntegrationError('TOKEN_SAVE_REFERENCE_MISSING',`保存所需的用户、租户或店铺记录不存在，请重新登录并核对当前数据库。${suffix}`,409)
  if(diagnostic.constraint==='crm_1688_workspace_owner')return new IntegrationError('TOKEN_WORKSPACE_SHOP_FORBIDDEN',`工作区店铺保护拒绝保存，请选择此工作区已授权的店铺账号。${suffix}`,403)
  if(code==='23514')return new IntegrationError('TOKEN_DATABASE_CONSTRAINT',`数据库约束拒绝保存，请管理员核对迁移及表约束。${suffix}`,503)
  if(diagnostic.stage==='encrypt'&&diagnostic.systemCode)return new IntegrationError('TOKEN_KEY_STORAGE_UNAVAILABLE',`服务进程无法读写令牌加密密钥文件，请核对文件权限或配置原有 ALI1688_TOKEN_ENCRYPTION_KEY。${suffix}`,503)
  if(code?.startsWith('08')||diagnostic.systemCode)return new IntegrationError('TOKEN_DATABASE_UNAVAILABLE',`数据库或存储暂时不可用，请管理员检查服务连接。${suffix}`,503)
  return new IntegrationError('TOKEN_SAVE_FAILED',`Token 保存失败，请根据诊断编号核对服务日志。${suffix}`,503)
}
