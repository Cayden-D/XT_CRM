import type { PoolClient } from 'pg'
import { config } from '../config.js'
import { billingImageKey, publishedImageKeys } from './image-billing.js'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'
import { isQwenModel, QWEN_MODELS, type QwenModel } from '../llm/qwen.js'
import { IMAGE_MODELS, type ImageModelId } from '../llm/apimart-image.js'

/**
 * Teams: a top-level account (opened by the super administrator) and the sub-accounts it opened. The super administrator
 * chooses each team's text and image model and gives it credits; modified pictures used when listing a collected
 * product cost CREDITS_PER_IMAGE each. The super administrator's own team is not limited and sets the defaults for background work that
 * belongs to no one in particular.
 */
export const CREDITS_PER_IMAGE = 2
export const DEFAULT_IMAGE_MODEL: ImageModelId = 'gpt-image-2.5-flare'
export const TEXT_MODEL_CHOICES = QWEN_MODELS
export const IMAGE_MODEL_CHOICES = IMAGE_MODELS
type Queryable = Pick<PoolClient, 'query'>
export type Team = { ownerId: string; ownerName: string; unlimited: boolean; textModel: QwenModel; imageModel: ImageModelId; credits: number }

const textModel = (value: unknown): QwenModel => typeof value === 'string' && isQwenModel(value) ? value : config.QWEN_DEFAULT_MODEL
const imageModel = (value: unknown): ImageModelId => (IMAGE_MODELS as readonly string[]).includes(String(value)) ? value as ImageModelId : DEFAULT_IMAGE_MODEL

async function teamByOwner(tenantId: string, ownerId: string, client: Queryable = db): Promise<Team> {
  const row = (await client.query(`SELECT u.id,u.display_name,EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='super_admin') AS unlimited,
      s.text_model,s.image_model,coalesce(s.credits,0) AS credits
    FROM users u LEFT JOIN team_ai_settings s ON s.owner_user_id=u.id WHERE u.id=$1 AND u.tenant_id=$2`, [ownerId, tenantId])).rows[0]
  if (!row) throw new IntegrationError('TEAM_NOT_FOUND', '找不到该账号所属的团队。', 404)
  return { ownerId: row.id, ownerName: row.display_name, unlimited: row.unlimited, textModel: textModel(row.text_model), imageModel: imageModel(row.image_model), credits: Number(row.credits) }
}

/** The team an account belongs to: its own if it is top-level, else the team of the account that opened it. */
export async function teamOf(tenantId: string, userId: string, client: Queryable = db): Promise<Team> {
  // A system administrator keeps their own identity while managing another workspace, without creating shadow users
  // or charging that workspace's staff. Scheduled work and ordinary team accounting retain their existing rules.
  const global = (await client.query("SELECT tenant_id FROM users WHERE id=$1 AND is_platform_admin AND status='active' AND deleted_at IS NULL", [userId])).rows[0]
  if (global) return { ...await teamByOwner(global.tenant_id,userId,client), unlimited:true }
  const row = (await client.query('SELECT coalesce(parent_user_id,id) AS owner FROM users WHERE id=$1 AND tenant_id=$2', [userId, tenantId])).rows[0]
  if (!row) throw new IntegrationError('TEAM_NOT_FOUND', '找不到该账号所属的团队。', 404)
  return teamByOwner(tenantId, row.owner, client)
}

