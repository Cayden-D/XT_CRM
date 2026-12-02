import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {writeFile,rm,mkdir} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.queue-recovery-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-queue-recovery-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Collections from'./src/ProductCollectionsPage';import Queue from'./src/AgentQueueSettings';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={permissions:location.search.includes('readonly')?['collection:read','integration:read']:['*'],roles:[]};createRoot(document.getElementById('root')!).render(<main style={{padding:16,maxWidth:1400,margin:'auto'}}>{location.search.includes('queue')?<Queue user={user}/>:<Collections user={user}/>}</main>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],writes=[]
 let status='queued',failCancel=false,failDelete=false
 const id=randomUUID(),jobId=randomUUID(),title='跨境车载吸尘器',shop=randomUUID()
 page.on('pageerror',e=>errors.push(e.message));page.on('dialog',dialog=>dialog.accept())
 await page.route('**/api/**',async route=>{
  const req=route.request(),path=new URL(req.url()).pathname,reply=(data,code=200)=>route.fulfill({status:code,contentType:'application/json',body:JSON.stringify(data)})
  if(path===`/api/integrations/1688/agent/queue/${id}/cancel`){
   writes.push('cancel');assert.equal(req.postDataJSON().confirmed,true)
   if(failCancel){failCancel=false;return reply({error:'QUEUE_ACTIVE',message:'任务已经开始处理，请稍后核对'},409)}
   status='cancelled';return reply({data:{id:jobId,status}})
  }
  if(path==='/api/integrations/1688/agent/queue-jobs/retry'||path===`/api/integrations/1688/agent/queue-jobs/${jobId}/retry`){
   writes.push('retry');status='queued';return reply(path.endsWith(`${jobId}/retry`)?{data:{id:jobId,status}}:{data:{queued:[id],skipped:[]}})
  }
  if(path===`/api/product-collections/${id}`&&req.method()==='DELETE'){
   writes.push('delete');if(failDelete){failDelete=false;return reply({error:'QUEUE_ACTIVE',message:'发布结果待核对，暂不能删除'},409)}
   status='deleted';return route.fulfill({status:204})
  }
  if(path==='/api/product-collections'){
   const stage=status==='queued'?'queue':status==='failed'?'attention':'pending',exists=status!=='deleted'
   const data=exists?[{id,source:'1688',source_product_id:'1062666371285',source_url:'https://detail.1688.com/offer/1062666371285.html',title,main_image_url:null,processing_status:'collected',product_id:null,collected_at:new Date().toISOString(),updated_at:new Date().toISOString(),collector_name:'测试',queue_status:status,queue_message:status==='failed'?'任务已达到自动重试上限，请重新入队。':null,stage,variant_count:6,min_price:34.2,max_price:38}]:[]
   return reply({data,total:data.length,page:1,pageSize:24,facets:{all:data.length,pending:stage==='pending'?1:0,queue:stage==='queue'?1:0,attention:stage==='attention'?1:0,promoted:0,published:0}})
  }
  if(path==='/api/integrations/1688/agent/queue')return reply({data:{settings:[{id:shop,display_name:'本公司店铺',enabled:true}],jobs:[{id:jobId,collected_product_id:id,connection_id:shop,title,display_name:'本公司店铺',status,attempts:1,message:'等待处理',product_id:null,draft_id:null,updated_at:new Date().toISOString()}],total:1,page:1,pageSize:20}})
  if(path==='/api/users/team')return reply({data:{unlimited:true,credits:100,perListing:1}})
  throw new Error(`Unexpected API ${req.method()} ${path}`)
 })
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(base);await page.getByRole('button',{name:`取消排队 ${title}`,exact:true}).waitFor()
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/collection-${width}.png`,fullPage:true})
 }
 failCancel=true
 await page.getByRole('button',{name:`取消排队 ${title}`,exact:true}).click()
 await page.getByRole('alertdialog',{name:'取消这个商品的排队？'}).getByRole('button',{name:'取消排队',exact:true}).click()
 await page.getByRole('status').filter({hasText:'任务已经开始处理'}).waitFor();assert.equal(await page.locator('.goods-card').count(),1)
 await page.getByRole('button',{name:`取消排队 ${title}`,exact:true}).click()
 await page.getByRole('alertdialog').getByRole('button',{name:'取消排队',exact:true}).click()
 await page.getByRole('button',{name:`重新入队 ${title}`,exact:true}).waitFor()
 await page.getByRole('button',{name:`重新入队 ${title}`,exact:true}).click()
 await page.getByRole('button',{name:`取消排队 ${title}`,exact:true}).waitFor()
 failDelete=true
 await page.getByRole('button',{name:`删除 ${title}`,exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'删除记录',exact:true}).click()
 await page.getByRole('status').filter({hasText:'发布结果待核对'}).waitFor();assert.equal(await page.locator('.goods-card').count(),1,'delete failure does not replace the catalogue with a load error')
 await page.getByRole('button',{name:`删除 ${title}`,exact:true}).click();await page.getByRole('alertdialog').getByRole('button',{name:'删除记录',exact:true}).click()
 await page.getByRole('heading',{name:'采集第一件 1688 商品'}).waitFor()
 status='queued';await page.goto(`${base}?readonly`);await page.locator('.goods-card').waitFor()
 assert.equal(await page.getByRole('button',{name:`取消排队 ${title}`,exact:true}).count(),0)
 assert.equal(await page.getByRole('button',{name:`删除 ${title}`,exact:true}).count(),0)
 await page.goto(`${base}?queue`);await page.getByRole('button',{name:title,exact:true}).click()
 await page.getByRole('dialog',{name:'上架任务详情'}).getByRole('button',{name:'取消排队',exact:true}).click()
 await page.locator('.queue-state').filter({hasText:'已取消'}).waitFor()
 await page.getByRole('button',{name:title,exact:true}).click()
 await page.getByRole('dialog').getByRole('button',{name:'重新入队',exact:true}).click()
 await page.locator('.queue-state').filter({hasText:'排队中'}).waitFor()
 assert.deepEqual(errors,[]);assert.equal(writes.filter(w=>w==='cancel').length,3)
 console.log(JSON.stringify({cancelConfirmation:'ok',cancelError:'ok',singleRetry:'ok',deleteQueued:'ok',deleteErrorPreservesCards:'ok',queuePage:'ok',readonly:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
