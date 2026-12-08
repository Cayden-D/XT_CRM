import type { PoolClient } from 'pg'
import { config } from '../config.js'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'

/** Deployment-managed workspace accounts are trusted local configuration, not platform token introspection. */
export async function consoleTokenWorkspaceShops(tenantId:string,client?:PoolClient){
  const query=client??db
  // to_jsonb keeps deployments without the optional workspace registry compatible.
  const tenant=(await query.query("SELECT to_jsonb(t)->>'ali1688_owner_id' AS owner_id FROM tenants t WHERE id=$1 FOR SHARE",[tenantId])).rows[0]
  if(!tenant)throw new IntegrationError('NOT_FOUND','当前工作区不存在。',404)
  const registry=(await query.query("SELECT to_regclass('public.tenant_1688_shops') IS NOT NULL AS available")).rows[0].available
  const registered=registry?(await query.query('SELECT ali_id FROM public.tenant_1688_shops WHERE tenant_id=$1 FOR SHARE',[tenantId])).rows:[]
  const ids=[...new Set([tenant.owner_id,...registered.map(row=>row.ali_id)].filter((id):id is string=>typeof id==='string'&&/^\d{1,30}$/.test(id)))]
  const names=ids.length?(await query.query('SELECT id,ali_id,display_name,status FROM integration_1688_connections WHERE tenant_id=$1 AND ali_id=ANY($2::text[]) AND app_key=$3 ORDER BY created_at',[tenantId,ids,config.ALI1688_APP_KEY??null])).rows:[]
  return {
    data:ids.map(aliId=>{const saved=names.find(row=>row.ali_id===aliId);return {aliId,label:saved?.display_name??`店铺账号 ${aliId}`,connectionId:saved?.id??null,status:saved?.status??null}}),
    defaultAliId:ids.includes(tenant.owner_id)?tenant.owner_id as string:ids.length===1?ids[0]:null,
    restricted:tenant.owner_id!==null||registered.length>0,
    canAddShop:registry,
  }
}
