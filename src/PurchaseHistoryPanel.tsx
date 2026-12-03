import { useEffect,useRef,useState } from 'react'
import { AlertCircle,ArrowLeft,Link2,LoaderCircle,RefreshCw,Search,X } from 'lucide-react'
import type { SessionUser } from './api'
import { has } from './navigation'
import Pagination,{useDebounced} from './Pagination'
import { bindingOptions,getPurchasePage,purchasePath,savePurchaseBinding,type OrderRow,type ProductOption,type PurchaseFilters,type PurchasePage,type PurchaseRow,type PurchaseScope,type PurchaseStatus } from './customerPurchasesApi'
import './customerPurchases.css'
const statusNames:Record<PurchaseStatus,string>={paid:'已付款（不含关闭）',all:'全部下单记录',unpaid:'未付款',closed:'已关闭 / 已终止',refunded:'有退款的订单'}
const orderNames:Record<string,string>={success:'交易成功',waitbuyerpay:'待付款',waitbuyerrepayment:'待还款',waitsellersend:'待发货',waitbuyerreceive:'待收货',cancel:'已关闭',terminated:'已终止',confirm_goods_but_not_fund:'已收货待到账',send_goods_but_not_fund:'已发货待到账'}
const money=(n:number|null)=>n==null?'未记录':`¥${n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})}`
const number=(n:number|null)=>n==null?'未记录':n.toLocaleString('zh-CN')
const date=(v:string|null)=>v?new Date(v).toLocaleDateString('zh-CN'):'尚未同步'
const message=(e:unknown)=>e instanceof Error?e.message:'购买记录读取失败。'
function usePage<T>(path:string,filters:PurchaseFilters,refresh:number){
 const [data,setData]=useState<PurchasePage<T>|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(true)
 const key=JSON.stringify(filters)
 useEffect(()=>{const controller=new AbortController();setLoading(true);setError('');setData(null)
  getPurchasePage<T>(path,JSON.parse(key),controller.signal).then(r=>{if(!controller.signal.aborted)setData(r)}).catch(e=>{if(!controller.signal.aborted)setError(message(e))}).finally(()=>{if(!controller.signal.aborted)setLoading(false)})
  return()=>controller.abort()
 },[path,key,refresh])
 return {data,error,loading}
}
function BindingEditor({row,close,saved}:{row:PurchaseRow;close:()=>void;saved:()=>void}){
 const [search,setSearch]=useState(''),[options,setOptions]=useState<ProductOption[]>([]),[selection,setSelection]=useState<ProductOption|null>(row.product_id?{id:row.product_id,name:row.product_name??'',sku:'',catalog_type:''}:null),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('')
 const query=useDebounced(search.trim())
 useEffect(()=>{const c=new AbortController();setLoading(true);bindingOptions(query,c.signal).then(r=>{if(!c.signal.aborted)setOptions(r.data)}).catch(e=>{if(!c.signal.aborted)setError(message(e))}).finally(()=>{if(!c.signal.aborted)setLoading(false)});return()=>c.abort()},[query])
 async function save(){if(busy)return;setBusy(true);setError('');try{await savePurchaseBinding(row,selection?.id??null);saved()}catch(e){setError(message(e));setBusy(false)}}
 return <section className="cp-binding" aria-label="关联历史商品"><header><h4>关联历史商品 · {row.name??row.offer_id}</h4><button className="shop-icon" aria-label="关闭历史商品关联" disabled={busy} onClick={close}><X size={15}/></button></header><p>{row.shop} · 商品 ID {row.offer_id}</p><label>查找系统产品<input autoFocus aria-label="查找关联产品" disabled={busy} value={search} onChange={e=>setSearch(e.target.value)} placeholder="输入产品名称或货号"/></label>
  {loading?<p role="status">正在查找…</p>:<div className="cp-options"><label><input type="radio" name="purchase-binding" disabled={busy} checked={!selection} onChange={()=>setSelection(null)}/>不关联系统产品</label>{options.map(p=><label key={p.id}><input type="radio" name="purchase-binding" disabled={busy} checked={selection?.id===p.id} onChange={()=>setSelection(p)}/><span>{p.name}<small>{p.sku}</small></span></label>)}{!options.length&&<p>没有匹配的已启用产品，请先在产品目录建档。</p>}</div>}
  <p className="cp-note">选择：<b>{selection?.name??'不关联系统产品'}</b>。此关联对该店铺、该商品 ID 的所有客户历史订单生效，保留订单原名称和规格，不修改平台商品或订单。</p>{error&&<p role="alert" className="cp-error">{error}</p>}<div className="cp-actions"><button className="shop-button" disabled={busy} onClick={close}>取消</button><button className="shop-button primary" disabled={busy||loading||(!selection&&!row.product_id)} onClick={()=>void save()}>{busy&&<LoaderCircle size={14} className="spin"/>}确认{selection?'关联':'解除关联'}</button></div>
 </section>
}
function PurchaseOrders({path,filters,close}:{path:string;filters:PurchaseFilters;close:()=>void}){
 const [page,setPage]=useState(1),[refresh,setRefresh]=useState(0),q={...filters,page}
 const {data,error,loading}=usePage<OrderRow>(path,q,refresh)
 return <section className="cp-orders" aria-label="关联订单记录"><header><h4>对应订单</h4><button className="shop-button" onClick={close}>收起订单</button></header>{loading&&<p role="status">正在读取订单…</p>}{error&&<p role="alert" className="cp-error">{error}<button className="shop-button" onClick={()=>setRefresh(n=>n+1)}>重试订单</button></p>}
 {data&&<>{data.data.length?<ul>{data.data.map(o=><li key={o.order_uuid}><header><b>{o.order_id}</b><span>{orderNames[o.status]??o.status}</span></header><p>{o.shop} · 下单 {date(o.placed_at)} · {o.paid_at?`付款 ${date(o.paid_at)}`:'未付款'}</p>{o.items.map((i,n)=><p key={n}>{i.name??`商品 ${i.offer_id}`}<small>{i.sku??'未记录规格'}</small><span>数量 {number(i.quantity)} · 商品金额 {money(i.amount)}</span></p>)}{o.order_refund_amount>0&&<p className="cp-refund">订单退款合计 {money(o.order_refund_amount)}（未分摊到上述商品）</p>}</li>)}</ul>:<p>当前筛选下没有对应订单。</p>}<Pagination page={data.page} pageSize={data.pageSize} total={data.total} sizes={[data.pageSize]} onPage={setPage}/></>}
 </section>
}
function PurchaseHistoryContent({scope,user,title}:{scope:PurchaseScope;user:SessionUser;title?:string}){
 const [status,setStatus]=useState<PurchaseStatus>('paid'),[search,setSearch]=useState(''),[from,setFrom]=useState(''),[to,setTo]=useState(''),[page,setPage]=useState(1),[refresh,setRefresh]=useState(0),[orders,setOrders]=useState(''),[binding,setBinding]=useState<PurchaseRow|null>(null),[focused,setFocused]=useState<PurchaseRow|null>(null),[notice,setNotice]=useState('')
 const refreshButton=useRef<HTMLButtonElement>(null)
 const query=useDebounced(search.trim()),path=purchasePath(scope),filters:PurchaseFilters={status,search:query,from,to,page,pageSize:10}
 const {data,error,loading}=usePage<PurchaseRow>(path,filters,refresh),customer=scope.kind==='customer'
 const canBind=has(user,'integration:manage')&&has(user,'product:read'),key=`${scope.kind}:${scope.id}`
 useEffect(()=>{setPage(1);setOrders('');setBinding(null);setFocused(null)},[query,status,from,to,key])
 if(!has(user,'customer_ops:read'))return null
 if(focused?.buyer_id)return <section className="cp-focused"><button autoFocus className="shop-button" onClick={()=>{setFocused(null);setRefresh(n=>n+1)}}><ArrowLeft size={14}/>返回购买客户</button><PurchaseHistoryPanel key={focused.buyer_id} scope={{kind:'customer',id:focused.buyer_id}} user={user} title={`${focused.name??'该客户'}的已购产品`}/></section>
 return <section className="cp-panel" aria-label={customer?'客户已购产品':'产品购买客户'}><header className="cp-title"><div><h3>{title??(customer?'已购产品':'购买客户')}</h3><p>依据已同步订单关联，保留历史商品与规格。</p></div><button ref={refreshButton} className="shop-icon" aria-label="刷新购买关联" title="刷新" disabled={loading} onClick={()=>{setBinding(null);setOrders('');setRefresh(n=>n+1)}}><RefreshCw size={16}/></button></header>
 <div className="cp-filters"><label>订单口径<select aria-label="购买记录订单口径" value={status} onChange={e=>setStatus(e.target.value as PurchaseStatus)}>{Object.entries(statusNames).map(([v,t])=><option key={v} value={v}>{t}</option>)}</select></label><label className="cp-search"><span>{customer?'商品 / 规格':'客户 / 商品'}</span><span><Search size={14}/><input aria-label="搜索购买记录" value={search} onChange={e=>setSearch(e.target.value)} placeholder={customer?'商品名称、ID 或规格':'客户或商品名称'}/></span></label><label>下单起始<input aria-label="购买记录起始日期" type="date" value={from} onChange={e=>setFrom(e.target.value)}/></label><label>下单截止<input aria-label="购买记录截止日期" type="date" value={to} onChange={e=>setTo(e.target.value)}/></label></div>
 {notice&&<p role="status" className="cp-notice">{notice}</p>}{error&&<div className="cp-error" role="alert"><AlertCircle size={16}/>{error}<button className="shop-button" onClick={()=>setRefresh(n=>n+1)}>重试购买记录</button></div>}{loading&&<div className="cp-loading" role="status">正在汇总购买记录…</div>}
 {data&&<><div className="cp-summary"><span>{number(data.summary.order_count)} 笔订单</span><span>商品数量 {number(data.summary.quantity)}</span><span>商品金额 <b>{money(data.summary.amount)}</b></span>{data.summary.refunded_orders>0&&<span className="cp-refund">{data.summary.refunded_orders} 笔含退款</span>}</div>
 {data.data.length?<div className="cp-table-wrap"><table className="cp-table"><thead><tr><th>{customer?'商品与关联':'客户与店铺'}</th><th>订单 / 数量</th><th>商品金额</th><th>首次 / 最近下单</th><th>操作</th></tr></thead><tbody>{data.data.map(r=><tr key={r.offer_id??r.buyer_id}><td data-label={customer?'商品与关联':'客户与店铺'}><b>{r.name??`商品 ${r.offer_id}`}</b><small>{r.shop}{customer?` · ID ${r.offer_id}`:''}</small>{customer&&<>{r.skus&&r.skus.length>0&&<details><summary>已购规格（{r.skus.length}）</summary>{r.skus.map(s=><small key={s}>{s}</small>)}</details>}{r.binding_source==='conflict'?<small className="cp-refund">平台产品关联存在冲突，请核对目录</small>:r.binding_source!=='hidden'&&<small>{r.product_name?`系统产品：${r.product_name}（${r.binding_source==='platform'?'平台关联':'历史关联'}）`:'历史商品 · 尚未关联系统产品'}</small>}</>}</td><td data-label="订单 / 数量">{r.order_count} 笔 / 数量 {number(r.quantity)}{r.refunded_orders>0&&<small className="cp-refund">{r.refunded_orders} 笔订单有退款</small>}</td><td data-label="商品金额">{money(r.amount)}</td><td data-label="首次 / 最近下单">{date(r.first_order_at)}<small>{date(r.last_order_at)}</small></td><td data-label="操作"><div className="cp-actions"><button className="shop-button" onClick={()=>{setBinding(null);setOrders(customer?`${path}/${r.offer_id}/orders`:`${path}/${r.buyer_id}/orders`)}}>查看订单</button>{!customer&&<button className="shop-button" onClick={()=>setFocused(r)}>已购产品</button>}{customer&&canBind&&['none','manual'].includes(r.binding_source??'none')&&<button className="shop-button" onClick={()=>{setOrders('');setBinding(r);setNotice('')}}><Link2 size={13}/>{r.product_id?'调整关联':'关联产品'}</button>}</div></td></tr>)}</tbody></table></div>:<p className="cp-empty">{customer?'当前筛选下没有可识别商品 ID 的购买记录。':'当前筛选下没有关联的购买客户。未关联系统产品的历史商品，可从客户资料中关联。'}</p>}
 <Pagination page={data.page} pageSize={data.pageSize} total={data.total} sizes={[data.pageSize]} onPage={setPage}/>
 <p className="cp-note">商品金额来自订单商品明细，不含运费，未扣除订单退款；退款不分摊到单个商品。规格为下单时记录，未按名称自动匹配系统 SKU。</p>
 {(data.gaps.unidentified_items>0||data.gaps.unlinked_orders>0)&&<p className="cp-note">{data.gaps.unidentified_items>0?`${data.gaps.unidentified_items} 条明细缺少有效商品 ID，未合并到产品统计。`:''}{data.gaps.unlinked_orders>0?`${data.gaps.unlinked_orders} 笔订单尚未识别客户，请等待客户身份同步。`:''}</p>}
 <details className="cp-coverage"><summary>数据范围：已同步历史（{data.shops.length} 个店铺）</summary>{data.shops.length?data.shops.map(s=><p key={s.id}>{s.display_name} · 同步窗口 {date(s.orders_synced_from)} 至 {date(s.orders_synced_until)}{s.status!=='connected'?' · 店铺需重新授权或已停用，仅展示历史记录':''}</p>):<p>暂未找到同账号的绩效店铺或产品关联。请确认商品应用与绩效应用连接的是同一店铺。</p>}</details>
 </>}
 {binding&&<BindingEditor key={`${binding.connection_id}:${binding.offer_id}`} row={binding} close={()=>{setBinding(null);refreshButton.current?.focus()}} saved={()=>{setBinding(null);refreshButton.current?.focus();setNotice('产品关联已保存，历史订单原资料保持不变。');setRefresh(n=>n+1)}}/>}
 {orders&&<PurchaseOrders key={orders} path={orders} filters={filters} close={()=>setOrders('')}/>}
 </section>
}

export default function PurchaseHistoryPanel(props:{scope:PurchaseScope;user:SessionUser;title?:string}){
 if(!has(props.user,'customer_ops:read'))return null
 return <PurchaseHistoryContent key={`${props.scope.kind}:${props.scope.id}`} {...props}/>
}
