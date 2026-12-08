import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
assert.match(process.env.DB_NAME??'',/(?:_qa_|_test|^test_)/,'Use an isolated test database')
process.env.DASHSCOPE_API_KEY='review-fixture';process.env.DASHSCOPE_BASE_URL='https://attribute-review.fixture/compatible-mode/v1';process.env.ALI1688_APP_NAME='测试商品应用'
const [{buildApp},{db},{saveConnection},{reconcileCategoryValues,ruleFingerprint},{categoryValue},{checkOneCategoryRule}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/integrations/1688-category-rules.js'),import('../shared/1688-category-values.js'),import('../server/integrations/1688-category-rule-worker.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[],values:Record<string,any>={}
let writes:any[]=[],version=1,mode='ok',qualityFail=false,reads=0,modelCalls=0
const fields=()=>[
 {name:'p-material',propertyId:1,label:'材质',uiType:'select',dataSource:[{value:1,text:'棉'}]},
 {name:'p-use',propertyId:2,label:'使用场景',required:true,uiType:'select',dataSource:[{value:version,text:'室内'}]},
 {name:'p-season',propertyId:3,label:'适用季节',uiType:'checkbox',dataSource:[{value:10,text:'四季'}]},
 {name:'p-measured',label:'功率',uiType:'cbunumber',unit:'W',min:0,max:100},
 {name:'p-cert',label:'认证编号',uiType:'input'},
 {name:'p-hidden',label:'隐藏属性',uiType:'input',visible:false},
]
const schema=(offer?:string)=>({global:{systemParam:{catId:'101'}},data:{title:{fields:{required:true}},primaryPicture:{fields:{required:true}},catProp:{fields:{dataSource:fields(),value:offer?structuredClone(values[offer]):{}}}}})
const reply=(v:any)=>new Response(JSON.stringify(v),{status:200})
globalThis.fetch=async(input,init)=>{
 const url=String(input)
 if(url.startsWith('https://attribute-review.fixture/')){
  modelCalls++;const content=JSON.parse(String(init?.body)).messages.at(-1).content,text=Array.isArray(content)?content.find((p:any)=>p.type==='text').text:content,payload=JSON.parse(text)
  return reply({choices:[{finish_reason:'stop',message:{content:JSON.stringify({fields:payload.fields.map((f:any)=>({name:f.name,values:f.name==='p-use'?['室内']:f.name==='p-season'?['四季']:['88'],evidence:f.name==='p-measured'?'inferred':'title',confidence:0.95,reason:'标题描述室内使用，四季适用'})),cannot:[]})}}]})
 }
 assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'),'only fixture requests allowed')
 const params=init!.body as URLSearchParams,offer=params.get('offerId')??params.get('productID')??''
 if(url.includes('alibaba.product.get/')){reads++;return reply({productInfo:{productID:offer,categoryID:'101',subject:'四季室内棉质宠物垫',description:'宠物休息使用',image:{images:['https://cbu01.alicdn.com/img/ibank/fixture.jpg']},attributes:[]}})}
 if(url.includes('alibaba.new.product.getSchema'))return reply({result:{success:true,bizData:schema(offer||undefined)}})
 if(url.includes('quality.advice.query')){if(qualityFail)return reply({result:{success:false,code:'not-available'}});return reply({result:{success:true,result:{starLevel:3,isvQualityAdviceModel:{offerId:offer,offerQualityInfoModels:[{title:'商品属性不足',advice:'建议补齐适用季节',compName:'catProp'}]}}}})}
 if(url.includes('product.increment.editInfo')){
  const body=JSON.parse(params.get('dataBody')!);assert.deepEqual(Object.keys(body),['formValues']);assert.deepEqual(Object.keys(body.formValues),['catProp']);writes.push({offer,body})
  if(mode==='reject')return reply({success:false,code:'CHK_ATTR',message:'属性值不合法'})
  if(mode!=='lag')Object.assign(values[offer],body.formValues.catProp)
  if(mode==='timeout')throw Error('fixture transport failure after accepting')
  return reply({success:true,result:JSON.stringify({itemId:offer})})
 }
 throw Error(`unexpected fixture endpoint ${new URL(url).pathname}`)
}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['属性建议测试',`attribute-review-${randomUUID()}`])).rows[0].id)
 const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'检查员','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
 const shop=await saveConnection(tenant,actor,{aliId:randomUUID(),access_token:'fixture-review-token',expires_in:36000})
 const auth=(permissions=['*'],tenantId=tenant)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'检查员',roles:[],permissions})}`})
 const call=(method:'GET'|'POST'|'DELETE',path:string,payload?:object,headers=auth())=>app.inject({method,url:'/api/integrations/1688'+path,headers,...(payload?{payload}:{})})
 const listing=async()=>{const offer=String(Date.now())+Object.keys(values).length;values[offer]={'p-material':{value:1,text:'棉'}};return (await db.query("INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot)VALUES($1,$2,$3,'室内宠物垫','published','{}')RETURNING *",[tenant,shop.id,offer])).rows[0]}
 const scan=async(l:any)=>{const r=await call('POST',`/listings/${l.id}/attribute-review`,{scene:'cbu'});assert.equal(r.statusCode,200,r.body);return r.json().data}
 const approve=(r:any,names=['p-use'])=>call('POST',`/attribute-reviews/${r.id}/confirm`,{revision:r.revision,names,confirmed:true,sdkReady:true})
 const one=await listing()
 assert.equal((await call('POST',`/listings/${one.id}/attribute-review`,{scene:'cbu'},auth(['integration:read']))).statusCode,403)
 assert.equal((await call('GET',`/listings/${one.id}/attribute-review`,undefined,auth(['*'],tenants[1]))).statusCode,404)
 assert.equal(reads,0)
 let review=await scan(one);assert.equal(writes.length,0);assert.deepEqual(review.proposals.map((p:any)=>p.name),['p-use','p-season']);assert.equal(review.report.total,5);assert.equal(review.report.quality.starLevel,3)
 assert.equal((await call('POST',`/attribute-reviews/${review.id}/confirm`,{revision:1,names:['p-use'],confirmed:true,sdkReady:true},auth(['*'],tenants[1]))).statusCode,404)
 assert.equal((await call('POST',`/attribute-reviews/${review.id}/confirm`,{revision:1,names:['p-use'],confirmed:true,sdkReady:true},auth(['integration:manage']))).statusCode,403)
 assert.ok(review.report.refused.some((p:any)=>p.name==='p-measured'));assert.ok(review.report.refused.some((p:any)=>p.name==='p-cert'))
 assert.equal((await approve(review,['title'])).statusCode,400)
 assert.equal((await call('POST',`/attribute-reviews/${review.id}/confirm`,{revision:1,names:['p-use'],confirmed:true,sdkReady:true,after:{title:'injected'}})).statusCode,400)
 version=2;assert.equal((await approve(review)).statusCode,409);assert.equal(writes.length,0);version=1
 values[one.offer_id]['p-use']={value:1,text:'室内'};assert.equal((await approve(review)).statusCode,409);assert.equal(writes.length,0);delete values[one.offer_id]['p-use']
 const approved=await approve(review);assert.equal(approved.statusCode,200,approved.body);assert.equal(approved.json().data.status,'applied');assert.deepEqual(Object.keys(writes[0].body.formValues.catProp),['p-use']);assert.equal(values[one.offer_id]['p-season'],undefined)
 assert.equal((await approve(review)).statusCode,409);assert.equal(writes.length,1)
 const two=await listing();review=await scan(two);const count=writes.length
 const concurrent=await Promise.all([approve(review),approve(review)]);assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409]);assert.equal(writes.length,count+1)
 const three=await listing();review=await scan(three);mode='timeout';const unknown=await approve(review);assert.equal(unknown.json().data.status,'unknown');const uncertainWrites=writes.length
 assert.equal((await call('POST',`/listings/${three.id}/attribute-review`,{scene:'cbu'})).statusCode,409)
 const verified=await call('POST',`/attribute-reviews/${review.id}/verify`);assert.equal(verified.statusCode,200,verified.body);assert.equal(verified.json().data.status,'applied');assert.equal(writes.length,uncertainWrites,'verification never repeats the update')
 const four=await listing();mode='lag';review=await scan(four);assert.equal((await approve(review)).json().data.status,'unknown')
 assert.equal((await call('POST',`/attribute-reviews/${review.id}/verify`)).statusCode,409)
 const deleteAttempt=await call('POST',`/listings/${four.id}/delete`,{confirmed:true,offerId:four.offer_id,syncedAt:new Date(four.synced_at).toISOString()});assert.equal(deleteAttempt.statusCode,409);assert.equal(deleteAttempt.json().error,'ATTRIBUTE_REVIEW_BUSY')
 await db.query("UPDATE integration_1688_connections SET status='disabled' WHERE id=$1",[shop.id]);assert.equal((await call('GET',`/connections/${shop.id}/usage`)).json().data.active_jobs,1)
 assert.equal((await call('DELETE',`/connections/${shop.id}`,{deletePublishedRecords:true})).json().error,'CONNECTION_BUSY');await db.query("UPDATE integration_1688_connections SET status='connected' WHERE id=$1",[shop.id])
 values[four.offer_id]['p-use']={value:1,text:'室内'};assert.equal((await call('POST',`/attribute-reviews/${review.id}/verify`)).statusCode,200)
 const five=await listing();mode='reject';review=await scan(five);assert.equal((await approve(review)).json().data.status,'failed')
 mode='ok';qualityFail=true;review=await scan(five);assert.ok(review.report.qualityMessage);assert.equal((await approve(review,['p-season'])).json().data.status,'applied')
 const six=await listing(),older=await scan(six),latest=await scan(six)
 assert.equal((await approve(older)).statusCode,409,'a new scan invalidates older suggestions before any update can be sent')
 assert.equal((await approve(latest)).json().data.status,'applied')
 // Rules change by name/ID/type: preserve confirmed values and custom attributes, never transfer old enum IDs blindly.
 const old={data:{catProp:{fields:{dataSource:[{name:'old',propertyId:4,label:'使用场景',uiType:'select',dataSource:[{value:1,text:'室内'}]}]}}}},next={data:{catProp:{fields:{dataSource:[{name:'new',propertyId:4,label:'使用场景',uiType:'select',dataSource:[{value:9,text:'室内'}]}]}}}}
 const remap=reconcileCategoryValues(old,next,{title:'保留',catProp:{old:{value:1,text:'室内'},custom:[{propName:'备注',text:'保留自定义属性'}]},priceRange:[{pricerange_price:12}]})
 assert.deepEqual(remap.values.catProp.new,{value:9,text:'室内'});assert.equal(remap.values.catProp.custom.length,1);assert.deepEqual(remap.values.priceRange,[{pricerange_price:12}])
 assert.equal(categoryValue({uiType:'cbunumber',min:0,max:5},'6').error,'属性数值不符合当前范围或类型');assert.equal(categoryValue({uiType:'cbunumber'},'3').value,3)
 assert.equal(ruleFingerprint(schema(one.offer_id)),ruleFingerprint(schema(two.offer_id)),'filled values do not create false rule changes')
 const beforeModel=modelCalls;await db.query("UPDATE integration_1688_category_rule_checks SET checked_at=now()-interval '2 days' WHERE connection_id=$1",[shop.id]);assert.equal(await checkOneCategoryRule(),true);assert.equal(modelCalls,beforeModel,'daily rule checks never generate AI or write products')
 console.log('PASS attribute reviews: current edit rules, required/optional suggestions, quality fallback, typed remapping, selective confirmation, stale-rule/current-value checks, concurrency, unknown-result verification, delete protection, daily readonly rule checks; live platform writes=0')
}finally{globalThis.fetch=originalFetch;for(const t of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[t]);await db.query('DELETE FROM tenants WHERE id=$1',[t])}await app.close();await db.end()}
