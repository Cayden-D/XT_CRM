import { opcpay, opcpayError, type Access, type Consumption, type Purchase } from 'opcpay'
import { config } from '../config.js'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'
import { teamOf } from './teams.js'

type Scope = { tenantId: string; actorId: string; ownerId: string }
type Kind = 'purchase' | 'redeem'
type Operation = {
  id: string
  action_id: string
  owner_user_id: string
  kind: Kind
  status: 'pending' | 'ready' | 'failed' | 'confirmed' | 'delivered'
  sku_id: string | null
  price_version: number | null
  callback_url: string | null
  purchase_url: string | null
  purchase_qr_url: string | null
  expires_at: Date | null
  amount: number | null
  reason: string | null
}
type Sku = { skuId: string; priceVersion: number }
const redeemReason = '转入 CRM 团队积分'
const maxPoints = 99_999_999
const maxBalance = 2_147_483_647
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
  const canPurchase = canRedeem && flags.purchase_entry === true && product.capability_status === 'ENABLED'
  const plans = (canPurchase ? product.charging_options ?? [] : []).filter(item =>
    item.billing_mode === 'QUANTITY' && item.entitlement_rule === 'QUOTA' && item.quota_unit === 'POINT'
    && Number.isSafeInteger(item.quota_amount) && item.quota_amount! > 0
    && typeof item.sku_id === 'string' && item.sku_id.length > 0 && item.sku_id.length <= 128
    && Number.isInteger(item.price_version) && item.price_version >= 0 && item.price_version <= maxBalance
    && typeof item.display_name === 'string' && item.currency === 'CNY'
    && typeof item.price === 'string' && /^\d+(?:\.\d{1,2})?$/.test(item.price) && Number(item.price) > 0
  ).map(item => ({ skuId: item.sku_id, name: item.display_name, price: item.price, points: item.quota_amount!, priceVersion: item.price_version }))
  return { points, canRedeem, canPurchase, plans, flags, configured: capabilities.provider_configured === true }
}

async function access(pay: opcpay, actorId: string) {
  try { return await pay.access(actorId) } catch { throw unavailable() }
}

const pointBalance = (entitlement: Access) => entitlement.quota_unit === 'POINT'
  && entitlement.requires_consumption === true && Number.isSafeInteger(entitlement.remaining) && entitlement.remaining! >= 0
  ? entitlement.remaining! : null

const operationSummary = (row: Operation) => {
  const expired = row.status === 'ready' && row.expires_at !== null && row.expires_at.getTime() <= Date.now()
  return {
    actionId: row.action_id, skuId: row.sku_id, priceVersion: row.price_version,
    status: expired ? 'expired' as const : row.status, amount: row.amount,
    purchaseUrl: !expired && row.status === 'ready' ? row.purchase_url : null,
    qrUrl: !expired && row.status === 'ready' ? row.purchase_qr_url : null,
  }
}

async function operation(scope: Scope, kind: Kind, actionId: string) {
  return (await db.query<Operation>(`SELECT * FROM opcpay_credit_operations
    WHERE tenant_id=$1 AND actor_id=$2 AND kind=$3 AND action_id=$4`, [scope.tenantId, scope.actorId, kind, actionId])).rows[0]
}

async function pending(scope: Scope, kind: Kind) {
  return (await db.query<Operation>(`SELECT * FROM opcpay_credit_operations
    WHERE tenant_id=$1 AND actor_id=$2 AND kind=$3 AND status IN ('pending','confirmed')`, [scope.tenantId, scope.actorId, kind])).rows[0]
}

export async function creditTopUp(scope: Scope) {
  const pay = getPay()
  if (!pay) return { enabled: false, plans: [], balance: null, transferable: 0, purchase: null, redeem: null }
  const [purchase, redeem, latest] = await Promise.all([
    pending(scope, 'purchase'), pending(scope, 'redeem'),
    db.query<Operation>(`SELECT * FROM opcpay_credit_operations WHERE tenant_id=$1 AND actor_id=$2
      AND kind='purchase' AND status='ready' AND (expires_at IS NULL OR expires_at>now())
      ORDER BY created_at DESC LIMIT 1`, [scope.tenantId, scope.actorId]),
  ])
  const current = await profile(pay).catch(error => {
    if (!purchase && !redeem) throw error
    return null
  })
  const entitlement = current?.points ? await access(pay, scope.actorId).catch(() => null) : null
  const balance = entitlement ? pointBalance(entitlement) : null
  const transferable = current?.canRedeem && entitlement?.access_granted === true ? Math.min(balance ?? 0, maxPoints) : 0
  const entry = purchase ?? (current?.canPurchase ? latest.rows[0] : undefined)
  return {
    enabled: current?.points === true || Boolean(purchase || redeem),
    plans: current?.plans ?? [], balance, transferable,
    purchase: entry ? operationSummary(entry) : null,
    redeem: redeem ? operationSummary(redeem) : null,
  }
}

