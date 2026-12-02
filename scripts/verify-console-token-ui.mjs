import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.console-token-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-console-token-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Product from'./src/1688Page';import Performance from'./src/PerformancePage';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={permissions:location.search.includes('readonly')?['integration:read','performance:read']:['*'],roles:[]};createRoot(document.getElementById('root')!).render(<main style={{maxWidth:1400,margin:'auto',padding:16}}><h2>商品应用</h2><Product user={user} view="connections"/><h2>绩效应用</h2><Performance user={user} view="connections"/></main>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],writes=[],rows={product:[],performance:[]}
 let fail=false,configured=true
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),purpose=url.pathname.includes('/performance/')?'performance':'product'
  const reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
  if(url.pathname.endsWith('/connections'))return reply({data:rows[purpose],configured})
  if(url.pathname.endsWith('/authorizations/token')){
   assert.equal(req.method(),'POST');assert.ok(!url.search);const data=req.postDataJSON();writes.push({purpose,...data})
   if(fail){fail=false;return reply({error:'TOKEN_AUTH_FAILED',message:'Token 验证失败，请核对控制台授权状态。'},400)}
   const row={id:data.connectionId??randomUUID(),display_name:`${purpose==='product'?'商品':'绩效'}测试店铺`,member_id:'fixture',ali_id:'123456789',login_id:'fixture',authorization_type:'console_token',status:'connected',account_role:'main',access_expires_at:null,refresh_expires_at:null}
   rows[purpose]=[row];return reply({data:row},201)
  }
  if(url.pathname==='/api/integrations/1688/connections/nope')return reply({data:[]})
  throw new Error(`Unexpected API ${req.method()} ${url.pathname}`)
 })
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(base)
 await page.getByRole('button',{name:'商品应用 Token 授权',exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'授权商品应用',exact:true}).count(),1)
 assert.equal(await page.getByRole('button',{name:'授权绩效应用',exact:true}).count(),1)
 await page.getByRole('button',{name:'商品应用 Token 授权',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'商品应用 Token 授权',exact:true})
 const token=dialog.getByLabel('已授权 Token',{exact:true})
 await token.waitFor();assert.equal(await token.getAttribute('type'),'password')
 await token.fill('console-ui-secret-fixture-11111')
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/authorization-${width}.png`})
 }
 await dialog.getByRole('button',{name:'验证并授权',exact:true}).focus();await page.keyboard.press('Tab')
 assert.equal(await dialog.getByRole('button',{name:'关闭 Token 授权',exact:true}).evaluate(e=>e===document.activeElement),true,'keyboard focus remains in the dialog')
 fail=true;await dialog.getByRole('button',{name:'验证并授权',exact:true}).click();await dialog.getByRole('alert').waitFor()
 assert.equal(await token.inputValue(),'console-ui-secret-fixture-11111','validation failure retains input only in the form for retry')
 await dialog.getByRole('button',{name:'验证并授权',exact:true}).click();await dialog.waitFor({state:'hidden'})
 await page.getByText('商品测试店铺',{exact:true}).waitFor()
 assert.ok(!(await page.locator('body').innerText()).includes('console-ui-secret-fixture-11111'))
 await page.getByRole('button',{name:'更新 商品测试店铺 Token',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'商品应用 Token 更新',exact:true})
 assert.equal(await dialog.getByLabel('已授权 Token',{exact:true}).inputValue(),'','stored token is never returned or prefilled')
 await dialog.getByLabel('已授权 Token',{exact:true}).fill('console-ui-replacement-fixture')
 await dialog.getByRole('button',{name:'验证并更新',exact:true}).click();await dialog.waitFor({state:'hidden'})
 assert.equal(writes.at(-1).connectionId,rows.product[0].id)
 await page.getByRole('button',{name:'绩效应用 Token 授权',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'绩效应用 Token 授权',exact:true});await dialog.getByLabel('已授权 Token',{exact:true}).fill('console-ui-perf-secret-fixture')
 await dialog.getByRole('button',{name:'验证并授权',exact:true}).click();await dialog.waitFor({state:'hidden'})
 assert.equal(writes.at(-1).purpose,'performance')
 assert.equal(await page.getByRole('button',{name:/^刷新 .* 令牌$/}).count(),0,'console tokens show update instead of OAuth refresh')
 await page.getByRole('button',{name:'绩效应用 Token 授权',exact:true}).click()
 await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'})
 await page.getByRole('button',{name:'绩效应用 Token 授权',exact:true}).click()
 assert.equal(await page.getByRole('dialog').getByLabel('已授权 Token',{exact:true}).inputValue(),'')
 await page.keyboard.press('Escape')
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(key=>/token|secret/i.test(key))),false)
 await page.goto(`${base}?readonly`);await page.getByText('商品测试店铺',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:/Token (授权|更新)|^更新 .* Token$/}).count(),0)
 configured=false;await page.goto(base)
 assert.equal(await page.getByRole('button',{name:'商品应用 Token 授权',exact:true}).isDisabled(),true)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({newAuthorization:'ok',purposeIsolation:'ok',updateConnection:'ok',maskedToken:'ok',noPrefill:'ok',retryError:'ok',keyboard:'ok',noBrowserPersistence:'ok',readonly:'ok',missingConfig:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
