import { appCredentials, gateway, IntegrationError, signApi, type Grant } from './1688.js'

type Json=Record<string,unknown>
function unwrap(value:Json):Json{
  const result=value.result&&typeof value.result==='object'&&!Array.isArray(value.result)?value.result as Json:value
  if(Array.isArray(result.toReturn)){
    if(result.toReturn.length!==1)throw new IntegrationError('TOKEN_IDENTITY_MISSING','Token 未返回唯一的账号身份，无法建立授权。',400)
    return result.toReturn[0] as Json
  }
  return result.toReturn&&typeof result.toReturn==='object'?result.toReturn as Json:result
}
/** Only signed read-only account APIs are used. A console access token never goes to the OAuth refresh endpoint. */
export async function verifyConsoleToken(token:string){
  const credentials=appCredentials('product')
  const read=async(name:string)=>{
    const path=`param2/1/com.alibaba.account/${name}/${credentials.appKey}`
    const params={access_token:token,_aop_timestamp:String(Date.now())}
    return unwrap(await gateway(path,{...params,_aop_signature:signApi(path,params,credentials.secret)}))
  }
  const profile=await read('alibaba.account.basic')
  const rawId=profile.userId??profile.aliId
  const aliId=typeof rawId==='string'?rawId.trim():typeof rawId==='number'&&Number.isSafeInteger(rawId)?String(rawId):''
  if(!/^\d{1,30}$/.test(aliId))throw new IntegrationError('TOKEN_IDENTITY_MISSING','Token 未返回可核实的账号 ID，无法建立授权。',400)
  const login=typeof profile.loginId==='string'?profile.loginId:typeof profile.resource_owner==='string'?profile.resource_owner:undefined
  const name=typeof profile.companyName==='string'?profile.companyName:typeof profile.sellerName==='string'?profile.sellerName:login??aliId
  const grant:Grant={access_token:token,expires_in:0,aliId,resource_owner:login,memberId:typeof profile.memberId==='string'?profile.memberId:undefined}
  return {grant,name:name.slice(0,200)}
}

/** Safe, actionable errors: authorization, business API permission and local persistence are different stages. */
export function consoleTokenFailure(error:unknown,phase:'verify'|'save'){
  if(!(error instanceof IntegrationError)){
    const code=error&&typeof error==='object'&&'code' in error?String(error.code):''
    if(['42703','42P01'].includes(code))return new IntegrationError('TOKEN_DATABASE_NOT_READY','服务器数据库结构尚未升级，请先执行迁移 075 及其他待执行迁移，再重启 API。',503)
    return new IntegrationError(phase==='save'?'TOKEN_SAVE_FAILED':'TOKEN_AUTH_UNAVAILABLE',phase==='save'?'账号验证后保存授权失败，请联系管理员核对数据库和令牌加密配置。':'Token 验证暂不可用，请稍后重试。',503)
  }
  const safe=new Set(['NOT_CONFIGURED','KEY_MISSING','KEY_INVALID','ALREADY_BOUND','NOT_FOUND','TOKEN_IDENTITY_MISSING','TOKEN_IDENTITY_MISMATCH','NETWORK_ERROR','INVALID_RESPONSE'])
  if(safe.has(error.code))return error
  if(phase==='save')return new IntegrationError('TOKEN_SAVE_FAILED','账号验证后保存授权失败，请联系管理员核对数据库和令牌加密配置。',503)
  const failure=error.gatewayFailure
  const hints={signature:['TOKEN_SIGNATURE_INVALID','平台签名校验失败，请核对服务器商品应用 AppKey/AppSecret 是否成对，并重启 API 后再试。',400],
    clock:['TOKEN_REQUEST_EXPIRED','平台拒绝请求时间戳，请检查服务器时间同步后再试。',400],
    app:['TOKEN_APP_INVALID','平台未识别商品应用，请核对服务器商品应用 AppKey 及其配置。',400],
    api:['TOKEN_VERIFICATION_API_UNAVAILABLE','账号验证接口 alibaba.account.basic 不可用，请核对该接口是否在当前商品应用可调用范围。',400],
    permission:['TOKEN_ACCOUNT_PERMISSION_DENIED','平台拒绝调用账号验证接口 alibaba.account.basic，请核对当前应用及账号的接口权限。此错误不能直接说明控制台 Token 无效。',403],
    missing_token:['TOKEN_NOT_RECOGNIZED','平台未识别用户授权，请确认控制台用户已确认授权，并使用该商品应用的“已授权token”。',400],
    token:['TOKEN_REJECTED','平台拒绝此访问令牌，请确认控制台用户已确认授权，Token 属于服务器配置的商品应用且仍有效。',400],
    quota:['TOKEN_VERIFICATION_RATE_LIMIT','账号验证触发平台限流或调用额度限制，请稍后重试。',429]} as const
  const known=hints[failure as keyof typeof hints]
  if(known)return new IntegrationError(known[0],`${known[1]}（平台代码：${error.code}）`,known[2])
  return new IntegrationError('TOKEN_PLATFORM_REJECTED',`平台拒绝账号验证（平台代码：${error.code}）。请根据诊断编号核对接口权限、应用配置和控制台授权状态。`,400)
}
