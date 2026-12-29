import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertCircle, Clock3, ExternalLink, Inbox, Package, Plus, RefreshCw, Search, SearchX, X } from 'lucide-react'
import { ApiError, type SessionUser } from './api'
import { getShopListing, getListingSync, startListingSync, stopListingSync, type CatalogGroup, type CatalogItem, type CatalogShop, type CatalogSort, type ListingSyncJob, type ListingSyncMode, type ListingSyncState, type PlatformListing } from './1688Api'
import { ListingViewer } from './1688Page'
import ListingSyncPanel, { listingSyncActive } from './ListingSyncPanel'
import CatalogDetail from './CatalogDetail'
import { request } from './api'
import Pagination, { useDebounced } from './Pagination'
import { NeedShop } from './ui'
import { ago } from './ProductCollectionsPage'

const permission = (user: SessionUser, name: string) => (user.permissions || []).some(v => v === '*' || v === name || v === `${name.split(':')[0]}:*`)
const imageUrl = (value: string) => value.startsWith('img/') ? `https://cbu01.alicdn.com/${value}` : value
const yuan = (value: number) => `¥${value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
const priceText = (item: CatalogItem) => item.price_min == null ? '价格待同步' : item.price_max != null && item.price_max > item.price_min ? `${yuan(item.price_min)}–${item.price_max.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : yuan(item.price_min)
/** 1688 stock is often a large placeholder; show it compactly. */
const compact = (n: number) => n >= 10_000 ? `${(n / 10_000).toLocaleString('zh-CN', { maximumFractionDigits: 1 })} 万` : n.toLocaleString('zh-CN')
const groupNames: Record<CatalogGroup, string> = { on_sale: '在售', expired: '已过期', other: '其他状态' }
const statusNames: Record<string, string> = { published: '在售', 'member expired': '已过期', expired: '已过期', auditing: '审核中', new: '新发布', TBD: '待处理' }
const sortNames: Record<CatalogSort, string> = { recent: '最近更新', sales: '近 30 天销量', price_asc: '价格从低到高', price_desc: '价格从高到低', stock: '库存从少到多' }
const message = (cause: unknown) => cause instanceof ApiError || cause instanceof Error ? cause.message : '操作失败，请重试。'

/** 在售商品: what is actually listed on the shop's 1688 storefront (as last synced), with 30-day sales. */
export default function PlatformCatalog({ user, onAdd }: { user: SessionUser; onAdd?: () => void }) {
  const canManage = permission(user, 'integration:manage'), canPublish = permission(user, 'integration:publish'), canSeeShop = permission(user, 'integration:read')
  const [detailId, setDetailId] = useState(''), [missingPackage, setMissingPackage] = useState(false)
  const [items, setItems] = useState<CatalogItem[]>([]), [facets, setFacets] = useState<Record<CatalogGroup, number>>({ on_sale: 0, expired: 0, other: 0 }), [shops, setShops] = useState<CatalogShop[]>([])
  const [group, setGroup] = useState<CatalogGroup>('on_sale'), [sort, setSort] = useState<CatalogSort>('recent'), [shop, setShop] = useState(''), [search, setSearch] = useState(''), [category, setCategory] = useState(''), [categories, setCategories] = useState<{ name: string; count: number }[]>([])
  const [page, setPage] = useState(1), [pageSize, setPageSize] = useState(24), [total, setTotal] = useState(0)
  const [loaded, setLoaded] = useState(false), [loading, setLoading] = useState(true), [error, setError] = useState(''), [notice, setNotice] = useState('')
  const [viewing, setViewing] = useState<PlatformListing | null>(null)
  const [syncState, setSyncState] = useState<ListingSyncState | null>(null)
  const [syncPanel, setSyncPanel] = useState(false)
  const [syncBusy, setSyncBusy] = useState(false)
  const [syncRefresh, setSyncRefresh] = useState(0)
  const [syncError, setSyncError] = useState('')
  const finished = useRef<string | null>(null)
  const query = useDebounced(search.trim())
  useEffect(() => { setPage(1) }, [query, group, sort, shop, pageSize, missingPackage, category])
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const params = new URLSearchParams(Object.entries({ connectionId: shop, group, search: query, sort, page: String(page), pageSize: String(pageSize), missingPackage: missingPackage ? 'true' : '', category }).filter(([, v]) => v))
      const r = await request<{ data: CatalogItem[]; total: number; facets: Record<CatalogGroup, number>; shops: CatalogShop[]; categories: { name: string; count: number }[] }>(`/api/products/catalog?${params}`)
      setItems(r.data); setFacets(r.facets); setShops(r.shops); setCategories(r.categories ?? []); setTotal(r.total); setLoaded(true)
      if (!r.data.length && page > 1 && r.total) setPage(Math.ceil(r.total / pageSize))
    } catch (cause) { setError(message(cause)) } finally { setLoading(false) }
  }, [shop, group, query, sort, page, pageSize, missingPackage, category])
  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!canManage) return
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function poll() {
      let delay = 15_000
      try {
        const state = await getListingSync(controller.signal)
        if (controller.signal.aborted) return
        setSyncState(state)
        setSyncError('')
        if (state.jobs.some(listingSyncActive)) delay = 3_000
      } catch (error) {
        if (!controller.signal.aborted) setSyncError(message(error))
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(() => void poll(), delay)
      }
    }
    void poll()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [canManage, syncRefresh])
  useEffect(() => {
    if (!syncState) return
    const key = syncState.jobs.filter(j => j.finished_at).map(j => `${j.run_id}:${j.finished_at}`).join(',')
    if (finished.current !== null && key && key !== finished.current) void load()
    finished.current = key
  }, [syncState, load])

  const connected = shops.filter(s => s.status === 'connected' && (!shop || s.id === shop))
  const jobs = syncState?.jobs ?? []
  const activeJobs = jobs.filter(listingSyncActive)
  const active = activeJobs.length === 1 ? activeJobs[0] : null
  const syncSummary = active
    ? `${active.display_name} · ${active.status === 'queued' ? '排队中' : '同步中'} · 已读取 ${active.read_count}${active.total === null ? '' : ` / ${active.total}`} 件`
    : activeJobs.length ? `${activeJobs.length} 家店铺正在后台同步或排队` : ''
  const syncing = connected.length > 0 && connected.every(s => activeJobs.some(j => j.connection_id === s.id))
  const incremental = connected.length > 0 && connected.every(s => s.listings_synced_through)
  const lastSync = shops.filter(s => !shop || s.id === shop).map(s => s.listings_synced_through).filter(Boolean).sort().at(-1) ?? null
  const refreshSync = () => setSyncRefresh(value => value + 1)
  async function sync(mode: ListingSyncMode = 'incremental') {
    setSyncBusy(true)
    try {
      const { data } = await startListingSync(shop || null, mode)
      setNotice(data.queued ? '已加入后台同步，离开页面后仍会继续。' : '所选店铺已在后台同步。')
      refreshSync()
    } catch (cause) { setNotice(message(cause)) } finally { setSyncBusy(false) }
  }
  async function stop(job: ListingSyncJob) {
    setSyncBusy(true)
    try {
      await stopListingSync(job.run_id)
      setNotice('已停止同步，已保存的商品可以继续查看。')
    } catch (cause) { setNotice(message(cause)) } finally { setSyncBusy(false); refreshSync() }
  }
  const open = (item: CatalogItem) => setDetailId(item.id)
  async function openPlatform() { try { setViewing((await getShopListing(detailId)).data) } catch (cause) { setError(message(cause)) } }
  const changePage = (next: number) => { setPage(next); document.querySelector('.catalog-head')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }
  const filtered = Boolean(query || shop || missingPackage || category)
  const noShops = loaded && !shops.length

  return <>
    {notice && <div className="inline-notice">{notice}<button onClick={() => setNotice('')} aria-label="关闭提示"><X size={14} /></button></div>}
    <section className="catalog-head">
      <div className="catalog-search"><Search size={16} /><input value={search} onChange={e => setSearch(e.target.value)} placeholder="搜索标题、1688 商品 ID 或货号" aria-label="搜索平台商品" />{search && <button onClick={() => setSearch('')} aria-label="清除搜索"><X size={14} /></button>}</div>
      {shops.length > 1 && <select className="catalog-select" value={shop} onChange={e => setShop(e.target.value)} aria-label="店铺"><option value="">全部店铺</option>{shops.map(s => <option key={s.id} value={s.id}>{s.display_name || '未命名店铺'}</option>)}</select>}
      {(categories.length > 0 || category) && <select className="catalog-select" value={category} onChange={e => setCategory(e.target.value)} aria-label="产品类型"><option value="">全部类型</option>{category && !categories.some(c => c.name === category) && <option value={category}>{category}</option>}{categories.map(c => <option key={c.name} value={c.name}>{c.name}（{c.count}）</option>)}</select>}
      <select className="catalog-select" value={sort} onChange={e => setSort(e.target.value as CatalogSort)} aria-label="排序">{(Object.keys(sortNames) as CatalogSort[]).map(k => <option key={k} value={k}>{sortNames[k]}</option>)}</select>
      <label className="catalog-check"><input type="checkbox" checked={missingPackage} onChange={e => setMissingPackage(e.target.checked)} />只看缺件重尺</label>
      {onAdd && <button className="catalog-secondary" onClick={onAdd}><Plus size={15} />手动添加</button>}
      {canManage && <>
        <button className="catalog-secondary" aria-expanded={syncPanel} aria-controls={syncPanel ? 'listing-sync-panel' : undefined} onClick={() => setSyncPanel(value => !value)}><Clock3 size={16} />同步设置{activeJobs.length > 0 && `（${activeJobs.length}）`}</button>
        <button className="catalog-primary" disabled={!connected.length || syncBusy || syncing} onClick={() => void sync()}><RefreshCw size={16} />{incremental ? '同步变动' : '同步平台商品'}</button>
        {incremental && <button className="catalog-secondary" disabled={syncBusy || syncing} onClick={() => void sync('full')}>全量同步</button>}
      </>}
    </section>
    {canManage && syncError && <p className="catalog-sync-note" role="status">无法读取同步状态：{syncError}</p>}
    {canManage && syncPanel && (syncState
      ? <ListingSyncPanel settings={syncState.settings} jobs={jobs} stop={job => void stop(job)} busy={syncBusy} changed={refreshSync} />
      : <p className="catalog-sync-note" role="status">{syncError ? '同步状态读取失败，系统会自动重试。' : '正在读取同步设置…'}</p>)}
    <div className="catalog-subhead">
      <div className="catalog-tabs" role="tablist" aria-label="平台状态">{(Object.keys(groupNames) as CatalogGroup[]).filter(k => k !== 'other' || facets.other > 0).map(k =>
        <button key={k} role="tab" aria-selected={group === k} className={group === k ? 'active' : ''} onClick={() => setGroup(k)}>{groupNames[k]}<span>{facets[k]}</span></button>)}</div>
      <span className="catalog-sync-note" role="status">{syncSummary || (lastSync ? `同步于 ${ago(lastSync)}` : '尚未同步')}</span>
    </div>
    {error && <section className="state-card error-state compact"><AlertCircle size={25} /><h2>出了点问题</h2><p>{error}</p><button onClick={() => void load()}><RefreshCw size={15} />重新加载</button></section>}
    {!error && !loaded && <section className="card-grid" aria-busy="true">{Array.from({ length: 8 }, (_, i) => <div key={i} className="card-skeleton"><div /><span /><span /><span /></div>)}</section>}
    {!error && noShops && <NeedShop text="还没有连接 1688 店铺" />}
    {!error && loaded && !noShops && !items.length && (filtered
      ? <section className="state-card compact"><SearchX size={26} /><h2>没有符合条件的商品</h2><p>换个关键词，或切换店铺。</p><button onClick={() => { setSearch(''); setShop(''); setMissingPackage(false) }}>清除筛选</button></section>
      : <section className="state-card compact"><Inbox size={28} /><h2>{group === 'on_sale' ? '还没有在售商品' : `没有${groupNames[group]}的商品`}</h2>{canManage && connected.length > 0 && <button onClick={() => void sync()} disabled={syncing || syncBusy}><RefreshCw size={15} />同步平台商品</button>}</section>)}
    {!error && loaded && items.length > 0 && <section className={`card-grid ${loading ? 'is-loading' : ''}`}>{items.map(item => <article key={item.id} className="goods-card">
      <button className="goods-media" onClick={() => void open(item)} aria-label={`查看 ${item.title}`}><Package size={28} />{item.image_url && <img src={imageUrl(item.image_url)} alt="" loading="lazy" referrerPolicy="no-referrer" onError={e => { e.currentTarget.style.display = 'none' }} />}
        {item.category && <span className="goods-source">{item.category}</span>}<span className={`goods-stage ${item.status === 'published' ? 'product-active' : item.status.includes('expired') ? 'product-inactive' : 'product-draft'}`}>{statusNames[item.status] ?? item.status}</span></button>
      <div className="goods-body">
        <button className="goods-title" onClick={() => void open(item)} title={item.title}>{item.title}</button>
        <div className="goods-price"><strong>{priceText(item)}</strong><span>{item.sku_count ? `${item.sku_count} 个 SKU` : item.unit ? `按${item.unit}` : ''}</span></div>
        <div className="goods-stats">
          {item.sales_quantity != null && <span className={item.sales_quantity > 0 ? 'hot' : ''}>{item.sales_quantity > 0 ? <>近 30 天售 <b>{item.sales_quantity.toLocaleString('zh-CN')}</b>{item.unit ?? '件'} · {yuan(item.sales_amount)}</> : '近 30 天暂无成交'}</span>}
          {item.stock != null && <span>库存 {compact(item.stock)}</span>}
        </div>
        {item.package_weight_g != null ? <span className="goods-saved">已有件重尺</span> : <span className="goods-missing">缺件重尺</span>}
      </div>
      <footer className="goods-foot"><span className="goods-id" title={item.cargo_number ? `货号 ${item.cargo_number}` : undefined}>{item.cargo_number ? `货号 ${item.cargo_number}` : `ID ${item.offer_id}`}</span>
        <a className="goods-icon" href={`https://detail.1688.com/offer/${item.offer_id}.html`} target="_blank" rel="noreferrer" title="在 1688 查看" aria-label={`在 1688 查看 ${item.title}`}><ExternalLink size={14} /></a></footer>
    </article>)}</section>}
    {!error && loaded && items.length > 0 && <Pagination page={page} pageSize={pageSize} total={total} onPage={changePage} onPageSize={setPageSize} unit="件" />}
    {detailId && !viewing && <CatalogDetail user={user} listingId={detailId} close={() => setDetailId('')} changed={text => { if (text) setNotice(text); void load() }} openPlatform={canSeeShop ? () => void openPlatform() : undefined} />}
    {viewing && <ListingViewer initial={viewing} canManage={canManage} canPublish={canPublish} close={() => setViewing(null)} saved={() => void load()} />}
  </>
}
