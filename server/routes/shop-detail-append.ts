import type { FastifyInstance, FastifyRequest } from 'fastify'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { z } from 'zod'
import { db } from '../db.js'
import { requirePermission } from '../auth.js'
import { IntegrationError } from '../integrations/1688.js'
import { detailAppendShops, detailAppendShop } from '../integrations/shop-detail-append.js'
import { uploadShopTemplatePhoto } from '../integrations/image-album.js'
const path=z.object({id:z.string().uuid()}),revision=z.number().int().nonnegative()
const stale=()=>new IntegrationError('DETAIL_APPEND_CHANGED','此店铺的详情模板已变更，请刷新后重试。',409)
async function mutate(r:FastifyRequest,id:string,expected:number,operation:string,change:(c:any,current:Awaited<ReturnType<typeof detailAppendShop>>)=>Promise<boolean>){
 const c=await db.connect(),t=r.authUser.tenantId
 try{
  await c.query('BEGIN')
  if(!(await c.query('SELECT id FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[id,t])).rowCount)throw new IntegrationError('NOT_FOUND','店铺不存在。',404)
  const current=await detailAppendShop(t,id,c)
  if(current.revision!==expected)throw stale()
  const enabled=await change(c,current)
  await c.query(`INSERT INTO shop_detail_append_settings(connection_id,enabled,updated_by)VALUES($1,$2,$3) ON CONFLICT(connection_id) DO UPDATE SET enabled=excluded.enabled,revision=shop_detail_append_settings.revision+1,updated_by=excluded.updated_by,updated_at=now()`,[id,enabled,r.authUser.sub])
  await c.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'shop.detail_append.update','1688_connection',$3,$4,$5)",[t,r.authUser.sub,id,JSON.stringify({operation,enabled,revision:expected+1}),r.id])
  const data=await detailAppendShop(t,id,c);await c.query('COMMIT');return {data}
 }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
}
async function prepare(content:string){
 const input=Buffer.from(content,'base64')
 if(!input.length||input.length>8*1024*1024)throw new IntegrationError('DETAIL_APPEND_SIZE','单张图片最大 8 MB。',400)
 const meta=await sharp(input,{limitInputPixels:50_000_000}).metadata().catch(()=>null)
 if(!meta?.width||!meta.height||!['png','jpeg','webp'].includes(meta.format??'')||(meta.pages??1)>1)throw new IntegrationError('DETAIL_APPEND_FORMAT','请上传静态 PNG、JPG 或 WebP 图片。',400)
 if(meta.width<300||meta.height<100)throw new IntegrationError('DETAIL_APPEND_SIZE','图片宽度至少 300 像素，高度至少 100 像素。',400)
 for(const quality of [90,80,70,60]){
  const result=await sharp(input,{limitInputPixels:50_000_000}).rotate().resize({width:1500,height:30000,fit:'inside',withoutEnlargement:true}).flatten({background:'#fff'}).jpeg({quality,mozjpeg:true}).toBuffer({resolveWithObject:true})
  if(result.data.length<=2*1024*1024)return result
 }
 throw new IntegrationError('DETAIL_APPEND_SIZE','图片压缩后仍超过相册 2 MB 限制，请缩小后上传。',400)
}
export async function shopDetailAppendRoutes(app:FastifyInstance){
 const read=requirePermission('integration:read'),write=[requirePermission('integration:manage'),requirePermission('integration:publish')]
 app.get('/detail-append',{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');return {data:await detailAppendShops(r.authUser.tenantId)}})
 app.get('/detail-append/:id',{preHandler:read},async(r,reply)=>{reply.header('Cache-Control','private, no-store');return {data:await detailAppendShop(r.authUser.tenantId,path.parse(r.params).id)}})
 app.put('/detail-append/:id',{preHandler:write},async r=>{
  const {id}=path.parse(r.params),d=z.object({revision,enabled:z.boolean(),images:z.array(z.object({id:z.string().uuid(),name:z.string().trim().min(1).max(80),enabled:z.boolean()}).strict()).max(20)}).strict().parse(r.body)
  return mutate(r,id,d.revision,'save',async(c,current)=>{
   if(new Set(d.images.map(i=>i.id)).size!==d.images.length||d.images.some(i=>!current.images.some(s=>s.id===i.id)))throw new IntegrationError('DETAIL_APPEND_IMAGE','图片不存在或不属于此店铺。',400)
   if(d.enabled&&!d.images.some(i=>i.enabled))throw new IntegrationError('DETAIL_APPEND_EMPTY','启用时请至少选择一张追加图片。',400)
   await c.query('DELETE FROM shop_detail_append_images WHERE connection_id=$1 AND NOT(id=ANY($2::uuid[]))',[id,d.images.map(i=>i.id)])
   await c.query('UPDATE shop_detail_append_images SET position=position+1000 WHERE connection_id=$1',[id])
   for(const [position,image] of d.images.entries())await c.query('UPDATE shop_detail_append_images SET position=$3,name=$4,enabled=$5 WHERE connection_id=$1 AND id=$2',[id,image.id,position,image.name,image.enabled])
   return d.enabled
  })
 })
 app.post('/detail-append/:id/images',{preHandler:write,bodyLimit:12_000_000},async(r,reply)=>{
  const {id}=path.parse(r.params),d=z.object({revision,name:z.string().trim().min(1).max(80),content:z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(11_500_000)}).strict().parse(r.body)
  const current=await detailAppendShop(r.authUser.tenantId,id)
  if(current.revision!==d.revision)throw stale()
  if(current.status!=='connected')throw new IntegrationError('CONNECTION_INACTIVE','请先连接此店铺再上传图片。',409)
  if(current.images.length>=20)throw new IntegrationError('DETAIL_APPEND_LIMIT','每个店铺最多配置 20 张追加图片。',400)
  const image=await prepare(d.content),assetId=randomUUID(),ctx={tenantId:r.authUser.tenantId,actorId:r.authUser.sub,requestId:r.id}
  const url=await uploadShopTemplatePhoto(ctx,id,`detail-${assetId.slice(0,8)}.jpg`,image.data)
  const saved=await mutate(r,id,d.revision,'upload',async(c,shop)=>{
   if(shop.images.length>=20)throw new IntegrationError('DETAIL_APPEND_LIMIT','每店最多 20 张追加图片。',400)
   await c.query('INSERT INTO shop_detail_append_images(id,connection_id,name,photo_url,width,height,position,created_by)VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[assetId,id,d.name,url,image.info.width,image.info.height,shop.images.length,r.authUser.sub])
   return shop.enabled
  })
  return reply.code(201).send(saved)
 })
}
