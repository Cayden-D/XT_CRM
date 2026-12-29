import { gatewayFailure, safeGatewayCode, type GatewayFailure } from './1688-gateway-diagnostics.js'
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { config } from '../config.js'
import { db } from '../db.js'
import JSONbigFactory from 'json-bigint'

const json = JSONbigFactory({ storeAsString: true, protoAction: 'error', constructorAction: 'error' })
export const parsePlatformJson = (value: string): Record<string, any> => json.parse(value)

export class IntegrationError extends Error {
  constructor(public code: string, message: string, public statusCode = 502, public detail?: string, public gatewayFailure?: GatewayFailure) { super(message) }
}

export type Grant = {
  access_token: string; refresh_token?: string; expires_in: string | number;
  refresh_token_timeout?: string; aliId?: string | number; memberId?: string; resource_owner?: string;
}
type Connection = {
  id: string; tenant_id: string; app_key: string; ali_id: string|null; member_id: string | null;
  token_ciphertext: string; authorization_type: 'oauth'|'console_token'; access_expires_at: Date|null; refresh_expires_at: Date | null;
  status: 'connected' | 'reauthorize' | 'disabled';
}
export const publicConnectionColumns = 'id,app_key,ali_id,member_id,login_id,display_name,authorization_type,access_expires_at,refresh_expires_at,status,member_capability,last_tested_at,last_refreshed_at,created_at,updated_at'
export const publicPerfConnectionColumns = `${publicConnectionColumns},account_role,main_login_id,sub_account_count,history_days`
export const stateHash = (value: string) => createHash('sha256').update(value).digest('hex')

// The product and performance apps are separate 1688 applications: separate credentials,
// grants and tables. A grant from one is never accepted for the other.
export type AppPurpose = 'product' | 'performance'
const connectionTables: Record<AppPurpose, string> = { product: 'integration_1688_connections', performance: 'integration_1688_perf_connections' }

export function appCredentials(purpose: AppPurpose = 'product') {
  const [appKey, secret, redirect] = purpose === 'performance'
    ? [config.ALI1688_PERFORMANCE_APP_KEY, config.ALI1688_PERFORMANCE_APP_SECRET, config.ALI1688_PERFORMANCE_REDIRECT_URI]
    : [config.ALI1688_APP_KEY, config.ALI1688_APP_SECRET, config.ALI1688_REDIRECT_URI]
  if (!appKey || !secret || (purpose === 'performance' && !redirect)) {
    throw new IntegrationError('NOT_CONFIGURED', purpose === 'performance' ? '1688 绩效应用尚未配置。' : '1688 应用尚未配置。', 503)
  }
  return { appKey, secret, redirect: redirect ?? '' }
}

async function encryptionKey() {
  if (config.ALI1688_TOKEN_ENCRYPTION_KEY) return Buffer.from(config.ALI1688_TOKEN_ENCRYPTION_KEY, 'hex')
  if (config.NODE_ENV === 'production') throw new IntegrationError('KEY_MISSING', '生产环境需要配置独立令牌加密密钥。', 503)
  const path = '.1688-key.local'
  try { return validateKey(await readFile(path)) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    const key = randomBytes(32)
    try { await writeFile(path, key, { mode: 0o600, flag: 'wx' }); return key } catch (writeError) {
      if ((writeError as NodeJS.ErrnoException).code === 'EEXIST') return validateKey(await readFile(path))
      throw writeError
    }
  }
}
function validateKey(key: Buffer) {
  if (key.length !== 32) throw new IntegrationError('KEY_INVALID', '本地令牌加密密钥无效。', 503)
  return key
}
export async function encryptGrant(grant: Grant) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', await encryptionKey(), iv)
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(grant), 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map(part => part.toString('base64')).join('.')
}
export async function decryptGrant(encoded: string): Promise<Grant> {
  const [iv, tag, data] = encoded.split('.').map(part => Buffer.from(part, 'base64'))
  const decipher = createDecipheriv('aes-256-gcm', await encryptionKey(), iv)
  decipher.setAuthTag(tag)
  return JSON.parse(Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8'))
}

export function signApi(path: string, params: Record<string, string>, secret: string) {
  const data = path + Object.keys(params).filter(key => key !== '_aop_signature').sort().map(key => key + params[key]).join('')
  return createHmac('sha1', secret).update(data, 'utf8').digest('hex').toUpperCase()
}
export function parseRefreshExpiry(value?: string): Date | null {
  if (!value) return null
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{3})?([+-]\d{2})(\d{2})$/.exec(value)
  const date = new Date(match ? `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${match[7] || '000'}${match[8]}:${match[9]}` : value)
  if (Number.isNaN(date.getTime())) throw new IntegrationError('INVALID_EXPIRY', '平台返回的刷新令牌有效期无法解析。')
  return date
}

