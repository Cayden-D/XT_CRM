import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

assert.match(process.env.DB_NAME ?? '', /test/, 'Use an isolated test database')
process.env.opcpay_api_key = ''
process.env.CORS_ORIGIN = 'https://crm.example.test'
const [{ buildApp }, { db }] = await Promise.all([import('../server/app.js'), import('../server/db.js')])

const app = await buildApp()
const tenantId = (await db.query("INSERT INTO tenants(name,slug) VALUES('支付测试',$1) RETURNING id", [randomUUID()])).rows[0].id as string
const originalFetch = globalThis.fetch

try {
  const addUser = async (name: string, parentId: string | null = null) => {
    const result = await db.query(`INSERT INTO users(tenant_id,email,display_name,status,parent_user_id)
      VALUES($1,$2,$3,'active',$4) RETURNING id`, [tenantId, `${randomUUID()}@example.test`, name, parentId])
    return result.rows[0].id as string
  }
  const owner = await addUser('原团队'), buyer = await addUser('购买人', owner), outsider = await addUser('另一团队')
  const signed = (sub = buyer, permissions = ['integration:manage']) => app.jwt.sign({
    sub, tenantId, email: 'test@example.test', displayName: '测试', roles: [], permissions,
  })
  const api = '/api/users/team/credits/top-up'
  const call = (method: 'GET' | 'POST', path = '', payload?: object, token = signed()) =>
    app.inject({ method, url: api + path, headers: { authorization: `Bearer ${token}` }, payload })
  const data = async (result: ReturnType<typeof call>) => {
    const response = await result
    assert.equal(response.statusCode, 200, response.body)
    assert.equal(response.headers['cache-control'], 'no-store')
    return response.json().data
  }
  const balance = (target = owner) => db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1', [target]).then(r => r.rows[0]?.credits ?? 0)
  const receipts = () => db.query("SELECT owner_user_id,delta FROM team_credit_ledger WHERE tenant_id=$1 AND reason='recharge' ORDER BY created_at", [tenantId]).then(r => r.rows)

  assert.equal((await app.inject({ method: 'GET', url: api })).statusCode, 401)
  assert.equal((await call('GET', '', undefined, signed(buyer, ['integration:read']))).statusCode, 403)
  assert.equal((await data(call('GET'))).enabled, false)

  process.env.opcpay_api_key = 'fixture-key'
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const purchases = new Map<string, Record<string, unknown>>()
  const redemptions = new Map<string, Record<string, unknown>>()
  let livePoints = 0
  let providerConfigured = false
  let mode: 'POINT' | 'COUNT' = 'POINT'
  let canConsume = true
  let canPurchase = true
  let losePurchaseReply = true
  let consumeOutcome: 'lost' | 'wrong' | 'processing' | 'failed' | 'delayed_delivery' | 'normal' = 'lost'
  let deductCount = 0
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input))
    assert.equal(url.origin, 'https://ai6666.com')
    const path = url.pathname.replace('/opcpay/api/pay/v1', '')
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    requests.push({ path, body })
    const reply = (payload: object, status = 200) => Response.json(payload, { status })
    const id = String(body.idempotency_key)
    if (path === '/capabilities') return reply({
      provider_configured: providerConfigured, capabilities: {
        entitlement_query: true, consumption: canConsume, purchase_entry: canPurchase, purchase_request_query: true,
      },
    })
    if (path === '/product') return reply({
      capability_status: 'ENABLED', billing_mode: 'QUANTITY', quota_unit: mode,
      charging_options: [
        { sku_id: 'test-plan', display_name: '积分包', price: '8.00', price_version: 1, currency: 'CNY',
          billing_mode: 'QUANTITY', entitlement_rule: 'QUOTA', quota_unit: 'POINT', quota_amount: 40 },
        { sku_id: 'test-count', display_name: '次数包', price: '1.00', price_version: 2, currency: 'CNY',
          billing_mode: 'QUANTITY', entitlement_rule: 'QUOTA', quota_unit: 'COUNT', quota_amount: 1 },
      ],
    })
    if (path === '/access') {
      assert.ok([buyer, outsider].includes(body.user_id))
      return reply({ quota_unit: 'POINT', requires_consumption: true, remaining: body.user_id === buyer ? livePoints : 0, access_granted: body.user_id === buyer && livePoints > 0 })
    }
    assert.equal(body.user_id, buyer, 'all provider writes and recovery requests use the authenticated buyer')
    if (path === '/purchase') {
      assert.equal(body.callback_url, 'https://crm.example.test/#/settings/credits')
      const result = { status: 'READY', idempotency_key: id, purchase_url: 'alipays://platformapi/startapp?fixture', purchase_qr_code: 'https://mobilecodec.alipay.com/show.htm?fixture' }
      purchases.set(id, result)
      if (losePurchaseReply) { losePurchaseReply = false; throw new TypeError('purchase response lost') }
      return reply(result)
    }
    if (path === '/purchase/query') {
      const result = purchases.get(id)
      return result
        ? reply({ status: 'READY', user_id: buyer, sku_id: 'test-plan', idempotency_key: id, response: result })
        : reply({ error: 'missing' }, 404)
    }
    if (path === '/consumption') {
      if (consumeOutcome === 'processing') return reply({ status: 'PROCESSING', confirmed: false, idempotency_key: id })
      const result = redemptions.get(id)
      if (result) return reply(consumeOutcome === 'wrong' ? { ...result, quota_unit: 'COUNT' } : result)
      return reply({ error: 'missing' }, 404)
    }
    assert.equal(path, '/consume')
    const saved = (await db.query('SELECT amount,reason,actor_id FROM opcpay_credit_operations WHERE id=$1', [id])).rows[0]
    assert.deepEqual(saved, { amount: body.amount, reason: body.reason, actor_id: buyer }, 'intent is durable before provider debit')
    const previous = redemptions.get(id)
    if (previous) return reply(previous)
    if (consumeOutcome === 'failed') return reply({ status: 'FAILED', confirmed: false, idempotency_key: id, consumed: 0 })
    const amount = Number(body.amount)
    assert.ok(livePoints >= amount)
    livePoints -= amount
    deductCount++
    const result = { status: 'SUCCEEDED', confirmed: true, idempotency_key: id, quota_unit: 'POINT', consumed: amount }
    redemptions.set(id, result)
    if (consumeOutcome === 'lost') throw new TypeError('connection dropped after remote debit')
    if (consumeOutcome === 'delayed_delivery') await db.query('UPDATE team_ai_settings SET credits=2147483647 WHERE owner_user_id=$1', [owner])
    return reply(result)
  }

  assert.equal((await data(call('GET'))).enabled, false)
  assert.deepEqual(requests.map(r => r.path).sort(), ['/capabilities', '/product'])
  providerConfigured = true
  mode = 'COUNT'
  assert.equal((await data(call('GET'))).enabled, false)
  mode = 'POINT'
  canConsume = false
  assert.deepEqual((await data(call('GET'))).plans, [])
  canConsume = true
  canPurchase = false
  assert.deepEqual((await data(call('GET'))).plans, [])
  canPurchase = true
  const profile = await data(call('GET'))
  assert.deepEqual(profile.plans.map((p: { skuId: string }) => p.skuId), ['test-plan'])
  assert.equal(profile.balance, 0)
  assert.equal((await call('POST', '/redeem', { actionId: randomUUID() })).statusCode, 409)
  assert.equal((await call('POST', '/redeem', { actionId: randomUUID(), userId: owner, amount: 100 })).statusCode, 400)
  assert.equal((await call('POST', '/purchase', { actionId: randomUUID(), skuId: 'test-count', priceVersion: 2 })).statusCode, 409)
  assert.equal((await call('POST', '/purchase', { actionId: randomUUID(), skuId: 'test-plan', priceVersion: 0 })).statusCode, 409)
  assert.equal(requests.filter(r => r.path === '/purchase' || r.path === '/consume').length, 0)

  const firstPurchase = { actionId: randomUUID(), skuId: 'test-plan', priceVersion: 1 }
  assert.equal((await data(call('POST', '/purchase', firstPurchase))).status, 'pending')
  assert.equal((await data(call('GET', '?payment=PAID'))).purchase.actionId, firstPurchase.actionId)
  assert.equal((await data(call('GET', '', undefined, signed(outsider)))).purchase, null)
  const ready = await data(call('POST', '/purchase', { ...firstPurchase, actionId: randomUUID() }))
  assert.equal(ready.status, 'ready')
  assert.equal(ready.actionId, firstPurchase.actionId)
  assert.equal((await data(call('POST', '/purchase', firstPurchase))).purchaseUrl, ready.purchaseUrl)
  assert.equal(requests.filter(r => r.path === '/purchase').length, 1)
  assert.equal(await balance(), 0, 'purchase intent and returning from Alipay never credit the team')

  livePoints = 40
  const lost = { actionId: randomUUID() }
  assert.equal((await data(call('POST', '/redeem', lost))).status, 'pending')
  assert.equal(await balance(), 0, 'a lost provider response cannot deliver credits immediately')
  assert.equal((await data(call('GET'))).redeem.actionId, lost.actionId)
  consumeOutcome = 'processing'
  assert.equal((await data(call('POST', '/redeem', lost))).status, 'pending')
  assert.equal(requests.filter(r => r.path === '/consume').length, 1, 'processing waits without a repeat debit')
  consumeOutcome = 'wrong'
  assert.equal((await data(call('POST', '/redeem', lost))).status, 'pending')
  assert.equal(await balance(), 0, 'a mismatched quota unit cannot deliver credits')
  consumeOutcome = 'normal'
  const results = await Promise.all([data(call('POST', '/redeem', lost)), data(call('POST', '/redeem', lost))])
  assert.ok(results.every(result => result.status === 'delivered'))
  assert.equal(deductCount, 1)
  assert.equal(await balance(), 40)
  assert.deepEqual(await receipts(), [{ owner_user_id: owner, delta: 40 }])

  livePoints = 12
  consumeOutcome = 'failed'
  const failed = { actionId: randomUUID() }
  assert.equal((await data(call('POST', '/redeem', failed))).status, 'failed')
  assert.equal((await data(call('POST', '/redeem', failed))).status, 'failed')
  assert.equal(await balance(), 40)
  consumeOutcome = 'delayed_delivery'
  const delayed = { actionId: randomUUID() }
  assert.equal((await call('POST', '/redeem', delayed)).statusCode, 409)
  await db.query('UPDATE team_ai_settings SET credits=40 WHERE owner_user_id=$1', [owner])
  await db.query('UPDATE users SET parent_user_id=$2 WHERE id=$1', [buyer, outsider])
  const priorWrites = requests.filter(r => r.path === '/consume').length
  assert.equal((await data(call('POST', '/redeem', delayed))).status, 'delivered')
  assert.equal(deductCount, 2)
  assert.equal(requests.filter(r => r.path === '/consume').length, priorWrites, 'confirmed debit retries only local delivery')
  assert.equal(await balance(outsider), 0)
  assert.equal(await balance(), 52)
  assert.deepEqual(await receipts(), [{ owner_user_id: owner, delta: 40 }, { owner_user_id: owner, delta: 12 }])

  livePoints = 6
  consumeOutcome = 'normal'
  const simultaneous = { actionId: randomUUID() }
  const beforeConcurrent = requests.length
  await Promise.all([data(call('POST', '/redeem', simultaneous)), data(call('POST', '/redeem', simultaneous))])
  assert.equal((await data(call('POST', '/redeem', simultaneous))).status, 'delivered')
  const newDebits = requests.slice(beforeConcurrent).filter(r => r.path === '/consume')
  assert.equal(new Set(newDebits.map(r => r.body.idempotency_key)).size, 1, 'concurrent writes use the same provider number')
  assert.equal(deductCount, 3)
  assert.equal(await balance(outsider), 6)
  assert.equal((await receipts()).filter(receipt => receipt.owner_user_id === outsider).length, 1)
  console.log('一人付积分充值：权限、真实套餐过滤、回跳、购买恢复、核销幂等与交付重试模拟测试通过。')
} finally {
  globalThis.fetch = originalFetch
  await db.query('DELETE FROM tenants WHERE id=$1', [tenantId])
  await app.close()
  await db.end()
}
