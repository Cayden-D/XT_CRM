import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import ExcelJS from 'exceljs'
import sharp from 'sharp'
import { buildApp } from '../server/app.js'
import { db } from '../server/db.js'
import { saveConnection } from '../server/integrations/1688.js'
import { quoteInputSchema, quotationAmounts, type QuoteInput } from '../shared/catalog-quotation.js'

assert.match(process.env.DB_NAME??'',/(?:_qa_|_test|^test_)/,'Use an explicitly selected isolated database')
const app=await buildApp(),tenants:string[]=[],originalFetch=globalThis.fetch
let network=0
globalThis.fetch=async()=>{network++;throw Error('Quotation must not call a platform or external image URL')}
try{
  for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['报价单测试',`quotes-${randomUUID()}`])).rows[0].id)
  const t=tenants[0],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'报价管理员','active')RETURNING id",[t,`${randomUUID()}@test.local`])).rows[0].id
  const auth=(permissions=['*'],tenantId=t)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId,email:'fixture',displayName:'报价管理员',roles:[],permissions})}`})
  const call=(method:'GET'|'POST'|'PUT'|'DELETE',path:string,payload?:object,headers:Record<string,string>=auth())=>app.inject({method,url:`/api/catalog-quotations${path}`,headers,...(payload?{payload}:{})})
  const logo=(await sharp({create:{width:240,height:80,channels:4,background:'#0d526b'}}).png().toBuffer()).toString('base64')
  const header={companyName:'拓洋电器有限公司',contactName:'陈经理',phone:'0579-12345678',email:'sales@example.com',address:'浙江省义乌市示例路 123 号',website:'www.example.com',logoContent:logo}
  const template={name:'国内报价抬头',header,isDefault:true}
  assert.equal((await call('GET','/templates',undefined,{})).statusCode,401)
  assert.equal((await call('POST','/templates',template,auth(['product:read']))).statusCode,403)
  const created=await call('POST','/templates',template);assert.equal(created.statusCode,201,created.body)
  const saved=created.json().data
  assert.equal((await sharp(Buffer.from(saved.header.logoContent,'base64')).metadata()).format,'png')
  assert.equal((await call('GET','/templates',undefined,auth(['product:read'],tenants[1]))).json().data.length,0)
  assert.equal((await call('PUT',`/templates/${saved.id}`,{...template,revision:1},auth(['*'],tenants[1]))).statusCode,404)
  assert.equal((await call('POST','/templates',{...template,header:{...header,logoContent:'PHN2Zz4='}})).statusCode,400)
  const changed=await Promise.all([call('PUT',`/templates/${saved.id}`,{...template,revision:1}),call('PUT',`/templates/${saved.id}`,{...template,revision:1})])
  assert.deepEqual(changed.map(r=>r.statusCode).sort(),[200,409])
  const defaults=await Promise.all([call('POST','/templates',{...template,name:'默认 A'}),call('POST','/templates',{...template,name:'默认 B'})]);assert.ok(defaults.every(r=>r.statusCode===201))
  assert.equal((await call('GET','/templates')).json().data.filter((v:any)=>v.is_default).length,1)
  assert.equal((await call('DELETE',`/templates/${saved.id}?revision=1`)).statusCode,409)
  const p=(await db.query("INSERT INTO products(tenant_id,sku,name,base_price,base_currency,cost_price)VALUES($1,'TY-100','便携数显车载充气泵',128.125,'CNY',77.7777)RETURNING id",[t])).rows[0].id
  const variants=[]
  for(const [i,label] of ['黑色 / 数显版','银色 / 无线版'].entries())variants.push((await db.query('INSERT INTO product_variants(tenant_id,product_id,position,label,unit_price)VALUES($1,$2,$3,$4,$5)RETURNING id',[t,p,i,label,128.125+i*10])).rows[0].id)
  const selections=[{kind:'product',id:p}],source=(await call('POST','/sources',{selections})).json().data[0]
  assert.equal(source.variants.length,2);assert.equal(JSON.stringify(source).includes('77.7777'),false)
  assert.equal((await call('POST','/sources',{selections},auth(['product:read'],tenants[1]))).statusCode,404)
  const quote:QuoteInput={header,number:'QT-20261203-001',date:'2026-12-03',validUntil:'2026-12-31',customer:'海湾贸易有限公司',customerContact:'李经理 / sales@buyer.example',paymentTerms:'确认订单后支付 30% 定金，余款发货前结清。',deliveryTerms:'确认样品后 15 个工作日交付，运费另计。',notes:'本报价含税。\n产品规格及包装以双方确认的订单为准。',lines:[{kind:'product',id:p,version:source.version,variantKey:variants[0],quantity:'10',unitPrice:'128.125'},{kind:'product',id:p,version:source.version,variantKey:variants[1],quantity:'3',unitPrice:'138.125'}]}
  assert.deepEqual(quotationAmounts([{quantity:'0.1',unitPrice:'0.05'},{quantity:'1.2345',unitPrice:'0.6789'}]),{amounts:['0.01','0.84'],total:'0.85'})
  assert.equal(quoteInputSchema.safeParse({...quote,date:'2026-02-30'}).success,false)
  assert.equal((await call('POST','/export/xlsx',{...quote,cost:1})).statusCode,400)
  assert.equal((await call('POST','/export/pdf',{...quote,lines:[{...quote.lines[0],variantKey:null}]})).statusCode,400)
  assert.equal((await call('POST','/export/pdf',{...quote,lines:[{...quote.lines[0],unitPrice:'-1'}]})).statusCode,400)
  assert.equal((await call('POST','/export/pdf',quote,auth(['account:read']))).statusCode,403)
  const pdf=await call('POST','/export/pdf',quote),excel=await call('POST','/export/xlsx',quote,auth(['product:read']))
  assert.equal(pdf.statusCode,200,pdf.body.slice(0,200));assert.equal(excel.statusCode,200,excel.body.slice(0,200));assert.equal(pdf.rawPayload.subarray(0,5).toString(),'%PDF-')
  assert.match(pdf.headers['content-disposition'] as string,/filename\*=UTF-8/);assert.equal(pdf.headers['cache-control'],'no-store')
  const book=new ExcelJS.Workbook();await book.xlsx.load(excel.rawPayload as any);const sheet=book.getWorksheet('报价单')!
  assert.equal(sheet.getCell('A1').value,null);assert.equal(sheet.getCell('B1').value,header.companyName);assert.equal(sheet.getCell('E10').value,128.125);assert.equal(sheet.getCell('F10').result,1281.25);assert.equal(sheet.getCell('F10').formula,'ROUND(C10*E10,2)');assert.equal(sheet.getCell('F12').result,1695.63);assert.equal(sheet.getImages().length,1)
  const text=JSON.stringify(sheet.model);assert.ok(!text.includes('77.7777'));assert.ok(!text.includes('cost_price'));assert.ok(!text.includes('利润'))
  const formula=await call('POST','/export/xlsx',{...quote,header:{...header,companyName:'=HYPERLINK("https://example.invalid")'}});const b=new ExcelJS.Workbook();await b.xlsx.load(formula.rawPayload as any);assert.equal(b.getWorksheet(1)!.getCell('B1').type,ExcelJS.ValueType.String)
  await mkdir('/tmp/crm-catalog-quotations',{recursive:true});await writeFile('/tmp/crm-catalog-quotations/sample.pdf',pdf.rawPayload);await writeFile('/tmp/crm-catalog-quotations/sample.xlsx',excel.rawPayload)
  const many={...quote,lines:Array.from({length:65},(_,i)=>({...quote.lines[i%2],quantity:'100'})),notes:('补充说明：包装、运输和交付安排需提前确认。'.repeat(20)+'\n').repeat(5)}
  const multipage=await call('POST','/export/pdf',many);assert.equal(multipage.statusCode,200);await writeFile('/tmp/crm-catalog-quotations/multipage.pdf',multipage.rawPayload)
  const longLabel='超长规格说明'.repeat(70)+'完整结束标记'
  await db.query('UPDATE product_variants SET label=$2 WHERE id=$1',[variants[0],longLabel])
  const longSource=(await call('POST','/sources',{selections})).json().data[0]
  const longQuote={...quote,header:{...header,companyName:'长名称公司'.repeat(20),address:'长地址示例'.repeat(90)},notes:('长备注说明需要完整显示。'.repeat(40)+'\n').repeat(5),lines:[{...quote.lines[0],version:longSource.version}]}
  const longPdf=await call('POST','/export/pdf',longQuote),longExcel=await call('POST','/export/xlsx',longQuote)
  assert.equal(longPdf.statusCode,200,longPdf.body.slice(0,100));assert.equal(longExcel.statusCode,200)
  await writeFile('/tmp/crm-catalog-quotations/long-content.pdf',longPdf.rawPayload)
  const longBook=new ExcelJS.Workbook();await longBook.xlsx.load(longExcel.rawPayload as any);const longSheet=longBook.getWorksheet(1)!
  assert.ok(JSON.stringify(longSheet.model).includes('完整结束标记'));assert.ok(longSheet.rowCount>15);longSheet.eachRow(r=>assert.ok((r.height??15)<=409,'Excel rows fit row-height limits'))
  await db.query("UPDATE product_variants SET label='黑色改版' WHERE id=$1",[variants[0]])
  assert.equal((await call('POST','/export/pdf',quote)).statusCode,409,'source revisions checked before exporting')
  const usd=(await db.query("INSERT INTO products(tenant_id,sku,name,base_currency)VALUES($1,'USD','外币产品','USD')RETURNING id",[t])).rows[0].id
  const usdSource=(await call('POST','/sources',{selections:[{kind:'product',id:usd}]})).json().data[0]
  assert.equal((await call('POST','/export/pdf',{...quote,lines:[quote.lines[0],{...quote.lines[0],id:usd,version:usdSource.version,variantKey:null}]})).statusCode,400)
  const shop=await saveConnection(t,actor,{aliId:`quote-${randomUUID()}`,access_token:'fixture',expires_in:36000})
  const listing=(await db.query(`INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,title,status,snapshot)VALUES($1,$2,'760001','平台清洁机','published',$3)RETURNING id`,[t,shop.id,JSON.stringify({productCargoNumber:'PL-1',saleInfo:{unit:'台',minOrderQuantity:2},skuInfos:[{specId:'red',skuPrice:45,attributes:[{attributeDisplayName:'颜色',attributeValue:'红色'}]}]})])).rows[0].id
  const platformSource=(await call('POST','/sources',{selections:[{kind:'listing',id:listing}]},auth(['integration:read']))).json().data[0]
  assert.equal(platformSource.variants[0].price,'45');assert.equal(platformSource.unit,'台')
  const platform=await call('POST','/export/xlsx',{...quote,lines:[{kind:'listing',id:listing,version:platformSource.version,variantKey:'0',quantity:'2',unitPrice:'45'}]});assert.equal(platform.statusCode,200)
  assert.equal((await db.query('SELECT product_id FROM integration_1688_listings WHERE id=$1',[listing])).rows[0].product_id,null,'quoting never creates a platform profile')
  assert.equal(network,0);assert.equal((await db.query('SELECT base_price::text FROM products WHERE id=$1',[p])).rows[0].base_price,'128.1250')
  const current=(await call('GET','/templates')).json().data.find((v:any)=>v.id===saved.id);assert.equal((await call('DELETE',`/templates/${saved.id}?revision=${current.revision}`)).statusCode,204)
  assert.ok(Number((await db.query("SELECT count(*) n FROM audit_logs WHERE tenant_id=$1 AND action='catalog.quotation.export'",[t])).rows[0].n)>=5)
  console.log('PASS catalog quotations: templates, tenant permissions, SKU snapshots, public fields, decimal precision, safe logos, PDF/XLSX, multipage, no external calls')
}finally{globalThis.fetch=originalFetch;for(const id of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[id]);await db.query('DELETE FROM tenants WHERE id=$1',[id])}await app.close();await db.end()}
