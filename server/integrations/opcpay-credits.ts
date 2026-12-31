import { opcpay, opcpayError, type ChargingOption, type Consumption, type Purchase } from 'opcpay'
import type { PoolClient } from 'pg'
import { config } from '../config.js'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'

type Scope = { tenantId: string; actorId: string; ownerId: string }
type Kind = 'purchase' | 'redeem'
type Operation = {
  id: string
  tenant_id: string
  actor_id: string
  action_id: string
  owner_user_id: string
  kind: Kind
  status: 'pending' | 'ready' | 'failed' | 'confirmed' | 'delivered'
  sku_id: string | null
  price_version: number | null
  callback_url: string | null
  purchase_qr_url: string | null
  expires_at: Date | null
  amount: number | null
  reason: string | null
  checkout_points: number | null
  payment_status: 'pending' | 'unconfirmed' | 'paid' | 'refunded' | 'review' | 'closed' | null
  payment_checked_at: Date | null
  payment_trade_no: string | null
  next_check_at: Date | null
  created_at: Date
  purchase_id: string | null
}
type Checkout = Operation & { redemption_status: Operation['status'] | null }
type Sku = { skuId: string; priceVersion: number }
const checkoutReason = '支付宝套餐充值至 CRM 团队积分'
const maxPoints = 99_999_999
const maxBalance = 2_147_483_647
const defaultQrLifetimeMs = 15 * 60_000
const paymentWindowMs = 48 * 60 * 60_000
const unavailable = () => new IntegrationError('OPCPAY_UNAVAILABLE', '支付宝积分充值暂不可用，请稍后刷新。', 503)
const getPay = () => {
  const apiKey = process.env.opcpay_api_key?.trim()
  return apiKey ? new opcpay({ apiKey }) : null
}

async function profile(pay: opcpay) {
  let capabilities, product
  try {
    [capabilities, product] = await Promise.all([pay.capabilities(), pay.product()])
  } catch { throw unavailable() }
  const flags = capabilities.capabilities
  const points = capabilities.provider_configured === true && flags?.entitlement_query === true
    && product.billing_mode === 'QUANTITY' && product.quota_unit === 'POINT'
  const canRedeem = points && flags.consumption === true
  const canPurchase = canRedeem && flags.purchase_entry === true && flags.transaction_query === true && product.capability_status === 'ENABLED'
  const plans = (canPurchase ? product.charging_options ?? [] : []).filter(item =>
    item.billing_mode === 'QUANTITY' && item.entitlement_rule === 'QUOTA' && item.quota_unit === 'POINT'
    && pointsOf(item) !== null
    && typeof item.sku_id === 'string' && item.sku_id.length > 0 && item.sku_id.length <= 128
    && Number.isInteger(item.price_version) && item.price_version >= 0 && item.price_version <= maxBalance
    && typeof item.display_name === 'string' && item.currency === 'CNY'
    && typeof item.price === 'string' && /^\d+(?:\.\d{1,2})?$/.test(item.price) && Number(item.price) > 0
  ).map(item => ({ skuId: item.sku_id, name: item.display_name, price: item.price, points: pointsOf(item)!, priceVersion: item.price_version }))
  return { points, canRedeem, canPurchase, plans, flags, configured: capabilities.provider_configured === true }
}

const pointsOf = (option: ChargingOption) => option.billing_mode === 'QUANTITY' &&
  option.entitlement_rule === 'QUOTA' && option.quota_unit === 'POINT' &&
  Number.isInteger(option.quota_amount) && option.quota_amount! > 0 && option.quota_amount! <= maxPoints
  ? option.quota_amount! : null

const operationSummary = (row: Checkout) => {
  const expired = row.status === 'ready' && (row.expires_at?.getTime() ?? row.created_at.getTime() + defaultQrLifetimeMs) <= Date.now()
  const status = row.status !== 'ready' ? row.status
    : row.redemption_status === 'delivered' ? 'delivered'
    : row.payment_status === 'review' || row.redemption_status === 'failed' ? 'review'
    : row.payment_status === 'paid' || row.payment_status === 'refunded' || row.payment_status === 'closed' ? row.payment_status
    : expired ? 'expired'
    : row.payment_status === 'unconfirmed' ? 'checking' : 'ready'
  return {
    actionId: row.action_id, skuId: row.sku_id, priceVersion: row.price_version,
    status, amount: row.checkout_points, checkedAt: row.payment_checked_at,
    monitoring: row.next_check_at !== null,
    qrUrl: status === 'ready' || status === 'checking' ? row.purchase_qr_url : null,
  }
}

