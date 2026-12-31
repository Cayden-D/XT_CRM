import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// Teams (a top-level account with its sub-accounts): models and credits set by the super administrator, credits taken
// when a collected product is listed and given back when the platform refuses it. Every external service is mocked.
process.env.DASHSCOPE_API_KEY = 'team-credits-key'
process.env.DASHSCOPE_BASE_URL = 'https://dashscope.fixture.invalid/compatible-mode/v1'
process.env.APIMART_API_KEY = 'team-credits-apimart'
process.env.APIMART_BASE_URL = 'https://apimart.fixture.invalid/v1'
process.env.APIMART_POLL_MS = '0'
const [{ buildApp }, { db }, teams, qwen, apimart] = await Promise.all([import('../server/app.js'), import('../server/db.js'), import('../server/integrations/teams.js'), import('../server/llm/qwen.js'), import('../server/llm/apimart-image.js')])
const { saveConnection } = await import('../server/integrations/1688.js')

const sent: { url: string; body: any }[] = []
let publishOutcome: 'refused' | 'unknown' = 'refused', platformPublishes = 0
const originalFetch = globalThis.fetch
globalThis.fetch = async (input, init) => {
  const url = String(input)
  if(url.startsWith('https://gw.open.1688.com/openapi/')){
    assert.ok(url.includes('alibaba.new.product.add'),'unexpected platform API')
    platformPublishes++
    if(publishOutcome==='unknown')throw new TypeError('fixture connection lost after submission')
    return new Response(JSON.stringify({error_code:'FIXTURE_REFUSED',error_message:'fixture refusal'}),{status:200})
  }
  const body = init?.body ? JSON.parse(String(init.body)) : null
  sent.push({ url, body })
  const reply = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })
  if (url.endsWith('/chat/completions')) return reply({ model: body.model, choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] })
  if (url.endsWith('/images/generations')) return reply({ code: 200, data: [{ status: 'submitted', task_id: 'task_team_1' }] })
  if (url.includes('/tasks/')) return reply({ code: 200, data: { status: 'completed', result: { images: [{ url: ['https://upload.apimart.fixture/f/image/x.png'] }] } } })
  throw new Error(`unexpected request ${url}`)
}

