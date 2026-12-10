import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

process.env.DASHSCOPE_API_KEY='agent-fixture-key'
process.env.DASHSCOPE_BASE_URL='https://agent-fixture.invalid/compatible-mode/v1'
const [{buildApp},{db},{saveConnection},{publishingImages,publishingImageSample,applyAgentFields}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/integrations/1688-agent.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[]
let publishCalls=0,visionCalls=0,textCalls=0,risk=false,speculative=false,invalidProposal=false,invalidRequired=false,unreadable=false,incomplete=false,uncertainPublish=false
let onVision:(()=>Promise<void>)|null=null,lastPublished:any=null
const schema={global:{systemParam:{catId:101}},data:{title:{fields:{required:true,maxLength:60}},primaryPicture:{fields:{required:true}},catProp:{fields:{dataSource:[{name:'p-1',label:'材质',required:true,dataSource:[{value:1,text:'棉'}]},{name:'p-3',label:'功率',required:false,uiType:'input'}]}},priceRange:{fields:{required:true}},saleProp:{fields:{dataSource:[{name:'p-2',propertyId:2,label:'颜色',required:true,dataSource:[{value:10,text:'红色'}]}]}},skuTable:{fields:{column:[]}}}}
const response=(body:any)=>new Response(JSON.stringify(body),{status:200})
let currentSchema:Record<string,any>=schema
globalThis.fetch=async(input,init)=>{
  const url=String(input)
  if(url==='https://agent-fixture.invalid/compatible-mode/v1/chat/completions'){
    const body=JSON.parse(String(init?.body));assert.equal(body.model,'qwen3.8-flash')
    if(!body.response_format)return response({model:'qwen3.8-flash',choices:[{message:{content:'OK'},finish_reason:'stop'}]})
    assert.equal(body.response_format.type,'json_object')
    const content=body.messages.at(-1).content
    if(String(body.messages[0].content).includes('类目属性填写员'))return response({model:'qwen3.8-flash',choices:[{finish_reason:'stop',message:{content:JSON.stringify({fields:[],cannot:[]})}}]})
    let value
    if(Array.isArray(content)){
      visionCalls++;if(onVision)await onVision()
      const images=content.filter((part:any)=>part.type==='image_url')
      assert.ok(images.every((image:any)=>image.image_url.url.startsWith('https://cbu01.alicdn.com/')))
      value={images:incomplete?[]:images.map((_:any,index:number)=>({index,readable:!unreadable,companyWatermark:{detected:risk||speculative,name:risk?'测试店铺有限公司':speculative?'源头工厂':'',confidence:risk||speculative?0.99:0},famousBrandLogo:{detected:risk||speculative,name:risk?'Nike':speculative?'Tesla':'',confidence:risk?0.99:speculative?0.7:0}}))}
    }else{textCalls++;value={title:'棉质红色测试商品',catProp:{'p-1':invalidRequired?{value:9,text:'错误枚举'}:{value:1,text:'棉'},...(invalidProposal?{'p-unknown':{value:9,text:'虚构'},'p-3':{value:9,text:'文本字段误报'}}:{})},mapping:{'fabricated-property':'untrusted'},unknown:[]}}
    return response({model:'qwen3.8-flash',choices:[{message:{content:JSON.stringify(value)},finish_reason:'stop'}]})
  }
  assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'),'all network calls must be mocked')
  if(url.includes('alibaba.new.product.getSchema'))return response({result:{success:true,bizData:currentSchema}})
  if(url.includes('alibaba.new.product.add')){
    publishCalls++;lastPublished=JSON.parse((init?.body as URLSearchParams).get('dataBody')!)
    if(uncertainPublish)throw new Error('fixture transport timeout')
    return response({result:{success:true,bizData:{dataJson:JSON.stringify({itemId:String(900000+publishCalls),offerStatus:'auditing'})}}})
  }
  throw new Error('unexpected mocked API')
}
try{
  for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['agent fixture',`agent-${randomUUID()}`])).rows[0].id)
  const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'Agent 测试','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
  // Listing collected products costs team credits; this team has enough for the whole test.
  await db.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,credits) VALUES($1,$2,1000)',[actor,tenant])
  const token=(tenantId=tenant,permissions=['*'])=>app.jwt.sign({sub:actor,tenantId,email:'test',displayName:'test',permissions,roles:[]})
  const request=(method:'GET'|'POST'|'PUT'|'PATCH',path:string,payload?:object,bearer=token())=>app.inject({method,url:`/api/integrations/1688${path}`,headers:{authorization:`Bearer ${bearer}`},...(payload?{payload}:{})})
  const connection=await saveConnection(tenant,actor,{aliId:`agent-${randomUUID()}`,access_token:'fixture-access',expires_in:36000})
  const settingPath=`/connections/${connection.id}/agent-settings`
  const preflight=await app.inject({method:'OPTIONS',url:`/api/integrations/1688${settingPath}`,headers:{origin:'http://127.0.0.1:5173','access-control-request-method':'PUT','access-control-request-headers':'authorization,content-type'}})
  assert.equal(preflight.statusCode,204)
  assert.ok(preflight.headers['access-control-allow-methods']?.includes('PUT'),'browser preflight must allow the Agent settings PUT')
  const settings=()=>request('GET','/agent/settings')
  const toggle=async(enabled:boolean)=>{const rev=(await settings()).json().data[0].revision;const result=await request('PUT',settingPath,{enabled,revision:rev,confirmed:true});assert.equal(result.statusCode,200,result.body)}
  async function draft(){
    const product=(await db.query("INSERT INTO products(tenant_id,sku,name,description,base_price,base_currency,status,images)VALUES($1,$2,'测试商品','材质：棉',12,'CNY','active',$3)RETURNING id",[tenant,`agent-${randomUUID()}`,JSON.stringify(['https://cbu01.alicdn.com/img/fixture.png'])])).rows[0]
await db.query("INSERT INTO product_variants(tenant_id,product_id,position,label,attributes,unit_price,stock,image_url)VALUES($1,$2,0,'红色','{\"颜色\":\"红色\"}',15,7,'https://cbu01.alicdn.com/img/sku-fixture.png')",[tenant,product.id])
    const created=await request('POST','/drafts',{connectionId:connection.id,productId:product.id,catId:'101',scene:'cbu'});assert.equal(created.statusCode,201,created.body);return created.json().data
  }
  const run=(d:any)=>request('POST',`/drafts/${d.id}/agent`,{revision:d.revision})
  assert.equal((await settings()).json().data[0].enabled,false)
  assert.equal((await request('PUT',settingPath,{enabled:true,revision:0,confirmed:false})).statusCode,400)
  assert.equal((await request('PUT',settingPath,{enabled:true,revision:0,confirmed:true},token(tenants[1]))).statusCode,404)
  assert.equal((await request('PUT',settingPath,{enabled:true,revision:0,confirmed:true},token(tenant,['integration:read']))).statusCode,403)
  const emptySkuDraft=await draft()
  assert.equal(emptySkuDraft.data_body.formValues.skuTable.length,1,'new drafts must include reviewed SKUs')
  assert.equal(emptySkuDraft.data_body.formValues.skuTable[0].sku_amountOnSale,7)
  await db.query("UPDATE integration_1688_publish_drafts SET data_body=jsonb_set(jsonb_set(data_body,'{formValues,skuTable}','[]'),'{formValues,saleProp}','{}') WHERE id=$1",[emptySkuDraft.id])
  const noSkus=await request('POST',`/drafts/${emptySkuDraft.id}/publish`,{revision:emptySkuDraft.revision,confirmed:true})
  assert.equal(noSkus.statusCode,400,noSkus.body);assert.match(noSkus.body,/SKU/);assert.equal(publishCalls,0)
  const disabledDraft=await draft();assert.equal((await run(disabledDraft)).statusCode,409);assert.equal(textCalls,0)
  assert.equal((await request('POST','/agent/test',undefined,token(tenant,['integration:read']))).statusCode,403)
  assert.equal((await request('POST','/agent/test')).json().data.connected,true)
  await toggle(true)
  assert.equal((await request('PUT',settingPath,{enabled:true,revision:0,confirmed:true})).statusCode,409)
  await db.query("INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,main_image_url,gallery_images,detail_images,currency,attributes,source_category_id,product_id,collected_by)VALUES($1,'1688',$2,$3,'棉质红色测试商品','https://cbu01.alicdn.com/img/fixture.png','[]','[]','CNY',$4,'101',$5,$6)",[tenant,randomUUID(),`https://detail.1688.com/offer/${randomUUID()}.html`,JSON.stringify({材质:'棉',功率:'120'}),disabledDraft.product_id,actor])
  const success=await run(disabledDraft);assert.equal(success.statusCode,200,success.body);assert.equal(success.json().data.status,'published');assert.equal(publishCalls,1)
  assert.equal(lastPublished.formValues.title,'棉质红色测试商品');assert.equal(lastPublished.formValues.skuTable[0].sku_price,15);assert.equal(lastPublished.formValues.skuTable[0].sku_amountOnSale,7)
  assert.equal(lastPublished.formValues.catProp['p-3'],'120')
  assert.equal(success.json().data.report.images.length,2,'SKU images must be inspected too')
  assert.equal((await run(disabledDraft)).statusCode,409);assert.equal(publishCalls,1)
  risk=true;const riskDraft=await draft();const risky=await run(riskDraft);assert.equal(risky.json().data.status,'blocked');assert.match(risky.json().data.message,/水印/);assert.equal(publishCalls,1)
  risk=false;unreadable=true;assert.equal((await run(await draft())).json().data.status,'blocked');unreadable=false
  incomplete=true;assert.equal((await run(await draft())).json().data.status,'blocked');incomplete=false
  const stoppedDraft=await draft();onVision=()=>toggle(false);const stopped=await run(stoppedDraft);assert.equal(stopped.json().data.status,'blocked');assert.equal(publishCalls,1);onVision=null;await toggle(true)
  const concurrentDraft=await draft();onVision=async()=>{const duplicate=await run(concurrentDraft);assert.equal(duplicate.statusCode,409);const saved=await request('PATCH',`/drafts/${concurrentDraft.id}`,{revision:1,formValues:concurrentDraft.data_body.formValues});assert.equal(saved.statusCode,200)}
  assert.equal((await run(concurrentDraft)).json().data.status,'blocked');assert.equal(publishCalls,1);onVision=null
  const cancelDraft=await draft();onVision=async()=>{const job=(await request('GET',`/drafts/${cancelDraft.id}/agent-job`)).json().data;assert.equal((await request('POST',`/agent-jobs/${job.id}/cancel`)).statusCode,200)}
  assert.equal((await run(cancelDraft)).json().data.status,'cancelled');assert.equal(publishCalls,1);onVision=null
  uncertainPublish=true;const unknownDraft=await draft();assert.equal((await run(unknownDraft)).json().data.status,'unknown');const count=publishCalls;assert.equal((await run(unknownDraft)).statusCode,409);assert.equal(publishCalls,count)
  uncertainPublish=false;speculative=true;const ordinary=await run(await draft());assert.equal(ordinary.json().data.status,'published');assert.equal(publishCalls,count+1);assert.equal(ordinary.json().data.report.images[0].watermark,false);assert.equal(ordinary.json().data.report.images[0].rightsRisk,false);speculative=false
  invalidProposal=true;const ignored=await run(await draft());assert.equal(ignored.json().data.status,'published');assert.equal(publishCalls,count+2);assert.equal(lastPublished.formValues.catProp['p-unknown'],undefined);assert.equal(lastPublished.formValues.catProp['p-3'],undefined);invalidProposal=false
  invalidRequired=true;const missingRequired=await run(await draft());assert.equal(missingRequired.json().data.status,'blocked');assert.match(missingRequired.json().data.message,/材质/);assert.equal(publishCalls,count+2);invalidRequired=false
  assert.throws(()=>publishingImages({primaryPicture:{imageList:[{url:'https://127.0.0.1/secret.png'}]}}))
  const imageFields={catNamer:{chooseCategoryUrl:'https://offer.1688.com/offer/post/choose_category.htm'},primaryPicture:{imageList:[{url:'https://cbu01.alicdn.com/img/main.png'}]},description:{content:'<img src="https://cbu01.alicdn.com/img/detail.png">'},skuTable:[{imageUrl:'https://cbu01.alicdn.com/img/sku.png'}]}
  assert.deepEqual(publishingImages(imageFields),['https://cbu01.alicdn.com/img/main.png','https://cbu01.alicdn.com/img/detail.png','https://cbu01.alicdn.com/img/sku.png'])
  const extra='https://img.alicdn.com/imgextra/i1/2200734520446/O1CN01sF0aMb1FAJbv3NTc9_!!2200734520446.jpg'
  const gview='https://gview.alicdn.com/17373642317481/1.0.0/img/17449618423283.png'
  assert.deepEqual(publishingImages({...imageFields,description:{content:`<img src="${gview}">`}}),[imageFields.primaryPicture.imageList[0].url,gview,imageFields.skuTable[0].imageUrl])
  for(const url of ['https://gview.alicdn.com.evil.example/img/a.png','https://evil.gview.alicdn.com/img/a.png','https://gview.alicdn.com/help.html','https://gview.alicdn.com/img/a.svg','https://gview.alicdn.com:8443/img/a.png','https://user@gview.alicdn.com/img/a.png','http://gview.alicdn.com/img/a.png'])assert.throws(()=>publishingImages({description:{content:`<img src="${url}">`}}))
  assert.deepEqual(publishingImages({...imageFields,description:{content:`<img src="${extra}">`}}),['https://cbu01.alicdn.com/img/main.png',extra,'https://cbu01.alicdn.com/img/sku.png'])
  for(const url of ['https://img.alicdn.com.evil.example/imgextra/a.jpg','https://evil.alicdn.com/imgextra/a.jpg','https://img.alicdn.com/help.html','https://img.alicdn.com:8443/imgextra/a.jpg','https://user@img.alicdn.com/imgextra/a.jpg','http://img.alicdn.com/imgextra/a.jpg'])assert.throws(()=>publishingImages({description:{content:`<img src="${url}">`}}))
  assert.throws(()=>publishingImages({...imageFields,skuTable:[{imageUrl:'https://example.org/sku.png'}]}))
  assert.throws(()=>publishingImages({...imageFields,description:{content:'<img src="https://example.org/detail.png">'}}))
  assert.throws(()=>publishingImages({...imageFields,primaryPicture:{imageList:[{url:imageFields.catNamer.chooseCategoryUrl}]}}))
  assert.throws(()=>publishingImages({catNamer:imageFields.catNamer}))
  assert.throws(()=>publishingImages({description:{content:'<img src="https://cbu01.alicdn.com/a.png" srcset="https://example.org/b.png">'}}))
  assert.equal(applyAgentFields(schema,{}, {title:'标题',catProp:{'p-1':{value:9,text:'假的材质'}},unknown:[]}).catProp['p-1'],undefined)
  assert.throws(()=>applyAgentFields(schema,{}, {title:'标题',catProp:{},unknown:[],priceRange:[{price:1}]}))
  assert.equal(applyAgentFields(schema,{}, {title:'标题',catProp:{'p-1':{value:1,text:'棉'}},unknown:[]},{text:'材质未提供',attributes:{}}).catProp['p-1'],undefined)
  assert.equal(applyAgentFields(schema,{}, {title:'标题',catProp:{'p-1':{value:1,text:'棉'}},unknown:[]},{text:'棉质产品',attributes:{}}).catProp['p-1'].value,1)
  assert.equal(applyAgentFields(schema,{catProp:{'p-1':{value:1,text:'棉'},'p-3':'人工填写功率'}}, {title:'标题',catProp:{'p-1':{value:999,text:'错误覆盖'},'p-3':{value:999,text:'错误覆盖'}},unknown:['功率']}).catProp['p-3'],'人工填写功率')
  assert.deepEqual(publishingImages({description:{content:'<img src="https://cbu01.alicdn.com/img/a.png?x=1&amp;y=2">'}}),['https://cbu01.alicdn.com/img/a.png?x=1&y=2'])
  const templateDraft=await draft()
  const unitSchema={...templateDraft.platform_schema,data:{...templateDraft.platform_schema.data,cbuUnit:{fields:{label:'计量单位',required:true}}}}
  currentSchema=unitSchema
  await db.query('UPDATE integration_1688_publish_drafts SET platform_schema=$2 WHERE id=$1',[templateDraft.id,JSON.stringify(unitSchema)])
  assert.equal((await request('PUT','/publish-template',{revision:0,values:{cbuUnit:'件'}})).statusCode,200)
  const templateRun=await run(templateDraft);assert.equal(templateRun.json().data.status,'published',templateRun.body)
  assert.deepEqual(lastPublished.formValues.cbuUnit,{unit:'件'})
  // Retry an existing empty draft whose formal SKUs predate dimension recovery.
  const feederDimensions=[{name:'p-2',label:'颜色',required:true,customizable:true},{name:'p-4',label:'规格',required:true,customizable:true}]
  const feederSchema={...schema,data:{...schema.data,saleProp:{fields:{dataSource:feederDimensions}}}}
  currentSchema=feederSchema
  await db.query('UPDATE integration_1688_publish_drafts SET platform_schema=$2 WHERE id=$1',[emptySkuDraft.id,JSON.stringify(feederSchema)])
  const skuProps=[{name:'颜色',values:[{name:'6L 按键款'},{name:'6L WiFi款-VI365'}]},{name:'规格',values:[{name:'塑料碗'},{name:'不锈钢碗'}]}]
  const source=(await db.query(`INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,attributes,sku_props,source_category_id,product_id,collected_by)
    VALUES($1,'1688',$2,'https://detail.1688.com/offer/123.html','6L 喂食器',$3,$4,'101',$5,$6) RETURNING id`,[tenant,randomUUID(),JSON.stringify({材质:'棉'}),JSON.stringify(skuProps),emptySkuDraft.product_id,actor])).rows[0]
  await db.query('DELETE FROM product_variants WHERE product_id=$1',[emptySkuDraft.product_id])
  const feederSkus=[{color:'6L 按键款',bowl:'塑料碗',price:118.8,stock:10},{color:'6L WiFi款-VI365',bowl:'不锈钢碗',price:152.9,stock:100}]
  for(const [position,sku] of feederSkus.entries()){
    const label=`${sku.color}>${sku.bowl}`,attributes=JSON.stringify({规格:label})
    const original=(await db.query(`INSERT INTO collected_product_variants(tenant_id,collected_product_id,position,label,attributes,price,stock)
      VALUES($1,$2,$3,$4,$5,100,1) RETURNING id`,[tenant,source.id,position,label,attributes])).rows[0]
    await db.query(`INSERT INTO product_variants(tenant_id,product_id,source_variant_id,position,label,attributes,unit_price,stock)
      VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[tenant,emptySkuDraft.product_id,original.id,position,label,attributes,sku.price,sku.stock])
  }
  const preview=await request('GET',`/drafts/${emptySkuDraft.id}/variants`)
  assert.equal(preview.statusCode,200,preview.body)
  assert.deepEqual(preview.json().data.map((sku:any)=>sku.attributes),feederSkus.map(sku=>({颜色:sku.color,规格:sku.bowl})))
  const retried=await run(emptySkuDraft)
  assert.equal(retried.json().data.status,'published',retried.body)
  assert.deepEqual(lastPublished.formValues.skuTable.map((row:any)=>[...row.sku_props.map((prop:any)=>prop.text),row.sku_price,row.sku_amountOnSale]),feederSkus.map(sku=>[sku.color,sku.bowl,sku.price,sku.stock]))
  currentSchema=schema
  const many=await draft()
  const skuUrls=Array.from({length:45},(_,i)=>`https://cbu01.alicdn.com/img/ibank/sku-${i}.png`)
  const main='https://cbu01.alicdn.com/img/fixture.png', detail='https://cbu01.alicdn.com/img/detail-last.png'
  assert.throws(()=>publishingImageSample({primaryPicture:[main],skuTable:[...skuUrls,'https://example.org/not-a-platform-image.png']}),/被拦截/)
  assert.deepEqual(publishingImageSample({skuTable:[main,...skuUrls],description:skuUrls,primaryPicture:[main]}),{
    images:[main,...skuUrls],skuImageSample:null,
  },'all main and detail pictures are checked, without duplicate SKU requests')
  const manySchema={...schema,data:{...schema.data,saleProp:{fields:{dataSource:[{name:'p-2',label:'颜色',required:true,customizable:true,supportImg:true}]}}}}
  currentSchema=manySchema
  const manyValues={...many.data_body.formValues,saleProp:{},skuTable:[],description:{content:`<img src="${detail}">`}}
  await db.query('UPDATE integration_1688_publish_drafts SET platform_schema=$2,data_body=$3 WHERE id=$1',[many.id,JSON.stringify(manySchema),JSON.stringify({...many.data_body,formValues:manyValues})])
  await db.query('DELETE FROM product_variants WHERE product_id=$1',[many.product_id])
  for(const [position,url] of skuUrls.entries()){
    const label=`色号${position}`
    await db.query('INSERT INTO product_variants(tenant_id,product_id,position,label,attributes,image_url,unit_price,stock)VALUES($1,$2,$3,$4,$5,$6,12,7)',[tenant,many.product_id,position,label,JSON.stringify({颜色:label}),url])
  }
  const sampled=(await run(many)).json().data
  assert.equal(sampled.status,'published',sampled.message)
  assert.deepEqual(sampled.report.images.map((finding:any)=>finding.url),[main,detail,...skuUrls.slice(0,38)])
  assert.deepEqual(sampled.report.skuImageSample,{checked:38,total:45})
  assert.equal(lastPublished.formValues.skuTable.length,45)
  assert.equal(lastPublished.formValues.saleProp['p-2'][44].imgUrl,'img/ibank/sku-44.png')
  console.log(JSON.stringify({modeDefaultOff:'ok',agentSettingsCors:'ok',permissions:'ok',tenantIsolation:'ok',settingsRevision:'ok',model:'qwen3.8-flash',automaticPublish:'ok',reviewedSkuPrices:'ok',allImagesInspected:'ok',riskBlocking:'ok',speculativeLogoAllowed:'ok',invalidProposalIgnored:'ok',invalidRequiredBlocked:'ok',unreadableBlocking:'ok',incompleteBlocking:'ok',disableBeforePublish:'ok',draftRace:'ok',duplicateJob:'ok',cancel:'ok',unknownNoRetry:'ok',imageHostGuard:'ok',enumGuard:'ok',economicFieldGuard:'ok',textCalls,visionCalls,mockPublishCalls:publishCalls,livePlatformWrites:0}))
}finally{globalThis.fetch=originalFetch;for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}await app.close();await db.end()}
