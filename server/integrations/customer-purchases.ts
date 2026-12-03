import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { IntegrationError } from './1688.js'

export type PurchaseScope = {kind:'customer'|'product'|'listing';id:string}
export type PurchaseQuery = {status:'paid'|'all'|'unpaid'|'closed'|'refunded';search:string;from?:string;to?:string;page:number;pageSize:number}
const numberValue=(key:string)=>`CASE WHEN length(item->>'${key}')<=30 AND item->>'${key}' ~ '^[0-9]+(\\.[0-9]+)?$' THEN (item->>'${key}')::numeric END`
// Both apps represent the same seller, but their connection UUIDs are deliberately independent.
const links=`platform_links AS (
 SELECT pc.id AS connection_id,l.offer_id,(array_agg(l.id ORDER BY l.synced_at DESC,l.id))[1] AS listing_id,
   count(DISTINCT p.id)::int AS bound_count,(array_agg(p.id) FILTER(WHERE p.id IS NOT NULL))[1] AS bound_product
 FROM integration_1688_perf_connections pc JOIN integration_1688_connections sc ON sc.tenant_id=pc.tenant_id AND sc.ali_id=pc.ali_id
 JOIN integration_1688_listings l ON l.connection_id=sc.id AND l.tenant_id=pc.tenant_id
 LEFT JOIN products p ON p.id=l.product_id AND p.tenant_id=pc.tenant_id AND p.deleted_at IS NULL
 WHERE pc.tenant_id=$1 GROUP BY pc.id,l.offer_id
), link_keys AS (
 SELECT connection_id,offer_id FROM platform_links UNION SELECT connection_id,offer_id FROM customer_order_product_bindings WHERE tenant_id=$1
), resolved_links AS (
 SELECT k.*,a.listing_id,coalesce(a.bound_count,0) AS bound_count,coalesce(m.revision,0) AS binding_revision,
   CASE WHEN a.bound_count=1 THEN a.bound_product WHEN coalesce(a.bound_count,0)=0 THEN mp.id END AS product_id,
   CASE WHEN a.bound_count=1 THEN 'platform' WHEN a.bound_count>1 THEN 'conflict' WHEN mp.id IS NOT NULL THEN 'manual' ELSE 'none' END AS binding_source
 FROM link_keys k LEFT JOIN platform_links a USING(connection_id,offer_id)
 LEFT JOIN customer_order_product_bindings m ON m.connection_id=k.connection_id AND m.offer_id=k.offer_id AND m.tenant_id=$1
 LEFT JOIN products mp ON mp.id=m.product_id AND mp.tenant_id=$1 AND mp.deleted_at IS NULL
)`
async function target(client:PoolClient,t:string,scope:PurchaseScope){
 const table=scope.kind==='customer'?'perf_buyers':scope.kind==='product'?'products':'integration_1688_listings'
 const row=(await client.query(`SELECT id FROM ${table} WHERE id=$1 AND tenant_id=$2${scope.kind==='product'?' AND deleted_at IS NULL':''}`,[scope.id,t])).rows[0]
 if(!row)throw new IntegrationError('NOT_FOUND','客户或产品不存在。',404)
}
function scopeFilter(scope:PurchaseScope){
 if(scope.kind==='customer')return `EXISTS(SELECT 1 FROM perf_buyer_identities bi JOIN perf_buyers b ON b.id=bi.buyer_id AND b.tenant_id=$1 AND b.connection_id=bi.connection_id WHERE bi.connection_id=o.connection_id AND bi.open_uid=o.buyer_open_uid AND b.id=$2::uuid)`
 if(scope.kind==='product')return `EXISTS(SELECT 1 FROM resolved_links rl WHERE rl.connection_id=o.connection_id AND rl.product_id=$2::uuid AND o.items @> jsonb_build_array(jsonb_build_object('productId',rl.offer_id)))`
 return `EXISTS(SELECT 1 FROM integration_1688_listings l JOIN integration_1688_connections sc ON sc.id=l.connection_id AND sc.tenant_id=$1 WHERE l.id=$2::uuid AND l.tenant_id=$1 AND sc.ali_id=pc.ali_id AND o.items @> jsonb_build_array(jsonb_build_object('productId',l.offer_id)))`
}
function cte(scope:PurchaseScope,canCatalog:boolean){
 const itemFilter=scope.kind==='product'?`AND rl.product_id=$2::uuid`:scope.kind==='listing'?`AND e.offer_id=(SELECT offer_id FROM integration_1688_listings WHERE id=$2::uuid AND tenant_id=$1)`:''
 return `WITH ${links}, scoped_orders AS (
 SELECT o.*,pc.display_name AS shop,bi.buyer_id FROM perf_orders o
 JOIN integration_1688_perf_connections pc ON pc.id=o.connection_id AND pc.tenant_id=$1
 LEFT JOIN perf_buyer_identities bi ON bi.connection_id=o.connection_id AND bi.open_uid=o.buyer_open_uid
 AND EXISTS(SELECT 1 FROM perf_buyers ib WHERE ib.id=bi.buyer_id AND ib.tenant_id=$1 AND ib.connection_id=o.connection_id)
 WHERE o.tenant_id=$1 AND ${scopeFilter(scope)}
 AND ($3='all' OR ($3='paid' AND o.paid_at IS NOT NULL AND o.status NOT IN ('cancel','terminated'))
   OR ($3='unpaid' AND o.paid_at IS NULL AND o.status NOT IN ('cancel','terminated'))
   OR ($3='closed' AND o.status IN ('cancel','terminated')) OR ($3='refunded' AND o.refund_amount>0))
 AND ($4::date IS NULL OR o.placed_at>=($4::date::timestamp AT TIME ZONE 'Asia/Shanghai'))
 AND ($5::date IS NULL OR o.placed_at<(($5::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai'))
 AND ($8::uuid IS NULL OR bi.buyer_id=$8::uuid)
 ), expanded AS (
 SELECT o.id AS order_uuid,o.order_id,o.connection_id,o.shop,o.buyer_id,o.placed_at,o.paid_at,o.status,o.refund_amount AS order_refund_amount,
 CASE WHEN item->>'productId' ~ '^[0-9]{1,30}$' THEN item->>'productId' END AS offer_id,
 nullif(left(item->>'name',500),'') AS name,nullif(left(item->>'sku',1000),'') AS sku,${numberValue('quantity')} AS quantity,${numberValue('amount')} AS amount
 FROM scoped_orders o CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(o.items)='array' THEN o.items ELSE '[]' END) item
 ), items AS (
 SELECT e.*,rl.listing_id,rl.product_id,p.name AS product_name,coalesce(rl.binding_source,'none') AS binding_source,coalesce(rl.binding_revision,0) AS binding_revision
 FROM expanded e LEFT JOIN resolved_links rl ON rl.connection_id=e.connection_id AND rl.offer_id=e.offer_id
 LEFT JOIN products p ON p.id=rl.product_id AND p.tenant_id=$1 AND p.deleted_at IS NULL
 LEFT JOIN perf_buyers cb ON cb.id=e.buyer_id AND cb.tenant_id=$1
 LEFT JOIN cust_profiles cp ON cp.buyer_id=cb.id AND cp.tenant_id=$1
 WHERE e.offer_id IS NOT NULL ${itemFilter} AND ($7::text IS NULL OR e.offer_id=$7)
 AND ($6='' OR strpos(lower(coalesce(e.name,'')||' '||e.offer_id||' '||coalesce(e.sku,'')||' '||${canCatalog?"coalesce(p.name,'')":"''"}||' '||coalesce(cp.name,'')||' '||coalesce(cp.wangwang_id,'')||' '||coalesce(cb.taobao_nick,cb.login_id,'')),lower($6))>0)
 )`
}
const totals=`count(DISTINCT order_uuid)::int AS order_count,
 CASE WHEN count(*) FILTER(WHERE quantity IS NULL)>0 THEN NULL ELSE sum(quantity)::float END AS quantity,
 CASE WHEN count(*) FILTER(WHERE amount IS NULL)>0 THEN NULL ELSE sum(amount)::float END AS amount,
 min(placed_at) AS first_order_at,max(placed_at) AS last_order_at,
 count(DISTINCT order_uuid) FILTER(WHERE order_refund_amount>0)::int AS refunded_orders`