const photoUploadErrors:Record<string,string>={
  '1':'上传参数无效，请核对相册 ID、图片名称和文件。',
  '2':'平台禁止上传，请核对该账号和相册的操作权限。',
  '4':'该店铺未开通诚信通，请开通后再上传。',
  '10':'店铺相册数量已达上限，请整理相册或选择已有相册。',
  '11':'目标相册不存在，请选择有效的店铺相册。',
  '13':'目标相册的图片数量已满，请清理该相册或换一个相册后重试。',
  '14':'店铺相册扩展空间已满，请释放空间或扩容后重试。',
  '15':'加密相册密码不正确，请检查相册设置或更换相册。',
  '31':'店铺相册总空间已满，请释放空间或扩容后重试。',
  '32':'图片格式或大小不符合要求，单张不超过 2 MB，支持 JPG、JPEG、GIF、BMP、无透明背景的 PNG。',
  '35':'店铺今日图片上传已达 5,000 张上限，请在额度恢复后重试。',
  '36':'图片上传调用过于频繁，每个用户每秒最多 5 次，请稍后重试。',
}
export const isPhotoUploadRejection=(error:unknown):error is IntegrationError=>error instanceof IntegrationError&&Object.hasOwn(photoUploadErrors,error.code)
export function photoUploadErrorMessage(code:string){
  return Object.hasOwn(photoUploadErrors,code)?`${photoUploadErrors[code].replace(/。$/,'')}（1688 错误码 ${code}）`:null
}

/** Older queue rows stored a generic gateway error. Explain known photo errors when those rows are read. */
export function collectionQueueMessage(message:string|null){
  if(!message?.startsWith('AI 新图上传店铺相册'))return message
  return message.replace(/1688 接口调用失败（(\d+)），请检查接口权限或重新授权。?/, (original,code)=>photoUploadErrorMessage(code)??original)
}

