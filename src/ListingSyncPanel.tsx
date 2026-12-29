import { useState } from 'react'
import { Square } from 'lucide-react'
import { saveListingSyncSettings, type ListingSyncSettings, type ListingSyncJob } from './1688Api'
import './listing-sync.css'

const statusLabel = {
  queued: '排队中', running: '同步中', completed: '已完成', incomplete: '未完整同步', failed: '失败', cancelled: '已停止',
}
export const listingSyncActive = (job: ListingSyncJob) => job.status === 'queued' || job.status === 'running'
const chinaTime = new Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })

export default function ListingSyncPanel({ settings, jobs, stop, busy, changed }: {
  settings: ListingSyncSettings; jobs: ListingSyncJob[]; stop: (job: ListingSyncJob) => void; busy: boolean; changed: () => void
}) {
  const [draft, setDraft] = useState(settings)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState('')
  async function save() {
    setSaving(true)
    setResult('')
    try {
      await saveListingSyncSettings(draft)
      setResult('已保存同步设置。')
      changed()
    } catch (error) { setResult(error instanceof Error ? error.message : '保存失败，请重试。') }
    finally { setSaving(false) }
  }
  return <section className="listing-sync-panel" id="listing-sync-panel" aria-label="后台同步设置">
    <form className="listing-sync-settings" onSubmit={e => { e.preventDefault(); void save() }}>
      <label className="catalog-check"><input type="checkbox" checked={draft.enabled} disabled={saving} onChange={e => setDraft({ ...draft, enabled: e.target.checked })} />每日自动同步</label>
      <label className="listing-sync-time">北京时间<input type="time" required value={draft.time} disabled={!draft.enabled || saving} onChange={e => setDraft({ ...draft, time: e.target.value })} /></label>
      <button type="submit" className="catalog-secondary" disabled={saving || !draft.time || (draft.enabled === settings.enabled && draft.time === settings.time)}>{saving ? '保存中…' : '保存设置'}</button>
    </form>
    <p className="listing-sync-help">每天同步所有已连接店铺的变动商品，首次读取全部。服务器可在设定时间后两小时内补启动任务。</p>
    {result && <p role="status">{result}</p>}
    {jobs.length > 0 && <ul className="listing-sync-jobs" aria-label="各店铺最近同步">{jobs.map(job => <li key={job.connection_id}>
      <div>
        <strong>{job.display_name || '未命名店铺'}</strong>
        <span>{job.trigger === 'scheduled' ? '定时' : '手动'}{job.mode === 'incremental' ? '增量' : '全量'} · {statusLabel[job.status]} · {chinaTime.format(new Date(job.finished_at ?? job.queued_at))}</span>
        <span>已读取 {job.read_count}{job.total !== null && listingSyncActive(job) ? ` / ${job.total}` : ''} 件{job.message && ` · ${job.message}`}</span>
      </div>
      {listingSyncActive(job) && <button className="catalog-secondary" disabled={busy} onClick={() => stop(job)} aria-label={`停止同步 ${job.display_name}`}><Square size={13} />停止</button>}
    </li>)}</ul>}
  </section>
}
