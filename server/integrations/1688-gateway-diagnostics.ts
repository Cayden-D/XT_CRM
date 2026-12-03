/** Classify a gateway rejection without retaining a provider message that may echo credentials. */
export type GatewayFailure='signature'|'clock'|'app'|'api'|'permission'|'missing_token'|'token'|'quota'|'unknown'
export function gatewayFailure(code:unknown,data:Record<string,unknown>,secrets:string[]=[]):GatewayFailure{
 const nested=data.result&&typeof data.result==='object'&&!Array.isArray(data.result)?data.result as Record<string,unknown>:{}
 const text=[code,...[data,nested].flatMap(row=>['error_message','errorMessage','errorMsg','errMsg','message','exception','error_description','bizMsg'].map(key=>row[key]))].filter(v=>typeof v==='string'||typeof v==='number').join(' ')
 const diagnostic=secrets.filter(secret=>secret.length>=8).reduce((value,secret)=>value.replaceAll(secret,'[credential]'),text)
 if(code==='gw.APIACLDecline'||/appkey.*not allowed.*\bacl\b/i.test(diagnostic))return 'permission'
 if(/request\s+(?:is\s+)?expired|timestamp|时间戳|请求.*过期/i.test(diagnostic))return 'clock'
 if(/signature|签名/i.test(diagnostic))return 'signature'
 if(/invalid.*(?:app.?key|client.?id)|app\s*(?:key)?\s*(?:does not|not)\s*exist|appkey.*不存在/i.test(diagnostic))return 'app'
 if(/no\s*such\s*api|api\s+(?:does not|not)\s*exist|invalid_api|APIUnsupported|unsupport(?:ed)?\s*api|接口不存在/i.test(diagnostic))return 'api'
 if(/permission|access.?denied|app.*not.*authoriz|api.*not.*authoriz|权限|未订购/i.test(diagnostic))return 'permission'
 if(/need user authenticated|missing.*access.?token|未传.*token/i.test(diagnostic))return 'missing_token'
 if(/need user authorized|invalid.*(?:access_)?token|(?:access_)?token.*(?:expired|invalid)|授权.*(?:过期|失效)|令牌.*(?:失效|无效)/i.test(diagnostic))return 'token'
 if(/Qos|rate.?limit|quota|限流|调用额度/i.test(diagnostic))return 'quota'
 return 'unknown'
}
/** Error codes are public identifiers, never arbitrary provider text or echoed credential values. */
export function safeGatewayCode(value:unknown,secrets:string[]):string{
 const code=String(value)
 return /^[A-Za-z0-9_.-]{1,100}$/.test(code)&&!secrets.some(secret=>secret.length>=8&&code.includes(secret))?code:'PLATFORM_ERROR'
}
