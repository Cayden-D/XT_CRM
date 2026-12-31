import { BulkBar,PickBox,useSelection } from './BulkSelect'
import { useCallback,useEffect,useState } from 'react'
import Pagination,{ useDebounced } from './Pagination'
import { AlertCircle,Bot,ClipboardList,Database,Download,ExternalLink,Inbox,KeyRound,RefreshCw,Search,SearchX,Trash2,TriangleAlert,X } from 'lucide-react'
import { ApiError,COLLECTOR_EXTENSION_URL,COLLECTOR_SCRIPT_URL,deleteCollectedProduct,getCollectedProduct,getCollectedProducts,type CollectedProductCard,type CollectedProductDetail,type CollectionFacets,type CollectionStage,type SessionUser } from './api'
import CollectionPromotion from './CollectionPromotion'
import CollectionSkuPanel from './CollectionSkuPanel'
import { cancelQueuedCollectedProduct, enqueueCollectedProduct, getPublishDraft, retryCollectedProducts, type PublishDraft } from './1688Api'
import { DraftEditor } from './1688Page'
import { ProductImagesPanel } from './ImageWorkshop'

const money=(value:string|number)=>new Intl.NumberFormat('zh-CN',{style:'currency',currency:'CNY',maximumFractionDigits:2}).format(Number(value))
const queueNames:Record<NonNullable<CollectedProductCard['queue_status']>,string>={queued:'排队中',processing:'Agent 处理中',blocked:'需核对',failed:'处理失败',published:'已发布',unknown:'结果待核对',cancelled:'已取消'}
const stageNames:Record<CollectionStage,string>={pending:'待处理',queue:'队列中',attention:'需核对',promoted:'已转正式产品',published:'已发布'}
const collectionStatus=(item:CollectedProductCard)=>item.stage==='published'?stageNames.published:item.queue_status&&item.queue_status!=='cancelled'?queueNames[item.queue_status]:stageNames[item.stage]
const needsPublishReview=(item:CollectedProductCard)=>item.queue_status==='unknown'||item.publish_draft_status==='unknown'||item.publish_draft_status==='submitting'
const canRetryCollection=(item:CollectedProductCard)=>item.stage!=='published'&&!needsPublishReview(item)&&(item.queue_status==='blocked'||item.queue_status==='failed'||item.queue_status==='cancelled')
const priceText=(item:CollectedProductCard)=>item.min_price==null?'价格待确认':Number(item.min_price)===Number(item.max_price)?money(item.min_price):`${money(item.min_price)} 起`
/** "3 分钟前" up to a week, then the date. */
export function ago(value:string){const minutes=Math.round((Date.now()-Date.parse(value))/60000);if(minutes<1)return '刚刚';if(minutes<60)return `${minutes} 分钟前`;if(minutes<1440)return `${Math.floor(minutes/60)} 小时前`;if(minutes<10080)return `${Math.floor(minutes/1440)} 天前`;return new Date(value).toLocaleDateString('zh-CN')}
const emptyFacets:CollectionFacets={all:0,pending:0,queue:0,attention:0,promoted:0,published:0}

