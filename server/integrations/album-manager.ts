import sharp from 'sharp'
import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { callProductApi, IntegrationError, isPhotoUploadRejection, uploadPhoto } from './1688.js'
import { saveChosenAlbum, withAlbumLock, type AlbumContext } from './image-album.js'

type Json=Record<string,any>
const managerLock=<T>(shop:string,action:(client:PoolClient)=>Promise<T>)=>withAlbumLock(shop,action,false)
export type AlbumType='CUSTOM'|'MY'|'OFF'|'AUDITING'|'NOPASS'
export const albumId=(value:unknown)=>typeof value==='string'&&/^\d{1,20}$/.test(value)?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?String(value):null
const number=(value:unknown)=>((typeof value==='number')||(typeof value==='string'&&/^\d+$/.test(value)))&&Number.isSafeInteger(Number(value))&&Number(value)>=0?Number(value):null
const bytes=(value:unknown)=>typeof value==='string'&&/^\d+$/.test(value)?value:typeof value==='number'&&Number.isSafeInteger(value)&&value>=0?String(value):null
export function photoUrl(value:unknown){
  if(typeof value!=='string')return null
  try{const u=new URL(value.startsWith('img/')?`https://cbu01.alicdn.com/${value}`:value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&(/^cbu\d+\.alicdn\.com$/.test(u.hostname)||u.hostname==='img.alicdn.com')?u.href:null}catch{return null}
}
async function call(ctx:AlbumContext,shop:string,method:string,input:Json={}){
  const response=await callProductApi(shop,ctx.tenantId,ctx.actorId,`alibaba.photobank.${method}`,{webSite:'1688',...input},ctx.requestId)
  const data=response.result&&typeof response.result==='object'&&!Array.isArray(response.result)?response.result as Json:response
  for(const row of [response,data]){
    const code=row.errCode??row.errorCode??row.error_code
    if(code!=null&&!['','0','success','SUCCESS'].includes(String(code)))throw new IntegrationError('ALBUM_API_ERROR','店铺相册接口未成功，请检查店铺授权、相册接口权限或稍后重试。',502)
  }
  return data
}
const audit=(ctx:AlbumContext,action:string,shop:string,data:Json)=>db.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,$3,'1688_connection',$4,$5,$6)",[ctx.tenantId,ctx.actorId,action,shop,JSON.stringify(data),ctx.requestId])
export async function listAlbums(ctx:AlbumContext,shop:string,type:AlbumType){
  const data=await call(ctx,shop,'album.getList',{albumType:type})
  if(!Array.isArray(data.albumInfos))throw new IntegrationError('ALBUM_RESPONSE_INVALID','平台未返回有效的相册列表，请稍后重试。',502)
  return data.albumInfos.map((a:Json)=>{
    const id=albumId(a.albumID??a.id)
    if(id==null)throw new IntegrationError('ALBUM_RESPONSE_INVALID','平台返回的相册编号无法识别。',502)
    return {id,name:String(a.name??'未命名相册').slice(0,300),photoCount:number(a.photoCount??a.imageCount),type}
  })
}
async function requireAlbum(ctx:AlbumContext,shop:string,id:string,type:AlbumType='CUSTOM'){
  const found=(await listAlbums(ctx,shop,type)).find((a:{id:string})=>a.id===id)
  if(!found)throw new IntegrationError('ALBUM_NOT_FOUND','该相册不属于当前店铺或已经变化，请刷新后重试。',404)
  return found
}
export async function albumOverview(ctx:AlbumContext,shop:string,type:AlbumType){
  // Metadata and capacity are read independently: losing capacity permission must not hide the albums.
  const albums=await listAlbums(ctx,shop,type)
  let capacity:null|{used:string|null;total:string|null;full:boolean|null}=null,capacityError:string|null=null
  try{
    const data=await call(ctx,shop,'album.getProfile'),base=bytes(data.defaultSpace),extra=bytes(data.externalSpace)
    capacity={used:bytes(data.usedSpace),total:base!=null&&extra!=null?String(BigInt(base)+BigInt(extra)):null,full:data.full===true||data.full==='true'?true:data.full===false||data.full==='false'?false:null}
  }catch{capacityError='暂时无法读取相册容量，可刷新重试。'}
  const setting=(await db.query('SELECT album_id FROM integration_1688_album_settings WHERE connection_id=$1 AND tenant_id=$2',[shop,ctx.tenantId])).rows[0]
  return {albums,capacity,capacityError,defaultAlbumId:setting?.album_id??null}
}
export async function albumPhotos(ctx:AlbumContext,shop:string,id:string,page:number,pageSize:number){
  const data=await call(ctx,shop,'photo.getList',{albumID:id,pageNo:page,pageSize})
  if(!Array.isArray(data.photoInfos))throw new IntegrationError('ALBUM_RESPONSE_INVALID','平台未返回有效的图片列表，请稍后重试。',502)
  const photos=data.photoInfos.map((p:Json)=>{
    const photoId=albumId(p.id??p.photoID),owner=p.albumID==null?id:albumId(p.albumID)
    if(photoId==null||owner!==id)throw new IntegrationError('ALBUM_RESPONSE_INVALID','图片所属相册或编号不一致，请刷新核对。',502)
    return {id:photoId,albumId:id,name:String(p.name??photoId).slice(0,300),url:photoUrl(p.url),width:number(p.width),height:number(p.height)}
  })
  const count=number(data.count),total=count!=null&&count>=(page-1)*pageSize+photos.length?count:null
  return {photos,total,page,pageSize,hasMore:total==null?photos.length===pageSize:page*pageSize<total}
}
export async function createAlbum(ctx:AlbumContext,shop:string,name:string,description:string){
  return managerLock(shop,async()=>{
    if((await listAlbums(ctx,shop,'CUSTOM')).some((a:{name:string})=>a.name===name))throw new IntegrationError('ALBUM_NAME_EXISTS','当前店铺已存在同名相册，请刷新列表选用。',409)
    try{
      const data=await call(ctx,shop,'album.add',{name,description,authority:0}),id=albumId(data.albumID)
      if(id==null)throw new IntegrationError('ALBUM_CREATE_UNKNOWN','平台未确认新建相册结果，请先刷新列表核对，不要立即重复新建。',502)
      await audit(ctx,'album.manager.create',shop,{albumId:id,name})
      return {id,name}
    }catch(e){if(!(e instanceof IntegrationError)||['NETWORK_ERROR','INVALID_RESPONSE'].includes(e.code))throw new IntegrationError('ALBUM_CREATE_UNKNOWN','新建结果未确认，请先刷新相册列表核对，不要立即重复新建。',502);throw e}
  })
}
export async function setDefaultAlbum(ctx:AlbumContext,shop:string,id:string){
  await managerLock(shop,async client=>{
    await requireAlbum(ctx,shop,id)
    await saveChosenAlbum(client,ctx,shop,id)
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'album.manager.default','1688_connection',$3,$4,$5)",[ctx.tenantId,ctx.actorId,shop,JSON.stringify({albumId:id}),ctx.requestId])
  })
}
export async function deleteAlbum(ctx:AlbumContext,shop:string,id:string){
  await managerLock(shop,async client=>{
    await requireAlbum(ctx,shop,id)
    const current=(await client.query('SELECT album_id FROM integration_1688_album_settings WHERE connection_id=$1 AND tenant_id=$2',[shop,ctx.tenantId])).rows[0]
    if(current?.album_id===id)throw new IntegrationError('ALBUM_IN_USE','这是当前默认上传相册，请先切换默认相册。',409)
    const pending=(await client.query("SELECT 1 FROM image_assets WHERE photo_connection_id=$1 AND tenant_id=$2 AND photo_album_id=$3 AND photo_status IN ('uploading','unknown') LIMIT 1",[shop,ctx.tenantId,id])).rows.length
    if(pending)throw new IntegrationError('ALBUM_IN_USE','这个相册仍有上传中或结果未确认的任务，请先核对。',409)
    const photos=await albumPhotos(ctx,shop,id,1,1)
    if(photos.photos.length||photos.total!==0)throw new IntegrationError('ALBUM_NOT_EMPTY','只能删除已确认没有图片的自定义相册，请先整理图片。',409)
    const data=await call(ctx,shop,'album.delete',{albumID:id}).catch(e=>{if(!(e instanceof IntegrationError)||['NETWORK_ERROR','INVALID_RESPONSE'].includes(e.code))throw new IntegrationError('ALBUM_DELETE_UNKNOWN','删除结果未确认，请刷新相册列表核对。',502);throw e})
    if(data.isSuccess!==true)throw new IntegrationError('ALBUM_DELETE_UNKNOWN','平台未确认删除成功，请刷新相册列表核对。',502)
    await audit(ctx,'album.manager.delete',shop,{albumId:id})
  })
}
export async function deletePhoto(ctx:AlbumContext,shop:string,id:string,photoId:string,page:number,pageSize:number){
  const current=await albumPhotos(ctx,shop,id,page,pageSize)
  if(!current.photos.some((p:{id:string})=>p.id===photoId))throw new IntegrationError('PHOTO_CHANGED','这张图片不在当前店铺相册页，请刷新后重新选择。',409)
  const data=await call(ctx,shop,'photo.delete',{photoID:photoId}).catch(e=>{if(!(e instanceof IntegrationError)||['NETWORK_ERROR','INVALID_RESPONSE'].includes(e.code))throw new IntegrationError('PHOTO_DELETE_UNKNOWN','删除结果未确认，请刷新图片列表核对。',502);throw e})
  if(data.isSuccess!==true)throw new IntegrationError('PHOTO_DELETE_UNKNOWN','平台未确认删除成功，请刷新图片列表核对。',502)
  await audit(ctx,'album.manager.photo.delete',shop,{albumId:id,photoId})
}
export async function uploadAlbumPhoto(ctx:AlbumContext,shop:string,id:string,name:string,content:string,type:AlbumType){
  if(!['CUSTOM','MY'].includes(type))throw new IntegrationError('ALBUM_READ_ONLY','该类型相册仅支持浏览，请选择自定义或系统相册上传。',409)
  const source=Buffer.from(content,'base64')
  if(!source.length||source.length>8*1024*1024)throw new IntegrationError('IMAGE_SIZE','单张图片不能超过 8MB。',400)
  let image:Buffer|undefined
  try{
    const original=sharp(source,{limitInputPixels:50_000_000,failOn:'error'}),meta=await original.metadata()
    if(!['jpeg','png','webp'].includes(meta.format??''))throw new Error('format')
    for(const quality of [90,80,70,60]){
      const result=await sharp(source,{limitInputPixels:50_000_000,failOn:'error'}).rotate().resize({width:4096,height:4096,fit:'inside',withoutEnlargement:true}).flatten({background:'#ffffff'}).jpeg({quality,mozjpeg:true}).toBuffer()
      if(result.length<=2*1024*1024){image=result;break}
    }
  }catch{throw new IntegrationError('INVALID_IMAGE','图片无法解码，请上传有效的 JPG、PNG 或 WebP 图片。',400)}
  if(!image)throw new IntegrationError('IMAGE_SIZE','图片无法压缩到店铺相册大小限制以内。',400)
  return managerLock(shop,async()=>{
    await requireAlbum(ctx,shop,id,type)
    let result:any
    try{result=await uploadPhoto(shop,ctx.tenantId,ctx.actorId,id,name,image!,'image/jpeg',ctx.requestId)}catch(e){
      if(isPhotoUploadRejection(e))throw e
      throw new IntegrationError('PHOTO_UPLOAD_UNKNOWN','上传结果尚未确认，请先刷新相册核对；本次不会自动重复上传。',502)
    }
    const photoId=albumId(result?.id??result?.photoID),url=photoUrl(result?.url)
    if(!url)throw new IntegrationError('PHOTO_UPLOAD_UNKNOWN','平台未返回有效图片地址，请先刷新相册核对。',502)
    await audit(ctx,'album.manager.photo.upload',shop,{albumId:id,photoId,name})
    return {id:photoId,url,name}
  })
}
