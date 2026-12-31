import { stripDetailAppend } from '../shared/shop-detail-append'
import { isEmptyBrandValue } from '../shared/1688-category-values'
import { DetailAppendPreview } from './ShopDetailAppendTemplates'
import ConsoleTokenAuthorization from './ConsoleTokenAuthorization'
import DeleteListing from './1688DeleteListing'
import LogisticsEditor from './1688LogisticsEditor'
import { applyDraftTemplate } from './1688Api'
import DraftProductData from './DraftProductData'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import './1688.css'
import SkuEditor from './1688SkuEditor'
import ListingComparisonPanel from './1688ListingComparison'
import AgentPanel from './1688AgentPanel'
import DetailEditor from './1688DetailEditor'
import { getAlbums } from './imageApi'
import ConnectionDelete from './ConnectionDelete'
import ConnectionRename from './ConnectionRename'
import { AlertCircle, CheckCircle2, ChevronLeft, ChevronRight, ExternalLink, FilePlus2, ImagePlus, LoaderCircle, Package, Plus, RefreshCw, Save, Search, Send, ShieldCheck, Store, Trash2, X } from 'lucide-react'
import { getProducts, type Product, type SessionUser } from './api'
import { confirmDraftNotPublished, getAgentSettings, runPublishingAgent, createPublishDraft, deleteShopConnection, disableShopConnection, getShopConnectionUsage, findShopCategories, getPublishDraft, getPublishDrafts, getShopConnections, getShopListing, getShopOperations, reconcilePublishDraft, refreshShopListing, savePublishDraft, submitPublishDraft, testShopConnection, updateShopStock, uploadShopPhoto, type CategoryOption, type IntegrationOperation, type PlatformListing, type PublishDraft, type ShopConnection } from './1688Api'

const imageUrl=(value:string)=>value.startsWith('img/')?`https://cbu01.alicdn.com/${value}`:value
const time = (value:string|null) => value ? new Date(value).toLocaleString('zh-CN') : '—'
const message = (cause:unknown) => cause instanceof Error ? cause.message : '操作未完成，请稍后重试。'
const statusNames:Record<string,string> = { connected:'已连接',reauthorize:'需重新授权',disabled:'已停用',draft:'待补全',submitting:'提交中',published:'已发布',failed:'失败',unknown:'待核对',PUBLISHED:'已发布',expired:'已下架','member expired':'会员到期',deleted:'已删除',auditing:'审核中',available:'可用',unavailable:'不可用',success:'成功' }
const permission = (user:SessionUser,name:string) => (user.permissions||[]).some(value => value==='*'||value===name||value===`${name.split(':')[0]}:*`)

function Modal({title,children,close,wide=false}:{title:string;children:ReactNode;close:()=>void;wide?:boolean}) {
  useEffect(()=>{const escape=(event:KeyboardEvent)=>{if(event.key==='Escape')close()};window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape)},[close])
  return <div className="dialog-layer shop-dialog"><button className="drawer-scrim" onClick={close} aria-label="关闭对话框"/><section role="dialog" aria-modal="true" aria-label={title} className={wide?'shop-modal wide':'shop-modal'}><header><h2>{title}</h2><button title="关闭" onClick={close}><X size={18}/></button></header>{children}</section></div>
}