/** Models for work started by no one in particular (scheduled reviews): the super administrator's team. */
export async function defaultTeam(tenantId: string): Promise<Pick<Team, 'textModel' | 'imageModel'>> {
  const owner = (await db.query(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id
    WHERE u.tenant_id=$1 AND r.code='super_admin' AND u.deleted_at IS NULL ORDER BY u.created_at LIMIT 1`, [tenantId])).rows[0]
  return owner ? teamByOwner(tenantId, owner.id) : { textModel: config.QWEN_DEFAULT_MODEL, imageModel: DEFAULT_IMAGE_MODEL }
}

const insufficient = (credits: number, imageCount: number) => new IntegrationError('CREDITS_INSUFFICIENT', `团队积分不足：本次改动 ${imageCount} 张图片 × ${CREDITS_PER_IMAGE} 积分，需 ${imageCount * CREDITS_PER_IMAGE} 积分，当前剩余 ${credits}。请前往「我的积分」查看充值方式，或联系超级管理员调整额度。`, 402)

/** Check the actual planned batch before generation; final settlement is based on submitted, applied pictures. */
export async function requireListingCredits(tenantId: string, userId: string, imageCount: number,
  { client = db, minimum = 0 }: { client?: Queryable; minimum?: number } = {}) {
  if (!Number.isSafeInteger(imageCount) || imageCount < 0) throw new IntegrationError('IMAGE_BILLING_INVALID', '图片计费数量无效。', 409)
  const team = await teamOf(tenantId, userId, client)
  if (!team.unlimited && team.credits < minimum) {
    const required = Math.max(minimum, imageCount * CREDITS_PER_IMAGE)
    throw new IntegrationError('CREDITS_INSUFFICIENT', `团队积分不足：采集后自动上架至少需要 ${required} 积分，当前剩余 ${team.credits}。请先充值，或选择「仅保存到采集箱」。`, 402)
  }
  if (!team.unlimited && team.credits < imageCount * CREDITS_PER_IMAGE) throw insufficient(team.credits, imageCount)
  return team
}

type BillingSnapshot = { imageCount: number; perImage: number; assetIds: string[] }
async function ledger(client: Queryable, tenantId: string, ownerId: string, delta: number, balance: number, reason: 'adjust' | 'publish' | 'refund', actorId: string | null, refId: string | null, note: string | null, snapshot?: BillingSnapshot) {
  await client.query('INSERT INTO team_credit_ledger(tenant_id,owner_user_id,delta,balance_after,reason,note,ref_id,actor_id,image_count,credits_per_image,image_asset_ids)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [tenantId, ownerId, delta, balance, reason, note, refId, actorId, snapshot?.imageCount ?? null, snapshot?.perImage ?? null, snapshot?.assetIds ?? null])
}

/** The durable asset application, current shop and final draft all have to agree; queue report counters are not a bill. */
export async function listingImageBill(client: Queryable, tenantId: string, productId: string, draftId: string): Promise<BillingSnapshot> {
  const draft = (await client.query('SELECT connection_id,data_body FROM integration_1688_publish_drafts WHERE id=$1 AND tenant_id=$2 AND product_id=$3', [draftId, tenantId, productId])).rows[0]
  if (!draft) throw new IntegrationError('DRAFT_NOT_FOUND', '计费发布草稿不存在。', 404)
  const submitted = publishedImageKeys(draft.data_body?.formValues ?? {})
  const assets = (await client.query(`SELECT a.id,a.photo_url FROM image_assets a WHERE a.tenant_id=$1 AND a.status='completed'
    AND a.photo_status='uploaded' AND a.photo_connection_id=$2 AND a.applied_to IS NOT NULL
    AND (a.applied_to->>'productId'=$3 OR EXISTS(SELECT 1 FROM collected_products p
      WHERE p.tenant_id=$1 AND p.product_id=$3::uuid AND p.id::text=a.applied_to->>'collectedProductId'))
    ORDER BY a.id`, [tenantId, draft.connection_id, productId])).rows
  const seen = new Set<string>(), assetIds: string[] = []
  for (const asset of assets) {
    const key = billingImageKey(asset.photo_url)
    if (key && submitted.has(key) && !seen.has(key)) { seen.add(key); assetIds.push(asset.id) }
  }
  return { imageCount: assetIds.length, perImage: CREDITS_PER_IMAGE, assetIds }
}

const lockBill = (client: Queryable, tenantId: string, draftId: string) => client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`listing-credits:${tenantId}:${draftId}`])
/** Net outstanding charges preserve unknown results, allow a refunded retry and support old fixed-price refunds. */
const outstanding = async (client: Queryable, tenantId: string, draftId: string, ownerId?: string) => (await client.query(`SELECT owner_user_id,-sum(delta)::int AS amount FROM team_credit_ledger
  WHERE tenant_id=$1 AND ref_id=$2 AND reason IN ('publish','refund') AND ($3::uuid IS NULL OR owner_user_id=$3)
  GROUP BY owner_user_id HAVING sum(delta)<0`, [tenantId, draftId, ownerId ?? null])).rows

/** Takes credits in the caller's draft-claim transaction. Repeated calls for an outstanding bill take nothing more. */
export async function chargeListing(client: Queryable, tenantId: string, userId: string, productId: string, draftId: string) {
  const collected = (await client.query('SELECT 1 FROM collected_products WHERE tenant_id=$1 AND product_id=$2 LIMIT 1', [tenantId, productId])).rows.length > 0
  if (!collected) return null
  await lockBill(client, tenantId, draftId)
  const existing = await outstanding(client, tenantId, draftId)
  if (existing.length) return existing[0].owner_user_id as string
  const team = await teamOf(tenantId, userId, client)
  if (team.unlimited) return null
  const snapshot = await listingImageBill(client, tenantId, productId, draftId), amount = snapshot.imageCount * snapshot.perImage
  if (!amount) return null
  const row = (await client.query('UPDATE team_ai_settings SET credits=credits-$3,updated_at=now() WHERE owner_user_id=$1 AND tenant_id=$2 AND credits>=$3 RETURNING credits', [team.ownerId, tenantId, amount])).rows[0]
  if (!row) throw insufficient((await teamByOwner(tenantId, team.ownerId, client)).credits, snapshot.imageCount)
  await ledger(client, tenantId, team.ownerId, -amount, row.credits, 'publish', userId, draftId, `改动图片 ${snapshot.imageCount} 张 × ${snapshot.perImage} 积分`, snapshot)
  return team.ownerId
}

/** Refund exactly the persisted outstanding amount once, including historical ten-credit bills. */
export async function refundListing(tenantId: string, ownerId: string, actorId: string, draftId: string) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    await refundOutstandingListing(client, tenantId, actorId, draftId, '平台拒绝发布，按原扣费退回积分', ownerId)
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

export async function refundOutstandingListing(client: Queryable, tenantId: string, actorId: string, draftId: string, note: string, ownerId?: string) {
  await lockBill(client, tenantId, draftId)
  for (const pending of await outstanding(client, tenantId, draftId, ownerId)) {
    const owner = pending.owner_user_id
    const paid = (await client.query("SELECT image_count,credits_per_image,image_asset_ids FROM team_credit_ledger WHERE tenant_id=$1 AND owner_user_id=$2 AND ref_id=$3 AND reason='publish' ORDER BY created_at DESC,id DESC LIMIT 1", [tenantId, owner, draftId])).rows[0]
    const snapshot = paid?.image_count && paid.image_count * paid.credits_per_image === pending.amount ? { imageCount: paid.image_count, perImage: paid.credits_per_image, assetIds: paid.image_asset_ids } : undefined
    const row = (await client.query('UPDATE team_ai_settings SET credits=credits+$3,updated_at=now() WHERE tenant_id=$1 AND owner_user_id=$2 RETURNING credits', [tenantId, owner, pending.amount])).rows[0]
    if (row) await ledger(client, tenantId, owner, pending.amount, row.credits, 'refund', actorId, draftId, note, snapshot)
  }
}

/** Reads the team's balance and a page of its ledger from the same snapshot. */
export async function teamCreditActivity(tenantId: string, userId: string, requestedPage: number, pageSize: number) {
  const client = await db.connect()
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const team = await teamOf(tenantId, userId, client)
    const scope = [tenantId, team.ownerId]
    const count = await client.query<{ total: number }>('SELECT count(*)::int AS total FROM team_credit_ledger WHERE tenant_id=$1 AND owner_user_id=$2', scope)
    const { total } = count.rows[0]
    const page = Math.min(requestedPage, Math.max(1, Math.ceil(total / pageSize)))
    const { rows } = await client.query(`SELECT l.id,l.delta,l.balance_after,l.reason,l.note,l.created_at,
        a.display_name AS actor_name,coalesce(nullif(d.data_body #>> '{formValues,title}',''),p.name) AS product_title
      FROM (
        SELECT id,tenant_id,delta,balance_after,reason,note,created_at,actor_id,ref_id FROM team_credit_ledger
        WHERE tenant_id=$1 AND owner_user_id=$2 ORDER BY created_at DESC,id DESC LIMIT $3 OFFSET $4
      ) l
      LEFT JOIN users a ON a.id=l.actor_id AND a.tenant_id=l.tenant_id
      LEFT JOIN integration_1688_publish_drafts d ON d.id=l.ref_id AND d.tenant_id=l.tenant_id
      LEFT JOIN products p ON p.id=d.product_id AND p.tenant_id=l.tenant_id
      ORDER BY l.created_at DESC,l.id DESC`, [...scope, pageSize, (page - 1) * pageSize])
    await client.query('COMMIT')
    return { name: team.ownerName, unlimited: team.unlimited, credits: team.credits, perImage: CREDITS_PER_IMAGE, ledger: rows, total, page, pageSize }
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
}

/** The super administrator's changes to a team: models and/or a credit adjustment (never below zero). */
export async function updateTeam(tenantId: string, ownerId: string, actorId: string, input: { textModel?: string; imageModel?: string; delta?: number; note?: string }) {
  const client = await db.connect()
  try {
    await client.query('BEGIN')
    const owner = (await client.query('SELECT id FROM users WHERE id=$1 AND tenant_id=$2 AND parent_user_id IS NULL AND deleted_at IS NULL', [ownerId, tenantId])).rows[0]
    if (!owner) throw new IntegrationError('TEAM_NOT_FOUND', '团队不存在。', 404)
    await client.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,updated_by) VALUES($1,$2,$3) ON CONFLICT(owner_user_id) DO NOTHING', [ownerId, tenantId, actorId])
    const current = (await client.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1 FOR UPDATE', [ownerId])).rows[0]
    const credits = Number(current.credits) + (input.delta ?? 0)
    if (credits < 0) throw new IntegrationError('CREDITS_NEGATIVE', `扣减后积分不能小于 0（当前 ${current.credits}）。`, 400)
    await client.query(`UPDATE team_ai_settings SET text_model=CASE WHEN $2::text IS NULL THEN text_model ELSE $2 END,image_model=CASE WHEN $3::text IS NULL THEN image_model ELSE $3 END,
      credits=$4,updated_by=$5,updated_at=now() WHERE owner_user_id=$1`, [ownerId, input.textModel ?? null, input.imageModel ?? null, credits, actorId])
    if (input.delta) await ledger(client, tenantId, ownerId, input.delta, credits, 'adjust', actorId, null, input.note?.trim() || null)
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data)VALUES($1,$2,'team.ai.update','user',$3,$4)", [tenantId, actorId, ownerId, JSON.stringify(input)])
    await client.query('COMMIT')
  } catch (error) { await client.query('ROLLBACK'); throw error } finally { client.release() }
  return teamByOwner(tenantId, ownerId)
}

/** Every team for the super administrator's page: owner, members, models, credits and recent movements. */
export async function listTeams(tenantId: string) {
  const rows = (await db.query(`SELECT u.id,u.display_name,u.email::text,u.status,
      EXISTS(SELECT 1 FROM user_roles ur JOIN roles r ON r.id=ur.role_id WHERE ur.user_id=u.id AND r.code='super_admin') AS unlimited,
      (SELECT count(*)::int FROM users m WHERE m.parent_user_id=u.id AND m.deleted_at IS NULL) AS members,
      s.text_model,s.image_model,coalesce(s.credits,0) AS credits,
      coalesce((SELECT json_agg(l ORDER BY l.created_at DESC) FROM (SELECT delta,balance_after,reason,note,created_at FROM team_credit_ledger WHERE owner_user_id=u.id ORDER BY created_at DESC LIMIT 5) l),'[]') AS ledger
    FROM users u LEFT JOIN team_ai_settings s ON s.owner_user_id=u.id
    WHERE u.tenant_id=$1 AND u.parent_user_id IS NULL AND u.deleted_at IS NULL ORDER BY 5 DESC,u.created_at`, [tenantId])).rows
  return rows.map(r => ({ ownerId: r.id, name: r.display_name, email: r.email, status: r.status, unlimited: r.unlimited, members: r.members, textModel: textModel(r.text_model), imageModel: imageModel(r.image_model), credits: Number(r.credits), ledger: r.ledger }))
}