async function coverage(client:PoolClient,t:string,scope:PurchaseScope){
 let condition=scope.kind==='customer'?`c.id=(SELECT connection_id FROM perf_buyers WHERE tenant_id=$1 AND id=$2::uuid)`
 :scope.kind==='product'?`EXISTS(SELECT 1 FROM resolved_links rl WHERE rl.connection_id=c.id AND rl.product_id=$2::uuid)`
 :`EXISTS(SELECT 1 FROM integration_1688_listings l JOIN integration_1688_connections sc ON sc.id=l.connection_id AND sc.tenant_id=$1 WHERE l.id=$2::uuid AND l.tenant_id=$1 AND sc.ali_id=c.ali_id)`
 return (await client.query(`WITH ${links} SELECT c.id,c.display_name,c.status,c.orders_synced_from,c.orders_synced_until,c.history_days FROM integration_1688_perf_connections c WHERE c.tenant_id=$1 AND ${condition} ORDER BY c.created_at,c.id`,[t,scope.id])).rows
}
export async function purchaseHistory(t:string,scope:PurchaseScope,q:PurchaseQuery,mode:'products'|'customers'|'orders',canCatalog:boolean,detail:{offerId?:string;buyerId?:string}={}){
 const client=await db.connect()
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  await target(client,t,scope)
  if(detail.buyerId&&!(await client.query('SELECT 1 FROM perf_buyers WHERE id=$1 AND tenant_id=$2',[detail.buyerId,t])).rows.length)throw new IntegrationError('NOT_FOUND','客户不存在。',404)
  const params:unknown[]=[t,scope.id,q.status,q.from??null,q.to??null,q.search,detail.offerId??null,detail.buyerId??null]
  const base=cte(scope,canCatalog)
  const extra=mode==='products'?`SELECT connection_id,offer_id,max(shop) AS shop,(array_agg(name ORDER BY placed_at DESC,order_uuid DESC) FILTER(WHERE name IS NOT NULL))[1] AS name,
    coalesce(array_agg(DISTINCT sku ORDER BY sku) FILTER(WHERE sku IS NOT NULL),'{}') AS skus,${totals},
    (array_agg(product_id) FILTER(WHERE product_id IS NOT NULL))[1] AS product_id,max(product_name) AS product_name,
    (array_agg(listing_id) FILTER(WHERE listing_id IS NOT NULL))[1] AS listing_id,max(binding_source) AS binding_source,max(binding_revision) AS binding_revision
    FROM items GROUP BY connection_id,offer_id`
   :mode==='customers'?`SELECT i.buyer_id,i.connection_id,max(i.shop) AS shop,max(coalesce(cp.name,cp.wangwang_id,b.taobao_nick,b.login_id,'买家 …'||right(b.buyer_key,6))) AS name,${totals},count(DISTINCT offer_id)::int AS product_count
    FROM items i JOIN perf_buyers b ON b.id=i.buyer_id AND b.tenant_id=$1 AND b.connection_id=i.connection_id LEFT JOIN cust_profiles cp ON cp.buyer_id=b.id AND cp.tenant_id=$1 GROUP BY i.buyer_id,i.connection_id`
   :`SELECT order_uuid,order_id,connection_id,max(shop) AS shop,max(status) AS status,min(placed_at) AS placed_at,min(paid_at) AS paid_at,max(order_refund_amount)::float AS order_refund_amount,${totals},
    jsonb_agg(jsonb_build_object('offer_id',offer_id,'name',name,'sku',sku,'quantity',quantity,'amount',amount) ORDER BY offer_id,sku,name) AS items FROM items GROUP BY order_uuid,order_id,connection_id`
  const total=Number((await client.query(`${base}, grouped AS (${extra}) SELECT count(*)::int AS total FROM grouped`,params)).rows[0].total)
  const page=Math.min(q.page,Math.max(1,Math.ceil(total/q.pageSize)))
  const rows=(await client.query(`${base}, grouped AS (${extra}) SELECT * FROM grouped ORDER BY last_order_at DESC,${mode==='products'?'offer_id':mode==='customers'?'buyer_id':'order_uuid'} LIMIT $9 OFFSET $10`,[...params,q.pageSize,(page-1)*q.pageSize])).rows
  const summary=(await client.query(`${base} SELECT ${totals},count(DISTINCT buyer_id)::int AS customers,count(DISTINCT (connection_id,offer_id))::int AS products FROM items`,params)).rows[0]
  const gaps=(await client.query(`${base} SELECT count(*) FILTER(WHERE offer_id IS NULL)::int AS unidentified_items,count(DISTINCT order_uuid) FILTER(WHERE buyer_id IS NULL)::int AS unlinked_orders FROM expanded`,params)).rows[0]
  const shops=await coverage(client,t,scope)
  await client.query('COMMIT')
  return {data:rows.map(row=>!canCatalog&&mode==='products'?{...row,product_id:null,product_name:null,listing_id:null,binding_source:'hidden',binding_revision:0}:row),total,page,pageSize:q.pageSize,summary,gaps,shops}
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}

