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
