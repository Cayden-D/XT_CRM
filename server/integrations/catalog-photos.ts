import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'
import { imageMap } from './product-library-images.js'

export const MAX_CATALOG_PHOTOS = 20
export type CatalogPhotoTarget = { kind: 'product' | 'listing'; id: string }
type Owner = { productId: string | null; listingId: string | null }
type Queryable = PoolClient | typeof db

const availableListing = (alias: string) => `${alias}.status<>'deleted' AND ${alias}.deletion_state NOT IN ('deleted','deleting')`
const refOf = (id: string) => `library-image:${id}` as const

// Photos uploaded before a listing was linked are visible alongside the linked product's photos.
function photoScope(tenant: string, productId: string, listingId: string) {
  return `ph.tenant_id=${tenant} AND (ph.product_id=${productId} OR ph.listing_id=${listingId}
    OR EXISTS(SELECT 1 FROM integration_1688_listings linked WHERE linked.id=ph.listing_id
      AND linked.tenant_id=${tenant} AND linked.product_id=${productId} AND ${availableListing('linked')}))`
}

export async function catalogPhotoOwner(tenant: string, target: CatalogPhotoTarget, client: Queryable = db): Promise<Owner> {
  if (target.kind === 'product') {
    const { rowCount } = await client.query('SELECT 1 FROM products WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL', [target.id, tenant])
    if (rowCount) return { productId: target.id, listingId: null }
  } else {
    const { rows: [row] } = await client.query<{ product_id: string | null }>(`SELECT p.id AS product_id
      FROM integration_1688_listings l LEFT JOIN products p ON p.id=l.product_id AND p.tenant_id=l.tenant_id AND p.deleted_at IS NULL
      WHERE l.id=$1 AND l.tenant_id=$2 AND ${availableListing('l')}`, [target.id, tenant])
    if (row) return { productId: row.product_id, listingId: target.id }
  }
  throw new IntegrationError('NOT_FOUND', '目录商品不存在。', 404)
}

export async function catalogPhotoRows(tenant: string, owner: Owner, client: Queryable = db) {
  return (await client.query<{ id: string; image_id: string; cover_set_at: Date | null }>(`SELECT ph.id,ph.image_id,ph.cover_set_at
    FROM product_catalog_photos ph WHERE ${photoScope('$1', '$2', '$3')}
    ORDER BY ph.cover_set_at DESC NULLS LAST,ph.created_at,ph.id`, [tenant, owner.productId, owner.listingId])).rows
}

export async function catalogPhotoView(tenant: string, rows: Awaited<ReturnType<typeof catalogPhotoRows>>) {
  const urls = await imageMap(rows.map(row => refOf(row.image_id)), tenant)
  const photos = rows.map(row => ({ id: row.id, url: urls.get(refOf(row.image_id)) ?? null }))
  const coverId = rows.find(row => row.cover_set_at)?.id ?? null
  return { photos, coverId, coverUrl: photos.find(photo => photo.id === coverId)?.url ?? null, limit: MAX_CATALOG_PHOTOS }
}

/** Fetch only the selected cover for each result on the current catalogue page. */
export async function catalogCoverUrls(tenant: string, targets: { key: string; product_id: string | null; listing_id: string | null }[]) {
  if (!targets.length) return new Map<string, string | null>()
  const { rows } = await db.query<{ key: string; image_id: string }>(`SELECT target.key,chosen.image_id
    FROM jsonb_to_recordset($2::jsonb) AS target(key text,product_id uuid,listing_id uuid)
    JOIN LATERAL (
      SELECT ph.image_id FROM product_catalog_photos ph WHERE ph.cover_set_at IS NOT NULL
        AND ${photoScope('$1', 'target.product_id', 'target.listing_id')}
      ORDER BY ph.cover_set_at DESC,ph.id LIMIT 1
    ) chosen ON true`, [tenant, JSON.stringify(targets)])
  const urls = await imageMap(rows.map(row => refOf(row.image_id)), tenant)
  return new Map(rows.map(row => [row.key, urls.get(refOf(row.image_id)) ?? null]))
}
