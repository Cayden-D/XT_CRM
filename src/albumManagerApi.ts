import { request } from './api'
export type AlbumType='CUSTOM'|'MY'|'OFF'|'AUDITING'|'NOPASS'
export type ShopAlbum={id:string;name:string;photoCount:number|null;type:AlbumType}
export type ShopPhoto={id:string;albumId:string;name:string;url:string|null;width:number|null;height:number|null}
export type AlbumOverview={albums:ShopAlbum[];capacity:{used:string|null;total:string|null;full:boolean|null}|null;capacityError:string|null;defaultAlbumId:string|null}
export type PhotoPage={photos:ShopPhoto[];total:number|null;page:number;pageSize:number;hasMore:boolean}
const base=(shop:string)=>`/api/integrations/1688/connections/${shop}/album-manager`
const json=(method:string,body:object)=>({method,body:JSON.stringify(body)})
export const getShopAlbums=(shop:string,type:AlbumType)=>request<{data:AlbumOverview}>(`${base(shop)}?type=${type}`)
export const getAlbumPhotos=(shop:string,album:string,page:number,pageSize:number)=>request<{data:PhotoPage}>(`${base(shop)}/${album}/photos?page=${page}&pageSize=${pageSize}`)
export const createShopAlbum=(shop:string,name:string,description:string)=>request<{data:{id:string;name:string}}>(base(shop),json('POST',{name,description,confirmed:true}))
export const setDefaultShopAlbum=(shop:string,albumId:string)=>request(`${base(shop)}/default`,json('PUT',{albumId,confirmed:true}))
export const deleteShopAlbum=(shop:string,album:string)=>request(`${base(shop)}/${album}`,json('DELETE',{confirmed:true}))
export const deleteShopAlbumPhoto=(shop:string,album:string,photo:string,page:number,pageSize:number)=>request(`${base(shop)}/${album}/photos/${photo}`,json('DELETE',{confirmed:true,page,pageSize}))
export const uploadShopAlbumPhoto=(shop:string,album:string,name:string,content:string,type:AlbumType)=>request<{data:{id:string|null;url:string;name:string}}>(`${base(shop)}/${album}/photos`,json('POST',{name,content,type,confirmed:true}))
