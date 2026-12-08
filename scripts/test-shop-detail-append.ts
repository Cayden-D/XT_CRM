import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import sharp from 'sharp'
import {buildApp} from '../server/app.js'
import {db} from '../server/db.js'
import {saveConnection} from '../server/integrations/1688.js'
import {detailAppendHtml} from '../shared/shop-detail-append.js'
import {appendDetailBody} from '../server/integrations/shop-detail-append.js'
assert.match(process.env.DB_NAME??'',/(?:_qa_|_test|^test_)/,'Use an isolated test database')
const app=await buildApp(),tenants:string[]=[],originalFetch=globalThis.fetch
const published:any[]=[],uploads:any[]=[]
let refuse=false
const response=(body:any)=>new Response(JSON.stringify(body),{status:200,headers:{'content-type':'application/json'}})
globalThis.fetch=async(input,init)=>{
 const url=String(input);assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'),'only mocked gateway requests are allowed')
 if(url.includes('alibaba.photobank.photo.add')){
  const form=init!.body as FormData,file=form.get('imageBytes') as File
  assert.ok(file.size<=2*1024*1024);assert.equal((await sharp(Buffer.from(await file.arrayBuffer())).metadata()).format,'jpeg')
  const index=uploads.push({token:form.get('access_token'),album:form.get('albumID')})
  return response({image:{id:String(index),url:`https://cbu01.alicdn.com/img/ibank/template-${index}.jpg`}})
 }
 if(url.includes('alibaba.new.product.add')){
  const params=init!.body as URLSearchParams,body=JSON.parse(params.get('dataBody')!),form=body.data??body.formValues
  published.push({token:params.get('access_token'),form})
  if(refuse)return response({error_code:'ILLEGAL_PARAM',error_message:'fixture validation rejection'})
  return response({result:{success:true,bizData:{dataJson:JSON.stringify({itemId:String(870000+published.length),offerStatus:'auditing'})}}})
 }
 throw Error(`Unexpected mocked API ${new URL(url).pathname}`)
}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['详情模板测试',`detail-append-${randomUUID()}`])).rows[0].id)
 const t=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'模板管理员','active')RETURNING id",[t,`${randomUUID()}@fixture.local`])).rows[0].id
 await db.query('INSERT INTO team_ai_settings(owner_user_id,tenant_id,credits)VALUES($1,$2,1000)',[actor,t])
 const auth=(permissions=['*'],tenantId=t)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'模板管理员',roles:[],permissions})}`})
 const call=(method:'GET'|'POST'|'PUT',path:string,payload?:object,headers=auth())=>app.inject({method,url:'/api/integrations/1688'+path,headers,...(payload?{payload}:{})})
 const shops:string[]=[]
 for(let i=0;i<3;i++){
  const shop=await saveConnection(t,actor,{aliId:`${Date.now()}${i}`,access_token:`template-fixture-${i}`,expires_in:36000,resource_owner:`店铺 ${i}`})
  shops.push(shop.id);await db.query('INSERT INTO integration_1688_album_settings(connection_id,tenant_id,album_id,updated_by)VALUES($1,$2,$3,$4)',[shop.id,t,String(101+i),actor])
 }
 const read=async(id=shops[0])=>{const r=await call('GET',`/detail-append/${id}`);assert.equal(r.statusCode,200,r.body);return r.json().data}
 assert.equal((await call('GET','/detail-append',undefined,auth(['product:read']))).statusCode,403)
 assert.equal((await call('GET',`/detail-append/${shops[0]}`,undefined,auth(['*'],tenants[1]))).statusCode,404)
 let a=await read(),b=await read(shops[1]);assert.equal(a.enabled,false);assert.equal(a.revision,0)
 const content=(await sharp({create:{width:600,height:2400,channels:3,background:'#dfe9f2'}}).png().toBuffer()).toString('base64')
 const upload=async(id:string,revision:number,name:string)=>{const r=await call('POST',`/detail-append/${id}/images`,{revision,name,content});assert.equal(r.statusCode,201,r.body);return r.json().data}
 assert.equal((await call('POST',`/detail-append/${shops[0]}/images`,{revision:0,name:'公司信息',content},auth(['integration:manage']))).statusCode,403)
 assert.equal(uploads.length,0)
 a=await upload(shops[0],0,'公司信息');a=await upload(shops[0],a.revision,'实力展示')
 b=await upload(shops[1],0,'定制说明')
 assert.equal(a.images[0].height,2400,'long detail pictures preserve their height instead of fitting into a square')
 assert.deepEqual(uploads.map(p=>p.album),['101','101','102']);assert.equal(uploads[0].token,'template-fixture-0');assert.equal(uploads[2].token,'template-fixture-1')
 const save=(s:any)=>call('PUT',`/detail-append/${s.id}`,{revision:s.revision,enabled:s.enabled,images:s.images.map(({id,name,enabled}:any)=>({id,name,enabled}))})
 assert.equal((await save({...a,enabled:true,images:[b.images[0]]})).statusCode,400,'a different shop image cannot be attached')
 assert.equal((await save({...a,enabled:true,images:[]})).statusCode,400)
 const invalid=await call('POST',`/detail-append/${shops[0]}/images`,{revision:a.revision,name:'无效文件',content:Buffer.from('<svg/>').toString('base64')});assert.equal(invalid.statusCode,400)
 assert.equal(uploads.length,3)
 const saved=await save({...a,enabled:true,images:[a.images[1],a.images[0]]});assert.equal(saved.statusCode,200,saved.body);a=saved.json().data
 assert.equal(a.images[0].name,'实力展示');assert.equal((await save({...a,revision:0})).statusCode,409)
 const bSaved=await save({...b,enabled:true});assert.equal(bSaved.statusCode,200);b=bSaved.json().data
 const concurrent=await Promise.all([save({...a,enabled:false}),save({...a,enabled:true})]);assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409])
 a=await read();if(!a.enabled){a=(await save({...a,enabled:true})).json().data}
 const original='<p>商品原有详情</p><p><img src="https://cbu01.alicdn.com/img/ibank/original.jpg" alt="商品图"></p>'
 const product=(await db.query("INSERT INTO products(tenant_id,sku,name,base_price,base_currency,status,description)VALUES($1,$2,'模板测试产品',10,'CNY','active',$3)RETURNING id",[t,randomUUID(),original])).rows[0].id
 const schema={global:{systemParam:{catId:'101'}},data:{title:{fields:{required:true}},primaryPicture:{fields:{required:true}},description:{fields:{required:true}}}}
 const body={global:schema.global,formValues:{title:'模板测试产品',primaryPicture:{imageList:[{url:'https://cbu01.alicdn.com/img/ibank/main.jpg'}]},description:{detailList:[{id:'0',title:'图文详情',isRequired:true,content:original},{id:'other',title:'其他模块',content:'保留模块'}]},priceRange:[{pricerange_beginAmount:2,pricerange_price:10}]}}
 const draft=async(shop:string,p=product,source=body)=>(await db.query('INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body,created_by)VALUES($1,$2,$3,\'101\',\'cbu\',$4,$5,$6)RETURNING id',[t,shop,p,JSON.stringify(schema),JSON.stringify(source),actor])).rows[0].id
 const draftA=await draft(shops[0]),draftB=await draft(shops[1]),draftC=await draft(shops[2])
 const preview=await call('GET',`/drafts/${draftA}`);assert.equal(preview.statusCode,200,preview.body);assert.equal(preview.json().data.detailAppendPreview.id,shops[0])
 const publish=(id:string)=>call('POST',`/drafts/${id}/publish`,{revision:1,confirmed:true})
 // Change the persisted configuration after the publish request reads its snapshot.
 const originalQuery=db.query;let changed=false
 db.query=(async(...args:any[])=>{
  const result=await (originalQuery as any).apply(db,args)
  if(!changed&&typeof args[0]==='string'&&args[0].includes('FROM shop_detail_append_images i')){
   changed=true;await (originalQuery as any).call(db,'UPDATE shop_detail_append_settings SET revision=revision+1 WHERE connection_id=$1',[shops[0]])
  }
  return result
 }) as typeof db.query
 try{const conflict=await publish(draftA);assert.equal(conflict.statusCode,409,conflict.body);assert.equal(conflict.json().error,'DETAIL_APPEND_CHANGED');assert.equal(published.length,0)}finally{db.query=originalQuery}
 assert.equal((await db.query('SELECT status FROM integration_1688_publish_drafts WHERE id=$1',[draftA])).rows[0].status,'draft','changed configuration never claims the draft or calls the platform')
 a=await read()
 assert.throws(()=>appendDetailBody({formValues:{}},a),/商品图文详情/)
 assert.throws(()=>appendDetailBody({formValues:{description:{detailList:[{contentUrl:'https://fixture.local/details'}]}}},a),/外链/)
 refuse=true;const refused=await publish(draftA);assert.equal(refused.statusCode,400,refused.body);assert.equal(refused.json().error,'ILLEGAL_PARAM',refused.body)
 assert.equal((await db.query('SELECT status FROM integration_1688_publish_drafts WHERE id=$1',[draftA])).rows[0].status,'failed')
 refuse=false;const result=await publish(draftA);assert.equal(result.statusCode,200,result.body)
 const actual=published.at(-1).form,html=actual.description.detailList[0].content
 assert.ok(html.startsWith(original));assert.ok(html.indexOf(a.images[0].url)<html.indexOf(a.images[1].url));assert.equal(html.split(a.images[0].url).length-1,1,'retry never duplicates append images')
 assert.equal(actual.description.detailList[1].content,'保留模块');assert.deepEqual(actual.primaryPicture,body.formValues.primaryPicture)
 assert.equal((await publish(draftB)).statusCode,200);const htmlB=published.at(-1).form.description.detailList[0].content;assert.ok(htmlB.includes(b.images[0].url));assert.ok(!htmlB.includes(a.images[0].url))
 assert.equal((await publish(draftC)).statusCode,200);assert.equal(published.at(-1).form.description.detailList[0].content,original)
 assert.equal((await db.query('SELECT description FROM products WHERE id=$1',[product])).rows[0].description,original,'shared system product description is never changed')
 const before=published.length;await publish(draftA);assert.equal(published.length,before,'published listings are not reapplied')
 const contentBefore=(await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[draftA])).rows[0].data_body
 a=(await save({...a,enabled:false})).json().data
 assert.deepEqual((await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[draftA])).rows[0].data_body,contentBefore,'template edits never change already published content')
 assert.equal(detailAppendHtml(html,a),original,'disabled templates remove only the previously managed block')
 assert.equal(detailAppendHtml(html,b).split(b.images[0].url).length-1,1);assert.ok(!detailAppendHtml(html,b).includes(a.images[0].url),'switching destination strips another shop managed block')
 const concurrentPictures=a.images.map((i:any)=>({...i,name:'<script> & " '+i.name}))
 const escaped=detailAppendHtml(original,{...a,enabled:true,images:concurrentPictures});assert.ok(!escaped.includes('<script>'));assert.ok(escaped.includes('&lt;script&gt;'))
 // Verify a disabled template cleans a previously failed submission on retry.
 await db.query("DELETE FROM integration_1688_listings WHERE connection_id=$1 AND product_id=$2",[shops[0],product]);await db.query("UPDATE integration_1688_publish_drafts SET status='failed',offer_id=NULL WHERE id=$1",[draftA])
 assert.equal((await publish(draftA)).statusCode,200);assert.equal(published.at(-1).form.description.detailList[0].content,original)
 assert.equal(uploads.length,3,'publishing never reuploads static template images')
 const bPublished=(await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[draftB])).rows[0].data_body
 const removed=await save({...b,enabled:false,images:[]});assert.equal(removed.statusCode,200,removed.body);assert.equal((await read(shops[1])).images.length,0)
 assert.deepEqual((await db.query('SELECT data_body FROM integration_1688_publish_drafts WHERE id=$1',[draftB])).rows[0].data_body,bPublished,'removing configured images preserves published snapshots')
 assert.equal(Number((await db.query('SELECT credits FROM team_ai_settings WHERE owner_user_id=$1',[actor])).rows[0].credits),1000,'static detail appends incur no AI image charge')
 console.log('PASS detail append: shop/tenant isolation, upload targets, order, enable, conflicts, retries, metadata preservation, manual publish preview, no generated-image credits or product mutation')
}finally{globalThis.fetch=originalFetch;for(const t of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[t]);await db.query('DELETE FROM tenants WHERE id=$1',[t])}await app.close();await db.end()}
