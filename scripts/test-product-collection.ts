import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { buildApp } from '../server/app.js'
import { db } from '../server/db.js'
import { saveConnection } from '../server/integrations/1688.js'
import { collectionSkuView } from '../shared/collection-sku-view.js'

// Runs in its own tenant: the real tenant may have 采集后自动上品 switched on, which queues every import for the live
// worker and made the final delete fail with QUEUE_ACTIVE (leaving the fixture behind).
const app=await buildApp();let tenantId='',testUserId='',collectionId=''
try{
  tenantId=(await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['collection test',`test-collection-${randomUUID()}`])).rows[0].id
  testUserId=(await db.query("INSERT INTO users(tenant_id,email,password_hash,display_name,status)VALUES($1,$2,'unused','采集测试','active')RETURNING id",[tenantId,`collection-${randomUUID().slice(0,8)}@integration.local`])).rows[0].id
  const authorization=`Bearer ${app.jwt.sign({sub:testUserId,tenantId,email:'t',displayName:'t',roles:[],permissions:['*']})}`
  const script=await app.inject({method:'GET',url:'/api/product-collections/collector-script.user.js'});assert.equal(script.statusCode,200,script.body);assert.match(script.body,/==UserScript==/)
  const keyResponse=await app.inject({method:'POST',url:'/api/product-collections/access-key',headers:{authorization}});assert.equal(keyResponse.statusCode,200,keyResponse.body)
  const collectorKey=keyResponse.json().data.key as string;assert.match(collectorKey,/^crm1688_/)
  const session=await app.inject({method:'GET',url:'/api/product-collections/session',headers:{'x-collector-key':collectorKey}});assert.equal(session.statusCode,200,session.body);assert.equal(session.json().data.id,testUserId)
  const marker=randomUUID().slice(0,8),sourceProductId=`test-${marker}`
  const payload={source:'1688',sourceProductId,sourceUrl:`https://detail.1688.com/offer/${sourceProductId}.html`,title:`采集测试商品 ${marker}`,mainImageUrl:'https://cbu01.alicdn.com/img/example.jpg',galleryImages:['https://cbu01.alicdn.com/img/example.jpg'],detailImages:['https://cbu01.alicdn.com/img/detail.jpg'],videoUrl:'https://cloud.video.taobao.com/example.mp4',descriptionUrl:'https://detail.1688.com/desc/example.html',currency:'CNY',priceMin:12.5,priceMax:18,attributes:{材质:'棉'},skuProps:[{name:'颜色',values:[{name:'红色'}]}],sellerName:'测试供应商',sellerId:'seller-001',categoryPath:'服饰 > 上装',sourceCategoryId:'101',sourceCategoryAttributes:[{attrName:'材质',attrValue:'棉'}],tags:['测试'],collectorNote:'完整商品采集',sourceCollectedAt:'2026-08-09T01:00:00.000Z',collectorMode:'full-product',collectorVersion:'2.1.0',rawData:{fixture:true},variants:[{externalSkuId:'sku-red-l',label:'红色 / L',attributes:{颜色:'红色',尺码:'L'},imageUrl:'https://cbu01.alicdn.com/img/red.jpg',priceText:'¥12.50',price:12.5,stockText:'库存 20',stock:20,rawData:{颜色:'红色',尺码:'L',价格:'¥12.50',库存:'库存 20'}}]}
  const imported=await app.inject({method:'POST',url:'/api/product-collections/import',headers:{'x-collector-key':collectorKey},payload});assert.equal(imported.statusCode,201,imported.body);collectionId=imported.json().data.id;assert.equal(imported.json().data.variantCount,1)
  const updated=await app.inject({method:'POST',url:'/api/product-collections/import',headers:{'x-collector-key':collectorKey},payload:{...payload,title:`采集测试商品更新 ${marker}`,variants:[...payload.variants,{label:'蓝色 / M',attributes:{颜色:'蓝色',尺码:'M'},priceText:'13.00',price:13,stockText:'8',stock:8,rawData:{颜色:'蓝色'}}]}});assert.equal(updated.statusCode,201,updated.body);assert.equal(updated.json().data.id,collectionId);assert.equal(updated.json().data.variantCount,2)
  const listed=await app.inject({method:'GET',url:`/api/product-collections?search=${marker}`,headers:{authorization}});assert.equal(listed.statusCode,200,listed.body);assert.equal(listed.json().data.length,1);assert.equal(listed.json().data[0].variant_count,2)
  const detail=await app.inject({method:'GET',url:`/api/product-collections/${collectionId}`,headers:{authorization}});assert.equal(detail.statusCode,200,detail.body);assert.equal(detail.json().data.variants.length,2);assert.equal(detail.json().data.product.title,`采集测试商品更新 ${marker}`);assert.equal(detail.json().data.product.seller_name,'测试供应商');assert.equal(detail.json().data.product.video_url,'https://cloud.video.taobao.com/example.mp4');assert.equal(Number(detail.json().data.product.price_max),18);assert.equal(detail.json().data.product.sku_props[0].name,'颜色')
  const badKey=await app.inject({method:'POST',url:'/api/product-collections/import',headers:{'x-collector-key':'crm1688_invalid'},payload});assert.equal(badKey.statusCode,401,badKey.body)
  // Not auto-queued in a tenant without 采集后自动上品; while a queue job is active the record cannot be deleted.
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_collection_queue_jobs WHERE collected_product_id=$1',[collectionId])).rows[0].n,0)
  const shop=await saveConnection(tenantId,testUserId,{access_token:'c',refresh_token:'c',expires_in:36000,aliId:`collection-${marker}`,resource_owner:'shop',refresh_token_timeout:'20990101000000000+0800'},Date.now(),'product')
  const job=(await db.query("INSERT INTO integration_1688_collection_queue_jobs(tenant_id,connection_id,collected_product_id,source_updated_at,status) VALUES($1,$2,$3,now(),'processing') RETURNING id",[tenantId,shop.id,collectionId])).rows[0].id
  const busy=await app.inject({method:'DELETE',url:`/api/product-collections/${collectionId}`,headers:{authorization}});assert.equal(busy.statusCode,409,busy.body);assert.equal(busy.json().error,'QUEUE_ACTIVE')
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='blocked' WHERE id=$1",[job])
  const removed=await app.inject({method:'DELETE',url:`/api/product-collections/${collectionId}`,headers:{authorization}});assert.equal(removed.statusCode,204,removed.body)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM collected_products WHERE id=$1',[collectionId])).rows[0].n,0)
  // Another tenant cannot see or delete records.
  const otherTenant=(await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['collection test 2',`test-collection-${randomUUID()}`])).rows[0].id
  try{const other=`Bearer ${app.jwt.sign({sub:testUserId,tenantId:otherTenant,email:'t',displayName:'t',roles:[],permissions:['*']})}`
    assert.equal((await app.inject({method:'GET',url:`/api/product-collections?search=${marker}`,headers:{authorization:other}})).json().total,0)}finally{await db.query('DELETE FROM tenants WHERE id=$1',[otherTenant])}
  const audits=await db.query<{action:string}>(`SELECT action FROM audit_logs WHERE entity_type='collected_product' AND entity_id=$1 ORDER BY created_at`,[collectionId]);assert.deepEqual(audits.rows.map(row=>row.action),['collection.import','collection.import','collection.delete'])
  const styles=['文字款','纯色款','柠檬黄','银灰色','中号','大号']
  const specs=['一个装','两个装','三个装','五个装','六个装','一个装加铲']
  const styleOptions=styles.map((name,i)=>({name,image:`https://cbu01.alicdn.com/img/style-${i}.jpg`}))
  const skuProps=[{name:'颜色',values:styleOptions},
    {name:'规格',values:specs.map(name=>({name}))}]
  const combinations=styles.flatMap((style,i)=>specs.map((spec,j)=>{
    const label=`${style} > ${spec}`
    return {externalSkuId:`sku-${i}-${j}`,label,attributes:{规格:label},price:(i+1)*10+j,stock:i===0&&j===0?0:100+i+j}
  })).reverse()
  const groupedImport=await app.inject({method:'POST',url:'/api/product-collections/import',headers:{'x-collector-key':collectorKey},
    payload:{...payload,sourceProductId:randomUUID(),targetConnectionId:null,skuProps,variants:combinations}})
  assert.equal(groupedImport.statusCode,201,groupedImport.body)
  const stored=await app.inject({method:'GET',url:`/api/product-collections/${groupedImport.json().data.id}`,headers:{authorization}})
  const snapshot=stored.json().data as {
    product:{sku_props:unknown;source:string}
    variants:{id:string;external_sku_id:string;label:string;attributes:Record<string,string>;image_url:string|null;price:string;stock:string|null}[]
  }
  assert.equal(snapshot.variants.length,36,'preserve the recorded SKU combinations')
  const view=collectionSkuView(snapshot.product.sku_props,snapshot.variants,snapshot.product.source)
  assert.equal(view.styleCount,6)
  assert.deepEqual(view.groups.map(group=>group.label),styles,'use the declaration order, not the SKU map insertion order')
  for(const [i,group] of view.groups.entries()) {
    assert.deepEqual(group.rows.map(row=>row.label),specs)
    assert.equal(group.image,styleOptions[i].image)
    assert.deepEqual(group.rows.map(row=>Number(row.variant.price)),specs.map((_,j)=>(i+1)*10+j))
  }
  assert.notEqual(view.groups[0].rows[0].variant.stock,null)
  assert.equal(Number(view.groups[0].rows[0].variant.stock),0)
  const missingA=snapshot.variants.filter(variant=>variant.external_sku_id!=='sku-0-4')
  const malformed={...missingA[0],id:randomUUID(),label:'来源未标明规格',attributes:{}}
  const sparse=collectionSkuView(skuProps,[...missingA,malformed],'1688')
  assert.equal(sparse.styleCount,6)
  assert.equal(sparse.groups[0].rows.length,5,'absent combinations must not be created')
  assert.equal(sparse.groups.at(-1)?.rows[0].variant.id,malformed.id,'unmapped rows must stay visible')
  const legacy=collectionSkuView([],missingA,'1688')
  assert.equal(legacy.styleCount,6,'old snapshots without sku_props can use repeated source labels')
  const partial=collectionSkuView([skuProps[0]],missingA,'1688')
  assert.equal(partial.styleCount,6,'a known leading style still groups when the secondary metadata is absent')
  assert.equal(partial.groups[0].rows.some(row=>row.label===specs[0]),true)
  const oneSpec=collectionSkuView([{name:'规格',values:[{name:specs[0]}]}],[{...missingA[0],label:specs[0],attributes:{规格:specs[0]}}],'1688')
  assert.equal(oneSpec.styleCount,0,'a standalone pack size is a specification, not a style selector')
  assert.equal(oneSpec.groups[0].rows[0].label,specs[0])
  console.log(JSON.stringify({fullProductCollector:'ok',collectorSession:'ok',collectorKey:'ok',firstImport:'ok',idempotentUpdate:'ok',productMediaAndSeller:'ok',variantSnapshot:'ok',groupedSkuSnapshot:'ok',invalidKey:'ok',queueGuard:'ok',isolation:'ok',collectionAudit:3}))
}finally{
  // Deleting the tenant removes everything the run created (collections, variants, jobs, keys, user), even after a failure.
  if(tenantId){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenantId]);await db.query('DELETE FROM tenants WHERE id=$1',[tenantId])}
  await app.close();await db.end()
}
