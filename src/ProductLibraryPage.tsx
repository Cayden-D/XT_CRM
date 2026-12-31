import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, ArrowUpRight, LayoutGrid, List, LoaderCircle, Package, Pencil, Plus, RefreshCw, Search, X } from 'lucide-react'
import type { SessionUser } from './api'
import { catalogTypes, type CatalogType, type PriceRange } from '../shared/product-library'
import { getLibrary, getLibraryProduct, type LibraryItem, type LibraryPage, type LibraryProduct, type LibraryQuery } from './productLibraryApi'
import { createCatalogProfile } from './productAttributesApi'
import { formatMoney } from './ProductLibraryFields'
import ProductLibraryEditor from './ProductLibraryEditor'
import ProductLibraryDetail from './ProductLibraryDetail'
import CatalogDetail from './CatalogDetail'
import Pagination, { useDebounced } from './Pagination'
import './productLibrary.css'
import CatalogQuotation from './CatalogQuotation'
import type { QuoteSelection } from '../shared/catalog-quotation'

const can=(user:SessionUser,p:string)=>(user.permissions??[]).some(v=>v==='*'||v===p||v===`${p.split(':')[0]}:*`)
const price=(range:PriceRange,currency:string,empty='未录入')=>range.min==null?empty:range.max!=null&&range.max!==range.min?`${formatMoney(range.min,currency)} ~ ${formatMoney(range.max,currency)}`:formatMoney(range.min,currency)

