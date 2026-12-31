import type { FastifyInstance, FastifyRequest } from 'fastify'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { z } from 'zod'
import { db } from '../db.js'
import { requireAuth, requirePermission, hasPermission } from '../auth.js'
import { IntegrationError } from '../integrations/1688.js'
import { loadProductData, saveProjection } from '../integrations/product-attributes.js'
import { imageUrl, storeImage, toPng } from '../integrations/image-workshop.js'
import { attributeSchema, measurementSchema, replaceAttributes, writeMeasurement } from './product-attributes.js'
import { imageId, imageMap, displayImage } from '../integrations/product-library-images.js'
import { catalogCoverUrls } from '../integrations/catalog-photos.js'
import { priceSql } from './1688-catalog.js'
import { catalogTypes, financials, financialSummary } from '../../shared/product-library.js'

type Json=Record<string,any>
const tenant=(r:FastifyRequest)=>r.authUser.tenantId
const allowed=(r:FastifyRequest,p:string)=>hasPermission(r.authUser.permissions,p)
const read=async(r:FastifyRequest,reply:any)=>{await requireAuth(r,reply);if(!reply.sent&&!allowed(r,'product:read')&&!allowed(r,'integration:read'))return reply.code(403).send({error:'FORBIDDEN',message:'没有查看产品目录的权限。'})}
const write=async(r:FastifyRequest,reply:any)=>{await requireAuth(r,reply);if(!reply.sent&&!allowed(r,'product:create')&&!allowed(r,'product:update'))return reply.code(403).send({error:'FORBIDDEN',message:'没有上传产品图片的权限。'})}
const ids=z.object({id:z.string().uuid()})
const image=z.string().max(4096).refine(v=>imageId.test(v)||(()=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.username&&!u.password}catch{return false}})(),'图片需要使用 HTTPS 地址或已上传图片。')
const amount=z.number().finite().min(0).max(1_000_000_000).multipleOf(0.0001)
const nullableAmount=amount.nullable()
const variant=z.object({id:z.string().uuid().optional(),label:z.string().trim().min(1).max(500),attributes:z.record(z.string().max(60),z.string().max(1000)).default({}),image:z.union([image,z.null()]).default(null),salePrice:amount,stock:amount.nullable().default(null),costPrice:nullableAmount.default(null),taxFee:nullableAmount.default(null),otherFee:nullableAmount.default(null)}).strict()
const tier=z.object({minQuantity:z.number().finite().min(0.0001).max(1_000_000_000).multipleOf(0.0001),unitPrice:amount,customerLevel:z.enum(['A','B','C','D']).nullable().optional(),validFrom:z.string().date().nullable().optional(),validUntil:z.string().date().nullable().optional()}).refine(v=>!v.validFrom||!v.validUntil||v.validUntil>=v.validFrom,'价格有效期的结束日期不能早于开始日期。')
const schema=z.object({revision:z.number().int().min(0).optional(),sku:z.string().trim().min(1).max(80),name:z.string().trim().min(1).max(200),type:z.enum(['stock','oem','odm','reference','other']),group:z.string().trim().max(120).nullable(),category:z.string().trim().max(120).nullable(),supplierName:z.string().trim().max(200).nullable(),referenceUrl:z.string().url().max(4096).nullable().refine(v=>v==null||/^https?:\/\//.test(v)),description:z.string().max(10000).nullable(),status:z.enum(['draft','active','inactive']),images:z.array(image).max(20),detailImages:z.array(image).max(30).default([]),salePrice:amount,costPrice:nullableAmount,taxFee:nullableAmount,otherFee:nullableAmount,variants:z.array(variant).max(500),prices:z.array(tier).max(100).optional(),attributes:z.array(attributeSchema).max(200),measurement:measurementSchema.optional()}).strict()
const live="l.status<>'deleted' AND coalesce(l.deletion_state,'') NOT IN ('deleted','deleting')"
// Directory visibility is narrower than association history used for SKU protection and record maintenance.
const catalogLive="lower(btrim(l.status))='published' AND coalesce(l.deletion_state,'active')='active'"

const variantFinancials=(v:Json,p:Json)=>financials({salePrice:v.unit_price??v.price??p.base_price,costPrice:v.cost_price??p.cost_price,taxFee:v.tax_fee??p.tax_fee,otherFee:v.other_fee??p.other_fee})
const productFinancials=(p:Json)=>financials({salePrice:p.base_price,costPrice:p.cost_price,taxFee:p.tax_fee,otherFee:p.other_fee})

async function detail(id:string,t:string,client:any=db){
  const p=(await client.query('SELECT * FROM products WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL',[id,t])).rows[0]
  if(!p)throw new IntegrationError('NOT_FOUND','产品不存在。',404)
  const variants=(await client.query('SELECT * FROM product_variants WHERE product_id=$1 AND tenant_id=$2 ORDER BY position,id',[id,t])).rows
  const attributes=await loadProductData(t,id,client)
  const prices=(await client.query('SELECT * FROM product_prices WHERE tenant_id=$1 AND product_id=$2 ORDER BY min_quantity',[t,id])).rows
  const listings=(await client.query(`SELECT l.id,l.connection_id,l.offer_id,l.status,l.deletion_state,c.display_name AS shop
    FROM integration_1688_listings l JOIN integration_1688_connections c ON c.id=l.connection_id AND c.tenant_id=l.tenant_id
    WHERE l.product_id=$1 AND l.tenant_id=$2 AND ${live} ORDER BY (${catalogLive}) DESC,l.synced_at DESC,l.id`,[id,t])).rows
  const source=(await client.query(`SELECT EXISTS(SELECT 1 FROM collected_products cp WHERE cp.tenant_id=$2 AND cp.product_id=$1) AS from_collection,
    CASE WHEN EXISTS(SELECT 1 FROM integration_1688_publish_drafts d WHERE d.tenant_id=$2 AND d.product_id=$1 AND d.status='published' AND d.offer_id ~ '^[0-9]{1,20}$') THEN 'published'
         WHEN EXISTS(SELECT 1 FROM integration_1688_publish_drafts d WHERE d.tenant_id=$2 AND d.product_id=$1 AND d.status IN ('submitting','unknown')) THEN 'pending'
    END AS system_publication`,[id,t])).rows[0]
  // Old successful submissions can have a confirmed ID before a listing snapshot exists.
  const unsyncedOffers=(await client.query(`SELECT d.id,d.connection_id,d.offer_id,c.display_name AS shop
    FROM integration_1688_publish_drafts d JOIN integration_1688_connections c ON c.id=d.connection_id AND c.tenant_id=d.tenant_id
    WHERE d.product_id=$1 AND d.tenant_id=$2 AND d.status='published' AND d.offer_id ~ '^[0-9]{1,20}$'
      AND NOT EXISTS(SELECT 1 FROM integration_1688_listings l WHERE l.tenant_id=d.tenant_id AND l.connection_id=d.connection_id AND l.offer_id=d.offer_id)
    ORDER BY d.updated_at DESC,d.id`,[id,t])).rows
  const refs=[...(p.images??[]),...(p.detail_images??[]),...variants.map((v:Json)=>v.image_url)]
  const [map,covers]=await Promise.all([imageMap(refs,t),catalogCoverUrls(t,[{key:id,product_id:id,listing_id:null}])])
  return {...p,prices,catalog_cover_url:covers.get(id)??null,image_previews:Object.fromEntries(refs.filter((r:unknown)=>typeof r==='string').map((r:string)=>[r,displayImage(r,map)])),image_refs:p.images??[],detail_image_refs:p.detail_images??[],images:(p.images??[]).map((r:string)=>displayImage(r,map)).filter(Boolean),detail_images:(p.detail_images??[]).map((r:string)=>displayImage(r,map)).filter(Boolean),variants:variants.map((v:Json)=>({...v,image_ref:v.image_url,image_url:v.image_url?displayImage(v.image_url,map):null,financials:variantFinancials(v,p)})),...attributes,...source,listings,unsynced_offers:unsyncedOffers,financials:productFinancials(p)}
}

async function save(r:FastifyRequest,id?:string){
  const d=schema.parse(r.body),t=tenant(r),client=await db.connect()
  try{
    await client.query('BEGIN')
    if(id){
      const current=(await client.query('SELECT catalog_revision FROM products WHERE id=$1 AND tenant_id=$2 AND deleted_at IS NULL FOR UPDATE',[id,t])).rows[0]
      if(!current)throw new IntegrationError('NOT_FOUND','产品不存在。',404)
      if(d.revision==null||d.revision!==current.catalog_revision)throw new IntegrationError('PRODUCT_CONFLICT','产品已被修改，请重新打开后保存。',409)
    }else if(d.variants.some(v=>v.id))throw new IntegrationError('VARIANT_INVALID','新产品不能使用其他产品的 SKU。',400)
    const refs=[...d.images,...d.detailImages,...d.variants.flatMap(v=>v.image?[v.image]:[])].filter(v=>imageId.test(v))
    if(refs.length){const found=(await client.query('SELECT id FROM product_library_images WHERE tenant_id=$1 AND id=ANY($2::uuid[])',[t,[...new Set(refs.map(v=>v.slice(14)))]] )).rows;if(found.length!==new Set(refs).size)throw new IntegrationError('IMAGE_INVALID','上传图片不存在或不属于当前工作区。',400)}
    const values=[t,d.sku,d.name,d.category||null,d.description,d.salePrice,d.status,JSON.stringify(d.images),JSON.stringify(d.detailImages),d.type,d.group||null,d.supplierName||null,d.referenceUrl,d.costPrice,d.taxFee,d.otherFee]
    if(!id)id=(await client.query(`INSERT INTO products(tenant_id,sku,name,category,description,base_price,status,images,detail_images,catalog_type,catalog_group,supplier_name,reference_url,cost_price,tax_fee,other_fee,base_currency)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,'CNY') RETURNING id`,values)).rows[0].id
    else await client.query(`UPDATE products SET sku=$2,name=$3,category=$4,description=$5,base_price=$6,status=$7,images=$8,detail_images=$9,catalog_type=$10,catalog_group=$11,supplier_name=$12,reference_url=$13,cost_price=$14,tax_fee=$15,other_fee=$16,updated_at=now() WHERE id=$17 AND tenant_id=$1`,[...values,id])
    const existing=(await client.query('SELECT id,position FROM product_variants WHERE product_id=$1 AND tenant_id=$2 FOR UPDATE',[id,t])).rows
    const existingIds=new Set(existing.map((v:Json)=>v.id)),given=d.variants.flatMap(v=>v.id?[v.id]:[])
    if(new Set(given).size!==given.length||given.some(v=>!existingIds.has(v)))throw new IntegrationError('VARIANT_INVALID','SKU 不属于该产品或重复使用。',400)
    const removed=existing.filter((v:Json)=>!given.includes(v.id)).map((v:Json)=>v.id)
    if(removed.length){
      const bound=(await client.query(`SELECT 1 FROM integration_1688_listings l CROSS JOIN LATERAL jsonb_array_elements(l.sku_bindings) b WHERE l.tenant_id=$1 AND l.product_id=$2 AND ${live} AND b->>'variantId'=ANY($3::text[]) LIMIT 1`,[t,id,removed])).rows.length
      if(bound)throw new IntegrationError('VARIANT_LINKED','要移除的 SKU 仍关联平台规格，请先解除该规格关联。',409)
      await client.query('DELETE FROM product_variants WHERE tenant_id=$1 AND product_id=$2 AND id=ANY($3::uuid[])',[t,id,removed])
    }
    const offset=Math.max(0,...existing.map((v:Json)=>v.position))+d.variants.length+1
    if(existing.length)await client.query('UPDATE product_variants SET position=position+$3 WHERE product_id=$1 AND tenant_id=$2',[id,t,offset])
    for(const [position,v] of d.variants.entries()){
      const vals=[t,id,position,v.label,JSON.stringify(v.attributes),v.image,v.salePrice,v.stock,v.costPrice,v.taxFee,v.otherFee]
      if(v.id)await client.query('UPDATE product_variants SET position=$3,label=$4,attributes=$5,image_url=$6,unit_price=$7,stock=$8,cost_price=$9,tax_fee=$10,other_fee=$11 WHERE tenant_id=$1 AND product_id=$2 AND id=$12',[...vals,v.id])
      else await client.query('INSERT INTO product_variants(tenant_id,product_id,position,label,attributes,image_url,unit_price,stock,cost_price,tax_fee,other_fee) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',vals)
    }
    if(d.prices){
      await client.query('DELETE FROM product_prices WHERE product_id=$1 AND tenant_id=$2',[id,t])
      for(const price of d.prices)await client.query('INSERT INTO product_prices(tenant_id,product_id,min_quantity,unit_price,customer_level,valid_from,valid_until)VALUES($1,$2,$3,$4,$5,$6,$7)',[t,id,price.minQuantity,price.unitPrice,price.customerLevel??null,price.validFrom??null,price.validUntil??null])
    }
    if(d.measurement){const {revision,...m}=d.measurement;await writeMeasurement(client,t,id!,r.authUser.sub,m,revision)}
    await replaceAttributes(client,t,id!,r.authUser.sub,d.attributes)
    await saveProjection(client,t,id!)
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'product.library.save','product',$3,$4,$5)",[t,r.authUser.sub,id,JSON.stringify({type:d.type,group:d.group,variants:d.variants.length,salePrice:d.salePrice,costPrice:d.costPrice,taxFee:d.taxFee,otherFee:d.otherFee}),r.id])
    await client.query('COMMIT')
    return detail(id!,t)
  }catch(e){await client.query('ROLLBACK');throw e}finally{client.release()}
}

export async function productLibraryRoutes(app:FastifyInstance){
  app.setErrorHandler((e:any,_r,reply)=>{
    if(e instanceof z.ZodError)return reply.code(400).send({error:'VALIDATION_ERROR',message:e.issues[0]?.message??'产品字段不正确。'})
    if(e.code==='23505')return reply.code(409).send({error:'PRODUCT_CONFLICT',message:e.constraint?.includes('product_prices')?'阶梯价格重复，请核对数量与客户等级。':'产品货号已存在，请使用其他货号。'})
    const status=e instanceof IntegrationError?e.statusCode:typeof e.statusCode==='number'&&e.statusCode<500?e.statusCode:500
    return reply.code(status).send({error:status<500?e.code??'VALIDATION_ERROR':'INTERNAL_SERVER_ERROR',message:status<500||e instanceof IntegrationError?e.message:'产品操作失败，请稍后重试。'})
  })
  app.get('/library',{preHandler:read},async r=>{
    const q=z.object({connectionId:z.string().uuid().optional(),search:z.string().trim().max(100).optional(),type:z.enum(['stock','oem','odm','reference','other']).optional(),group:z.string().max(120).optional(),category:z.string().trim().min(1).max(200).optional(),origin:z.enum(['all','local','platform']).default('all'),sort:z.enum(['recent','price_asc','price_desc','name']).default('recent'),page:z.coerce.number().int().min(1).max(10000).default(1),pageSize:z.coerce.number().int().min(1).max(60).default(24)}).parse(r.query)
    const t=tenant(r),params:unknown[]=[t],where=['true']
    const base=`WITH library AS (
      SELECT p.id,'product'::text AS kind,p.name,p.sku,p.catalog_type,p.catalog_group,coalesce(NULLIF(btrim(p.category),''),(SELECT NULLIF(btrim(l.snapshot->>'categoryName'),'') FROM integration_1688_listings l WHERE l.tenant_id=$1 AND l.product_id=p.id AND ${catalogLive}${q.connectionId?' AND l.connection_id=$2::uuid':''} AND NULLIF(btrim(l.snapshot->>'categoryName'),'') IS NOT NULL ORDER BY l.synced_at DESC NULLS LAST,l.id LIMIT 1)) AS category,p.supplier_name,p.base_currency AS currency,p.status,p.images,p.base_price,p.cost_price,p.tax_fee,p.other_fee,p.updated_at,
        coalesce((SELECT jsonb_agg(jsonb_build_object('id',l.id,'connection_id',l.connection_id,'offer_id',l.offer_id,'shop',c.display_name,'status',l.status)) FROM integration_1688_listings l JOIN integration_1688_connections c ON c.id=l.connection_id AND c.tenant_id=$1 WHERE l.product_id=p.id AND l.tenant_id=$1 AND ${catalogLive}),'[]') AS listings,
        coalesce((SELECT jsonb_agg(jsonb_build_object('unit_price',v.unit_price,'cost_price',v.cost_price,'tax_fee',v.tax_fee,'other_fee',v.other_fee)) FROM product_variants v WHERE v.product_id=p.id AND v.tenant_id=$1),'[]') AS skus
      FROM products p WHERE p.tenant_id=$1 AND p.deleted_at IS NULL AND p.status IN ('active','draft')
        AND (NOT EXISTS(SELECT 1 FROM integration_1688_listings history WHERE history.product_id=p.id AND history.tenant_id=$1)
          OR EXISTS(SELECT 1 FROM integration_1688_listings l WHERE l.product_id=p.id AND l.tenant_id=$1 AND ${catalogLive}))
      UNION ALL
      SELECT l.id,'listing',coalesce(l.title,l.offer_id),coalesce(l.snapshot->>'productCargoNumber',l.offer_id),'stock',NULL,NULLIF(btrim(l.snapshot->>'categoryName'),''),NULL,'CNY',l.status,
        CASE WHEN jsonb_typeof(l.snapshot->'image'->'images')='array' AND jsonb_array_length(l.snapshot->'image'->'images')>0 THEN l.snapshot->'image'->'images' ELSE CASE WHEN l.image_url IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(l.image_url) END END,
        ${priceSql('min')},NULL,NULL,NULL,l.synced_at,
        jsonb_build_array(jsonb_build_object('id',l.id,'connection_id',l.connection_id,'offer_id',l.offer_id,'shop',c.display_name,'status',l.status)),
        CASE WHEN jsonb_typeof(l.snapshot->'skuInfos')='array' THEN l.snapshot->'skuInfos' ELSE '[]'::jsonb END
      FROM integration_1688_listings l JOIN integration_1688_connections c ON c.id=l.connection_id AND c.tenant_id=$1 WHERE l.tenant_id=$1 AND ${catalogLive} AND (l.product_id IS NULL OR NOT EXISTS(SELECT 1 FROM products bound WHERE bound.id=l.product_id AND bound.tenant_id=$1 AND bound.deleted_at IS NULL))
    )`
    if(q.connectionId){params.push(q.connectionId);where.push(`EXISTS(SELECT 1 FROM jsonb_array_elements(listings) shop WHERE shop->>'connection_id'=$${params.length}::uuid::text)`)}
    if(q.search){params.push(`%${q.search.replace(/[\\%_]/g,m=>`\\${m}`)}%`);where.push(`(name ILIKE $${params.length} OR sku ILIKE $${params.length} OR supplier_name ILIKE $${params.length})`)}
    if(q.group){params.push(q.group);where.push(`catalog_group=$${params.length}`)}
    if(q.origin!=='all')where.push(q.origin==='local'?"jsonb_array_length(listings)=0":"jsonb_array_length(listings)>0")
    // Keep all category choices reachable while the category itself is selected.
    const categoryParams=[...params],categoryWhere=[...where,'category IS NOT NULL']
    if(q.type){categoryParams.push(q.type);categoryWhere.push(`catalog_type=$${categoryParams.length}`)}
    const categories=(await db.query(`${base} SELECT category AS name,count(*)::int AS count FROM library WHERE ${categoryWhere.join(' AND ')} GROUP BY category ORDER BY count(*) DESC,category`,categoryParams)).rows
    if(q.category){params.push(q.category);where.push(`category=$${params.length}`)}
    const facets=(await db.query(`${base} SELECT catalog_type,count(*)::int AS count FROM library WHERE ${where.join(' AND ')} GROUP BY catalog_type`,params)).rows
    const groups=(await db.query(`${base} SELECT DISTINCT catalog_group FROM library WHERE catalog_group IS NOT NULL${q.connectionId?" AND EXISTS(SELECT 1 FROM jsonb_array_elements(listings) shop WHERE shop->>'connection_id'=$2::uuid::text)":''} ORDER BY catalog_group` ,q.connectionId?[t,q.connectionId]:[t])).rows.map(row=>row.catalog_group)
    const shops=(await db.query('SELECT id,display_name FROM integration_1688_connections WHERE tenant_id=$1 ORDER BY created_at,id',[t])).rows
    if(q.type){params.push(q.type);where.push(`catalog_type=$${params.length}`)}
    const total=(await db.query(`${base} SELECT count(*)::int AS n FROM library WHERE ${where.join(' AND ')}`,params)).rows[0].n
    const order={recent:'updated_at DESC,id',name:'name,id',price_asc:'base_price ASC NULLS LAST,id',price_desc:'base_price DESC NULLS LAST,id'}[q.sort]
    const rows=(await db.query(`${base} SELECT * FROM library WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT $${params.length+1} OFFSET $${params.length+2}`,[...params,q.pageSize,(q.page-1)*q.pageSize])).rows
    const [map,covers]=await Promise.all([
      imageMap(rows.map(row=>row.images?.[0]),t),
      catalogCoverUrls(t,rows.map(row=>({key:`${row.kind}:${row.id}`,product_id:row.kind==='product'?row.id:null,listing_id:row.kind==='listing'?row.id:null}))),
    ])
    return {data:rows.map(row=>{const {skus,images,...rest}=row;const moneyRows=skus.length?skus.map((v:Json)=>variantFinancials(v,row)):[productFinancials(row)];return {...rest,image_url:covers.get(`${row.kind}:${row.id}`)??(images?.[0]?displayImage(images[0],map):null),sku_count:skus.length,summary:financialSummary(moneyRows)}}),total,page:q.page,pageSize:q.pageSize,groups,categories,shops,facets:Object.fromEntries(Object.keys(catalogTypes).map(type=>[type,facets.find(row=>row.catalog_type===type)?.count??0]))}
  })
  app.get('/library/products/:id',{preHandler:read},async r=>({data:await detail(ids.parse(r.params).id,tenant(r))}))
  app.post('/library',{preHandler:requirePermission('product:create')},async(r,reply)=>reply.code(201).send({data:await save(r)}))
  app.put('/library/products/:id',{preHandler:requirePermission('product:update')},async r=>({data:await save(r,ids.parse(r.params).id)}))
  app.post('/library/images',{preHandler:write,bodyLimit:12_000_000},async(r,reply)=>{
    const {content}=z.object({content:z.string().regex(/^[A-Za-z0-9+/]+={0,2}$/).max(11_500_000)}).strict().parse(r.body)
    const bytes=Buffer.from(content,'base64'),metadata=await sharp(bytes,{limitInputPixels:50_000_000}).metadata().catch(()=>null)
    if(!metadata?.format||!['png','jpeg','webp'].includes(metadata.format))throw new IntegrationError('INVALID_IMAGE','请上传 PNG、JPG 或 WebP 图片。',400)
    if(bytes.length>8*1024*1024)throw new IntegrationError('IMAGE_TOO_LARGE','单张图片不能超过 8MB。',400)
    const {png,width,height}=await toPng(bytes),id=randomUUID(),key=await storeImage(tenant(r),id,png)
    await db.query('INSERT INTO product_library_images(id,tenant_id,oss_key,width,height,bytes,created_by)VALUES($1,$2,$3,$4,$5,$6,$7)',[id,tenant(r),key,width,height,png.length,r.authUser.sub])
    return reply.code(201).send({data:{ref:`library-image:${id}`,url:await imageUrl(key,tenant(r)),width,height}})
  })
}