/** The product app's panels: publish drafts (商品), connections and call log (设置). */
export default function ShopPanel({user,view}:{user:SessionUser;view:'connections'|'drafts'|'operations'}) {
  const [rename,setRename]=useState<{id:string;name:string}|null>(null)
  const [tokenConnection,setTokenConnection]=useState<{id:string;name:string;aliId?:string|null}|null|undefined>()
  const [connections,setConnections]=useState<ShopConnection[]>([]),[selected,setSelected]=useState(''),[configured,setConfigured]=useState(false)
  const [drafts,setDrafts]=useState<PublishDraft[]>([]),[operations,setOperations]=useState<IntegrationOperation[]>([])
  const [page,setPage]=useState(1),[loading,setLoading]=useState(true),[busy,setBusy]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const [disable,setDisable]=useState<ShopConnection|null>(null),[remove,setRemove]=useState<ShopConnection|null>(null),[create,setCreate]=useState(false),[draft,setDraft]=useState<PublishDraft|null>(null)
  const canManage=permission(user,'integration:manage'),canPublish=permission(user,'integration:publish'),canRead=permission(user,'integration:read')
  useEffect(()=>{setPage(1)},[view])
  const load=useCallback(async()=>{
    if(!canRead){setLoading(false);return}
    setLoading(true);setError('')
    try {
      const shop=await getShopConnections();setConnections(shop.data);setConfigured(shop.configured)
      const id=shop.data.some(c=>c.id===selected)?selected:shop.data[0]?.id||''
      if(id!==selected){setSelected(id);return}
      if(view==='drafts')setDrafts((await getPublishDrafts()).data)
      if(view==='operations')setOperations((await getShopOperations(page)).data)
    } catch(cause){setError(message(cause))} finally {setLoading(false)}
  },[canRead,selected,view,page])
  useEffect(()=>{void load()},[load])
  async function action(name:string,run:()=>Promise<unknown>,success:string){setBusy(name);setError('');try{await run();setNotice(success);await load()}catch(cause){setError(message(cause))}finally{setBusy('')}}
  async function openDraft(id:string){setBusy(id);try{setDraft((await getPublishDraft(id)).data)}catch(cause){setError(message(cause))}finally{setBusy('')}}
  if(!canRead)return <section className="state-card"><ShieldCheck size={28}/><h2>暂无店铺访问权限</h2></section>
  return <div className="shop-workspace">
    {notice&&<div className="shop-feedback" role="status"><CheckCircle2 size={16}/><span>{notice}</span><button title="关闭提示" onClick={()=>setNotice('')}><X size={15}/></button></div>}
    {error&&<div className="shop-feedback error" role="alert"><AlertCircle size={16}/><span>{error}</span><button title="关闭错误" onClick={()=>setError('')}><X size={15}/></button></div>}
    {view!=='operations'&&<div className="shop-controlbar">
      {view==='drafts'&&connections.length>1?<div className="shop-select"><Store size={16}/><select aria-label="目标店铺" value={selected} disabled={Boolean(busy)} onChange={e=>setSelected(e.target.value)}>{connections.map(c=><option key={c.id} value={c.id}>{c.display_name} · {statusNames[c.status]}</option>)}</select></div>:<span/>}
      <div className="shop-commandbar">
        {view==='drafts'&&canPublish&&<button className="shop-button primary" disabled={!selected||Boolean(busy)} onClick={()=>setCreate(true)}><FilePlus2 size={16}/>新建草稿</button>}
        {view==='connections'&&canManage&&<button className="shop-button primary" disabled={!configured||Boolean(busy)} onClick={()=>setTokenConnection(null)} aria-label="商品应用 Token 保存">添加店铺</button>}
      </div>
    </div>}
    {view==='connections'&&<p className="shop-note">商品应用使用开放平台控制台的“已授权token”连接店铺，直接加密保存后用于商品 API；Token 更新后在原店铺连接中替换保存。</p>}
    {loading?<div className="shop-empty"><LoaderCircle size={26} className="spin"/><p>正在读取店铺数据…</p></div>:<>
      {view==='connections'&&<div className="shop-table-scroll"><table className="shop-table shop-connections-table"><thead><tr><th>店铺</th><th>状态</th><th>访问凭据</th><th className="connection-action-cell">操作</th></tr></thead><tbody>{connections.map(c=><tr key={c.id}><td><strong>{c.display_name}</strong><small>{c.ali_id?`账号：${c.ali_id}`:c.member_id||c.login_id||'平台账号待确认'}</small></td><td><Status value={c.status} label={c.status==='reauthorize'?'需更新 Token':undefined}/></td><td>{c.authorization_type==='console_token'?'持久 Token · 已保存':<>旧版网页凭据<small>{time(c.refresh_expires_at)}</small></>}</td><td className="connection-action-cell"><div className="shop-row-actions conn-actions">{canManage&&<>
        {c.status==='connected'&&<button title="测试商品列表接口是否可用" aria-label={`测试连接 ${c.display_name}`} disabled={Boolean(busy)} onClick={()=>void action(c.id,()=>testShopConnection(c.id),'商品接口连接正常')}>测试连接</button>}
        <button aria-label={`修改 ${c.display_name} 名称`} disabled={Boolean(busy)} onClick={()=>setRename({id:c.id,name:c.display_name})}>改名</button>
        <button title="更新控制台 Token" aria-label={`更新 ${c.display_name} Token`} disabled={Boolean(busy)} onClick={()=>setTokenConnection({id:c.id,name:c.display_name,aliId:c.ali_id})}>更新 Token</button>
        {c.status!=='disabled'&&<button title="停止同步和发布，保留历史记录" aria-label={`停用 ${c.display_name}`} disabled={Boolean(busy)} onClick={()=>setDisable(c)}>停用</button>}
        <button className="shop-button danger" title="删除系统内的店铺连接记录" aria-label={`删除 ${c.display_name}`} disabled={Boolean(busy)} onClick={()=>setRemove(c)}>删除</button>
      </>}</div></td></tr>)}</tbody></table>{!connections.length&&<Empty text={configured?'还没有店铺连接':'服务器尚未配置商品应用'}/>}</div>}
      {view==='drafts'&&<div className="shop-table-scroll"><table className="shop-table"><thead><tr><th>商品</th><th>店铺</th><th>状态</th><th/></tr></thead><tbody>{drafts.map(item=><tr key={item.id}><td><strong>{item.name}</strong><small>{item.sku}</small></td><td>{item.display_name}</td><td><Status value={item.status}/>{item.last_error_code&&<small>{item.last_error_code}</small>}</td><td><button className="shop-icon" title="编辑发布草稿" aria-label={`查看草稿 ${item.name}`} disabled={Boolean(busy)} onClick={()=>void openDraft(item.id)}><ChevronRight size={17}/></button></td></tr>)}</tbody></table>{!drafts.length&&<Empty text="还没有草稿"/>}</div>}
      {view==='operations'&&<div className="shop-table-scroll"><table className="shop-table"><thead><tr><th>时间</th><th>店铺</th><th>接口 / 操作</th><th>结果</th><th>错误码</th><th>耗时</th></tr></thead><tbody>{operations.map(item=><tr key={item.id}><td>{time(item.created_at)}</td><td>{item.display_name||'—'}</td><td><code>{item.api_name}</code></td><td><Status value={item.outcome}/></td><td>{item.error_code||'—'}</td><td>{item.duration_ms} ms</td></tr>)}</tbody></table>{!operations.length&&<Empty text="暂无调用记录"/>}</div>}
    </>}
    {view==='operations'&&<div className="shop-pagination"><button className="shop-icon" title="上一页" disabled={loading||page===1||Boolean(busy)} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={17}/></button><span>第 {page} 页</span><button className="shop-icon" title="下一页" disabled={loading||Boolean(busy)||operations.length<50} onClick={()=>setPage(p=>p+1)}><ChevronRight size={17}/></button></div>}
    {tokenConnection!==undefined&&<ConsoleTokenAuthorization connection={tokenConnection} close={()=>setTokenConnection(undefined)} saved={()=>{setTokenConnection(undefined);setNotice('商品应用 Token 保存已完成');void load()}}/>}
    {rename&&<ConnectionRename connection={rename} close={()=>setRename(null)} saved={()=>{setRename(null);setNotice('店铺名称已更新');void load()}}/>}
    {remove&&<ConnectionDelete name={remove.display_name} account={remove.ali_id||remove.member_id||remove.login_id} close={()=>setRemove(null)} done={()=>{setRemove(null);setNotice('店铺连接已删除');void load()}} disableFirst={remove.status!=='disabled'} remove={async()=>{if(remove.status!=='disabled')await disableShopConnection(remove.id);await deleteShopConnection(remove.id)}}
      impact={async()=>{const u=(await getShopConnectionUsage(remove.id)).data;return{blocked:u.active_jobs?'这个店铺仍有执行中或结果待核对的任务，请先等待结束或核对结果后再删除。':null,
        removes:[u.listings&&`${u.listings} 件平台商品的本地同步记录${u.bound?`（其中 ${u.bound} 件与正式产品的关联会解除，正式产品保留）`:''}`,u.published&&`${u.published} 条本地发布记录（含平台商品 ID）`,u.drafts&&`${u.drafts} 个未发布的草稿`,u.queue_jobs&&`${u.queue_jobs} 条上架队列记录`,u.agent_jobs&&`${u.agent_jobs} 条 Agent 任务记录`].filter((x):x is string=>Boolean(x)),preserves:'正式产品、采集原始数据、图片文件、调用记录和积分流水保留；不会删除或下架 1688 平台上的商品，也不影响平台订单。'}}}/>}
    {disable&&<Modal title="停用店铺连接" close={()=>setDisable(null)}><div className="shop-modal-body"><p>{disable.display_name} 将停止发布与同步，历史记录保留。</p></div><footer><button className="shop-button" onClick={()=>setDisable(null)}>取消</button><button className="shop-button danger" disabled={Boolean(busy)} onClick={()=>void action('disable',async()=>{await disableShopConnection(disable.id);setDisable(null)},'连接已停用')}>停用连接</button></footer></Modal>}
    {create&&<CreateDraft connectionId={selected} close={()=>setCreate(false)} saved={item=>{setCreate(false);setDraft(item);void load()}}/>}
    {draft&&<DraftEditor initial={draft} targetName={connections.find(c=>c.id===draft.connection_id)?.display_name||'未知店铺'} canPublish={canPublish} close={()=>setDraft(null)} saved={()=>void load()}/>}
  </div>
}