async function checkout(scope: Scope, actionId: string | null = null, sku?: Sku, client: Pick<PoolClient, 'query'> = db) {
  return (await client.query<Checkout>(`SELECT p.*,r.status AS redemption_status FROM opcpay_credit_operations p
    LEFT JOIN opcpay_credit_operations r ON r.purchase_id=p.id
    WHERE p.tenant_id=$1 AND p.actor_id=$2 AND p.kind='purchase' AND ($3::uuid IS NULL OR p.action_id=$3)
      AND ($4::text IS NULL OR (p.status='ready' AND p.sku_id=$4 AND p.price_version=$5
        AND (p.payment_status IS NULL OR p.payment_status IN ('pending','unconfirmed'))
        AND p.purchase_qr_url IS NOT NULL AND coalesce(p.expires_at,p.created_at+interval '15 minutes')>now()))
    ORDER BY (p.status='pending') DESC,p.created_at DESC LIMIT 1`, [
    scope.tenantId, scope.actorId, actionId, sku?.skuId ?? null, sku?.priceVersion ?? null,
  ])).rows[0]
}

export async function creditTopUp(scope: Scope) {
  const pay = getPay()
  if (!pay) return { enabled: false, plans: [], purchase: null }
  const latest = await checkout(scope)
  // Only an unresolved request needs a recovery entry. A QR code or completed notice belongs to the current checkout.
  const purchase = latest?.status === 'pending' ? latest : null
  const current = await profile(pay).catch(error => {
    if (!purchase) throw error
    return null
  })
  return {
    enabled: current?.points === true || Boolean(purchase),
    plans: current?.plans ?? [],
    purchase: purchase ? operationSummary(purchase) : null,
  }
}

export async function creditPurchaseStatus(scope: Scope, actionId: string) {
  const row = await checkout(scope, actionId)
  if (!row) throw new IntegrationError('OPCPAY_ORDER_NOT_FOUND', '找不到该充值订单。', 404)
  return operationSummary(row)
}

function safeLink(raw: unknown) {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw)
    return !url.username && !url.password && url.protocol === 'https:'
      ? raw : null
  } catch { return null }
}

function callbackUrl() {
  return safeLink(new URL('/#/settings/credits', config.CORS_ORIGIN).href)
}

async function reserve(scope: Scope, actionId: string, sku: Sku, points: number) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`opcpay-checkout:${scope.tenantId}:${scope.actorId}`])
    const latest = await checkout(scope, null, undefined, client)
    const existing = await checkout(scope, actionId, undefined, client)
      ?? (latest?.status === 'pending' ? latest : await checkout(scope, null, sku, client))
    const row = existing ?? (await client.query<Checkout>(`INSERT INTO opcpay_credit_operations
      (tenant_id,actor_id,owner_user_id,kind,action_id,sku_id,price_version,callback_url,checkout_points)
      VALUES($1,$2,$3,'purchase',$4,$5,$6,$7,$8) RETURNING *,NULL AS redemption_status`, [
      scope.tenantId, scope.actorId, scope.ownerId, actionId, sku.skuId, sku.priceVersion, callbackUrl(), points,
    ])).rows[0]
    await client.query('COMMIT')
    return { row, created: !existing }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