export default function ProductCollectionsPage({user}:{user:SessionUser}){
 const [cancelling,setCancelling]=useState<CollectedProductCard|null>(null),[cancelBusy,setCancelBusy]=useState(false)
 const [promoting,setPromoting]=useState<CollectedProductDetail|null>(null)
 const canCreate=(user.permissions||[]).some(p=>p==='*'||p==='product:*'||p==='product:create')
 const canDelete=(user.permissions||[]).some(p=>p==='*'||p==='collection:*'||p==='collection:delete')
 const canRetry=(user.permissions||[]).some(p=>p==='*'||p==='integration:*'||p==='integration:publish')
 const canReadDraft=(user.permissions||[]).some(p=>p==='*'||p==='integration:*'||p==='integration:read')
 const [draft,setDraft]=useState<PublishDraft|null>(null),[openingDraft,setOpeningDraft]=useState('')
 const [retrying,setRetrying]=useState(false)
 const [collections,setCollections]=useState<CollectedProductCard[]>([]),[facets,setFacets]=useState<CollectionFacets>(emptyFacets),[total,setTotal]=useState(0),[loaded,setLoaded]=useState(false),[loading,setLoading]=useState(true),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState(''),[collectionDetail,setCollectionDetail]=useState<CollectedProductDetail|null>(null),[collectorSetup,setCollectorSetup]=useState(false),[deletingCollection,setDeletingCollection]=useState<CollectedProductCard|null>(null)
 const [stage,setStage]=useState<CollectionStage|''>(''),[source,setSource]=useState<''|'1688'|'alibaba'>(''),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(24)
 const query=useDebounced(search.trim())
 useEffect(()=>{setPage(1)},[query,stage,source,pageSize])
 const load=useCallback(async()=>{setLoading(true);setError('');try{const r=await getCollectedProducts({search:query||undefined,stage:stage||undefined,source:source||undefined,page,pageSize});setCollections(r.data);setFacets(r.facets);setTotal(r.total);setLoaded(true)
   // A deletion can leave the last page empty: step back.
   if(!r.data.length&&page>1)setPage(Math.max(1,Math.ceil(r.total/pageSize)))}catch(cause){setError(cause instanceof ApiError?cause.message:'采集商品数据加载失败。')}finally{setLoading(false)}},[query,stage,source,page,pageSize])
 useEffect(()=>{void load()},[load])
 useEffect(()=>{const refresh=()=>{void load()};window.addEventListener('focus',refresh);return()=>window.removeEventListener('focus',refresh)},[load])
 const filtered=Boolean(query||stage||source)
 const selectable=collections.filter(item=>!needsPublishReview(item)&&(canDelete||(canRetry&&canRetryCollection(item))))
 const selection=useSelection(selectable.map(c=>c.id))
 const retryIds=canRetry?selectable.filter(item=>selection.has(item.id)&&canRetryCollection(item)).map(item=>item.id):[]
 const changePage=(next:number)=>{setPage(next);document.querySelector('.catalog-head')?.scrollIntoView({behavior:'smooth',block:'start'})}
 async function cancelQueue(item:CollectedProductCard){setCancelBusy(true);try{await cancelQueuedCollectedProduct(item.id);setCancelling(null);setNotice('已取消排队，可以重新入队或删除采集记录');await load()}catch(cause){setCancelling(null);setNotice(cause instanceof Error?cause.message:'取消排队失败。')}finally{setCancelBusy(false)}}
 async function removeCollection(item:CollectedProductCard){try{await deleteCollectedProduct(item.id);setNotice('采集记录已删除');await load()}catch(cause){setNotice(cause instanceof Error?cause.message:'删除采集记录失败。')}finally{setDeletingCollection(null)}}
 async function openDraft(draftId:string){
  setOpeningDraft(draftId)
  try{setDraft((await getPublishDraft(draftId)).data)}
  catch(cause){setNotice(cause instanceof Error?cause.message:'发布草稿读取失败。')}
  finally{setOpeningDraft('')}
 }
 async function openCollection(item:CollectedProductCard){try{setCollectionDetail((await getCollectedProduct(item.id)).data)}catch(cause){setError(cause instanceof Error?cause.message:'采集详情加载失败。')}}
 async function enqueue(item:CollectedProductDetail){try{await enqueueCollectedProduct(item.product.id);setCollectionDetail(null);setNotice('已加入 Agent 队列');await load()}catch(cause){setError(cause instanceof Error?cause.message:'加入队列失败。')}}
 async function retryOne(item:CollectedProductCard){if(retrying)return;setRetrying(true);try{const {data}=await retryCollectedProducts([item.id]);setNotice(data.queued.length?'已重新入队': '当前无法重试，请在上架队列核对店铺授权、队列开关或发布草稿状态。');await load()}catch(cause){setNotice(cause instanceof Error?cause.message:'重新入队失败。')}finally{setRetrying(false)}}
 async function retrySelected(){
  if(!retryIds.length||retrying)return
  setRetrying(true);setNotice('')
  try{
   const {data}=await retryCollectedProducts(retryIds)
   selection.deselect(data.queued)
   setNotice(`已重新入队 ${data.queued.length} 件商品${data.skipped.length?`，另有 ${data.skipped.length} 件当前无法重试，可在上架队列查看状态`:''}。`)
   await load()
  }catch(cause){setNotice(cause instanceof Error?cause.message:'批量重试失败，请稍后再试。')}
  finally{setRetrying(false)}
 }
 return <div className="commerce-page collection-page">
  {notice&&<div className="inline-notice" role="status">{notice}<button onClick={()=>setNotice('')} aria-label="关闭提示"><X size={14}/></button></div>}
  <section className="catalog-head">
   <div className="catalog-search"><Search size={16}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="搜索商品名称或 1688 商品 ID" aria-label="搜索采集商品"/>{search&&<button onClick={()=>setSearch('')} aria-label="清除搜索"><X size={14}/></button>}</div>
   <select className="catalog-select" value={source} onChange={e=>setSource(e.target.value as typeof source)} aria-label="来源"><option value="">全部来源</option><option value="1688">1688</option><option value="alibaba">Alibaba</option></select>
   <button className="catalog-secondary" disabled={loading} onClick={()=>void load()} aria-label="刷新采集箱"><RefreshCw size={16}/></button>
   <button className="catalog-secondary catalog-end" onClick={()=>setCollectorSetup(true)}><KeyRound size={16}/>安装采集器</button>
  </section>
  <div className="catalog-tabs" role="tablist" aria-label="处理阶段">{([['','全部',facets.all],...(Object.keys(stageNames) as CollectionStage[]).map(k=>[k,stageNames[k],facets[k]])] as [CollectionStage|'',string,number][]).map(([key,label,count])=>
   <button key={key||'all'} role="tab" aria-selected={stage===key} className={`${stage===key?'active':''} ${key==='attention'&&count>0?'warn':''}`} onClick={()=>setStage(key)}>{label}<span>{count}</span></button>)}</div>
  {error&&<section className="state-card error-state"><AlertCircle size={25}/><h2>数据暂时无法加载</h2><p>{error}</p><button onClick={()=>void load()}><RefreshCw size={15}/>重新加载</button></section>}
  {!error&&!loaded&&<section className="card-grid" aria-busy="true">{Array.from({length:8},(_,i)=><div key={i} className="card-skeleton"><div/><span/><span/><span/></div>)}</section>}
  {!error&&loaded&&!collections.length&&(filtered
   ?<section className="state-card compact"><SearchX size={26}/><h2>没有符合条件的采集商品</h2><p>换个关键词，或清除筛选条件。</p><button onClick={()=>{setSearch('');setStage('');setSource('')}}>清除筛选</button></section>
   :<section className="state-card"><Inbox size={28}/><h2>采集第一件 1688 商品</h2><button onClick={()=>setCollectorSetup(true)}><KeyRound size={15}/>安装采集器</button></section>)}
  {!error&&loaded&&<BulkBar selection={selection} items={selectable} name={item=>item.title} noun="采集记录" disabled={retrying} remove={canDelete?item=>deleteCollectedProduct(item.id):undefined} done={async message=>{setNotice(message);await load()}}>
   {(retryIds.length>0||retrying)&&<button className="bulk-retry" disabled={retrying} onClick={()=>void retrySelected()}><RefreshCw size={14} className={retrying?'spin':''} aria-hidden="true"/>{retrying?'正在重新入队…':`批量重试（${retryIds.length}）`}</button>}
  </BulkBar>}
  {!error&&loaded&&collections.length>0&&<section className={`card-grid ${loading?'is-loading':''}`}>{collections.map(item=>{
   const review=needsPublishReview(item)
   const draftId=item.publish_draft_id
   const pickable=!review&&(canDelete||(canRetry&&canRetryCollection(item)))
   return <article key={item.id} className={`goods-card ${pickable?'selectable':''} ${selection.has(item.id)?'picked':''}`}>{pickable&&<PickBox selection={selection} id={item.id} label={item.title}/>}
   <button className="goods-media" onClick={()=>void openCollection(item)} aria-label={`查看 ${item.title}`}><Database size={28}/>{item.main_image_url&&<img src={item.main_image_url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.style.display='none'}}/>}
    <span className="goods-source">{item.source==='1688'?'1688':'Alibaba'}</span><span className={`goods-stage stage-${item.stage}`}>{collectionStatus(item)}</span></button>
   <div className="goods-body">
    <button className="goods-title" onClick={()=>void openCollection(item)} title={item.title}>{item.title}</button>
    <div className="goods-price"><strong>{priceText(item)}</strong><span>{item.variant_count ? '有商品规格' : '无独立规格'}</span></div>
    <small className="goods-id">ID {item.source_product_id}</small>
    {['attention','queue'].includes(item.stage)&&item.queue_message&&<p className="goods-alert" title={item.queue_message}><TriangleAlert size={13}/>{item.queue_message}</p>}
   </div>
   <footer className="goods-foot"><span title={new Date(item.collected_at).toLocaleString('zh-CN')}>{item.collector_name?`${item.collector_name} · `:''}{ago(item.collected_at)}</span>
    {canRetry&&canRetryCollection(item)&&<button className="goods-icon" disabled={retrying} onClick={()=>void retryOne(item)} aria-label={`重新入队 ${item.title}`} title="重新入队"><RefreshCw size={15}/></button>}
    {canReadDraft&&draftId&&(review||canRetryCollection(item))&&<button className={`goods-icon ${review?'collection-review-action':''}`} disabled={Boolean(openingDraft)} onClick={()=>void openDraft(draftId)} aria-label={`${review?'核对上架结果':'打开发布草稿'} ${item.title}`} title={review?'核对上架结果':'打开发布草稿'}><ClipboardList size={15}/>{review&&'核对上架结果'}</button>}
    {canRetry&&item.queue_status==='queued'&&<button className="goods-icon" onClick={()=>setCancelling(item)} aria-label={`取消排队 ${item.title}`} title="取消排队"><X size={15}/></button>}
    {canDelete&&!review&&<button className="goods-icon" onClick={()=>setDeletingCollection(item)} aria-label={`删除 ${item.title}`} title="删除"><Trash2 size={15}/></button>}</footer>
  </article>})}</section>}
  {!error&&loaded&&<Pagination page={page} pageSize={pageSize} total={total} onPage={changePage} onPageSize={setPageSize} unit="件"/>}
  {collectionDetail&&<><CollectionPreview detail={collectionDetail} user={user} onClose={()=>setCollectionDetail(null)}/><div className="collection-promote-actions">{canCreate&&!collectionDetail.product.product_id&&!['queued','processing','unknown'].includes(collectionDetail.product.queue_status||'')&&<button className="shop-button" onClick={()=>{setPromoting(collectionDetail);setCollectionDetail(null)}}>审核并创建正式产品</button>}{collectionDetail.product.source==='1688'&&!collectionDetail.product.product_id&&!collectionDetail.product.queue_status&&<button className="shop-button primary" onClick={()=>void enqueue(collectionDetail)}><Bot size={16}/>加入 Agent 队列</button>}</div></>}
  {promoting&&<CollectionPromotion detail={promoting} close={()=>setPromoting(null)} saved={()=>{setPromoting(null);setNotice('正式产品已创建，可在「发布草稿」中上架');void load()}}/>}
  {collectorSetup&&<CollectorSetup onClose={()=>setCollectorSetup(false)} onNotice={setNotice}/>}
  {draft&&<DraftEditor initial={draft} targetName={draft.display_name||'目标店铺'} canPublish={canRetry} close={()=>setDraft(null)} saved={()=>void load()}/>}
  {cancelling&&<Confirm title="取消这个商品的排队？" text={`“${cancelling.title}”停止等待自动上架，已保存的资料和图片保留。`} busy={cancelBusy} action={cancelBusy?'正在取消…':'取消排队'} close={()=>{if(!cancelBusy)setCancelling(null)}} confirm={()=>{if(!cancelBusy)void cancelQueue(cancelling)}}/>}
  {deletingCollection&&<Confirm title="删除这条采集记录？" text={`“${deletingCollection.title}”及其 SKU 快照将被永久删除；尚未开始的排队任务会一并取消。`} action="删除记录" close={()=>setDeletingCollection(null)} confirm={()=>void removeCollection(deletingCollection)}/>}
 </div>
}

