import PurchaseHistoryPanel from './PurchaseHistoryPanel'
import CatalogPhotos from './CatalogPhotos'
import type { SessionUser } from './api'
import { useEffect, useState, type ReactNode } from 'react'
import { ExternalLink, Package, Pencil, X } from 'lucide-react'
import { catalogTypes } from '../shared/product-library'
import { measurementLabels } from '../shared/product-attributes'
import { useLibraryDialog } from './ProductLibraryEditor'
import { formatMoney } from './ProductLibraryFields'
import type { LibraryOffer, LibraryProduct } from './productLibraryApi'
import { CatalogOfferLink, CatalogPlatformInfo } from './CatalogDetail'
import { getCatalogListing, type CatalogListingDetail } from './productAttributesApi'

type Offer = LibraryOffer & { synced: boolean }

function LibraryPlatformInfo({offer,productId,actions}:{offer:Offer;productId:string;actions?:ReactNode}){
  const [listing,setListing]=useState<CatalogListingDetail['listing']|null>(null),[error,setError]=useState(false)
  useEffect(()=>{
    if(!offer.synced)return
    let active=true
    getCatalogListing(offer.id).then(({data})=>{
      if(!active)return
      if(data.listing.product_id!==productId){setError(true);return}
      setListing(data.listing)
    }).catch(()=>{if(active)setError(true)})
    return ()=>{active=false}
  },[offer.id,offer.synced,productId])
  if(listing)return <CatalogPlatformInfo listing={listing} actions={actions}/>
  return <section className="attr-section" aria-label="平台信息">
    <div className="attr-head"><div><p className="kicker">1688</p><h3>平台信息</h3></div>{actions&&<div className="attr-actions">{actions}</div>}</div>
    <dl className="catalog-facts"><div><dt>店铺</dt><dd>{offer.shop??'—'}</dd></div><div><dt>商品 ID</dt><dd>{offer.offer_id}</dd></div></dl>
    <p className="pl-help" role="status">{!offer.synced?'平台已返回商品 ID，详细资料待同步。':error?'暂时无法读取平台资料。':'正在读取平台资料…'}</p>
  </section>
}