export async function buyCreditPackage(scope: Scope, actionId: string, sku: Sku) {
  const latest = await checkout(scope)
  let row = await checkout(scope, actionId) ?? (latest?.status === 'pending' ? latest : await checkout(scope, null, sku))
  if (row && (row.sku_id !== sku.skuId || row.price_version !== sku.priceVersion)) {
    throw new IntegrationError('OPCPAY_PURCHASE_CONFLICT', '请先处理原套餐的购买请求。', 409)
  }
  if (row && row.status !== 'pending') return operationSummary(row)
  const pay = getPay()
  if (!pay) throw unavailable()
  const current = await profile(pay)
  let created = false
  if (!row) {
    const plan = current.plans.find(item => item.skuId === sku.skuId && item.priceVersion === sku.priceVersion)
    if (!plan) {
      throw new IntegrationError('OPCPAY_PACKAGE_UNAVAILABLE', '该积分套餐或价格已更新，请刷新后重选。', 409)
    }
    const reserved = await reserve(scope, actionId, sku, plan.points)
    row = reserved.row
    created = reserved.created
    if (row.sku_id !== sku.skuId || row.price_version !== sku.priceVersion) {
      throw new IntegrationError('OPCPAY_PURCHASE_CONFLICT', '请先处理原套餐的购买请求。', 409)
    }
    if (row.status !== 'pending') return operationSummary(row)
  }
  let result: Purchase | undefined
  if (!created && current.configured && current.flags.purchase_request_query === true) {
    try {
      const original = await pay.purchaseQuery(scope.actorId, row.id)
      if (original.user_id === scope.actorId && original.idempotency_key === row.id && original.sku_id === row.sku_id) {
        if (original.status === 'EXPIRED') return failCheckout(scope, row)
        const response = original.response
        if (response?.status === 'READY' || response?.status === 'FAILED') result = { ...response, status: response.status, idempotency_key: row.id }
      }
    } catch { /* Preserve the original purchase number. */ }
  }
  if (!result && current.canPurchase) {
    try {
      result = await pay.purchase({
        userId: scope.actorId, idempotencyKey: row.id, skuId: row.sku_id!, callbackURL: row.callback_url ?? undefined,
      })
    } catch (error) {
      if (created && error instanceof opcpayError && error.status === 400 && error.retryable === false) return failCheckout(scope, row)
    }
  }
  if (result?.idempotency_key !== row.id) return operationSummary(row)
  if (result.status === 'FAILED') return failCheckout(scope, row)
  if (result.status !== 'READY') return operationSummary(row)
  const qr = safeLink(result.purchase_qr_code)
  const option = result.charging_option
  if (!qr || (option && (option.sku_id !== row.sku_id || option.price_version !== row.price_version
    || pointsOf(option) === null || (row.checkout_points !== null && row.checkout_points !== pointsOf(option))))) {
    return failCheckout(scope, row)
  }
  // The provider's timestamp without a zone denotes Beijing time.
  const stamp = result.expire_time
  const expires = stamp && new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp) ? stamp.replace(' ', 'T') + '+08:00' : stamp)
  await db.query(`UPDATE opcpay_credit_operations SET status='ready',purchase_qr_url=$2,expires_at=$3,
    next_check_at=now(),updated_at=now() WHERE id=$1 AND status='pending'`,
  [row.id, qr, expires && Number.isFinite(expires.getTime()) ? expires : null])
  return creditPurchaseStatus(scope, row.action_id)
}

async function failCheckout(scope: Scope, row: Operation) {
  await updateStatus(row, 'failed')
  return creditPurchaseStatus(scope, row.action_id)
}

async function updateStatus(row: Operation, status: 'failed' | 'confirmed') {
  const updated = (await db.query<Operation>(`UPDATE opcpay_credit_operations SET status=$2,updated_at=now()
    WHERE id=$1 AND status='pending' RETURNING *`, [row.id, status])).rows[0]
  return updated ?? (await db.query<Operation>('SELECT * FROM opcpay_credit_operations WHERE id=$1', [row.id])).rows[0]
}

async function settleRedemption(pay: opcpay, row: Operation, canConsume: boolean, firstAttempt = false) {
  if (row.status === 'confirmed') return deliver(row.id)
  if (row.status !== 'pending' || !canConsume) return row
  let result: Consumption | undefined
  if (!firstAttempt) {
    try { result = await pay.consumption(row.actor_id, row.id) } catch { /* Recover with the same number and payload. */ }
  }
  if (!result || result.status === 'UNKNOWN') {
    result = await pay.consume({ userId: row.actor_id, idempotencyKey: row.id, amount: row.amount!, reason: row.reason! })
  }
  if (result.idempotency_key !== row.id) return row
  if (result.status === 'FAILED' && result.confirmed === false && result.consumed === 0) {
    return updateStatus(row, 'failed')
  }
  if (result.status !== 'SUCCEEDED' || result.confirmed !== true || result.quota_unit !== 'POINT' || result.consumed !== row.amount) {
    return row
  }
  const confirmed = await updateStatus(row, 'confirmed')
  return confirmed.status === 'confirmed' ? deliver(confirmed.id) : confirmed
}