function Status({value,label}:{value:string;label?:string}) {return <span className={`shop-status ${value==='failed'||value==='unavailable'||value==='reauthorize'?'warning':value==='connected'||value==='available'||value==='success'||value==='published'?'positive':''}`}>{label||statusNames[value]||value}</span>}
function Empty({text}:{text:string}) {return <div className="shop-empty"><Store size={28}/><p>{text}</p></div>}

function CreateDraft({connectionId,close,saved}:{connectionId:string;close:()=>void;saved:(draft:PublishDraft)=>void}) {
  const [products,setProducts]=useState<Product[]>([]),[productId,setProductId]=useState(''),[keyword,setKeyword]=useState(''),[categories,setCategories]=useState<CategoryOption[]>([]),[catId,setCatId]=useState(''),[scene,setScene]=useState('cbu'),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  useEffect(()=>{getProducts({status:'active'}).then(result=>setProducts(result.data)).catch(cause=>setError(message(cause)))},[])
return <Modal title="新建发布草稿" close={close}><form onSubmit={async e=>{e.preventDefault();setBusy(true);setError('');try{const created=(await createPublishDraft({connectionId,productId,catId,scene})).data;try{const settings=await getAgentSettings();if(settings.data.find(s=>s.id===connectionId)?.enabled)await runPublishingAgent(created.id,created.revision)}catch(cause){setError(message(cause))}saved((await getPublishDraft(created.id)).data)}catch(cause){setError(message(cause))}finally{setBusy(false)}}}><div className="shop-modal-body"><label>正式产品<select aria-label="正式产品" value={productId} onChange={e=>setProductId(e.target.value)} required><option value="">请选择已审核产品</option>{products.map(p=><option key={p.id} value={p.id}>{p.sku} · {p.name}</option>)}</select></label><label>搜索发布类目<div className="shop-inline"><input value={keyword} onChange={e=>setKeyword(e.target.value)} placeholder="产品关键词"/><button type="button" className="shop-icon" title="搜索类目" disabled={!keyword||busy} onClick={async()=>{setBusy(true);try{setCategories((await findShopCategories(connectionId,keyword)).data)}catch(cause){setError(message(cause))}finally{setBusy(false)}}}><Search size={17}/></button></div></label>{categories.length>0&&<label>类目结果<select value={catId} onChange={e=>{setCatId(e.target.value);const type=categories.find(c=>String(c.categoryID)===e.target.value)?.categoryType;if(type)setScene(type===3?'popular':type===2?'industry':'cbu')}}><option value="">请选择</option>{categories.map(c=><option key={c.categoryID} value={String(c.categoryID)}>{c.name} · {c.categoryID}</option>)}</select></label>}<div className="shop-form-columns"><label>类目 ID<input aria-label="类目 ID" required pattern="[0-9]+" value={catId} onChange={e=>setCatId(e.target.value)}/></label><label>发布场景<select value={scene} onChange={e=>setScene(e.target.value)}><option value="cbu">1688 大市场</option><option value="popular">主流商品</option><option value="industry">工业品专业化</option><option value="processing">加工定制</option></select></label></div>{error&&<p className="shop-local-error" role="alert">{error}</p>}</div><footer><button type="button" className="shop-button" onClick={close}>取消</button><button className="shop-button primary" disabled={busy||!productId||!catId}>{busy?<LoaderCircle size={16} className="spin"/>:<FilePlus2 size={16}/>}获取发布规则</button></footer></form></Modal>
}

