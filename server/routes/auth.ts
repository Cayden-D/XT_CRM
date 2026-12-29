import type { FastifyInstance } from 'fastify'
import bcrypt from 'bcryptjs'
import { z } from 'zod'
import { db } from '../db.js'
import { config } from '../config.js'
import { requireAuth } from '../auth.js'

const loginSchema = z.object({
  email: z.string().email().max(255).transform(value => value.toLowerCase()),
  password: z.string().min(8).max(128),
  tenant: z.string().trim().min(1).max(80).optional(),
})

type LoginUser = {
  id: string; tenant_id: string; email: string; password_hash: string | null
  display_name: string; status: string; role_codes: string[] | null; permissions: string[] | null; is_platform_admin: boolean
}

export async function authRoutes(app: FastifyInstance) {
  // The marketplace can open its registered entry with a code and no CRM-issued state.
  // This entry is navigation only. Login and shop authorization use the normal CRM flows.
  app.get('/1688/marketplace', { logLevel: 'warn' }, async (_request, reply) => {
    const landing = new URL('/#/home/overview', config.CORS_ORIGIN)
    return reply
      .header('Cache-Control', 'no-store')
      .header('Referrer-Policy', 'no-referrer')
      .redirect(landing.href)
  })

  app.post('/login', async (request, reply) => {
    const input = loginSchema.safeParse(request.body)
    if (!input.success) return reply.code(400).send({ error: 'VALIDATION_ERROR', details: input.error.flatten() })

    const result = await db.query<LoginUser>(`
      SELECT u.id, u.tenant_id, u.email::text, u.password_hash, u.display_name, u.status, u.is_platform_admin,
        array_remove(array_agg(DISTINCT r.code), NULL) AS role_codes,
        coalesce(jsonb_agg(DISTINCT p.permission) FILTER (WHERE p.permission IS NOT NULL), '[]') AS permissions
      FROM users u
      JOIN tenants t ON t.id = u.tenant_id
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
      LEFT JOIN LATERAL jsonb_array_elements_text(coalesce(r.permissions, '[]')) p(permission) ON true
      WHERE u.email = $1 AND (($2::text IS NULL AND u.is_platform_admin) OR t.slug=coalesce($2,'default')) AND u.deleted_at IS NULL
      GROUP BY u.id
      ORDER BY u.is_platform_admin DESC LIMIT 1
    `, [input.data.email, input.data.tenant ?? null])

    const user = result.rows[0]
    const valid = user?.password_hash && await bcrypt.compare(input.data.password, user.password_hash)
    if (!user || !valid || user.status !== 'active') {
      return reply.code(401).send({ error: 'INVALID_CREDENTIALS', message: '邮箱或密码不正确。' })
    }

    const token = await reply.jwtSign({ sub: user.id, tenantId: user.tenant_id, email: user.email,
      displayName: user.display_name, roles: user.role_codes ?? [], permissions: user.permissions ?? [], platformAdmin: user.is_platform_admin },
    { expiresIn: config.JWT_EXPIRES_IN })
    await db.query('UPDATE users SET last_login_at = now() WHERE id = $1', [user.id])
    return { token, user: { id: user.id, tenantId: user.tenant_id, homeTenantId: user.tenant_id, platformAdmin: user.is_platform_admin, email: user.email, displayName: user.display_name, roles: user.role_codes ?? [] } }
  })

  app.get('/me', { preHandler: requireAuth }, async request => ({ user: request.authUser }))

  app.get('/workspaces', { preHandler: requireAuth }, async (request, reply) => {
    if (!request.authUser.platformAdmin) return reply.code(403).send({ error: 'FORBIDDEN', message: '只有系统管理员可以查看全部工作区。' })
    reply.header('Cache-Control', 'no-store')
    return { data: (await db.query('SELECT id,name,slug,status FROM tenants ORDER BY created_at,id')).rows }
  })
  app.post('/workspace', { preHandler: requireAuth }, async (request, reply) => {
    if (!request.authUser.platformAdmin) return reply.code(403).send({ error: 'FORBIDDEN', message: '只有系统管理员可以切换工作区。' })
    const { tenantId } = z.object({ tenantId: z.string().uuid() }).strict().parse(request.body)
    const workspace = (await db.query('SELECT id,name,slug,status FROM tenants WHERE id=$1', [tenantId])).rows[0]
    if (!workspace) return reply.code(404).send({ error: 'NOT_FOUND', message: '工作区不存在，请重新选择。' })
    await db.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,before_data,after_data,request_id)VALUES($1,$2,'workspace.switch','tenant',$1,$3,$4,$5)",
      [tenantId, request.authUser.sub, JSON.stringify({tenantId:request.authUser.tenantId}), JSON.stringify({tenantId}), request.id])
    return { data: workspace }
  })
}
