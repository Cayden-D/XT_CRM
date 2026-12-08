import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.attribute-review-${randomUUID()}`,files=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-attribute-review-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(files[0],`<html lang="zh-CN"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/${name}.tsx"></script></html>`)
 await writeFile(files[1],`import React from'react';import{createRoot}from'react-dom/client';import Component from'./src/ListingAttributeReview';import'./src/styles.css';import'./src/1688.css';import'./src/productAttributes.css';import'./src/redesign.css';createRoot(document.getElementById('root')!).render(<div className="drawer-layer"><aside className="record-drawer product-drawer catalog-detail"><header><h2>室内四季宠物垫</h2></header><div className="catalog-detail-body"><Component listingId="fixture-listing" editable={!location.search.includes('readonly')} updated={()=>{}}/></div></aside></div>)`)
 let review=null,confirmCalls=[],sdkAttempts=0,sdkFail=true,scanFail=false,scanCalls=0
 const proposal=(name,label,required,evidence)=>({name,label,required,value:name==='use'?'室内':'四季',evidence,confidence:0.92,reason:'商品标题、采集属性及图片能够相互佐证'})
 const scanned=()=>({id:'fixture-review',listing_id:'fixture-listing',status:'review',revision:1,scene:'cbu',cat_id:'101',proposals:[proposal('use','使用场景',true,'title'),proposal('season','适用季节',false,'inferred')],message:'发现 3 项缺失，生成 2 项建议；尚未修改平台商品。',updated_at:new Date().toISOString(),report:{total:20,missing:[{name:'use',label:'使用场景',required:true},{name:'season',label:'适用季节',required:false},{name:'cert',label:'认证编号',required:false}],refused:[{name:'cert',label:'认证编号',reason:'请提供真实认证资料，AI 不代填'}],quality:{starLevel:3,advice:[{title:'商品属性不足',advice:'建议补齐适用季节'}]}}})
 browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('https://o.alicdn.com/fuwu-assets/alife-open-sdk/index.js',async route=>{sdkAttempts++;if(sdkFail){sdkFail=false;return route.abort()}return route.fulfill({contentType:'application/javascript',body:'window.__1688_OPEN_SDK={load:()=>Promise.resolve([])};'})})
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
  if(path.endsWith('/sdk-config'))return reply({data:{configured:true,appKey:'12345',appName:'测试商品应用'}})
  if(path.endsWith('/attribute-review')){
   if(req.method()==='GET')return reply({data:review})
   assert.equal(req.method(),'POST');scanCalls++;if(scanFail){scanFail=false;return reply({message:'平台限流，请稍后重试'},429)}review=scanned();return reply({data:review})
  }
  if(path.endsWith('/confirm')){const data=req.postDataJSON();assert.deepEqual(data.names,['use']);assert.equal(data.confirmed,true);assert.equal(data.sdkReady,true);confirmCalls.push(data);review={...review,status:'unknown',message:'更新结果尚未回读确认，请点击核对结果；系统不会自动重发。'};return reply({data:review})}
  if(path.endsWith('/verify')){assert.equal(req.method(),'POST');review={...review,status:'applied',message:'所选属性已更新，并通过平台回读确认。'};return reply({data:review})}
  throw Error(`unexpected fixture API ${path}`)
 })
 const url=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(url);await page.getByText('平台属性检查与 AI 补齐',{exact:false}).click();await page.getByRole('button',{name:'扫描并生成建议'}).waitFor()
 await page.getByRole('button',{name:'扫描并生成建议'}).click();await page.getByRole('status').filter({hasText:'发现 3 项'}).waitFor()
 const confirmButton=page.getByRole('button',{name:/更新所选/});assert.equal(await confirmButton.isEnabled(),false);assert.equal(await page.getByLabel('选择补齐 使用场景').isChecked(),false);assert.equal(await page.getByLabel('选择补齐 适用季节').isChecked(),false)
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/attribute-review-${width}.png`,fullPage:true})}
 await page.getByLabel('选择补齐 使用场景').focus();await page.keyboard.press('Space');await page.getByLabel('我已核对所选属性值，同意更新此商品').check();await confirmButton.click();await page.getByRole('alert').waitFor();assert.equal(confirmCalls.length,0,'SDK failure prevents platform update')
 assert.equal(await page.getByLabel('选择补齐 使用场景').isChecked(),true,'failed confirmation keeps selected fields')
 await confirmButton.click();await page.getByRole('button',{name:'核对平台更新结果'}).waitFor();assert.equal(confirmCalls.length,1);assert.equal(sdkAttempts,2);assert.equal(await page.getByRole('button',{name:'扫描并生成建议'}).isDisabled(),true)
 assert.deepEqual(await page.evaluate(()=>window.__1688_OPEN_SDK_CONFIG),{appKey:'12345',appName:'测试商品应用',spaType:'hash'})
 await page.getByRole('button',{name:'核对平台更新结果'}).click();await page.getByRole('status').filter({hasText:'回读确认'}).waitFor();assert.equal(confirmCalls.length,1)
 scanFail=true;await page.getByRole('button',{name:'扫描并生成建议'}).click();await page.getByRole('alert').filter({hasText:'限流'}).waitFor();await page.getByRole('button',{name:'扫描并生成建议'}).click();await page.getByRole('status').filter({hasText:'发现 3 项'}).waitFor()
 await page.goto(`${url}?readonly`);await page.getByText('平台属性检查与 AI 补齐',{exact:false}).click();await page.getByRole('status').waitFor();assert.equal(await page.getByRole('button',{name:'扫描并生成建议'}).count(),0);assert.equal(await page.getByLabel('选择补齐 使用场景').isDisabled(),true)
 assert.deepEqual(errors,[]);assert.equal(scanCalls,3)
 console.log('PASS attribute review UI: required/optional suggestions, explicit selection/confirmation, SDK load failure/retry, unknown-result verification, readonly, keyboard and 320/768/1024/1440 layouts')
}finally{await browser?.close();await Promise.all(files.map(f=>rm(f,{force:true})))}
