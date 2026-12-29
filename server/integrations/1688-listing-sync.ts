import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'
import { fetchListingSyncPage, LISTING_PAGE_SIZE, listingSyncWindow, recordListingSyncComplete, saveListing, type ListingSyncMode } from './1688-listing-sync-page.js'

export const DEFAULT_SYNC_TIME = '03:00'
const MAX_PAGES = 10_000
const POLL_MS = 1_000
const SCHEDULE_POLL_MS = 30_000
const activeStatuses = "('queued','running')"
const resetJob = `run_id=gen_random_uuid(), actor_id=excluded.actor_id, trigger=excluded.trigger,
  mode=excluded.mode, status='queued', window_from=NULL, window_to=NULL, next_page=1, read_count=0,
  total=NULL, failures=0, message=NULL, available_at=now(), queued_at=now(), finished_at=NULL`

/** Keep one gateway page in flight across server instances, including the older client-driven endpoint. */
export async function tryListingSyncLock<T>(action: (client: PoolClient) => Promise<T>): Promise<T | undefined> {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const lock = await client.query("SELECT pg_try_advisory_xact_lock(hashtext('1688-listing-sync')) AS locked")
    if (!lock.rows[0].locked) { await client.query('ROLLBACK'); return }
    const result = await action(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function enqueueListingSync(tenantId: string, actorId: string, connectionId: string | null, mode: ListingSyncMode) {
  const { rowCount } = await db.query(`INSERT INTO integration_1688_listing_sync_jobs AS j(connection_id,actor_id,trigger,mode)
    SELECT c.id,$2,'manual',CASE WHEN c.listings_synced_through IS NULL THEN 'full' ELSE $4 END FROM integration_1688_connections c
    WHERE c.tenant_id=$1 AND ($3::uuid IS NULL OR c.id=$3) AND c.status='connected'
    ORDER BY c.id
    ON CONFLICT(connection_id) DO UPDATE SET ${resetJob} WHERE j.status NOT IN ${activeStatuses}`, [tenantId, actorId, connectionId, mode])
  return rowCount ?? 0
}

/**
 * The local schedule date is the date of the most recent configured start. After midnight a late window can still
 * belong to yesterday. A unique shop row prevents duplicate runs when workers poll concurrently.
 */
export async function scheduleListingSync(at = new Date(), tenantId: string | null = null) {
  const { rowCount } = await db.query(`WITH eligible AS (
    SELECT c.id,c.listings_synced_through, (($1::timestamptz AT TIME ZONE 'Asia/Shanghai') - (coalesce(s.run_at, $3::time) - time '00:00')) AS day_clock
    FROM integration_1688_connections c
    LEFT JOIN integration_1688_listing_sync_settings s ON s.tenant_id=c.tenant_id
    WHERE c.status='connected' AND coalesce(s.enabled,true) AND ($2::uuid IS NULL OR c.tenant_id=$2)
  )
  INSERT INTO integration_1688_listing_sync_jobs AS j(connection_id,trigger,mode,scheduled_for)
  SELECT id,'scheduled',CASE WHEN listings_synced_through IS NULL THEN 'full' ELSE 'incremental' END,day_clock::date FROM eligible
  WHERE day_clock::time < time '02:00' ORDER BY id
  ON CONFLICT(connection_id) DO UPDATE SET ${resetJob}, scheduled_for=excluded.scheduled_for
    WHERE j.status NOT IN ${activeStatuses} AND (j.scheduled_for IS NULL OR j.scheduled_for<excluded.scheduled_for)`,
  [at, tenantId, DEFAULT_SYNC_TIME])
  return rowCount ?? 0
}

export function cancelListingSync(tenantId: string, runId: string) {
  return db.query(`UPDATE integration_1688_listing_sync_jobs j
    SET status='cancelled',finished_at=now(),message=NULL FROM integration_1688_connections c
    WHERE c.tenant_id=$1 AND c.id=j.connection_id AND j.run_id=$2 AND j.status IN ${activeStatuses}`, [tenantId, runId])
}

type Job = {
  connection_id: string; run_id: string; tenant_id: string; actor_id: string | null; mode: ListingSyncMode
  status: string; shop_status: string; listings_synced_through: Date | null
  window_from: Date | null; window_to: Date | null; next_page: number; read_count: number; total: number | null; failures: number
}

export async function runListingSyncPage(tenantId: string | null = null) {
  return (await tryListingSyncLock(async client => {
    const { rows: [job] } = await client.query<Job>(`SELECT j.*,c.tenant_id,c.status AS shop_status,c.listings_synced_through
      FROM integration_1688_listing_sync_jobs j JOIN integration_1688_connections c ON c.id=j.connection_id
      WHERE j.status IN ${activeStatuses} AND j.available_at<=now() AND ($1::uuid IS NULL OR c.tenant_id=$1)
      ORDER BY j.available_at,j.connection_id LIMIT 1`, [tenantId])
    if (!job) return false
    const window = job.window_to
      ? { from: job.window_from?.toISOString() ?? null, to: job.window_to.toISOString() }
      : listingSyncWindow(job.mode, job.listings_synced_through)
    let page
    try {
      if (job.shop_status !== 'connected') throw new IntegrationError('SHOP_INACTIVE', '店铺未连接，请检查商品应用授权。')
      page = await fetchListingSyncPage({
        connectionId: job.connection_id, tenantId: job.tenant_id, actorId: job.actor_id, requestId: job.run_id,
      }, job.next_page, window)
      if (page.items.some(item => !item || !/^\d+$/.test(String(item.productID || item.itemId || '')))) {
        throw new IntegrationError('INVALID_PRODUCT', '平台列表含无效商品编号，请稍后重新同步。')
      }
    } catch (error) {
      if (!(error instanceof IntegrationError)) throw error
      const temporary = error.code === 'NETWORK_ERROR' || error.code === 'INVALID_RESPONSE' || error.code.startsWith('gw.Qos')
      const retry = temporary && job.failures < 3
      await client.query(`UPDATE integration_1688_listing_sync_jobs
        SET status=CASE WHEN $2 THEN status ELSE 'failed' END, failures=failures+1,
          message=$3, available_at=now()+($4::int * interval '1 second'), finished_at=CASE WHEN $2 THEN NULL ELSE now() END
        WHERE run_id=$1 AND connection_id=$5 AND status IN ${activeStatuses}`,
      [job.run_id, retry, error.message, 30 * 2 ** job.failures, job.connection_id])
      return true
    }

    // Check again after the network call. Cancellation or disconnect discards this page and keeps the old watermark.
    const connection = await client.query("SELECT status FROM integration_1688_connections WHERE id=$1 AND tenant_id=$2 FOR UPDATE",
      [job.connection_id, job.tenant_id])
    const current = await client.query(`SELECT 1 FROM integration_1688_listing_sync_jobs
      WHERE connection_id=$1 AND run_id=$2 AND status IN ${activeStatuses} FOR UPDATE`, [job.connection_id, job.run_id])
    if (!current.rowCount) return true
    if (connection.rows[0]?.status !== 'connected') {
      await client.query("UPDATE integration_1688_listing_sync_jobs SET status='cancelled',finished_at=now(),message='店铺连接已停用。' WHERE connection_id=$1", [job.connection_id])
      return true
    }

    for (const item of page.items) await saveListing(job.tenant_id, job.connection_id, item, undefined, client)
    const readCount = job.read_count + page.items.length
    const expectedRows = Math.min(LISTING_PAGE_SIZE, Math.max(0, page.total - job.read_count))
    const unstable = (job.total !== null && job.total !== page.total) || page.items.length !== expectedRows
    const limit = job.next_page >= MAX_PAGES && readCount < page.total
    const status = unstable || limit ? 'incomplete' : readCount >= page.total ? 'completed' : 'running'
    const message = unstable ? '同步期间平台商品列表有变化，下次同步将重新读取这段时间。'
      : limit ? '同步达到分页上限，请联系管理员。' : null
    if (status === 'completed') await recordListingSyncComplete(client, job.tenant_id, job.connection_id, window)
    await client.query(`UPDATE integration_1688_listing_sync_jobs
      SET status=$2,mode=$3,window_from=$4,window_to=$5,next_page=next_page+1,read_count=$6,total=$7,failures=0,
        message=$8,available_at=now(),finished_at=CASE WHEN $2='running' THEN NULL ELSE now() END
      WHERE connection_id=$1`,
    [job.connection_id, status, window.from ? 'incremental' : 'full', window.from, window.to, readCount, page.total, message])
    return true
  })) ?? false
}

export function startListingSync(onError: (error: unknown) => void) {
  let nextSchedule = 0
  let running: Promise<void> | undefined
  const tick = () => {
    if (running) return
    running = (async () => {
      if (Date.now() >= nextSchedule) {
        nextSchedule = Date.now() + SCHEDULE_POLL_MS
        await scheduleListingSync()
      }
      await runListingSyncPage()
    })().catch(onError).finally(() => { running = undefined })
  }
  const timer = setInterval(tick, POLL_MS)
  tick()
  return async () => { clearInterval(timer); await running }
}