function CollectorSetup({onClose}:{onClose:()=>void;onNotice:(message:string)=>void}){
 return <div className="dialog-layer"><button className="drawer-scrim" onClick={onClose}/><section className="collector-setup"><header><div><p className="kicker">1688 商品采集</p><h2>安装商品采集器</h2></div><button onClick={onClose}><X size={18}/></button></header><ol>
  <li><b>选择一种安装方式</b><span><b>浏览器插件</b>（推荐，Chrome / Edge）：下载后解压，在浏览器的扩展程序页打开“开发者模式”，点击“加载已解压的扩展程序”，选择解压出的文件夹。</span><a href={COLLECTOR_EXTENSION_URL}>下载插件 <Download size={13}/></a>
   <span><b>油猴脚本</b>：已安装 Tampermonkey 时，打开脚本并安装。</span><a href={COLLECTOR_SCRIPT_URL} target="_blank" rel="noreferrer">打开脚本 <ExternalLink size={13}/></a></li>
  <li><b>连接 CRM</b><span>打开 1688 商品页，点击右下角的采集按钮。第一次使用会提示“连接 CRM”，点击后在打开的 CRM 页面点“授权”即可，不需要复制密钥。</span></li>
  <li><b>直接采集商品</b><span>点击“采集此商品”，商品会以你的账号保存到采集箱；列表页也支持批量采集。</span></li></ol></section></div>
}

