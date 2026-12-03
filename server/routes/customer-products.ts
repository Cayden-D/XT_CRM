import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify'
import { z } from 'zod'
import { hasPermission, requirePermission } from '../auth.js'
import { db } from '../db.js'
import { IntegrationError } from '../integrations/1688.js'
import { bindHistoricalProduct, purchaseHistory } from '../integrations/customer-purchases.js'
const allowed=(r:FastifyRequest,p:string)=>hasPermission(r.authUser.permissions,p)
const canCatalog=(r:FastifyRequest)=>allowed(r,'product:read')||allowed(r,'integration:read')
const catalog=async(r:FastifyRequest,reply:FastifyReply)=>{if(!canCatalog(r))return reply.code(403).send({error:'FORBIDDEN',message:'没有查看产品目录的权限。'})}
const manage=async(r:FastifyRequest,reply:FastifyReply)=>{if(!allowed(r,'integration:manage')||!allowed(r,'product:read'))return reply.code(403).send({error:'FORBIDDEN',message:'关联产品需要店铺管理和产品查看权限。'})}
const id=z.string().uuid(),offer=z.string().regex(/^\d{1,30}$/)
const date=z.iso.date()
const query=z.object({status:z.enum(['paid','all','unpaid','closed','refunded']).default('paid'),search:z.string().trim().max(100).default(''),from:date.optional(),to:date.optional(),page:z.coerce.number().int().min(1).max(10000).default(1),pageSize:z.coerce.number().int().min(1).max(50).default(10)}).refine(q=>!q.from||!q.to||q.from<=q.to,'开始日期不能晚于结束日期')
export async function customerProductRoutes(app:FastifyInstance){
 app.addHook('preHandler',requirePermission('customer_ops:read'))
 app.setErrorHandler((e,r,reply)=>{
  if(e instanceof z.ZodError)return reply.code(400).send({error:'VALIDATION_ERROR',message:'筛选条件或关联参数不正确，请检查日期和输入。'})
  if(e instanceof IntegrationError)return reply.code(e.statusCode).send({error:e.code,message:e.message})
  r.log.error({name:e instanceof Error?e.name:'UnknownError'},'Customer purchase query failed');return reply.code(500).send({error:'PURCHASE_QUERY_ERROR',message:'购买记录暂时无法读取，请稍后重试。'})
 })
 app.get('/customers/:id/products',async r=>{
  const p=z.object({id}).parse(r.params)
  return purchaseHistory(r.authUser.tenantId,{kind:'customer',id:p.id},query.parse(r.query),'products',canCatalog(r))
 })
 app.get('/customers/:id/products/:offerId/orders',async r=>{
  const p=z.object({id,offerId:offer}).parse(r.params)
  return purchaseHistory(r.authUser.tenantId,{kind:'customer',id:p.id},query.parse(r.query),'orders',canCatalog(r),{offerId:p.offerId})
 })
 for(const kind of ['product','listing'] as const){
  const base=`/${kind==='product'?'products':'listings'}/:id/customers`
  app.get(base,{preHandler:catalog},async r=>{
   const p=z.object({id}).parse(r.params)
   return purchaseHistory(r.authUser.tenantId,{kind,id:p.id},query.parse(r.query),'customers',true)
  })
  app.get(`${base}/:buyerId/orders`,{preHandler:catalog},async r=>{
   const p=z.object({id,buyerId:id}).parse(r.params)
   return purchaseHistory(r.authUser.tenantId,{kind,id:p.id},query.parse(r.query),'orders',true,{buyerId:p.buyerId})
  })
 }
 app.get('/catalog-options',{preHandler:manage},async r=>{
  const q=z.object({search:z.string().trim().max(100).default('')}).parse(r.query)
  const rows=(await db.query("SELECT id,sku,name,catalog_type FROM products WHERE tenant_id=$1 AND deleted_at IS NULL AND status='active' AND ($2='' OR strpos(lower(name||' '||sku),lower($2))>0) ORDER BY name,id LIMIT 20",[r.authUser.tenantId,q.search])).rows
  return {data:rows}
 })
 app.put('/bindings/:connectionId/:offerId',{preHandler:manage},async r=>{
  const p=z.object({connectionId:id,offerId:offer}).parse(r.params)
  const body=z.object({productId:id.nullable(),revision:z.number().int().min(0),confirmed:z.literal(true)}).strict().parse(r.body)
  return {data:await bindHistoricalProduct(r.authUser.tenantId,r.authUser.sub,r.id,p.connectionId,p.offerId,body.productId,body.revision)}
 })
}
