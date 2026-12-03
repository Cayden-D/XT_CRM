import { request, type ProductPrice } from './api'
import type { CatalogType, Financials, FinancialSummary } from '../shared/product-library'
import type { Measurement } from '../shared/product-attributes'
import type { AttributeInput, AttributeRow } from './productAttributesApi'

export type LibraryListing={id:string;offer_id:string;shop:string|null;status:string}
export type LibraryItem={id:string;kind:'product'|'listing';name:string;sku:string;catalog_type:CatalogType;catalog_group:string|null;category:string|null;supplier_name:string|null;currency:string;status:string;image_url:string|null;updated_at:string;listings:LibraryListing[];sku_count:number;summary:FinancialSummary}
export type LibraryVariant={id:string;label:string;attributes:Record<string,string>;image_ref:string|null;image_url:string|null;unit_price:string;stock:string|null;cost_price:string|null;tax_fee:string|null;other_fee:string|null;financials:Financials}
export type LibraryProduct={id:string;sku:string;name:string;category:string|null;description:string|null;status:'active'|'draft'|'inactive';base_currency:string;catalog_type:CatalogType;catalog_group:string|null;supplier_name:string|null;reference_url:string|null;catalog_revision:number;base_price:string;cost_price:string|null;tax_fee:string|null;other_fee:string|null;prices:ProductPrice[];image_previews?:Record<string,string|null>;image_refs:string[];detail_image_refs:string[];images:string[];detail_images:string[];variants:LibraryVariant[];measurement:Measurement|null;attributes:AttributeRow[];listings:LibraryListing[];financials:Financials}
export type LibraryVariantInput={id?:string;label:string;attributes:Record<string,string>;image:string|null;salePrice:number;stock:number|null;costPrice:number|null;taxFee:number|null;otherFee:number|null}
export type LibraryTier={minQuantity:number;unitPrice:number;customerLevel?:'A'|'B'|'C'|'D'|null;validFrom?:string|null;validUntil?:string|null}
export type LibraryInput={revision?:number;sku:string;name:string;type:CatalogType;group:string|null;category:string|null;supplierName:string|null;referenceUrl:string|null;description:string|null;status:'active'|'draft'|'inactive';images:string[];detailImages:string[];salePrice:number;costPrice:number|null;taxFee:number|null;otherFee:number|null;variants:LibraryVariantInput[];prices?:LibraryTier[];attributes:AttributeInput[];measurement?:Measurement&{revision:number}}
export type LibraryQuery={search?:string;type?:CatalogType;group?:string;category?:string;origin?:'all'|'local'|'platform';sort?:'recent'|'price_asc'|'price_desc'|'name';page:number;pageSize:number}
export type LibraryPage={data:LibraryItem[];total:number;page:number;pageSize:number;groups:string[];categories:{name:string;count:number}[];facets:Record<CatalogType,number>}
export const getLibrary=(params:LibraryQuery)=>{const q=new URLSearchParams();Object.entries(params).forEach(([k,v])=>{if(v!==undefined&&v!=='')q.set(k,String(v))});return request<LibraryPage>(`/api/products/library?${q}`)}
export const getLibraryProduct=(id:string)=>request<{data:LibraryProduct}>(`/api/products/library/products/${id}`)
export const saveLibraryProduct=(data:LibraryInput,id?:string)=>request<{data:LibraryProduct}>(id?`/api/products/library/products/${id}`:'/api/products/library',{method:id?'PUT':'POST',body:JSON.stringify(data)})
export const uploadLibraryImage=(content:string)=>request<{data:{ref:string;url:string;width:number;height:number}}>('/api/products/library/images',{method:'POST',body:JSON.stringify({content})})
