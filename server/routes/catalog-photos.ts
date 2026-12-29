import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { z } from 'zod'
import { hasPermission, requireAuth, requirePermission } from '../auth.js'
import { db } from '../db.js'
import { IntegrationError } from '../integrations/1688.js'
import { catalogPhotoOwner, catalogPhotoRows, catalogPhotoView, MAX_CATALOG_PHOTOS } from '../integrations/catalog-photos.js'

const targetParams = z.object({ kind: z.enum(['product', 'listing']), id: z.string().uuid() })
const intent = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), imageId: z.string().uuid() }).strict(),
  z.object({ action: z.literal('cover'), photoId: z.string().uuid().nullable() }).strict(),
  z.object({ action: z.literal('remove'), photoId: z.string().uuid() }).strict(),
])

async function requirePhotoRead(request: FastifyRequest, reply: FastifyReply) {
  await requireAuth(request, reply)
  if (reply.sent) return
  const { permissions } = request.authUser
  if (!hasPermission(permissions, 'product:read') && !hasPermission(permissions, 'integration:read')) {
    return reply.code(403).send({ error: 'FORBIDDEN', message: '没有查看产品目录的权限。' })
  }
}

export async function catalogPhotoRoutes(app: FastifyInstance) {
  app.get('/catalog/photos/:kind/:id', { preHandler: requirePhotoRead }, async request => {
    const tenant = request.authUser.tenantId
    const owner = await catalogPhotoOwner(tenant, targetParams.parse(request.params))
    return { data: await catalogPhotoView(tenant, await catalogPhotoRows(tenant, owner)) }
  })
  app.patch('/catalog/photos/:kind/:id', { preHandler: requirePermission('product:update') }, async request => {
    const tenant = request.authUser.tenantId
    const target = targetParams.parse(request.params)
    const input = intent.parse(request.body)
    const client = await db.connect()
    let updated: Awaited<ReturnType<typeof catalogPhotoRows>>
    try {
      await client.query('BEGIN')
      // Linked listings and the local product share a catalogue, so their photo changes must run in order.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`catalog-photos:${tenant}`])
      const owner = await catalogPhotoOwner(tenant, target, client)
      const photos = await catalogPhotoRows(tenant, owner, client)
      if (input.action === 'add' && photos.some(photo => photo.image_id === input.imageId)) {
        await client.query('COMMIT')
        updated = photos
      } else {
        if (input.action === 'add') {
          if (photos.length >= MAX_CATALOG_PHOTOS) throw new IntegrationError('CATALOG_PHOTO_LIMIT', `每个商品最多保存 ${MAX_CATALOG_PHOTOS} 张实拍图。`, 409)
          const saved = await client.query(`INSERT INTO product_catalog_photos(tenant_id,product_id,listing_id,image_id,created_by)
            SELECT $1,$2,$3,id,$5 FROM product_library_images WHERE id=$4 AND tenant_id=$1 RETURNING id`,
          [tenant, owner.productId, owner.productId ? null : owner.listingId, input.imageId, request.authUser.sub])
          if (!saved.rowCount) throw new IntegrationError('IMAGE_INVALID', '实拍图不存在或不属于当前工作区。', 400)
        } else {
          if (input.photoId && !photos.some(photo => photo.id === input.photoId)) {
            throw new IntegrationError('NOT_FOUND', '这张实拍图不属于当前目录商品。', 404)
          }
          if (input.action === 'remove') {
            await client.query('DELETE FROM product_catalog_photos WHERE id=$1 AND tenant_id=$2', [input.photoId, tenant])
          } else {
            const previous = photos.filter(photo => photo.cover_set_at).map(photo => photo.id)
            if (previous.length) await client.query('UPDATE product_catalog_photos SET cover_set_at=NULL WHERE tenant_id=$1 AND id=ANY($2::uuid[])', [tenant, previous])
            if (input.photoId) await client.query('UPDATE product_catalog_photos SET cover_set_at=clock_timestamp() WHERE id=$1 AND tenant_id=$2', [input.photoId, tenant])
          }
        }
        await client.query(`INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [tenant, request.authUser.sub, `product.catalog.photo.${input.action}`, target.kind, target.id, JSON.stringify(input), request.id])
        updated = await catalogPhotoRows(tenant, owner, client)
        await client.query('COMMIT')
      }
    } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
    return { data: await catalogPhotoView(tenant, updated) }
  })
}
