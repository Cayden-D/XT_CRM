import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'

// Collect → (AI images on) new main and detail pictures, unchecked → album → AI fill → publish, with every external
// service mocked (vision and text model, image generation, OSS, the 1688 gateway).
process.env.DASHSCOPE_API_KEY = 'queue-images-key'
process.env.DASHSCOPE_BASE_URL = 'https://dashscope.fixture.invalid/compatible-mode/v1'
process.env.APIMART_API_KEY = 'queue-images-apimart'
process.env.APIMART_BASE_URL = 'https://apimart.fixture.invalid/v1'
process.env.OSS_REGION = 'oss-cn-beijing'
process.env.OSS_BUCKET = 'queue-images-bucket'
process.env.OSS_ACCESS_KEY_ID = 'queue-images-id'
process.env.OSS_ACCESS_KEY_SECRET = 'queue-images-secret'
process.env.OSS_CUSTOM_DOMAIN = 'https://images.example.com'
process.env.ALBUM_UPLOAD_RETRY_MS = '0'
process.env.OSS_RETRY_MS = '0'
const { default: OSS } = await import('ali-oss')
const originalOss = { put: OSS.prototype.put, get: OSS.prototype.get, delete: OSS.prototype.delete }
const objects = new Map<string, Buffer>()
// `ossFailures` makes the next saves time out, as OSS does on a slow upload.
let ossFailures = 0
;(OSS.prototype as any).put = async (key: string, bytes: Buffer) => { if (ossFailures > 0) { ossFailures--; throw Object.assign(new Error('timeout'), { name: 'ConnectionTimeoutError', code: 'RequestTimeout', status: -1 }) } objects.set(key, bytes); return {} }
;(OSS.prototype as any).get = async (key: string) => ({ content: objects.get(key) })
;(OSS.prototype as any).delete = async (key: string) => { objects.delete(key); return {} }

const [{ db }, { saveConnection }, { runClaimedCollectionQueueJob, resumeImageBlockedJobs }, workshop] = await Promise.all([import('../server/db.js'), import('../server/integrations/1688.js'), import('../server/integrations/1688-collection-queue.js'), import('../server/integrations/image-workshop.js')])
const app = await (await import('../server/app.js')).buildApp()
const png = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#cfd8dc' } }).png().toBuffer()
const skuWhiteReference = await sharp({ create: { width: 800, height: 800, channels: 3, background: '#f9d9a8' } }).png().toBuffer()
const schema = { global: { systemParam: { catId: '101' } }, data: { title: { fields: { label: '标题', required: true, maxLength: 100 } }, primaryPicture: { fields: { label: '主图', required: true, maxItems: 5 } }, description: { fields: { label: '详情', required: true, value: { detailList: [{ id: '0', title: '图文详情', content: null, contentUrl: null, isRequired: true }], smartDetail: { kept: true }, sizeTableDescriptionBlackIdList: '[1]' } } }, catProp: { fields: { label: '属性', dataSource: [{ name: 'p-brand', label: '品牌', uiType: 'input' }] } }, beginAmount: { fields: { label: '最小起订量' } }, saleProp: { fields: { dataSource: [{ name: 'p-3216', propertyId: 3216, label: '颜色', required: true, supportImg: true, customizable: true, fieldType: 'string' }] } }, skuTable: { fields: { column: [] } }, officialLogistics: { fields: { label: '件重尺' } }, priceRange: { fields: { label: '报价', required: true, column: [{ name: 'pricerange_beginAmount', required: true, uiType: 'cbunumber' }, { name: 'pricerange_price', required: true, uiType: 'cbunumber' }] } } } }
const failedTasks = new Set<string>()
const submissions: { id:string; body:any }[] = []
const taskPolls: string[] = []
let skuUploadFailures = 0, skuEditOnUpload:string|null = null
let publishOfferId = '990001'
let albumUploads = 0, published: any = null, submits = 0, visionCalls = 0, addCalls = 0, listFails = true, uploadFailures = 0, uploadAttempts = 0, unreachable = 0
const fullAlbums = new Set<string>()
let capacityLimit: number | null = null, profileFull = false, profileCalls = 0, lostAddReply = false
let missingUploadFailures = 0
let albums: { albumID: number; name: string }[] = [{ albumID: 5, name: '其他相册' }]
const uploadedTo: string[] = []
const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
const originalFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if (url.endsWith('/chat/completions')) {
    const body = JSON.parse(String(init?.body)), content = body.messages.at(-1).content
    if (String(body.messages[0].content).includes('SKU 图片一致性检查器')) {
      visionCalls++
      return reply({ choices:[{finish_reason:'stop',message:{content:'{"sameProduct":true,"textAccurate":true,"viewpoint":"unchanged","presentationChanged":false,"reason":"图片一致"}'}}] })
    }
    if (Array.isArray(content) && String(body.messages[0].content).includes('视觉检查器')) {
      visionCalls++
      const images = content.filter((c: any) => c.type === 'image_url').map((c: any) => c.image_url.url as string)
      return reply({ model: 'qwen3.8-flash', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ images: images.map((u, index) => ({ index, readable: true, companyWatermark: { detected: false, name: '', confidence: 0 }, famousBrandLogo: { detected: u.includes('mark'), name: u.includes('mark') ? '奔驰' : '', confidence: u.includes('mark') ? 0.99 : 0 } })) }) } }] })
    }
    const system = String(body.messages[0].content)
    // The 首图's words: one feature carries a number the product facts do not have and must be dropped.
    if (system.includes('首图文案')) return reply({ model: body.model, choices: [{ finish_reason: 'stop', message: { content: JSON.stringify({ headline: '车载香薰机', subline: '持久淡香 除异味', features: ['持久淡香', '续航72小时', '机器人造型', '除异味'], uses: ['车内', '办公桌'] }) } }] })
    const answer = system.includes('资料整理器') ? { title: '车载香薰机', catProp: {}, unknown: [] } : { fields: [], cannot: [] }
    return reply({ model: 'qwen3.8-flash', choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(answer) } }] })
  }
  if (url === 'https://apimart.fixture.invalid/v1/images/generations') { submits++; const id = `task_${submits}`; submissions.push({id,body:JSON.parse(String(init?.body))}); return reply({ code: 200, data: [{ status: 'submitted', task_id: id }] }) }
  if (url.startsWith('https://apimart.fixture.invalid/v1/tasks/') && failedTasks.has(url.split('/').pop()!)) return reply({ code: 200, data: { status: 'failed', error: { message: 'Your request did not pass content safety review.' } } })
  if (url.startsWith('https://apimart.fixture.invalid/v1/tasks/')) {
    const id=url.split('/').pop()!
    taskPolls.push(id)
    return reply({ code: 200, data: { id, status: 'completed', progress: 100, cost: 0.01, result: { images: [{ url: ['https://upload.apimart.fixture/f/image/x.png'], expires_at: 1789000000 }] } } })
  }
  // The collected SKU picture, read so it can be copied into the shop album.
  if (/^https:\/\/cbu01\.alicdn\.com\/img\/ibank\/sku-(mark|white)\.jpg$/.test(url)) {
    const source = url.endsWith('sku-mark.jpg') ? png : skuWhiteReference
    return new Response(source, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(source.length) } })
  }
  // Album copies are read back after upload; `unreachable` makes the next reads fail.
  if (/^https:\/\/cbu01\.alicdn\.com\/img\/ibank\/album-\d+\.jpg$/.test(url)) { if (unreachable > 0) { unreachable--; return new Response('', { status: 404 }) } return new Response(png, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } }) }
  if (url.startsWith('https://upload.apimart.fixture/')) return new Response(png, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(png.length) } })
  assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'), `unexpected request ${url}`)
  if (url.includes('alibaba.photobank.album.getProfile')) {
    assert.equal((init?.body as URLSearchParams).get('webSite'), '1688')
    profileCalls++
    return reply({ result: { usedSpace: profileFull ? '21474836480' : '7757165510', defaultSpace: '21474836480', externalSpace: 0, full: profileFull } })
  }
  if (url.includes('alibaba.photobank.album.getList')) {
    const form = init?.body as URLSearchParams
    assert.deepEqual([form.get('webSite'), form.get('albumType')], ['1688', 'CUSTOM'])
    // Success carries an error code of "0" next to the data, as the live API answers.
    return reply(listFails ? { errorCode: 'ISP_ERROR', errorMsg: '相册服务暂不可用' } : { albumInfos: albums, errorCode: '0', errorMsg: '' })
  }
  if (url.includes('alibaba.photobank.album.add')) {
    const form = init?.body as URLSearchParams
    const name = form.get('name')!
    assert.match(name, /^销途 AI 生图(?:-\d{1,20})?$/)
    assert.ok(name.length <= 30)
    assert.deepEqual([form.get('authority'), form.get('webSite')], ['0', '1688'])
    const albumID = 777 + addCalls++
    albums.push({ albumID, name })
    if (lostAddReply) { lostAddReply = false; throw new TypeError('fixture lost response after creation') }
    return reply({ albumID, errCode: '0', errMsg: '' })
  }
  // `uploadFailures` makes the next uploads time out (outcome unknown).
  if (url.includes('alibaba.photobank.photo.add') && (uploadAttempts++, uploadFailures > 0)) { uploadFailures--; throw new TypeError('fetch failed') }
  if (url.includes('alibaba.photobank.photo.add')) {
    const form=init?.body as FormData
    if (skuEditOnUpload && String((form.get('imageBytes') as File).name).includes('sku_restyle')) {
      await db.query("UPDATE collected_product_variants SET label='已修改的规格',attributes='{\"颜色\":\"已修改\"}' WHERE collected_product_id=$1",[skuEditOnUpload]);skuEditOnUpload=null
    }
    if (skuUploadFailures > 0 && String((form.get('imageBytes') as File).name).includes('sku_restyle')) { skuUploadFailures--; throw new TypeError('fixture SKU upload timeout') }
    const albumId = String(form.get('albumID'))
    if (missingUploadFailures > 0) { missingUploadFailures--; return reply({ result: { errorCode: 11, errorMsg: 'fixture album not ready' } }) }
    if (fullAlbums.has(albumId) || (albumId === '777' && capacityLimit !== null && albumUploads >= capacityLimit)) {
      return reply({ error_code: '0', result: { errorCode: 13, errorMsg: 'fixture album full' } })
    }
    uploadedTo.push(albumId)
    albumUploads++
    return reply({ image: { id: `photo-${albumUploads}`, url: `https://cbu01.alicdn.com/img/ibank/album-${albumUploads}.jpg` } })
  }
  if (url.includes('alibaba.new.product.getSchema')) return reply({ result: { success: true, bizData: schema } })
  if (url.includes('alibaba.new.product.add')) { published = JSON.parse((init?.body as URLSearchParams).get('dataBody')!); return reply({ result: { success: true, bizData: { dataJson: JSON.stringify({ itemId: publishOfferId, offerStatus: 'auditing' }) } } }) }
  throw new Error(`unexpected gateway endpoint ${url}`)
}

