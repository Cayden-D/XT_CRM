import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.shop-record-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-shop-record-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Product from'./src/1688Page';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={permissions:location.search.includes('readonly')?['integration:read']:['*'],roles:[]};createRoot(document.getElementById('root')!).render(<main style={{maxWidth:1400,margin:'auto',padding:16}}><div className="settings-stack"><section><h2>商品应用</h2><Product user={user} view="connections"/></section></div></main>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],writes=[],ids=[randomUUID(),randomUUID(),randomUUID()]
 let rows=[{id:ids[0],display_name:'本公司现货主店铺',ali_id:'123456789',status:'connected',authorization_type:'console_token'},{id:ids[1],display_name:'OEM 定制产品店铺',ali_id:'223456789',status:'reauthorize',authorization_type:'oauth'},{id:ids[2],display_name:'示例公司宠物用品有限公司',ali_id:'323456789',status:'disabled',authorization_type:'console_token'}]
 let busyWork=false
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
  if(url.pathname.endsWith('/authorizations/token/shops'))return reply({data:rows.map(r=>({aliId:r.ali_id,label:r.display_name,connectionId:r.id})),defaultAliId:rows[0].ali_id,restricted:true})
  if(url.pathname.endsWith('/connections'))return reply({data:rows,configured:true})
  const match=url.pathname.match(/\/connections\/([^/]+)(\/usage|\/disable)?$/)
  if(!match)throw new Error(`Unexpected API ${req.method()} ${url.pathname}`)
  const id=match[1],row=rows.find(r=>r.id===id);assert.ok(row)
  if(match[2]==='/usage')return reply({data:{status:row.status,display_name:row.display_name,listings:0,bound:0,published:id===ids[2]?36:0,drafts:0,queue_jobs:0,agent_jobs:0,active_jobs:busyWork?1:0}})
  if(req.method()==='PATCH'){
   const body=req.postDataJSON();assert.deepEqual(Object.keys(body).sort(),['expectedName','name']);assert.equal(body.expectedName,row.display_name)
   writes.push({method:'rename',id});row.display_name=body.name;return reply({data:{id,display_name:row.display_name}})
  }
  if(match[2]==='/disable'){writes.push({method:'disable',id});row.status='disabled';return reply({data:{disabled:true}})}
  if(req.method()==='DELETE'){assert.deepEqual(req.postDataJSON(),{deletePublishedRecords:true});assert.equal(row.status,'disabled');writes.push({method:'delete',id});rows=rows.filter(r=>r.id!==id);return reply({data:{deleted:true}})}
  throw new Error(`Unexpected API ${req.method()} ${url.pathname}`)
 })
 await page.goto(base);await page.getByRole('button',{name:'修改 本公司现货主店铺 名称',exact:true}).waitFor()
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  for(const button of await page.locator('.conn-actions button').all())assert.equal(await button.evaluate(el=>el.scrollWidth<=el.clientWidth+1),true,'text actions must not inherit 36px icon width')
  const buttons=await page.locator('.conn-actions').first().locator('button').all(),boxes=await Promise.all(buttons.map(b=>b.boundingBox()))
  for(let i=0;i<boxes.length;i++)for(let j=i+1;j<boxes.length;j++){
   const a=boxes[i],b=boxes[j];assert.ok(!a||!b||Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x)<1||Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y)<1,'action buttons must not overlap')
  }
  await page.screenshot({path:`${output}/records-${width}.png`})
 }
 await page.getByRole('button',{name:'修改 本公司现货主店铺 名称',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'修改店铺名称',exact:true})
 assert.equal(await dialog.getByRole('heading',{name:'修改店铺名称',exact:true}).evaluate(el=>getComputedStyle(el).position),'static','settings page headings must not position modal titles absolutely')
 assert.equal(await dialog.locator('input[type=password]').count(),0)
 await dialog.getByLabel('店铺名称',{exact:true}).fill('现货主店 · 自定义名称')
 await dialog.getByRole('button',{name:'保存名称',exact:true}).click();await dialog.waitFor({state:'hidden'})
 await page.getByText('现货主店 · 自定义名称',{exact:true}).waitFor();assert.equal(writes.at(-1).method,'rename')
 await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'商品应用 Token 保存',exact:true})
 await dialog.getByLabel('所属店铺',{exact:true}).waitFor()
 assert.equal(await dialog.getByRole('heading',{name:'商品应用 Token 保存',exact:true}).evaluate(el=>getComputedStyle(el).position),'static')
 assert.ok((await dialog.innerText()).includes('当前工作区已授权的店铺账号'));assert.ok((await dialog.innerText()).includes('支持同时保存多个店铺'))
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});await page.screenshot({path:`${output}/token-${width}.png`})}
 await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
 await page.getByRole('button',{name:'删除 OEM 定制产品店铺',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'删除店铺连接',exact:true})
 await dialog.getByRole('button',{name:'停用并删除',exact:true}).click();await dialog.waitFor({state:'hidden'})
 assert.deepEqual(writes.slice(-2).map(w=>w.method),['disable','delete']);assert.ok(!rows.some(r=>r.id===ids[1]))
 await page.getByRole('button',{name:'删除 示例公司宠物用品有限公司',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'删除店铺连接',exact:true})
 await dialog.getByText('36 条本地发布记录（含平台商品 ID）',{exact:true}).waitFor();assert.equal(await dialog.getByRole('button',{name:'删除连接',exact:true}).isEnabled(),true)
 assert.ok((await dialog.innerText()).includes('不会删除或下架 1688 平台上的商品'))
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});await page.screenshot({path:`${output}/delete-published-${width}.png`})}
 await dialog.getByRole('button',{name:'取消',exact:true}).click();await dialog.waitFor({state:'hidden'})
 busyWork=true
 await page.getByRole('button',{name:'删除 示例公司宠物用品有限公司',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'删除店铺连接',exact:true})
 await dialog.getByText(/执行中或结果待核对/).waitFor();assert.equal(await dialog.getByRole('button',{name:'删除连接',exact:true}).count(),0)
 await dialog.getByRole('button',{name:'知道了',exact:true}).click();await dialog.waitFor({state:'hidden'})
 busyWork=false
 await page.getByRole('button',{name:'删除 示例公司宠物用品有限公司',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'删除店铺连接',exact:true});await dialog.getByRole('button',{name:'删除连接',exact:true}).click();await dialog.waitFor({state:'hidden'})
 assert.ok(!rows.some(r=>r.id===ids[2]))
 await page.goto(`${base}?readonly=1`);await page.getByText('现货主店 · 自定义名称',{exact:true}).waitFor()
 assert.equal(await page.locator('.conn-actions button').count(),0);assert.equal(await page.getByRole('button',{name:'商品应用 Token 保存',exact:true}).count(),0)
 assert.deepEqual(errors,[])
 console.log(JSON.stringify({textButtonsFit:'ok',modalHeadingScoped:'ok',renameWithoutToken:'ok',deleteEntryVisible:'ok',disableBeforeDelete:'ok',publishedHistoryDeletion:'ok',busyWorkKept:'ok',readonly:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(p=>rm(p,{force:true})))}
