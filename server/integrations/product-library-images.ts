import { db } from '../db.js'
import { imageUrl } from './image-workshop.js'

type Json=Record<string,any>
export const imageId=/^library-image:([a-f0-9-]{36})$/

/** Stable references live in the database; each catalogue read refreshes private image URLs. */
export async function imageMap(refs:unknown[],t:string){
  const keys=[...new Set(refs.flatMap(r=>typeof r==='string'&&imageId.test(r)?[r.slice(14)]:[]))]
  const rows=keys.length?(await db.query('SELECT id,oss_key FROM product_library_images WHERE tenant_id=$1 AND id=ANY($2::uuid[])',[t,keys])).rows:[]
  return new Map(await Promise.all(rows.map(async r=>[`library-image:${r.id}`,await imageUrl(r.oss_key,t).catch(()=>null)] as const)))
}
export const displayImage=(ref:string,map:Map<string,string|null>)=>imageId.test(ref)?map.get(ref)??null:ref.startsWith('img/')?`https://cbu01.alicdn.com/${ref}`:ref
export async function resolveLibraryImages(rows:Json[],t:string):Promise<Json[]>{
  const map=await imageMap(rows.flatMap(p=>[...(p.images??[]),...(p.detail_images??[])]),t)
  return rows.map(p=>({...p,images:(p.images??[]).map((r:string)=>displayImage(r,map)).filter(Boolean),detail_images:(p.detail_images??[]).map((r:string)=>displayImage(r,map)).filter(Boolean)}))
}