const cdn = (name: string) => `https://cbu01.alicdn.com/img/ibank/${name}.jpg`
const tenants: string[] = []
try {
  const tenant = (await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id', ['队列图片测试', `queue-img-${randomUUID().slice(0, 8)}`])).rows[0].id
  tenants.push(tenant)
  const actor = (await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'采集员','active')RETURNING id", [tenant, `${randomUUID()}@fixture.local`])).rows[0].id
  const token = (permissions = ['*']) => app.jwt.sign({ sub: actor, tenantId: tenant, email: 'fixture', displayName: '采集员', roles: [], permissions })
  const api = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, bearer = token()) => app.inject({ method, url, headers: { authorization: `Bearer ${bearer}` }, ...(payload ? { payload } : {}) })
  const retry = (ids: string[], bearer?: string) => api('POST', '/api/integrations/1688/agent/queue-jobs/retry', { collectedProductIds: ids }, bearer)
  // Listing collected products costs team credits; this team has enough for the whole test.
  await db.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,credits) VALUES($1,$2,1000)', [actor, tenant])
  const connection = await saveConnection(tenant, actor, { aliId: `queue-img-${randomUUID()}`, access_token: 'fixture', expires_in: 36000 })
  await db.query("INSERT INTO brands(tenant_id,connection_id,name,is_default,rights_confirmed_at) VALUES($1,$2,'拓洋',true,now())", [tenant, connection.id])
  await db.query('INSERT INTO integration_1688_agent_settings(connection_id,tenant_id,enabled)VALUES($1,$2,true)', [connection.id, tenant])
  await db.query('INSERT INTO integration_1688_collection_queue_settings(connection_id,tenant_id,enabled)VALUES($1,$2,true)', [connection.id, tenant])
  const imageSettings = (on: boolean) => db.query(`INSERT INTO image_workshop_settings(tenant_id,auto_replace,suite_model,suite_quality,enabled_at,revision) VALUES($1,$2,'gpt-image-2.5-flare','medium',now(),1)
    ON CONFLICT(tenant_id) DO UPDATE SET auto_replace=excluded.auto_replace`, [tenant, on])
  const collect = async (shopId?: string) => {
    const source = (await db.query(`INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,main_image_url,gallery_images,detail_images,currency,price_min,price_max,attributes,source_category_id,collected_by,raw_data,target_connection_id,use_default_listing_shop)
      VALUES($1,'1688',$2,$3,'车载香薰机',$4,$5,$6,'CNY',39,39,$8,'101',$7,$9,$10,$11) RETURNING id`, [tenant, randomUUID(), `https://detail.1688.com/offer/${randomUUID()}.html`, cdn('main-mark'), JSON.stringify([cdn('main-mark'), cdn('side')]), JSON.stringify([cdn('detail-ok'), cdn('detail-mark')]), actor, JSON.stringify({ 阶梯价格: '¥39.00 (2 pieces) / ¥35.00 (10 pieces) / ¥30.00 (50 pieces) / ¥28.00 (100 pieces)' }), JSON.stringify({ packageInfo: [{ skuId: '1', spec: '黑色', lengthCm: 3, widthCm: 3, heightCm: 4, weightG: 75 }, { skuId: '2', spec: '白色', lengthCm: 3, widthCm: 3, heightCm: 4.5, weightG: 80 }] }), shopId ?? null, !shopId])).rows[0]
    await db.query(`INSERT INTO collected_product_variants(tenant_id,collected_product_id,position,label,attributes,image_url,price,stock)VALUES($1,$2,0,'黑色','{"颜色":"黑色"}',$3,39,10)`, [tenant, source.id, cdn('sku-mark')])
    return source.id as string
  }
  const job = async (sourceId: string) => (await db.query('SELECT * FROM integration_1688_collection_queue_jobs WHERE collected_product_id=$1', [sourceId])).rows[0]
  const run = async (sourceId: string) => {
    const workerId = randomUUID()
    const claimed = (await db.query("UPDATE integration_1688_collection_queue_jobs SET status='processing',worker_id=$2,lease_until=now()+interval '1 hour',attempts=attempts+1 WHERE collected_product_id=$1 RETURNING id", [sourceId, workerId])).rows[0]
    assert.ok(claimed, 'the collection trigger queued the job')
    await runClaimedCollectionQueueJob(claimed.id, workerId)
    return job(sourceId)
  }
  const drain = async () => { for (let i = 0; i < 3; i++) { await db.query("UPDATE image_assets SET next_poll_at=now() WHERE status IN ('pending','processing')"); await workshop.runImageWorkerOnce() } }

  // The collector gets the credit error during submission, before a source or queue entry is persisted.
  const publishingRole=(await db.query(`INSERT INTO roles(tenant_id,code,name,permissions)
    VALUES($1,'fixture_publisher','采集上架测试','["integration:publish"]') RETURNING id`,[tenant])).rows[0].id
  await db.query('INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)',[actor,publishingRole])
  const key=(await api('POST','/api/product-collections/access-key')).json().data.key
  const importProduct=(payload:object)=>app.inject({method:'POST',url:'/api/product-collections/import',headers:{'x-collector-key':key},payload})
  const submission={source:'1688',sourceProductId:randomUUID(),sourceUrl:'https://detail.1688.com/offer/123.html',
    title:'采集提交时核对积分',mainImageUrl:cdn('main'),detailImages:[cdn('detail')],sourceCategoryId:'101',
    targetConnectionId:connection.id,variants:[{label:'黑色',price:39,stock:10,imageUrl:cdn('sku-mark')}]}
  const setCredits=(credits:number)=>db.query('UPDATE team_ai_settings SET credits=$2 WHERE owner_user_id=$1',[actor,credits])
  await imageSettings(true)
  await setCredits(19)
  const low=await importProduct(submission)
  assert.equal(low.statusCode,402,low.body)
  assert.equal(low.json().error,'CREDITS_INSUFFICIENT')
  assert.match(low.json().message,/至少需要 20 积分，当前剩余 19/)
  assert.equal((await db.query('SELECT 1 FROM collected_products WHERE tenant_id=$1 AND source_product_id=$2',[tenant,submission.sourceProductId])).rowCount,0)
  assert.equal((await db.query('SELECT 1 FROM integration_1688_collection_queue_jobs WHERE tenant_id=$1',[tenant])).rowCount,0)
  assert.equal((await importProduct({...submission,targetConnectionId:undefined})).statusCode,402,'legacy default shop uses the same check')
  const savedOnly=await importProduct({...submission,targetConnectionId:null})
  assert.equal(savedOnly.statusCode,201,savedOnly.body)
  assert.equal(savedOnly.json().data.queuedShop,null)
  assert.equal((await importProduct({...submission,title:'余额不足时也不能覆盖原采集数据'})).statusCode,402)
  assert.equal((await db.query('SELECT title FROM collected_products WHERE id=$1',[savedOnly.json().data.id])).rows[0].title,submission.title)
  await setCredits(20)
  const minimum=await importProduct(submission)
  assert.equal(minimum.statusCode,201,minimum.body)
  assert.equal(minimum.json().data.queuedShop.id,connection.id)
  await db.query('UPDATE image_workshop_settings SET auto_restyle_sku=true WHERE tenant_id=$1',[tenant])
  const skuSubmission={...submission,sourceProductId:randomUUID(),
    variants:[...Array.from({length:11},(_,i)=>({label:`SKU ${i}`,price:39,stock:10,imageUrl:cdn(`sku-${i}`)})),
      {label:'共用同一 SKU 图片',price:39,stock:10,imageUrl:cdn('sku-0').replace('https:','http:')}]}
  await setCredits(37)
  const moreImages=await importProduct(skuSubmission)
  assert.equal(moreImages.statusCode,402,moreImages.body)
  assert.match(moreImages.json().message,/19 张图片.*需 38 积分/)
  await setCredits(38)
  const enough=await importProduct(skuSubmission)
  assert.equal(enough.statusCode,201,enough.body)
  assert.equal((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits,38,'admission only checks the balance')
  await db.query('UPDATE image_workshop_settings SET auto_restyle_sku=false WHERE tenant_id=$1',[tenant])
  await setCredits(0)
  await imageSettings(false)
  const free=await importProduct({...submission,sourceProductId:randomUUID()})
  assert.equal(free.statusCode,201,free.body)
  assert.equal(free.json().data.queuedShop.id,connection.id,'queueing original images costs no credits')

  // A team without the listing's credits stops before anything is generated or uploaded.
  await db.query('UPDATE team_ai_settings SET credits=5 WHERE owner_user_id=$1', [actor])
  await imageSettings(true)
  const poor = await run(await collect())
  assert.equal(poor.status, 'blocked'); assert.match(poor.message, /团队积分不足.*当前剩余 5/)
  assert.equal(submits, 0, 'no picture generated without credits')
  await db.query('UPDATE team_ai_settings SET credits=1000 WHERE owner_user_id=$1', [actor])

  // Turning off image generation submits the original pictures without a screening call.
  await imageSettings(false)
  const offSource = await collect()
  await db.query('UPDATE collected_product_variants SET image_url=NULL WHERE collected_product_id=$1',[offSource])
  publishOfferId='989999'
  const off = await run(offSource)
  assert.equal(off.status, 'published', off.message)
  assert.equal(off.report.agentReport.imagesUnchecked,true)
  assert.equal(published.formValues.primaryPicture.imageList[0].url,cdn('main-mark'))
  assert.equal(visionCalls,0)
  assert.equal(submits,0)
  publishOfferId='990001'

  // On: eight new pictures are generated (five main, three detail) without screening, with the frame on the first.
  await imageSettings(true)
  await db.query("INSERT INTO image_shop_hero_templates(connection_id,mode) VALUES($1,'tuoyang-v1')", [connection.id])
  const before = visionCalls
  const sourceId = await collect()
  let state = await run(sourceId)
  assert.deepEqual([state.status, state.attempts], ['queued', 0], state.message)
  assert.match(state.message, /正在用 AI 生成 5 张主图和 3 张详情图/)
  // The 首图 is laid out from words written for this product. The fixed frame is added after generation.
  const heroPrompt = (await db.query("SELECT prompt FROM image_assets WHERE collected_product_id=$1 AND operation='suite_hero'", [sourceId])).rows[0].prompt as string
  assert.match(heroPrompt, /主标题“车载香薰机”/); assert.match(heroPrompt, /“持久淡香”、“机器人造型”、“除异味”/)
  assert.match(heroPrompt, /左侧居中排产品文案，右侧放大、完整展示商品/)
  assert.match(heroPrompt, /独立商品内容图/)
  assert.doesNotMatch(heroPrompt, /上方 \d+%|下方 \d+%/)
  assert.doesNotMatch(heroPrompt, /72|18000Pa|工厂直供/, 'only the current product’s copy goes to the model')
  const generated = (await db.query("SELECT operation,options FROM image_assets WHERE collected_product_id=$1 ORDER BY operation", [sourceId])).rows
  assert.equal(generated.length, 8, 'five main pictures (no model picture) and three detail pictures')
  assert.ok(generated.every(r => r.options.unchecked === true))
  assert.deepEqual(generated.filter(r => r.options.heroFrame === 'tuoyang-v1').map(r => r.operation), ['suite_hero'])
  assert.equal(generated.find(r => r.operation === 'suite_hero').options.heroShopId, connection.id)
  assert.equal(generated.find(r => r.operation === 'suite_hero').options.heroContentLayout, 'content-window-v1')
  assert.ok(generated.filter(r => r.operation !== 'suite_hero').every(r => !r.options.heroContentLayout))
  assert.deepEqual(generated.filter(r => r.operation.startsWith('detail_')).map(r => r.options.size), ['3:4', '3:4', '3:4'])
  // OSS times out three times on the first finished picture: it is saved again later instead of failing.
  ossFailures = 3
  await drain()
  assert.equal(submits, 8)
  const heroDimensions = (await db.query("SELECT width,height FROM image_assets WHERE collected_product_id=$1 AND operation='suite_hero'", [sourceId])).rows[0]
  assert.deepEqual(heroDimensions, { width: 1024, height: 1024 }, 'final canvas follows the saved 1k output setting')
  assert.ok((await db.query("SELECT bool_and(status='completed') AS ok FROM image_assets WHERE collected_product_id=$1", [sourceId])).rows[0].ok)

  // A picture already marked failed by OSS (as before this fix) is fetched and saved again by the job, not generated again.
  await db.query("UPDATE image_assets SET status='failed',oss_key=NULL,error='图片保存到 OSS 失败。' WHERE id=(SELECT id FROM image_assets WHERE collected_product_id=$1 ORDER BY operation LIMIT 1)", [sourceId])
  state = await run(sourceId)
  assert.equal(state.status, 'queued', state.message); assert.match(state.message, /1 张 AI 图已生成但未保存成功，正在重新保存（不会重新生图）/)
  await drain()
  assert.equal(submits, 8, 'nothing generated again')
  assert.ok((await db.query("SELECT bool_and(status='completed' AND oss_key IS NOT NULL) AS ok FROM image_assets WHERE collected_product_id=$1", [sourceId])).rows[0].ok)

  // A job stopped for its pictures (here: the wait ran out) resumes by itself once they are all saved — not before.
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='blocked',message='AI 生图等待超时（90 分钟），请在采集商品的「商品图片」里查看后重新入队。',report=report||'{\"imageWaitSince\":\"2020-01-01T00:00:00Z\"}' WHERE collected_product_id=$1", [sourceId])
  await db.query("UPDATE collected_products SET processing_status='failed',updated_at=now()+interval '1 second' WHERE id=$1", [sourceId])
  const lastPicture = (await db.query('SELECT id FROM image_assets WHERE collected_product_id=$1 ORDER BY operation LIMIT 1', [sourceId])).rows[0].id
  await db.query("UPDATE image_assets SET status='processing' WHERE id=$1", [lastPicture])
  assert.equal(await resumeImageBlockedJobs(tenant), 0, 'still saving: the job waits')
  await db.query("UPDATE image_assets SET status='completed' WHERE id=$1", [lastPicture])
  assert.equal(await resumeImageBlockedJobs(tenant), 1)
  const resumed = await job(sourceId)
  assert.deepEqual([resumed.status, resumed.report.autoResumes, resumed.report.imageWaitSince, Boolean(resumed.report.imageBatch)], ['queued', 1, undefined, true])
  assert.equal(new Date(resumed.source_updated_at).getTime(), new Date((await db.query('SELECT updated_at FROM collected_products WHERE id=$1', [sourceId])).rows[0].updated_at).getTime(), 'the source is taken as it is now')
  assert.equal(await resumeImageBlockedJobs(tenant), 0, 'a queued job is left alone')

  // No album chosen and the album service fails: a clear stop with the platform's reason.
  state = await run(sourceId)
  assert.equal(state.status, 'blocked'); assert.match(state.message, /没能确定店铺相册.*相册服务暂不可用/)
  assert.equal(albumUploads, 0)

  // Recover a legacy album error even if the report and old prompt version cannot identify the batch directly.
  listFails = false
  await db.query("UPDATE integration_1688_collection_queue_jobs SET report='{}',message='AI 新图上传店铺相册失败：1688 接口调用失败（13），请检查接口权限或重新授权。' WHERE collected_product_id=$1", [sourceId])
  await db.query("UPDATE image_assets SET options=options-'suiteCopyVersion' WHERE collected_product_id=$1", [sourceId])
  const legacy = await api('GET', `/api/product-collections/${sourceId}`)
  assert.match(legacy.json().data.product.queue_message, /目标相册的图片数量已满.*13/)
  assert.equal(await resumeImageBlockedJobs(tenant), 0, 'an album capacity error waits for a verified rollover or an explicit retry')
  assert.equal((await retry([sourceId], token(['collection:read']))).statusCode, 403)
  const missing = randomUUID()
  const queued = await retry([sourceId, poor.collected_product_id, offSource, missing, sourceId])
  assert.deepEqual(queued.json().data, { queued: [sourceId, poor.collected_product_id], skipped: [offSource, missing] })
  // An upload that times out three times in a row: the job waits for another round instead of stopping.
  uploadFailures = 3
  state = await run(sourceId)
  assert.equal(state.status, 'queued', state.message); assert.match(state.message, /上传店铺相册未确认（已上传 0\/8 张）.*已自动重试 3 次.*第 2 轮/)
  assert.deepEqual([uploadAttempts, albumUploads, state.attempts], [3, 0, 0])
  assert.equal((await db.query("SELECT count(*)::int AS n FROM image_assets WHERE collected_product_id=$1 AND photo_status='unknown'", [sourceId])).rows[0].n, 1)
  // Next round: two pictures reach the album, then getProfile shows that the entire shop is full.
  uploadFailures = 1; unreachable = 1
  capacityLimit = 2; profileFull = true
  state = await run(sourceId)
  assert.equal(state.status, 'blocked', state.message)
  assert.match(state.message, /店铺相册总空间已满/)
  assert.deepEqual([state.report.albumErrorCode, state.report.imageBatch, albumUploads, submits, profileCalls, addCalls], ['ALBUM_STORAGE_FULL', resumed.report.imageBatch, 2, 8, 1, 1])
  assert.equal(await resumeImageBlockedJobs(tenant), 0, 'shop-wide exhaustion does not keep creating albums')
  profileFull = false
  // Capacity was freed at shop level, but album 777 remains full. Bulk retry reuses the two pictures and switches albums.
  assert.deepEqual((await retry([sourceId])).json().data, { queued: [sourceId], skipped: [] })
  assert.deepEqual((await retry([sourceId])).json().data, { queued: [], skipped: [sourceId] })
  assert.equal((await job(sourceId)).report.imageBatch, resumed.report.imageBatch)
  state = await run(sourceId)
  assert.equal(state.status, 'queued', state.message); assert.match(state.message, /已生成并上传 8 张/)
  assert.equal(submits, 8, 'a retry does not generate again'); assert.equal(albumUploads, 8, 'the eight generated pictures')
  assert.equal(uploadAttempts, 3 + 1 + 8 + 2, 'the full album was rejected twice across the two rounds')
  assert.deepEqual([addCalls, profileCalls, uploadedTo], [2, 2, ['777', '777', ...Array(6).fill('778')]])
  assert.equal((await db.query('SELECT album_id FROM integration_1688_album_settings WHERE connection_id=$1', [connection.id])).rows[0].album_id, '778')
  const albumCounts = (await db.query('SELECT photo_album_id, count(*)::int AS count FROM image_assets WHERE collected_product_id=$1 GROUP BY 1 ORDER BY 1', [sourceId])).rows
  assert.deepEqual(albumCounts, [{ photo_album_id: '777', count: 2 }, { photo_album_id: '778', count: 6 }])
  const source = (await db.query('SELECT main_image_url,gallery_images,detail_images FROM collected_products WHERE id=$1', [sourceId])).rows[0]
  assert.equal(source.main_image_url, 'https://cbu01.alicdn.com/img/ibank/album-1.jpg', 'the 1688 首图 comes first')
  // 1688 order: 首图 first (not the white picture), the white picture fifth — the last of the five 1688 shows.
  const order = (await db.query("SELECT operation FROM image_assets WHERE collected_product_id=$1 AND applied_to->>'placement'='replace' ORDER BY (applied_to->>'index')::int", [sourceId])).rows.map(r => r.operation)
  assert.deepEqual(order, ['suite_hero', 'suite_selling', 'suite_scene', 'suite_spec', 'suite_white'])
  assert.equal(source.gallery_images.length, 5)
  assert.deepEqual(source.detail_images, [6, 7, 8].map(n => `https://cbu01.alicdn.com/img/ibank/album-${n}.jpg`))
  await db.query('INSERT INTO shop_detail_append_settings(connection_id,enabled,updated_by)VALUES($1,true,$2)',[connection.id,actor])
  await db.query("INSERT INTO shop_detail_append_images(connection_id,name,photo_url,width,height,position,created_by)VALUES($1,'公司介绍',$2,790,1800,0,$3)",[connection.id,cdn('static-company-tail'),actor])
  state = await run(sourceId)
  assert.equal(state.status, 'published', state.message)
  const body = JSON.stringify(published)
  assert.ok(body.includes('album-1.jpg') && body.includes('album-8.jpg')); assert.ok(!body.includes('main-mark') && !body.includes('detail-ok'), 'only the new pictures')
  // The SKU picture is copied into the album (not regenerated) and shown on the colour value; minimum order = first tier.
  assert.equal(albumUploads, 9)
  assert.equal((await db.query('SELECT v.image_url FROM product_variants v JOIN collected_products p ON p.product_id=v.product_id WHERE p.id=$1', [sourceId])).rows[0].image_url, 'https://cbu01.alicdn.com/img/ibank/album-9.jpg')
  assert.deepEqual(published.formValues.saleProp['p-3216'], [{ value: -1, text: '黑色', custom: true, imgUrl: 'img/ibank/album-9.jpg' }])
  assert.equal(published.formValues.skuTable[0].sku_props[0].value, -1)
  assert.equal(published.formValues.catProp['p-brand'], '拓洋', 'the destination brand goes into the platform form')
  assert.equal(published.formValues.beginAmount, 2, 'the minimum order matches the first quantity tier')
  // The source's 件重尺 (heaviest SKU, sides longest first) is used, not the shop template.
  assert.deepEqual(published.formValues.officialLogistics.offerInfo, { weight: 80, length: 4.5, width: 3, height: 3, volume: 40.5 })
  assert.deepEqual(state.report.package, { weightG: 80, sizeMm: [45, 30, 30] })
  assert.deepEqual(state.report.skuPictures, { uploaded: 1, failed: 0 })
  assert.equal(visionCalls, before, 'nothing was screened: originals, generated pictures and the final check all skipped')
  assert.equal(state.report.imagesUnchecked, true)
  // Eight modified main/detail pictures cost 16; neither a rehosted SKU nor a static shop template is charged.
  assert.ok(published.formValues.description.detailList[0].content.includes('static-company-tail.jpg'))
  assert.equal((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1', [actor])).rows[0].credits, 984)
  assert.deepEqual((await db.query("SELECT reason,delta FROM team_credit_ledger WHERE owner_user_id=$1", [actor])).rows, [{ reason: 'publish', delta: -16 }])
  // The collected ladder is the quantity quote (three tiers at most); the platform's description structure is kept.
  assert.deepEqual(published.formValues.priceRange, [{ pricerange_beginAmount: 2, pricerange_price: 39 }, { pricerange_beginAmount: 10, pricerange_price: 35 }, { pricerange_beginAmount: 50, pricerange_price: 30 }])
  assert.deepEqual([published.formValues.description.smartDetail, published.formValues.description.sizeTableDescriptionBlackIdList], [{ kept: true }, '[1]'])
  assert.match(published.formValues.description.detailList[0].content, /album-6\.jpg[\s\S]*album-8\.jpg/, 'the generated detail pictures are in the text')
  assert.equal(albumUploads, 9, 'nothing is uploaded twice')
  assert.equal(uploadedTo.at(-1), '778', 'the SKU image uses the current album')
  // A shop that already has the album (e.g. settings lost) finds it by name instead of creating another.
  const { ensureAlbum, rehostToAlbum } = await import('../server/integrations/image-album.js')
  const ctx = { tenantId: tenant, actorId: actor, requestId: randomUUID() }
  const second = await saveConnection(tenant, actor, { aliId: `queue-pets-${randomUUID()}`, resource_owner: '义乌市智珀宠物', access_token: 'fixture', expires_in: 36000 })
  await db.query("INSERT INTO brands(tenant_id,connection_id,name,is_default,rights_confirmed_at) VALUES($1,$2,'智珀',true,now())", [tenant, second.id])
  await db.query('INSERT INTO integration_1688_agent_settings(connection_id,tenant_id,enabled)VALUES($1,$2,true)', [second.id, tenant])
  await db.query('INSERT INTO integration_1688_collection_queue_settings(connection_id,tenant_id,enabled)VALUES($1,$2,true)', [second.id, tenant])
  const pauseUpload = async (shopId: string, message: string, report: Record<string, unknown> = {}, status = 'blocked') => {
    const id = await collect(shopId)
    await db.query("UPDATE collected_products SET processing_status='failed',updated_at=now() WHERE id=$1", [id])
    await db.query("UPDATE integration_1688_collection_queue_jobs SET status=$2,message=$3,report=$4,attempts=2 WHERE collected_product_id=$1", [id, status, message, report])
    return id
  }
  const oldFullMessage = 'AI 新图上传店铺相册失败：1688 接口调用失败（13），请检查接口权限或重新授权。'
  const fullMessage = 'AI 新图上传店铺相册失败：目标相册的图片数量已满（1688 错误码 13）。'
  const historicalBatch = randomUUID()
  const historical = await pauseUpload(connection.id, fullMessage, { albumErrorCode: '13', imageBatch: historicalBatch, uploadRounds: 2, imageWaitSince: '2025-01-01' })
  const legacyBlocked = await pauseUpload(connection.id, oldFullMessage, {}, 'failed')
  const otherShop = await pauseUpload(second.id, fullMessage, { albumErrorCode: '13' })
  const fullShop = await pauseUpload(connection.id, oldFullMessage, { albumErrorCode: 'ALBUM_STORAGE_FULL' })
  const otherError = await pauseUpload(connection.id, oldFullMessage.replace('（13）', '（31）'))
  const unknown = await pauseUpload(connection.id, fullMessage, { albumErrorCode: '13' }, 'unknown')
  assert.equal(await resumeImageBlockedJobs(tenant), 0, 'capacity errors are excluded from periodic retries')
  fullAlbums.add('778')
  const parallel = await Promise.all(['parallel-one.jpg', 'parallel-two.jpg'].map(name => rehostToAlbum(ctx, connection.id, '778', cdn('sku-mark'), name)))
  assert.equal(new Set(parallel).size, 2)
  assert.deepEqual([addCalls, profileCalls, uploadedTo.slice(-2)], [3, 3, ['779', '779']], 'concurrent uploaders share one new album')
  const recovered = await job(historical)
  assert.deepEqual([recovered.status, recovered.attempts, recovered.actor_id, recovered.report, (await job(legacyBlocked)).status],
    ['queued', 0, actor, { imageBatch: historicalBatch, resumeAlbumUpload: true }, 'queued'])
  assert.match(recovered.message, /新相册已验证.*已重新入队续传/)
  const recoveredSource = (await db.query('SELECT updated_at,processing_status FROM collected_products WHERE id=$1', [historical])).rows[0]
  assert.deepEqual([recovered.source_updated_at, recoveredSource.processing_status], [recoveredSource.updated_at, 'ai_processing'])
  assert.deepEqual(await Promise.all([otherShop, fullShop, otherError, unknown, sourceId].map(async id => (await job(id)).status)),
    ['blocked', 'blocked', 'blocked', 'unknown', 'published'])
  const delayed = await pauseUpload(connection.id, fullMessage)
  assert.equal(await resumeImageBlockedJobs(tenant), 0, 'a localized error also stays blocked without a structured code')
  await rehostToAlbum(ctx, connection.id, '779', cdn('sku-mark'), 'same-album.jpg')
  assert.equal((await job(delayed)).status, 'blocked', 'the verified album does not resume later jobs a second time')
  fullAlbums.add('779')
  lostAddReply = true
  await assert.rejects(rehostToAlbum(ctx, connection.id, '779', cdn('sku-mark'), 'lost-reply.jpg'), /网关暂时无法连接/)
  assert.equal(await ensureAlbum(ctx, connection.id), '779', 'an unconfirmed creation cannot move the pointer')
  unreachable = 3
  await assert.rejects(rehostToAlbum(ctx, connection.id, '779', cdn('sku-mark'), 'unreachable.jpg'), /图片地址暂时打不开/)
  assert.equal(await ensureAlbum(ctx, connection.id), '780', 'the created album is recovered by name')
  assert.equal((await job(delayed)).status, 'blocked', 'the new album needs a usable photo before any job resumes')
  await rehostToAlbum(ctx, connection.id, '779', cdn('sku-mark'), 'lost-reply.jpg')
  assert.deepEqual([addCalls, uploadedTo.at(-1), (await job(delayed)).status], [4, '780', 'queued'], 'a later upload confirms the same replacement album')
  await db.query('DELETE FROM integration_1688_album_settings WHERE connection_id=$1', [connection.id])
  assert.equal(await ensureAlbum(ctx, connection.id), '777')
  assert.equal(addCalls, 4, 'found by name, not created again')
  const { prepareCustomHeroFrame } = await import('../server/integrations/hero-reference-frame.js')
  const template = await sharp(png).extend({ top: 48, bottom: 96, left: 16, right: 32, background: '#244973' }).png().toBuffer()
  const { frame, insets } = await prepareCustomHeroFrame(template, 848, 944)
  assert.ok(insets)
  const customKey = await workshop.storeImage(tenant, randomUUID(), frame)
  const active = (await db.query("INSERT INTO image_shop_hero_custom_templates(connection_id,name,storage_key,frame_insets) VALUES($1,'宠物首图',$2,$3) RETURNING id", [second.id, customKey, insets])).rows[0].id
  await db.query("INSERT INTO image_shop_hero_templates(connection_id,mode,active_template_id,hero_origin) VALUES($1,'custom-v1',$2,'浙江义乌')", [second.id, active])
  const secondSource = await collect(second.id)
  const routed = await run(secondSource)
  assert.equal(routed.connection_id, second.id)
  const secondHero = (await db.query("SELECT options,prompt FROM image_assets WHERE batch_id=$1 AND operation='suite_hero'", [routed.report.imageBatch])).rows[0]
  assert.deepEqual([secondHero.options.heroFrame, secondHero.options.heroFrameKey, secondHero.options.heroShopId], ['custom-v1', customKey, second.id])
  assert.deepEqual(secondHero.options.heroFrameInsets, insets)
  assert.doesNotMatch(secondHero.prompt, /深蓝黑渐变/)
  assert.match(secondHero.prompt, /产地：浙江义乌/)
  const secondSelling = (await db.query("SELECT prompt FROM image_assets WHERE batch_id=$1 AND operation='suite_selling'", [routed.report.imageBatch])).rows[0]
  assert.match(secondSelling.prompt, /品牌名“智珀”/)
  assert.doesNotMatch(secondSelling.prompt, /拓洋|浙江义乌/)
  // Resetting the report simulates requeueing a product to a different shop. The old batch cannot follow it.
  await db.query("UPDATE integration_1688_collection_queue_jobs SET connection_id=$2,report='{}' WHERE id=$1", [routed.id, connection.id])
  const rerouted = await run(secondSource)
  assert.notEqual(rerouted.report.imageBatch, routed.report.imageBatch)
  const reroutedFrame = (await db.query("SELECT options->>'heroFrame' AS frame FROM image_assets WHERE batch_id=$1 AND operation='suite_hero'", [rerouted.report.imageBatch])).rows[0]
  assert.equal(reroutedFrame.frame, 'tuoyang-v1')
  // A rejected spec picture is retried alone while the listing waits, then automatically continues through publishing.
  await drain(); await drain() // finish the template-routing batches above
  fullAlbums.clear(); capacityLimit = null
  await db.query("UPDATE integration_1688_album_settings SET album_id='780' WHERE connection_id=$1", [connection.id])
  const retrySource = await collect(connection.id), submissionsBeforeRetry = submits
  const retryJob = await run(retrySource)
  await db.query("UPDATE image_assets SET next_poll_at=now() WHERE collected_product_id=$1", [retrySource])
  await workshop.runImageWorkerOnce() // submit all eight pictures
  const spec = (await db.query("SELECT * FROM image_assets WHERE collected_product_id=$1 AND operation='suite_spec'", [retrySource])).rows[0]
  failedTasks.add(spec.task_id)
  await db.query("UPDATE image_assets SET next_poll_at=now() WHERE collected_product_id=$1", [retrySource])
  await workshop.runImageWorkerOnce() // seven completed, spec rejected
  const inRetry = (await db.query('SELECT * FROM image_assets WHERE id=$1', [spec.id])).rows[0]
  assert.deepEqual([inRetry.status, inRetry.task_id, inRetry.attempts], ['pending', null, 1])
  const waitingForRetry = await run(retrySource)
  assert.equal(waitingForRetry.status, 'queued', waitingForRetry.message)
  assert.equal(waitingForRetry.report.imageBatch, retryJob.report.imageBatch)
  assert.match(waitingForRetry.message, /正在自动重试.*继续上架/)
  assert.doesNotMatch(waitingForRetry.message, /保存未成功/)
  await drain()
  assert.equal(submits - submissionsBeforeRetry, 9, 'eight originals plus only the rejected spec picture')
  const retriedRows = (await db.query('SELECT id,status,attempts FROM image_assets WHERE collected_product_id=$1', [retrySource])).rows
  assert.equal(retriedRows.length, 8)
  assert.ok(retriedRows.every(r => r.status === 'completed'))
  assert.equal(retriedRows.find(r => r.id === spec.id).attempts, 2)
  assert.ok(retriedRows.filter(r => r.id !== spec.id).every(r => r.attempts === 1), 'successful pictures are reused')
  assert.equal((await run(retrySource)).report.generatedImages, 8, 'resumed without a manual requeue')
  publishOfferId = '990002'
  const retryPublished = await run(retrySource)
  assert.equal(retryPublished.status, 'published', retryPublished.message)
  assert.equal(submits - submissionsBeforeRetry, 9, 'upload and publishing do not regenerate pictures')

  // Optional SKU restyling: distinct originals only, exact variant mapping, consistency rejection and storage retry.
  const imageConfig = async () => (await api('GET','/api/image-workshop/settings')).json().data
  const setSkuRestyle = async (on:boolean) => {
    const cfg=await imageConfig()
    const result=await api('PUT','/api/image-workshop/settings',{autoReplace:true,autoRestyleSku:on,revision:cfg.revision,confirmed:true})
    assert.equal(result.statusCode,200,result.body)
    return result.json().data
  }
  assert.equal((await imageConfig()).auto_restyle_sku,false,'default preserves SKU originals')
  await setSkuRestyle(true)
  const skuSource=await collect(connection.id)
  const addVariant=async (id:string,position:number,label:string,url:string|null)=>db.query(`INSERT INTO collected_product_variants(tenant_id,collected_product_id,position,label,attributes,image_url,price,stock)
    VALUES($1,$2,$3,$4,$5,$6,39,10) RETURNING id`,[tenant,id,position,label,JSON.stringify({颜色:label}),url])
  await addVariant(skuSource,1,'白色',cdn('sku-white'))
  await addVariant(skuSource,2,'黑色加量装',cdn('sku-mark'))
  await addVariant(skuSource,3,'透明款',null)
  const beforeSkuSubmits=submits, beforeSkuVision=visionCalls
  const originalSkuRows=(await db.query('SELECT * FROM collected_product_variants WHERE collected_product_id=$1 ORDER BY position',[skuSource])).rows
  const savedSkuBalance=Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits)
  await db.query('UPDATE team_ai_settings SET credits=19 WHERE owner_user_id=$1',[actor])
  const shortSku=await run(skuSource)
  assert.equal(shortSku.status,'blocked');assert.match(shortSku.message,/10 张图片.*需 20 积分，当前剩余 19/)
  assert.equal(submits,beforeSkuSubmits,'SKU pictures are included in the pre-generation budget')
  await db.query('UPDATE team_ai_settings SET credits=$2 WHERE owner_user_id=$1',[actor,savedSkuBalance])
  assert.deepEqual((await retry([skuSource])).json().data.queued,[skuSource])
  const skuJob=await run(skuSource)
  assert.equal(skuJob.status,'queued',skuJob.message)
  assert.match(skuJob.message,/微调 2 张 SKU 图/)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM image_assets WHERE batch_id=$1',[skuJob.report.imageBatch])).rows[0].n,10)
  await db.query(`UPDATE image_assets SET prompt='旧版测试：原样保留文案',options=options||'{"skuRestyleVersion":"3"}'::jsonb
    WHERE batch_id=$1 AND operation='sku_restyle' AND source_url=$2`,[skuJob.report.imageBatch,cdn('sku-mark')])
  await setSkuRestyle(false) // changing the setting cannot change an in-flight batch
  for(let i=0;i<8;i++)await drain()
  const skuAssets=(await db.query("SELECT * FROM image_assets WHERE collected_product_id=$1 AND operation='sku_restyle' ORDER BY source_url",[skuSource])).rows
  assert.equal(skuAssets.length,2)
  assert.ok(skuAssets.every(a=>a.status==='completed'))
  assert.ok(skuAssets.every(a=>a.options.skuRestyleVersion==='4'&&a.prompt.includes('重新设计一版电商展示图')))
  assert.ok(skuAssets.every(a=>a.options.brand===undefined&&a.options.heroFrame===undefined))
  const black=skuAssets.find(a=>a.source_url===cdn('sku-mark')),white=skuAssets.find(a=>a.source_url===cdn('sku-white'))
  assert.deepEqual([black.attempts,white.attempts],[1,1],'similarity does not trigger a second paid generation')
  assert.match(black.findings.reason,/有色背景重新构图/)
  assert.doesNotMatch(white.findings.reason,/有色背景重新构图/,'keep a visibly changed model result')
  const blackPixels=await sharp(objects.get(black.oss_key)!).removeAlpha().raw().toBuffer()
  const whitePixels=await sharp(objects.get(white.oss_key)!).removeAlpha().raw().toBuffer()
  const center=(400*800+400)*3
  assert.deepEqual([...blackPixels.subarray(center,center+3)],[207,216,220],'the source content keeps its color')
  assert.deepEqual([...blackPixels.subarray(-3)],[117,146,169],'the near-copy receives a visible new canvas')
  assert.deepEqual([...whitePixels.subarray(-3)],[207,216,220],'an edited result is published without an extra frame')
  const {skuPresentation}=await import('../server/integrations/sku-image-restyle.js')
  const recompressed=await sharp(png).jpeg({quality:64}).toBuffer()
  assert.equal((await skuPresentation({png,width:800,height:800},recompressed)).layoutAdded,true,'encoding changes do not count as visual changes')
  assert.equal((await skuPresentation({png,width:800,height:800},null)).layoutAdded,true,'an unavailable original does not block visual changes')
  const copyBlock=await sharp({create:{width:120,height:80,channels:3,background:'#202020'}}).png().toBuffer()
  const withCopy=await sharp(png).composite([{input:copyBlock,left:340,top:360}]).png().toBuffer()
  for(const [edited,reference,pixel] of [[png,withCopy,[207,216,220]],[withCopy,png,[32,32,32]]] as const) {
    const laidOut=await skuPresentation({png:edited,width:800,height:800},reference)
    assert.equal(laidOut.layoutAdded,true,'a localized copy edit can still receive the larger layout change')
    const pixels=await sharp(laidOut.png).removeAlpha().raw().toBuffer()
    assert.deepEqual([...pixels.subarray(center,center+3)],pixel,'the fallback keeps both added and removed copy from the model')
  }
  assert.equal(visionCalls,beforeSkuVision,'SKU pictures skip automatic visual review')
  assert.deepEqual(black.options.skuVariantIds.slice().sort(),[originalSkuRows[0].id,originalSkuRows[2].id].sort())
  assert.deepEqual(white.options.skuVariantIds,[originalSkuRows[1].id])
  assert.equal(submits-beforeSkuSubmits,10,'eight main/detail plus two SKU originals')
  const skuSubmissions=submissions.slice(beforeSkuSubmits).filter(s=>s.body.prompt.includes('重新设计一版电商展示图'))
  assert.equal(skuSubmissions.length,2)
  assert.ok(skuSubmissions.every(s=>s.body.image_urls.length===1&&[cdn('sku-mark'),cdn('sku-white')].includes(s.body.image_urls[0])))
  assert.ok(skuSubmissions.every(s=>/至少一处一眼可见/.test(s.body.prompt)&&/拍摄视角、构图、光影/.test(s.body.prompt)
    &&/合理删除促销语/.test(s.body.prompt)&&/重写或添加简短文字/.test(s.body.prompt)&&/同一款实物/.test(s.body.prompt)))
  skuUploadFailures=3
  const beforeSkuUpload=albumUploads
  const uploadingSku=await run(skuSource)
  assert.equal(uploadingSku.status,'queued',uploadingSku.message)
  assert.match(uploadingSku.message,/稍后自动重试/)
  assert.equal(albumUploads-beforeSkuUpload,8,'successful main/detail uploads survive a SKU upload timeout')
  const appliedSku=await run(skuSource)
  assert.equal(appliedSku.report.generatedImages,10)
  assert.equal(appliedSku.report.generatedSkuImages,2)
  assert.equal(appliedSku.report.imageBatch,skuJob.report.imageBatch)
  assert.equal(albumUploads-beforeSkuUpload,10,'only unfinished SKU uploads are repeated')
  publishOfferId='990003'
  const beforeSkuCredits=Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits)
  const skuPublished=await run(skuSource)
  assert.equal(skuPublished.status,'published',skuPublished.message)
  assert.equal(Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits),beforeSkuCredits-20,'eight main/detail plus two unique SKU images cost twenty')
  const finalVariants=(await db.query('SELECT source_variant_id,image_url FROM product_variants WHERE product_id=$1 ORDER BY position',[skuPublished.product_id])).rows
  const map=appliedSku.report.skuImageMap
  assert.deepEqual(finalVariants.map(v=>v.image_url),[map[cdn('sku-mark')],map[cdn('sku-white')],map[cdn('sku-mark')],null])
  assert.notEqual(map[cdn('sku-mark')],map[cdn('sku-white')])
  assert.equal((await api('POST',`/api/image-workshop/assets/${black.id}/revert`,{})).json().error,'NOT_MAIN_IMAGE')
  const publicSku=(await api('GET',`/api/image-workshop/assets?ids=${black.id}`)).json().data[0]
  assert.equal(publicSku.options.skuTextModel,undefined);assert.equal(publicSku.options.skuVariants,undefined)
  assert.match(publicSku.label,/SKU 图微调/)
  assert.ok(finalVariants.every((v,i)=>v.source_variant_id===originalSkuRows[i].id))
  assert.deepEqual((await db.query('SELECT image_url FROM collected_product_variants WHERE collected_product_id=$1 ORDER BY position',[skuSource])).rows.map(r=>r.image_url),originalSkuRows.map(r=>r.image_url),'keep the collected originals for traceability')
  assert.equal((await db.query("SELECT jsonb_array_length(detail_images) AS n FROM collected_products WHERE id=$1",[skuSource])).rows[0].n,3,'SKU assets cannot enter the detail gallery')
  assert.equal(submits-beforeSkuSubmits,10,'publication reuses the completed SKU pictures')

  // Enabling the switch does not add SKU tasks to a batch that started with it off.
  const oldPolicy=await collect(connection.id),oldPolicyJob=await run(oldPolicy)
  await setSkuRestyle(true)
  assert.equal((await run(oldPolicy)).report.imageBatch,oldPolicyJob.report.imageBatch)
  assert.equal((await db.query("SELECT count(*)::int AS n FROM image_assets WHERE collected_product_id=$1 AND operation='sku_restyle'",[oldPolicy])).rows[0].n,0)
  await drain();await drain()

  // Recover both kinds of old review-only failures, even when the job used up its usual retry budget.
  const legacySource=await collect(connection.id)
  await addVariant(legacySource,1,'白色',cdn('sku-white'))
  const legacyBatch=(await run(legacySource)).report.imageBatch
  for(let i=0;i<5;i++)await drain()
  const [saved, providerOnly]=(await db.query("SELECT id,oss_key,task_id FROM image_assets WHERE batch_id=$1 AND operation='sku_restyle' ORDER BY source_url",[legacyBatch])).rows
  await db.query("UPDATE image_assets SET status='failed',oss_key=NULL,error='SKU 图微调未通过一致性校验：角度没有变化。' WHERE id=$1",[saved.id])
  await db.query("UPDATE image_assets SET status='failed',oss_key=NULL,error='SKU 图一致性校验暂未完成。' WHERE id=$1",[providerOnly.id])
  objects.delete(providerOnly.oss_key)
  await db.query(`UPDATE integration_1688_collection_queue_jobs SET status='blocked',updated_at=now()-interval '5 days',
    message='AI 生图失败：SKU 图微调未通过一致性校验：角度没有变化。',
    report=report||'{"autoResumes":3}'::jsonb WHERE collected_product_id=$1`,[legacySource])
  const beforeRecoverySubmits=submits, beforeRecoveryPolls=taskPolls.length
  assert.equal(await resumeImageBlockedJobs(tenant),1)
  assert.equal((await job(legacySource)).report.skuReviewResumed,true)
  assert.equal(await resumeImageBlockedJobs(tenant),0,'an already requeued review failure is left alone')
  assert.match((await run(legacySource)).message,/重新保存/)
  for(let i=0;i<5;i++)await drain()
  assert.deepEqual(taskPolls.slice(beforeRecoveryPolls),[providerOnly.task_id],'local recovery uses the saved file and missing files reuse the original provider task')
  assert.equal(submits,beforeRecoverySubmits,'legacy review recovery does not pay for new generation')
  assert.equal((await run(legacySource)).report.imageBatch,legacyBatch)
  publishOfferId='990006'
  assert.equal((await run(legacySource)).status,'published')

  // Editing SKU identity during the album upload cannot apply a stale picture-to-variant mapping.
  const editedSource=await collect(connection.id)
  await run(editedSource)
  for(let i=0;i<5;i++)await drain()
  skuEditOnUpload=editedSource
  const editedJob=await run(editedSource)
  assert.equal(editedJob.status,'blocked')
  assert.match(editedJob.message,/SKU 资料已变化/)
  assert.equal((await db.query('SELECT main_image_url FROM collected_products WHERE id=$1',[editedSource])).rows[0].main_image_url,cdn('main-mark'),'applying all generated images rolls back on a changed SKU')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM image_assets WHERE collected_product_id=$1 AND applied_to IS NOT NULL',[editedSource])).rows[0].n,0)

  // No paid generation starts when more SKU originals exist than the supported limit.
  const tooMany=await collect(connection.id),beforeLimitSubmits=submits
  for(let i=1;i<=30;i++)await addVariant(tooMany,i,`款式${i}`,cdn(`sku-${i}`))
  const limited=await run(tooMany)
  assert.equal(limited.status,'blocked');assert.match(limited.message,/最多支持 30 张/)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM image_assets WHERE collected_product_id=$1',[tooMany])).rows[0].n,0)
  assert.equal(submits,beforeLimitSubmits)

  // Initial creation can time out and uploads can return 11. Keep the generated batch and wait within a fixed budget.
  await setSkuRestyle(false)
  const initialSource=await collect(connection.id),initialSubmits=submits
  const newReference='https://new-cdn.example.com/new-main.webp'
  await db.query('UPDATE collected_products SET detail_images=$2,main_image_url=$3 WHERE id=$1',[initialSource,JSON.stringify(['https://gw.alicdn.com/img/detail.png']),newReference])
  await db.query('UPDATE integration_1688_collection_queue_jobs j SET source_updated_at=p.updated_at FROM collected_products p WHERE j.collected_product_id=p.id AND p.id=$1',[initialSource])
  const initialBatch=(await run(initialSource)).report.imageBatch
  assert.equal((await db.query("SELECT reference_urls FROM image_assets WHERE batch_id=$1 AND operation='suite_hero'",[initialBatch])).rows[0].reference_urls[0],newReference)
  for(let i=0;i<5;i++)await drain()
  const initialBalance=Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits)
  await db.query('DELETE FROM integration_1688_album_settings WHERE connection_id=$1',[connection.id])
  albums=[];lostAddReply=true
  const creationsBeforeInit=addCalls
  let initializing=await run(initialSource)
  assert.equal(initializing.status,'queued');assert.match(initializing.message,/相册初始化暂未完成/)
  assert.equal(initializing.report.uploadRounds,1)
  missingUploadFailures=9
  for(let round=2;round<=4;round++){
    initializing=await run(initialSource)
    assert.equal(initializing.report.uploadRounds,round)
    assert.equal(initializing.status,round===4?'blocked':'queued')
    assert.equal(initializing.report.imageBatch,initialBatch)
  }
  assert.equal(initializing.report.albumErrorCode,'11')
  assert.equal(addCalls,creationsBeforeInit+1,'a lost creation reply and propagation lag never create duplicate albums')
  assert.equal(submits-initialSubmits,8,'album retries reuse the eight completed pictures')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM image_assets WHERE batch_id=$1 AND photo_status IS NOT NULL',[initialBatch])).rows[0].n,0,'a definite rejection leaves no uncertain uploads')
  assert.equal(Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits),initialBalance,'no listing fee on initialization failure')

  // A later collected product succeeds, confirming the album and resuming the original source automatically.
  const laterSource=await collect(connection.id)
  await run(laterSource)
  for(let i=0;i<5;i++)await drain()
  assert.equal((await run(laterSource)).report.generatedImages,8)
  const initialResumed=await job(initialSource)
  assert.deepEqual([initialResumed.status,initialResumed.report.imageBatch,initialResumed.report.resumeAlbumUpload,initialResumed.report.autoResumes],['queued',initialBatch,true,1])
  publishOfferId='990004'
  assert.equal((await run(laterSource)).status,'published')
  assert.equal((await run(initialSource)).report.generatedImages,8)
  publishOfferId='990005'
  assert.equal((await run(initialSource)).status,'published')
  assert.equal(submits-initialSubmits,16,'both products generate once despite initialization, upload and queue retries')
  assert.equal(Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits),initialBalance-32,'each listing charges for exactly eight changed pictures once')

  // A newly re-collected source cannot reuse old pictures just because shop and template still match.
  await setSkuRestyle(false)
  const recollectedSource=await collect(connection.id),originalBatch=(await run(recollectedSource)).report.imageBatch
  await db.query("UPDATE collected_products SET collected_at=now()+interval '1 millisecond' WHERE id=$1",[recollectedSource])
  await db.query("UPDATE integration_1688_collection_queue_jobs SET report='{}' WHERE collected_product_id=$1",[recollectedSource])
  const freshBatch=(await run(recollectedSource)).report.imageBatch
  assert.ok(freshBatch);assert.notEqual(freshBatch,originalBatch,'only a current collection snapshot can reuse its images')

  console.log(JSON.stringify({ originalsPublishedUnchecked: 'ok', generatesEight: 'ok', shopTemplates: 'ok', albumFailureStops: 'ok', albumCreatedOnce: 'ok', albumFoundByName: 'ok', albumRolloverRecovery: 'ok', albumInitializationRetry: 'ok', missingAlbumQueueRecovery: 'ok', newCdnReferences: 'ok', retryReusesBatch: 'ok', recollectionStartsNewBatch: 'ok', publishedUnchecked: 'ok', skuAsCollected: 'ok', skuRestyle: 'ok', skuMapping: 'ok', skuPublishedUnchecked: 'ok', legacySkuReviewRecovery: 'ok', skuUploadResume: 'ok', skuPolicySnapshot: 'ok', skuLimit: 'ok', heroCopy: 'ok', sourcePackage: 'ok', generationRetried: 'ok', retryContinuesListing: 'ok', uploadRetried: 'ok', ossSavedAgain: 'ok', creditsChecked: 'ok', creditsCharged: 'ok', autoResume: 'ok', livePlatformWrites: 0 }))
} finally {
  globalThis.fetch = originalFetch
  Object.assign(OSS.prototype, originalOss)
  for (const id of tenants) { await db.query('DELETE FROM audit_logs WHERE tenant_id=$1', [id]); await db.query('DELETE FROM tenants WHERE id=$1', [id]) }
  await app.close()
  await db.end()
}