const app = await buildApp()
const tenant = (await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id', ['团队额度测试', `teams-${randomUUID().slice(0, 8)}`])).rows[0].id as string
try {
  const user = async (name: string, role: string | null, parent: string | null = null) => {
    const id = (await db.query("INSERT INTO users(tenant_id,email,display_name,status,parent_user_id)VALUES($1,$2,$3,'active',$4)RETURNING id", [tenant, `${randomUUID()}@fixture.local`, name, parent])).rows[0].id as string
    if (role) {
      const roleId = (await db.query(`INSERT INTO roles(tenant_id,code,name,permissions) VALUES($1,$2,$2,'["*"]') ON CONFLICT(tenant_id,code) DO UPDATE SET name=excluded.name RETURNING id`, [tenant, role])).rows[0].id
      await db.query('INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)', [id, roleId])
    }
    return id
  }
  const owner = await user('超管', 'super_admin'), manager = await user('主管甲', 'sales_manager'), rep = await user('业务员甲', 'sales_rep', manager)
  const token = (sub: string, permissions: string[]) => app.jwt.sign({ sub, tenantId: tenant, email: 't', displayName: 't', roles: [], permissions })
  const call = (method: 'GET' | 'PATCH', url: string, sub: string, permissions: string[], payload?: object) => app.inject({ method, url, headers: { authorization: `Bearer ${token(sub, permissions)}` }, payload })

  // A sub-account belongs to the team of the account that opened it; a new team has no credits and the default models.
  const repTeam = await teams.teamOf(tenant, rep)
  assert.deepEqual([repTeam.ownerId, repTeam.unlimited, repTeam.credits, repTeam.imageModel], [manager, false, 0, 'gpt-image-2.5-flare'])
  assert.equal((await teams.teamOf(tenant, owner)).unlimited, true, 'the super administrator is not limited')

  // Only the super administrator sees and changes teams.
  assert.equal((await call('GET', '/api/users/teams', manager, ['user:manage_team'])).statusCode, 403)
  const listed = await call('GET', '/api/users/teams', owner, ['*'])
  assert.equal(listed.statusCode, 200, listed.body)
  assert.deepEqual(listed.json().data.map((t: { name: string }) => t.name).sort(), ['主管甲', '超管'].sort(), 'sub-accounts are members, not teams')
  assert.deepEqual(listed.json().imageModels.map((m: { id: string }) => m.id), ['gpt-image-2.5-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2'])
  assert.equal(listed.json().data.find((t: { name: string }) => t.name === '主管甲').members, 1)
  const changed = await call('PATCH', `/api/users/teams/${manager}`, owner, ['*'], { textModel: 'qwen3.7-plus', imageModel: 'gpt-image-2', delta: 25, note: '首充' })
  assert.equal(changed.statusCode, 200, changed.body)
  assert.deepEqual([changed.json().data.credits, changed.json().data.textModel, changed.json().data.imageModel], [25, 'qwen3.7-plus', 'gpt-image-2'])
  assert.equal((await call('PATCH', `/api/users/teams/${manager}`, owner, ['*'], { delta: -30 })).statusCode, 400, 'never below zero')
  assert.equal((await call('PATCH', `/api/users/teams/${rep}`, owner, ['*'], { delta: 5 })).statusCode, 404, 'a sub-account is not a team')
  assert.equal((await call('PATCH', `/api/users/teams/${manager}`, owner, ['*'], { textModel: 'gpt-4' })).statusCode, 400)
  const own = await call('GET', '/api/users/team', rep, [])
  assert.deepEqual(own.json().data, { name: '主管甲', unlimited: false, credits: 25, perImage: 2 }, 'members see their team credits')

  // The team's text model is used for its work; calls with an explicit model keep it.
  sent.length = 0
  await qwen.withTextModel((await teams.teamOf(tenant, rep)).textModel, () => qwen.generateQwenText({ messages: [{ role: 'user', content: 'hi' }] }))
  await qwen.generateQwenText({ messages: [{ role: 'user', content: 'hi' }] })
  assert.deepEqual(sent.map(s => s.body.model), ['qwen3.7-plus', 'qwen3.8-flash'])

  // GPT-Image-2 is called without quality/output format; GPT-Image-2.5 keeps them.
  sent.length = 0
  await apimart.generateAndWait({ model: 'gpt-image-2', prompt: '白底图', imageUrls: ['https://cbu01.alicdn.com/img/ibank/a.jpg'] })
  await apimart.submitImageTask({ model: 'gpt-image-2.5-flare', prompt: '白底图', imageUrls: [], size: '1:1', resolution: '1k', quality: 'medium' })
  const [v2, v25] = sent.filter(s => s.url.endsWith('/images/generations')).map(s => s.body)
  assert.deepEqual([v2.model, v2.quality, v2.output_format, v2.image_urls.length], ['gpt-image-2', undefined, undefined, 1])
  assert.deepEqual([v25.quality, v25.output_format], ['medium', 'png'])

  // Ten modified pictures: five main, three detail and two SKU pictures. Shared SKU references count once.
  const product = async (collected: boolean) => {
    const id = (await db.query("INSERT INTO products(tenant_id,sku,name,base_price,base_currency,status)VALUES($1,$2,'测试产品',10,'CNY','active')RETURNING id", [tenant, `T-${randomUUID().slice(0, 8)}`])).rows[0].id as string
    if (collected) await db.query("INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,currency,product_id,collected_by)VALUES($1,'1688',$2,'https://detail.1688.com/offer/1.html','测试','CNY',$3,$4)", [tenant, randomUUID(), id, rep])
    return id
  }
  const charge = async (sub: string, productId: string, draftId: string) => {
    const client = await db.connect()
    try { await client.query('BEGIN'); const team = await teams.chargeListing(client, tenant, sub, productId, draftId); await client.query('COMMIT'); return team }
    catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  }
  const collected = await product(true)
  const sourceId=(await db.query('SELECT id FROM collected_products WHERE product_id=$1',[collected])).rows[0].id
  const connection = await saveConnection(tenant, manager, { aliId: `credits-${randomUUID()}`, access_token: 'fixture', expires_in: 36000 })
  const otherConnection=await saveConnection(tenant, manager, {aliId:`credits-other-${randomUUID()}`,access_token:'fixture',expires_in:36000})
  const url=(i:number)=>`https://cbu01.alicdn.com/img/ibank/credit-${i}.jpg`
  const values={title:'上架商品标题',primaryPicture:{imageList:[...Array.from({length:5},(_,i)=>({url:url(i)})),{url:url(11)},{url:url(12)}]},
    description:{detailList:[{content:[5,6,7].map(i=>`<p><img src="${url(i)}"></p>`).join('')}]},
    saleProp:{color:[{imgUrl:'img/ibank/credit-8.jpg'},{imgUrl:url(9)},{imgUrl:'https://cbu02.alicdn.com/img/ibank/credit-8.jpg?x=1'}]},
    skuTable:[{image:url(8)},{sku_picture_url:url(10)}],metadata:{image:url(10)}}
  const draftId = (await db.query(`INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body)
    VALUES($1,$2,$3,'101','cbu','{}',$4) RETURNING id`, [tenant, connection.id, collected,JSON.stringify({formValues:values})])).rows[0].id
  const assetIds:string[]=[]
  for(let i=0;i<13;i++)assetIds.push((await db.query(`INSERT INTO image_assets(tenant_id,collected_product_id,operation,provider,status,photo_status,photo_connection_id,photo_url,applied_to)
    VALUES($1,$2,$3,'local',$4,'uploaded',$5,$6,$7)RETURNING id`,[tenant,sourceId,i<5?'suite_white':i<8?'suite_detail':'sku_restyle',i===11?'failed':'completed',i===12?otherConnection.id:connection.id,url(i),JSON.stringify({collectedProductId:sourceId,placement:i<5?'replace':i<8?'detail':'sku',productId:null})])).rows[0].id)
  const bill=await teams.listingImageBill(db,tenant,collected,draftId)
  assert.equal(bill.imageCount,10,'unused, failed and other-shop assets do not count')
  assert.deepEqual(new Set(bill.assetIds),new Set(assetIds.slice(0,10)))
  assert.equal(await charge(rep, collected, draftId), manager)
  await Promise.all([charge(rep,collected,draftId),charge(rep,collected,draftId)])
  assert.equal((await teams.teamOf(tenant, rep)).credits, 5,'concurrent retries never debit the outstanding bill twice')
  await assert.rejects(teams.requireListingCredits(tenant, rep,10), /团队积分不足.*10 张图片.*需 20 积分，当前剩余 5/)
  assert.equal(await charge(rep, await product(false),randomUUID()), null, 'a product added by hand keeps its previous free behavior')
  assert.equal(await charge(owner, collected,randomUUID()), null, 'the super administrator is not charged')
  const savedBill=(await db.query("SELECT delta,image_count,credits_per_image,image_asset_ids FROM team_credit_ledger WHERE ref_id=$1 AND reason='publish'",[draftId])).rows[0]
  assert.deepEqual([savedBill.delta,savedBill.image_count,savedBill.credits_per_image],[-20,10,2])
  assert.equal(savedBill.image_asset_ids.length,10)
  await assert.rejects(teams.refundListing(tenant, manager, randomUUID(), draftId), { code: '23503' }, 'a failed ledger insert rolls back the credit refund')
  assert.equal((await teams.teamOf(tenant, rep)).credits, 5)
  await Promise.all([teams.refundListing(tenant,manager,rep,draftId),teams.refundListing(tenant,manager,rep,draftId)])
  assert.equal((await teams.teamOf(tenant, rep)).credits, 25,'refund uses the original twenty-credit debit exactly once')
  assert.deepEqual((await db.query('SELECT reason,delta,balance_after FROM team_credit_ledger WHERE owner_user_id=$1 ORDER BY created_at', [manager])).rows.map(r => [r.reason, r.delta, r.balance_after]),
    [['adjust', 25, 25], ['publish', -20, 5], ['refund', 20, 25]])

  const creditPath = '/api/users/team/credits'
  assert.equal((await app.inject({ method: 'GET', url: creditPath })).statusCode, 401)
  assert.equal((await call('GET', creditPath, rep, ['integration:publish'])).statusCode, 403)
  assert.equal((await call('GET', creditPath + '?pageSize=51', manager, ['user:manage_team'])).statusCode, 400)
  const response = await call('GET', creditPath + '?pageSize=2', manager, ['user:manage_team'])
  assert.equal(response.statusCode, 200, response.body)
  assert.equal(response.headers['cache-control'], 'no-store')
  const { data: activity } = response.json()
  assert.deepEqual([activity.name, activity.credits, activity.total, activity.page, activity.pageSize], ['主管甲', 25, 3, 1, 2])
  assert.deepEqual(activity.ledger.map((row: any) => [row.reason, row.delta, row.balance_after, row.actor_name, row.product_title]),
    [['refund', 20, 25, '业务员甲', '上架商品标题'], ['publish', -20, 5, '业务员甲', '上架商品标题']])
  const last = (await call('GET', creditPath + '?pageSize=2&page=9', manager, ['user:manage_team'])).json().data
  assert.equal(last.page, 2)
  assert.deepEqual(last.ledger.map((row: any) => [row.reason, row.product_title, row.note]), [['adjust', null, '首充']])
  const otherAdmin = await user('管理员乙', 'admin')
  await teams.updateTeam(tenant, otherAdmin, owner, { delta: 100, note: '管理员乙的额度' })
  const other = (await call('GET', creditPath, otherAdmin, ['integration:*'])).json().data
  assert.deepEqual([other.name, other.credits, other.total, other.ledger[0].note], ['管理员乙', 100, 1, '管理员乙的额度'])
  const root = (await call('GET', creditPath, owner, ['*'])).json().data
  assert.deepEqual([root.name, root.unlimited, root.ledger], ['超管', true, []])

  // No modified pictures costs zero; unrelated reports/URLs cannot invent a debit.
  await db.query('UPDATE integration_1688_publish_drafts SET data_body=$2 WHERE id=$1',[draftId,JSON.stringify({formValues:{primaryPicture:{imageList:[{url:'https://cbu01.alicdn.com/img/ibank/original.jpg'}]}}})])
  assert.equal(await charge(rep,collected,draftId),null)
  assert.equal((await teams.teamOf(tenant,rep)).credits,25)
  // After a confirmed refund, a changed final selection is priced again, without billing removed pictures.
  values.saleProp.color=[];values.skuTable=[]
  await db.query('UPDATE integration_1688_publish_drafts SET data_body=$2 WHERE id=$1',[draftId,JSON.stringify({formValues:values})])
  await teams.updateTeam(tenant,manager,owner,{delta:-20})
  await assert.rejects(charge(rep,collected,draftId),(e:any)=>e.code==='CREDITS_INSUFFICIENT')
  assert.equal((await teams.teamOf(tenant,rep)).credits,5)
  await teams.updateTeam(tenant,manager,owner,{delta:20})
  await charge(rep,collected,draftId)
  assert.equal((await teams.teamOf(tenant,rep)).credits,9,'eight remaining modified pictures cost sixteen')
  await teams.refundListing(tenant,manager,rep,draftId)
  assert.equal((await teams.teamOf(tenant,rep)).credits,25)
  // Historical fixed-price charges are refunded as ten, without rewriting their history to the new rate.
  const historical=randomUUID()
  await db.query('UPDATE team_ai_settings SET credits=credits-10 WHERE owner_user_id=$1',[manager])
  await db.query("INSERT INTO team_credit_ledger(tenant_id,owner_user_id,delta,balance_after,reason,ref_id,actor_id)VALUES($1,$2,-10,15,'publish',$3,$4)",[tenant,manager,historical,rep])
  await teams.refundListing(tenant,manager,rep,historical);await teams.refundListing(tenant,manager,rep,historical)
  assert.equal((await teams.teamOf(tenant,rep)).credits,25)
  const history=(await db.query('SELECT delta,image_count FROM team_credit_ledger WHERE ref_id=$1 ORDER BY created_at',[historical])).rows
  assert.deepEqual(history,[{delta:-10,image_count:null},{delta:10,image_count:null}])
  // Refunding with another tenant must never affect the owner's balance.
  await teams.refundListing(randomUUID(),manager,rep,draftId)
  assert.equal((await teams.teamOf(tenant,rep)).credits,25)

  // Exercise settlement through the real publish route: definite refusal refunds twenty; unknown holds it.
  const routeValues={...values,saleProp:{color:[{imgUrl:url(8)},{imgUrl:url(9)}]},skuTable:[]}
  await db.query('UPDATE integration_1688_publish_drafts SET data_body=$2 WHERE id=$1',[draftId,JSON.stringify({formValues:routeValues})])
  const publish=()=>app.inject({method:'POST',url:`/api/integrations/1688/drafts/${draftId}/publish`,headers:{authorization:`Bearer ${token(rep,['*'])}`},payload:{revision:1,confirmed:true}})
  const refused=await publish();assert.equal(refused.statusCode,400,refused.body);assert.equal(refused.json().error,'FIXTURE_REFUSED')
  assert.equal((await teams.teamOf(tenant,rep)).credits,25)
  publishOutcome='unknown'
  const uncertain=await publish();assert.equal(uncertain.statusCode,502,uncertain.body)
  assert.equal((await teams.teamOf(tenant,rep)).credits,5)
  assert.equal((await db.query('SELECT status FROM integration_1688_publish_drafts WHERE id=$1',[draftId])).rows[0].status,'unknown')
  assert.equal((await publish()).statusCode,409)
  assert.equal(platformPublishes,2,'unknown submissions are not retried or charged again')
  assert.equal((await teams.teamOf(tenant,rep)).credits,5)
  const resolveAbsent=()=>app.inject({method:'POST',url:`/api/integrations/1688/drafts/${draftId}/confirm-not-published`,headers:{authorization:`Bearer ${token(rep,['*'])}`},payload:{revision:1,confirmedNotPublished:true}})
  const resolutions=await Promise.all([resolveAbsent(),resolveAbsent()])
  assert.deepEqual(resolutions.map(r=>r.statusCode).sort(),[200,409])
  assert.equal((await teams.teamOf(tenant,rep)).credits,25,'confirmed non-publication returns the original bill once')
  assert.equal(platformPublishes,2)

  console.log(JSON.stringify({ teamOfSubAccount: 'ok', superAdminOnly: 'ok', modelsAndCredits: 'ok', teamTextModel: 'ok', gptImage2: 'ok', tenImagesTwentyCredits: 'ok', distinctImages: 'ok', finalSelection: 'ok', noChangedImagesFree: 'ok', concurrentIdempotency: 'ok', historicalRefund: 'ok', shortageBlocks: 'ok', refund: 'ok', publishRefusalRefund: 'ok', unknownPublishKeepsCharge: 'ok', ownCreditActivity: 'ok' }))
} finally {
  globalThis.fetch = originalFetch
  await db.query('DELETE FROM audit_logs WHERE tenant_id=$1', [tenant]); await db.query('DELETE FROM tenants WHERE id=$1', [tenant])
  await app.close(); await db.end()
}
