import { request } from './api'
export type PurchaseScope={kind:'customer'|'product'|'listing';id:string}
export type PurchaseStatus='paid'|'all'|'unpaid'|'closed'|'refunded'
export type PurchaseFilters={status:PurchaseStatus;search:string;from:string;to:string;page:number;pageSize:number}
export type PurchaseRow={connection_id:string;shop:string;offer_id?:string;name:string|null;skus?:string[];product_id?:string|null;product_name?:string|null;listing_id?:string|null;binding_source?:'platform'|'manual'|'conflict'|'none'|'hidden';binding_revision?:number;buyer_id?:string;order_count:number;quantity:number|null;amount:number|null;first_order_at:string;last_order_at:string;refunded_orders:number;product_count?:number}
export type OrderRow=PurchaseRow&{order_uuid:string;order_id:string;status:string;placed_at:string;paid_at:string|null;order_refund_amount:number;items:{offer_id:string;name:string|null;sku:string|null;quantity:number|null;amount:number|null}[]}
export type PurchasePage<T=PurchaseRow>={data:T[];total:number;page:number;pageSize:number;summary:{order_count:number;quantity:number|null;amount:number|null;refunded_orders:number;customers:number;products:number};gaps:{unidentified_items:number;unlinked_orders:number};shops:{id:string;display_name:string;status:string;orders_synced_from:string|null;orders_synced_until:string|null;history_days:number}[]}
export const purchasePath=(scope:PurchaseScope)=>`/api/customer-products/${scope.kind==='customer'?'customers':scope.kind==='product'?'products':'listings'}/${scope.id}/${scope.kind==='customer'?'products':'customers'}`
export function purchaseQuery(q:PurchaseFilters){const p=new URLSearchParams();for(const [key,value] of Object.entries(q))if(value!=='')p.set(key,String(value));return p.toString()}
export const getPurchasePage=<T=PurchaseRow>(path:string,q:PurchaseFilters,signal:AbortSignal)=>request<PurchasePage<T>>(`${path}?${purchaseQuery(q)}`,{signal})
export type ProductOption={id:string;sku:string;name:string;catalog_type:string}
export const bindingOptions=(search:string,signal:AbortSignal)=>request<{data:ProductOption[]}>(`/api/customer-products/catalog-options?${new URLSearchParams({search})}`,{signal})
export const savePurchaseBinding=(row:PurchaseRow,productId:string|null)=>request(`/api/customer-products/bindings/${row.connection_id}/${row.offer_id}`,{method:'PUT',body:JSON.stringify({productId,revision:row.binding_revision??0,confirmed:true})})
