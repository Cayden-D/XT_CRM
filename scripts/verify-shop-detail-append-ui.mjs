import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.detail-append-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-shop-detail-append-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Component from'./src/ShopDetailAppendTemplates';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';createRoot(document.getElementById('root')!).render(<main className="settings-sections" style={{maxWidth:1100,margin:'auto',padding:16}}><Component editable={!location.search.includes('readonly')}/></main>)`)
 const image=n=>({id:randomUUID(),name:n,url:`https://fixture.invalid/${encodeURIComponent(n)}.svg`,width:790,height:1600,enabled:true})
 let shops=[{id:randomUUID(),display_name:'本公司现货店铺',status:'connected',enabled:false,revision:1,images:[image('公司信息'),image('实力展示')]},{id:randomUUID(),display_name:'OEM 定制店铺',status:'connected',enabled:false,revision:0,images:[]}],fail=false,failLoad=false,uploads=0,writes=[]
 browser=await chromium.launch({channel:'chrome',headless:true});const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[]
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('https://fixture.invalid/**',route=>route.fulfill({contentType:'image/svg+xml',body:`<svg xmlns="http://www.w3.org/2000/svg" width="790" height="1600"><rect width="790" height="1600" fill="#e4edf1"/><text x="55" y="130" fill="#23455b" font-size="44">${decodeURIComponent(new URL(route.request().url()).pathname).slice(1,-4)}</text><rect x="55" y="220" width="680" height="420" fill="#b8cdd6"/><rect x="55" y="710" width="680" height="680" fill="#c8dae2"/></svg>`}))
 await page.route('**/api/**',async route=>{
  const req=route.request(),p=new URL(req.url()).pathname,reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
  if(p==='/api/integrations/1688/detail-append'){if(failLoad){failLoad=false;return reply({message:'店铺模板加载失败'},503)}return reply({data:shops})}
  const id=p.split('/')[5],shop=shops.find(s=>s.id===id);assert.ok(shop,p)
  const data=req.postDataJSON();assert.equal(data.revision,shop.revision)
  if(fail){fail=false;return reply({message:'模板已被其他人修改，请刷新重试。'},409)}
  if(req.method()==='POST'){assert.ok(data.content);uploads++;shop.images.push(image(data.name));shop.revision++;return reply({data:shop},201)}
  assert.equal(req.method(),'PUT');writes.push({id,...data});shop.images=data.images.map(i=>({...shop.images.find(s=>s.id===i.id),...i}));shop.enabled=data.enabled;shop.revision++;return reply({data:shop})
 })
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(base);const a=page.locator('.sda-shop').filter({hasText:'本公司现货店铺'}),b=page.locator('.sda-shop').filter({hasText:'OEM 定制店铺'})
 await a.locator('summary').first().click();await a.getByLabel('启用追加',{exact:true}).check();await a.getByRole('button',{name:'下移追加图片 1',exact:true}).click()
 await a.getByRole('button',{name:'保存此店铺',exact:true}).click();await a.getByRole('status').waitFor();assert.equal(writes[0].images[0].name,'实力展示');assert.equal(shops[1].enabled,false)
 await a.locator('.sda-preview summary').click()
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/detail-template-${width}.png`,fullPage:true})}
 await b.locator('summary').first().click();await b.locator('input[type=file]').setInputFiles({name:'定制说明.png',mimeType:'image/png',buffer:Buffer.from('fixture image')})
 await b.getByRole('status').waitFor();assert.equal(uploads,1);assert.equal(shops[1].images[0].name,'定制说明');assert.equal(shops[0].images.length,2)
 await b.getByLabel('启用追加',{exact:true}).check();fail=true;await b.getByRole('button',{name:'保存此店铺',exact:true}).click();await b.getByRole('alert').waitFor();assert.equal(await b.getByLabel('启用追加',{exact:true}).isChecked(),true)
 await b.getByRole('button',{name:'保存此店铺',exact:true}).click();await b.getByRole('status').waitFor();assert.equal(shops[1].enabled,true)
 await b.getByRole('button',{name:'移除追加图片 1',exact:true}).click();assert.equal(await b.getByLabel('启用追加',{exact:true}).isChecked(),false);await b.getByRole('button',{name:'保存此店铺',exact:true}).click();await b.getByRole('status').waitFor();assert.equal(shops[1].images.length,0)
 await page.goto(`${base}?readonly`);await a.locator('summary').first().click();assert.equal(await page.getByRole('button',{name:'上传追加图片'}).count(),0);assert.equal(await a.getByLabel('启用追加',{exact:true}).isDisabled(),true)
 failLoad=true;await page.getByRole('button',{name:'刷新详情追加模板'}).click();await page.getByRole('alert').waitFor();await page.getByRole('button',{name:'刷新详情追加模板'}).click();await a.waitFor()
 assert.deepEqual(errors,[]);console.log('PASS shop detail append UI: isolated shop forms, ordered images, upload, enable, delete, readonly, failed-save retention/retry, reload, 320/768/1024/1440')
}finally{await browser?.close();await Promise.all(paths.map(p=>rm(p,{force:true})))}