function safeLink(raw: unknown, alipayApp = false) {
  if (typeof raw !== 'string') return null
  try {
    const url = new URL(raw)
    return !url.username && !url.password && (url.protocol === 'https:' || (alipayApp && url.protocol === 'alipays:'))
      ? raw : null
  } catch { return null }
}

function callbackUrl() {
  return safeLink(new URL('/#/settings/credits', config.CORS_ORIGIN).href)
}

async function reserve(scope: Scope, kind: Kind, actionId: string, input: Sku & { callbackUrl: string | null } | { amount: number; reason: string }) {
  const sku = 'skuId' in input ? input : null
  const redemption = 'amount' in input ? input : null
  const row = (await db.query<Operation>(`INSERT INTO opcpay_credit_operations
    (tenant_id,actor_id,owner_user_id,kind,action_id,sku_id,price_version,callback_url,amount,reason)
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT DO NOTHING RETURNING *`, [
    scope.tenantId, scope.actorId, scope.ownerId, kind, actionId,
    sku?.skuId ?? null, sku?.priceVersion ?? null, sku?.callbackUrl ?? null, redemption?.amount ?? null, redemption?.reason ?? null,
  ])).rows[0]
  if (row) return { row, created: true }
  const existing = await operation(scope, kind, actionId) ?? await pending(scope, kind)
  if (!existing) throw new IntegrationError('OPCPAY_RETRY', '上一次操作刚处理完，请刷新权益后重试。', 409)
  return { row: existing, created: false }
}

export async function buyCreditPackage(scope: Scope, actionId: string, sku: Sku) {
  let row = await operation(scope, 'purchase', actionId) ?? await pending(scope, 'purchase')
  if (row && (row.sku_id !== sku.skuId || row.price_version !== sku.priceVersion)) {
    throw new IntegrationError('OPCPAY_PURCHASE_CONFLICT', '请先处理原套餐的购买请求。', 409)
  }
  if (row && row.status !== 'pending') return operationSummary(row)
  const pay = getPay()
  if (!pay) throw unavailable()
  const current = await profile(pay)
  let created = false
  if (!row) {
    if (!current.plans.some(item => item.skuId === sku.skuId && item.priceVersion === sku.priceVersion)) {
      throw new IntegrationError('OPCPAY_PACKAGE_UNAVAILABLE', '该积分套餐或价格已更新，请刷新后重选。', 409)
    }
    const reserved = await reserve(scope, 'purchase', actionId, { ...sku, callbackUrl: callbackUrl() })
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
        if (original.status === 'EXPIRED') return operationSummary(await updateStatus(row, 'failed'))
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
      if (created && error instanceof opcpayError && error.status === 400 && error.retryable === false) return operationSummary(await updateStatus(row, 'failed'))
    }
  }
  if (result?.idempotency_key !== row.id) return operationSummary(row)
  if (result.status === 'FAILED') return operationSummary(await updateStatus(row, 'failed'))
  const url = result.status === 'READY' ? safeLink(result.purchase_url, true) : null
  if (!url) return operationSummary(row)
  // The provider's timestamp without a zone denotes Beijing time.
  const stamp = result.expire_time
  const expires = stamp && new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(stamp) ? stamp.replace(' ', 'T') + '+08:00' : stamp)
  await db.query(`UPDATE opcpay_credit_operations SET status='ready',purchase_url=$2,purchase_qr_url=$3,expires_at=$4,updated_at=now()
    WHERE id=$1 AND status='pending'`, [row.id, url, safeLink(result.purchase_qr_code), expires && Number.isFinite(expires.getTime()) ? expires : null])
  return operationSummary((await operation(scope, 'purchase', row.action_id))!)
}

