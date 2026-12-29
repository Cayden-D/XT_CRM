import type { FastifyInstance } from 'fastify'
import { z } from 'zod'
import { requirePermission } from '../auth.js'
import { db } from '../db.js'
import { IntegrationError } from '../integrations/1688.js'
import { cancelListingSync, DEFAULT_SYNC_TIME, enqueueListingSync } from '../integrations/1688-listing-sync.js'

export async function listingSyncRoutes(app: FastifyInstance) {
  const manage = requirePermission('integration:manage')
  app.get('/listing-sync', { preHandler: manage }, async request => {
    const tenantId = request.authUser.tenantId
    const [settings, jobs] = await Promise.all([
      db.query<{ enabled: boolean; time: string }>("SELECT enabled,to_char(run_at - time '00:00','HH24:MI') AS time FROM integration_1688_listing_sync_settings WHERE tenant_id=$1", [tenantId]),
      db.query(`SELECT j.connection_id,j.run_id,j.mode,j.status,j.trigger,j.read_count,j.total,j.queued_at,
        j.finished_at,j.message,c.display_name FROM integration_1688_listing_sync_jobs j
        JOIN integration_1688_connections c ON c.id=j.connection_id WHERE c.tenant_id=$1 ORDER BY c.display_name,c.id`, [tenantId]),
    ])
    return { settings: settings.rows[0] ?? { enabled: true, time: DEFAULT_SYNC_TIME }, jobs: jobs.rows }
  })
  app.put('/listing-sync/settings', { preHandler: manage }, async request => {
    const settings = z.object({ enabled: z.boolean(), time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/) }).strict().parse(request.body)
    await db.query(`INSERT INTO integration_1688_listing_sync_settings(tenant_id,enabled,run_at,updated_by)
      VALUES($1,$2,$3,$4) ON CONFLICT(tenant_id) DO UPDATE SET enabled=excluded.enabled,run_at=excluded.run_at,
        updated_by=excluded.updated_by,updated_at=now()`, [request.authUser.tenantId, settings.enabled, settings.time, request.authUser.sub])
    return { data: settings }
  })
  app.post('/listing-sync/jobs', { preHandler: manage }, async (request, reply) => {
    const input = z.object({ connectionId: z.string().uuid().nullable().default(null), mode: z.enum(['incremental','full']).default('incremental') }).strict().parse(request.body)
    const tenantId = request.authUser.tenantId
    const queued = await enqueueListingSync(tenantId, request.authUser.sub, input.connectionId, input.mode)
    if (!queued) {
      const available = await db.query("SELECT 1 FROM integration_1688_connections WHERE tenant_id=$1 AND ($2::uuid IS NULL OR id=$2) AND status='connected' LIMIT 1", [tenantId, input.connectionId])
      if (!available.rowCount) throw new IntegrationError('SYNC_SHOP_UNAVAILABLE', '没有可同步的已连接店铺。', 404)
    }
    return reply.code(202).send({ data: { queued } })
  })
  app.post('/listing-sync/jobs/:id/cancel', { preHandler: manage }, async request => {
    const { id } = z.object({ id: z.string().uuid() }).parse(request.params)
    const result = await cancelListingSync(request.authUser.tenantId, id)
    if (!result.rowCount) throw new IntegrationError('SYNC_NOT_ACTIVE', '同步已结束或任务不存在，请刷新。', 409)
    return { data: { cancelled: true } }
  })
}