export async function bindHistoricalProduct(t:string,actor:string,requestId:string,connectionId:string,offerId:string,productId:string|null,revision:number){
 const client=await db.connect()
 try{
  await client.query('BEGIN')
  if(!(await client.query('SELECT 1 FROM integration_1688_perf_connections WHERE id=$1 AND tenant_id=$2',[connectionId,t])).rows.length)throw new IntegrationError('NOT_FOUND','店铺不存在。',404)
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`customer-product:${t}:${connectionId}:${offerId}`])
  if(!(await client.query("SELECT 1 FROM perf_orders WHERE tenant_id=$1 AND connection_id=$2 AND items @> jsonb_build_array(jsonb_build_object('productId',$3::text)) LIMIT 1",[t,connectionId,offerId])).rows.length)throw new IntegrationError('NOT_FOUND','该店铺没有这个商品的订单记录。',404)
  const current=(await client.query('SELECT * FROM customer_order_product_bindings WHERE tenant_id=$1 AND connection_id=$2 AND offer_id=$3 FOR UPDATE',[t,connectionId,offerId])).rows[0]
  if((current?.revision??0)!==revision)throw new IntegrationError('BINDING_CONFLICT','关联已经变化，请刷新后重新选择。',409)
  const live=(await client.query(`WITH ${links} SELECT bound_count FROM resolved_links WHERE connection_id=$2 AND offer_id=$3`,[t,connectionId,offerId])).rows[0]
  if(productId&&live?.bound_count>0)throw new IntegrationError('PLATFORM_BINDING_EXISTS','该商品已有平台关联，请在平台商品资料中维护。',409)
  if(productId&&!(await client.query("SELECT 1 FROM products WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL AND status='active' FOR SHARE",[productId,t])).rows.length)throw new IntegrationError('NOT_FOUND','请选择当前工作区已启用的系统产品。',404)
  const saved=(await client.query(`INSERT INTO customer_order_product_bindings AS b(tenant_id,connection_id,offer_id,product_id,updated_by)VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(connection_id,offer_id) DO UPDATE SET product_id=excluded.product_id,revision=b.revision+1,updated_by=excluded.updated_by,updated_at=now() RETURNING revision`,[t,connectionId,offerId,productId,actor])).rows[0]
  await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,before_data,after_data,request_id)VALUES($1,$2,'customer.product.bind','1688_perf_connection',$3,$4,$5,$6)",[t,actor,connectionId,JSON.stringify({offerId,productId:current?.product_id??null,revision}),JSON.stringify({offerId,productId,revision:saved.revision}),requestId])
  await client.query('COMMIT');return saved
 }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}
