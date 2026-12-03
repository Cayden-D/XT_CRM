import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
process.env.ALI1688_APP_KEY='purchase-product-app';process.env.ALI1688_APP_SECRET='fixture-product-secret'
process.env.ALI1688_PERFORMANCE_APP_KEY='purchase-perf-app';process.env.ALI1688_PERFORMANCE_APP_SECRET='fixture-perf-secret';process.env.ALI1688_PERFORMANCE_REDIRECT_URI='https://fixture.local/perf'
process.env.ALI1688_TOKEN_ENCRYPTION_KEY='56'.repeat(32)
const [{buildApp},{db},{saveConnection},{purchaseHistory}]=await Promise.all([import('../server/app.js'),import('../server/db.js'),import('../server/integrations/1688.js'),import('../server/integrations/customer-purchases.js')])
const app=await buildApp(),tenants:string[]=[],originalFetch=globalThis.fetch
let liveCalls=0
globalThis.fetch=async()=>{liveCalls++;throw new Error('This suite must not call any external service')}
try{
 for(let i=0;i<2;i++)tenants.push((await db.query('INSERT INTO tenants(name,slug)VALUES($1,$2)RETURNING id',['purchase fixture',`purchase-${randomUUID()}`])).rows[0].id)
 const t=tenants[0],other=tenants[1],actor=(await db.query("INSERT INTO users(tenant_id,email,display_name,status)VALUES($1,$2,'购买关联测试','active')RETURNING id",[t,`${randomUUID()}@fixture.test`])).rows[0].id
 const grant=(aliId:string)=>({access_token:'fixture',expires_in:36000,aliId})
 const sc1=await saveConnection(t,actor,grant('111111')),sc2=await saveConnection(t,actor,grant('222222'))
 const pc1=await saveConnection(t,actor,grant('111111'),Date.now(),'performance'),pc2=await saveConnection(t,actor,grant('222222'),Date.now(),'performance'),pc3=await saveConnection(t,actor,grant('333333'),Date.now(),'performance')
 const foreign=await saveConnection(other,actor,grant('999999'),Date.now(),'performance')
 const product=async(tenant:string,name:string,type='stock',status='active')=>(await db.query('INSERT INTO products(tenant_id,sku,name,base_price,status,catalog_type)VALUES($1,$2,$3,10,$4,$5)RETURNING id',[tenant,randomUUID(),name,status,type])).rows[0].id as string
 const p1=await product(t,'本公司充气泵'),p2=await product(t,'OEM 方案','oem'),p3=await product(other,'其他租户产品'),inactive=await product(t,'已停用产品','other','inactive')
 const A='9007199254740993123',H='777999'
 const listing=async(shop:string,offer:string,p:string|null)=>(await db.query("INSERT INTO integration_1688_listings(tenant_id,connection_id,offer_id,product_id,title,status,snapshot)VALUES($1,$2,$3,$4,'目录商品','published','{}')RETURNING id",[t,shop,offer,p])).rows[0].id as string
 const l1=await listing(sc1.id,A,p1);await listing(sc2.id,A,p2)
 const buyer=async(shop:string,uid:string,name:string,tenant=t)=>{
  const id=(await db.query('INSERT INTO perf_buyers(tenant_id,connection_id,buyer_key,open_uid)VALUES($1,$2,$3,$3)RETURNING id',[tenant,shop,uid])).rows[0].id as string
  await db.query('INSERT INTO perf_buyer_identities(connection_id,open_uid,buyer_id)VALUES($1,$2,$3)',[shop,uid,id])
  await db.query('INSERT INTO cust_profiles(buyer_id,tenant_id,name)VALUES($1,$2,$3)',[id,tenant,name]);return id
 }
 const bob=await buyer(pc1.id,'same-uid','客户甲'),alice=await buyer(pc1.id,'alice','客户乙'),bob2=await buyer(pc2.id,'same-uid','另一店客户'),charlie=await buyer(pc3.id,'charlie','未连接商品应用的店铺客户'),foreignBuyer=await buyer(foreign.id,'foreign','其他租户客户',other)
 await db.query('INSERT INTO perf_buyer_identities(connection_id,open_uid,buyer_id)VALUES($1,$2,$3)',[pc1.id,'bob-alt',bob])
 let seq=880000
 const item=(productId:string|null,quantity:unknown,amount:unknown,name='订单历史商品',sku='黑色')=>({productId,name,quantity,amount,sku})
 const order=async(shop:string,uid:string,items:object[],status='success',paid=true,refund=0,day='2026-12-01',tenant=t)=>{const id=String(seq++);await db.query(`INSERT INTO perf_orders(tenant_id,connection_id,order_id,buyer_open_uid,status,total_amount,refund_amount,placed_at,paid_at,items)VALUES($1,$2,$3,$4,$5,100,$6,$7,$8,$9)`,[tenant,shop,id,uid,status,refund,`${day}T04:00:00Z`,paid?`${day}T04:10:00Z`:null,JSON.stringify(items)]);return id}
 await order(pc1.id,'same-uid',[item(A,2,20),item(H,1,15,'旧款配件','旧规格')])
 await order(pc1.id,'bob-alt',[item(A,3,30,'新名称商品','白色')],'waitbuyerreceive',true,10,'2026-12-02')
 await order(pc1.id,'same-uid',[item(A,100,1000)],'waitbuyerpay',false)
 await order(pc1.id,'same-uid',[item(A,200,2000)],'cancel',true,2000)
 await order(pc1.id,'same-uid',[item(null,1,10,'没有商品ID')])
 await order(pc1.id,'same-uid',[item(A,1,10),item(A,2,20)])
 await order(pc1.id,'alice',[item(A,4,40)])
 await order(pc1.id,'unidentified',[item(A,5,50)])
 await order(pc2.id,'same-uid',[item(A,90,900)])
 await order(pc3.id,'charlie',[item(H,88,880)])
 await order(foreign.id,'foreign',[item(A,999,9999)],'success',true,0,'2026-12-01',other)
 const auth=(permissions=['*'],tenant=t)=>({authorization:`Bearer ${app.jwt.sign({sub:actor,tenantId:tenant,email:'fixture',displayName:'fixture',roles:[],permissions})}`})
 const api=(url:string,permissions=['*'],tenant=t)=>app.inject({method:'GET',url:`/api/customer-products${url}`,headers:auth(permissions,tenant)})
 const bind=(shop:string,offerId:string,productId:string|null,revision:number,permissions=['*'])=>app.inject({method:'PUT',url:`/api/customer-products/bindings/${shop}/${offerId}`,headers:auth(permissions),payload:{productId,revision,confirmed:true}})
 const defaults={status:'paid' as const,search:'',page:1,pageSize:10}
 // Direct call preserves SQL diagnostics if a fixture exposes a query defect.
 const first=await purchaseHistory(t,{kind:'customer',id:bob},defaults,'products',true)
 assert.equal(first.total,2);assert.equal(first.gaps.unidentified_items,1)
 const bought=first.data.find(r=>r.offer_id===A)!
 assert.deepEqual([bought.order_count,bought.quantity,bought.amount,bought.refunded_orders,bought.product_id,bought.binding_source],[3,8,80,1,p1,'platform'])
 assert.deepEqual(new Set(bought.skus),new Set(['黑色','白色']));assert.equal(bought.name,'新名称商品')
 assert.equal(first.data.find(r=>r.offer_id===H)!.binding_source,'none')
 assert.equal((await api(`/customers/${bob}/products?pageSize=1&page=2`)).json().total,2)
 assert.equal((await api(`/customers/${bob}/products?pageSize=1&page=99`)).json().page,2)
 assert.equal((await api(`/customers/${bob}/products?search=${encodeURIComponent('白色')}`)).json().data[0].quantity,3)
 assert.equal((await api(`/customers/${bob}/products?status=unpaid`)).json().data[0].quantity,100)
 assert.equal((await api(`/customers/${bob}/products?status=closed`)).json().data[0].quantity,200)
 assert.equal((await api(`/customers/${bob}/products?status=refunded`)).json().summary.order_count,2)
 assert.equal((await api(`/customers/${bob}/products?from=2026-12-02&to=2026-12-02`)).json().summary.order_count,1)
 assert.equal((await api(`/customers/${bob}/products?from=2026-02-30`)).statusCode,400)
 assert.equal((await api(`/customers/${bob}/products?from=2026-12-03&to=2026-12-01`)).statusCode,400)
 const ownOrders=(await api(`/customers/${bob}/products/${A}/orders`)).json();assert.equal(ownOrders.total,3)
 assert.ok(ownOrders.data.every((o:any)=>o.items.every((i:any)=>i.offer_id===A)),'drilldown excludes other products of the same order')
 assert.equal(ownOrders.data.find((o:any)=>o.order_refund_amount>0).order_refund_amount,10)
 const reverse=(await api(`/products/${p1}/customers`)).json();assert.equal(reverse.total,2);assert.equal(reverse.gaps.unlinked_orders,1)
 assert.equal(reverse.data.find((r:any)=>r.buyer_id===bob).quantity,8)
 assert.ok(!reverse.data.some((r:any)=>r.buyer_id===bob2||r.buyer_id===foreignBuyer))
 assert.equal((await api(`/products/${p1}/customers?search=${encodeURIComponent('客户乙')}`)).json().total,1)
 assert.equal((await api(`/listings/${l1}/customers`)).json().total,2)
 assert.equal((await api(`/products/${p1}/customers/${bob2}/orders`)).json().total,0)
 assert.equal((await api(`/products/${p1}/customers/${foreignBuyer}/orders`)).statusCode,404)
 assert.equal((await api(`/customers/${bob}/products`,['product:read'])).statusCode,403)
 assert.equal((await api(`/products/${p1}/customers`,['customer_ops:read'])).statusCode,403)
 assert.equal((await api(`/customers/${bob}/products`,['customer_ops:read'],other)).statusCode,404)
 assert.equal((await api(`/products/${p3}/customers`)).statusCode,404)
 const hidden=(await api(`/customers/${bob}/products`,['customer_ops:read'])).json().data
 assert.ok(hidden.every((r:any)=>r.product_id===null&&r.product_name===null&&r.listing_id===null&&r.binding_source==='hidden'))
 assert.equal((await bind(pc1.id,H,p2,0,['customer_ops:read'])).statusCode,403)
 assert.equal((await bind(foreign.id,H,p2,0)).statusCode,404)
 assert.equal((await bind(pc1.id,H,p3,0)).statusCode,404)
 assert.equal((await bind(pc1.id,H,inactive,0)).statusCode,404)
 assert.equal((await bind(pc1.id,'123123',p2,0)).statusCode,404)
 assert.equal((await bind(pc1.id,A,p2,0)).statusCode,409)
 assert.equal((await bind(pc1.id,H,p2,0)).statusCode,200)
 assert.equal((await bind(pc1.id,H,p1,0)).statusCode,409)
 const orderSnapshot=(await db.query("SELECT md5(string_agg(items::text,'' ORDER BY id)) AS hash FROM perf_orders WHERE tenant_id=$1",[t])).rows[0].hash
 const concurrent=await Promise.all([bind(pc1.id,H,p2,1),bind(pc1.id,H,p1,1)])
 assert.deepEqual(concurrent.map(r=>r.statusCode).sort(),[200,409])
 // Normalize after the concurrency race, then exercise tombstone revisions and reverse lookup.
 assert.equal((await bind(pc1.id,H,null,2)).statusCode,200)
 assert.equal((await bind(pc1.id,H,p2,2)).statusCode,409)
 assert.equal((await bind(pc1.id,H,p2,3)).statusCode,200)
 const manual=(await api(`/customers/${bob}/products?search=${H}`)).json().data[0];assert.equal(manual.product_id,p2);assert.equal(manual.binding_source,'manual')
 const reverse2=(await api(`/products/${p2}/customers`)).json();assert.equal(reverse2.total,2)
 assert.equal(reverse2.data.find((r:any)=>r.buyer_id===bob).quantity,1)
 assert.ok(!reverse2.data.some((r:any)=>r.buyer_id===charlie),'same offer ID from an unrelated shop is not linked')
 const liveTarget=await product(t,'新平台关联产品')
 const liveH=await listing(sc1.id,H,liveTarget)
 assert.equal((await api(`/customers/${bob}/products?search=${H}`)).json().data[0].binding_source,'platform')
 assert.equal((await api(`/products/${p2}/customers`)).json().total,1,'a new platform binding overrides the historical mapping')
 await db.query('DELETE FROM integration_1688_listings WHERE id=$1',[liveH])
 assert.equal((await db.query("SELECT md5(string_agg(items::text,'' ORDER BY id)) AS hash FROM perf_orders WHERE tenant_id=$1",[t])).rows[0].hash,orderSnapshot,'binding never rewrites order snapshots')
 await order(pc1.id,'same-uid',[item(H,'bad',null)])
 const incomplete=(await api(`/customers/${bob}/products?search=${H}`)).json().data[0];assert.equal(incomplete.quantity,null);assert.equal(incomplete.amount,null)
 const options=await api(`/catalog-options?search=OEM`);assert.deepEqual(options.json().data.map((r:any)=>r.id),[p2])
 const frequent=await buyer(pc1.id,'frequent','历史复购客户')
 for(let i=0;i<25;i++)await order(pc1.id,'frequent',[item(A,1,10)])
 const allHistory=(await api(`/customers/${frequent}/products`)).json()
 assert.equal(allHistory.data[0].order_count,25,'purchase totals are not limited to the twenty recent orders')
 const historyOrders=(await api(`/customers/${frequent}/products/${A}/orders?pageSize=10&page=3`)).json()
 assert.equal(historyOrders.total,25);assert.equal(historyOrders.data.length,5)
 assert.equal((await api(`/customers/${bob}/products?search=${encodeURIComponent('本公司充气泵')}`,['customer_ops:read'])).json().total,0,'catalog names cannot be inferred without catalog permission')
 const audit=(await db.query("SELECT after_data FROM audit_logs WHERE tenant_id=$1 AND action='customer.product.bind'",[t])).rows
 assert.equal(audit.length,4);assert.equal(liveCalls,0)
 console.log(JSON.stringify({customerProducts:'ok',reverseCustomers:'ok',wholeHistory:'ok',identityAliases:'ok',largeProductIds:'ok',shopIsolation:'ok',tenantIsolation:'ok',catalogPermissions:'ok',historicalBinding:'ok',platformPriority:'ok',concurrency:'ok',unbindRevision:'ok',orderDrilldown:'ok',refundNotAllocated:'ok',statusFilters:'ok',dateFilters:'ok',paging:'ok',missingValues:'ok',noPlatformWrites:true}))
}finally{globalThis.fetch=originalFetch;for(const t of tenants){await db.query('DELETE FROM audit_logs WHERE tenant_id=$1',[t]);await db.query('DELETE FROM tenants WHERE id=$1',[t])}await app.close();await db.end()}
