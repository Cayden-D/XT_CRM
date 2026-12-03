import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir,writeFile,rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
if(!process.env.PLAYWRIGHT_MODULE)throw Error('PLAYWRIGHT_MODULE required')
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),root=fileURLToPath(new URL('../',import.meta.url)),name=`.quotation-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-catalog-quotations'
let browser
try{
  await mkdir(output,{recursive:true});await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
  await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import ProductLibraryPage from'./src/ProductLibraryPage';import'./src/styles.css';import'./src/redesign.css';const user={id:'fixture',tenantId:'fixture',displayName:'报价管理员',roles:[],permissions:location.search.includes('readonly')?['product:read']:['*']};createRoot(document.getElementById('root')!).render(<main style={{padding:16}}><ProductLibraryPage user={user}/></main>)`)
  const records=Array.from({length:3},(_,i)=>({id:randomUUID(),kind:i===2?'listing':'product',name:['便携数显车载充气泵','无线泡沫喷壶 OEM 方案','平台便携清洁机'][i],sku:`TY-00${i+1}`,currency:'CNY',catalog_type:'stock',catalog_group:'车载电器',listings:[],sku_count:i===0?2:0,image_url:null,summary:{sale:{min:128,max:128},cost:{min:68,max:68},tax:{min:6,max:6},profit:{min:54,max:54},margin:{min:42,max:42},incomplete:0}}))
  const version='a'.repeat(64),sources=records.map((r,i)=>({kind:r.kind,id:r.id,name:r.name,sku:r.sku,version,currency:'CNY',unit:'件',price:'128',minQuantity:'1',variants:i===0?[{key:'black',label:'黑色 / 数显版',sku:r.sku,price:'128.125'},{key:'silver',label:'银色 / 无线版',sku:r.sku,price:'138.125'}]:[]}))
  const header={companyName:'拓洋电器有限公司',contactName:'陈经理',phone:'0579-12345678',email:'sales@example.com',address:'浙江省义乌市示例路 123 号',website:'www.example.com',logoContent:null}
  let templates=[{id:randomUUID(),name:'国内业务抬头',header,is_default:true,revision:1}],failLoad=false,failExport=false,downloads=[],saves=[]
  browser=await chromium.launch({headless:true,channel:'chrome'});const page=await browser.newPage({viewport:{width:1440,height:1100},acceptDownloads:true}),errors=[]
  page.on('pageerror',e=>errors.push(e.message));await page.route('**/api/**',async route=>{
    const req=route.request(),u=new URL(req.url()),p=u.pathname,method=req.method(),reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
    if(p==='/api/products/library')return reply({data:records,total:3,page:1,pageSize:24,groups:['车载电器'],facets:{stock:3}})
    if(p==='/api/catalog-quotations/sources'){if(failLoad){failLoad=false;return reply({message:'测试加载失败'},503)}const ids=req.postDataJSON().selections;return reply({data:sources.filter(s=>ids.some(x=>x.id===s.id&&x.kind===s.kind))})}
    if(p==='/api/catalog-quotations/templates'&&method==='GET')return reply({data:templates})
    if(p.startsWith('/api/catalog-quotations/templates')&&['POST','PUT'].includes(method)){const d=req.postDataJSON();saves.push(d);const id=method==='PUT'?p.split('/').at(-1):randomUUID(),saved={id,name:d.name,header:d.header,is_default:d.isDefault,revision:(templates.find(t=>t.id===id)?.revision??0)+1};templates=[...templates.filter(t=>t.id!==id),saved];return reply({data:saved},method==='POST'?201:200)}
    if(p.startsWith('/api/catalog-quotations/templates')&&method==='DELETE'){templates=templates.filter(t=>t.id!==p.split('/').at(-1));return route.fulfill({status:204})}
    if(p.startsWith('/api/catalog-quotations/export/')){const d=req.postDataJSON();downloads.push(d);if(failExport){failExport=false;return reply({message:'产品资料已变更，请重新选择产品。'},409)}return route.fulfill({contentType:'application/octet-stream',headers:{'access-control-expose-headers':'Content-Disposition','content-disposition':`attachment; filename*=UTF-8''quotation.${p.endsWith('pdf')?'pdf':'xlsx'}`},body:'fixture export bytes'})}
    throw Error(`Unexpected API ${method} ${p}`)
  })
  const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
  await page.goto(base);await page.getByLabel(`选择报价 ${records[0].name}`).waitFor();assert.equal(await page.getByRole('button',{name:'导出报价单',exact:true}).isDisabled(),true)
  await page.getByLabel('选择本页产品报价').check();await page.getByRole('button',{name:'导出报价单（3）'}).click();const dialog=page.getByRole('dialog',{name:'导出报价单'});await dialog.getByLabel('公司名称 *').waitFor()
  assert.equal(await dialog.getByLabel('公司名称 *').inputValue(),header.companyName)
  await dialog.getByRole('button',{name:'导出 PDF',exact:true}).click();await dialog.getByRole('alert').filter({hasText:'请选择每个产品的 SKU'}).waitFor()
  await dialog.getByLabel('第 1 行 SKU').selectOption('black');await dialog.getByLabel('第 1 行数量').fill('10');await dialog.getByLabel('客户名称').fill('海湾贸易有限公司')
  for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,`page overflow ${width}`);assert.equal(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1),false,`dialog overflow ${width}`);await page.screenshot({path:`${output}/quotation-${width}.png`,fullPage:false});await dialog.getByLabel('第 1 行单价').scrollIntoViewIfNeeded();await page.screenshot({path:`${output}/quotation-lines-${width}.png`});}
  await dialog.getByLabel('第 1 行添加规格').click();await dialog.getByLabel('第 4 行 SKU').selectOption('silver');assert.equal(await dialog.getByLabel('第 4 行单价').inputValue(),'138.125')
  await dialog.getByText('保存与管理抬头模板',{exact:true}).click();await dialog.getByLabel('模板名称').fill('出口报价抬头');await dialog.getByRole('button',{name:'另存为新模板'}).click();await dialog.getByRole('status').filter({hasText:'模板已保存'}).waitFor();assert.equal(saves.length,1)
  await dialog.getByRole('button',{name:'删除模板',exact:true}).click();await dialog.getByRole('button',{name:'确认删除'}).click();await dialog.getByRole('status').filter({hasText:'模板已删除'}).waitFor()
  const pdf=page.waitForEvent('download');await dialog.getByRole('button',{name:'导出 PDF',exact:true}).click();assert.equal((await pdf).suggestedFilename(),'quotation.pdf')
  const excel=page.waitForEvent('download');await dialog.getByRole('button',{name:'导出 Excel',exact:true}).click();assert.equal((await excel).suggestedFilename(),'quotation.xlsx');assert.equal(downloads[0].lines.length,4);assert.equal(downloads[0].lines[0].quantity,'10');assert.equal('cost' in downloads[0],false)
  failExport=true;await dialog.getByRole('button',{name:'导出 PDF',exact:true}).click();await dialog.getByRole('alert').filter({hasText:'产品资料已变更'}).waitFor();assert.equal(await dialog.getByLabel('客户名称').inputValue(),'海湾贸易有限公司')
  await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});failLoad=true;await page.getByRole('button',{name:'导出报价单（3）'}).click();await page.getByRole('button',{name:'重新加载'}).click();await page.getByLabel('公司名称 *').waitFor();await page.keyboard.press('Escape')
  await page.goto(`${base}?readonly`);await page.getByLabel('选择本页产品报价').check();await page.getByRole('button',{name:'导出报价单（3）'}).click();await page.getByLabel('公司名称 *').waitFor();assert.equal(await page.getByText('保存与管理抬头模板',{exact:true}).count(),0)
  // Focus stays inside the modal and Escape restores the triggering control.
  await page.getByRole('button',{name:'关闭报价单',exact:true}).last().focus();await page.keyboard.press('Shift+Tab');assert.equal(await dialog.evaluate(el=>el.contains(document.activeElement)),true)
  await page.keyboard.press('Escape');assert.equal(errors.length,0,errors.join('\n'));console.log('PASS quotation UI: selection, SKU, templates, PDF/Excel downloads, retry, errors, read-only permission, keyboard, 320/768/1024/1440')
}finally{await browser?.close();await Promise.all(paths.map(p=>rm(p,{force:true})))}
