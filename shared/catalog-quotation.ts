import { z } from 'zod'

export const quoteHeaderSchema=z.object({companyName:z.string().trim().min(1,'请填写公司名称。').max(200),contactName:z.string().trim().max(80).default(''),phone:z.string().trim().max(100).default(''),email:z.string().trim().max(200).default(''),address:z.string().trim().max(500).default(''),website:z.string().trim().max(200).default(''),logoContent:z.string().max(3_000_000).nullable().default(null)}).strict()
export type QuoteHeader=z.infer<typeof quoteHeaderSchema>
export const emptyQuoteHeader:QuoteHeader={companyName:'',contactName:'',phone:'',email:'',address:'',website:'',logoContent:null}
export type QuoteSelection={kind:'product'|'listing';id:string}
export type QuoteVariant={key:string;label:string;sku:string;price:string|null}
export type QuoteSource=QuoteSelection&{version:string;name:string;sku:string;currency:string;unit:string;price:string|null;minQuantity:string;variants:QuoteVariant[]}
const decimal=z.union([z.string(),z.number().finite()]).transform(String).refine(s=>/^\d{1,10}(?:\.\d{1,4})?$/.test(s),'请输入最多 4 位小数的非负数。')
const quantity=decimal.refine(s=>Number(s)>0&&Number(s)<=1_000_000,'数量须大于 0 且不超过 100 万。')
const price=decimal.refine(s=>Number(s)<=1_000_000_000,'单价不能超过 10 亿。')
const date=z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(s=>!Number.isNaN(Date.parse(s))&&new Date(s).toISOString().slice(0,10)===s,'日期无效。')
export const quoteInputSchema=z.object({
  header:quoteHeaderSchema,number:z.string().trim().min(1).max(80),date,validUntil:z.union([date,z.literal('')]).default(''),customer:z.string().trim().max(200).default(''),customerContact:z.string().trim().max(200).default(''),
  paymentTerms:z.string().trim().max(500).default(''),deliveryTerms:z.string().trim().max(500).default(''),notes:z.string().trim().max(3000).default(''),
  lines:z.array(z.object({kind:z.enum(['product','listing']),id:z.string().uuid(),version:z.string().regex(/^[a-f0-9]{64}$/),variantKey:z.string().max(100).nullable(),quantity,unitPrice:price}).strict()).min(1,'请至少选择一个产品。').max(200,'每张报价单最多 200 行。'),
}).strict().refine(q=>!q.validUntil||q.validUntil>=q.date,'有效期不能早于报价日期。')
export type QuoteInput=z.infer<typeof quoteInputSchema>
export type QuoteTemplate={id:string;name:string;header:QuoteHeader;is_default:boolean;revision:number}
export type QuoteLine={name:string;sku:string;specification:string;unit:string;quantity:string;unitPrice:string;amount:string}
export type Quotation=Omit<QuoteInput,'lines'>&{currency:string;lines:QuoteLine[];total:string}
const scaled=(value:string)=>{const [whole,fraction='']=value.split('.');return BigInt(whole)*10000n+BigInt(fraction.padEnd(4,'0'))}
const money=(cents:bigint)=>`${cents/100n}.${String(cents%100n).padStart(2,'0')}`
export function quotationAmounts(lines:Array<{quantity:string;unitPrice:string}>){
  const cents=lines.map(l=>(scaled(l.quantity)*scaled(l.unitPrice)+500000n)/1000000n),total=cents.reduce((a,b)=>a+b,0n)
  if(total>100_000_000_000_000n)throw new Error('报价总额不能超过一万亿元。')
  return {amounts:cents.map(money),total:money(total)}
}
