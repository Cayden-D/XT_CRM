import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
process.env.ALI1688_APP_KEY='album-manager-app';process.env.ALI1688_APP_SECRET='album-manager-secret';process.env.ALI1688_REDIRECT_URI='https://fixture.local/oauth'
process.env.ALI1688_TOKEN_ENCRYPTION_KEY='34'.repeat(32)
const [{buildApp},{db},integration,{ensureAlbum}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/integrations/image-album.js')])
const app=await buildApp(),originalFetch=globalThis.fetch,tenants:string[]=[],calls:{api:string;token:string}[]=[]
const large='9007199254740993000',photoId='9007199254740993123'
const albums=new Map<string,{albumID:string;name:string}[]>(),photos=new Map<string,any[]>()
let profileFails=false,deleteConfirmed=true,uploadUnknown=false,createUnknown=false,noCount=false,invalidCount=false,nextId=500,uploadCount=0,deleteCount=0,uploaded:Buffer|undefined
const response=(data:unknown)=>new Response(JSON.stringify(data),{status:200})
globalThis.fetch=async(input,init)=>{
 const url=String(input);assert.ok(url.startsWith('https://gw.open.1688.com/openapi/'));assert.equal(init?.method,'POST');assert.equal(init?.redirect,'error')
 const form=init?.body as URLSearchParams|FormData,token=String(form.get('access_token')),api=url.split('/').at(-2)!
 const flat=Object.fromEntries([...form.entries()].filter(([k])=>k!=='imageBytes').map(([k,v])=>[k,String(v)]))
 assert.equal(flat._aop_signature,integration.signApi(url.split('/openapi/')[1],flat,'album-manager-secret'))
 assert.equal(flat.webSite,'1688');calls.push({api,token})
 const list=albums.get(token)??[]
 if(api==='alibaba.photobank.album.getList')return response({albumInfos:flat.albumType==='MY'?[{albumID:'0',name:'系统相册'}]:list,errorCode:'0'})
 if(api==='alibaba.photobank.album.getProfile')return profileFails?response({errorCode:'NO_PROFILE_PERMISSION'}):response({result:{usedSpace:'1024',defaultSpace:'2048',externalSpace:'1024',full:false}})
 if(api==='alibaba.photobank.photo.getList'){
  assert.ok(Number(flat.pageSize)<=20);assert.equal(typeof flat.albumID,'string')
  const items=photos.get(`${token}:${flat.albumID}`)??[],page=Number(flat.pageNo),size=Number(flat.pageSize)
  return response({result:{photoInfos:items.slice((page-1)*size,page*size),...(noCount?{}:{count:invalidCount?false:items.length})}})
 }
 if(api==='alibaba.photobank.album.add'){
  const id=String(nextId++);assert.equal(flat.authority,'0');list.push({albumID:id,name:flat.name});albums.set(token,list)
  if(createUnknown){createUnknown=false;throw new TypeError('fixture create timeout')}
  return response({result:{albumID:id,errCode:'0'}})
 }
 if(api==='alibaba.photobank.album.delete'){
  deleteCount++;if(deleteConfirmed)albums.set(token,list.filter(a=>a.albumID!==flat.albumID))
  return response({isSuccess:deleteConfirmed})
 }
 if(api==='alibaba.photobank.photo.delete'){
  deleteCount++;if(deleteConfirmed)for(const [key,items] of photos)if(key.startsWith(`${token}:`))photos.set(key,items.filter(p=>p.id!==flat.photoID))
  return response({result:{isSuccess:deleteConfirmed}})
 }
 if(api==='alibaba.photobank.photo.add'){
  uploadCount++;assert.ok(form instanceof FormData)
  uploaded=Buffer.from(await (form.get('imageBytes') as Blob).arrayBuffer());const meta=await sharp(uploaded).metadata()
  assert.equal(meta.format,'jpeg');assert.equal(meta.hasAlpha,false);assert.ok(uploaded.length<=2*1024*1024)
  const photo={id:String(nextId++),albumID:flat.albumID,url:'img/ibank/fixture-upload.jpg',name:flat.name}
  photos.set(`${token}:${flat.albumID}`,[...(photos.get(`${token}:${flat.albumID}`)??[]),photo])
  if(uploadUnknown){uploadUnknown=false;throw new TypeError('fixture upload timeout after acceptance')}
  return response({image:photo})
 }
 throw new Error(`Unmocked API ${api}`)
}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['album fixture',`albums-${randomUUID()}`])).rows[0].id)
 const tenant=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'相册测试','active')RETURNING id",[tenant,`${randomUUID()}@fixture.local`])).rows[0].id
 const shop=await integration.saveConnection(tenant,actor,{aliId:'801',access_token:'album-token-one',expires_in:36000})
 const other=await integration.saveConnection(tenant,actor,{aliId:'802',access_token:'album-token-two',expires_in:36000})
 albums.set('album-token-one',[{albumID:large,name:'销途 AI 生图'},{albumID:'200',name:'空相册'}]);albums.set('album-token-two',[{albumID:'300',name:'另一店铺'}])
 photos.set(`album-token-one:${large}`,Array.from({length:21},(_,i)=>({id:i===0?photoId:String(100+i),albumID:large,name:`商品图片 ${i}`,url:i===1?'https://evil.invalid/unsafe.jpg':`img/ibank/${i}.jpg`})))
 const auth=(permissions=['*'],tenantId=tenant)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'fixture',roles:[],permissions})}`})
 const base=`/api/integrations/1688/connections/${shop.id}/album-manager`
 const api=(method:'GET'|'POST'|'PUT'|'DELETE',path='',payload?:object,headers=auth())=>app.inject({method,url:base+path,headers,...(payload?{payload}:{})})
 assert.equal((await api('GET','',undefined,auth(['collection:read']))).statusCode,403)
 let before=calls.length
 assert.equal((await api('GET','',undefined,auth(['*'],tenants[1]))).statusCode,404);assert.equal(calls.length,before)
 const overview=await api('GET');assert.equal(overview.statusCode,200,overview.body);assert.equal(overview.json().data.albums[0].id,large);assert.equal(overview.json().data.capacity.total,'3072')
 profileFails=true;const partial=await api('GET');assert.equal(partial.statusCode,200);assert.equal(partial.json().data.albums.length,2);assert.ok(partial.json().data.capacityError);profileFails=false
 const first=(await api('GET',`/${large}/photos?page=1&pageSize=20`)).json().data
 assert.equal(first.photos[0].id,photoId);assert.match(first.photos[0].url,/^https:\/\/cbu01.alicdn.com\//);assert.equal(first.photos[1].url,null);assert.equal(first.total,21);assert.equal(first.hasMore,true)
 assert.equal((await api('GET',`/${large}/photos?page=2&pageSize=20`)).json().data.photos.length,1)
 assert.equal((await api('GET',`/${large}/photos?pageSize=21`)).statusCode,400)
 before=calls.length
 assert.equal((await api('POST','',{name:'越权',confirmed:true},auth(['integration:read']))).statusCode,403);assert.equal(calls.length,before)
 assert.equal((await api('POST','',{name:'需要确认'})).statusCode,400)
 const made=await api('POST','',{name:'新品图片',description:'产品参考',confirmed:true});assert.equal(made.statusCode,201,made.body)
 assert.equal((await api('POST','',{name:'新品图片',confirmed:true})).statusCode,409)
 createUnknown=true;const uncertainCreate=await api('POST','',{name:'结果待核对',confirmed:true});assert.equal(uncertainCreate.json().error,'ALBUM_CREATE_UNKNOWN')
 assert.equal((await api('POST','',{name:'结果待核对',confirmed:true})).statusCode,409,'a timed-out creation cannot be repeated blindly under the same name')
 assert.equal((await api('PUT','/default',{albumId:large,confirmed:true},auth(['integration:publish']))).statusCode,403)
 assert.equal((await api('PUT','/default',{albumId:'300',confirmed:true})).statusCode,404,'another shop album cannot become the default')
 assert.equal((await api('PUT','/default',{albumId:large,confirmed:true})).statusCode,200)
 assert.equal(await ensureAlbum({tenantId:tenant,actorId:actor,requestId:'fixture'},shop.id),large,'existing automatic uploads use the chosen album')
 assert.equal((await api('DELETE',`/${large}`,{confirmed:true})).json().error,'ALBUM_IN_USE')
 const pending=(await db.query("INSERT INTO image_assets(tenant_id,operation,provider,status,photo_status,photo_connection_id,photo_album_id)VALUES($1,'upload','local','completed','unknown',$2,'200')RETURNING id",[tenant,shop.id])).rows[0].id
 assert.equal((await api('DELETE','/200',{confirmed:true})).statusCode,409)
 await db.query('DELETE FROM image_assets WHERE id=$1',[pending])
 noCount=true;assert.equal((await api('DELETE','/200',{confirmed:true})).json().error,'ALBUM_NOT_EMPTY');noCount=false
 invalidCount=true;assert.equal((await api('DELETE','/200',{confirmed:true})).json().error,'ALBUM_NOT_EMPTY','a malformed count must not be treated as proof that an album is empty');invalidCount=false
 const currentDeletes=deleteCount
 assert.equal((await api('DELETE',`/${large}/photos/999999`,{page:1,pageSize:20,confirmed:true})).statusCode,409);assert.equal(deleteCount,currentDeletes)
 deleteConfirmed=false;assert.equal((await api('DELETE',`/${large}/photos/${photoId}`,{page:1,pageSize:20,confirmed:true})).statusCode,502)
 assert.ok(photos.get(`album-token-one:${large}`)!.some(p=>p.id===photoId));deleteConfirmed=true
 assert.equal((await api('DELETE',`/${large}/photos/${photoId}`,{page:1,pageSize:20,confirmed:true})).statusCode,204)
 const png=(await sharp({create:{width:100,height:80,channels:4,background:{r:255,g:0,b:0,alpha:0}}}).png().toBuffer()).toString('base64')
 assert.equal((await api('POST','/200/photos',{name:'小图标',content:png,type:'CUSTOM',confirmed:true})).statusCode,201,'small valid pictures and transparent PNGs are normalized for the album')
 assert.equal((await api('DELETE','/200',{confirmed:true})).json().error,'ALBUM_NOT_EMPTY')
 const beforeUpload=uploadCount;uploadUnknown=true
 const unknown=await api('POST','/200/photos',{name:'超时图',content:png,type:'CUSTOM',confirmed:true})
 assert.equal(unknown.statusCode,502);assert.equal(unknown.json().error,'PHOTO_UPLOAD_UNKNOWN');assert.equal(uploadCount,beforeUpload+1)
 assert.equal((await api('POST','/200/photos',{name:'坏图',content:Buffer.from('invalid image').toString('base64'),confirmed:true})).statusCode,400)
 const empty=await api('POST','',{name:'可删除空册',confirmed:true}),emptyId=empty.json().data.id
 assert.equal((await api('DELETE',`/${emptyId}`,{confirmed:true})).statusCode,204)
 const lock=await db.connect()
 try{await lock.query('BEGIN');await lock.query('SELECT pg_advisory_xact_lock(hashtext($1))',[`photobank-album:${shop.id}`]);assert.equal((await api('POST','',{name:'并发操作',confirmed:true})).json().error,'ALBUM_BUSY')}finally{await lock.query('ROLLBACK');lock.release()}
 const logs=(await db.query('SELECT action,after_data FROM audit_logs WHERE tenant_id=$1',[tenant])).rows
 assert.ok(logs.some(l=>l.action==='album.manager.default'));assert.ok(logs.some(l=>l.action==='album.manager.photo.upload'));assert.ok(!JSON.stringify(logs).includes('album-token-one'))
 console.log(JSON.stringify({albumBrowse:'ok',capacity:'ok',partialRead:'ok',photoPaging:'ok',largeIdentifiers:'ok',safePhotoUrls:'ok',create:'ok',defaultForAutoUploads:'ok',emptyAlbumProtection:'ok',photoDeleteMembership:'ok',strictDeleteConfirmation:'ok',uploadNormalization:'ok',unknownUploadNoRetry:'ok',unknownCreateGuard:'ok',concurrentWrites:'ok',permissions:'ok',isolation:'ok',audit:'ok',livePlatformCalls:0}))
}finally{globalThis.fetch=originalFetch;for(const tenant of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[tenant]);await db.query('DELETE FROM tenants WHERE id=$1',[tenant])}await app.close();await db.end()}
