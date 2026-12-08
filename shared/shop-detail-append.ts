export type DetailAppendImage={id:string;name:string;url:string;width:number;height:number;enabled:boolean}
export type ShopDetailAppend={id:string;display_name:string;status:string;enabled:boolean;revision:number;images:DetailAppendImage[]}
const marker=/<!--crm-shop-detail:start:[a-f0-9-]{36}:\d+-->[\s\S]*?<!--crm-shop-detail:end-->/gi
export const stripDetailAppend=(html:string)=>html.replace(marker,'')
const escape=(s:string)=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!))
export function detailAppendHtml(html:string,shop:ShopDetailAppend){
 const base=stripDetailAppend(html),images=shop.enabled?shop.images.filter(i=>i.enabled):[]
 if(!images.length)return base
 return base+`<!--crm-shop-detail:start:${shop.id}:${shop.revision}-->`+images.map(i=>`<p><img src="${escape(i.url)}" alt="${escape(i.name)}"></p>`).join('')+'<!--crm-shop-detail:end-->'
}
