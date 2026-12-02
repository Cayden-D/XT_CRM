import { useCallback,useEffect,useRef,useState } from 'react'
import { AlertCircle,Check,ChevronLeft,ChevronRight,Folder,FolderPlus,ImageIcon,LoaderCircle,RefreshCw,Search,Star,Trash2,Upload,X } from 'lucide-react'
import { getShopConnections,type ShopConnection } from './1688Api'
import type { SessionUser } from './api'
import { has,navigate } from './navigation'
import { NeedShop } from './ui'
import { deleteShopAlbum,deleteShopAlbumPhoto,getAlbumPhotos,getShopAlbums,setDefaultShopAlbum,type AlbumOverview,type AlbumType,type PhotoPage,type ShopPhoto } from './albumManagerApi'
import { AlbumDialog,AlbumUploadDialog,CreateAlbumDialog,PhotoPreview } from './AlbumManagerDialogs'
import './1688.css'
import './albumManager.css'
const types:{[K in AlbumType]:string}={CUSTOM:'自定义相册',MY:'系统相册',AUDITING:'审核中',NOPASS:'未通过',OFF:'已下架'}
const message=(e:unknown)=>e instanceof Error?e.message:'相册操作失败，请重试。'
const size=(v:string|null|undefined)=>{if(v==null)return '未返回';const n=Number(v);return n>=1024**3?`${(n/1024**3).toFixed(2)} GB`:n>=1024**2?`${(n/1024**2).toFixed(1)} MB`:`${n.toLocaleString('zh-CN')} B`}
export default function AlbumManagerPage({user}:{user:SessionUser}){
 const readable=has(user,'integration:read'),uploadable=has(user,'integration:publish'),manageable=has(user,'integration:manage')&&uploadable
 const [shops,setShops]=useState<ShopConnection[]>([]),[shop,setShop]=useState(''),[shopsLoading,setShopsLoading]=useState(true),[shopError,setShopError]=useState('')
 const [type,setType]=useState<AlbumType>('CUSTOM'),[overview,setOverview]=useState<AlbumOverview|null>(null),[loading,setLoading]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[search,setSearch]=useState(''),[album,setAlbum]=useState('')
 const [photos,setPhotos]=useState<PhotoPage|null>(null),[photosLoading,setPhotosLoading]=useState(false),[photosError,setPhotosError]=useState(''),[page,setPage]=useState(1),[pageSize,setPageSize]=useState(20),[selected,setSelected]=useState<Set<string>>(new Set())
 const [busy,setBusy]=useState(false),[creating,setCreating]=useState(false),[uploading,setUploading]=useState(false),[preview,setPreview]=useState<ShopPhoto|null>(null),[confirm,setConfirm]=useState<'album'|'photos'|null>(null)
 const preferred=useRef<{shop:string;id:string}|null>(null)
 const listSequence=useRef(0),photoSequence=useRef(0),current=overview?.albums.find(a=>a.id===album),canWrite=uploadable&&['CUSTOM','MY'].includes(type)
 const loadShops=useCallback(async()=>{setShopsLoading(true);setShopError('');try{const result=await getShopConnections();setShops(result.data);setShop(id=>result.data.some(s=>s.id===id&&s.status==='connected')?id:result.data.find(s=>s.status==='connected')?.id??'')}catch(e){setShopError(message(e))}finally{setShopsLoading(false)}},[])
 useEffect(()=>{if(readable)void loadShops();else setShopsLoading(false)},[readable,loadShops])
 const load=useCallback(async()=>{
  if(!shop)return;const seq=++listSequence.current;setLoading(true);setError('')
  try{const result=await getShopAlbums(shop,type);if(seq!==listSequence.current)return;setOverview(result.data);const wanted=preferred.current?.shop===shop?preferred.current.id:null;setAlbum(id=>wanted&&result.data.albums.some(a=>a.id===wanted)?wanted:result.data.albums.some(a=>a.id===id)?id:result.data.albums.find(a=>a.id===result.data.defaultAlbumId)?.id??result.data.albums[0]?.id??'');if(wanted&&result.data.albums.some(a=>a.id===wanted))preferred.current=null}
  catch(e){if(seq===listSequence.current)setError(message(e))}finally{if(seq===listSequence.current)setLoading(false)}
 },[shop,type])
 useEffect(()=>{setOverview(null);setAlbum('');setPhotos(null);setPage(1);setSelected(new Set());void load();return()=>{listSequence.current++}},[load])
 const loadPhotos=useCallback(async()=>{
  if(!shop||!album)return;const seq=++photoSequence.current;setPhotosLoading(true);setPhotosError('')
  try{const result=await getAlbumPhotos(shop,album,page,pageSize);if(seq===photoSequence.current)setPhotos(result.data)}catch(e){if(seq===photoSequence.current)setPhotosError(message(e))}finally{if(seq===photoSequence.current)setPhotosLoading(false)}
 },[shop,album,page,pageSize])
 useEffect(()=>{setPhotos(null);setSelected(new Set());void loadPhotos();return()=>{photoSequence.current++}},[loadPhotos])
 async function refresh(){await Promise.all([load(),loadPhotos()])}
 async function setDefault(){if(!current||busy)return;setBusy(true);setNotice('');try{await setDefaultShopAlbum(shop,current.id);setNotice('默认上传相册已更新，后续自动上传会使用这个相册。');await load()}catch(e){setNotice(message(e))}finally{setBusy(false)}}
 async function remove(){
  if(busy||!current)return;setBusy(true);setNotice('')
  try{
   if(confirm==='album'){await deleteShopAlbum(shop,current.id);setNotice('空相册已删除。')}
   else{let done=0;for(const id of selected){try{await deleteShopAlbumPhoto(shop,current.id,id,page,pageSize);done++}catch(e){throw new Error(`已删除 ${done} 张，后续删除已停止。${message(e)}`)}}setNotice(`已删除 ${done} 张图片。`)}
  }catch(e){setNotice(message(e))}finally{setConfirm(null);setBusy(false);setSelected(new Set());await refresh()}
 }
 const toggle=(id:string)=>setSelected(prev=>{const next=new Set(prev);if(next.has(id))next.delete(id);else next.add(id);return next})
 const filtered=overview?.albums.filter(a=>a.name.toLowerCase().includes(search.trim().toLowerCase()))??[]
 if(!readable)return <section className="state-card"><h2>没有查看店铺相册的权限</h2></section>
 return <div className="shop-workspace am-page"><header className="am-heading"><div><h2>相册管理</h2><p>管理店铺相册与商品图片</p></div><div className="am-commands"><button className="shop-icon" aria-label="刷新相册管理" title="刷新" disabled={loading||busy||shopsLoading} onClick={()=>void (shop?refresh():loadShops())}><RefreshCw size={17}/></button>{shop&&uploadable&&<button className="shop-button primary" disabled={busy} onClick={()=>setCreating(true)}><FolderPlus size={16}/>新建相册</button>}</div></header>
  {notice&&<p className="shop-feedback" role="status"><Check size={16}/><span>{notice}</span><button aria-label="关闭相册提示" onClick={()=>setNotice('')}><X size={15}/></button></p>}
  {shopError?<section className="state-card" role="alert"><p>{shopError}</p><button className="shop-button" onClick={()=>void loadShops()}>重新读取店铺</button></section>:shopsLoading?<div className="shop-empty" role="status">正在读取店铺…</div>:!shop?<NeedShop text={shops.length?'店铺需要重新授权':'先授权商品应用，再管理店铺相册'}/>:<>
   <div className="am-filters"><label>店铺<select aria-label="相册所属店铺" value={shop} disabled={busy} onChange={e=>{setShop(e.target.value);setNotice('')}}>{shops.map(s=><option key={s.id} value={s.id} disabled={s.status!=='connected'}>{s.display_name}{s.status!=='connected'?'（不可用）':''}</option>)}</select></label><label>相册类型<select aria-label="相册类型" value={type} disabled={busy} onChange={e=>{setType(e.target.value as AlbumType);setSearch('')}}>{Object.entries(types).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label><div className="am-capacity"><span>店铺空间</span><b>{size(overview?.capacity?.used)} / {size(overview?.capacity?.total)}</b>{overview?.capacity?.full===true&&<strong>空间已满</strong>}{overview?.capacityError&&<small>{overview.capacityError}</small>}</div></div>
   {error?<section className="state-card" role="alert"><AlertCircle size={26}/><h3>相册读取失败</h3><p>{error}</p><button className="shop-button" onClick={()=>void load()}>重试相册</button><button className="shop-button" onClick={()=>navigate('settings/shops')}>查看店铺授权</button></section>:loading&&!overview?<div className="am-skeleton" aria-busy="true">正在读取相册…</div>:overview&&<div className="am-layout">
    <aside className="am-albums" aria-label="店铺相册列表"><div className="am-album-search"><Search size={15}/><input aria-label="搜索相册名称" placeholder="搜索相册" value={search} onChange={e=>setSearch(e.target.value)}/></div><p className="am-count">{types[type]} · {overview.albums.length} 个</p>{filtered.map(a=><button key={a.id} className={`am-album ${a.id===album?'selected':''}`} disabled={busy} aria-pressed={a.id===album} onClick={()=>{setAlbum(a.id);setPage(1)}}><Folder size={21}/><span><b>{a.name}</b><small>ID {a.id}{a.photoCount!=null?` · ${a.photoCount} 张`:''}</small></span>{overview.defaultAlbumId===a.id&&<Star size={14} aria-label="默认上传相册"/>}</button>)}{!filtered.length&&<div className="am-no-albums"><Folder size={28}/><p>{search?'没有匹配的相册':'还没有这种类型的相册'}</p>{uploadable&&!search&&<button className="shop-button" onClick={()=>setCreating(true)}>新建相册</button>}</div>}</aside>
    <section className="am-content" aria-label="相册图片">{current?<><header className="am-content-head"><div><h3>{current.name}</h3><small>相册 ID {current.id}{overview.defaultAlbumId===current.id?' · 默认上传相册':''}</small></div><div className="am-commands">{manageable&&type==='CUSTOM'&&<><button className="shop-button" disabled={busy||overview.defaultAlbumId===current.id} onClick={()=>void setDefault()}><Star size={15}/>设为默认上传</button><button className="shop-icon" aria-label="删除空相册" title="删除非默认的空相册" disabled={busy||overview.defaultAlbumId===current.id} onClick={()=>setConfirm('album')}><Trash2 size={16}/></button></>}{canWrite&&<button className="shop-button primary" disabled={busy} onClick={()=>setUploading(true)}><Upload size={15}/>上传图片</button>}</div></header>
     {photosError?<div className="am-empty" role="alert"><AlertCircle size={25}/><p>{photosError}</p><button className="shop-button" onClick={()=>void loadPhotos()}>重试图片</button></div>:photosLoading?<div className="am-photo-grid" aria-label="正在加载相册图片" aria-busy="true">{Array.from({length:8},(_,i)=><div className="am-photo-skeleton" key={i}/>)}</div>:photos&&<>
      <div className="am-photo-tools"><span>{photos.total==null?`本页 ${photos.photos.length} 张`:`共 ${photos.total} 张图片`}</span>{manageable&&canWrite&&photos.photos.length>0&&<><label><input type="checkbox" aria-label="全选本页图片" checked={photos.photos.every(p=>selected.has(p.id))} disabled={busy} onChange={e=>setSelected(new Set(e.target.checked?photos.photos.map(p=>p.id):[]))}/>全选本页</label>{selected.size>0&&<button className="shop-button danger" disabled={busy} onClick={()=>setConfirm('photos')}><Trash2 size={14}/>删除所选（{selected.size}）</button>}</>}</div>
      {photos.photos.length?<div className="am-photo-grid">{photos.photos.map(p=><article className="am-photo" key={p.id}><button className="am-photo-image" aria-label={`预览图片 ${p.name}`} onClick={()=>setPreview(p)}>{p.url?<img src={p.url} alt={p.name} loading="lazy" referrerPolicy="no-referrer" onError={e=>{e.currentTarget.hidden=true}}/>:<ImageIcon size={30}/>}</button>{manageable&&canWrite&&<label className="am-pick"><input type="checkbox" disabled={busy} aria-label={`选择图片 ${p.name}`} checked={selected.has(p.id)} onChange={()=>toggle(p.id)}/></label>}<div className="am-photo-info"><b title={p.name}>{p.name}</b><small>ID {p.id}</small>{p.width&&p.height&&<small>{p.width} × {p.height}</small>}</div></article>)}</div>:<div className="am-empty"><ImageIcon size={32}/><h3>{page>1?'本页没有图片':'相册还没有图片'}</h3>{canWrite&&page===1&&<button className="shop-button" onClick={()=>setUploading(true)}>上传第一张图片</button>}</div>}
      <nav className="am-pagination" aria-label="相册图片分页"><label>每页<select aria-label="相册图片每页数量" value={pageSize} disabled={busy} onChange={e=>{setPageSize(Number(e.target.value));setPage(1)}}><option value="12">12 张</option><option value="20">20 张</option></select></label><button className="shop-icon" aria-label="相册图片上一页" disabled={busy||page<=1} onClick={()=>setPage(p=>p-1)}><ChevronLeft size={17}/></button><span>第 {page} 页</span><button className="shop-icon" aria-label="相册图片下一页" disabled={busy||!photos.hasMore} onClick={()=>setPage(p=>p+1)}><ChevronRight size={17}/></button></nav>
     </>}
    </>:<div className="am-empty"><Folder size={34}/><p>选择一个相册查看图片</p></div>}</section>
   </div>}
  </>}
  {creating&&<CreateAlbumDialog shop={shop} close={()=>setCreating(false)} saved={id=>{preferred.current={shop,id};setCreating(false);setType('CUSTOM');setAlbum(id);setNotice('相册已新建。');void load()}}/>}
  {uploading&&current&&<AlbumUploadDialog shop={shop} album={current} type={type} close={()=>setUploading(false)} changed={()=>void refresh()}/>}
  {preview&&<PhotoPreview photo={preview} close={()=>setPreview(null)}/>}
  {confirm&&<AlbumDialog title={confirm==='album'?'删除这个空相册？':`删除所选 ${selected.size} 张店铺图片？`} busy={busy} close={()=>setConfirm(null)}><div className="shop-modal-body"><p>{confirm==='album'?`删除“${current?.name}”。只允许删除非默认、没有图片的自定义相册。`:'图片会从当前店铺相册删除，引用这些图片的商品可能受到影响，删除后无法恢复。'}</p></div><footer><button className="shop-button" disabled={busy} onClick={()=>setConfirm(null)}>取消</button><button className="shop-button danger" disabled={busy} onClick={()=>void remove()}>{busy&&<LoaderCircle size={15} className="spin"/>}确认删除</button></footer></AlbumDialog>}
 </div>
}