// Accept only the known gateway. Credentials never enter a query string or redirect.
export async function gateway(path: string, params: Record<string, string>, image?: { bytes: Uint8Array; name: string; type: string }) {
  let response: Response
  try {
    let body: URLSearchParams | FormData = new URLSearchParams(params)
    if (image) {
      body = new FormData()
      for (const [key, value] of Object.entries(params)) body.append(key, value)
      body.append('imageBytes', new Blob([new Uint8Array(image.bytes)], { type: image.type }), image.name)
    }
    response = await fetch(`https://gw.open.1688.com/openapi/${path}`, {
      method: 'POST', body, redirect: 'error', signal: AbortSignal.timeout(20_000),
    })
  } catch { throw new IntegrationError('NETWORK_ERROR', '1688 网关暂时无法连接，请稍后重试。') }
  if (response.status >= 500) throw new IntegrationError('NETWORK_ERROR', '1688 网关处理异常，请先核对操作结果。')
  let data: Record<string, unknown>
  try { data = json.parse(await response.text()) as Record<string, unknown> } catch {
    throw new IntegrationError('INVALID_RESPONSE', '1688 网关返回了无法解析的数据。')
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new IntegrationError('INVALID_RESPONSE', '1688 网关响应格式不正确。')
  const nested = data.result && typeof data.result === 'object' ? data.result as Record<string, unknown> : data
  // OAuth endpoints answer {error:'invalid_request', error_description:'wrong refreshToken …'}; only the code is kept (the description can echo the token).
  const photoUpload=path.includes('/alibaba.photobank.photo.add/')
  const photoCodes=photoUpload?[data.error_code,data.errorCode,nested.errorCode,nested.error_code,data.errCode,nested.errCode,data.error]
    .flatMap(value=>typeof value==='string'||typeof value==='number'?[String(value).trim()]:[]) : []
  const code = photoUpload
    ? photoCodes.find(value=>Object.hasOwn(photoUploadErrors,value)) ?? photoCodes.find(value=>!/^(?:0|success)?$/i.test(value))
    : data.error_code ?? data.errorCode ?? nested.errorCode ?? nested.error_code ?? data.errCode ?? nested.errCode ?? (typeof data.error === 'string' ? data.error : undefined)
  if (!response.ok || (code && code !== '0' && code !== 0) || data.success === false || data.success === 'false' || nested.success === false || nested.success === 'false') {
    const secrets = [params.access_token,params.client_secret,params.refresh_token,config.ALI1688_APP_SECRET,config.ALI1688_PERFORMANCE_APP_SECRET].filter((v):v is string=>typeof v==='string')
    const safeCode = safeGatewayCode(code || nested.bizCode || response.status,secrets)
    const failure = gatewayFailure(safeCode,data,secrets)
    if(path.includes('/product.increment.editInfo/')&&(data.success===false||data.success==='false'||nested.success===false||nested.success==='false')){
      let detail=String(data.message??nested.message??nested.bizMsg??'平台拒绝修改').replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,300)
      for(const secret of secrets)detail=detail.split(secret).join('[redacted]')
      throw new IntegrationError('ATTRIBUTE_UPDATE_REJECTED',`1688 拒绝属性更新：${detail}`,400)
    }
    const photoMessage=photoUpload?photoUploadErrorMessage(safeCode):null
    if(photoMessage)throw new IntegrationError(safeCode,photoMessage,safeCode==='35'||safeCode==='36'?429:400)
    if(safeCode==='CHK_LOGISTICS_ITEM_NUM_ERROR')throw new IntegrationError(safeCode,'1688 件重尺校验未通过（CHK_LOGISTICS_ITEM_NUM_ERROR）：请核对物流件数及销售包装数据是否完整、符合平台规则。',400)
    if(safeCode.startsWith('gw.Qos'))throw new IntegrationError(safeCode,`1688 平台限流或当日调用额度已用完（${safeCode}），已保存进度，额度恢复后自动继续。`,429,undefined,'quota')
    // Publishing only: the reason is needed to correct the listing. Other endpoints keep the code alone (see OAuth above).
    const album=path.includes('alibaba.photobank.album.')
    if(path.includes('alibaba.new.product.add')||album){
      // Form checks answer {bizCode,bizMsg,bizData:{dataJson:'{"data":{"models":{"formError":{"beginAmount":{"message":[{msg}]}}}}}'}}.
      let formErrors=''
      try{const biz=nested.bizData as Record<string,unknown>|undefined,form=typeof biz?.dataJson==='string'?(json.parse(biz.dataJson) as any)?.data?.models?.formError:undefined
        if(form&&typeof form==='object')formErrors=[...new Set(Object.values(form).flatMap((f:any)=>Array.isArray(f?.message)?f.message.map((m:any)=>m?.msg).filter((m:unknown)=>typeof m==='string'):[]))].join('；')}catch{}
      const raw=[nested.bizMsg,formErrors,nested.errorMessage,nested.errorMsg,nested.errMsg,nested.error_message,nested.bizMessage,nested.message,nested.msg,data.errorMessage,data.errorMsg,data.errMsg,data.error_message,data.message].find(v=>typeof v==='string'&&v.trim()) as string|undefined
      const detail=raw?.replace(/[\u0000-\u001f\u007f]/g,' ').trim().slice(0,300)
      if(detail)throw new IntegrationError(safeCode,album?`1688 相册接口返回错误（${safeCode}）：${detail}`:`1688 拒绝发布（${safeCode}）：${detail}`,400,detail)
      // No readable reason: keep a short copy of the answer itself (a publish response carries no credentials).
      const answer=JSON.stringify(data).replace(/[\u0000-\u001f\u007f]/g,' ').slice(0,400)
      if(safeCode.startsWith('CHK_'))throw new IntegrationError(safeCode,`1688 校验未通过（${safeCode}），平台没有返回具体原因。平台原始返回：${answer}`,400,answer)
    }
    throw new IntegrationError(safeCode, `1688 接口调用失败（${safeCode}），请检查接口权限或重新授权。`,502,undefined,failure)
  }
  if (Array.isArray(data.result) && data.result.some((item: { result?: boolean }) => item.result === false)) throw new IntegrationError('PARTIAL_FAILURE', '平台报告部分商品处理失败，请重新读取状态后核对。')
  return data
}

