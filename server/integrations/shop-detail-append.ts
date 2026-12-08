import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'
import { detailAppendHtml, stripDetailAppend, type ShopDetailAppend } from '../../shared/shop-detail-append.js'
type Json=Record<string,any>
export async function detailAppendShops(t:string,id?:string,client:PoolClient|typeof db=db):Promise<ShopDetailAppend[]>{
 const rows=(await client.query(`SELECT c.id,c.display_name,c.status,coalesce(s.enabled,false) enabled,coalesce(s.revision,0) revision,
 coalesce((SELECT jsonb_agg(jsonb_build_object('id',i.id,'name',i.name,'url',i.photo_url,'width',i.width,'height',i.height,'enabled',i.enabled) ORDER BY i.position,i.id) FROM shop_detail_append_images i WHERE i.connection_id=c.id),'[]'::jsonb) images
 FROM integration_1688_connections c LEFT JOIN shop_detail_append_settings s ON s.connection_id=c.id WHERE c.tenant_id=$1 AND ($2::uuid IS NULL OR c.id=$2) ORDER BY c.created_at,c.id`,[t,id??null])).rows
 if(id&&!rows.length)throw new IntegrationError('NOT_FOUND','店铺不存在。',404)
 return rows
}
export async function detailAppendShop(t:string,id:string,client:PoolClient|typeof db=db){return (await detailAppendShops(t,id,client))[0]}
/** Work on a request-local clone; products and collected/generated detail pictures keep their original content. */
export function appendDetailBody(body:Json,shop:ShopDetailAppend){
 const description=body.formValues?.description
 const images=shop.enabled?shop.images.filter(i=>i.enabled):[]
 if(!description||typeof description!=='object'||!Array.isArray(description.detailList)){
  if(images.length)throw new IntegrationError('DETAIL_APPEND_CONTENT','请先填写商品图文详情，再追加店铺模板。',400)
  return body
 }
 const first=description.detailList[0]
 if(!first){if(images.length)throw new IntegrationError('DETAIL_APPEND_CONTENT','请先填写商品图文详情。',400);return body}
 if(images.length&&first.contentUrl)throw new IntegrationError('DETAIL_APPEND_EXTERNAL','当前详情使用外链，请先转换为图文详情再追加模板。',400)
 const html=typeof first.content==='string'?first.content:''
 const content=detailAppendHtml(html,shop)
 if(content===html)return body
 return {...body,formValues:{...body.formValues,description:{...description,detailList:[{...first,content},...description.detailList.slice(1)]}}}
}
export function originalDetailBody(body:Json){
 const description=body.formValues?.description,first=description?.detailList?.[0]
 if(typeof first?.content!=='string')return body
 const content=stripDetailAppend(first.content)
 if(content===first.content)return body
 return {...body,formValues:{...body.formValues,description:{...description,detailList:[{...first,content},...description.detailList.slice(1)]}}}
}
