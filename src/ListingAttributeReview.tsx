import {useState} from 'react'
import {Check,RefreshCw,Sparkles} from 'lucide-react'
import {request} from './api'
import {ensure1688Sdk} from './1688OpenSdk'
import './listingAttributeReview.css'
type Proposal={name:string;label:string;value:string;required:boolean;evidence:string;reason:string;confidence?:number}
export type AttributeReview={id:string;status:string;revision:number;scene:string;cat_id:string;proposals:Proposal[];message:string;updated_at:string;report:{total?:number;missing?:{name:string;label:string;required:boolean}[];refused?:{name:string;label:string;reason:string}[];qualityMessage?:string;quality?:{starLevel:number;advice:{title:string;advice:string}[]}}}
const sourceNames:Record<string,string>={attributes:'已知属性',title:'商品标题',image:'图片识别',inferred:'AI 判断',default:'其他选项',rule:'固定规则',estimated:'AI 推测'}
const stateNames:Record<string,string>={analyzing:'扫描中',review:'待确认',applying:'更新中',applied:'已回读确认',unknown:'待核对',failed:'未完成',stale:'需重新扫描'}
const base='/api/integrations/1688'
export default function ListingAttributeReview({listingId,editable,updated}:{listingId:string;editable:boolean;updated:()=>void}){
 const [review,setReview]=useState<AttributeReview|null>(null),[loaded,setLoaded]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState(''),[selected,setSelected]=useState<string[]>([]),[confirmed,setConfirmed]=useState(false),[scene,setScene]=useState('cbu')
 const adopt=(r:AttributeReview|null)=>{setReview(r);setSelected([]);setConfirmed(false);if(r)setScene(r.scene)}
 async function action(task:()=>Promise<{data:AttributeReview|null}>){setBusy(true);setError('');try{const r=await task();adopt(r.data);setLoaded(true);if(r.data?.status==='applied')updated()}catch(e){setError(e instanceof Error?e.message:'操作失败，请重试。')}finally{setBusy(false)}}
 const load=()=>action(()=>request(`${base}/listings/${listingId}/attribute-review`))
 const pending=review&&['analyzing','applying','unknown'].includes(review.status)
 const advice=review?.report.quality?.advice??[],refused=review?.report.refused??[]
 const scan=()=>action(()=>request(`${base}/listings/${listingId}/attribute-review`,{method:'POST',body:JSON.stringify({scene})}))
 const confirm=()=>action(async()=>{await ensure1688Sdk();return request(`${base}/attribute-reviews/${review!.id}/confirm`,{method:'POST',body:JSON.stringify({revision:review!.revision,names:selected,confirmed:true,sdkReady:true})})})
 return <details className="attr-section lar-panel" onToggle={e=>{if(e.currentTarget.open&&!loaded&&!busy)void load()}}><summary><Sparkles size={16}/>平台属性检查与 AI 补齐{review&&<span>{stateNames[review.status]??review.status}</span>}</summary>
 <p className="attr-note">读取当前店铺的商品详情和类目规则，检查必填与选填属性。勾选并确认后，仅向 1688 补入选中的缺失属性。</p>
 <div className="lar-controls"><label>发布场景<select aria-label="属性检查发布场景" value={scene} disabled={busy||Boolean(pending)||!editable} onChange={e=>setScene(e.target.value)}><option value="cbu">1688 大市场</option><option value="industry">工业品专业类目</option><option value="popular">主流商品</option><option value="processing">加工定制</option></select></label>{editable&&<button type="button" className="catalog-primary" disabled={busy||Boolean(pending)} onClick={()=>void scan()}><Sparkles size={15}/>{busy?'处理中…':'扫描并生成建议'}</button>}<button type="button" className="shop-button" disabled={busy} onClick={()=>void load()}><RefreshCw size={14}/>刷新检查结果</button></div>
 {error&&<p className="form-error" role="alert">{error}</p>}
 {review&&<><p role="status">{review.message}</p>{review.report.quality?.starLevel!=null&&<p className="attr-note">平台质量星级：{review.report.quality.starLevel}</p>}{review.report.qualityMessage&&<p className="attr-note">{review.report.qualityMessage}</p>}{advice.length>0&&<details><summary>平台优化建议</summary><ul>{advice.map((a,i)=><li key={i}>{a.title}：{a.advice}</li>)}</ul></details>}
 {review.proposals.length>0&&<ul className="lar-proposals">{review.proposals.map(p=><li key={p.name}><label><input type="checkbox" aria-label={`选择补齐 ${p.label}`} disabled={busy||!editable||review.status!=='review'} checked={selected.includes(p.name)} onChange={e=>{setSelected(s=>e.target.checked?[...s,p.name]:s.filter(n=>n!==p.name));setConfirmed(false)}}/><span><strong>{p.label} <small>{p.required?'必填':'选填'}</small></strong><span className="lar-value">未填写 → {p.value}</span><span className="attr-note">{sourceNames[p.evidence]??p.evidence}{p.confidence!=null?` · ${Math.round(p.confidence*100)}%` : ''} · {p.reason}</span></span></label></li>)}</ul>}
 {refused.length>0&&<details><summary>仍需补充资料（{refused.length} 项）</summary><ul>{refused.map(p=><li key={p.name}>{p.label}：{p.reason}</li>)}</ul></details>}
 {editable&&review.status==='review'&&review.proposals.length>0&&<div className="lar-confirm"><label><input type="checkbox" checked={confirmed} disabled={busy||!selected.length} onChange={e=>setConfirmed(e.target.checked)}/>我已核对所选属性值，同意更新此商品</label><button type="button" className="catalog-primary" disabled={busy||!confirmed||!selected.length} onClick={()=>void confirm()}><Check size={15}/>更新所选 {selected.length} 项属性</button></div>}
 {editable&&['unknown','applying'].includes(review.status)&&<button type="button" className="shop-button" disabled={busy} onClick={()=>void action(()=>request(`${base}/attribute-reviews/${review.id}/verify`,{method:'POST'}))}>核对平台更新结果</button>}
 {!review.proposals.length&&review.status==='review'&&<p className="attr-note">{review.report.missing?.length?'当前资料不足以生成可用建议，请补充真实资料后重新扫描。':'当前可编辑的类目属性已填写完整。'}</p>}
 </>}
 {!loaded&&busy&&<p role="status">正在读取检查结果…</p>}
 </details>
}
