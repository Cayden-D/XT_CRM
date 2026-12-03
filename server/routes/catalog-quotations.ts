import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { db } from '../db.js'
import { requireAuth, hasPermission } from '../auth.js'
import { IntegrationError } from '../integrations/1688.js'
import { cleanQuoteHeader, loadQuoteSources, resolveQuotation } from '../integrations/catalog-quotation.js'
import { renderQuotationPdf, renderQuotationExcel } from '../integrations/catalog-quotation-render.js'
import { quoteHeaderSchema, quoteInputSchema } from '../../shared/catalog-quotation.js'

const read=async(r:FastifyRequest,reply:any)=>{await requireAuth(r,reply);if(!reply.sent&&!hasPermission(r.authUser.permissions,'product:read')&&!hasPermission(r.authUser.permissions,'integration:read'))return reply.code(403).send({message:'没有查看产品目录的权限。'})}
const write=async(r:FastifyRequest,reply:any)=>{await requireAuth(r,reply);if(!reply.sent&&!hasPermission(r.authUser.permissions,'product:update'))return reply.code(403).send({message:'没有管理报价抬头模板的权限。'})}
const idSchema=z.object({id:z.string().uuid()})
const templateSchema=z.object({name:z.string().trim().min(1).max(80),header:quoteHeaderSchema,isDefault:z.boolean(),revision:z.number().int().positive().optional()}).strict()
export async function catalogQuotationRoutes(app:FastifyInstance){
  app.setErrorHandler((e:any,r,reply)=>{
    if(e instanceof z.ZodError)return reply.code(400).send({error:'VALIDATION_ERROR',message:e.issues[0]?.code==='custom'?e.issues[0].message:'请检查公司名称、报价日期、数量与单价，最多支持 4 位小数。'})
    if(e instanceof IntegrationError)return reply.code(e.statusCode).send({error:e.code,message:e.message})
    r.log.error(e);return reply.code(e.statusCode&&e.statusCode<500?e.statusCode:500).send({message:'报价操作失败，请稍后重试。'})
  })
  app.get('/templates',{preHandler:read},async r=>({data:(await db.query('SELECT id,name,header,is_default,revision FROM catalog_quotation_templates WHERE tenant_id=$1 ORDER BY is_default DESC,created_at,id',[r.authUser.tenantId])).rows}))
  async function save(r:FastifyRequest,id?:string){
    const input=templateSchema.parse(r.body),header=await cleanQuoteHeader(input.header),t=r.authUser.tenantId,c=await db.connect()
    try{
      await c.query('BEGIN');await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[`quote-templates:${t}`])
      if(id){const current=(await c.query('SELECT revision FROM catalog_quotation_templates WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[id,t])).rows[0];if(!current)throw new IntegrationError('NOT_FOUND','模板不存在。',404);if(current.revision!==input.revision)throw new IntegrationError('TEMPLATE_CHANGED','模板已变更，请重新打开后保存。',409)}
      else if(Number((await c.query('SELECT count(*) FROM catalog_quotation_templates WHERE tenant_id=$1',[t])).rows[0].count)>=30)throw new IntegrationError('TEMPLATE_LIMIT','最多保存 30 个抬头模板。',400)
      if(input.isDefault)await c.query('UPDATE catalog_quotation_templates SET is_default=false,revision=revision+1,updated_at=now() WHERE tenant_id=$1 AND is_default AND id IS DISTINCT FROM $2::uuid',[t,id??null])
      const row=id?(await c.query('UPDATE catalog_quotation_templates SET name=$3,header=$4,is_default=$5,revision=revision+1,updated_by=$6,updated_at=now() WHERE id=$1 AND tenant_id=$2 RETURNING id,name,header,is_default,revision',[id,t,input.name,JSON.stringify(header),input.isDefault,r.authUser.sub])).rows[0]:(await c.query('INSERT INTO catalog_quotation_templates(tenant_id,name,header,is_default,created_by,updated_by)VALUES($1,$2,$3,$4,$5,$5)RETURNING id,name,header,is_default,revision',[t,input.name,JSON.stringify(header),input.isDefault,r.authUser.sub])).rows[0]
      await c.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'catalog.quotation.template.save','quotation_template',$3,$4,$5)",[t,r.authUser.sub,row.id,JSON.stringify({name:row.name,revision:row.revision,isDefault:row.is_default}),r.id])
      await c.query('COMMIT');return {data:row}
    }catch(e){await c.query('ROLLBACK');throw e}finally{c.release()}
  }
  app.post('/templates',{preHandler:write,bodyLimit:3_500_000},async(r,reply)=>reply.code(201).send(await save(r)))
  app.put('/templates/:id',{preHandler:write,bodyLimit:3_500_000},async r=>save(r,idSchema.parse(r.params).id))
  app.delete('/templates/:id',{preHandler:write},async(r,reply)=>{
    const {id}=idSchema.parse(r.params),revision=z.coerce.number().int().positive().parse((r.query as any).revision)
    const result=await db.query(`WITH removed AS (DELETE FROM catalog_quotation_templates WHERE id=$1 AND tenant_id=$2 AND revision=$3 RETURNING id,name) INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,before_data,request_id) SELECT $2,$4,'catalog.quotation.template.delete','quotation_template',id,jsonb_build_object('name',name),$5 FROM removed RETURNING entity_id`,[id,r.authUser.tenantId,revision,r.authUser.sub,r.id])
    if(!result.rowCount)throw new IntegrationError('TEMPLATE_CHANGED','模板已变更或不存在，请刷新模板列表。',409)
    return reply.code(204).send()
  })
  app.post('/sources',{preHandler:read},async r=>{const input=z.object({selections:z.array(z.object({kind:z.enum(['product','listing']),id:z.string().uuid()}).strict()).min(1).max(100)}).strict().parse(r.body);return {data:await loadQuoteSources(r.authUser.tenantId,input.selections)}})
  app.post('/export/:format',{preHandler:read,bodyLimit:4_000_000},async(r,reply)=>{
    const {format}=z.object({format:z.enum(['pdf','xlsx'])}).parse(r.params),q=await resolveQuotation(r.authUser.tenantId,quoteInputSchema.parse(r.body))
    const file=format==='pdf'?await renderQuotationPdf(q):await renderQuotationExcel(q)
    await db.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,after_data,request_id)VALUES($1,$2,'catalog.quotation.export','catalog_quotation',$3,$4)",[r.authUser.tenantId,r.authUser.sub,JSON.stringify({format,lines:q.lines.length,currency:q.currency,total:q.total}),r.id])
    reply.header('Cache-Control','no-store').header('Content-Disposition',`attachment; filename="quotation.${format}"; filename*=UTF-8''${encodeURIComponent(`报价单-${q.number.replace(/[\\/:*?"<>|\r\n]/g,'_')}.${format}`)}`).type(format==='pdf'?'application/pdf':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    return reply.send(file)
  })
}