async function updateStatus(row: Operation, status: 'failed' | 'confirmed') {
  const updated = (await db.query<Operation>(`UPDATE opcpay_credit_operations SET status=$2,updated_at=now()
    WHERE id=$1 AND status='pending' RETURNING *`, [row.id, status])).rows[0]
  return updated ?? (await db.query<Operation>('SELECT * FROM opcpay_credit_operations WHERE id=$1', [row.id])).rows[0]
}

export async function redeemCreditBalance(scope: Scope, actionId: string) {
  let row = await operation(scope, 'redeem', actionId) ?? await pending(scope, 'redeem')
  if (row?.status === 'confirmed') return operationSummary(await deliver(row, scope))
  if (row && row.status !== 'pending') return operationSummary(row)
  const pay = getPay()
  if (!pay) throw unavailable()
  const current = await profile(pay)
  let created = false
  if (!row) {
    if (!current.canRedeem) throw unavailable()
    const entitlement = await access(pay, scope.actorId)
    const balance = pointBalance(entitlement)
    if (!balance || entitlement.access_granted !== true) {
      throw new IntegrationError('OPCPAY_NO_CREDIT', '当前没有可转入的支付宝积分。可先选择套餐购买，再刷新权益。', 409)
    }
    const team = await teamOf(scope.tenantId, scope.actorId)
    const amount = Math.min(balance, maxPoints, maxBalance - team.credits)
    if (amount <= 0) throw new IntegrationError('OPCPAY_BALANCE_LIMIT', '团队积分余额已达上限。', 409)
    const reserved = await reserve(scope, 'redeem', actionId, { amount, reason: redeemReason })
    row = reserved.row
    created = reserved.created
    if (row.status === 'confirmed') return operationSummary(await deliver(row, scope))
    if (row.status !== 'pending') return operationSummary(row)
  }
  if (!current.configured || current.flags.consumption !== true) return operationSummary(row)
  let result: Consumption | undefined
  if (!created) {
    try { result = await pay.consumption(scope.actorId, row.id) } catch { /* Recover with the same number and payload. */ }
  }
  if (!result || result.status === 'UNKNOWN') {
    try { result = await pay.consume({ userId: scope.actorId, idempotencyKey: row.id, amount: row.amount!, reason: row.reason! }) }
    catch { return operationSummary(row) }
  }
  if (result.idempotency_key !== row.id) return operationSummary(row)
  if (result.status === 'FAILED' && result.confirmed === false && result.consumed === 0) {
    return operationSummary(await updateStatus(row, 'failed'))
  }
  if (result.status !== 'SUCCEEDED' || result.confirmed !== true || result.quota_unit !== 'POINT' || result.consumed !== row.amount) {
    return operationSummary(row)
  }
  const confirmed = await updateStatus(row, 'confirmed')
  return operationSummary(confirmed.status === 'confirmed' ? await deliver(confirmed, scope) : confirmed)
}

/** The balance, receipt and delivery status commit together. The original team receives the points on recovery. */
async function deliver(operation: Operation, scope: Scope) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const row = (await client.query<Operation>('SELECT * FROM opcpay_credit_operations WHERE id=$1 FOR UPDATE', [operation.id])).rows[0]
    if (row.status === 'confirmed') {
      const { owner_user_id: owner, amount } = row
      await client.query(`INSERT INTO team_ai_settings(owner_user_id,tenant_id) VALUES($1,$2)
        ON CONFLICT(owner_user_id) DO NOTHING`, [owner, scope.tenantId])
      const balance = (await client.query<{ credits: number }>(`UPDATE team_ai_settings SET credits=credits+$3,updated_at=now()
        WHERE owner_user_id=$1 AND tenant_id=$2 AND credits<=$4 RETURNING credits`,
      [owner, scope.tenantId, amount, maxBalance - amount!])).rows[0]
      if (!balance) throw new IntegrationError('OPCPAY_DELIVERY_PENDING', '支付宝已确认扣减，积分暂未到账。请继续转入原记录或联系管理员。', 409)
      await client.query(`INSERT INTO team_credit_ledger(tenant_id,owner_user_id,delta,balance_after,reason,note,ref_id,actor_id)
        VALUES($1,$2,$3,$4,'recharge','支付宝积分转入',$5,$6)`, [scope.tenantId, owner, amount, balance.credits, row.id, scope.actorId])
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
