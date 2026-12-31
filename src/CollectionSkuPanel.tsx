import { useMemo, useState } from 'react'
import { collectionSkuView } from '../shared/collection-sku-view.js'
import type { CollectedProductDetail } from './api'
import './collectionSku.css'

const stockFormat = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 4 })

export default function CollectionSkuPanel({ product, variants }: CollectedProductDetail) {
  const view = useMemo(() => collectionSkuView(product.sku_props, variants, product.source), [product.sku_props, product.source, variants])
  const [selection, setSelection] = useState<string | null | undefined>()
  const group = view.groups.find(item => item.key === selection) ?? view.groups[0]
  const currency = product.currency.toUpperCase()
  const priceFormat = /^[A-Z]{3}$/.test(currency)
    ? new Intl.NumberFormat('zh-CN', { style: 'currency', currency, maximumFractionDigits: 2 })
    : null
  return <section className="collection-sku" aria-labelledby="collection-sku-title">
    <div className="collection-sku-heading">
      <h3 id="collection-sku-title">商品规格</h3>
      {view.styleCount > 0 ? <span>{view.styleCount} 个款式</span> : variants.length > 0 && <span>{variants.length} 个规格</span>}
    </div>
    {view.styleCount > 0 && view.groups.length > 1 && <fieldset className="collection-sku-styles">
      <legend>{view.styleLabel}</legend>
      <div className="collection-sku-choices">
        {view.groups.map(item => <button type="button" key={item.key ?? ''} aria-pressed={item === group} onClick={() => setSelection(item.key)}>
          {item.image && <img src={item.image} alt="" referrerPolicy="no-referrer" loading="lazy" />}
          <span>{item.label}</span>
        </button>)}
      </div>
    </fieldset>}
    {view.styleCount === 1 && view.groups.length === 1 && group && <p className="collection-sku-single">{view.styleLabel}：<strong>{group.label}</strong></p>}
    {group ? <table className="collection-sku-table" aria-label={group.key ? `${group.label}的规格` : '规格明细'}>
      <thead><tr><th scope="col">{view.specLabel}</th><th scope="col">单价</th><th scope="col">库存</th></tr></thead>
      <tbody>{group.rows.map(({ variant, label }) => <tr key={variant.id}>
        <td><div className="collection-sku-spec">
          {variant.image_url && (view.groups.length === 1 || variant.image_url !== group.image) &&
            <img src={variant.image_url} alt="" referrerPolicy="no-referrer" loading="lazy" />}
          <span>{view.groups.length === 1 && group.key && label === '默认规格' ? group.label : label}</span>
        </div></td>
        <td>{variant.price === null || !Number.isFinite(Number(variant.price)) ? variant.price_text || '—'
          : priceFormat?.format(Number(variant.price)) ?? `${variant.price} ${currency}`}</td>
        <td>{variant.stock === null || !Number.isFinite(Number(variant.stock)) ? variant.stock_text || '未知' : stockFormat.format(Number(variant.stock))}</td>
      </tr>)}</tbody>
    </table> : <p className="tier-empty">暂无独立 SKU 规格。</p>}
  </section>
}
