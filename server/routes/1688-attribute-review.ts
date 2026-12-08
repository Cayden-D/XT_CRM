import type {FastifyInstance,FastifyRequest} from 'fastify'
import {z} from 'zod'
import {db} from '../db.js'
import {config} from '../config.js'
import {requirePermission} from '../auth.js'
import {IntegrationError} from '../integrations/1688.js'
import {reviewColumns,reviewListing,scanAttributeReview,approveAttributeReview,verifyAttributeReview} from '../integrations/1688-attribute-review.js'
const identity=z.object({id:z.string().uuid()})
const ctx=(r:FastifyRequest)=>({tenantId:r.authUser.tenantId,actorId:r.authUser.sub,requestId:r.id})
export async function attributeReviewRoutes(app:FastifyInstance){
 const write=[requirePermission('integration:manage'),requirePermission('integration:publish')]
 app.get('/sdk-config',{preHandler:requirePermission('integration:read')},async(_r,reply)=>{reply.header('Cache-Control','private, no-store');return {data:{appKey:config.ALI1688_APP_KEY??'',appName:config.ALI1688_APP_NAME??'',configured:Boolean(config.ALI1688_APP_KEY&&config.ALI1688_APP_NAME)}}})
 app.get('/listings/:id/attribute-review',{preHandler:requirePermission('integration:read')},async(r,reply)=>{
  const {id}=identity.parse(r.params);await reviewListing(ctx(r),id);reply.header('Cache-Control','private, no-store')
  return {data:(await db.query(`SELECT ${reviewColumns} FROM integration_1688_attribute_reviews WHERE listing_id=$1 AND tenant_id=$2 ORDER BY created_at DESC,id DESC LIMIT 1`,[id,r.authUser.tenantId])).rows[0]??null}
 })
 app.post('/listings/:id/attribute-review',{preHandler:write},async r=>{
  const {id}=identity.parse(r.params),input=z.object({scene:z.enum(['cbu','industry','popular','processing'])}).strict().parse(r.body)
  return {data:await scanAttributeReview(ctx(r),id,input.scene)}
 })
 app.post('/attribute-reviews/:id/confirm',{preHandler:write},async r=>{
  const {id}=identity.parse(r.params),d=z.object({revision:z.number().int().positive(),names:z.array(z.string().min(1).max(100)).min(1).max(200),confirmed:z.literal(true),sdkReady:z.literal(true)}).strict().parse(r.body)
  if(!config.ALI1688_APP_KEY||!config.ALI1688_APP_NAME)throw new IntegrationError('SDK_NOT_CONFIGURED','请配置商品应用名称 ALI1688_APP_NAME，以完成平台 JS SDK 接入。',503)
  return {data:await approveAttributeReview(ctx(r),id,d.revision,d.names)}
 })
 app.post('/attribute-reviews/:id/verify',{preHandler:write},async r=>{
  const {id}=identity.parse(r.params),review=(await db.query('SELECT * FROM integration_1688_attribute_reviews WHERE id=$1 AND tenant_id=$2',[id,r.authUser.tenantId])).rows[0]
  if(!review)throw new IntegrationError('NOT_FOUND','补齐任务不存在。',404)
  if(!['unknown','applying'].includes(review.status))throw new IntegrationError('ATTRIBUTE_REVIEW_STATE','此任务无需核对，请刷新。',409)
  if(review.status==='applying'&&Date.now()-new Date(review.updated_at).getTime()<120_000)throw new IntegrationError('ATTRIBUTE_REVIEW_BUSY','任务仍在提交，请稍后再核对。',409)
  await verifyAttributeReview(ctx(r),review,await reviewListing(ctx(r),review.listing_id))
  return {data:(await db.query(`SELECT ${reviewColumns} FROM integration_1688_attribute_reviews WHERE id=$1 AND tenant_id=$2`,[id,r.authUser.tenantId])).rows[0]}
 })
}