export async function uploadPhoto(id: string, tenantId: string, actorId: string, albumId: string, name: string, bytes: Uint8Array, type: string, requestId: string) {
  const started = Date.now()
  let tokenVersion:string|undefined
  try {
    const { grant,connection } = await connectionToken(id, tenantId, actorId)
    tokenVersion=connection.token_ciphertext
    const credentials = appCredentials()
    const path = `param2/1/com.alibaba.product/alibaba.photobank.photo.add/${credentials.appKey}`
    const params = { albumID: albumId, name, webSite: '1688', access_token: grant.access_token, _aop_timestamp: String(Date.now()) }
    const response = await gateway(path, { ...params, _aop_signature: signApi(path, params, credentials.secret) }, { bytes, name, type })
    await recordOperation(tenantId, id, actorId, 'alibaba.photobank.photo.add', started, undefined, requestId)
    const nested=response.result && typeof response.result==='object' ? response.result as Record<string,unknown> : null
    return response.image ?? nested?.image
  } catch (error) { await markConsoleTokenRejected(id,tenantId,'product',error,tokenVersion); await recordOperation(tenantId, id, actorId, 'alibaba.photobank.photo.add', started, error, requestId); throw error }
}

export async function getGrant(params: { code: string } | { refreshToken: string }, purpose: AppPurpose = 'product'): Promise<Grant> {
  const credentials = appCredentials(purpose)
  const form: Record<string, string> = { client_id: credentials.appKey, client_secret: credentials.secret }
  if ('code' in params) Object.assign(form, { grant_type: 'authorization_code', need_refresh_token: 'true', redirect_uri: credentials.redirect, code: params.code })
  else Object.assign(form, { grant_type: 'refresh_token', refresh_token: params.refreshToken })
  const data = await gateway(`http/1/system.oauth2/getToken/${credentials.appKey}`, form)
  const grant = data as unknown as Grant
  if (typeof grant.access_token !== 'string' || !grant.access_token || !Number.isFinite(Number(grant.expires_in)) || Number(grant.expires_in) <= 0) {
    throw new IntegrationError('INVALID_GRANT', '1688 返回的令牌缺少有效期或访问凭证。')
  }
  return grant
}

