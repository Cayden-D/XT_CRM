import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

assert.match(process.env.DB_NAME ?? '', /test/, 'Use an isolated test database')
process.env.opcpay_api_key = ''
process.env.CORS_ORIGIN = 'https://crm.example.test'
const [{ buildApp }, { db }, { runOpCpaySettlementOnce }] = await Promise.all([
  import('../server/app.js'), import('../server/db.js'), import('../server/integrations/opcpay-credits.js'),
])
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
  await db.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,credits) VALUES($1,$2,0)', [owner, tenantId])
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
  const status = (actionId: string) => data(call('GET', `/purchase/${actionId}`))
  const balance = (target = owner) => db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1', [target]).then(r => r.rows[0]?.credits ?? 0)
  const receipts = () => db.query("SELECT owner_user_id,delta FROM team_credit_ledger WHERE tenant_id=$1 AND reason='recharge' ORDER BY created_at", [tenantId]).then(r => r.rows)
  const order = (actionId: string) => db.query('SELECT * FROM opcpay_credit_operations WHERE actor_id=$1 AND action_id=$2 AND kind=\'purchase\'', [buyer, actionId]).then(r => r.rows[0])
  const due = (id: string) => db.query('UPDATE opcpay_credit_operations SET next_check_at=now() WHERE id=$1', [id])
  const work = async (id: string) => { await due(id); assert.equal(await runOpCpaySettlementOnce(), true) }

  assert.equal((await app.inject({ method: 'GET', url: api })).statusCode, 401)
  assert.equal((await call('GET', '', undefined, signed(buyer, ['integration:read']))).statusCode, 403)
  assert.equal((await data(call('GET'))).enabled, false)

  process.env.opcpay_api_key = 'fixture-key'
  const requests: { path: string; body: Record<string, unknown> }[] = []
  const purchases = new Map<string, Record<string, unknown>>()
  const payments = new Map<string, { status: string; trade_no: string | null; user_id?: string }>()
  const redemptions = new Map<string, Record<string, unknown>>()
  let livePoints = 0
  let providerConfigured = false
  let transactionQuery = true
  let canConsume = true
  let losePurchaseReply = true
  let loseDebitReply = true
  let wrongDebitUnit = false
  let waitForDebit = false
  let deductCount = 0
  let fullAfterDebit = false
  const plan = { sku_id: 'points', display_name: '积分包', price: '8.00', price_version: 1, currency: 'CNY',
    billing_mode: 'QUANTITY', entitlement_rule: 'QUOTA', quota_unit: 'POINT', quota_amount: 40 }
  const qrUrl = 'https://mobilecodec.alipay.com/show.htm?fixture'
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
        entitlement_query: true, consumption: canConsume, purchase_entry: true, purchase_request_query: true, transaction_query: transactionQuery,
      },
    })
    if (path === '/product') return reply({
      capability_status: 'ENABLED', billing_mode: 'QUANTITY', quota_unit: 'POINT',
      charging_options: [plan, { ...plan, sku_id: 'count', quota_unit: 'COUNT' }],
    })
    assert.equal(body.user_id, buyer, 'provider calls use the original authenticated buyer')
    if (path === '/purchase') {
      assert.equal(body.callback_url, 'https://crm.example.test/#/settings/credits')
      const result = { status: 'READY', idempotency_key: id, purchase_url: 'alipays://platformapi/startapp?fixture',
        purchase_qr_code: qrUrl, charging_option: plan, expire_time: new Date(Date.now() + 60_000).toISOString() }
      purchases.set(id, result)
      if (losePurchaseReply) { losePurchaseReply = false; throw new TypeError('purchase response lost') }
      return reply(result)
    }
    if (path === '/purchase/query') {
      const result = purchases.get(id)
      return result ? reply({ status: 'READY', user_id: buyer, sku_id: plan.sku_id, idempotency_key: id, response: result }) : reply({ error: 'missing' }, 404)
    }
    if (path === '/transactions/query') {
      const payment = payments.get(id)
      return reply({ user_id: buyer, idempotency_key: id, checked_at: payment ? new Date().toISOString() : null,
        ...(payment ?? { status: 'UNKNOWN', trade_no: null }) })
    }
    if (path === '/access') return reply({
      quota_unit: 'POINT', requires_consumption: true, remaining: livePoints, access_granted: livePoints >= body.amount,
    })
    if (path === '/consumption') {
      if (waitForDebit) return reply({ confirmed: false, status: 'PROCESSING', idempotency_key: id })
      const result = redemptions.get(id)
      return result ? reply(wrongDebitUnit ? { ...result, quota_unit: 'COUNT' } : result) : reply({ error: 'missing' }, 404)
    }
    assert.equal(path, '/consume')
    const saved = (await db.query('SELECT amount,reason,actor_id,purchase_id FROM opcpay_credit_operations WHERE id=$1', [id])).rows[0]
    assert.deepEqual([saved.amount, saved.reason, saved.actor_id], [body.amount, body.reason, buyer], 'debit is durable before provider write')
    if (saved.purchase_id) assert.equal(payments.get(saved.purchase_id)?.status, 'PAID')
    const previous = redemptions.get(id)
    if (previous) return reply(previous)
    const amount = Number(body.amount)
    assert.ok(livePoints >= amount)
    livePoints -= amount
    deductCount++
    const result = { status: 'SUCCEEDED', confirmed: true, idempotency_key: id, quota_unit: 'POINT', consumed: amount }
    redemptions.set(id, result)
    if (fullAfterDebit) await db.query('UPDATE team_ai_settings SET credits=2147483647 WHERE owner_user_id=$1', [owner])
    if (loseDebitReply) { loseDebitReply = false; throw new TypeError('connection dropped after remote debit') }
    return reply(result)
  }

  assert.equal((await data(call('GET'))).enabled, false)
  assert.deepEqual(requests.map(r => r.path).sort(), ['/capabilities', '/product'])
  providerConfigured = true
  transactionQuery = false
  assert.deepEqual((await data(call('GET'))).plans, [])
  transactionQuery = true
  canConsume = false
  assert.deepEqual((await data(call('GET'))).plans, [])
  canConsume = true
  assert.deepEqual((await data(call('GET'))).plans.map((p: { skuId: string }) => p.skuId), ['points'])
  assert.equal((await call('POST', '/redeem', { actionId: randomUUID() })).statusCode, 404)
  assert.equal((await call('POST', '/purchase', { actionId: randomUUID(), skuId: 'count', priceVersion: 1 })).statusCode, 409)
  assert.equal((await call('POST', '/purchase', { actionId: randomUUID(), skuId: 'points', priceVersion: 1, amount: 100, userId: outsider })).statusCode, 400)

  const args = { actionId: randomUUID(), skuId: 'points', priceVersion: 1 }
  assert.equal((await data(call('POST', '/purchase', args))).status, 'pending')
  assert.equal((await data(call('GET'))).purchase?.status, 'pending', 'an unfinished request can be resumed')
  const ready = await data(call('POST', '/purchase', args))
  assert.equal(ready.qrUrl, qrUrl)
  assert.equal(ready.purchaseUrl, undefined)
  assert.equal((await data(call('POST', '/purchase', { ...args, actionId: randomUUID() }))).actionId, args.actionId)
  assert.equal(requests.filter(r => r.path === '/purchase').length, 1)
  assert.equal((await data(call('GET'))).purchase, null, 'the plan list does not restore the previous QR')
  assert.equal((await call('GET', `/purchase/${args.actionId}`, undefined, signed(outsider))).statusCode, 404)
  assert.equal((await data(call('GET', `/purchase/${args.actionId}?payment=PAID`))).status, 'ready')

  const first = await order(args.actionId)
  livePoints = 80
  await Promise.all([runOpCpaySettlementOnce(), runOpCpaySettlementOnce()])
  assert.equal(requests.filter(r => r.path === '/transactions/query').length, 1, 'database claim coalesces workers')
  assert.equal((await status(args.actionId)).status, 'checking')
  assert.equal(await balance(), 0, 'QR, return parameters and provider balance alone cannot deliver')
  assert.equal(await runOpCpaySettlementOnce(), false, 'unconfirmed orders wait before checking again')
  payments.set(first.id, { status: 'PAID', trade_no: 'trade-1', user_id: outsider })
  await work(first.id)
  assert.equal(deductCount, 0, 'provider identity mismatch cannot deliver')
  payments.set(first.id, { status: 'PAID', trade_no: 'trade-1' })
  livePoints = 20
  await work(first.id)
  assert.equal((await status(args.actionId)).status, 'paid')
  assert.equal(deductCount, 0, 'wait for the full package entitlement')
  livePoints = 80
  await work(first.id)
  assert.equal((await status(args.actionId)).status, 'paid')
  assert.equal(await balance(), 0, 'the lost response cannot credit the team')
  assert.equal(livePoints, 40, 'only this order amount is debited')
  waitForDebit = true
  await work(first.id)
  waitForDebit = false
  wrongDebitUnit = true
  await work(first.id)
  assert.equal(deductCount, 1)
  assert.equal(await balance(), 0, 'processing or mismatched quota cannot deliver')

  wrongDebitUnit = false
  await db.query('UPDATE users SET parent_user_id=$2 WHERE id=$1', [buyer, outsider])
  await work(first.id)
  assert.equal((await status(args.actionId)).status, 'delivered')
  assert.equal((await status(args.actionId)).amount, 40)
  assert.equal((await data(call('GET'))).purchase, null, 'the plan list does not restore completed checkout notices')
  assert.equal(await balance(outsider), 0, 'a moved account still credits the original team')
  assert.deepEqual(await receipts(), [{ owner_user_id: owner, delta: 40 }])
  assert.equal(await runOpCpaySettlementOnce(), false)

  await db.query('UPDATE users SET parent_user_id=$2 WHERE id=$1', [buyer, owner])
  const second = await data(call('POST', '/purchase', { ...args, actionId: randomUUID() }))
  const secondRow = await order(second.actionId)
  payments.set(secondRow.id, { status: 'PAID', trade_no: 'trade-2' })
  fullAfterDebit = true
  await work(secondRow.id)
  assert.equal((await status(second.actionId)).status, 'paid')
  await db.query('UPDATE team_ai_settings SET credits=40 WHERE owner_user_id=$1', [owner])
  const writtenBefore = requests.filter(r => r.path === '/consume').length
  await work(secondRow.id)
  assert.equal(requests.filter(r => r.path === '/consume').length, writtenBefore, 'delivery retries do not debit again')
  assert.equal((await status(second.actionId)).status, 'delivered')
  assert.equal(await balance(), 80)

  const refunded = await data(call('POST', '/purchase', { ...args, actionId: randomUUID() }))
  const refundedRow = await order(refunded.actionId)
  payments.set(refundedRow.id, { status: 'REFUNDED', trade_no: 'trade-3' })
  await work(refundedRow.id)
  assert.equal((await status(refunded.actionId)).status, 'refunded')
  assert.equal(deductCount, 2)

  fullAfterDebit = false
  const legacy = await data(call('POST', '/purchase', { ...args, actionId: randomUUID() }))
  const legacyRow = await order(legacy.actionId)
  await db.query('UPDATE opcpay_credit_operations SET checkout_points=NULL WHERE id=$1', [legacyRow.id])
  payments.set(legacyRow.id, { status: 'PAID', trade_no: 'trade-old' })
  livePoints = 40
  await work(legacyRow.id)
  assert.equal((await status(legacy.actionId)).status, 'delivered', 'untransferred historical orders use their archived package')
  assert.equal(await balance(), 120)

  const ambiguous = await data(call('POST', '/purchase', { ...args, actionId: randomUUID() }))
  const ambiguousRow = await order(ambiguous.actionId)
  await db.query('UPDATE opcpay_credit_operations SET checkout_points=NULL WHERE id=$1', [ambiguousRow.id])
  await db.query(`INSERT INTO opcpay_credit_operations(tenant_id,actor_id,owner_user_id,action_id,kind,status,amount,reason)
    VALUES($1,$2,$3,gen_random_uuid(),'redeem','delivered',10,'旧版手动转入')`, [tenantId, buyer, owner])
  payments.set(ambiguousRow.id, { status: 'PAID', trade_no: 'trade-ambiguous' })
  await work(ambiguousRow.id)
  assert.equal((await status(ambiguous.actionId)).status, 'review')
  assert.equal(deductCount, 3)
  assert.equal((await receipts()).length, 3)
  console.log('一人付模拟通过：二维码、支付查询、能力控制、原团队到账、核销恢复、退款状态和旧订单防重复。')
} finally {
  globalThis.fetch = originalFetch
  await db.query('DELETE FROM tenants WHERE id=$1', [tenantId])
  await app.close()
  await db.end()
}
