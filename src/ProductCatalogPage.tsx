import { useState } from 'react'
import { Layers3, Settings2, Store } from 'lucide-react'
import type { SessionUser } from './api'
import PlatformCatalog from './PlatformCatalog'
import ProductLibrary from './ProductLibraryPage'
import ProductMaintenance from './ProductsPage'

type View = 'platform' | 'library' | 'maintenance'
const can = (user: SessionUser, name: string) => (user.permissions || []).some(v => v === '*' || v === name || v === `${name.split(':')[0]}:*`)

/** The default catalogue unifies local product records and synced offers; platform operations remain a separate view. */
export default function ProductCatalogPage({ user }: { user: SessionUser }) {
  const [view, setView] = useState<View>('library'), [creating, setCreating] = useState(false)
  const canCreate = can(user, 'product:create')
  return <div className="commerce-page">
    <div className="catalog-views" role="tablist" aria-label="产品目录视图">
      <button role="tab" aria-selected={view === 'library'} className={view === 'library' ? 'active' : ''} onClick={() => setView('library')}><Layers3 size={15} />产品总览</button>
      <button role="tab" aria-selected={view === 'platform'} className={view === 'platform' ? 'active' : ''} onClick={() => setView('platform')}><Store size={15} />平台商品</button>
      <button role="tab" aria-selected={view === 'maintenance'} className={view === 'maintenance' ? 'active' : ''} onClick={() => setView('maintenance')}><Settings2 size={15} />资料维护<small>属性模板、导入导出与批量整理</small></button>
    </div>
    {view === 'platform'
      ? <PlatformCatalog user={user} onAdd={canCreate ? () => { setCreating(true); setView('library') } : undefined} />
      : view === 'maintenance' ? <ProductMaintenance canEdit={can(user, 'product:update')} canDelete={can(user, 'product:delete')} />
      : <ProductLibrary user={user} startCreating={creating} onStarted={() => setCreating(false)} />}
  </div>
}