export function DraftEditor({initial,targetName,canPublish,close,saved}:{initial:PublishDraft;targetName:string;canPublish:boolean;close:()=>void;saved:()=>void}) {
  const [draft,setDraft]=useState(initial),[values,setValues]=useState<Record<string,any>>(initial.data_body.formValues),[dirty,setDirty]=useState(false),[error,setError]=useState(''),[busy,setBusy]=useState(false),[confirm,setConfirm]=useState(false),[offerId,setOfferId]=useState(initial.offer_id||''),[albumId,setAlbumId]=useState('')
  const [confirmAbsent,setConfirmAbsent]=useState(false)
  const reviewRef=useRef<HTMLDivElement>(null)
  // Category name instead of its ID (looked up once by the server); album ID as last used for this shop.
  const [categoryPath]=useState(initial.category_path??null)
  const category=categoryPath?.length?categoryPath.join(' › '):`类目 ${initial.cat_id}`
  useEffect(()=>{getAlbums().then(r=>{const saved=r.data.find(a=>a.id===initial.connection_id)?.album_id;if(saved)setAlbumId(current=>current||saved)}).catch(()=>{})},[initial.connection_id])
  async function uploadPhoto(file:File){
    if(!/^\d{1,20}$/.test(albumId))throw new Error('请先填写店铺相册 ID。')
    if(file.size>2*1024*1024)throw new Error(`${file.name} 超过 2MB。`)
    const content=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(',')[1]);reader.onerror=reject;reader.readAsDataURL(file)})
    return (await uploadShopPhoto(draft.connection_id,{albumId,name:file.name.slice(0,30),content,mime:file.type})).data.url
  }
  useEffect(()=>{if(confirm){reviewRef.current?.scrollIntoView({block:'start',behavior:'instant'});reviewRef.current?.focus({preventScroll:true})}},[confirm])
  const [invalidFields,setInvalidFields]=useState<Record<string,boolean>>({})
  const invalid=Object.values(invalidFields).some(Boolean)
  const onInvalid=(name:string,invalid:boolean)=>{setInvalidFields(current=>({...current,[name]:invalid}));setConfirm(false)}
  const needsReview=draft.status==='unknown'||draft.status==='submitting'||Boolean(draft.queue_result_pending)
  const editable=canPublish&&!needsReview&&['draft','failed'].includes(draft.status)
  const change=(key:string,value:unknown)=>{setValues(current=>({...current,[key]:value}));setDirty(true);setConfirm(false)}
  async function save(){setBusy(true);setError('');try{const result=await savePublishDraft(draft.id,draft.revision,values);setDraft(result.data);setDirty(false);saved();if(result.missing.length)setError(`待补全：${result.missing.join('、')}`)}catch(cause){setError(message(cause))}finally{setBusy(false)}}
  const components=Object.entries(draft.platform_schema.data||{}).filter(([key,node])=>{const f=(node as any).fields;return f&&f.visible!==false&&f.label&&!['title','primaryPicture','description','saleProp','skuTable'].includes(key)&&!(node as any).type?.includes('layout')}) as [string,any][]
  const adopt=(result:{data:PublishDraft;missing:string[]})=>{setDraft(result.data);setValues(result.data.data_body.formValues);setDirty(false);setConfirm(false);setInvalidFields({});setError(result.missing.length?`待补全：${result.missing.join('、')}`:'');saved()}
  async function resolveResult(absent:boolean){
    setBusy(true);setError('')
    try{
      if(absent)await confirmDraftNotPublished(draft.id,draft.revision)
      else await reconcilePublishDraft(draft.id,offerId)
      adopt(await getPublishDraft(draft.id))
      setConfirmAbsent(false)
    }catch(cause){setError(message(cause))}finally{setBusy(false)}
  }
  const images=(values.primaryPicture?.imageList||[]) as Array<{url:string}>
  return <Modal title="商品发布草稿" close={close} wide><div className="shop-editor-context"><Status value={draft.status}/><span>{targetName} · <span title={`类目 ID ${draft.cat_id}`}>{category}</span></span>{draft.offer_id&&<a href={`https://detail.1688.com/offer/${draft.offer_id}.html`} target="_blank" rel="noreferrer">商品 {draft.offer_id} <ExternalLink size={14}/></a>}</div><div className="shop-modal-body shop-editor-fields">
    {needsReview?<section className="shop-reconcile" aria-label="核对上架结果">
      <h3>核对上架结果</h3>
      <p>请在「{targetName}」的 1688 商品管理中搜索下方草稿标题，同时查看待审核和已下架商品。</p>
      <label>已找到的平台商品 ID<input aria-label="核对平台商品 ID" value={offerId} onChange={e=>setOfferId(e.target.value.trim())} inputMode="numeric" disabled={busy||!canPublish||Boolean(draft.offer_id)}/></label>
      <div className="shop-inline">
        <button className="shop-button" disabled={busy||!canPublish||!/^\d{1,20}$/.test(offerId)} onClick={()=>void resolveResult(false)}><CheckCircle2 size={16}/>核对关联</button>
        {canPublish&&!draft.offer_id&&!confirmAbsent&&<button className="shop-button" disabled={busy} onClick={()=>setConfirmAbsent(true)}>确认未生成商品</button>}
      </div>
      {confirmAbsent&&<div className="shop-publish-review"><h4>确认 1688 店铺没有这条商品？</h4><p>恢复后可修改并重新提交，也可删除采集记录。若店铺中已有这条商品，请使用其商品 ID 核对关联，以免重复上架。</p><div className="shop-inline"><button className="shop-button" disabled={busy} onClick={()=>setConfirmAbsent(false)}>返回核对</button><button className="shop-button primary" disabled={busy} onClick={()=>void resolveResult(true)}>确认并恢复草稿</button></div></div>}
      {error&&<p className="shop-local-error" role="alert">{error}</p>}
    </section>:<AgentPanel draft={draft} disabled={!canPublish||busy||dirty||invalid} onBusy={setBusy} updated={async()=>{const result=await getPublishDraft(draft.id);adopt(result)}}/>}
    {editable&&<button className="shop-button" disabled={busy||dirty||invalid} onClick={async()=>{setBusy(true);setError('');try{adopt(await applyDraftTemplate(draft.id,draft.revision))}catch(cause){setError(message(cause))}finally{setBusy(false)}}}>应用公共模板（仅补空值）</button>}
    {editable&&<DraftProductData draftId={draft.id} revision={draft.revision} disabled={busy||dirty||invalid} setError={setError} applied={adopt}/>}
    <label>商品标题<input value={values.title||''} maxLength={draft.platform_schema.data?.title?.fields?.maxLength||128} disabled={!editable||busy} onChange={e=>change('title',e.target.value)}/></label>
    <div className="shop-images"><span className="shop-field-label">商品主图</span><div className="shop-image-grid">{images.map((image,index)=><div key={`${image.url}-${index}`}><img src={image.url.startsWith('img/')?`https://cbu01.alicdn.com/${image.url}`:image.url} alt={`主图 ${index+1}`} referrerPolicy="no-referrer"/>{editable&&<button title="移除主图" onClick={()=>change('primaryPicture',{...values.primaryPicture,imageList:images.filter((_,i)=>i!==index)})}><Trash2 size={14}/></button>}</div>)}</div>{editable&&<><label>相册 ID<input value={albumId} onChange={e=>setAlbumId(e.target.value)} inputMode="numeric"/></label><label className="shop-upload"><ImagePlus size={17}/>上传主图<input type="file" accept="image/jpeg,image/png,image/gif,image/bmp" disabled={!albumId||busy} onChange={async e=>{const file=e.target.files?.[0];if(!file)return;setBusy(true);setError('');try{const url=await uploadPhoto(file);change('primaryPicture',{...values.primaryPicture,imageList:[...images,{url}]})}catch(cause){setError(message(cause))}finally{setBusy(false);e.target.value=''}}}/></label></>}</div>
    <DetailEditor html={editable?stripDetailAppend(values.description?.detailList?.[0]?.content||''):values.description?.detailList?.[0]?.content||''} editable={editable} busy={busy} upload={uploadPhoto} onChange={html=>change('description',{detailList:[{...(values.description?.detailList?.[0]||{id:'0',title:'图文详情',isRequired:true}),content:html}]})}/>
    {editable&&draft.detailAppendPreview&&<DetailAppendPreview shop={draft.detailAppendPreview}/>}
    {(draft.platform_schema.data?.saleProp||draft.platform_schema.data?.skuTable)&&<SkuEditor draft={draft} values={values} disabled={!editable||busy} unsaved={dirty||invalid} change={next=>{setValues(current=>({...current,...next}));setDirty(true);setConfirm(false)}} adopt={adopt} onBusy={setBusy}/>}
    {components.map(([key,node])=><SchemaField key={key} name={key} fields={node.fields} value={values[key]} disabled={!editable||busy||node.fields.readonly} onChange={value=>change(key,value)} onInvalid={onInvalid}/>)}

    {!needsReview&&error&&<p className="shop-local-error" role="alert">{error}</p>}
    {confirm&&<div className="shop-publish-review" ref={reviewRef} tabIndex={-1} role="region" aria-label="确认发布到 1688"><h3>确认发布到 1688</h3><p>目标店铺：{targetName}</p><p>{values.title}</p><p>{images.length} 张主图 · {Array.isArray(values.skuTable)?values.skuTable.length:0} 个 SKU · {category} · 草稿版本 {draft.revision}</p><button className="shop-button primary" disabled={busy||dirty||invalid} onClick={async()=>{setBusy(true);setError('');try{await submitPublishDraft(draft.id,draft.revision);setDraft((await getPublishDraft(draft.id)).data);setConfirm(false);saved()}catch(cause){setError(message(cause));try{setDraft((await getPublishDraft(draft.id)).data);saved()}catch{}}finally{setBusy(false)}}}><Send size={16}/>确认提交</button></div>}
    </div><footer><button className="shop-button" onClick={close}>关闭</button>{editable&&<><button className="shop-button" disabled={!dirty||busy||invalid} onClick={()=>void save()}><Save size={16}/>保存草稿</button><button className="shop-button primary" disabled={dirty||busy||invalid} onClick={()=>{setConfirm(true);reviewRef.current?.scrollIntoView({block:'start',behavior:'instant'});reviewRef.current?.focus({preventScroll:true})}}><Send size={16}/>发布预览</button></>}</footer></Modal>
}