export default function ProductLibraryDetail({product:p,user,close,edit,photosChanged,connectionId}:{product:LibraryProduct;user?:SessionUser;close:()=>void;edit?:()=>void;photosChanged?:()=>void;connectionId?:string}){
  const [cover,setCover]=useState(p.catalog_cover_url??null)
  const [image,setImage]=useState(cover??p.images[0]??''),ref=useLibraryDialog(),f=p.financials
  const gallery=cover?[cover,...p.images]:p.images
  const offers:Offer[]=[
    ...p.listings.filter(l=>(l.deletion_state??'active')==='active'&&!/expired|deleted/i.test(l.status)).map(l=>({...l,synced:true})),
    ...(p.unsynced_offers??[]).map(l=>({...l,synced:false})),
  ].filter(l=>/^\d{1,20}$/.test(l.offer_id))
  const [offerId,setOfferId]=useState('')
  const offer=offers.find(l=>l.id===offerId)??offers.find(l=>l.connection_id===connectionId)??offers[0]
  const source=p.from_collection?'采集转入':'系统产品资料'
  const publication=p.system_publication==='published'?'通过系统提交到 1688':p.system_publication==='pending'?'上架结果待核对':offer?'已关联 1688':''
  return <div className="pl-layer"><button className="pl-scrim" aria-label="关闭产品详情" onClick={close}/><section className="pl-dialog pl-detail" ref={ref} role="dialog" aria-modal="true" aria-labelledby="pl-detail-title" onKeyDown={e=>{if(e.key==='Escape')close()}}>
    <header><div><h2 id="pl-detail-title">产品资料</h2><p>{p.sku}</p></div><div className="pl-header-actions">{offer&&<CatalogOfferLink offerId={offer.offer_id} className="pl-secondary pl-platform-link"/>}{edit&&<button className="pl-secondary" onClick={edit}><Pencil size={15}/>编辑资料</button>}<button className="pl-icon" aria-label="关闭产品详情" onClick={close}><X size={20}/></button></div></header>
    <div className="pl-detail-body"><div className="pl-detail-overview"><div className="pl-gallery"><div className="pl-gallery-main">{image?<img src={image} alt={p.name} referrerPolicy="no-referrer"/>:<Package size={48}/>}</div><div className="pl-gallery-thumbs">{gallery.map((url,i)=><button key={i} className={image===url?'selected':''} aria-label={cover===url?'查看目录主图':`查看产品图片 ${i+1}`} onClick={()=>setImage(url)}><img src={url} alt="" referrerPolicy="no-referrer"/></button>)}</div></div>
      <div><div className="pl-product-tags"><span className={`pl-type pl-${p.catalog_type}`}>{catalogTypes[p.catalog_type]}</span>{p.catalog_group&&<span>{p.catalog_group}</span>}</div><h2>{p.name}</h2><p className="pl-detail-company">{p.supplier_name??'尚未填写生产商 / 参考公司'}</p>
        <dl className="pl-detail-prices">{[['默认售价',f.sale],['默认成本',f.cost],['单件税费',f.tax],['其他单件费用',f.other],['单件预估利润',f.profit]].map(([label,value])=><div key={label as string} className={label==='单件预估利润'&&f.profit!=null&&f.profit<0?'pl-loss':''}><dt>{label}</dt><dd>{formatMoney(value as number|null,p.base_currency)}</dd></div>)}<div><dt>利润率</dt><dd>{f.margin==null?'未核算':`${f.margin}%`}</dd></div></dl>
        <p className="pl-help">利润按已录入的单件成本、税费及其他费用计算。SKU 有独立定价时以下表为准。</p>
        {p.reference_url&&<a className="pl-external" href={p.reference_url} target="_blank" rel="noreferrer">查看参考链接<ExternalLink size={13}/></a>}
        <p className="pl-help">来源：{source}{publication&&` · ${publication}`}{offer?.shop&&` · ${offer.shop}`}</p>
      </div></div>
      {offer&&<div className="pl-platform-info"><LibraryPlatformInfo key={offer.id} offer={offer} productId={p.id} actions={offers.length>1&&
        <select aria-label="切换平台店铺" value={offer.id} onChange={e=>setOfferId(e.target.value)}>{offers.map(l=><option key={l.id} value={l.id}>{l.shop??'1688 店铺'} · {l.offer_id}</option>)}</select>
      }/></div>}
      <CatalogPhotos kind="product" id={p.id} editable={Boolean(edit)} changed={url=>{setCover(url);setImage(url??p.images[0]??'');photosChanged?.()}}/>
      {user&&<PurchaseHistoryPanel scope={{kind:'product',id:p.id}} user={user}/>}
      {p.description&&<section><h3>产品介绍</h3><p className="pl-description">{p.description.replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ')}</p></section>}
      <section><h3>SKU 与单件核算（{p.variants.length}）</h3>{p.variants.length?<div className="pl-table-wrap"><table className="pl-sku-table"><thead><tr><th>规格</th><th>售价</th><th>成本</th><th>税费</th><th>其他费用</th><th>预估利润</th><th>利润率</th><th>库存</th></tr></thead><tbody>{p.variants.map(v=><tr key={v.id}><td><div className="pl-sku-name">{v.image_url&&<img src={v.image_url} alt={v.label} referrerPolicy="no-referrer"/>}<div><b>{v.label}</b><small>{Object.entries(v.attributes).map(([k,x])=>`${k}：${x}`).join(' · ')}</small></div></div></td>{[v.financials.sale,v.financials.cost,v.financials.tax,v.financials.other,v.financials.profit].map((n,i)=><td key={i} className={i===4&&n!=null&&n<0?'pl-loss':''}>{formatMoney(n,p.base_currency)}</td>)}<td>{v.financials.margin==null?'未核算':`${v.financials.margin}%`}</td><td>{v.stock==null?'未录入':Number(v.stock)}</td></tr>)}</tbody></table></div>:<p className="pl-help">使用产品默认定价。</p>}</section>
      {p.prices.length>0&&<section><h3>阶梯报价</h3><div className="pl-table-wrap"><table className="pl-sku-table"><thead><tr><th>起订量</th><th>单价</th><th>客户等级</th><th>有效期</th></tr></thead><tbody>{p.prices.map((r,i)=><tr key={i}><td>≥ {Number(r.min_quantity)}</td><td>{formatMoney(Number(r.unit_price),p.base_currency)}</td><td>{r.customer_level??'全部等级'}</td><td>{r.valid_from??'不限'} 至 {r.valid_until??'不限'}</td></tr>)}</tbody></table></div></section>}
      <div className="pl-detail-columns"><section><h3>产品属性</h3>{p.attributes.length?<dl className="pl-spec-list">{p.attributes.map((a,i)=><div key={i}><dt>{a.label}</dt><dd>{a.value}{a.unit??''}</dd></div>)}</dl>:<p className="pl-help">尚未录入产品属性。</p>}</section>
        <section><h3>尺寸、重量与箱规</h3><dl className="pl-spec-list">{Object.entries(measurementLabels).filter(([k])=>p.measurement?.[k as keyof typeof measurementLabels]!=null).map(([k,label])=><div key={k}><dt>{label}</dt><dd>{p.measurement?.[k as keyof typeof measurementLabels]}</dd></div>)}</dl>{!p.measurement&&<p className="pl-help">尚未录入尺寸与箱规。</p>}</section></div>
      {p.detail_images.length>0&&<section><h3>详情图片</h3><div className="pl-detail-images">{p.detail_images.map((url,i)=><img key={i} src={url} alt={`${p.name} 详情 ${i+1}`} loading="lazy" referrerPolicy="no-referrer"/>)}</div></section>}
    </div></section></div>
}
