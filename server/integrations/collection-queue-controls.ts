import type { PoolClient } from 'pg'
import { IntegrationError } from './1688.js'

/** Caller locks the source first, then its queue row, matching retry/delete and preventing a concurrent claim. */
export async function cancelQueuedCollection(client:PoolClient,tenantId:string,sourceId:string){
  const job=(await client.query('SELECT id,status,phase,draft_id FROM integration_1688_collection_queue_jobs WHERE collected_product_id=$1 AND tenant_id=$2 FOR UPDATE',[sourceId,tenantId])).rows[0]
  if(!job)return null
  if(['processing','unknown'].includes(job.status))throw new IntegrationError('QUEUE_ACTIVE','任务正在执行或发布结果待核对，请先在上架队列查看详情，暂不能取消或删除。',409)
  if(job.status==='published')return job
  if(job.phase==='publishing'&&!job.draft_id)throw new IntegrationError('QUEUE_ACTIVE','任务已进入发布阶段，请先核对发布结果，暂不能取消或删除。',409)
  if(job.draft_id){
    const draft=(await client.query('SELECT status,offer_id FROM integration_1688_publish_drafts WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[job.draft_id,tenantId])).rows[0]
    if(!draft||!['draft','failed'].includes(draft.status)||draft.offer_id)throw new IntegrationError('QUEUE_ACTIVE','发布草稿已提交或结果待核对，请先核对平台结果，暂不能取消或删除。',409)
    if((await client.query("SELECT 1 FROM integration_1688_agent_jobs WHERE draft_id=$1 AND tenant_id=$2 AND status IN ('analyzing','publishing','unknown')",[job.draft_id,tenantId])).rows.length)throw new IntegrationError('QUEUE_ACTIVE','发布草稿的 Agent 仍在执行，请稍后重试。',409)
  }
  if(job.status!=='queued')return job
  await client.query("UPDATE integration_1688_collection_queue_jobs SET status='cancelled',message='已取消排队，可重新入队或删除采集记录。',worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1",[job.id])
  await client.query("UPDATE collected_products SET processing_status=CASE WHEN product_id IS NULL THEN 'collected' ELSE 'ready' END WHERE id=$1 AND tenant_id=$2 AND processing_status<>'published'",[sourceId,tenantId])
  return {...job,status:'cancelled'}
}
