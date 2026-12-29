import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { callProductApi, IntegrationError } from './1688.js'

type Json = Record<string, any>
export const LISTING_PAGE_SIZE = 20
const SYNC_OVERLAP_MS = 10 * 60_000

/** 1688 date parameter format, Beijing time: 20180717174002000+0800. */
export const platformTime = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3_600_000).toISOString().replace(/[-:T.Z]/g, '').slice(0, 17) + '+0800'

export type ListingSyncMode = 'full' | 'incremental'
export type ListingSyncWindow = { from: string | null; to: string }

export function listingSyncWindow(mode: ListingSyncMode, watermark: Date | null): ListingSyncWindow {
  const from = mode === 'incremental' && watermark ? new Date(+watermark - SYNC_OVERLAP_MS).toISOString() : null
  return { from, to: new Date().toISOString() }
}

export async function fetchListingSyncPage(ctx: { connectionId: string; tenantId: string; actorId: string | null; requestId: string }, pageNo: number, window: ListingSyncWindow) {
  const response = await callProductApi(ctx.connectionId, ctx.tenantId, ctx.actorId, 'alibaba.product.list.get', {
    pageNo, pageSize: LISTING_PAGE_SIZE, orderByCondition: 'ID', orderByType: 'ASC', needDetail: true,
    ...(window.from ? { startModifyTime: platformTime(window.from), endModifyTime: platformTime(window.to) } : {}),
  }, ctx.requestId)
  const page = (response.result as Json)?.pageResult as Json | undefined
  const rawTotal = page?.totalRecords
  const total = typeof rawTotal === 'number' || (typeof rawTotal === 'string' && /^\d+$/.test(rawTotal)) ? Number(rawTotal) : NaN
  if (!Array.isArray(page?.resultList) || page.resultList.length > LISTING_PAGE_SIZE || !Number.isInteger(total) || total < 0 || total > 2_147_483_647) {
    throw new IntegrationError('INVALID_LIST', '平台商品列表格式不正确。')
  }
  return { items: page.resultList as Json[], total }
}

export async function recordListingSyncComplete(client: PoolClient, tenantId: string, connectionId: string, window: ListingSyncWindow) {
  await client.query(`UPDATE integration_1688_connections SET listings_synced_through=GREATEST(listings_synced_through,$3::timestamptz),
    listings_full_synced_at=CASE WHEN $4 THEN now() ELSE listings_full_synced_at END,updated_at=now() WHERE id=$1 AND tenant_id=$2`,
  [connectionId, tenantId, window.to, !window.from])
}

export async function saveListing(tenantId: string, connectionId: string, info: Json, productId?: string, client: PoolClient | typeof db = db) {
  const offerId = String(info.productID || info.itemId || '')
  if (!/^\d+$/.test(offerId)) throw new IntegrationError('INVALID_PRODUCT', '平台商品缺少有效 ID。')
  const image = info.image?.images?.[0] || null
  const saved = await client.query(`INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,product_id,title,status,image_url,snapshot) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT(connection_id,offer_id) DO UPDATE SET product_id=coalesce(excluded.product_id,integration_1688_listings.product_id),title=excluded.title,status=excluded.status,image_url=excluded.image_url,snapshot=excluded.snapshot,synced_at=now(),binding_revision=integration_1688_listings.binding_revision+CASE WHEN excluded.product_id IS NOT NULL AND integration_1688_listings.product_id IS DISTINCT FROM excluded.product_id THEN 1 ELSE 0 END,sku_bindings=CASE WHEN excluded.product_id IS NOT NULL AND integration_1688_listings.product_id IS DISTINCT FROM excluded.product_id THEN '[]'::jsonb ELSE integration_1688_listings.sku_bindings END
    WHERE excluded.product_id IS NULL OR integration_1688_listings.product_id IS NULL OR integration_1688_listings.product_id=excluded.product_id RETURNING id`,
    [tenantId, connectionId, offerId, productId || null, String(info.subject || ''), String(info.status || 'unknown'), typeof image === 'string' ? image : null, JSON.stringify(info)])
  if (!saved.rows.length) throw new IntegrationError('BINDING_CONFLICT', '平台商品已关联其他正式产品，不能覆盖。', 409)
}
