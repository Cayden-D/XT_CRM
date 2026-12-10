import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'

// All network operations are fixtures. Require an explicitly selected disposable database.
assert.match(process.env.DB_NAME ?? '', /test/i, 'Set DB_NAME to an isolated test database')
Object.assign(process.env, {
  ALI1688_APP_KEY: 'album-init-app', ALI1688_APP_SECRET: 'album-init-secret',
  ALI1688_TOKEN_ENCRYPTION_KEY: '34'.repeat(32), ALBUM_UPLOAD_RETRY_MS: '0',
  OSS_REGION: 'oss-cn-beijing', OSS_BUCKET: 'album-init-bucket',
  OSS_ACCESS_KEY_ID: 'fixture', OSS_ACCESS_KEY_SECRET: 'fixture',
})
const { default: OSS } = await import('ali-oss')
const originalOss = { put: OSS.prototype.put, get: OSS.prototype.get }
const objects = new Map<string, Buffer>()
;(OSS.prototype as any).put = async (key: string, bytes: Buffer) => { objects.set(key, bytes); return {} }
;(OSS.prototype as any).get = async (key: string) => ({ content: objects.get(key) })
const [{ db }, integration, album, workshop, queue] = await Promise.all([
  import('../server/db.js'), import('../server/integrations/1688.js'), import('../server/integrations/image-album.js'),
  import('../server/integrations/image-workshop.js'), import('../server/integrations/1688-collection-queue.js'),
])
const png = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#ddd' } }).png().toBuffer()
const cdn = 'https://cbu01.alicdn.com/img/fixture.png'
const gview = 'https://gview.alicdn.com/17373642317481/1.0.0/img/17449618423283.png'
const originalFetch = globalThis.fetch, tenants: string[] = []
type State = { albums: { albumID: string; name: string }[]; creates: number; lists: number; uploads: number; lag: number; invalidList?: boolean; lostCreate?: boolean; reject?: string }
const states = new Map<string, State>()
let nextAlbum = 1000
const reply = (value: unknown) => new Response(JSON.stringify(value), { status: 200 })
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url.startsWith('https://cbu01.alicdn.com/') || url === gview) return new Response(png, { status: 200 })
  assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'), `Unexpected network request: ${url}`)
  const form = init?.body as URLSearchParams | FormData
  const state = states.get(String(form.get('access_token')))!
  assert.ok(state)
  if (url.includes('alibaba.photobank.album.getList')) {
    state.lists++
    return reply(state.invalidList ? { errorCode: '0' } : { albumInfos: state.albums, errorCode: '0' })
  }
  if (url.includes('alibaba.photobank.album.add')) {
    state.creates++
    const albumID = String(nextAlbum++)
    state.albums.push({ albumID, name: String(form.get('name')) })
    if (state.lostCreate) { state.lostCreate = false; throw new TypeError('lost album creation response') }
    return reply({ albumID, errCode: '0' })
  }
  if (url.includes('alibaba.photobank.photo.add')) {
    state.uploads++
    const id = String(form.get('albumID'))
    const code = state.reject ?? (state.lag-- > 0 || !state.albums.some(a => a.albumID === id) ? '11' : null)
    if (code) return reply({ result: { errorCode: code, errorMsg: 'fixture rejection' } })
    return reply({ image: { id: randomUUID(), url: cdn } })
  }
  throw new Error(`Unexpected platform API: ${url}`)
}