export async function saveConnection(tenantId: string, actorId: string, grant: Grant, obtainedAt = Date.now(), purpose: AppPurpose = 'product', authorizationType:'oauth'|'console_token'='oauth') {
  const credentials = appCredentials(purpose)
  const table = connectionTables[purpose]
  const aliId = String(grant.aliId || '')
  if (!aliId || !grant.access_token || (authorizationType==='oauth'&&(!Number.isFinite(Number(grant.expires_in)) || Number(grant.expires_in) <= 0))) throw new IntegrationError('IDENTITY_MISSING', '授权结果缺少平台账号身份或有效期。', 400)
  const ciphertext = await encryptGrant(grant)
  const expiry = authorizationType==='console_token'?null:new Date(obtainedAt + Number(grant.expires_in) * 1000)
  if (expiry && expiry.getTime() <= Date.now()) throw new IntegrationError('TOKEN_EXPIRED', '导入的访问令牌已过期，请重新授权。', 409)
  const result = await db.query(`INSERT INTO ${table}(tenant_id,app_key,ali_id,member_id,login_id,display_name,token_ciphertext,access_expires_at,refresh_expires_at,created_by,authorization_type)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
    ON CONFLICT(app_key,ali_id) DO UPDATE SET member_id=excluded.member_id,login_id=excluded.login_id,display_name=excluded.display_name,token_ciphertext=excluded.token_ciphertext,access_expires_at=excluded.access_expires_at,refresh_expires_at=excluded.refresh_expires_at,authorization_type=excluded.authorization_type,status='connected',member_capability='unknown',${purpose === 'performance' ? "account_role='unknown'," : ''}updated_at=now()
    WHERE ${table}.tenant_id=excluded.tenant_id
    RETURNING ${purpose === 'performance' ? publicPerfConnectionColumns : publicConnectionColumns}`,
  [tenantId, credentials.appKey, aliId, grant.memberId || null, grant.resource_owner || null, grant.resource_owner || grant.memberId || aliId, ciphertext, expiry, authorizationType==='console_token'?null:parseRefreshExpiry(grant.refresh_token_timeout), actorId, authorizationType])
  if (!result.rows[0]) throw new IntegrationError('ALREADY_BOUND', '该 1688 账号已绑定其他租户。', 409)
  return result.rows[0]
}

export async function recordOperation(tenantId: string, connectionId: string | null, actorId: string | null, apiName: string, started: number, error?: unknown, requestId?: string, purpose: AppPurpose = 'product') {
  const column = purpose === 'performance' ? 'perf_connection_id' : 'connection_id'
  await db.query(`INSERT INTO integration_1688_operations(tenant_id,${column},actor_id,api_name,outcome,error_code,duration_ms,request_id,app_purpose) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE $2::uuid IS NULL OR EXISTS(SELECT 1 FROM ${connectionTables[purpose]} WHERE id=$2 AND tenant_id=$1)`,
    [tenantId, connectionId, actorId, apiName, error ? 'failed' : 'success', error instanceof IntegrationError ? error.code : error ? 'INTERNAL_ERROR' : null, Date.now() - started, requestId || null, purpose])
}

export async function connectionToken(id: string, tenantId: string, actorId: string | null, force = false, purpose: AppPurpose = 'product') {
  const table = connectionTables[purpose]
  const client = await db.connect()
  const started = Date.now()
  let refreshed = false
  let refreshAttempted = false
  let refreshError: unknown
  try {
    await client.query('BEGIN')
    const connection = (await client.query<Connection>(`SELECT * FROM ${table} WHERE id=$1 AND tenant_id=$2 FOR UPDATE`, [id, tenantId])).rows[0]
    if (!connection) throw new IntegrationError('NOT_FOUND', '店铺连接不存在。', 404)
    if (connection.app_key !== appCredentials(purpose).appKey) throw new IntegrationError('APP_MISMATCH', '连接属于其他应用，请重新授权。', 409)
    if (connection.status !== 'connected') throw new IntegrationError('CONNECTION_INACTIVE', connection.authorization_type==='console_token'?'连接已停用或 Token 需要更新，请在原店铺连接保存新 Token。':'连接已停用或需要重新授权。', 409)
    let grant = await decryptGrant(connection.token_ciphertext)
    if(connection.authorization_type==='console_token'){
      if(force)throw new IntegrationError('CONSOLE_TOKEN_REFRESH','控制台 Token 无需 OAuth 刷新，请在控制台刷新后使用“更新 Token”。',409)
      await client.query('COMMIT')
      return {connection,grant}
    }
    if (force || connection.access_expires_at!.getTime() <= Date.now() + 120_000) {
      refreshAttempted = true
      if (!grant.refresh_token || (connection.refresh_expires_at && connection.refresh_expires_at.getTime() <= Date.now())) {
        await client.query(`UPDATE ${table} SET status='reauthorize',updated_at=now() WHERE id=$1`, [id])
        await client.query('COMMIT')
        throw new IntegrationError('REAUTHORIZE', '刷新令牌已失效，请重新授权。', 409)
      }
      let updated: Grant
      try { updated = await getGrant({ refreshToken: grant.refresh_token }, purpose) } catch (error) {
        // A refresh token the platform rejects (revoked by a newer authorization of the same account, expired, …) needs a new authorization.
        if (error instanceof IntegrationError && /invalid.*(token|grant|request)|expired|^401$/i.test(error.code)) {
          await client.query(`UPDATE ${table} SET status='reauthorize',updated_at=now() WHERE id=$1`, [id])
          await client.query('COMMIT')
          throw new IntegrationError('REAUTHORIZE', '1688 授权已失效（刷新令牌被平台拒绝，常见于同一账号在别处重新授权），请重新授权。', 409)
        }
        throw error
      }
      if (updated.aliId && String(updated.aliId) !== connection.ali_id) throw new IntegrationError('IDENTITY_MISMATCH', '刷新后的账号身份不一致，请重新授权。', 409)
      grant = { ...grant, ...updated }
      await client.query(`UPDATE ${table} SET token_ciphertext=$2,access_expires_at=$3,refresh_expires_at=$4,last_refreshed_at=now(),updated_at=now() WHERE id=$1`,
        [id, await encryptGrant(grant), new Date(Date.now() + Number(grant.expires_in) * 1000), parseRefreshExpiry(grant.refresh_token_timeout)])
      refreshed = true
    }
    await client.query('COMMIT')
    return { connection, grant }
  } catch (error) {
    refreshError = error
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
    if (refreshed || refreshAttempted) await recordOperation(tenantId, id, actorId, 'system.oauth2/getToken.refresh', started, refreshError, undefined, purpose)
  }
}

