import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { db } from '../db.js'
import { requirePermission } from '../auth.js'
import { verifyConsoleToken } from '../integrations/1688-console-token.js'
import { IntegrationError, recordOperation, saveConnection, publicConnectionColumns, publicPerfConnectionColumns, type AppPurpose } from '../integrations/1688.js'

const input=z.object({token:z.string().trim().min(16).max(2048).regex(/^[A-Za-z0-9_.~-]+$/),connectionId:z.string().uuid().optional()}).strict()
const safeErrors=new Set(['NOT_CONFIGURED','KEY_MISSING','KEY_INVALID','ALREADY_BOUND','NOT_FOUND','TOKEN_IDENTITY_MISSING','TOKEN_IDENTITY_MISMATCH','SUB_ACCOUNT_GRANT','NETWORK_ERROR','INVALID_RESPONSE'])
export async function tokenAuthorizationRoutes(app:FastifyInstance,purpose:AppPurpose){
  await app.register(async route=>{
    // Never forward parsing details, provider echoes, or credential-bearing request bodies into errors/logs.
    route.setErrorHandler((error,_request,reply)=>{const code=(error as {statusCode?:number}|null)?.statusCode;const status=typeof code==='number'&&code<500?code:500;return reply.code(status).send({error:status<500?'TOKEN_INPUT_INVALID':'TOKEN_AUTH_UNAVAILABLE',message:status<500?'Token 请求格式不正确，请重新填写。':'Token 授权暂不可用，请稍后重试。'})})
    route.post('/authorizations/token',{preHandler:requirePermission(purpose==='performance'?'performance:manage':'integration:manage'),bodyLimit:8192},async(request,reply)=>{
      const parsed=input.safeParse(request.body)
      if(!parsed.success)return reply.code(400).send({error:'TOKEN_INPUT_INVALID',message:'请填写控制台的“已授权token”，不要填写授权链接、应用密钥或 refresh_token。'})
      const tenant=request.authUser.tenantId,actor=request.authUser.sub,started=Date.now()
      const table=purpose==='performance'?'integration_1688_perf_connections':'integration_1688_connections'
      try{
        const existing=parsed.data.connectionId?(await db.query(`SELECT ali_id FROM ${table} WHERE id=$1 AND tenant_id=$2`,[parsed.data.connectionId,tenant])).rows[0]:null
        if(parsed.data.connectionId&&!existing)throw new IntegrationError('NOT_FOUND','店铺连接不存在。',404)
        const verified=await verifyConsoleToken(parsed.data.token,purpose)
        if(existing&&existing.ali_id!==String(verified.grant.aliId))throw new IntegrationError('TOKEN_IDENTITY_MISMATCH','Token 所属账号与要更新的店铺不一致，请核对后重新填写。',409)
        const row=await saveConnection(tenant,actor,verified.grant,Date.now(),purpose,'console_token')
        await db.query(`UPDATE ${table} SET display_name=$3,member_capability='available',last_tested_at=now()${purpose==='performance'?',account_role=$4,main_login_id=$5,sub_account_count=$6':''} WHERE id=$1 AND tenant_id=$2`,purpose==='performance'?[row.id,tenant,verified.name,verified.role,verified.mainLogin,verified.subCount]:[row.id,tenant,verified.name])
        await db.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'1688.console_token.authorize',$3,$4,$5,$6)",[tenant,actor,purpose==='performance'?'1688_perf_connection':'1688_connection',row.id,JSON.stringify({purpose,authorizationType:'console_token',aliId:verified.grant.aliId}),request.id])
        await recordOperation(tenant,row.id,actor,'console_token.authorize',started,undefined,request.id,purpose)
        const saved=(await db.query(`SELECT ${purpose==='performance'?publicPerfConnectionColumns:publicConnectionColumns} FROM ${table} WHERE id=$1 AND tenant_id=$2`,[row.id,tenant])).rows[0]
        return reply.code(201).send({data:saved})
      }catch(error){
        const safe=error instanceof IntegrationError&&safeErrors.has(error.code)?error:new IntegrationError('TOKEN_AUTH_FAILED','Token 验证失败，请确认用户已确认授权、Token 属于当前应用且账号接口权限已开通。',400)
        await recordOperation(tenant,null,actor,'console_token.authorize',started,safe,request.id,purpose)
        return reply.code(safe.statusCode).send({error:safe.code,message:safe.message})
      }
    })
  })
}
