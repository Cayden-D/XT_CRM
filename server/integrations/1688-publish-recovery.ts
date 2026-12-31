import { db } from '../db.js'
import { callProductApi, IntegrationError } from './1688.js'
import { saveListing } from './1688-listing-sync-page.js'
import { refundOutstandingListing } from './teams.js'
import { recoverCollectionQueue } from './1688-collection-queue.js'

type Context = { tenantId: string; actorId: string; requestId: string }
type Resolution = { offerId: string } | { revision: number }

const reviewable = `(status='unknown' OR (status='submitting' AND updated_at<now()-interval '2 minutes')
  OR (status IN ('draft','failed') AND EXISTS (SELECT 1 FROM integration_1688_collection_queue_jobs j
    WHERE j.draft_id=d.id AND j.tenant_id=d.tenant_id AND j.status='unknown')))`
const changed = () => new IntegrationError('DRAFT_CONFLICT', '发布结果已变化或仍在处理中，请刷新后核对。', 409)
const restoredMessage = '已人工核对 1688 未生成商品。可以编辑草稿、重新上架或删除采集记录。'

export async function resolvePublishResult(ctx: Context, draftId: string, resolution: Resolution) {
  const { tenantId, actorId, requestId } = ctx
  const draft = (await db.query(`SELECT d.* FROM integration_1688_publish_drafts d WHERE id=$1 AND tenant_id=$2 AND ${reviewable}`, [draftId, tenantId])).rows[0]
  if (!draft) throw changed()
  if ('revision' in resolution && resolution.revision !== draft.revision) throw changed()

  const offerId = 'offerId' in resolution ? resolution.offerId : null
  if (draft.offer_id && draft.offer_id !== offerId) {
    throw new IntegrationError('PUBLISH_OFFER_EXISTS', '1688 已返回商品 ID，请用该 ID 核对并关联。', 409)
  }
  let info
  if (offerId) {
    const result = await callProductApi(draft.connection_id, tenantId, actorId, 'alibaba.product.get', { productID: offerId, webSite: '1688' }, requestId)
    info = result.productInfo as Record<string, unknown> | undefined
    if (!info || String(info.productID) !== offerId || info.subject !== draft.data_body.formValues.title) {
      throw new IntegrationError('PRODUCT_MISMATCH', '该平台商品与草稿标题不一致，不能关联。', 409)
    }
  }

  await recoverCollectionQueue(tenantId)
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT id FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2 FOR UPDATE', [draft.connection_id, tenantId])
    // Match queue edit/delete lock order. A live worker must finish before a result is settled.
    const scope = [tenantId, draft.connection_id, draftId, draft.product_id]
    await client.query(`SELECT p.id FROM collected_products p WHERE p.tenant_id=$1 AND (p.product_id=$4 OR EXISTS (
      SELECT 1 FROM integration_1688_collection_queue_jobs j WHERE j.collected_product_id=p.id AND j.tenant_id=$1 AND j.connection_id=$2 AND j.draft_id=$3))
      ORDER BY p.id FOR UPDATE`, scope)
    const agents = await client.query(`SELECT id,(status IN ('analyzing','publishing') AND updated_at>=now()-interval '2 minutes') AS running
      FROM integration_1688_agent_jobs WHERE draft_id=$1 AND tenant_id=$2 AND status IN ('analyzing','publishing','unknown') FOR UPDATE`, [draftId, tenantId])
    const jobs = await client.query(`SELECT j.id,j.status FROM integration_1688_collection_queue_jobs j
      JOIN collected_products p ON p.id=j.collected_product_id
      WHERE j.tenant_id=$1 AND j.connection_id=$2 AND (j.draft_id=$3 OR j.product_id=$4 OR p.product_id=$4)
      ORDER BY j.id FOR UPDATE OF j`, scope)
    if (agents.rows.some(agent => agent.running) || jobs.rows.some(job => ['processing','queued'].includes(job.status))) throw changed()
    const locked = (await client.query(`SELECT offer_id FROM integration_1688_publish_drafts d
      WHERE id=$1 AND tenant_id=$2 AND revision=$3 AND ${reviewable} FOR UPDATE`, [draftId, tenantId, draft.revision])).rows[0]
    if (!locked || (locked.offer_id && locked.offer_id !== offerId)) throw changed()

    if (info) {
      await saveListing(tenantId, draft.connection_id, info, draft.product_id, client)
    } else {
      const published = await client.query(`SELECT 1 FROM integration_1688_listings WHERE tenant_id=$1 AND connection_id=$2 AND product_id=$4
        UNION ALL SELECT 1 FROM integration_1688_publish_drafts WHERE tenant_id=$1 AND connection_id=$2 AND id<>$3 AND product_id=$4
          AND (offer_id IS NOT NULL OR status IN ('submitting','unknown','published')) LIMIT 1`, scope)
      if (published.rows.length || jobs.rows.some(job => job.status === 'published')) {
        throw new IntegrationError('PUBLISH_OFFER_EXISTS', '此产品已有平台商品关联或另一笔待核对提交，请先核对该记录。', 409)
      }
      await refundOutstandingListing(client, tenantId, actorId, draftId, '人工核对未生成商品，按原扣费退回积分')
      await client.query(`UPDATE integration_1688_collection_queue_jobs SET status='failed',draft_id=$2,product_id=$3,
        message=$4,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=ANY($1::uuid[])`,
      [jobs.rows.map(job=>job.id), draftId, draft.product_id, restoredMessage])
      await client.query(`UPDATE collected_products SET processing_status='ready',updated_at=now()
        WHERE tenant_id=$1 AND product_id=$2 AND processing_status<>'published'`, [tenantId, draft.product_id])
    }
    await client.query(`UPDATE integration_1688_agent_jobs SET status=$2,message=$3,updated_at=now() WHERE id=ANY($1::uuid[])`,
      [agents.rows.map(agent=>agent.id), offerId?'published':'cancelled', offerId?'已核对并关联平台商品。':restoredMessage])
    const status = offerId ? 'published' : 'draft'
    await client.query(`UPDATE integration_1688_publish_drafts SET status=$2,offer_id=$3,last_error_code=NULL,revision=revision+1,updated_at=now()
      WHERE id=$1`, [draftId, status, offerId])
    await client.query(`INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)
      VALUES($1,$2,$3,'1688_publish_draft',$4,$5,$6)`, [tenantId, actorId, offerId?'1688.publish.reconcile':'1688.publish.confirm_not_published', draftId, JSON.stringify({ status, offerId }), requestId])
    await client.query('COMMIT')
    return { offerId, status }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    client.release()
  }
}
