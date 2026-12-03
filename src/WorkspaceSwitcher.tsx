import { useEffect, useState } from 'react'
import { request, setWorkspaceId, type SessionUser } from './api'

type Workspace={id:string;name:string;slug:string;status:string}
export default function WorkspaceSwitcher({user}:{user:SessionUser}) {
  const [workspaces,setWorkspaces]=useState<Workspace[]>([]),[selected,setSelected]=useState(user.tenantId??''),[error,setError]=useState(''),[loading,setLoading]=useState(true),[busy,setBusy]=useState(false),[reload,setReload]=useState(0)
  useEffect(()=>{
    let live=true;setLoading(true);setError('')
    request<{data:Workspace[]}>('/api/auth/workspaces').then(r=>{if(live)setWorkspaces(r.data)}).catch(cause=>{if(live)setError(cause instanceof Error?cause.message:'工作区读取失败。')}).finally(()=>{if(live)setLoading(false)})
    return()=>{live=false}
  },[reload])
  async function change(){
    if(!selected||busy||selected===user.tenantId)return
    setBusy(true);setError('')
    try{
      await request('/api/auth/workspace',{method:'POST',body:JSON.stringify({tenantId:selected})})
      setWorkspaceId(selected)
      // A fresh page drops queries, draft editors, selected shops and AI conversations from the previous workspace.
      window.location.reload()
    }catch(cause){setError(cause instanceof Error?cause.message:'工作区切换失败。');setBusy(false)}
  }
  return <section className="workspace-switcher" aria-label="系统管理员工作区">
    <b>系统管理员</b><label>当前工作区<select aria-label="当前工作区" value={selected} disabled={loading||busy} onChange={e=>setSelected(e.target.value)}>
      {loading&&<option value={selected}>正在读取…</option>}
      {!loading&&workspaces.length===0&&<option value="">暂无工作区</option>}
      {workspaces.map(w=><option key={w.id} value={w.id}>{w.name}{w.status==='active'?'':w.status==='suspended'?'（已停用）':'（已关闭）'}</option>)}
    </select></label>
    {error&&<p role="alert">{error}</p>}
    {error&&!workspaces.length?<button onClick={()=>setReload(v=>v+1)} disabled={loading}>重新读取</button>:<button onClick={()=>void change()} disabled={loading||busy||!selected||selected===user.tenantId}>{busy?'正在切换…':'切换工作区'}</button>}
    <small>切换会关闭当前页面，请先保存修改。</small>
  </section>
}
