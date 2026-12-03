import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requirePermission } from '../auth.js'
import { consoleTokenFailure, saveConsoleToken } from '../integrations/1688-console-token.js'
import { recordOperation } from '../integrations/1688.js'

const input=z.object({token:z.string().trim().min(16).max(2048).regex(/^[A-Za-z0-9_.~-]+$/),connectionId:z.string().uuid().optional(),name:z.string().trim().min(1).max(100).optional()}).strict()
export async function tokenAuthorizationRoutes(app:FastifyInstance){
  await app.register(async route=>{
    // Never forward parsing details, provider echoes, or credential-bearing request bodies into errors/logs.
    route.setErrorHandler((error,_request,reply)=>{const code=(error as {statusCode?:number}|null)?.statusCode;const status=typeof code==='number'&&code<500?code:500;return reply.code(status).send({error:status<500?'TOKEN_INPUT_INVALID':'TOKEN_AUTH_UNAVAILABLE',message:status<500?'Token 请求格式不正确，请重新填写。':'Token 保存暂不可用，请稍后重试。'})})
    route.post('/authorizations/token',{preHandler:requirePermission('integration:manage'),bodyLimit:8192},async(request,reply)=>{
      const parsed=input.safeParse(request.body)
      if(!parsed.success)return reply.code(400).send({error:'TOKEN_INPUT_INVALID',message:'请填写控制台的“已授权token”，不要填写授权链接、应用密钥或 refresh_token。'})
      const tenant=request.authUser.tenantId,actor=request.authUser.sub,started=Date.now()
      try{
        const saved=await saveConsoleToken(tenant,actor,parsed.data,request.id)
        return reply.code(201).send({data:saved})
      }catch(error){
        const safe=consoleTokenFailure(error)
        // A missing migration or database outage must not overwrite the actionable error with a logging failure.
        await recordOperation(tenant,null,actor,'console_token.save',started,safe,request.id,'product').catch(()=>{})
        return reply.code(safe.statusCode).send({error:safe.code,message:safe.message,details:{requestId:request.id,stage:'save',code:safe.code}})
      }
    })
  })
}