function CollectionPreview({detail,user,onClose}:{detail:CollectedProductDetail;user:SessionUser;onClose:()=>void}) {
 const p=detail.product
 return <div className="drawer-layer">
  <button className="drawer-scrim" onClick={onClose}/>
  <aside className="record-drawer collection-drawer">
   <header><div><p className="kicker">{p.source} 原始商品</p><h2>{p.title}</h2></div><button onClick={onClose} aria-label="关闭采集详情"><X size={20}/></button></header>
   <div className="collection-detail">
    <div className="collection-hero">
     {p.main_image_url&&<img src={p.main_image_url} alt="" referrerPolicy="no-referrer"/>}
     <div><span>源商品 ID</span><b>{p.source_product_id}</b>{p.seller_name&&<small>{p.seller_name}</small>}{p.category_path&&<small>{p.category_path}</small>}<a href={p.source_url} target="_blank" rel="noreferrer">查看源页面 <ExternalLink size={13}/></a></div>
    </div>
    <div className="collection-facts"><span>{Object.keys(p.attributes).length} 项属性</span>{p.video_url&&<a href={p.video_url} target="_blank" rel="noreferrer">主图视频 <ExternalLink size={12}/></a>}</div>
    <ProductImagesPanel productId={p.id} title={p.title} user={user}/>
    <CollectionSkuPanel key={p.id} {...detail}/>
   </div>
  </aside>
 </div>
}

function Confirm({title,text,action,close,confirm,busy=false}:{title:string;text:string;action:string;close:()=>void;confirm:()=>void;busy?:boolean}){return <div className="dialog-layer"><button className="drawer-scrim" disabled={busy} aria-label="关闭确认" onClick={close}/><section className="confirm-dialog" role="alertdialog" aria-label={title}><div className="confirm-icon"><Trash2 size={20}/></div><h2>{title}</h2><p>{text}</p><div><button disabled={busy} onClick={close}>取消</button><button className="danger" disabled={busy} onClick={confirm}>{action}</button></div></section></div>}
