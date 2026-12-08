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
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Product from'./src/1688Page';import Performance from'./src/PerformancePage';import OAuthReturn from'./src/OAuthReturn';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={permissions:location.search.includes('readonly')?['integration:read','performance:read']:['*'],roles:[]};createRoot(document.getElementById('root')!).render(location.search.includes('oauth=')?<OAuthReturn/>:<main style={{maxWidth:1400,margin:'auto',padding:16}}><div className="settings-stack"><section><h2>商品应用</h2><Product user={user} view="connections"/></section><section><h2>绩效应用</h2><Performance user={user} view="connections"/></section></div></main>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],writes=[],rows={product:[],performance:[{id:randomUUID(),display_name:'绩效测试店铺',authorization_type:'console_token',status:'connected',account_role:'main',access_expires_at:null,refresh_expires_at:null}]}
 let fail=false,configured=true,oauthFails=false,failShopList=false
 const workspaceShops=[{aliId:'123456789',label:'工作区主店铺'},{aliId:'987654321',label:'工作区其他店铺'}]
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),purpose=url.pathname.includes('/performance/')?'performance':'product'
  const reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
  if(url.pathname.endsWith('/authorizations/token/shops')){if(failShopList){failShopList=false;return reply({message:'工作区店铺读取暂时失败。'},503)}return reply({data:workspaceShops.map(s=>({...s,connectionId:rows.product.find(r=>r.ali_id===s.aliId)?.id??null})),defaultAliId:'123456789',restricted:true,canAddShop:true})}
  if(url.pathname.endsWith('/connections'))return reply({data:rows[purpose],configured})
  if(url.pathname==='/api/integrations/1688/performance/authorizations'){
   writes.push({purpose,method:'webStart'});return reply({data:{authorizationUrl:`${base}?oauth=1&code=fixture&state=fixture`}})
  }
  if(url.pathname==='/api/integrations/1688/performance/authorizations/complete'){
   writes.push({purpose,method:'webComplete'});assert.match(req.postDataJSON().callbackUrl,/code=fixture/);
   if(oauthFails)return reply({message:'授权状态无效，请重新发起。'},409)
   rows.performance=[{...rows.performance[0],authorization_type:'oauth',access_expires_at:'2027-01-01T00:00:00Z',refresh_expires_at:'2027-12-01T00:00:00Z'}];return reply({data:rows.performance[0]},201)
  }
  if(url.pathname.endsWith('/authorizations/token')){
   assert.equal(purpose,'product','performance never posts a console Token')
   assert.equal(req.method(),'POST');assert.ok(!url.search);const data=req.postDataJSON();writes.push({purpose,...data})
   if(fail){fail=false;return reply({error:'TOKEN_SAVE_FAILED',message:'Token 保存失败，请稍后重试。',details:{requestId:'fixture-token-diagnostic',stage:'save',code:'TOKEN_SAVE_FAILED'}},400)}
   if(data.addShop){assert.match(data.aliId,/^[1-9]\d{0,29}$/);assert.equal(data.connectionId,undefined);if(!workspaceShops.some(s=>s.aliId===data.aliId))workspaceShops.push({aliId:data.aliId,label:data.name??`店铺账号 ${data.aliId}`})}
   const row={id:data.connectionId??randomUUID(),display_name:data.name??`${purpose==='product'?'商品':'绩效'}测试店铺`,member_id:'fixture',ali_id:data.aliId??'123456789',login_id:'fixture',authorization_type:'console_token',status:'connected',account_role:'main',access_expires_at:null,refresh_expires_at:null}
   rows[purpose]=data.connectionId?rows[purpose].map(r=>r.id===data.connectionId?row:r):[...rows[purpose],row];return reply({data:row},201)
  }
  if(url.pathname==='/api/integrations/1688/connections/nope')return reply({data:[]})
  throw new Error(`Unexpected API ${req.method()} ${url.pathname}`)
 })
 await page.goto(base)
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'授权商品应用',exact:true}).count(),0)
 assert.equal(await page.getByRole('button',{name:'绩效应用 Token 授权',exact:true}).count(),0)
 assert.equal(await page.getByRole('button',{name:'重新网页授权 绩效测试店铺',exact:true}).count(),1)
 assert.equal(await page.getByRole('button',{name:'授权绩效应用',exact:true}).count(),1)
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'商品应用 Token 保存',exact:true})
 const token=dialog.getByLabel('已授权 Token',{exact:true})
 await token.waitFor();assert.equal(await token.getAttribute('type'),'password')
 await dialog.getByLabel('所属店铺',{exact:true}).waitFor();assert.equal(await dialog.getByLabel('所属店铺',{exact:true}).inputValue(),'')
 await dialog.getByLabel('所属店铺',{exact:true}).selectOption('987654321')
 await token.fill('console-ui-secret-fixture-11111')
 await dialog.getByLabel('店铺名称（可选）',{exact:true}).fill('商品测试店铺')
 assert.ok((await dialog.innerText()).includes('系统仅加密保存'))
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/authorization-${width}.png`})
 }
 await dialog.getByRole('button',{name:'保存 Token',exact:true}).focus();await page.keyboard.press('Tab')
 assert.equal(await dialog.getByRole('button',{name:'关闭 Token 保存',exact:true}).evaluate(e=>e===document.activeElement),true,'keyboard focus remains in the dialog')
 fail=true;await dialog.getByRole('button',{name:'保存 Token',exact:true}).click();await dialog.getByRole('alert').waitFor()
 assert.match(await dialog.getByRole('alert').innerText(),/Token 保存失败/);await dialog.getByText(/诊断编号：fixture-token-diagnostic/).waitFor()
 assert.equal(await token.inputValue(),'console-ui-secret-fixture-11111','validation failure retains input only in the form for retry')
 for(const width of [320,1440]){
  await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/authorization-error-${width}.png`})
 }

 await dialog.getByRole('button',{name:'保存 Token',exact:true}).click();await dialog.waitFor({state:'hidden'})
 await page.getByText('商品测试店铺',{exact:true}).waitFor()
 assert.ok(!(await page.locator('body').innerText()).includes('console-ui-secret-fixture-11111'))
 await page.getByRole('button',{name:'更新 商品测试店铺 Token',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'商品应用 Token 更新',exact:true})
 assert.equal(await dialog.getByLabel('已授权 Token',{exact:true}).inputValue(),'','stored token is never returned or prefilled')
 assert.equal(await dialog.getByLabel('所属店铺',{exact:true}).isDisabled(),true);assert.equal(await dialog.getByLabel('所属店铺',{exact:true}).inputValue(),'987654321')
 assert.equal(await dialog.getByRole('button',{name:'手动添加新店铺',exact:true}).count(),0,'updating a connection cannot enter manual registration')
 await dialog.getByLabel('已授权 Token',{exact:true}).fill('console-ui-replacement-fixture')
 await dialog.getByRole('button',{name:'更新 Token',exact:true}).click();await dialog.waitFor({state:'hidden'})
 assert.equal(writes.at(-1).connectionId,rows.product[0].id);assert.equal(writes.at(-1).aliId,'987654321')
 assert.equal(await page.getByRole('button',{name:/^刷新 .* 令牌$/}).count(),0,'product connections only offer Token updates')
 // Adding a second shop starts blank and cannot select the already connected shop.
 const originalId=rows.product[0].id
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'商品应用 Token 保存',exact:true})
 await dialog.getByLabel('所属店铺',{exact:true}).waitFor()
 assert.equal(await dialog.getByLabel('所属店铺',{exact:true}).inputValue(),'')
 await page.waitForFunction(()=>document.querySelector('option[value="987654321"]')?.disabled===true)
 assert.equal(await dialog.getByRole('button',{name:'保存 Token',exact:true}).isDisabled(),true)
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/add-second-${width}.png`})}
 await dialog.getByLabel('所属店铺',{exact:true}).selectOption('123456789')
 await dialog.getByLabel('店铺名称（可选）',{exact:true}).fill('第二商品店铺')
 await dialog.getByLabel('已授权 Token',{exact:true}).fill('console-ui-second-shop-fixture')
 await dialog.getByRole('button',{name:'保存 Token',exact:true}).click();await dialog.waitFor({state:'hidden'})
 await page.getByText('第二商品店铺',{exact:true}).waitFor();assert.equal(rows.product.length,2);assert.equal(rows.product[0].id,originalId)
 await page.getByText('商品测试店铺',{exact:true}).waitFor()
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'商品应用 Token 保存',exact:true})
 await dialog.getByText(/当前工作区的店铺账号均已保存/).waitFor()
 assert.equal(await dialog.locator('option:disabled').count(),2)
 // Even when every configured account is saved, a new account can be entered explicitly.
 const beforeManual=structuredClone(rows.product)
 await dialog.getByRole('button',{name:'手动添加新店铺',exact:true}).click()
 assert.equal(await dialog.getByLabel('所属店铺',{exact:true}).count(),0)
 await dialog.getByLabel('店铺名称（可选）',{exact:true}).fill('列表外的新店铺')
 await dialog.getByLabel('已授权 Token',{exact:true}).fill('manual-shop-ui-token-fixture')
 await dialog.getByLabel('1688 主账号数字 ID',{exact:true}).fill('不是数字')
 assert.equal(await dialog.getByRole('button',{name:'保存 Token',exact:true}).isDisabled(),true)
 await dialog.getByLabel('1688 主账号数字 ID',{exact:true}).fill('222059999999')
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/manual-new-shop-${width}.png`})}
 await dialog.getByRole('button',{name:'从已有店铺选择',exact:true}).click();assert.equal(await dialog.getByLabel('所属店铺',{exact:true}).inputValue(),'')
 await dialog.getByRole('button',{name:'手动添加新店铺',exact:true}).click();assert.equal(await dialog.getByLabel('1688 主账号数字 ID',{exact:true}).inputValue(),'222059999999')
 fail=true;await dialog.getByRole('button',{name:'保存 Token',exact:true}).click();await dialog.getByRole('alert').waitFor()
 assert.equal(workspaceShops.length,2,'failed save does not leave a workspace account registered')
 assert.equal(await dialog.getByLabel('1688 主账号数字 ID',{exact:true}).inputValue(),'222059999999')
 await dialog.getByRole('button',{name:'保存 Token',exact:true}).click();await dialog.waitFor({state:'hidden'})
 assert.equal(rows.product.length,3);assert.deepEqual(rows.product.slice(0,2),beforeManual);assert.equal(writes.at(-1).addShop,true)
 await page.getByText('列表外的新店铺',{exact:true}).waitFor()
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click();dialog=page.getByRole('dialog',{name:'商品应用 Token 保存',exact:true})
 await dialog.locator('option[value="222059999999"]:disabled').waitFor({state:'attached'})
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
 failShopList=true
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 const loadFailure=page.getByRole('dialog',{name:'商品应用 Token 保存',exact:true})
 await loadFailure.getByRole('button',{name:'重新读取店铺',exact:true}).waitFor()
 assert.equal(await loadFailure.getByRole('button',{name:'保存 Token',exact:true}).isDisabled(),true)
 await loadFailure.getByRole('button',{name:'重新读取店铺',exact:true}).click();await loadFailure.getByLabel('所属店铺',{exact:true}).waitFor()
 await page.keyboard.press('Escape');await loadFailure.waitFor({state:'hidden'})
 // A historical product OAuth row offers conversion through the same Token form.
 rows.product[0].authorization_type='oauth';await page.reload();await page.getByText('商品测试店铺',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'更新 商品测试店铺 Token',exact:true}).count(),1)
 assert.equal(await page.getByRole('button',{name:/^刷新 .* 令牌$/}).count(),0)
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 await page.keyboard.press('Escape');await page.getByRole('dialog').waitFor({state:'hidden'})
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 assert.equal(await page.getByRole('dialog').getByLabel('已授权 Token',{exact:true}).inputValue(),'');await page.keyboard.press('Escape')
 // The performance browser trip only completes against its own app, then preserves the connection ID.
 const perfId=rows.performance[0].id
 await page.getByRole('button',{name:'重新网页授权 绩效测试店铺',exact:true}).click()
 await page.getByText('绩效应用授权完成，请在店铺授权页点击「验证」确认主账号。正在返回…',{exact:true}).waitFor()
 assert.equal(rows.performance[0].id,perfId)
 assert.equal(writes.filter(w=>w.method==='webComplete').length,1)
 assert.equal(await page.evaluate(()=>location.search),'','callback secrets are removed from the address bar')
 await page.goto(base);await page.getByText('绩效测试店铺',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'刷新 绩效测试店铺',exact:true}).count(),1)
 assert.equal(await page.getByRole('button',{name:'绩效应用 Token 授权',exact:true}).count(),0)
 // Missing session hints still use only performance; failed callbacks never fall back to product.
 oauthFails=true;await page.goto(`${base}?oauth=1&code=fixture&state=fixture`)
 await page.getByText('授权状态无效，请重新发起。',{exact:true}).waitFor()
 assert.equal(writes.filter(w=>w.method==='webComplete').length,2)
 await page.evaluate(()=>sessionStorage.setItem('crm:1688-authorization','product'))
 await page.goto(`${base}?oauth=old&code=fixture&state=fixture`)
 await page.getByText('商品应用已改为仅支持 Token 授权，请返回店铺授权页使用控制台的“已授权token”。',{exact:true}).waitFor()
 assert.equal(writes.filter(w=>w.method==='webComplete').length,2,'old product callbacks never call an authorization API')
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(key=>/token|secret/i.test(key))),false)
 await page.goto(`${base}?readonly`);await page.getByText('商品测试店铺',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:/Token (授权|更新)|^更新 .* Token$/}).count(),0)
 configured=false;await page.goto(base);await page.getByText('商品测试店铺',{exact:true}).waitFor()
 assert.equal(await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).isDisabled(),true)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({productTokenOnly:'ok',multipleShopsCoexist:'ok',noImplicitDefault:'ok',boundChoicesDisabled:'ok',performanceWebOnly:'ok',legacyConversion:'ok',callbackIsolation:'ok',purposeIsolation:'ok',updateConnection:'ok',maskedToken:'ok',noPrefill:'ok',retryError:'ok',keyboard:'ok',noBrowserPersistence:'ok',readonly:'ok',missingConfig:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