/** The balance, receipt and delivery status commit together. The original team receives the points on recovery. */
async function deliver(operationId: string) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const row = (await client.query<Operation>('SELECT * FROM opcpay_credit_operations WHERE id=$1 FOR UPDATE', [operationId])).rows[0]
    if (row.status === 'confirmed') {
      const { owner_user_id: owner, amount } = row
      await client.query(`INSERT INTO team_ai_settings(owner_user_id,tenant_id) VALUES($1,$2)
        ON CONFLICT(owner_user_id) DO NOTHING`, [owner, row.tenant_id])
      const balance = (await client.query<{ credits: number }>(`UPDATE team_ai_settings SET credits=credits+$3,updated_at=now()
        WHERE owner_user_id=$1 AND tenant_id=$2 AND credits<=$4 RETURNING credits`,
      [owner, row.tenant_id, amount, maxBalance - amount!])).rows[0]
      if (!balance) throw new IntegrationError('OPCPAY_DELIVERY_PENDING', '支付宝已确认扣减，团队积分暂时无法写入。', 409)
      await client.query(`INSERT INTO team_credit_ledger(tenant_id,owner_user_id,delta,balance_after,reason,note,ref_id,actor_id)
        VALUES($1,$2,$3,$4,'recharge',$5,$6,$7)`, [row.tenant_id, owner, amount, balance.credits,
        row.purchase_id ? '支付宝套餐充值' : '支付宝积分转入', row.id, row.actor_id])
      await client.query("UPDATE opcpay_credit_operations SET status='delivered',updated_at=now() WHERE id=$1", [row.id])
      row.status = 'delivered'
    }
    await client.query('COMMIT')
    return row
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally { client.release() }
}

const checkDelay = 15
const retryDelay = 30
const finishedRedemption = (row: Operation) => row.status === 'delivered' || row.status === 'failed'

async function legacyCheckoutPoints(pay: opcpay, purchase: Operation) {
  // The old manual transfer used the entire wallet. A completed or unresolved transfer can't be attributed to an order.
  const prior = await db.query(`SELECT 1 FROM opcpay_credit_operations WHERE tenant_id=$1 AND actor_id=$2
    AND kind='redeem' AND purchase_id IS NULL AND status IN ('pending','confirmed','delivered') LIMIT 1`, [purchase.tenant_id, purchase.actor_id])
  if (prior.rowCount) return null
  const record = await pay.purchaseQuery(purchase.actor_id, purchase.id)
  const option = record.response?.charging_option
  if (record.user_id !== purchase.actor_id || record.idempotency_key !== purchase.id ||
    record.sku_id !== purchase.sku_id || !option || option.sku_id !== purchase.sku_id || option.price_version !== purchase.price_version) return null
  return pointsOf(option)
}

