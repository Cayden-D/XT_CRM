import {request} from './api'
let loading:Promise<void>|null=null
type SdkWindow=Window&{__1688_OPEN_SDK_CONFIG?:{appKey:string;appName:string;spaType:string};__1688_OPEN_SDK?:{load:Function}}
/** The documented SDK needs only public application identity, never access tokens or the app secret. */
export function ensure1688Sdk(){
 if(loading)return loading
 loading=(async()=>{
  const {data}=await request<{data:{appKey:string;appName:string;configured:boolean}}>('/api/integrations/1688/sdk-config')
  if(!data.configured)throw Error('请管理员配置 ALI1688_APP_NAME，内容需与开放平台商品应用名称完全一致。')
  const target=window as SdkWindow
  if(target.__1688_OPEN_SDK&&target.__1688_OPEN_SDK_CONFIG?.appKey===data.appKey)return
  if(target.__1688_OPEN_SDK)throw Error('当前页面 SDK 所属应用已变化，请刷新页面后重试。')
  target.__1688_OPEN_SDK_CONFIG={appKey:data.appKey,appName:data.appName,spaType:'hash'}
  await new Promise<void>((resolve,reject)=>{
   const script=document.createElement('script'),timeout=setTimeout(()=>{script.remove();reject(Error('1688 JS SDK 加载超时，请检查网络后重试。'))},15000)
   script.src='https://o.alicdn.com/fuwu-assets/alife-open-sdk/index.js';script.async=true
   script.onload=()=>{clearTimeout(timeout);if(target.__1688_OPEN_SDK)resolve();else{script.remove();reject(Error('1688 JS SDK 未初始化，请刷新后重试。'))}}
   script.onerror=()=>{clearTimeout(timeout);script.remove();reject(Error('1688 JS SDK 加载失败，请检查网络后重试。'))}
   document.head.appendChild(script)
  })
 })().catch(error=>{loading=null;throw error})
 return loading
}
