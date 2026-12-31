type Json=Record<string,any>
export const categoryFields=(schema:Json):Json[]=>Array.isArray(schema.data?.catProp?.fields?.dataSource)?schema.data.catProp.fields.dataSource:[]
const key=(v:unknown)=>String(v??'').trim().toLocaleLowerCase().replace(/[\s/／_-]+/g,'')
export const isBrandAttribute=(field:Json):boolean=>['品牌','商品品牌','产品品牌','brand','pbrand'].includes(key(field.label||field.name))
export const isEmptyBrandValue=(field:Json,value:unknown):boolean=>isBrandAttribute(field)&&value!=null&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length===0
export const categoryEmpty=(v:unknown,field?:Json):boolean=>v==null||(typeof v==='string'&&!v.trim())||(Array.isArray(v)&&!v.length)||(typeof v==='object'&&!Array.isArray(v)&&(v as Json).value==null&&!(field&&isEmptyBrandValue(field,v)))
export const numericAttribute=(f:Json)=>['number','cbunumber'].includes(f.uiType)||['number','integer'].includes(f.type??f.fieldType)
/** Validate against current rules and resolve choices by text when a platform value ID changed. */
export function categoryValue(field:Json,input:unknown):{value?:unknown;error?:string}{
 if(isEmptyBrandValue(field,input))return {value:input}
 if(categoryEmpty(input))return {}
 const options:Json[]=Array.isArray(field.dataSource)?field.dataSource.filter((o:Json)=>o&&o.disabled!==true&&o.visible!==false):[]
 const multiple=field.uiType==='checkbox',select=options.length>0||['select','checkbox','cbuselect'].includes(field.uiType)
 if(select){
  const one=(v:any)=>{
   const text=typeof v==='object'?String(v?.text??'').trim():String(v??'').trim()
   const id=typeof v==='object'?v?.value:v
   const exact=options.filter(o=>String(o.value)===String(id)&&(!text||key(o.text)===key(text)))
   const byText=options.filter(o=>key(o.text)===key(text)),picked=exact.length===1?exact[0]:byText.length===1?byText[0]:null
   if(picked)return {value:picked.value,text:picked.text}
   if(field.customizable===true&&text&&text.length<=Number(field.maxLength||20)&&(v?.custom===true||Number(id)===-1))return {value:-1,text,custom:true}
   return null
  }
  if(multiple){
   if(!Array.isArray(input)||input.length>Number(field.maxItems||200))return {error:'多选属性格式或数量不符合当前规则'}
   const picks=input.map(one)
   if(picks.some(p=>!p)||new Set(picks.map(p=>JSON.stringify(p))).size!==picks.length)return {error:'多选属性包含已失效或重复的选项'}
   return {value:picks}
  }
  if(Array.isArray(input))return {error:'当前属性只允许单选'}
  const value=one(input);return value?{value}:{error:'属性选项已失效或不在当前规则中'}
 }
 if(numericAttribute(field)){
  if(!['number','string'].includes(typeof input)||!/^[-+]?\d+(?:\.\d+)?$/.test(String(input).trim()))return {error:'属性需要数值'}
  const value=Number(input),min=field.min??field.minimum,max=field.max??field.maximum
  if(!Number.isFinite(value)||(min!=null&&value<Number(min))||(max!=null&&value>Number(max))||((field.type??field.fieldType)==='integer'&&!Number.isInteger(value)))return {error:'属性数值不符合当前范围或类型'}
  if(Number.isInteger(field.precision)&&field.precision>=0&&(String(input).split('.')[1]?.length??0)>field.precision)return {error:'属性数值小数位超过当前规则限制'}
  return {value}
 }
 if(!['input','cbuinput',undefined].includes(field.uiType))return {error:'该属性类型需由平台组件或人工填写'}
 if(typeof input!=='string'&&typeof input!=='number')return {error:'属性需要文本'}
 const value=String(input).trim()
 if(/[<>]|https?:/i.test(value)||(field.maxLength&&value.length>Number(field.maxLength)))return {error:'属性文字不符合当前规则'}
 return {value}
}