async function settleCheckout(pay: opcpay, row: Operation) {
  const existing = (await db.query<Operation>('SELECT * FROM opcpay_credit_operations WHERE purchase_id=$1', [row.id])).rows[0]
  if (existing?.status === 'confirmed') {
    return finishedRedemption(await deliver(existing.id)) ? null : retryDelay
  }
  if (existing && finishedRedemption(existing)) return null
  const capabilities = await pay.capabilities()
  const flags = capabilities.capabilities
  const canConsume = capabilities.provider_configured === true && flags?.consumption === true
  if (existing) {
    const result = await settleRedemption(pay, existing, canConsume)
    return finishedRedemption(result) ? null : retryDelay
  }
  if (!capabilities.provider_configured || flags?.transaction_query !== true) return 120
  const tx = await pay.transactionQuery({ user_id: row.actor_id, idempotency_key: row.id })
  if (tx.user_id !== row.actor_id || tx.idempotency_key !== row.id) return retryDelay
  const checkedAt = tx.checked_at ? new Date(tx.checked_at) : null
  const verifiedAt = checkedAt && Number.isFinite(checkedAt.getTime()) ? checkedAt : null
  if (tx.status === 'REFUNDED' && verifiedAt) {
    await db.query("UPDATE opcpay_credit_operations SET payment_status='refunded',payment_checked_at=$2,updated_at=now() WHERE id=$1", [row.id, verifiedAt])
    return null
  }
  if (tx.status !== 'PAID' || !verifiedAt) {
    // The provider stops verifying unpaid orders after 48 hours. This is an unconfirmed payment, not a decline.
    const pastWindow = Date.now() - row.created_at.getTime() >= paymentWindowMs
    if (row.payment_status !== 'paid') {
      await db.query(`UPDATE opcpay_credit_operations SET payment_status=$2,payment_checked_at=coalesce($3,payment_checked_at),
        updated_at=now() WHERE id=$1`, [row.id, pastWindow ? 'closed' : tx.status === 'PENDING' ? 'pending' : 'unconfirmed', verifiedAt])
      if (pastWindow) return null
    }
    return Date.now() - row.created_at.getTime() > 5 * 60_000 ? 60 : checkDelay
  }
  const tradeNo = tx.trade_no?.trim() || null
  if (row.payment_trade_no && tradeNo && row.payment_trade_no !== tradeNo) return retryDelay
  try {
    await db.query(`UPDATE opcpay_credit_operations SET payment_status='paid',payment_checked_at=$2,
      payment_trade_no=coalesce($3,payment_trade_no),updated_at=now() WHERE id=$1`, [row.id, verifiedAt, tradeNo])
  } catch (error) {
    if ((error as { constraint?: string }).constraint !== 'idx_opcpay_payment_trade') throw error
    await db.query("UPDATE opcpay_credit_operations SET payment_status='review',updated_at=now() WHERE id=$1", [row.id])
    return null
  }
  if (!canConsume || flags.entitlement_query !== true) return 120
  const amount = row.checkout_points ?? (flags.purchase_request_query ? await legacyCheckoutPoints(pay, row) : null)
  if (!amount) {
    await db.query("UPDATE opcpay_credit_operations SET payment_status='review',updated_at=now() WHERE id=$1", [row.id])
    return null
  }
  if (row.checkout_points === null) {
    await db.query('UPDATE opcpay_credit_operations SET checkout_points=$2 WHERE id=$1', [row.id, amount])
  }
  const entitlement = await pay.access(row.actor_id, amount)
  if (entitlement.quota_unit !== 'POINT' || entitlement.requires_consumption !== true ||
    entitlement.access_granted !== true || !Number.isInteger(entitlement.remaining) || entitlement.remaining! < amount) return retryDelay
  const teamBalance = (await db.query<{ credits: number }>('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1 AND tenant_id=$2',
    [row.owner_user_id, row.tenant_id])).rows[0]?.credits ?? 0
  if (teamBalance > maxBalance - amount) return 120
  // Save the stable debit number and original team before sending the only external write.
  const redemption = (await db.query<Operation>(`INSERT INTO opcpay_credit_operations
    (tenant_id,actor_id,owner_user_id,action_id,kind,amount,reason,purchase_id)
    VALUES($1,$2,$3,$4,'redeem',$5,$6,$4) ON CONFLICT DO NOTHING RETURNING *`,
  [row.tenant_id, row.actor_id, row.owner_user_id, row.id, amount, checkoutReason])).rows[0]
  if (!redemption) return retryDelay
  return finishedRedemption(await settleRedemption(pay, redemption, canConsume, true)) ? null : retryDelay
}

/** Claim a durable check. Browsers read its saved state, and closing the page cannot interrupt settlement. */
export async function runOpCpaySettlementOnce() {
  const pay = getPay()
  if (!pay) return false
  const row = (await db.query<Operation>(`WITH next AS (
    SELECT id FROM opcpay_credit_operations WHERE next_check_at<=now() ORDER BY next_check_at,id
    FOR UPDATE SKIP LOCKED LIMIT 1)
    UPDATE opcpay_credit_operations o SET next_check_at=date_trunc('milliseconds', now()+interval '6 minutes')
    FROM next WHERE o.id=next.id RETURNING o.*`)).rows[0]
  if (!row) return false
  let delay: number | null = retryDelay
  try {
    if (row.kind === 'redeem' && row.status === 'confirmed') {
      delay = finishedRedemption(await deliver(row.id)) ? null : retryDelay
    } else if (row.kind === 'purchase') {
      delay = await settleCheckout(pay, row)
    } else if (finishedRedemption(row)) {
      delay = null
    } else {
      const capabilities = await pay.capabilities()
      delay = finishedRedemption(await settleRedemption(pay, row,
        capabilities.provider_configured === true && capabilities.capabilities?.consumption === true)) ? null : retryDelay
    }
  } catch {
    // Provider errors and interrupted writes leave the original order and debit IDs available for recovery.
  }
  await db.query(`UPDATE opcpay_credit_operations SET next_check_at=now()+($2::int*interval '1 second')
    WHERE id=$1 AND next_check_at=$3`, [row.id, delay, row.next_check_at])
  return true
}

export function startOpCpaySettlement(onError: (error: unknown) => void) {
  if (!getPay()) return async () => {}
  let running: Promise<unknown> | undefined
  const tick = () => {
    if (!running) running = runOpCpaySettlementOnce().catch(onError).finally(() => { running = undefined })
  }
  const timer = setInterval(tick, 3000)
  tick()
  return async () => { clearInterval(timer); await running }
}
