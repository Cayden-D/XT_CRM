import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.platform-admin-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-platform-admin-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import App from'./src/App';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';createRoot(document.getElementById('root')!).render(<App/>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],seen=[],ids=[randomUUID(),randomUUID()]
 let global=true,failList=true,failSwitch=true
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html#/settings/shops`
 page.on('pageerror',error=>errors.push(error.message))
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),scope=req.headers()['x-workspace-id'],reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
  seen.push({path:url.pathname,scope})
  if(url.pathname==='/api/auth/login'){
   assert.equal(scope,undefined);const body=req.postDataJSON();assert.equal(body.email,'system@example.test');assert.equal(body.password,'Admin-fixture-2026');assert.equal(body.tenant,undefined)
   return reply({token:'local-system-fixture',user:{}})
  }
  if(!global&&scope)return reply({message:'只有系统管理员可以切换工作区。'},403)
  if(url.pathname==='/api/auth/me')return reply({user:{sub:randomUUID(),tenantId:scope??ids[0],homeTenantId:ids[0],platformAdmin:global,email:'system@example.test',displayName:'系统管理员',roles:['super_admin'],permissions:['*']}})
  if(url.pathname==='/api/auth/workspaces'){
   if(failList){failList=false;return reply({message:'工作区读取暂时失败。'},503)}
   return reply({data:[{id:ids[0],name:'系统管理工作区',slug:'system',status:'active'},{id:ids[1],name:'定制业务与产品研发工作区',slug:'custom',status:'active'}]})
  }
  if(url.pathname==='/api/auth/workspace'){
   assert.equal(req.postDataJSON().tenantId,ids[1]);assert.equal(scope,undefined,'failure does not change current request scope')
   if(failSwitch){failSwitch=false;return reply({message:'工作区切换暂时失败，请重试。'},503)}
   return reply({data:{id:ids[1]}})
  }
  if(url.pathname==='/api/fixture-export')return route.fulfill({status:200,contentType:'text/csv',body:'id,name\n1,fixture'})
  if(url.pathname==='/api/ai/models')return reply({data:{configured:true,defaultModel:'qwen3.8-flash',models:['qwen3.8-flash']}})
  if(url.pathname==='/api/ai/chat/stream')return route.fulfill({status:200,contentType:'text/event-stream',body:'event: done\ndata: {"conversationId":"fixture","message":{},"model":"fixture"}\n\n'})
  if(url.pathname.endsWith('/connections'))return reply({data:[],configured:true})
  throw new Error(`Unexpected API ${req.method()} ${url.pathname}`)
 })
 await page.goto(base)
 await page.getByText('使用系统邮箱和密码登录，无需 1688 账号。系统管理员登录后可切换工作区。',{exact:true}).waitFor()
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/login-${width}.png`,fullPage:true})
 }
 await page.getByRole('textbox',{name:'邮箱',exact:true}).fill('system@example.test')
 await page.locator('input[autocomplete="current-password"]').fill('Admin-fixture-2026')
 await page.getByRole('button',{name:'登录',exact:true}).click()
 await page.getByRole('button',{name:'重新读取',exact:true}).waitFor();await page.getByRole('button',{name:'重新读取',exact:true}).click()
 const selector=page.getByLabel('当前工作区',{exact:true})
 await selector.locator('option',{hasText:'系统管理工作区'}).waitFor({state:'attached'});assert.equal(await selector.inputValue(),ids[0])
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1100})
  if(width<=820&&await page.locator('.sidebar-open').count()===0)await page.getByRole('button',{name:'打开导航',exact:true}).click()
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await selector.scrollIntoViewIfNeeded();await page.screenshot({path:`${output}/workspaces-${width}.png`})
 }
 await selector.selectOption(ids[1]);await page.getByRole('button',{name:'切换工作区',exact:true}).click()
 await page.getByText('工作区切换暂时失败，请重试。',{exact:true}).waitFor()
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('crm:workspace')),null)
 await page.getByRole('button',{name:'切换工作区',exact:true}).click()
 await page.waitForFunction(id=>sessionStorage.getItem('crm:workspace')===id,ids[1])
 await selector.waitFor();await selector.locator('option',{hasText:'定制业务与产品研发工作区'}).waitFor({state:'attached'})
 assert.equal(await selector.inputValue(),ids[1]);assert.equal(await page.getByRole('button',{name:'切换工作区',exact:true}).isDisabled(),true)
 await page.waitForFunction(()=>document.querySelectorAll('.shop-empty').length>=2)
 assert.ok(seen.some(r=>r.path.endsWith('/connections')&&r.scope===ids[1]))
 // Export and streaming helpers must carry the same context as regular JSON requests.
 await page.evaluate(async()=>{const api=await import('/src/api.ts');await api.download('/api/fixture-export','fixture.csv');await api.streamAiMessage({message:'fixture'},{onText:()=>{}})})
 assert.equal(seen.find(r=>r.path==='/api/fixture-export').scope,ids[1]);assert.equal(seen.find(r=>r.path==='/api/ai/chat/stream').scope,ids[1])
 await page.getByRole('button',{name:'退出登录',exact:true}).click()
 assert.equal(await page.evaluate(()=>sessionStorage.getItem('crm:workspace')),null)
 global=false
 await page.getByRole('textbox',{name:'邮箱',exact:true}).fill('system@example.test');await page.locator('input[autocomplete="current-password"]').fill('Admin-fixture-2026');await page.getByRole('button',{name:'登录',exact:true}).click()
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).waitFor()
 assert.equal(await page.getByLabel('当前工作区',{exact:true}).count(),0)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({passwordLogin:'ok',no1688Login:'ok',listRetry:'ok',switchRetry:'ok',workspaceReload:'ok',jsonExportStreamScope:'ok',logoutClearsScope:'ok',ordinaryAccount:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(p=>rm(p,{force:true})))}
