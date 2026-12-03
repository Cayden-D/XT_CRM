import type { FastifyReply, FastifyRequest } from 'fastify'
import { db } from './db.js'
import type { AuthToken } from './types/fastify.js'

/**
 * Account state behind a token, cached briefly. A token stops working when its account is disabled or deleted, or
 * when it was issued before the account's session cut-off (password reset, role change).
 */
type Account = { active: boolean; revokedAt: number; platformAdmin: boolean; tenantId: string }
const accounts = new Map<string, { account: Account | null; at: number }>()
const CACHE_MS = 10_000
export const forgetAccount = (userId: string) => { accounts.delete(userId) }
async function accountOf(userId: string, fresh = false) {
  const cached = accounts.get(userId)
  if (!fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.account
  const row = (await db.query<{ status: string; deleted_at: Date | null; sessions_revoked_at: Date | null; is_platform_admin: boolean; tenant_id: string }>('SELECT status,deleted_at,sessions_revoked_at,is_platform_admin,tenant_id FROM users WHERE id=$1', [userId])).rows[0]
  const account = row ? { active: row.status === 'active' && !row.deleted_at, revokedAt: row.sessions_revoked_at ? row.sessions_revoked_at.getTime() : 0, platformAdmin: row.is_platform_admin, tenantId: row.tenant_id } : null
  accounts.set(userId, { account, at: Date.now() })
  return account
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  try {
    await request.jwtVerify()
    request.authUser = { ...request.user } as AuthToken
  } catch {
    return reply.code(401).send({ error: 'UNAUTHORIZED', message: '登录已失效，请重新登录。' })
  }
  const workspace = request.headers['x-workspace-id']
  // Recheck privileged access in the database so a removed global capability cannot survive in an old JWT.
  let account = /^[0-9a-f-]{36}$/i.test(request.authUser.sub) ? await accountOf(request.authUser.sub, Boolean(workspace || request.authUser.platformAdmin)) : null
  if (account?.platformAdmin && !workspace && !request.authUser.platformAdmin) account = await accountOf(request.authUser.sub, true)
  const issuedAt = Number((request.user as { iat?: number }).iat ?? 0) * 1000
  if (!account && request.authUser.platformAdmin) return reply.code(401).send({ error:'UNAUTHORIZED', message:'账号不存在，请重新登录。' })
  // iat has second precision: only tokens issued in a full second before the cut-off are known to predate it.
  if (account && (!account.active || issuedAt + 1000 <= account.revokedAt)) {
    return reply.code(401).send({ error: 'UNAUTHORIZED', message: account.active ? '账号信息已变更，请重新登录。' : '账号已停用，请联系管理员。' })
  }
  const global = Boolean(account?.active && account.platformAdmin && account.tenantId === request.authUser.tenantId)
  request.authUser.platformAdmin = global
  request.authUser.homeTenantId = request.authUser.tenantId
  if (global) {
    request.authUser.permissions = ['*']
    request.authUser.roles = [...new Set([...request.authUser.roles, 'platform_admin'])]
  }
  if (workspace !== undefined) {
    if (!global) return reply.code(403).send({ error: 'WORKSPACE_FORBIDDEN', message: '只有系统管理员可以切换工作区。' })
    if (typeof workspace !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(workspace)) return reply.code(400).send({ error: 'WORKSPACE_INVALID', message: '工作区参数不正确。' })
    const found = await db.query('SELECT id FROM tenants WHERE id=$1', [workspace])
    if (!found.rows.length) return reply.code(404).send({ error: 'WORKSPACE_NOT_FOUND', message: '工作区不存在，请重新选择。' })
    request.authUser.tenantId = workspace
  }
}

export function hasPermission(granted: string[], required: string) {
  if (granted.includes('*') || granted.includes(required)) return true
  return granted.includes(`${required.split(':')[0]}:*`)
}

export function requirePermission(permission: string) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    await requireAuth(request, reply)
    if (reply.sent) return
    if (!hasPermission(request.authUser.permissions, permission)) {
      return reply.code(403).send({ error: 'FORBIDDEN', message: '当前账号没有执行此操作的权限。' })
    }
  }
}