function SchemaField({name,fields,value,disabled,onChange,onInvalid}:{name:string;fields:any;value:any;disabled:boolean;onChange:(value:any)=>void;onInvalid:(name:string,invalid:boolean)=>void}) {
  const label=String(fields.label)+(fields.required||name==='officialLogistics'&&fields.logisticsRequired?' *':'')
  const options=Array.isArray(fields.dataSource)?fields.dataSource:[]
  if(name==='catProp')return <fieldset className="shop-property-fields"><legend>{label}</legend>{options.map((prop:any)=><SchemaField key={prop.name} name={prop.name} fields={prop} value={value?.[prop.name]} disabled={disabled||prop.readonly} onChange={next=>onChange({...value,[prop.name]:next})} onInvalid={onInvalid}/>)}</fieldset>
  // Multi-select values written by the agent; the single-choice editor below cannot show them, so they can only be cleared.
  if(Array.isArray(value)&&fields.uiType==='checkbox')return <label>{label}<input readOnly value={value.map((item:any)=>item?.text).join('、')}/><button type="button" className="shop-button" disabled={disabled} onClick={()=>onChange(null)}>清除后重选</button></label>
  if(options.length&&options.every((option:any)=>typeof option==='object'&&option!==null&&'value'in option&&'text'in option)&&fields.uiType!=='cbu_specs')return <label>{label}<select disabled={disabled} value={value?.value==null?'':String(value.value)} onChange={e=>onChange(e.target.value?options.find((option:any)=>String(option.value)===e.target.value)??(String(value?.value)===e.target.value?value:null):null)}><option value="">请选择</option>{value?.value!=null&&!options.some((option:any)=>String(option.value)===String(value.value))&&<option value={String(value.value)}>{value.text}（{value.custom?'自定义':'采集值'}）</option>}{options.map((option:any)=><option key={String(option.value)} value={String(option.value)}>{option.text}</option>)}</select></label>
  if(name==='officialLogistics'&&value?.showLogisticsCategory!=='sku')return <LogisticsEditor fields={fields} value={value} disabled={disabled} onChange={onChange}/>
  if(name==='cbuUnit')return <label>{label}<input disabled={disabled} value={value?.unit||''} onChange={e=>onChange({...value,unit:e.target.value})}/></label>
  if(fields.uiType==='cbunumber'||fields.uiType==='cbuinput'||fields.uiType==='input'){
    const noBrand=isEmptyBrandValue(fields,value)
    return <label>{label}<input disabled={disabled} type={fields.uiType==='cbunumber'?'number':'text'} min={fields.uiType==='cbunumber'?0:undefined} step={fields.precision?10**-fields.precision:1} placeholder={noBrand?'无品牌':undefined} value={noBrand?'':value??''} onChange={e=>onChange(fields.uiType==='cbunumber'?(e.target.value===''?null:Number(e.target.value)):e.target.value)}/></label>
  }
  if(Array.isArray(fields.column))return <div className="shop-schema-table"><span className="shop-field-label">{label}</span><div className="shop-table-scroll"><table className="shop-table"><thead><tr>{fields.column.filter((col:any)=>col.visible!==false).map((col:any)=><th key={col.name}>{col.label}</th>)}<th/></tr></thead><tbody>{(Array.isArray(value)?value:[]).map((row:any,index:number)=><tr key={index}>{fields.column.filter((col:any)=>col.visible!==false).map((col:any)=><td key={col.name}>{col.readonly||typeof row[col.name]==='object'?<span>{Array.isArray(row[col.name])?row[col.name].map((part:any)=>part.text||part.value).join(' / '):String(row[col.name]??'—')}</span>:<input aria-label={`${col.label} ${index+1}`} disabled={disabled} type={col.uiType==='cbunumber'?'number':'text'} step={col.precision?10**-col.precision:1} value={row[col.name]??''} onChange={e=>onChange(value.map((v:any,i:number)=>i===index?{...v,[col.name]:col.uiType==='cbunumber'?(e.target.value===''?null:Number(e.target.value)):e.target.value}:v))}/>}</td>)}<td><button className="shop-icon" title="移除报价行" disabled={disabled} onClick={()=>onChange(value.filter((_:any,i:number)=>i!==index))}><Trash2 size={15}/></button></td></tr>)}</tbody></table></div>{!disabled&&<button className="shop-button" onClick={()=>onChange([...(Array.isArray(value)?value:[]),{}])}><Plus size={15}/>添加报价行</button>}</div>
  return <JsonField name={name} onInvalid={onInvalid} label={label} value={value} disabled={disabled} onChange={onChange}/>
}
function JsonField({name,label,value,disabled,onChange,onInvalid}:{name:string;label:string;value:any;disabled:boolean;onChange:(value:any)=>void;onInvalid:(name:string,invalid:boolean)=>void}) {
  const [text,setText]=useState(JSON.stringify(value??null,null,2)),[invalid,setInvalid]=useState(false)
  useEffect(()=>setText(JSON.stringify(value??null,null,2)),[value])
  return <details className="shop-extra-field"><summary>{label}{invalid&&<span> · 格式错误</span>}</summary><textarea aria-label={label} value={text} rows={5} disabled={disabled} onChange={e=>{setText(e.target.value);try{const parsed=JSON.parse(e.target.value);setInvalid(false);onInvalid(name,false);onChange(parsed)}catch{setInvalid(true);onInvalid(name,true)}}}/><small>平台扩展字段</small></details>
}

