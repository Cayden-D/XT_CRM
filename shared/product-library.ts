export const catalogTypes = { stock:'本公司现货', oem:'OEM 定制', odm:'ODM 定制', reference:'同行产品', other:'其他产品' } as const
export type CatalogType = keyof typeof catalogTypes
export type FinancialInput = { salePrice: number|string|null; costPrice: number|string|null; taxFee: number|string|null; otherFee: number|string|null }
export type Financials = { sale: number|null; cost: number|null; tax: number|null; other: number|null; profit: number|null; margin: number|null }
// Decimal arithmetic in ten-thousandths, matching the existing price columns. Missing amounts stay unknown.
const units = (value:number|string|null|undefined) => {
  if (value == null || value === '') return null
  const match=/^(\d+)(?:\.(\d{1,4}))?$/.exec(String(value))
  if (!match) return null
  const n=Number(match[1])*10_000+Number((match[2]??'').padEnd(4,'0'))
  return Number.isSafeInteger(n)?n:null
}
export function financials(input:FinancialInput):Financials {
  const [s,c,t,o]=[input.salePrice,input.costPrice,input.taxFee,input.otherFee].map(units)
  const profit=s==null||c==null||t==null||o==null?null:s-c-t-o
  return {sale:s==null?null:s/10_000,cost:c==null?null:c/10_000,tax:t==null?null:t/10_000,other:o==null?null:o/10_000,profit:profit==null?null:profit/10_000,margin:profit==null||!s?null:Math.round(profit/s*10_000)/100}
}
export type PriceRange = { min:number|null;max:number|null }
export function financialSummary(rows:Financials[]) {
  const range=(key:keyof Financials):PriceRange=>{const values=rows.map(r=>r[key]).filter((v):v is number=>v!=null);return {min:values.length?Math.min(...values):null,max:values.length?Math.max(...values):null}}
  return {sale:range('sale'),cost:range('cost'),tax:range('tax'),profit:range('profit'),margin:range('margin'),incomplete:rows.filter(r=>r.profit==null).length,total:rows.length}
}
export type FinancialSummary=ReturnType<typeof financialSummary>
