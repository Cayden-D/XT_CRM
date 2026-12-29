import { useEffect, useRef, useState } from 'react'
import { ImagePlus, Star, Trash2 } from 'lucide-react'
import { request } from './api'
import { fileToBase64 } from './imageApi'
import { uploadLibraryImage } from './productLibraryApi'
import './catalogPhotos.css'

type Album = { photos: { id: string; url: string | null }[]; coverId: string | null; coverUrl: string | null; limit: number }
type Edit = { action: 'add'; imageId: string } | { action: 'cover'; photoId: string | null } | { action: 'remove'; photoId: string }
const errorMessage = (error: unknown) => error instanceof Error ? error.message : '实拍图操作失败，请重试。'

export default function CatalogPhotos({ kind, id, editable, changed }: {
  kind: 'product' | 'listing'; id: string; editable: boolean; changed: (coverUrl: string | null) => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const panel = useRef<HTMLElement>(null)
  const [album, setAlbum] = useState<Album | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const url = `/api/products/catalog/photos/${kind}/${id}`
  const restoreFocus = () => requestAnimationFrame(() => {
    if (document.activeElement === document.body) panel.current?.focus({ preventScroll: true })
  })
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    void request<{ data: Album }>(url, { signal: controller.signal })
      .then(r => { if (!controller.signal.aborted) setAlbum(r.data) })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)) })
    return () => controller.abort()
  }, [url, refresh])

  async function update(input: Edit) {
    const { data } = await request<{ data: Album }>(url, { method: 'PATCH', body: JSON.stringify(input) })
    setAlbum(data)
    return data
  }

  async function upload(files: File[]) {
    if (!album || !files.length) return
    setNotice('')
    if (files.length > album.limit - album.photos.length) { setError(`还可以上传 ${album.limit - album.photos.length} 张实拍图。`); return }
    if (files.some(file => file.size > 8 * 1024 * 1024)) { setError('单张图片不能超过 8MB。'); return }
    setBusy(true)
    setError('')
    let completed = 0
    try {
      for (const file of files) {
        const { data } = await uploadLibraryImage(await fileToBase64(file))
        await update({ action: 'add', imageId: data.ref.slice('library-image:'.length) })
        completed++
      }
      setNotice(`已上传 ${completed} 张实拍图。`)
    } catch (error) {
      setError(`${completed ? `已保存 ${completed} 张。 ` : ''}${errorMessage(error)}`)
    } finally { setBusy(false); restoreFocus() }
  }

  async function edit(input: Exclude<Edit, { action: 'add' }>, success: string) {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const priorCover = album?.coverId
      const result = await update(input)
      if (priorCover !== result.coverId) changed(result.coverUrl)
      setNotice(success)
    } catch (error) { setError(errorMessage(error)) }
    finally { setBusy(false); restoreFocus() }
  }

  return <section ref={panel} tabIndex={-1} className="catalog-photos" aria-label="实拍图">
    <div className="catalog-photos-header">
      <h3>实拍图</h3>
      {editable && <button type="button" className="pl-secondary" disabled={!album || busy || album.photos.length >= album.limit} onClick={() => fileInput.current?.click()}><ImagePlus size={16} />上传实拍图</button>}
      {editable && <input hidden ref={fileInput} type="file" multiple accept="image/jpeg,image/png,image/webp" aria-label="选择实拍图文件" onChange={e => {
        const files = Array.from(e.currentTarget.files ?? [])
        e.currentTarget.value = ''
        void upload(files)
      }} />}
    </div>
    {editable && <p className="pl-help">可选一张作为 CRM 目录主图。支持 JPG、PNG、WebP，单张不超过 8 MB。</p>}
    {error && <p className="pl-error" role="alert">{error}{!album && <> <button type="button" className="pl-secondary" onClick={() => setRefresh(n => n + 1)}>重试</button></>}</p>}
    {!album && !error && <p className="pl-help" role="status">正在读取实拍图…</p>}
    {album && !album.photos.length && <p className="pl-help">暂无实拍图。</p>}
    {album && album.photos.length > 0 && <ul className="catalog-photo-grid">
      {album.photos.map((photo, index) => {
        const isCover = photo.id === album.coverId
        return <li key={photo.id}>
          {photo.url
            ? <a className="catalog-photo-preview" href={photo.url} target="_blank" rel="noreferrer" aria-label={`查看实拍图 ${index + 1}`}><img src={photo.url} alt={`实拍图 ${index + 1}`} loading="lazy" referrerPolicy="no-referrer" /></a>
            : <span className="catalog-photo-preview">预览暂不可用</span>}
          <div className="catalog-photo-actions">
            {isCover ? <span className="catalog-photo-cover"><Star size={13} aria-hidden="true" />目录主图</span>
              : editable && <button type="button" className="pl-secondary" disabled={busy || !photo.url} aria-label={`将实拍图 ${index + 1} 设为目录主图`} onClick={() => void edit({ action: 'cover', photoId: photo.id }, '已设为目录主图。')}>设为主图</button>}
            {editable && <button type="button" className="pl-icon" disabled={busy} aria-label={`移除实拍图 ${index + 1}`} onClick={() => void edit({ action: 'remove', photoId: photo.id }, '已移除实拍图。')}><Trash2 size={15} /></button>}
          </div>
        </li>
      })}
    </ul>}
    {editable && album?.coverId && <button type="button" className="pl-secondary" disabled={busy} onClick={() => void edit({ action:'cover', photoId:null }, '已恢复默认主图。')}>恢复默认主图</button>}
    {(busy || notice) && <p className="pl-help" role="status">{busy ? '正在保存实拍图…' : notice}</p>}
  </section>
}