/** Optional connectivity check; saving a console token never calls this function. */
export async function testMember(id: string, tenantId: string, actorId: string, requestId?: string) {
  const started = Date.now()
  let tokenVersion:string|undefined,api='alibaba.account.basic',consoleToken=false
  try {
    const { grant,connection } = await connectionToken(id, tenantId, actorId)
    tokenVersion=connection.token_ciphertext
    consoleToken=connection.authorization_type==='console_token'
    api=consoleToken?'alibaba.product.list.get':'alibaba.account.basic'
    const credentials = appCredentials()
    const path = `param2/1/${consoleToken?'com.alibaba.product':'com.alibaba.account'}/${api}/${credentials.appKey}`
    const params:Record<string,string> = { access_token: grant.access_token, _aop_timestamp: String(Date.now()),...(consoleToken?{pageNo:'1',pageSize:'1'}:{}) }
    const response = await gateway(path, { ...params, _aop_signature: signApi(path, params, credentials.secret) })
    if(consoleToken){
      const result=(response.result||response) as Record<string,any>
      if(!Array.isArray(result.pageResult?.resultList))throw new IntegrationError('INVALID_RESPONSE','商品列表接口未返回可识别的数据，请稍后重试。')
      await db.query('UPDATE integration_1688_connections SET last_tested_at=now(),updated_at=now() WHERE id=$1 AND tenant_id=$2 AND token_ciphertext=$3',[id,tenantId,tokenVersion])
    }else{
      const result = (response.result || response) as Record<string, unknown>
      const first = Array.isArray(result.toReturn) ? result.toReturn[0] as Record<string, unknown> : result
      if (!first || !Object.keys(first).length) throw new IntegrationError('EMPTY_PROFILE', '接口未返回会员资料。')
      const name = typeof first.companyName === 'string' ? first.companyName : typeof first.sellerName === 'string' ? first.sellerName : null
      await db.query("UPDATE integration_1688_connections SET display_name=coalesce($3,display_name),member_capability='available',last_tested_at=now(),updated_at=now() WHERE id=$1 AND tenant_id=$2 AND token_ciphertext=$4", [id, tenantId, name,tokenVersion])
    }
    await recordOperation(tenantId, id, actorId, api, started, undefined, requestId)
    return { verified: true }
  } catch (error) {
    await markConsoleTokenRejected(id,tenantId,'product',error,tokenVersion)
    const permissionDenied = !consoleToken&&error instanceof IntegrationError && /permission|unauthor|accessdenied|^401$|^403$/i.test(error.code)
    await db.query("UPDATE integration_1688_connections SET member_capability=CASE WHEN $3 THEN 'unavailable' ELSE member_capability END,last_tested_at=now() WHERE id=$1 AND tenant_id=$2 AND token_ciphertext=$4", [id, tenantId, permissionDenied,tokenVersion])
    await recordOperation(tenantId, id, actorId, api, started, error, requestId)
    throw error
  }
}