export function ListingViewer({initial,canManage,canPublish,close,saved}:{initial:PlatformListing;canManage:boolean;canPublish:boolean;close:()=>void;saved:()=>void}) {
  const [listing,setListing]=useState(initial),[busy,setBusy]=useState(false),[error,setError]=useState(''),[stocks,setStocks]=useState<Array<{specId:string|null;label:string;before:number;after:number}>>([]),[confirm,setConfirm]=useState(false)
  useEffect(()=>{const info=listing.snapshot;setStocks(info?.skuInfos?.length?info.skuInfos.map(s=>({specId:s.specId,label:(s.attributes??[]).map(a=>a.attributeValue).filter(Boolean).join(' / ')||s.specId,before:Number(s.amountOnSale),after:Number(s.amountOnSale)})):info?.saleInfo?.amountOnSale!=null?[{specId:null,label:'商品总库存',before:Number(info.saleInfo.amountOnSale),after:Number(info.saleInfo.amountOnSale)}]:[])},[listing])
  async function refresh(){setBusy(true);setError('');try{await refreshShopListing(listing.id);setListing((await getShopListing(listing.id)).data);saved()}catch(cause){setError(message(cause))}finally{setBusy(false)}}
  return <Modal title="平台商品详情" close={close} wide><div className="shop-modal-body"><div className="shop-listing-head">{listing.image_url&&<img src={imageUrl(listing.image_url)} alt="" referrerPolicy="no-referrer"/>}<div><h3>{listing.title}</h3><p>{listing.offer_id} · <Status value={listing.status}/></p><a href={`https://detail.1688.com/offer/${listing.offer_id}.html`} target="_blank" rel="noreferrer">查看平台商品 <ExternalLink size={14}/></a></div></div><ListingComparisonPanel id={listing.id} snapshotVersion={listing.synced_at} canManage={canManage} saved={saved} onBusy={setBusy}/><div className="shop-table-scroll"><table className="shop-table"><thead><tr><th>规格</th><th>当前库存</th><th>目标库存</th></tr></thead><tbody>{stocks.map((stock,index)=><tr key={stock.specId||'total'}><td title={stock.specId??undefined}>{stock.label}</td><td>{stock.before}</td><td><input aria-label={`目标库存 ${index+1}`} type="number" min="0" step="1" disabled={!canPublish||busy} value={stock.after} onChange={e=>{setStocks(current=>current.map((s,i)=>i===index?{...s,after:Number(e.target.value)}:s));setConfirm(false)}}/></td></tr>)}</tbody></table></div>{!stocks.length&&<p className="shop-note">当前快照未包含库存，请刷新商品详情。</p>}{confirm&&<div className="shop-publish-review"><h3>确认修改平台库存</h3>{stocks.filter(s=>s.before!==s.after).map(s=><p key={s.specId||'total'}>{s.specId||'总库存'}：{s.before} → {s.after}</p>)}<button className="shop-button primary" disabled={busy} onClick={async()=>{setBusy(true);try{await updateShopStock(listing.id,stocks.map(({label:_label,...stock})=>stock));setConfirm(false);await refresh()}catch(cause){setError(message(cause))}finally{setBusy(false)}}}><CheckCircle2 size={16}/>确认修改</button></div>}{error&&<p className="shop-local-error" role="alert">{error}</p>}</div><footer><button className="shop-button" onClick={close}>关闭</button>{canManage&&<button className="shop-button" disabled={busy} onClick={()=>void refresh()}><RefreshCw size={16}/>刷新详情</button>}{canPublish&&<button className="shop-button primary" disabled={busy||!stocks.some(s=>s.before!==s.after)||stocks.some(s=>!Number.isInteger(s.after)||s.after<0)} onClick={()=>setConfirm(c=>!c)}><Package size={16}/>库存变更预览</button>}{canManage&&canPublish&&<DeleteListing listing={listing} disabled={busy} onBusy={setBusy} deleted={()=>{setListing(current=>({...current,deletion_state:'deleted',status:'deleted'}));setConfirm(false);saved()}}/>}</footer></Modal>
}
