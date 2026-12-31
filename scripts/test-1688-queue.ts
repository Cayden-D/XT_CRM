import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'

process.env.DASHSCOPE_API_KEY='queue-fixture-key'
process.env.DASHSCOPE_BASE_URL='https://queue-fixture.invalid/compatible-mode/v1'
const [{buildApp},{db},{saveConnection},{runClaimedCollectionQueueJob,recoverCollectionQueue,resumeImageBlockedJobs},{collectedCategoryDefaults}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/integrations/1688-collection-queue.js'),import('../server/integrations/1688-collected-attributes.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenant=(await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['queue fixture',`queue-${randomUUID()}`])).rows[0].id
let vision=0,text=0,published=0,stopOnAgent=false,uncertainPublish=false,manySkuSchema=false,quantityOnlySchema=false
let disableQueue:()=>Promise<void>=async()=>{}
let globalHome:string|undefined
const schema={global:{systemParam:{catId:'101'}},data:{title:{fields:{label:'标题',required:true,maxLength:100}},primaryPicture:{fields:{label:'主图',required:true,maxItems:5}},description:{fields:{label:'详情',required:true}},catProp:{fields:{label:'属性',dataSource:[{name:'p-1',propertyId:1,label:'材质',required:true,dataSource:[{value:1,text:'棉'},{value:2,text:'涤纶'}]},{name:'p-2',propertyId:2,label:'功率',required:false,uiType:'input'},{name:'p-3',propertyId:3,label:'风量',required:false,uiType:'input'}]}},priceRange:{fields:{label:'报价',required:true,column:[{name:'pricerange_beginAmount',required:true,uiType:'cbunumber'},{name:'pricerange_price',required:true,uiType:'cbunumber'}]}}}}
const response=(body:any)=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})
globalThis.fetch=async(input,init)=>{
  const url=String(input)
  if(url==='https://queue-fixture.invalid/compatible-mode/v1/chat/completions'){
    const body=JSON.parse(String(init?.body)),content=body.messages.at(-1).content
    if(String(body.messages[0].content).includes('类目属性填写员'))return response({model:'qwen3.8-flash',choices:[{finish_reason:'stop',message:{content:JSON.stringify({fields:[],cannot:[]})}}]})
    if(Array.isArray(content)){
      vision++
      throw new Error('the collection queue must not request visual screening')
    }
    if(stopOnAgent){stopOnAgent=false;await disableQueue()}
    text++;return response({model:'qwen3.8-flash',choices:[{finish_reason:'stop',message:{content:JSON.stringify({title:'AI 棉质测试商品',catProp:{},unknown:['风量']})}}]})
  }
  assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'),'unexpected external request')
  if(url.includes('alibaba.new.product.getSchema'))return response({result:{success:true,bizData:manySkuSchema?{
    ...schema,data:{...schema.data,saleProp:{fields:{dataSource:[{name:'p-21',label:'颜色',required:true,customizable:true,supportImg:true}]}}},
  }:quantityOnlySchema?{...schema,data:{...schema.data,quotationType:{fields:{value:{value:'1',text:'按产品规格报价'},dataSource:[{value:'1',text:'按产品规格报价'},{value:'2',text:'按产品数量报价'}]}}}}:schema}})
  if(url.includes('alibaba.new.product.add')){
    const encoded=new URLSearchParams(String(init?.body)).get('dataBody')
    const posted=JSON.parse(encoded||'{}'),form=posted.data??posted.formValues
    if(form.primaryPicture.imageList[0].url==='https://gw.alicdn.com/img/main.jpg'){
      assert.match(form.description.detailList[0].content,/https:\/\/new-cdn\.example\.com\/detail\.webp/)
    }
    if(quantityOnlySchema){
      assert.equal(String(form.quotationType?.value??form.quotationType),'2','gateway receives quantity pricing')
      assert.equal(Number(form.beginAmount),Number(form.priceRange[0].pricerange_beginAmount),'gateway receives the source minimum order')
    }
    published++;if(uncertainPublish)throw new Error('fixture platform timeout');return response({result:{success:true,bizData:{dataJson:JSON.stringify({itemId:String(990000+published),offerStatus:'auditing'})}}})}
  if(url.includes('alibaba.product.get')){
    const offerId=new URLSearchParams(String(init?.body)).get('productID')
    return response({productInfo:{productID:offerId,subject:offerId==='999998'?'另一件商品':'AI 棉质测试商品',status:'auditing'}})
  }
  throw new Error('unexpected gateway endpoint')
}
try{
  const actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'队列测试','active') RETURNING id,email::text,display_name",[tenant,`${randomUUID()}@fixture.local`])).rows[0]
  // Listing collected products costs team credits; this team has enough for the whole test.
  await db.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,credits) VALUES($1,$2,1000)', [actor.id, tenant])
  const token=app.jwt.sign({sub:actor.id,tenantId:tenant,email:actor.email,displayName:actor.display_name,roles:[],permissions:['*']})
  const request=(method:'GET'|'PUT'|'POST'|'PATCH',path:string,payload?:object)=>app.inject({method,url:`/api/integrations/1688${path}`,headers:{authorization:`Bearer ${token}`},...(payload?{payload}:{})})
  disableQueue=async()=>{const setting=(await request('GET','/agent/queue')).json().data.settings.find((item:any)=>item.id===connection.id);assert.equal((await request('PUT',`/connections/${connection.id}/agent-queue-settings`,{enabled:false,revision:setting.revision,confirmed:true})).statusCode,200)}
  const connection=await saveConnection(tenant,actor.id,{aliId:`queue-${randomUUID()}`,access_token:'fixture',expires_in:36000})
  const other=await saveConnection(tenant,actor.id,{aliId:`queue-${randomUUID()}`,access_token:'fixture',expires_in:36000})
  assert.equal((await request('GET','/agent/queue')).json().data.settings[0].enabled,false)
  assert.equal((await request('PUT',`/connections/${connection.id}/agent-queue-settings`,{enabled:true,revision:0,confirmed:true})).statusCode,409)
  assert.equal((await request('PUT',`/connections/${connection.id}/agent-settings`,{enabled:true,revision:0,confirmed:true})).statusCode,200)
  assert.equal((await request('PUT',`/connections/${other.id}/agent-settings`,{enabled:true,revision:0,confirmed:true})).statusCode,200)
  assert.equal((await request('PUT',`/connections/${connection.id}/agent-queue-settings`,{enabled:true,revision:0,confirmed:true})).statusCode,200)
  assert.deepEqual(collectedCategoryDefaults(schema,{source:'1688',source_category_id:'999',source_category_attributes:[{attrName:'材质',attrValue:'棉'}]}),{'p-1':{value:1,text:'棉'}},'cross-category source text still fills a matching option')
  assert.equal(collectedCategoryDefaults(schema,{source:'1688',source_category_id:'101',source_category_attributes:[{attrName:'材质',attrNameId:'1',attrValue:'棉',attrValueIds:['1']}],attributes:{}})['p-1'].value,1)
  assert.deepEqual(collectedCategoryDefaults(schema,{source:'1688',source_category_id:'101',source_category_attributes:[],attributes:{材质:'棉',功率:'120',风量:'详情可咨询客服'}}),{'p-1':{value:1,text:'棉'},'p-2':'120'})
  async function fixture(stock:number|null,categoryId:string|null='101'){
    const client=await db.connect(),workerId=randomUUID()
    try{
      await client.query('BEGIN')
      const source=(await client.query(`INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,main_image_url,gallery_images,detail_images,currency,price_min,price_max,attributes,source_category_id,source_category_attributes,collected_by)VALUES($1,'1688',$2,$3,'棉质测试商品','https://gw.alicdn.com/img/main.jpg',$4,$5,'CNY',12,12,$6,$7,$8,$9) RETURNING *`,[tenant,randomUUID(),`https://detail.1688.com/offer/${randomUUID()}.html`,JSON.stringify(['https://gw.alicdn.com/img/main.jpg']),JSON.stringify(['https://cbu01.alicdn.com/img/detail.jpg','https://new-cdn.example.com/detail.webp']),JSON.stringify({材质:'棉',功率:'120',风量:'详情可咨询客服'}),categoryId,JSON.stringify([{attrName:'材质',attrNameId:'1',attrValue:'棉',attrValueIds:['1']}]),actor.id])).rows[0]
      await client.query(`INSERT INTO collected_product_variants(tenant_id,collected_product_id,position,label,attributes,image_url,price,stock)VALUES($1,$2,0,'红色',$3,'https://cbu01.alicdn.com/img/variant.jpg',12,$4)`,[tenant,source.id,JSON.stringify({颜色:'红色'}),stock])
      const job=(await client.query("UPDATE integration_1688_collection_queue_jobs SET status='processing',worker_id=$2,lease_until=now()+interval '1 hour',attempts=1 WHERE collected_product_id=$1 RETURNING *",[source.id,workerId])).rows[0]
      assert.ok(job,'collection trigger must enqueue in the same transaction')
      await client.query('COMMIT')
      return {source,job,workerId}
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  }
  await db.query('INSERT INTO shop_detail_append_settings(connection_id,enabled,updated_by)VALUES($1,true,$2)',[connection.id,actor.id])
  await db.query("INSERT INTO shop_detail_append_images(connection_id,name,photo_url,width,height,position,created_by)VALUES($1,'公司信息','https://cbu01.alicdn.com/img/ibank/shop-company-tail.jpg',790,1800,0,$2)",[connection.id,actor.id])
  const clean=await fixture(7)
  assert.equal(await runClaimedCollectionQueueJob(clean.job.id,clean.workerId),true)
  const completed=(await db.query('SELECT * FROM integration_1688_collection_queue_jobs WHERE id=$1',[clean.job.id])).rows[0]
  assert.equal(completed.status,'published');assert.ok(completed.product_id);assert.ok(completed.draft_id);assert.equal(published,1)
  assert.equal(completed.report.imagesUnchecked,true)
  assert.equal(completed.report.agentReport.imagesUnchecked,true)
  const draft=(await db.query('SELECT * FROM integration_1688_publish_drafts WHERE id=$1',[completed.draft_id])).rows[0]
  assert.equal(draft.data_body.formValues.title,'AI 棉质测试商品')
  assert.ok(draft.data_body.formValues.description.detailList[0].content.includes('shop-company-tail.jpg'),'automatic queue appends only its own shop detail template')
  assert.ok(!(await db.query('SELECT description FROM products WHERE id=$1',[completed.product_id])).rows[0].description.includes('shop-company-tail.jpg'),'shop footer does not contaminate the shared system product')
  assert.equal(draft.data_body.formValues.catProp['p-1'].text,'棉')
  assert.equal(draft.data_body.formValues.catProp['p-2'],'120')
  assert.equal(draft.data_body.formValues.catProp['p-3'],undefined)
  assert.match(draft.data_body.formValues.description.detailList[0].content,/detail.jpg/)
  const invalidImage=await fixture(7)
  await db.query("UPDATE collected_products SET detail_images='[\"javascript:alert(1)\"]' WHERE id=$1",[invalidImage.source.id])
  await db.query('UPDATE integration_1688_collection_queue_jobs j SET source_updated_at=p.updated_at FROM collected_products p WHERE p.id=j.collected_product_id AND j.id=$1',[invalidImage.job.id])
  await runClaimedCollectionQueueJob(invalidImage.job.id,invalidImage.workerId)
  const blocked=(await db.query('SELECT status,product_id,message FROM integration_1688_collection_queue_jobs WHERE id=$1',[invalidImage.job.id])).rows[0]
  assert.equal(blocked.status,'blocked');assert.equal(blocked.product_id,null);assert.match(blocked.message,/图片地址无效/);assert.equal(published,1)
  const missing=await fixture(null);await runClaimedCollectionQueueJob(missing.job.id,missing.workerId)
  const incomplete=(await db.query('SELECT status,message FROM integration_1688_collection_queue_jobs WHERE id=$1',[missing.job.id])).rows[0]
  assert.equal(incomplete.status,'blocked');assert.match(incomplete.message,/库存/);assert.equal(published,1)
  const uncategorized=await fixture(7,null);await runClaimedCollectionQueueJob(uncategorized.job.id,uncategorized.workerId)
  assert.match((await db.query('SELECT message FROM integration_1688_collection_queue_jobs WHERE id=$1',[uncategorized.job.id])).rows[0].message,/类目 ID 缺失/)
  await db.query("UPDATE collected_products SET source_category_id='101',updated_at=now()+interval '1 second' WHERE id=$1",[uncategorized.source.id])
  const recategorized=(await db.query('SELECT status,attempts,source_updated_at FROM integration_1688_collection_queue_jobs WHERE id=$1',[uncategorized.job.id])).rows[0]
  assert.equal(recategorized.status,'queued');assert.equal(recategorized.attempts,0)
  assert.equal((await request('GET','/agent/queue')).json().data.jobs.length,4)
  const interrupted=await fixture(7)
  await db.query("UPDATE integration_1688_collection_queue_jobs SET phase='publishing',lease_until=now()-interval '1 second' WHERE id=$1",[interrupted.job.id])
  await recoverCollectionQueue(tenant)
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[interrupted.job.id])).rows[0].status,'unknown')
  const retryable=await fixture(7)
  await db.query("UPDATE integration_1688_collection_queue_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",[retryable.job.id])
  await recoverCollectionQueue(tenant)
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[retryable.job.id])).rows[0].status,'queued')
  assert.equal((await request('PUT',`/connections/${connection.id}/agent-queue-settings`,{enabled:false,revision:1,confirmed:true})).statusCode,200)
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[retryable.job.id])).rows[0].status,'cancelled')
  assert.equal((await request('PUT',`/connections/${connection.id}/agent-queue-settings`,{enabled:true,revision:2,confirmed:true})).statusCode,200)
  stopOnAgent=true;const stopped=await fixture(7);await runClaimedCollectionQueueJob(stopped.job.id,stopped.workerId)
  const halted=(await db.query('SELECT status,message,draft_id,product_id FROM integration_1688_collection_queue_jobs WHERE id=$1',[stopped.job.id])).rows[0]
  assert.equal(halted.status,'blocked');assert.match(halted.message,/队列已停用/);assert.equal(published,1)
  stopOnAgent=false
  assert.equal((await request('PUT',`/connections/${connection.id}/agent-queue-settings`,{enabled:true,revision:4,confirmed:true})).statusCode,200)
  uncertainPublish=true;const uncertain=await fixture(7);await runClaimedCollectionQueueJob(uncertain.job.id,uncertain.workerId)
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[uncertain.job.id])).rows[0].status,'unknown')
  assert.equal(await runClaimedCollectionQueueJob(uncertain.job.id,uncertain.workerId),false)
  assert.equal(published,2)
  const legacyDomainMessage='自动检测仅接受阿里商品图片地址，被拦截的域名：gw.alicdn.com。请先上传到店铺相册。'
  await db.query('UPDATE integration_1688_collection_queue_jobs SET message=$1 WHERE id=ANY($2::uuid[])',[legacyDomainMessage,[stopped.job.id,uncertain.job.id]])
  assert.equal(await resumeImageBlockedJobs(tenant),1,'resume the unsubmitted draft only')
  assert.equal(await resumeImageBlockedJobs(tenant),0)
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[uncertain.job.id])).rows[0].status,'unknown')
  const resumeWorker=randomUUID()
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='processing',worker_id=$2,lease_until=now()+interval '1 minute' WHERE id=$1 AND status='queued'",[stopped.job.id,resumeWorker])
  uncertainPublish=false
  await runClaimedCollectionQueueJob(stopped.job.id,resumeWorker)
  const continued=(await db.query('SELECT status,message,draft_id,product_id FROM integration_1688_collection_queue_jobs WHERE id=$1',[stopped.job.id])).rows[0]
  assert.equal(continued.status,'published',continued.message)
  assert.equal(continued.draft_id,halted.draft_id)
  assert.equal(continued.product_id,halted.product_id)
  const firstPage=(await request('GET','/agent/queue?page=1&pageSize=2')).json().data
  const secondPage=(await request('GET','/agent/queue?page=2&pageSize=2')).json().data
  assert.ok(firstPage.total>2);assert.equal(firstPage.jobs.length,2);assert.equal(secondPage.page,2)
  assert.ok(secondPage.jobs.every((j:any)=>!firstPage.jobs.some((a:any)=>a.id===j.id)))
  const filtered=(await request('GET','/agent/queue?status=unknown&pageSize=2')).json().data
  assert.equal(filtered.total,Number((await db.query("SELECT count(*) FROM integration_1688_collection_queue_jobs WHERE tenant_id=$1 AND status='unknown'",[tenant])).rows[0].count));assert.ok(filtered.jobs.every((j:any)=>j.status==='unknown'))
  const empty=(await request('GET','/agent/queue?search=does-not-exist&page=99')).json().data
  assert.equal(empty.total,0);assert.equal(empty.page,1);assert.equal(empty.jobs.length,0)
  assert.equal((await request('GET',`/agent/queue?connectionId=${randomUUID()}`)).json().data.total,0)
  assert.equal((await request('GET','/agent/queue?page=0')).statusCode,400)
  assert.equal((await request('GET','/agent/queue?pageSize=101')).statusCode,400)
  assert.equal((await request('GET','/agent/queue?status=invalid')).statusCode,400)
  // Two shops can be enabled concurrently. A collector import routes to the selected one and adjusts every quote.
  assert.equal((await request('PUT',`/connections/${other.id}/agent-queue-settings`,{enabled:true,revision:0,confirmed:true})).statusCode,200)
  const enabledShops=(await request('GET','/agent/queue')).json().data.settings.filter((item:any)=>item.enabled)
  assert.deepEqual(new Set(enabledShops.map((item:any)=>item.id)),new Set([connection.id,other.id]))
  const role=(await db.query("INSERT INTO roles(tenant_id,code,name,permissions) VALUES($1,'test_publisher','测试发布','[\"integration:publish\"]') RETURNING id",[tenant])).rows[0].id
  await db.query('INSERT INTO user_roles(user_id,role_id) VALUES($1,$2)',[actor.id,role])
  const key=(await app.inject({method:'POST',url:'/api/product-collections/access-key',headers:{authorization:`Bearer ${token}`}})).json().data.key
  const headers={'x-collector-key':key}
  const importProduct=(payload:object)=>app.inject({method:'POST',url:'/api/product-collections/import',headers,payload})
  const session=await app.inject({method:'GET',url:'/api/product-collections/session',headers})
  assert.deepEqual(session.json().data.listingShops.map((item:any)=>item.id),[connection.id,other.id])
  const selectedId=randomUUID()
  const payload={source:'1688',sourceProductId:selectedId,sourceUrl:'https://detail.1688.com/offer/123.html',
    sourceCategoryId:'101',title:'多店铺调价测试',mainImageUrl:'https://cbu01.alicdn.com/img/main.jpg',detailImages:['https://cbu01.alicdn.com/img/detail.jpg'],
    priceMin:10.05,priceMax:12.55,attributes:{材质:'棉',阶梯价格:'¥12.55 (2 pieces) / ¥10.05 (10 pieces)'},
    rawData:{priceMin:10.05},variants:[{label:'红色',price:12.55,stock:7}],priceAdjustmentPercent:10}
  const unavailable=await importProduct({...payload,targetConnectionId:randomUUID()})
  assert.equal(unavailable.json().error,'COLLECTOR_SHOP_UNAVAILABLE')
  const selected=await importProduct({...payload,targetConnectionId:other.id})
  assert.equal(selected.statusCode,201,selected.body)
  assert.equal(selected.json().data.queuedShop.id,other.id)
  const selectedSource=selected.json().data.id
  const source=(await db.query('SELECT * FROM collected_products WHERE id=$1',[selectedSource])).rows[0]
  assert.deepEqual([Number(source.price_min),Number(source.price_max),source.raw_data.priceMin,source.attributes.阶梯价格],[11.06,13.81,10.05,'¥13.81 (2 pieces) / ¥11.06 (10 pieces)'])
  assert.equal((await importProduct({...payload,targetConnectionId:connection.id})).json().error,'QUEUE_ACTIVE')
  const worker=randomUUID()
  const selectedJob=(await db.query("UPDATE integration_1688_collection_queue_jobs SET status='processing',worker_id=$2,lease_until=now()+interval '1 hour' WHERE collected_product_id=$1 RETURNING id",[selectedSource,worker])).rows[0].id
  uncertainPublish=false
  await runClaimedCollectionQueueJob(selectedJob,worker)
  const listed=(await db.query(`SELECT j.status,d.connection_id,d.data_body,p.base_price,v.unit_price FROM integration_1688_collection_queue_jobs j
    JOIN integration_1688_publish_drafts d ON d.id=j.draft_id JOIN products p ON p.id=j.product_id JOIN product_variants v ON v.product_id=p.id WHERE j.id=$1`,[selectedJob])).rows[0]
  assert.deepEqual([listed.status,listed.connection_id,Number(listed.base_price),Number(listed.unit_price)],['published',other.id,13.81,13.81])
  assert.deepEqual(listed.data_body.formValues.priceRange.map((tier:any)=>tier.pricerange_price),[13.81,11.06])
  // Products without sale variants publish with product-level quantity prices, without invented SKUs or stock.
  quantityOnlySchema=true
  const noSkuPayload={...payload,sourceProductId:randomUUID(),title:'无规格阶梯报价商品',targetConnectionId:other.id,variants:[],skuProps:[],priceMin:undefined,priceMax:undefined,attributes:{材质:'棉',阶梯价格:'¥5.60 (1000 pieces) / ¥5.10 (10000 pieces)'},priceAdjustmentPercent:10}
  async function runImported(id:string){
    const workerId=randomUUID(),job=(await db.query("UPDATE integration_1688_collection_queue_jobs SET status='processing',worker_id=$2,lease_until=now()+interval '1 hour',attempts=1 WHERE collected_product_id=$1 RETURNING id",[id,workerId])).rows[0]
    await runClaimedCollectionQueueJob(job.id,workerId)
    return (await db.query('SELECT * FROM integration_1688_collection_queue_jobs WHERE id=$1',[job.id])).rows[0]
  }
  const noSku=await importProduct(noSkuPayload);assert.equal(noSku.statusCode,201,noSku.body)
  const noSkuId=noSku.json().data.id
  const normalized=(await db.query('SELECT price_min,price_max,attributes FROM collected_products WHERE id=$1',[noSkuId])).rows[0]
  assert.deepEqual([Number(normalized.price_min),Number(normalized.price_max)],[5.61,6.16],'inferred bounds adjusted exactly once')
  const noSkuCard=(await app.inject({method:'GET',url:'/api/product-collections?search='+encodeURIComponent(noSkuPayload.title),headers:{authorization:`Bearer ${token}`}})).json().data[0]
  assert.equal(noSkuCard.variant_count,0);assert.deepEqual([Number(noSkuCard.min_price),Number(noSkuCard.max_price)],[5.61,6.16])
  const quantityJob=await runImported(noSkuId);assert.equal(quantityJob.status,'published',quantityJob.message)
  const quantityProduct=(await db.query('SELECT base_price FROM products WHERE id=$1',[quantityJob.product_id])).rows[0]
  assert.equal(Number(quantityProduct.base_price),6.16,'base price follows the first quantity tier, not the cheapest bulk tier')
  assert.equal((await db.query('SELECT count(*)::int n FROM product_variants WHERE product_id=$1',[quantityJob.product_id])).rows[0].n,0)
  const quantityDraft=(await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[quantityJob.draft_id])).rows[0].data_body.formValues
  assert.equal(quantityDraft.quotationType.value,'2');assert.equal(quantityDraft.skuTable,undefined)
  assert.deepEqual(quantityDraft.priceRange,[{pricerange_beginAmount:1000,pricerange_price:6.16},{pricerange_beginAmount:10000,pricerange_price:5.61}])
  // Existing records missing product bounds can be retried using their already saved ladder, without re-collecting.
  const old=await importProduct({...noSkuPayload,sourceProductId:randomUUID(),priceAdjustmentPercent:0})
  const oldId=old.json().data.id
  await db.query('UPDATE collected_products SET price_min=NULL,price_max=NULL WHERE id=$1',[oldId])
  const legacyCard=(await app.inject({method:'GET',url:'/api/product-collections?search='+encodeURIComponent(noSkuPayload.title),headers:{authorization:`Bearer ${token}`}})).json().data.find((p:any)=>p.id===oldId)
  assert.deepEqual([Number(legacyCard.min_price),Number(legacyCard.max_price)],[5.1,5.6])
  assert.equal((await db.query('SELECT price_min FROM collected_products WHERE id=$1',[oldId])).rows[0].price_min,null,'reading old prices does not rewrite the source')
  const oldQueue=(await db.query("UPDATE integration_1688_collection_queue_jobs SET status='blocked',message='自动上品需要明确的 SKU 价格、库存' WHERE collected_product_id=$1 RETURNING id",[oldId])).rows[0]
  assert.equal((await request('POST',`/agent/queue-jobs/${oldQueue.id}/retry`)).statusCode,200)
  assert.equal((await runImported(oldId)).status,'published')
  const flat=await importProduct({...noSkuPayload,sourceProductId:randomUUID(),priceMin:8.8,priceMax:8.8,attributes:{材质:'棉'},priceAdjustmentPercent:0})
  const flatJob=await runImported(flat.json().data.id);assert.equal(flatJob.status,'published',flatJob.message)
  const flatDraft=(await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[flatJob.draft_id])).rows[0].data_body.formValues
  assert.deepEqual(flatDraft.priceRange,[{pricerange_beginAmount:2,pricerange_price:8.8}])
  const singleTier=await importProduct({...noSkuPayload,sourceProductId:randomUUID(),attributes:{材质:'棉',阶梯价格:'¥5.60 (1000 pieces)'},priceAdjustmentPercent:0})
  const singleTierJob=await runImported(singleTier.json().data.id);assert.equal(singleTierJob.status,'published',singleTierJob.message)
  const singleTierDraft=(await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[singleTierJob.draft_id])).rows[0].data_body.formValues
  assert.deepEqual(singleTierDraft.priceRange,[{pricerange_beginAmount:1000,pricerange_price:5.6}],'single-tier minimum quantity is retained')
  for(const bad of [
    {priceMin:undefined,priceMax:undefined,attributes:{材质:'棉'}},
    {priceMin:5.1,priceMax:5.6,attributes:{材质:'棉'}},
    {priceMin:0,priceMax:8,attributes:{材质:'棉'}},
    {currency:'USD'},
    {attributes:{材质:'棉',阶梯价格:'+¥5 (1000 pieces)'}},
    {skuProps:[{name:'颜色',values:[{name:'红色'}]}]},
  ]){
    const before:number=published
    const result=await importProduct({...noSkuPayload,sourceProductId:randomUUID(),...bad})
    assert.equal(result.statusCode,201,result.body)
    const job=await runImported(result.json().data.id);assert.equal(job.status,'blocked',job.message);assert.equal(job.product_id,null);assert.equal(published,before)
  }
  quantityOnlySchema=false
  const savedOnly={...payload,sourceProductId:randomUUID(),targetConnectionId:null,priceAdjustmentPercent:-20}
  for(let i=0;i<2;i++){
    const saved=await importProduct(savedOnly)
    assert.equal(saved.statusCode,201,saved.body)
    assert.equal(saved.json().data.queuedShop,null)
    const row=(await db.query('SELECT price_min,price_max FROM collected_products WHERE id=$1',[saved.json().data.id])).rows[0]
    assert.deepEqual([Number(row.price_min),Number(row.price_max)],[8.04,10.04])
  }
  assert.equal((await importProduct({...savedOnly,priceAdjustmentPercent:-100})).statusCode,400)
  const legacy=await importProduct({...payload,sourceProductId:randomUUID(),priceAdjustmentPercent:undefined})
  assert.equal(legacy.json().data.queuedShop.id,connection.id)
  assert.equal((await request('PUT',`/connections/${other.id}/agent-queue-settings`,{enabled:false,revision:1,confirmed:true})).statusCode,200)
  assert.equal((await importProduct({...payload,sourceProductId:randomUUID(),targetConnectionId:other.id})).json().error,'COLLECTOR_SHOP_UNAVAILABLE')
  await db.query('DELETE FROM user_roles WHERE user_id=$1 AND role_id=$2',[actor.id,role])
  assert.equal((await importProduct({...payload,sourceProductId:randomUUID(),targetConnectionId:connection.id})).statusCode,403)
  manySkuSchema=true
  const many=await fixture(7)
  for(let position=1;position<=45;position++){
    const label=`颜色${position}`,url=`https://cbu01.alicdn.com/img/variant-${position}.jpg`
    await db.query('INSERT INTO collected_product_variants(tenant_id,collected_product_id,position,label,attributes,image_url,price,stock) VALUES($1,$2,$3,$4,$5,$6,12,7)',[tenant,many.source.id,position,label,JSON.stringify({颜色:label}),url])
  }
  await runClaimedCollectionQueueJob(many.job.id,many.workerId)
  const sampled=(await db.query('SELECT status,message,report,draft_id FROM integration_1688_collection_queue_jobs WHERE id=$1',[many.job.id])).rows[0]
  assert.equal(sampled.status,'published',sampled.message)
  assert.equal(sampled.report.skuImageSample,undefined)
  assert.equal(sampled.report.images.length,0)
  const fullSkuDraft=(await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[sampled.draft_id])).rows[0]
  assert.equal(fullSkuDraft.data_body.formValues.skuTable.length,46)
  // A system administrator keeps their real identity when queuing work in another workspace.
  manySkuSchema=false
  globalHome=(await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['系统管理测试',`system-queue-${randomUUID()}`])).rows[0].id
  const globalActor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status,is_platform_admin)VALUES($1,$2,'系统管理员','active',true)RETURNING id",[globalHome,`${randomUUID()}@fixture.local`])).rows[0].id
  const globalJob=await fixture(7)
  await db.query('UPDATE integration_1688_collection_queue_jobs SET actor_id=$2 WHERE id=$1',[globalJob.job.id,globalActor])
  await runClaimedCollectionQueueJob(globalJob.job.id,globalJob.workerId)
  const globalResult=(await db.query('SELECT status,message FROM integration_1688_collection_queue_jobs WHERE id=$1',[globalJob.job.id])).rows[0]
  assert.equal(globalResult.status,'published',globalResult.message)
  const withdrawn=await fixture(7),beforeWithdrawal=published
  await db.query('UPDATE integration_1688_collection_queue_jobs SET actor_id=$2 WHERE id=$1',[withdrawn.job.id,globalActor])
  await db.query('UPDATE users SET is_platform_admin=false WHERE id=$1',[globalActor])
  await runClaimedCollectionQueueJob(withdrawn.job.id,withdrawn.workerId)
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[withdrawn.job.id])).rows[0].status,'blocked')
  assert.equal(published,beforeWithdrawal)
  // A transport failure requires a human decision before editing, removal or another submit.
  const draftFor = async (jobId:string) => (await db.query(`SELECT d.* FROM integration_1688_publish_drafts d
    JOIN integration_1688_collection_queue_jobs j ON j.draft_id=d.id WHERE j.id=$1`,[jobId])).rows[0]
  const removeSource = (sourceId:string) => app.inject({method:'DELETE',url:`/api/product-collections/${sourceId}`,headers:{authorization:`Bearer ${token}`}})
  const restore=(id:string,revision:number,confirmedNotPublished=true)=>request('POST',`/drafts/${id}/confirm-not-published`,{revision,confirmedNotPublished})
  const unknownDraft=await draftFor(uncertain.job.id)
  assert.equal((await removeSource(uncertain.source.id)).statusCode,409)
  assert.equal((await request('PATCH',`/drafts/${unknownDraft.id}`,{revision:unknownDraft.revision,formValues:unknownDraft.data_body.formValues})).statusCode,409)
  const card=(await app.inject({method:'GET',url:`/api/product-collections?search=${uncertain.source.source_product_id}`,headers:{authorization:`Bearer ${token}`}})).json().data[0]
  assert.deepEqual([card.publish_draft_id,card.publish_draft_status],[unknownDraft.id,'unknown'])
  assert.equal((await restore(unknownDraft.id,unknownDraft.revision,false)).statusCode,400)
  assert.equal((await restore(unknownDraft.id,unknownDraft.revision+1)).statusCode,409)
  const beforeRecovery=published
  const restored=await restore(unknownDraft.id,unknownDraft.revision)
  assert.equal(restored.statusCode,200,restored.body)
  assert.equal(published,beforeRecovery,'restoring the draft performs no gateway publish')
  assert.equal((await restore(unknownDraft.id,unknownDraft.revision)).statusCode,409)
  assert.equal((await db.query('SELECT status FROM integration_1688_agent_jobs WHERE draft_id=$1',[unknownDraft.id])).rows[0].status,'cancelled')
  const edited=await request('PATCH',`/drafts/${unknownDraft.id}`,{revision:unknownDraft.revision+1,formValues:{...unknownDraft.data_body.formValues,title:'核对后修改的商品'}})
  assert.equal(edited.statusCode,200,edited.body)
  const submitted=await request('POST',`/drafts/${unknownDraft.id}/publish`,{revision:edited.json().data.revision,confirmed:true})
  assert.equal(submitted.statusCode,200,submitted.body)
  assert.equal((await draftFor(uncertain.job.id)).status,'published')
  assert.equal((await db.query('SELECT title FROM integration_1688_listings WHERE product_id=$1',[unknownDraft.product_id])).rows[0].title,'核对后修改的商品')
  assert.equal(published,beforeRecovery+1)

  uncertainPublish=true
  const removable=await fixture(7);await runClaimedCollectionQueueJob(removable.job.id,removable.workerId)
  const removableDraft=await draftFor(removable.job.id)
  assert.equal((await restore(removableDraft.id,removableDraft.revision)).statusCode,200)
  assert.equal((await removeSource(removable.source.id)).statusCode,204)
  assert.equal((await db.query('SELECT status FROM integration_1688_publish_drafts WHERE id=$1',[removableDraft.id])).rows[0].status,'draft')

  const alreadyListed=await fixture(7);await runClaimedCollectionQueueJob(alreadyListed.job.id,alreadyListed.workerId)
  const listedDraft=await draftFor(alreadyListed.job.id)
  await db.query("UPDATE integration_1688_publish_drafts SET offer_id='999999' WHERE id=$1",[listedDraft.id])
  assert.equal((await restore(listedDraft.id,listedDraft.revision)).json().error,'PUBLISH_OFFER_EXISTS')
  const reconcile=await request('POST',`/drafts/${listedDraft.id}/reconcile`,{offerId:'999999'})
  assert.equal(reconcile.statusCode,200,reconcile.body)
  assert.equal((await draftFor(alreadyListed.job.id)).status,'published')
  assert.equal((await db.query('SELECT status FROM integration_1688_agent_jobs WHERE draft_id=$1',[listedDraft.id])).rows[0].status,'published')
  assert.equal((await db.query('SELECT status FROM integration_1688_collection_queue_jobs WHERE id=$1',[alreadyListed.job.id])).rows[0].status,'published')
  assert.equal(vision,0)
  console.log(JSON.stringify({queueDefaultOff:'ok',multipleTargets:'ok',selectedShop:'ok',adjustedQuotes:'ok',quantityOnlyQuotes:'ok',singlePrice:'ok',noInventedSkuOrStock:'ok',legacyQuantityRetry:'ok',missingAndAmbiguousPriceBlocked:'ok',saveOnly:'ok',transactionalEnqueue:'ok',categoryDefaults:'ok',categoryRecollect:'ok',newImageHosts:'ok',draftResumed:'ok',invalidImageUrlBlocked:'ok',missingStockBlocked:'ok',expiredLeaseNoRetry:'ok',safeScreeningRetry:'ok',disableCancelsQueued:'ok',stopBeforePublish:'ok',platformUnknownNoRetry:'ok',mockGatewayPublishCalls:published,livePlatformWrites:0,textCalls:text,visionCalls:vision}))
}finally{globalThis.fetch=originalFetch;await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant]);if(globalHome)await db.query('DELETE FROM tenants WHERE id=$1',[globalHome]);await app.close();await db.end()}