export async function callProductApi(id: string, tenantId: string, actorId: string | null, name: string, input: Record<string, unknown>, requestId?: string) {
  const allowed = ['product.increment.editInfo','com.alibaba.cbu.offer.quality.advice.query','alibaba.product.delete','alibaba.product.list.get','alibaba.product.get','alibaba.category.searchByKeyword','alibaba.category.get','alibaba.new.product.getSchema','alibaba.new.product.getSubSchema','alibaba.new.product.add','alibaba.product.modifyStock','alibaba.photobank.album.getList','alibaba.photobank.album.getProfile','alibaba.photobank.album.add','alibaba.photobank.album.delete','alibaba.photobank.photo.getList','alibaba.photobank.photo.delete']
  if (!allowed.includes(name)) throw new IntegrationError('API_NOT_SUPPORTED', '该接口尚未接入。', 400)
  const started = Date.now()
  let tokenVersion:string|undefined
  try {
    const { grant,connection } = await connectionToken(id, tenantId, actorId)
    tokenVersion=connection.token_ciphertext
    const credentials = appCredentials()
    const path = `param2/1/com.alibaba.product/${name}/${credentials.appKey}`
    const params: Record<string, string> = { access_token: grant.access_token, _aop_timestamp: String(Date.now()) }
    for (const [key, value] of Object.entries(input)) if (value !== undefined && value !== null) {
      params[key] = typeof value === 'object' ? JSON.stringify(value) : String(value)
    }
    const result = await gateway(path, { ...params, _aop_signature: signApi(path, params, credentials.secret) })
    if(name==='alibaba.product.delete'&&result.isSuccess!==true){
      await recordOperation(tenantId,id,actorId,name,started,new IntegrationError(result.isSuccess===false?'DELETE_REJECTED':'DELETE_UNKNOWN','删除未成功确认'),requestId)
      return result
    }
    await recordOperation(tenantId, id, actorId, name, started, undefined, requestId)
    return result
  } catch (error) {
    await markConsoleTokenRejected(id,tenantId,'product',error,tokenVersion)
    await recordOperation(tenantId, id, actorId, name, started, error, requestId)
    throw error
  }
}

export function parseBusinessData(response: Record<string, unknown>) {
  const result = (response.result || response) as Record<string, unknown>
  const data = result.bizData
  if (typeof data === 'string') {
    try { return json.parse(data) as Record<string, unknown> } catch { throw new IntegrationError('INVALID_SCHEMA', '平台返回的商品规则无法解析。') }
  }
  if (data && typeof data === 'object') return data as Record<string, unknown>
  throw new IntegrationError('EMPTY_SCHEMA', '平台没有返回商品规则。')
}

/** Only explicit credential rejection changes authorization state; endpoint permission failures stay visible separately. */
export async function markConsoleTokenRejected(id:string,tenantId:string,purpose:AppPurpose,error:unknown,tokenVersion?:string){
  if(!tokenVersion||!(error instanceof IntegrationError)||!(error.gatewayFailure==='token'||/invalid.*(?:access_)?token|(?:access_)?token.*(?:expired|invalid)/i.test(error.code)))return
  const table=purpose==='performance'?'integration_1688_perf_connections':'integration_1688_connections'
  await db.query(`UPDATE ${table} SET status='reauthorize',updated_at=now() WHERE id=$1 AND tenant_id=$2 AND authorization_type='console_token' AND token_ciphertext=$3`,[id,tenantId,tokenVersion])
}
