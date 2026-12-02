import type { FastifyInstance,FastifyRequest } from 'fastify'
import { z } from 'zod'
import { requirePermission } from '../auth.js'
import { IntegrationError } from '../integrations/1688.js'
import { albumOverview,albumPhotos,createAlbum,deleteAlbum,deletePhoto,setDefaultAlbum,uploadAlbumPhoto } from '../integrations/album-manager.js'
const shop=z.object({id:z.string().uuid()})
const ids=shop.extend({albumId:z.string().regex(/^\d{1,20}$/)})
const paging={page:z.coerce.number().int().min(1).max(100000).default(1),pageSize:z.coerce.number().int().min(1).max(20).default(20)}
const type=z.enum(['CUSTOM','MY','OFF','AUDITING','NOPASS'])
const ctx=(r:FastifyRequest)=>({tenantId:r.authUser.tenantId,actorId:r.authUser.sub,requestId:r.id})
export async function albumManagerRoutes(app:FastifyInstance){
  app.setErrorHandler((e,r,reply)=>{
    if(e instanceof z.ZodError)return reply.code(400).send({error:'VALIDATION_ERROR',message:'相册参数不正确，请检查输入。'})
    if(e instanceof IntegrationError)return reply.code(e.statusCode).send({error:e.code,message:e.message})
    r.log.error(e);return reply.code(500).send({error:'ALBUM_MANAGER_ERROR',message:'相册操作失败，请稍后重试。'})
  })
  app.get('/connections/:id/album-manager',{preHandler:requirePermission('integration:read')},async r=>{
    const {id}=shop.parse(r.params),q=z.object({type:type.default('CUSTOM')}).parse(r.query)
    return {data:await albumOverview(ctx(r),id,q.type)}
  })
  app.get('/connections/:id/album-manager/:albumId/photos',{preHandler:requirePermission('integration:read')},async r=>{
    const {id,albumId}=ids.parse(r.params),q=z.object(paging).parse(r.query)
    return {data:await albumPhotos(ctx(r),id,albumId,q.page,q.pageSize)}
  })
  app.post('/connections/:id/album-manager',{preHandler:requirePermission('integration:publish')},async(r,reply)=>{
    const {id}=shop.parse(r.params),input=z.object({name:z.string().trim().min(1).max(30),description:z.string().trim().max(2000).default(''),confirmed:z.literal(true)}).strict().parse(r.body)
    return reply.code(201).send({data:await createAlbum(ctx(r),id,input.name,input.description)})
  })
  app.put('/connections/:id/album-manager/default',{preHandler:[requirePermission('integration:manage'),requirePermission('integration:publish')]},async r=>{
    const {id}=shop.parse(r.params),input=z.object({albumId:z.string().regex(/^\d{1,20}$/),confirmed:z.literal(true)}).strict().parse(r.body)
    await setDefaultAlbum(ctx(r),id,input.albumId);return {data:{albumId:input.albumId}}
  })
  app.delete('/connections/:id/album-manager/:albumId',{preHandler:[requirePermission('integration:manage'),requirePermission('integration:publish')]},async(r,reply)=>{
    const {id,albumId}=ids.parse(r.params);z.object({confirmed:z.literal(true)}).strict().parse(r.body)
    await deleteAlbum(ctx(r),id,albumId);return reply.code(204).send()
  })
  app.delete('/connections/:id/album-manager/:albumId/photos/:photoId',{preHandler:[requirePermission('integration:manage'),requirePermission('integration:publish')]},async(r,reply)=>{
    const {id,albumId,photoId}=ids.extend({photoId:z.string().regex(/^\d{1,20}$/)}).parse(r.params),input=z.object({...paging,confirmed:z.literal(true)}).strict().parse(r.body)
    await deletePhoto(ctx(r),id,albumId,photoId,input.page,input.pageSize);return reply.code(204).send()
  })
  app.post('/connections/:id/album-manager/:albumId/photos',{preHandler:requirePermission('integration:publish'),bodyLimit:11_500_000},async(r,reply)=>{
    const {id,albumId}=ids.parse(r.params),input=z.object({name:z.string().trim().min(1).max(30),content:z.string().max(11_200_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),type:type.default('CUSTOM'),confirmed:z.literal(true)}).strict().parse(r.body)
    return reply.code(201).send({data:await uploadAlbumPhoto(ctx(r),id,albumId,input.name,input.content,input.type)})
  })
}