try {
  const makeTenant = async () => {
    const tenantId = (await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id', ['相册初始化测试', `album-init-${randomUUID()}`])).rows[0].id
    tenants.push(tenantId)
    const actorId = (await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'测试','active')RETURNING id", [tenantId, `${randomUUID()}@fixture.local`])).rows[0].id
    return { tenantId, actorId, requestId: randomUUID() }
  }
  const ctx = await makeTenant(), otherCtx = await makeTenant()
  const makeShop = async (context = ctx) => {
    const token = randomUUID()
    const shop = await integration.saveConnection(context.tenantId, context.actorId, { aliId: `album-${randomUUID()}`, access_token: token, expires_in: 36000 })
    const state: State = { albums: [], creates: 0, lists: 0, uploads: 0, lag: 0 }
    states.set(token, state)
    await db.query('INSERT INTO integration_1688_agent_settings(connection_id,tenant_id,enabled)VALUES($1,$2,true)', [shop.id, context.tenantId])
    await db.query('INSERT INTO integration_1688_collection_queue_settings(connection_id,tenant_id,enabled)VALUES($1,$2,true)', [shop.id, context.tenantId])
    return { id: shop.id, state }
  }
  const makeAsset = async (context = ctx) => {
    const id = randomUUID(), key = await workshop.storeImage(context.tenantId, id, png)
    return (await db.query(`INSERT INTO image_assets(id,tenant_id,operation,provider,status,oss_key,findings,options,created_by)
      VALUES($1,$2,'suite_white','local','completed',$3,'{"readable":true,"watermark":false,"rightsRisk":false}','{"unchecked":true}',$4) RETURNING *`, [id, context.tenantId, key, context.actorId])).rows[0]
  }
  const missingMessage = 'AI 新图上传店铺相册失败：目标相册不存在，请选择有效的店铺相册（1688 错误码 11）。'
  const hostMessage = '自动检测仅接受阿里商品图片地址，被拦截的域名：gview.alicdn.com。请先上传到店铺相册。'
  const pause = async (shopId: string, report: object = {}, message = missingMessage, context = ctx, status = 'blocked') => {
    const source = (await db.query(`INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,main_image_url,currency,price_min,price_max,collected_by,target_connection_id,use_default_listing_shop)
      VALUES($1,'1688',$2,'https://detail.1688.com/offer/123.html','测试商品',$3,'CNY',5,5,$4,$5,false) RETURNING id`, [context.tenantId, randomUUID(), gview, context.actorId, shopId])).rows[0].id
    await db.query("UPDATE integration_1688_collection_queue_jobs SET status=$2,message=$3,report=$4,updated_at=now()-interval '3 days' WHERE collected_product_id=$1", [source, status, message, JSON.stringify(report)])
    return source as string
  }
  const job = async (id: string) => (await db.query('SELECT * FROM integration_1688_collection_queue_jobs WHERE collected_product_id=$1', [id])).rows[0]
  const pending = async (id: string) => (await db.query('SELECT * FROM integration_1688_album_settings WHERE connection_id=$1', [id])).rows[0]

  assert.equal(workshop.sourceUrl(gview), gview)
  for (const url of ['https://gview.alicdn.com.evil.example/img/a.png', 'https://evil.gview.alicdn.com/img/a.png', 'https://gview.alicdn.com/a.html', 'https://gview.alicdn.com/a.svg', 'https://user@gview.alicdn.com/img/a.png', 'https://gview.alicdn.com:8443/img/a.png']) assert.throws(() => workshop.sourceUrl(url))

  // New-shop concurrency creates only one private album. A successful photo, not creation alone, confirms readiness.
  const fresh = await makeShop()
  const ids = await Promise.all([album.ensureAlbum(ctx, fresh.id), album.ensureAlbum(ctx, fresh.id)])
  assert.equal(ids[0], ids[1]); assert.equal(fresh.state.creates, 1)
  assert.equal((await pending(fresh.id)).rollover_pending, true)
  const batch = randomUUID(), historical = await pause(fresh.id, { albumErrorCode: '11', imageBatch: batch, uploadRounds: 4 })
  fresh.state.lag = 2
  const asset = await makeAsset()
  assert.equal(await album.ensurePhoto(ctx, asset, fresh.id, ids[0], { retry: true }), cdn)
  assert.deepEqual([fresh.state.uploads, fresh.state.creates, fresh.state.lists], [3, 1, 1], 'propagation retries reuse the same album')
  assert.equal((await pending(fresh.id)).rollover_pending, false)
  assert.deepEqual([(await job(historical)).status, (await job(historical)).report.imageBatch, (await job(historical)).report.resumeAlbumUpload], ['queued', batch, true])
  assert.equal(await album.ensurePhoto(ctx, (await db.query('SELECT * FROM image_assets WHERE id=$1', [asset.id])).rows[0], fresh.id, ids[0], { retry: true }), cdn)
  assert.equal(fresh.state.uploads, 3, 'a retry reuses an already uploaded picture')

  // Real absence replaces a stale pointer under the shared shop lock; parallel callers share the replacement.
  fresh.state.albums = []
  const beforeCreate = fresh.state.creates
  await Promise.all(['one.jpg', 'two.jpg'].map(name => album.rehostToAlbum(ctx, fresh.id, ids[0], gview, name)))
  assert.equal(fresh.state.creates, beforeCreate + 1)
  assert.notEqual((await pending(fresh.id)).album_id, ids[0])

  // A not-yet-visible freshly created album is not repeatedly recreated. After the grace period, absence is rechecked.
  const delayed = await makeShop(), delayedId = await album.ensureAlbum(ctx, delayed.id)
  delayed.state.albums = []
  await assert.rejects(album.ensurePhoto(ctx, await makeAsset(), delayed.id, delayedId, { retry: true }), (e: any) => e.code === '11')
  assert.deepEqual([delayed.state.creates, delayed.state.lists, delayed.state.uploads], [1, 1, 3])
  await db.query("UPDATE integration_1688_album_settings SET updated_at=now()-interval '2 minutes' WHERE connection_id=$1", [delayed.id])
  await album.rehostToAlbum(ctx, delayed.id, delayedId, cdn, 'repaired.jpg')
  assert.equal(delayed.state.creates, 2)

  // Invalid list data is never interpreted as an empty shop; lost create responses are recovered by name.
  const malformed = await makeShop(); malformed.state.invalidList = true
  await assert.rejects(album.ensureAlbum(ctx, malformed.id), (e: any) => e.code === 'INVALID_RESPONSE')
  assert.equal(malformed.state.creates, 0)
  malformed.state.invalidList = false; malformed.state.lostCreate = true
  await assert.rejects(album.ensureAlbum(ctx, malformed.id), (e: any) => e.code === 'NETWORK_ERROR')
  assert.equal(await album.ensureAlbum(ctx, malformed.id), malformed.state.albums[0].albumID)
  assert.equal(malformed.state.creates, 1)
  // A listed album returning 11 is retried without creating another; permission failures stop immediately.
  const listedId = (await pending(fresh.id)).album_id, createCount = fresh.state.creates
  fresh.state.reject = '11'
  await assert.rejects(album.ensurePhoto(ctx, await makeAsset(), fresh.id, listedId, { retry: true }), (e: any) => e.code === '11')
  assert.equal(fresh.state.creates, createCount)
  fresh.state.reject = '31'; const attempts = fresh.state.uploads
  await assert.rejects(album.ensurePhoto(ctx, await makeAsset(), fresh.id, listedId, { retry: true }), (e: any) => e.code === '31')
  assert.equal(fresh.state.uploads, attempts + 1); fresh.state.reject = undefined
  // Explicit manual uploads still never change the user's chosen album or retry the write.
  const manual = await makeAsset(), manualAttempts = fresh.state.uploads
  await assert.rejects(album.ensurePhoto(ctx, manual, fresh.id, '999999'), (e: any) => e.code === '11')
  assert.equal(fresh.state.uploads, manualAttempts + 1)
  assert.equal((await pending(fresh.id)).album_id, listedId)

  // Old failures can recover after a later upload, even without an outstanding initialization marker or a recent job.
  const laterBatch = randomUUID(), later = await pause(fresh.id, { albumErrorCode: '11', imageBatch: laterBatch, uploadRounds: 4, imageWaitSince: '2020-01-01' })
  const legacy = await pause(fresh.id)
  const initialization = await pause(fresh.id, { albumErrorCode: 'NETWORK_ERROR' }, 'AI 新图已生成，但没能确定店铺相册：网关暂时无法连接。')
  const exhausted = await pause(fresh.id, { albumErrorCode: '11', autoResumes: 3 })
  const permission = await pause(fresh.id, { albumErrorCode: '31' })
  const unknown = await pause(fresh.id, { albumErrorCode: '11' }, missingMessage, ctx, 'unknown')
  const publishing = await pause(fresh.id, { albumErrorCode: '11' })
  await db.query("UPDATE integration_1688_collection_queue_jobs SET phase='publishing' WHERE collected_product_id=$1", [publishing])
  const otherShop = await makeShop(), other = await pause(otherShop.id, { albumErrorCode: '11' })
  const foreignShop = await makeShop(otherCtx), foreign = await pause(foreignShop.id, { albumErrorCode: '11' }, missingMessage, otherCtx)
  // An old uploaded picture cannot prove an album still works after this failure.
  await db.query("UPDATE image_assets SET photo_uploaded_at=now()-interval '4 days' WHERE photo_connection_id=$1", [fresh.id])
  assert.equal(await album.resumeMissingAlbumJobs(ctx.tenantId), 0)
  await album.ensurePhoto(ctx, await makeAsset(), fresh.id, listedId, { retry: true })
  await db.query('UPDATE integration_1688_collection_queue_settings SET enabled=false WHERE connection_id=$1', [fresh.id])
  assert.equal(await album.resumeMissingAlbumJobs(ctx.tenantId), 0, 'disabled queues do not recover')
  await db.query('UPDATE integration_1688_collection_queue_settings SET enabled=true WHERE connection_id=$1', [fresh.id])
  const counts = await Promise.all([album.resumeMissingAlbumJobs(ctx.tenantId), album.resumeMissingAlbumJobs(ctx.tenantId)])
  assert.equal(counts[0] + counts[1], 3, 'concurrent periodic recovery resumes each job once')
  assert.deepEqual([(await job(later)).status, (await job(later)).report], ['queued', { imageBatch: laterBatch, resumeAlbumUpload: true, autoResumes: 1 }])
  for (const id of [legacy, initialization]) assert.equal((await job(id)).status, 'queued')
  for (const id of [exhausted, permission, publishing, other, foreign]) assert.equal((await job(id)).status, 'blocked')
  assert.equal((await job(unknown)).status, 'unknown')

  const host = await pause(fresh.id, {}, hostMessage), foreignHost = await pause(foreignShop.id, {}, hostMessage, otherCtx)
  const unsupported = await pause(fresh.id, {}, hostMessage.replace('gview.alicdn.com', 'gview.alicdn.com.evil.example'))
  assert.equal(await queue.resumeImageBlockedJobs(ctx.tenantId), 1)
  assert.equal((await job(host)).report.gviewHostRecovery, true)
  assert.equal((await job(foreignHost)).status, 'blocked'); assert.equal((await job(unsupported)).status, 'blocked')
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='blocked',message=$2 WHERE collected_product_id=$1", [host, hostMessage])
  assert.equal(await queue.resumeImageBlockedJobs(ctx.tenantId), 0, 'host-policy recovery runs only once')

  console.log(JSON.stringify({ albumInitialization: 'ok', propagationRetry: 'ok', staleAlbumRepair: 'ok', concurrency: 'ok', lostCreationReply: 'ok', invalidList: 'ok', historicalRecovery: 'ok', tenantAndShopIsolation: 'ok', manualUploadPreserved: 'ok', gviewRecovery: 'ok', livePlatformWrites: 0 }))
} finally {
  globalThis.fetch = originalFetch
  Object.assign(OSS.prototype, originalOss)
  for (const tenant of tenants) {
    await db.query('DELETE FROM audit_logs WHERE tenant_id=$1', [tenant])
    await db.query('DELETE FROM tenants WHERE id=$1', [tenant])
  }
  await db.end()
}
