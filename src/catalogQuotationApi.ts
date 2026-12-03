import { request, download } from './api'
import type { QuoteHeader, QuoteInput, QuoteSelection, QuoteSource, QuoteTemplate } from '../shared/catalog-quotation'
const base='/api/catalog-quotations'
export const getQuoteTemplates=()=>request<{data:QuoteTemplate[]}>(`${base}/templates`)
export const getQuoteSources=(selections:QuoteSelection[])=>request<{data:QuoteSource[]}>(`${base}/sources`,{method:'POST',body:JSON.stringify({selections})})
export const saveQuoteTemplate=(data:{name:string;header:QuoteHeader;isDefault:boolean;revision?:number},id?:string)=>request<{data:QuoteTemplate}>(`${base}/templates${id?`/${id}`:''}`,{method:id?'PUT':'POST',body:JSON.stringify(data)})
export const deleteQuoteTemplate=(t:QuoteTemplate)=>request<void>(`${base}/templates/${t.id}?revision=${t.revision}`,{method:'DELETE'})
export const exportQuotation=(data:QuoteInput,format:'pdf'|'xlsx')=>download(`${base}/export/${format}`,`报价单.${format}`,{method:'POST',body:JSON.stringify(data)})
