import { request } from './api'
import type { ShopDetailAppend } from '../shared/shop-detail-append'
const base='/api/integrations/1688/detail-append'
export const getDetailAppendShops=()=>request<{data:ShopDetailAppend[]}>(base)
export const saveDetailAppend=(shop:ShopDetailAppend)=>request<{data:ShopDetailAppend}>(`${base}/${shop.id}`,{method:'PUT',body:JSON.stringify({revision:shop.revision,enabled:shop.enabled,images:shop.images.map(({id,name,enabled})=>({id,name,enabled}))})})
export const uploadDetailAppend=(id:string,revision:number,name:string,content:string)=>request<{data:ShopDetailAppend}>(`${base}/${id}/images`,{method:'POST',body:JSON.stringify({revision,name,content})})
