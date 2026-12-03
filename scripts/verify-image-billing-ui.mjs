import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.image-billing-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-image-billing-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Credits from'./src/TeamCreditsPage';import Teams from'./src/TeamsAdmin';import Queue from'./src/AgentQueueSettings';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={permissions:['*'],roles:[]};createRoot(document.getElementById('root')!).render(<main style={{padding:16,maxWidth:1400,margin:'auto'}}>{location.search.includes('teams')?<Teams/>:location.search.includes('queue')?<Queue user={user}/>:<Credits/>}</main>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],unexpected=[]
 let fail=false,balance=25
 page.on('pageerror',e=>errors.push(e.message))
 const entries=[{id:'refund',reason:'refund',delta:20,balance_after:25,note:'平台拒绝发布，按原扣费退回积分',created_at:'2026-12-03T01:00:00Z',actor_name:'业务员',product_title:'无线充气泵'}, {id:'debit',reason:'publish',delta:-20,balance_after:5,note:'改动图片 10 张 × 2 积分',created_at:'2026-12-03T00:00:00Z',actor_name:'业务员',product_title:'无线充气泵'}]
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname,reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)})
  assert.equal(req.method(),'GET','this check must not perform writes')
  if(path==='/api/users/team/credits'){
   if(fail){fail=false;return reply({message:'测试积分暂不可用'},503)}
   return reply({data:{name:'本公司',unlimited:false,credits:balance,perImage:2,ledger:entries,total:2,page:1,pageSize:20}})
  }
  if(path==='/api/users/team')return reply({data:{unlimited:false,credits:balance,perImage:2}})
  if(path==='/api/users/teams')return reply({data:[{ownerId:randomUUID(),name:'本公司',email:'fixture@example.test',status:'active',unlimited:false,members:2,textModel:'qwen3.8-flash',imageModel:'gpt-image-2',credits:balance,ledger:entries}],perImage:2,textModels:['qwen3.8-flash'],imageModels:[{id:'gpt-image-2',name:'GPT-Image-2'}]})
  if(path==='/api/integrations/1688/agent/queue')return reply({data:{settings:[],jobs:[],page:1,pageSize:20,total:0}})
  unexpected.push(path);return reply({data:[]})
 })
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(base);await page.getByRole('heading',{name:'我的积分',exact:true}).waitFor()
 await page.getByText('改动图片 10 张 × 2 积分',{exact:true}).waitFor()
 assert.match(await page.locator('.team-credits-summary').innerText(),/2.*积分 \/ 张（主图、详情、SKU）/s)
 assert.ok((await page.locator('.team-credits-table').innerText()).includes('-20'))
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/credits-${width}.png`,fullPage:true})
 }
 fail=true;await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByRole('alert').waitFor()
 await page.getByRole('button',{name:'刷新',exact:true}).click();await page.getByRole('alert').waitFor({state:'hidden'})
 await page.goto(`${base}?teams`);await page.getByLabel('本公司 文字模型').waitFor()
 assert.match(await page.locator('.teams-admin').innerText(),/每张 2 积分/)
 await page.goto(`${base}?queue`);await page.locator('.queue-credits').waitFor()
 assert.match(await page.locator('.queue-credits').innerText(),/每张 2 积分（主图、详情、SKU）/)
 balance=1;await page.reload();await page.locator('.queue-credits.low').waitFor()
 assert.match(await page.locator('.queue-credits').innerText(),/需改图的新任务会停下/)
 assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[])
 console.log(JSON.stringify({perImageRate:'ok',twentyCreditExample:'ok',refundDetail:'ok',teamAdmin:'ok',queueRate:'ok',lowBalance:'ok',readRetry:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