export default function ProductLibraryPage({user,startCreating,onStarted}:{user:SessionUser;startCreating?:boolean;onStarted?:()=>void}){
  const [data,setData]=useState<LibraryPage|null>(null),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState('')
  const [type,setType]=useState<CatalogType|''>(''),[group,setGroup]=useState(''),[category,setCategory]=useState(''),[origin,setOrigin]=useState<LibraryQuery['origin']>('all'),[sort,setSort]=useState<LibraryQuery['sort']>('recent'),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(24),[view,setView]=useState<'grid'|'list'>('grid')
  const [shop,setShop]=useState('')
  const [editing,setEditing]=useState<LibraryProduct|null|undefined>(),[detail,setDetail]=useState<LibraryProduct|null>(null),[listing,setListing]=useState(''),[opening,setOpening]=useState('')
  const [selected,setSelected]=useState<Map<string,QuoteSelection>>(new Map()),[quoting,setQuoting]=useState<QuoteSelection[]|null>(null)
  const toggle=(item:LibraryItem)=>setSelected(prev=>{const next=new Map(prev),key=`${item.kind}:${item.id}`;if(next.has(key))next.delete(key);else if(next.size<100)next.set(key,{kind:item.kind,id:item.id});return next})
  const requestId=useRef(0),query=useDebounced(search.trim()),create=can(user,'product:create'),update=can(user,'product:update')
  useEffect(()=>{setPage(1)},[query,type,group,category,origin,sort,pageSize,shop])
  const load=useCallback(async()=>{
    const id=++requestId.current;setLoading(true);setError('')
    try{const result=await getLibrary({connectionId:shop||undefined,search:query||undefined,type:type||undefined,group:group||undefined,category:category||undefined,origin,sort,page,pageSize});if(id!==requestId.current)return;setData(result);if(!result.data.length&&page>1)setPage(Math.max(1,Math.ceil(result.total/pageSize)))}catch(e){if(id===requestId.current)setError(e instanceof Error?e.message:'产品目录加载失败。')}finally{if(id===requestId.current)setLoading(false)}
  },[query,type,group,category,origin,sort,page,pageSize,shop])
  useEffect(()=>{void load();return()=>{requestId.current++}},[load])
  useEffect(()=>{if(startCreating&&create){setEditing(null);onStarted?.()}},[startCreating,create,onStarted])
  async function open(item:LibraryItem,edit=false){
    setOpening(`${item.kind}:${item.id}`);setNotice('')
    try{
      if(item.kind==='listing'&&!edit){setListing(item.id);return}
      const id=item.kind==='listing'?(await createCatalogProfile(item.id)).data.productId:item.id
      const p=(await getLibraryProduct(id)).data
      if(edit)setEditing(p);else setDetail(p)
      if(item.kind==='listing')void load()
    }catch(e){setNotice(e instanceof Error?e.message:'产品资料加载失败。')}finally{setOpening('')}
  }
  const reset=()=>{setSearch('');setType('');setGroup('');setCategory('');setOrigin('all');setShop('');setPage(1)}
  const totalTypes=Object.values(data?.facets??{}).reduce((a,b)=>a+b,0)
  return <div className="pl-page">
    <header className="pl-page-heading"><div><h2>产品目录</h2><p>现货、定制方案与同行参考，集中保存和比较。</p></div><div className="pl-header-actions"><button className="pl-secondary" disabled={!selected.size} onClick={()=>setQuoting([...selected.values()])}>导出报价单{selected.size?`（${selected.size}）`:""}</button><button className="pl-secondary" disabled={loading} onClick={()=>void load()} aria-label="刷新产品目录"><RefreshCw size={16}/></button>{create&&<button className="pl-primary" onClick={()=>setEditing(null)}><Plus size={17}/>添加产品</button>}</div></header>
    <div className="pl-toolbar"><div className="pl-search"><Search size={17}/><input aria-label="搜索产品目录" placeholder="搜索产品、货号或公司" value={search} onChange={e=>setSearch(e.target.value)}/>{search&&<button className="pl-icon" aria-label="清除产品搜索" onClick={()=>setSearch('')}><X size={14}/></button>}</div>
      <select aria-label="筛选产品店铺" value={shop} onChange={e=>setShop(e.target.value)}><option value="">全部店铺</option>{shop&&!(data?.shops??[]).some(s=>s.id===shop)&&<option value={shop}>所选店铺不可用</option>}{(data?.shops??[]).map(s=><option key={s.id} value={s.id}>{s.display_name||'未命名店铺'}</option>)}</select>
      <select aria-label="筛选产品分类" value={group?`group:${group}`:category?`category:${category}`:''} onChange={e=>{const v=e.target.value;setGroup(v.startsWith('group:')?v.slice(6):'');setCategory(v.startsWith('category:')?v.slice(9):'')}}>
        <option value="">全部分类</option>
        <optgroup label="产品类目">{category&&!(data?.categories??[]).some(c=>c.name===category)&&<option value={`category:${category}`}>{category}（0）</option>}{(data?.categories??[]).map(c=><option key={c.name} value={`category:${c.name}`}>{c.name}（{c.count}）</option>)}</optgroup>
        <optgroup label="自定义分类">{group&&!data?.groups.includes(group)&&<option value={`group:${group}`}>{group}</option>}{data?.groups.map(g=><option key={g} value={`group:${g}`}>{g}</option>)}</optgroup>
      </select>
      <select aria-label="筛选产品来源" value={origin} onChange={e=>setOrigin(e.target.value as LibraryQuery['origin'])}><option value="all">全部来源</option><option value="local">系统产品</option><option value="platform">已关联平台</option></select>
      <select aria-label="产品排序" value={sort} onChange={e=>setSort(e.target.value as LibraryQuery['sort'])}><option value="recent">最近更新</option><option value="name">名称排序</option><option value="price_asc">售价从低到高</option><option value="price_desc">售价从高到低</option></select>
    </div>
    <div className="pl-browse-bar"><nav className="pl-type-tabs" aria-label="按产品类型筛选">{([['','全部产品'],...Object.entries(catalogTypes)] as [CatalogType|'',string][]).map(([v,label])=><button key={v} aria-pressed={type===v} className={type===v?'selected':''} onClick={()=>setType(v)}>{label}<span>{v?data?.facets[v]??0:totalTypes}</span></button>)}</nav><div className="pl-view-toggle"><button aria-label="卡片视图" aria-pressed={view==='grid'} onClick={()=>setView('grid')}><LayoutGrid size={17}/></button><button aria-label="紧凑视图" aria-pressed={view==='list'} onClick={()=>setView('list')}><List size={18}/></button></div></div>
    {data&&data.data.length>0&&<div className="pl-quote-bar"><label><input type="checkbox" aria-label="选择本页产品报价" checked={data.data.every(item=>selected.has(`${item.kind}:${item.id}`))} onChange={e=>setSelected(prev=>{const next=new Map(prev);for(const item of data.data){const key=`${item.kind}:${item.id}`;if(!e.target.checked)next.delete(key);else if(next.size<100)next.set(key,{kind:item.kind,id:item.id})}return next})}/>选择本页</label><small>已选 {selected.size} 件 · 支持跨页选择，最多 100 件</small>{selected.size>0&&<button className="pl-secondary" onClick={()=>setSelected(new Map())}>清空选择</button>}</div>}
    {notice&&<p className="pl-notice" role="status">{notice}<button className="pl-icon" aria-label="关闭目录提示" onClick={()=>setNotice('')}><X size={14}/></button></p>}
    {error?<section className="pl-empty" role="alert"><AlertCircle size={28}/><h3>产品目录加载失败</h3><p>{error}</p><button className="pl-secondary" onClick={()=>void load()}>重试</button></section>:!data?<div className="pl-grid" aria-busy="true" aria-label="正在加载产品目录">{Array.from({length:6},(_,i)=><div key={i} className="pl-skeleton"/>)}</div>:!data.data.length?<section className="pl-empty"><Package size={34}/><h3>{query||type||group||category||shop||origin!=='all'?'没有符合条件的产品':'建立你的产品目录'}</h3><p>产品可以直接保存在系统，按用途和类型整理。</p><button className="pl-secondary" onClick={reset}>清除筛选</button>{create&&<button className="pl-primary" onClick={()=>setEditing(null)}><Plus size={15}/>添加产品</button>}</section>:<>
      <div className="pl-result-count" aria-live="polite">共 {data.total} 件产品{loading&&<LoaderCircle size={13} className="spin"/>}<span>金额按单件计 · 未完整录入的核算显示为待完善</span></div>
      <div className={`pl-grid ${view==='list'?'pl-compact':''}`} aria-busy={loading}>{data.data.map(item=>{const profit=item.summary.profit,loss=profit.min!=null&&profit.min<0,editable=item.kind==='product'?update:create&&update;return <article className="pl-card" key={`${item.kind}:${item.id}`}>
        <label className="pl-quote-selection"><input type="checkbox" aria-label={`选择报价 ${item.name}`} checked={selected.has(`${item.kind}:${item.id}`)} disabled={selected.size>=100&&!selected.has(`${item.kind}:${item.id}`)} onChange={()=>toggle(item)}/>报价</label>
        <button className="pl-card-image" aria-label={`查看产品 ${item.name}`} onClick={()=>void open(item)}><Package size={36}/>{item.image_url&&<img src={item.image_url} alt={item.name} loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.hidden=true}}/>}</button>
        <div className="pl-card-content"><div className="pl-card-meta"><span className={`pl-type pl-${item.catalog_type}`}>{catalogTypes[item.catalog_type]}</span><span>{item.catalog_group??item.category??'未分类'}</span></div>
          <button className="pl-card-title" onClick={()=>void open(item)} title={item.name}>{item.name}</button><p className="pl-company">{item.supplier_name??(item.listings.length?item.listings.map(l=>l.shop??'1688').join(' / '):'系统产品')}<span>{item.sku_count?`${item.sku_count} 个 SKU`:'单一产品'}</span></p>
          <dl className="pl-card-finances"><div><dt>售价</dt><dd>{price(item.summary.sale,item.currency)}</dd></div><div><dt>成本价</dt><dd>{price(item.summary.cost,item.currency)}</dd></div><div><dt>单件税费</dt><dd>{price(item.summary.tax,item.currency)}</dd></div><div className={profit.min==null?'pl-pending':loss?'pl-loss':'pl-card-profit'}><dt>{loss?'预估利润 / 含亏损款':'单件预估利润'}</dt><dd>{price(profit,item.currency,'待完善')}{item.summary.margin.min!=null&&<small>利润率 {item.summary.margin.min}%{item.summary.margin.max!==item.summary.margin.min?` ~ ${item.summary.margin.max}%`:''}</small>}</dd></div></dl>
          <footer><span className="pl-cargo" title={item.sku}>{item.sku}</span>{item.summary.incomplete>0&&<small>{item.summary.incomplete} 项核算待完善</small>}<button className="pl-icon" disabled={Boolean(opening)} aria-label={editable?`编辑产品 ${item.name}`:`打开产品 ${item.name}`} onClick={()=>void open(item,editable)}>{opening===`${item.kind}:${item.id}`?<LoaderCircle size={16} className="spin"/>:editable?<Pencil size={15}/>:<ArrowUpRight size={16}/>}</button></footer>
        </div></article>})}</div>
      <Pagination page={page} pageSize={pageSize} total={data.total} onPage={setPage} onPageSize={setPageSize} unit="件"/>
    </>}
    {quoting&&<CatalogQuotation selections={quoting} user={user} close={()=>setQuoting(null)}/>}
    {editing!==undefined&&<ProductLibraryEditor product={editing} groups={data?.groups??[]} close={()=>setEditing(undefined)} saved={p=>{setEditing(undefined);setNotice(`“${p.name}”已保存到系统产品目录`);void load()}}/>}
    {detail&&<ProductLibraryDetail user={user} product={detail} connectionId={shop} photosChanged={()=>void load()} close={()=>setDetail(null)} edit={update?()=>{setEditing(detail);setDetail(null)}:undefined}/>}
    {listing&&<CatalogDetail user={user} listingId={listing} close={()=>setListing('')} changed={()=>void load()}/>}
  </div>
}
