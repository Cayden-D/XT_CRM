import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),root=fileURLToPath(new URL('../',import.meta.url)),name=`.customer-products-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-customer-products-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 const buyer=randomUUID(),shop=randomUUID(),product=randomUUID(),A='9007199254740993123'
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import Panel from'./src/PurchaseHistoryPanel';import Customers from'./src/CustomerOpsPage';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={permissions:location.search.includes('noaccess')?['product:read']:location.search.includes('readonly')?['customer_ops:read']:['*'],roles:[]};createRoot(document.getElementById('root')!).render(<main style={{padding:16,maxWidth:1200,margin:'auto'}}>{location.search.includes('entry')?<Customers user={user} view="list"/>:<Panel user={user} scope={{kind:location.search.includes('reverse')?'product':'customer',id:location.search.includes('reverse')?'${product}':'${buyer}'}}/>}</main>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],unexpected=[],requests=[],writes=[]
 let fail=false,conflict=false,bound=false,revision=0
 const rows=Array.from({length:13},(_,i)=>({connection_id:shop,shop:'本公司旗舰店',offer_id:i===0?A:String(700000+i),name:i===0?'无线数显充气泵':'配件组合 '+i,skus:['黑色：标准款','白色：升级款'],order_count:3,quantity:8,amount:80,first_order_at:'2026-09-01T01:00:00Z',last_order_at:'2026-12-02T01:00:00Z',refunded_orders:i===0?1:0,product_id:null,product_name:null,listing_id:null,binding_source:'none',binding_revision:0}))
 const customer={id:buyer,connection_id:shop,buyer_tail:'123456',buyer_nick:null,name:'客户甲',wangwang_id:null,phone:null,wechat:null,email:null,qq:null,address:null,member_identity:null,purchase_type:null,sales_channels:[],cycle_mode:'system',cycle_days:null,note:null,account_id:null,owner_agent_id:null,owner_source:null,revision:1,paid_orders:3,paid_amount:80,avg_order_amount:26.67,first_paid_at:'2026-09-01T00:00:00Z',last_paid_at:'2026-12-02T00:00:00Z',avg_interval_days:null,inquiry_days:1,last_chat_at:null,unpaid_order_id:null,unpaid_amount:null,unpaid_placed_at:null,cycle:30,cycle_known:false,followups:0,last_followup:null,next_follow_up_at:null,tag_ids:[],customer_type:'returning',level:'normal',price_tier:'low',overdue:false,overdue_at:null,pool:null,due_reason:null,last_followup_at:null,attachments:0}
 page.on('pageerror',e=>errors.push(e.message))
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname,reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)})
  requests.push({method:req.method(),path,status:url.searchParams.get('status'),from:url.searchParams.get('from'),to:url.searchParams.get('to')})
  if(path==='/api/customer-ops/options')return reply({data:{shops:[{id:shop,display_name:'本公司旗舰店',status:'connected'}],tags:[],memberIdentities:[],salesChannels:[],offlineCustomers:0}})
  if(path==='/api/customer-ops/customers')return reply({data:[customer],total:1,online:1})
  if(path===`/api/customer-ops/customers/${buyer}`)return reply({data:{customer,followups:[],orders:[],chats:[],account:null}})
  if(path==='/api/customer-ops/agents')return reply({data:[]})
  if(path.endsWith('/attachments'))return reply({data:[],limits:{image:{count:10,bytes:2000000},file:{count:10,bytes:1000000}}})
  if(path==='/api/customer-products/catalog-options')return reply({data:[{id:product,name:'OEM 数显充气泵',sku:'OEM-01',catalog_type:'oem'}]})
  if(path.startsWith('/api/customer-products/bindings/')){
   const body=req.postDataJSON();assert.equal(body.confirmed,true);writes.push(body)
   if(conflict){conflict=false;return reply({error:'BINDING_CONFLICT',message:'关联已经变化，请刷新后重新选择。'},409)}
   assert.equal(body.revision,revision);revision++;bound=Boolean(body.productId);return reply({data:{revision}})
  }
  if(path.startsWith('/api/customer-products/')){
   if(fail){fail=false;return reply({message:'测试购买记录暂不可用'},503)}
   const reverse=path.includes('/products/'+product+'/customers'),isOrders=path.endsWith('/orders')
   let data=isOrders?[{order_uuid:randomUUID(),order_id:'880001',connection_id:shop,shop:'本公司旗舰店',status:'success',placed_at:'2026-12-01T04:00:00Z',paid_at:'2026-12-01T04:10:00Z',order_refund_amount:10,order_count:1,quantity:2,amount:20,first_order_at:'2026-12-01T04:00:00Z',last_order_at:'2026-12-01T04:00:00Z',items:[{offer_id:A,name:'无线数显充气泵',sku:'黑色标准款',quantity:2,amount:20}]}]:reverse?[{buyer_id:buyer,connection_id:shop,shop:'本公司旗舰店',name:'客户甲',order_count:3,quantity:8,amount:80,first_order_at:'2026-09-01T01:00:00Z',last_order_at:'2026-12-02T01:00:00Z',refunded_orders:1,product_count:1}]:rows.map((r,i)=>i===0?{...r,product_id:bound?product:null,product_name:bound?'OEM 数显充气泵':null,binding_source:bound?'manual':'none',binding_revision:revision}:r)
   const search=url.searchParams.get('search');if(search)data=data.filter(r=>r.name.includes(search)||r.offer_id?.includes(search))
   if(url.searchParams.get('status')==='unpaid')data=[]
   const pageNo=Number(url.searchParams.get('page')??1),size=Number(url.searchParams.get('pageSize')??10),total=data.length
   return reply({data:data.slice((pageNo-1)*size,pageNo*size),total,page:pageNo,pageSize:size,summary:{order_count:3,quantity:8,amount:80,customers:1,products:13,refunded_orders:1},gaps:{unidentified_items:1,unlinked_orders:0},shops:[{id:shop,display_name:'本公司旗舰店',status:'reauthorize',history_days:90,orders_synced_from:'2026-09-01T00:00:00Z',orders_synced_until:'2026-12-02T00:00:00Z'}]})
  }
  unexpected.push(path);return reply({data:[]})
 })
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(base);await page.getByText('无线数显充气泵',{exact:true}).waitFor()
 for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/purchases-${width}.png`,fullPage:true})}
 await page.getByRole('button',{name:'下一页',exact:true}).click();await page.getByText('配件组合 12',{exact:true}).waitFor()
 await page.getByRole('button',{name:'上一页',exact:true}).click();await page.getByText('无线数显充气泵',{exact:true}).waitFor()
 await page.getByRole('button',{name:'查看订单',exact:true}).first().click();await page.getByRole('region',{name:'关联订单记录'}).waitFor();await page.getByText('订单退款合计 ¥10.00（未分摊到上述商品）',{exact:true}).waitFor();await page.getByRole('button',{name:'收起订单'}).click()
 await page.getByRole('button',{name:'关联产品',exact:true}).first().click();await page.getByLabel('查找关联产品').fill('OEM');await page.getByRole('radio',{name:'OEM 数显充气泵 OEM-01'}).check()
 conflict=true;await page.getByRole('button',{name:'确认关联',exact:true}).click();await page.getByText('关联已经变化，请刷新后重新选择。',{exact:true}).waitFor()
 await page.getByRole('button',{name:'关闭历史商品关联'}).click();await page.getByRole('button',{name:'刷新购买关联'}).click();await page.getByRole('button',{name:'关联产品',exact:true}).first().click()
 await page.getByRole('radio',{name:'OEM 数显充气泵 OEM-01'}).check();await page.getByRole('button',{name:'确认关联',exact:true}).click();await page.getByText('系统产品：OEM 数显充气泵（历史关联）',{exact:true}).waitFor()
 await page.getByRole('button',{name:'调整关联',exact:true}).click();await page.getByRole('radio',{name:'不关联系统产品',exact:true}).check();await page.getByRole('button',{name:'确认解除关联',exact:true}).click();await page.getByRole('status').filter({hasText:'产品关联已保存'}).waitFor()
 await page.getByLabel('购买记录订单口径').selectOption('unpaid');await page.getByText('当前筛选下没有可识别商品 ID 的购买记录。',{exact:true}).waitFor()
 await page.getByLabel('购买记录订单口径').selectOption('paid');await page.getByLabel('搜索购买记录').fill('不存在');await page.getByText('当前筛选下没有可识别商品 ID 的购买记录。',{exact:true}).waitFor()
 await page.getByLabel('搜索购买记录').fill('');await page.getByText('无线数显充气泵',{exact:true}).waitFor()
 await page.getByLabel('购买记录起始日期').fill('2026-12-01');await page.getByLabel('购买记录截止日期').fill('2026-12-02');await page.getByText('无线数显充气泵',{exact:true}).waitFor();assert.ok(requests.some(r=>r.from==='2026-12-01'&&r.to==='2026-12-02'))
 fail=true;await page.getByRole('button',{name:'刷新购买关联'}).click();await page.getByRole('alert').waitFor();await page.getByRole('button',{name:'重试购买记录'}).click();await page.getByText('无线数显充气泵',{exact:true}).waitFor()
 await page.goto(`${base}?reverse`);await page.getByText('客户甲',{exact:true}).waitFor();await page.getByRole('button',{name:'查看订单',exact:true}).click();await page.getByRole('region',{name:'关联订单记录'}).waitFor()
 await page.getByRole('button',{name:'已购产品',exact:true}).click();await page.getByRole('heading',{name:'客户甲的已购产品'}).waitFor();await page.getByRole('button',{name:'返回购买客户'}).click();await page.getByRole('heading',{name:'购买客户',exact:true}).waitFor()
 await page.goto(`${base}?readonly`);await page.getByText('无线数显充气泵',{exact:true}).waitFor();assert.equal(await page.getByRole('button',{name:'关联产品',exact:true}).count(),0)
 const before=requests.length;await page.goto(`${base}?noaccess`);assert.equal(await page.locator('.cp-panel').count(),0);assert.equal(requests.length,before)
 await page.goto(`${base}?entry`);await page.getByRole('button',{name:'资料',exact:true}).click();await page.getByRole('dialog').getByRole('heading',{name:'已购产品',exact:true}).waitFor();await page.getByText('无线数显充气泵',{exact:true}).waitFor()
 assert.equal(writes.length,3);assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[])
 console.log(JSON.stringify({customerEntry:'ok',purchaseRows:'ok',paging:'ok',orderDrilldown:'ok',refundLabel:'ok',historicalBinding:'ok',bindingConflict:'ok',unlink:'ok',filters:'ok',readRetry:'ok',reverseCustomers:'ok',readonly:'ok',noPermissionNoRequest:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
