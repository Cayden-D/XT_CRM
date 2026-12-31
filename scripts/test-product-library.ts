import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { financials } from '../shared/product-library.js'

process.env.OSS_REGION='oss-cn-beijing';process.env.OSS_BUCKET='library-fixture'
process.env.OSS_ACCESS_KEY_ID='fixture';process.env.OSS_ACCESS_KEY_SECRET='fixture'
process.env.OSS_CUSTOM_DOMAIN='https://images.example.com'
const {default:OSS}=await import('ali-oss'),originalPut=OSS.prototype.put
const objects=new Map<string,Buffer>()
;(OSS.prototype as any).put=async(key:string,data:Buffer)=>{objects.set(key,data);return {}}
const [{buildApp},{db},{saveConnection}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[]
let networkCalls=0
globalThis.fetch=async()=>{networkCalls++;throw new Error('The system catalogue must not call the platform or a model')}
try{
  for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2) RETURNING id',['系统目录测试',`library-${randomUUID()}`])).rows[0].id)
  const t=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'目录管理员','active')RETURNING id",[t,`${randomUUID()}@fixture.local`])).rows[0].id
  const auth=(permissions=['*'],tenantId=t)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'目录管理员',roles:[],permissions})}`})
  const call=(method:'GET'|'POST'|'PUT'|'PATCH'|'DELETE',url:string,payload?:object,headers=auth())=>app.inject({method,url,headers,...(payload?{payload}:{})})
  const list=async(query='',headers=auth())=>{const r=await call('GET',`/api/products/library${query}`,undefined,headers);assert.equal(r.statusCode,200,r.body);return r.json()}
  assert.equal((await call('GET','/api/products/library',undefined,auth(['customer_ops:read']))).statusCode,403)
  assert.equal((await call('POST','/api/products/library',{},auth(['product:read']))).statusCode,403)
  const upload=await call('POST','/api/products/library/images',{content:(await sharp({create:{width:600,height:400,channels:3,background:'#dce7ec'}}).png().toBuffer()).toString('base64')},auth(['product:create']))
  assert.equal(upload.statusCode,201,upload.body)
  const photo=upload.json().data
  assert.match(photo.ref,/^library-image:/);assert.match(photo.url,/^https:\/\/images.example.com\//)
  const input={sku:`P-${randomUUID().slice(0,8)}`,name:'智能便携充气泵 100%',type:'stock',group:'车载电器',category:'汽车用品',supplierName:'本公司',referenceUrl:null,description:'可直接存入系统的产品资料',status:'active',images:[photo.ref],detailImages:['https://cbu01.alicdn.com/img/ibank/details.jpg'],salePrice:80,costPrice:40,taxFee:3,otherFee:2,prices:[{minQuantity:10,unitPrice:75,customerLevel:null}],
    variants:[{label:'黑色',attributes:{颜色:'黑色'},image:photo.ref,salePrice:80,stock:20,costPrice:null,taxFee:null,otherFee:null},{label:'白色',attributes:{颜色:'白色'},image:'https://cbu01.alicdn.com/img/ibank/white.jpg',salePrice:100,stock:10,costPrice:70,taxFee:4,otherFee:6}],attributes:[{label:'材质',value:'ABS',groupName:'产品特性',confirmed:true}],measurement:{revision:0,net_weight_g:300,product_length_mm:180,package_weight_g:450,carton_quantity:24}}
  const made=await call('POST','/api/products/library',input)
  assert.equal(made.statusCode,201,made.body)
  let product=made.json().data
  const id=product.id
  assert.equal(product.image_refs[0],photo.ref)
  assert.match(product.images[0],/^https:\/\/images.example.com\//)
  assert.equal(product.variants[0].image_ref,photo.ref)
  const {loadReviewedVariants}=await import('../server/integrations/1688-collected-skus.js')
  const reviewed=await loadReviewedVariants(t,id)
  assert.match(reviewed[0].image_url!,/^https:\/\/images.example.com\//,'publishing SKU mapper receives an image URL, never an internal ref')
  const {resolveLibraryImages}=await import('../server/integrations/product-library-images.js')
  assert.match((await resolveLibraryImages([{images:[photo.ref]}],t))[0].images[0],/^https:\/\/images.example.com\//,'draft creation resolves stable main image refs')
  assert.deepEqual(product.financials,{sale:80,cost:40,tax:3,other:2,profit:35,margin:43.75})
  assert.equal(product.variants[1].financials.profit,20)
  assert.equal(product.measurement.carton_quantity,24)
  assert.equal(product.prices.length,1);assert.equal(Number(product.prices[0].unit_price),75)
  assert.equal(product.specifications['材质'],'ABS')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_publish_drafts WHERE tenant_id=$1',[t])).rows[0].n,0,'saving does not prepare or publish a platform offer')
  assert.equal((await db.query('SELECT count(*)::int AS n FROM integration_1688_listings WHERE tenant_id=$1',[t])).rows[0].n,0)
  let page=await list()
  assert.equal(page.total,1)
  assert.deepEqual(page.categories,[{name:'汽车用品',count:1}])
  assert.equal((await list('?category='+encodeURIComponent('汽车用品'))).total,1)
  assert.equal((await list('?category='+encodeURIComponent('不存在的类目'))).total,0)
  assert.deepEqual(page.data[0].summary.profit,{min:20,max:35})
  assert.deepEqual(page.data[0].summary.cost,{min:40,max:70})
  assert.equal((await list('?search=100%25')).total,1,'literal percent in search')
  assert.equal((await list('?type=oem')).total,0)
  assert.equal((await list('?group='+encodeURIComponent('车载电器'))).total,1)
  assert.equal((await list('?origin=platform')).total,0)
  assert.equal((await list('?page=99&pageSize=1')).total,1)
  assert.equal((await list('',auth(['product:read'],tenants[1]))).total,0)
  assert.equal((await call('GET',`/api/products/library/products/${id}`,undefined,auth(['product:read'],tenants[1]))).statusCode,404)
  const legacy=await call('GET',`/api/products/${id}`,undefined,auth(['customer_ops:read']))
  assert.equal(legacy.json().data.cost_price,undefined,'legacy picker permission cannot expose new internal costs')
  assert.match(legacy.json().data.images[0],/^https:\/\/images.example.com/,'old product readers receive refreshed image previews')
  const foreign=await call('POST','/api/products/library',{...input,sku:'foreign-image'},auth(['*'],tenants[1]))
  assert.equal(foreign.statusCode,400,foreign.body)
  const second=await call('POST','/api/products/library',{...input,sku:'OEM-1',name:'OEM 定制机型',type:'oem',images:[],variants:[],costPrice:null,taxFee:null,otherFee:null,measurement:undefined})
  assert.equal(second.statusCode,201,second.body)
  const unknown=(await list('?type=oem')).data[0]
  assert.equal(unknown.summary.profit.min,null)
  assert.equal(unknown.summary.incomplete,1,'missing costs are never treated as a zero cost')
  assert.equal((await call('POST','/api/products/library',{...input,sku:input.sku})).statusCode,409)
  assert.equal((await call('POST','/api/products/library',{...input,sku:'bad-money',costPrice:-1})).statusCode,400)
  assert.equal((await call('POST','/api/products/library',{...input,sku:'bad-image',images:['javascript:alert(1)']})).statusCode,400)

  // The whole editor is transactional and detects concurrent changes, including edits through the old API.
  const editable=()=>({...input,revision:product.catalog_revision,measurement:{...input.measurement,revision:product.measurement.revision},variants:input.variants.map((v,i)=>({...v,id:product.variants[i].id}))})
  const concurrent=await Promise.all([call('PUT',`/api/products/library/products/${id}`,{...editable(),name:'更新 A'}),call('PUT',`/api/products/library/products/${id}`,{...editable(),name:'更新 B'})])
  assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409])
  product=concurrent.find(r=>r.statusCode===200)!.json().data
  const prior=product.name,revision=product.catalog_revision
  const bad=await call('PUT',`/api/products/library/products/${id}`,{...editable(),name:'必须回滚',variants:[{...input.variants[0],id:randomUUID()}]})
  assert.equal(bad.statusCode,400,bad.body)
  const afterBad=(await call('GET',`/api/products/library/products/${id}`)).json().data
  assert.equal(afterBad.name,prior);assert.equal(afterBad.catalog_revision,revision)
  const reversed=editable();reversed.variants.reverse()
  const reordered=await call('PUT',`/api/products/library/products/${id}`,reversed)
  assert.equal(reordered.statusCode,200,reordered.body)
  assert.deepEqual(reordered.json().data.variants.map((v:any)=>v.id),reversed.variants.map(v=>v.id))
  product=reordered.json().data
  const stale=editable()
  await call('PATCH',`/api/products/${id}`,{description:'旧接口修改'})
  assert.equal((await call('PUT',`/api/products/library/products/${id}`,stale)).statusCode,409)

  // Unprofiled platform offers and local products share one list; creating a local profile never duplicates an item.
  const shop=await saveConnection(t,actor,{aliId:`library-${randomUUID()}`,access_token:'fixture',expires_in:36000})
  const listing=(await db.query(`INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot)VALUES($1,$2,'750001','平台现货','published',$3)RETURNING id`,[t,shop.id,JSON.stringify({categoryName:'  车用吸尘器  ',productCargoNumber:'PL-1',image:{images:['https://cbu01.alicdn.com/img/ibank/platform.jpg']},skuInfos:[{specId:'red',price:45,amountOnSale:5,skuImageUrl:'https://cbu01.alicdn.com/img/ibank/red.jpg',attributes:[{attributeDisplayName:'颜色',attributeValue:'红色'}]}]})])).rows[0].id
  page=await list('?origin=platform');assert.equal(page.total,1);assert.equal(page.data[0].kind,'listing')
  assert.deepEqual(page.categories,[{name:'车用吸尘器',count:1}],'platform categories appear without a manual group')
  assert.equal(page.data[0].category,'车用吸尘器')
  const byCategory=await list('?category='+encodeURIComponent('车用吸尘器'))
  assert.equal(byCategory.total,1);assert.equal(byCategory.data[0].kind,'listing')
  assert.equal(byCategory.facets.stock,1);assert.equal(byCategory.facets.oem,0)
  assert.equal(byCategory.categories.length,2,'other category choices remain reachable')
  assert.equal((await list('?type=oem')).categories.some((c:any)=>c.name==='车用吸尘器'),false)
  assert.equal((await list('?category='+encodeURIComponent('车用吸尘器')+'&group='+encodeURIComponent('车载电器'))).total,0,'category and custom group are separate fields')
  assert.equal((await list('?category='+encodeURIComponent("车用吸尘器' OR true --"))).total,0)
  assert.deepEqual((await list('',auth(['product:read'],tenants[1]))).categories,[],'category facets remain tenant scoped')
  await db.query(`INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot)VALUES($1,$2,'750002','已删除商品','deleted',$3)`,[t,shop.id,JSON.stringify({categoryName:'已删除类目'})])
  assert.equal((await list()).categories.some((c:any)=>c.name==='已删除类目'),false)

  // Catalogue covers use their own gallery and never overwrite publishable product images or the platform snapshot.
  const uploadReal = async (background: string, headers=auth()) => {
    const img = await sharp({create:{width:800,height:600,channels:3,background}}).jpeg().toBuffer()
    const response = await call('POST','/api/products/library/images',{content:img.toString('base64')},headers)
    assert.equal(response.statusCode,201,response.body)
    return response.json().data as { ref:string; url:string }
  }
  const real = await uploadReal('#5585aa'), platformPhoto = await uploadReal('#edc37a'), outsidePhoto = await uploadReal('#ad6e44',auth(['*'],tenants[1]))
  const photoBase = '/api/products/catalog/photos'
  const localPhotos = `${photoBase}/product/${id}`, offerPhotos = `${photoBase}/listing/${listing}`
  const attach = (path:string, image:{ref:string}, headers=auth()) => call('PATCH',path,{action:'add',imageId:image.ref.slice(14)},headers)
  const selectCover = (path:string, photoId:string|null) => call('PATCH',path,{action:'cover',photoId})
  const assetPath = (url:string) => new URL(url).pathname
  const libraryItem = async (key:string) => (await list()).data.find((item:any)=>item.id===key)
  const platformItem = async (key:string) => (await call('GET','/api/products/catalog')).json().data.find((item:any)=>item.id===key)
  assert.equal((await call('GET',localPhotos,undefined,auth(['customer_ops:read']))).statusCode,403)
  assert.equal((await attach(localPhotos,real,auth(['product:read']))).statusCode,403)
  assert.equal((await attach(localPhotos,outsidePhoto)).statusCode,400)
  assert.equal((await call('GET',offerPhotos,undefined,auth(['integration:read'],tenants[1]))).statusCode,404)
  const attached = await attach(localPhotos,real)
  assert.equal(attached.statusCode,200,attached.body)
  const realId = attached.json().data.photos[0].id
  assert.equal(attached.json().data.coverId,null,'upload leaves the current cover selected')
  assert.equal((await attach(localPhotos,real)).json().data.photos.length,1)
  assert.equal(assetPath((await libraryItem(id)).image_url),assetPath(photo.url))
  assert.equal((await selectCover(localPhotos,realId)).statusCode,200)
  assert.equal(assetPath((await libraryItem(id)).image_url),assetPath(real.url))
  const withRealCover=(await call('GET',`/api/products/library/products/${id}`)).json().data
  assert.equal(assetPath(withRealCover.catalog_cover_url),assetPath(real.url))
  assert.deepEqual(withRealCover.image_refs,[photo.ref])
  assert.equal((await selectCover(offerPhotos,realId)).statusCode,404)
  const offerAttached=await attach(offerPhotos,platformPhoto)
  assert.equal(offerAttached.statusCode,200,offerAttached.body)
  const offerPhotoId=offerAttached.json().data.photos[0].id
  assert.equal((await selectCover(offerPhotos,offerPhotoId)).statusCode,200)
  assert.equal(assetPath((await platformItem(listing)).image_url),assetPath(platformPhoto.url))
  assert.equal(assetPath((await libraryItem(listing)).image_url),assetPath(platformPhoto.url))
  const beforeLink=(await db.query('SELECT product_id,snapshot FROM integration_1688_listings WHERE id=$1',[listing])).rows[0]
  assert.equal(beforeLink.product_id,null)
  assert.deepEqual(beforeLink.snapshot.image.images,['https://cbu01.alicdn.com/img/ibank/platform.jpg'])

  const beforeTotal=(await list()).total
  const profile=await call('POST',`/api/products/catalog/listings/${listing}/profile`,{})
  assert.equal(profile.statusCode,201,profile.body)
  const profileId=profile.json().data.productId
  page=await list('?origin=platform');assert.equal(page.total,1);assert.equal(page.data[0].kind,'product');assert.equal(page.data[0].id,profileId)
  assert.equal(assetPath(page.data[0].image_url),assetPath(platformPhoto.url),'a photo saved before linking stays visible on the product')
  const linkedPhotos=`${photoBase}/product/${profileId}`
  assert.equal((await call('GET',linkedPhotos)).json().data.coverId,offerPhotoId)
  const sharedPhoto=await attach(linkedPhotos,real)
  assert.equal(sharedPhoto.statusCode,200,sharedPhoto.body)
  const sharedPhotoId=sharedPhoto.json().data.photos.find((item:any)=>item.id!==offerPhotoId).id
  const coverUpdates=await Promise.all([selectCover(linkedPhotos,sharedPhotoId),selectCover(offerPhotos,offerPhotoId)])
  assert.ok(coverUpdates.every(result=>result.statusCode===200))
  const selected=(await call('GET',linkedPhotos)).json().data
  assert.equal(selected.coverId,(await call('GET',offerPhotos)).json().data.coverId)
  assert.equal((await db.query('SELECT count(*)::int AS n FROM product_catalog_photos WHERE (product_id=$1 OR listing_id=$2) AND cover_set_at IS NOT NULL',[profileId,listing])).rows[0].n,1)
  assert.equal(assetPath((await platformItem(listing)).image_url),assetPath(selected.coverUrl))
  assert.equal((await selectCover(linkedPhotos,null)).statusCode,200)
  assert.equal((await call('GET',offerPhotos)).json().data.coverId,null)
  assert.equal((await libraryItem(profileId)).image_url,beforeLink.snapshot.image.images[0])
  const detached=await call('PATCH',localPhotos,{action:'remove',photoId:realId})
  assert.equal(detached.statusCode,200,detached.body)
  assert.equal(detached.json().data.coverId,null)
  assert.equal(assetPath((await libraryItem(id)).image_url),assetPath(photo.url))
  assert.equal((await db.query('SELECT count(*)::int AS n FROM product_library_images WHERE id=$1',[real.ref.slice(14)])).rows[0].n,1,'removing one attachment does not delete a shared image')
  assert.equal((await list()).total,beforeTotal)
  assert.equal((await list('?category='+encodeURIComponent('车用吸尘器'))).total,1,'profiling does not duplicate category counts')
  await db.query('UPDATE products SET category=NULL WHERE id=$1',[profileId])
  assert.equal((await list('?category='+encodeURIComponent('车用吸尘器'))).data[0].id,profileId,'linked products without a local category inherit the live platform category')
  await db.query("UPDATE products SET category='手动产品类目' WHERE id=$1",[profileId])
  assert.equal((await list('?category='+encodeURIComponent('手动产品类目'))).total,1)
  assert.equal((await list('?category='+encodeURIComponent('车用吸尘器'))).total,0,'a manually maintained local category takes priority')
  await db.query('UPDATE products SET category=NULL WHERE id=$1',[profileId])
  const profileData=(await call('GET',`/api/products/library/products/${profileId}`)).json().data
  assert.equal(profileData.variants[0].image_ref,'https://cbu01.alicdn.com/img/ibank/red.jpg')
  const removeBound={...input,sku:profileData.sku,name:'删除关联规格',revision:profileData.catalog_revision,images:[],variants:[],attributes:[],measurement:undefined}
  assert.equal((await call('PUT',`/api/products/library/products/${profileId}`,removeBound)).statusCode,409)
  assert.equal((await call('DELETE',`/api/products/${profileId}`)).statusCode,204)
  assert.equal((await list('?origin=platform')).data[0].kind,'listing','a removed local profile cannot hide a live platform offer')
  assert.equal((await call('POST',`/api/products/catalog/listings/${listing}/profile`,{})).json().data.productId,profileId)
  assert.equal((await list('?origin=platform')).data[0].kind,'product')
  // Shop filtering must work for raw offers and deduplicated local profiles, using only currently published links.
  const secondShop=await saveConnection(t,actor,{aliId:`library-second-${randomUUID()}`,access_token:'fixture',expires_in:36000,resource_owner:'第二店铺'})
  const foreignShop=await saveConnection(tenants[1],actor,{aliId:`library-foreign-${randomUUID()}`,access_token:'fixture',expires_in:36000,resource_owner:'其他工作区店铺'})
  let offer=760000
  const addListing=async(connection:string,status:string,productId:string|null=null,deletion='active',categoryName='第二店类目')=>(await db.query('INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot,product_id,deletion_state)VALUES($1,$2,$3,$4,$5,$6,$7,$8)RETURNING id',[t,connection,String(++offer),`目录状态测试 ${status}`,status,JSON.stringify({categoryName,referencePrice:'25'}),productId,deletion])).rows[0].id
  const secondRaw=await addListing(secondShop.id,'published')
  const sharedLink=await addListing(secondShop.id,'published',profileId)
  let firstPage=await list(`?connectionId=${shop.id}`),secondPage=await list(`?connectionId=${secondShop.id}`)
  assert.equal(firstPage.total,1);assert.equal(firstPage.data[0].id,profileId)
  assert.equal(firstPage.data[0].category,'车用吸尘器','category fallback follows the selected shop rather than another shop publication')
  assert.equal(secondPage.data.find((p:any)=>p.id===profileId).category,'第二店类目')
  assert.equal(secondPage.total,2);assert.ok(secondPage.data.some((p:any)=>p.id===secondRaw));assert.equal(secondPage.data.filter((p:any)=>p.id===profileId).length,1)
  assert.ok(secondPage.data.every((p:any)=>p.listings.some((l:any)=>l.connection_id===secondShop.id)))
  assert.ok(firstPage.shops.some((s:any)=>s.id===shop.id)&&firstPage.shops.some((s:any)=>s.id===secondShop.id),'other shop choices remain reachable')
  assert.equal((await list(`?connectionId=${shop.id}&origin=local`)).total,0)
  assert.equal((await list(`?connectionId=${secondShop.id}&category=${encodeURIComponent('第二店类目')}&search=${encodeURIComponent('目录状态测试')}&type=stock`)).total,1)
  assert.equal((await call('GET','/api/products/library?connectionId=invalid')).statusCode,400)
  const foreignPage=await list(`?connectionId=${foreignShop.id}`)
  assert.equal(foreignPage.total,0);assert.deepEqual(foreignPage.categories,[]);assert.deepEqual(foreignPage.groups,[]);assert.ok(!foreignPage.shops.some((s:any)=>s.id===foreignShop.id))
  const validTotal=(await list()).total
  const hiddenIds:string[]=[]
  for(const status of ['expired','member expired','auto expired','EXPIRED','deleted','new','auditing','untread','modified','TBD','unknown'])hiddenIds.push(await addListing(secondShop.id,status,null,'active','失效专用类目'))
  for(const state of ['unknown','deleting','deleted'])hiddenIds.push(await addListing(secondShop.id,'published',null,state,'失效专用类目'))
  assert.equal((await list()).total,validTotal,'unpublished and unconfirmed deletion states never enter the directory')
  const inactive=await call('POST','/api/products/library',{...input,sku:'LOCAL-INACTIVE',status:'inactive',images:[],variants:[],attributes:[],measurement:undefined,group:'失效专用分组',category:'失效专用类目'})
  assert.equal(inactive.statusCode,201,inactive.body);hiddenIds.push(inactive.json().data.id)
  const inactiveLinked=await call('POST','/api/products/library',{...input,sku:'LOCAL-EXPIRED',images:[],variants:[],attributes:[],measurement:undefined,group:'失效专用分组',category:'失效专用类目'})
  assert.equal(inactiveLinked.statusCode,201,inactiveLinked.body);hiddenIds.push(inactiveLinked.json().data.id)
  await addListing(secondShop.id,'expired',inactiveLinked.json().data.id)
  const cleanPage=await list();assert.equal(cleanPage.total,validTotal);assert.ok(cleanPage.data.every((p:any)=>!hiddenIds.includes(p.id)));assert.ok(!cleanPage.categories.some((c:any)=>c.name==='失效专用类目'));assert.ok(!cleanPage.groups.includes('失效专用分组'))
  assert.equal(Object.values(cleanPage.facets).reduce((sum:number,n:any)=>sum+Number(n),0),cleanPage.total)
  const uppercase=await addListing(secondShop.id,' PUBLISHED ')
  assert.ok((await list(`?connectionId=${secondShop.id}`)).data.some((p:any)=>p.id===uppercase),'platform status casing and whitespace are normalized')
  const pageOne=await list(`?connectionId=${secondShop.id}&pageSize=1`),pageTwo=await list(`?connectionId=${secondShop.id}&pageSize=1&page=2`)
  assert.equal(pageOne.total,3);assert.equal(pageTwo.total,3);assert.notEqual(pageOne.data[0].id,pageTwo.data[0].id)
  await db.query("UPDATE integration_1688_listings SET status='expired' WHERE id=$1",[listing])
  assert.equal((await list(`?connectionId=${shop.id}`)).total,0)
  assert.ok((await list(`?connectionId=${secondShop.id}`)).data.some((p:any)=>p.id===profileId),'another published shop keeps a shared product visible')
  assert.ok((await list()).data.find((p:any)=>p.id===profileId).listings.every((l:any)=>l.connection_id!==shop.id),'expired links do not appear as valid shops')
  await db.query("UPDATE integration_1688_listings SET status='expired' WHERE id=$1",[sharedLink])
  assert.ok(!(await list()).data.some((p:any)=>p.id===profileId),'a profiled product cannot reappear as local when all offers expire')
  assert.equal((await call('GET',`/api/products/library/products/${profileId}`)).statusCode,200,'filtering preserves the underlying local record')
  assert.ok((await list()).data.some((p:any)=>p.id===id),'standalone manually saved products remain visible')
  await db.query("UPDATE integration_1688_listings SET status='published' WHERE id=$1",[listing])
  assert.equal((await list(`?connectionId=${shop.id}`)).data[0].id,profileId,'republished offers return to the directory')
  const details=async(productId:string)=>(await call('GET',`/api/products/library/products/${productId}`)).json().data
  assert.equal((await details(id)).from_collection,false)
  const linkedDetails=await details(profileId)
  assert.equal(linkedDetails.system_publication,null,'sync and binding do not imply system publication')
  assert.deepEqual(new Set(linkedDetails.listings.map((l:any)=>l.connection_id)),new Set([shop.id,secondShop.id]))
  // A collected product can exist in the directory before the publish result is known.
  await db.query(`INSERT INTO collected_products(tenant_id,source,source_product_id,source_url,title,collected_by,product_id,use_default_listing_shop)
    VALUES($1,'1688','777777','https://detail.1688.com/offer/777777.html','采集测试',$2,$3,false)`,[t,actor,id])
  const publication=(await db.query(`INSERT INTO integration_1688_publish_drafts(tenant_id,connection_id,product_id,cat_id,scene,platform_schema,data_body,status)
    VALUES($1,$2,$3,'101','cbu','{}','{}','unknown') RETURNING id`,[t,shop.id,id])).rows[0].id
  const pending=await details(id)
  assert.equal(pending.from_collection,true);assert.equal(pending.system_publication,'pending')
  assert.deepEqual(pending.listings,[]);assert.deepEqual(pending.unsynced_offers,[])

  // A confirmed destination ID can be shown before sync. The collected source ID is never used in its place.
  await db.query("UPDATE integration_1688_publish_drafts SET status='published',offer_id='789012' WHERE id=$1",[publication])
  const confirmed=await details(id)
  assert.equal(confirmed.system_publication,'published')
  assert.deepEqual(confirmed.unsynced_offers.map((l:any)=>[l.connection_id,l.offer_id]),[[shop.id,'789012']])
  const offerRow=(await db.query(`INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot,product_id)
    VALUES($1,$2,'789012','目标店铺商品','published',$3,$4) RETURNING id`,[t,shop.id,JSON.stringify({attributes:[{attributeName:'材质',value:'ABS'}]}),id])).rows[0].id
  const synced=await details(id)
  assert.deepEqual(synced.unsynced_offers,[])
  assert.deepEqual(synced.listings.map((l:any)=>[l.id,l.connection_id,l.offer_id]),[[offerRow,shop.id,'789012']])
  assert.deepEqual((await call('GET',`/api/products/catalog/listings/${offerRow}`)).json().data.listing.attributes,[{name:'材质',value:'ABS'}])
  await db.query("UPDATE integration_1688_listings SET status='deleted',deletion_state='deleted' WHERE id=$1",[offerRow])
  assert.deepEqual((await details(id)).unsynced_offers,[],'deleted listings do not regain a link from a historical draft')
  assert.deepEqual(financials({salePrice:.3,costPrice:.1,taxFee:.1,otherFee:0}).profit,.1)
  assert.equal(financials({salePrice:0,costPrice:2,taxFee:0,otherFee:0}).margin,null)
  assert.equal(financials({salePrice:1,costPrice:2,taxFee:0,otherFee:0}).profit,-1)
  assert.equal(networkCalls,0)
  console.log(JSON.stringify({localSave:'ok',photos:'ok',catalogPhotoUploadAndCover:'ok',linkedCatalogueCover:'ok',skuPricing:'ok',taxProfit:'ok',missingCosts:'ok',classification:'ok',categoryFilter:'ok',platformCategoryFallback:'ok',unifiedCatalog:'ok',profileDedup:'ok',shopFilter:'ok',publishedOnly:'ok',expiredProfilesHidden:'ok',sharedShopVisibility:'ok',paginationAndFacets:'ok',skuIdentity:'ok',boundSkuProtection:'ok',atomicSave:'ok',concurrency:'ok',permissions:'ok',isolation:'ok',livePlatformCalls:0}))
}finally{
  globalThis.fetch=originalFetch;OSS.prototype.put=originalPut
  for(const t of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[t]);await db.query('DELETE FROM tenants WHERE id=$1',[t])}
  await app.close();await db.end()
}
