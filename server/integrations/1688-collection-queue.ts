import { createHash, randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import { db } from '../db.js'
import { config } from '../config.js'
import { IntegrationError } from './1688.js'
import { createDraftFromProduct } from './1688-drafts.js'
import { saveCollectedPackage } from './product-attributes.js'
import { requireListingCredits, teamOf } from './teams.js'
import { LEGACY_SKU_REVIEW_ERRORS, skuRestylePrompt, SKU_RESTYLE_VERSION } from './sku-image-restyle.js'
import { DETAIL_TYPES, LISTING_MAIN_TYPES, SUITE_COPY_VERSION, heroCopy, productFacts, suiteDesign, type GeneratedType } from './image-workshop.js'
import { defaultBrand } from './brands.js'
import { heroDesignForShop } from './shop-hero-templates.js'
import { CUSTOM_HERO_FRAME } from './hero-reference-frame.js'
import { ensureAlbum, ensurePhoto, rehostToAlbum, retryableUpload, resumeMissingAlbumJobs } from './image-album.js'
import { apimartConfigured } from '../llm/apimart-image.js'

// With AI image processing on, every listing gets new pictures: five main pictures and three detail pictures are generated
// from the collected ones, put into the shop album and the product, and published without screening (the owner's choice).
// SKU pictures can optionally be restyled, with their original-to-variant mapping retained. A failure stops the job with its reason; nothing falls back to the originals.
// The wait outlasts the image worker's own retries (generation up to 20 min, saving again for up to 60 min).
const IMAGE_WAIT_MS=90*60_000,MAX_AUTO_RESUMES=3,IMAGE_POLL_SECONDS=45,MAX_SKU_PICTURES=30,MAX_UPLOAD_ROUNDS=4,MAX_STORAGE_REVIVALS=3
const MIN_COLLECTION_LISTING_CREDITS=20
type AutoImageSettings = { suite_model: string; suite_quality: string; auto_restyle_sku: boolean }
const GENERATED:GeneratedType[]=[...LISTING_MAIN_TYPES,...DETAIL_TYPES]
const priorSkuReview=(field:string,prefix='')=>`(${LEGACY_SKU_REVIEW_ERRORS.map(error=>`starts_with(${field},'${prefix}${error}')`).join(' OR ')})`
const recoverableImage=(alias='')=>`coalesce((${alias}operation='sku_restyle' AND ${priorSkuReview(alias+'error')})
  OR (${alias}task_id IS NOT NULL AND (${alias}error LIKE '图片保存到 OSS 失败%' OR ${alias}error LIKE '无法读取已保存的图片%' OR ${alias}error LIKE '生成图片下载失败%')),false)`
type ImageStep={kind:'wait';message:string}|{kind:'block';message:string}|{kind:'applied';count:number}
const autoImages=async(tenantId:string,client:Pick<PoolClient,'query'>=db)=>{
  const row=(await client.query('SELECT auto_replace,auto_restyle_sku,suite_model,suite_quality FROM image_workshop_settings WHERE tenant_id=$1',[tenantId])).rows[0]
  return row?.auto_replace&&apimartConfigured()?row as AutoImageSettings:null
}
import { collectedSkuAttributes } from './1688-collected-skus.js'
import { runAgentDraft } from '../routes/1688-agent.js'
import { publishDraft } from '../routes/1688.js'

type Json=Record<string,any>
type QueueJob={id:string;tenant_id:string;connection_id:string;collected_product_id:string;actor_id:string;source_updated_at:Date;attempts:number;worker_id:string;draft_id:string|null;report:Json|null}
import { ladderTiers, quantityQuote } from './collected-quantity-pricing.js'
export { ladderTiers } from './collected-quantity-pricing.js'
const escapeHtml=(value:string)=>value.replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]!))
const sourceSku=(source:Json)=>`COL-${createHash('sha256').update(`${source.tenant_id}:${source.source}:${source.source_product_id}`).digest('hex').slice(0,24).toUpperCase()}`

export async function enqueueCollectedProduct(client:PoolClient,source:Json,actorId:string,recollected=false){
  if(source.source!=='1688'||source.product_id)return null
  const target=(await client.query(`SELECT connection_id FROM collection_listing_shops WHERE tenant_id=$1 AND ($2::uuid IS NULL OR connection_id=$2) ORDER BY enabled_at,connection_id LIMIT 1`,[source.tenant_id,source.target_connection_id??null])).rows[0]
  if(!target)return null
  const job=(await client.query(`INSERT INTO integration_1688_collection_queue_jobs(tenant_id,connection_id,collected_product_id,actor_id,source_updated_at)VALUES($1,$2,$3,$4,$5)
    ON CONFLICT(collected_product_id) DO UPDATE SET connection_id=excluded.connection_id,actor_id=excluded.actor_id,source_updated_at=excluded.source_updated_at,
      status='queued',phase='screening',attempts=0,available_at=now(),worker_id=NULL,lease_until=NULL,message=NULL,report='{}',updated_at=now()
    WHERE (integration_1688_collection_queue_jobs.status='cancelled' OR ($6::boolean AND integration_1688_collection_queue_jobs.status IN ('blocked','failed'))) AND integration_1688_collection_queue_jobs.product_id IS NULL AND integration_1688_collection_queue_jobs.draft_id IS NULL RETURNING id`,[source.tenant_id,target.connection_id,source.id,actorId,source.updated_at,recollected])).rows[0]
  if(job)await client.query("UPDATE collected_products SET processing_status='ai_processing' WHERE id=$1",[source.id])
  return job?.id||null
}

/** References passed to 1688 or an image model. Server-side album downloads use their own trusted source policy. */
function listingImageUrl(raw: unknown): string {
  try {
    if (typeof raw === 'string' && raw.trim()) {
      const value = raw.trim()
      const url = new URL(value.startsWith('img/') ? `https://cbu01.alicdn.com/${value}` : value.startsWith('//') ? `https:${value}` : value)
      if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
        if (url.protocol === 'http:') url.protocol = 'https:'
        return url.href
      }
    }
  } catch { /* Invalid URL. */ }
  throw new IntegrationError('QUEUE_IMAGE_URL', '商品图片地址无效，请更新图片后重新入队。', 400)
}

/** Before an image-generating collection can enter the queue, quote the same distinct SKU originals as the worker. */
export async function requireCollectionListingCredits(client:PoolClient,tenantId:string,actorId:string,variantImages:(string|null)[]){
  const settings=await autoImages(tenantId,client)
  if(!settings)return
  const skuCount=settings.auto_restyle_sku?new Set(variantImages.filter(Boolean).map(listingImageUrl)).size:0
  await requireListingCredits(tenantId,actorId,GENERATED.length+skuCount,{client,minimum:MIN_COLLECTION_LISTING_CREDITS})
}

function checkedSource(source:Json,variants:Json[]){
  if(source.source!=='1688'||!/^[0-9]{1,20}$/.test(String(source.source_category_id||'')))throw new IntegrationError('QUEUE_CATEGORY','来源类目 ID 缺失或不适用于 1688 发布，请人工核对。',400)
  if(source.currency!=='CNY')throw new IntegrationError('QUEUE_PRICE','自动上品需要人民币报价，请人工核对币种。',400)
  if(!variants.length)quantityQuote(source)
  if(variants.some(v=>v.price==null||v.stock==null||!Number.isFinite(Number(v.price))||Number(v.price)<=0||!Number.isInteger(Number(v.stock))||Number(v.stock)<0))throw new IntegrationError('QUEUE_SKU','来源 SKU 价格或库存缺失、非整数或不合法，请人工核对。',400)
  if(!source.main_image_url||!Array.isArray(source.gallery_images)||!Array.isArray(source.detail_images)||!source.detail_images.length)throw new IntegrationError('QUEUE_IMAGES','来源主图或详情图缺失，不能自动上品。',400)
  return {
    main: listingImageUrl(source.main_image_url),
    gallery: source.gallery_images.map(listingImageUrl) as string[],
    details: source.detail_images.map(listingImageUrl) as string[],
  }
}

async function claim(workerId:string){
  const result=await db.query(`WITH next AS (SELECT j.id FROM integration_1688_collection_queue_jobs j JOIN integration_1688_collection_queue_settings q ON q.connection_id=j.connection_id AND q.enabled JOIN integration_1688_agent_settings a ON a.connection_id=j.connection_id AND a.enabled JOIN integration_1688_connections c ON c.id=j.connection_id AND c.status='connected' WHERE j.status='queued' AND j.attempts<3 AND j.available_at<=now() ORDER BY j.created_at FOR UPDATE OF j SKIP LOCKED LIMIT 1) UPDATE integration_1688_collection_queue_jobs j SET status='processing',phase='screening',attempts=attempts+1,worker_id=$1,lease_until=now()+interval '2 minutes',updated_at=now() FROM next WHERE j.id=next.id RETURNING j.*`,[workerId])
  return result.rows[0] as QueueJob|undefined
}

// The publication trigger may already have marked this job published; its owner still saves the final report, without allowing a downgrade.
async function finish(job:QueueJob,status:string,message:string,report:Json={}){
  const client=await db.connect()
  try{
    await client.query('BEGIN')
    const result=await client.query('UPDATE integration_1688_collection_queue_jobs SET status=$3,message=$4,report=$5::jsonb,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND worker_id=$2 AND (status=\'processing\' OR (status=\'published\' AND $3=\'published\')) RETURNING collected_product_id',[job.id,job.worker_id,status,message,JSON.stringify(report)])
    if(result.rows.length)await client.query('UPDATE collected_products SET processing_status=$2,updated_at=now() WHERE id=$1',[job.collected_product_id,status==='published'?'published':'failed'])
    await client.query('COMMIT')
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
}

async function activeActor(job:QueueJob){
  const actor=(await db.query("SELECT id,email::text,display_name FROM users WHERE id=$1 AND (tenant_id=$2 OR is_platform_admin) AND status='active' AND deleted_at IS NULL",[job.actor_id,job.tenant_id])).rows[0]
  if(!actor)throw new IntegrationError('QUEUE_ACTOR','入队账号已停用，不能自动发布。',409)
  return actor
}

async function publishThroughAgent(job:QueueJob,draft:Json,actor:Json,report:Json){
  await db.query("UPDATE integration_1688_collection_queue_jobs SET phase='publishing',draft_id=$2,updated_at=now() WHERE id=$1 AND worker_id=$3 AND status='processing'",[job.id,draft.id,job.worker_id])
  const result=await runAgentDraft({params:{id:draft.id},body:{revision:draft.revision},authUser:{sub:actor.id,tenantId:job.tenant_id,email:actor.email,displayName:actor.display_name,roles:[],permissions:[]},id:job.id},publishDraft,{id:job.id,workerId:job.worker_id})
  const agent=result.data as Json
  await finish(job,agent.status==='published'?'published':agent.status==='unknown'?'unknown':agent.status==='blocked'?'blocked':'failed',agent.message||'Agent 任务未完成。',{...report,images:[],imagesUnchecked:true,agentJobId:agent.id,agentReport:agent.report})
}

/** A job that already has a draft goes straight back to the agent; the source and product were dealt with the first time. */
async function resumeDraft(job:QueueJob){
  const draft=(await db.query("SELECT id,revision FROM integration_1688_publish_drafts WHERE id=$1 AND tenant_id=$2 AND connection_id=$3 AND status IN ('draft','failed') AND offer_id IS NULL",[job.draft_id,job.tenant_id,job.connection_id])).rows[0]
  if(!draft)throw new IntegrationError('QUEUE_DRAFT_STATE','发布草稿已提交或结果待核对，不能自动重试。',409)
  await publishThroughAgent(job,draft,await activeActor(job),{...job.report,resumed:true})
}

/** Puts the job back in line without counting an attempt; the wait is bounded by IMAGE_WAIT_MS. */
async function defer(job:QueueJob,message:string,report:Json,seconds=IMAGE_POLL_SECONDS){
  await db.query("UPDATE integration_1688_collection_queue_jobs SET status='queued',phase='screening',attempts=0,available_at=now()+($3::int*interval '1 second'),message=$4,report=$5::jsonb,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND worker_id=$2 AND status='processing'",[job.id,job.worker_id,seconds,message,JSON.stringify(report)])
}

function skuImageGroups(variants:Json[]){
  const groups=new Map<string,{url:string;ids:string[];labels:string[];variants:Json[]}>()
  for(const variant of variants){
    if(!variant.image_url)continue
    const url=listingImageUrl(variant.image_url)
    const group=groups.get(url)??{url,ids:[],labels:[],variants:[]}
    group.ids.push(variant.id);group.labels.push(variant.label);group.variants.push({id:variant.id,label:variant.label,attributes:variant.attributes});groups.set(url,group)
  }
  if(groups.size>MAX_SKU_PICTURES)throw new IntegrationError('SKU_IMAGE_LIMIT',`SKU 图微调每件商品最多支持 ${MAX_SKU_PICTURES} 张不同原图，请减少图片后重新入队。`,400)
  return [...groups.values()]
}

function skuPlanMatches(variants:Json[],assets:Json[],expected:number){
  const groups=skuImageGroups(variants)
  const signature=(list:Json[])=>JSON.stringify([...list].sort((a,b)=>a.id.localeCompare(b.id)))
  return groups.length===expected&&assets.length===expected&&groups.every(group=>{
    const asset=assets.find(a=>a.source_url===group.url)
    return asset&&signature(group.variants)===signature(asset.options.skuVariants??[])
  })
}

/** Generates the listing's pictures (or reuses an unfinished batch), then puts them into the album and the product. */
async function generateListingImages(job:QueueJob,source:Json,variants:Json[],actor:Json,settings:AutoImageSettings|null,state:Json,refs:string[]):Promise<ImageStep>{
  const resumeUpload=state.resumeAlbumUpload===true
  const design=state.imageBatch||resumeUpload?null:await heroDesignForShop(job.tenant_id,job.connection_id)
  const frame=design?.frame
  const brand=state.imageBatch||resumeUpload?null:await defaultBrand(job.tenant_id,job.connection_id)
  const storageFailure=`status='failed' AND ${recoverableImage()}`
  if(!state.imageBatch){
    // A new queue attempt may reuse its images only for the same shop and template revision.
    const key=frame?.mode===CUSTOM_HERO_FRAME?frame.key:null
    const reusable=(await db.query(`SELECT batch_id FROM image_assets WHERE collected_product_id=$1 AND tenant_id=$2
      AND created_at>=$15::timestamptz AND options->>'unchecked'='true' AND options->>'listingConnectionId'=$5 AND ($13::boolean OR options->>'suiteCopyVersion'=$11) AND applied_to IS NULL
      GROUP BY batch_id HAVING count(*) FILTER (WHERE operation=ANY($4))=$3 AND count(DISTINCT operation) FILTER (WHERE operation=ANY($4))=$3
        AND ($13::boolean OR bool_or(operation='suite_hero' AND coalesce((options->>'skuRestyleEnabled')::boolean,false)=$14))
        AND bool_and(status<>'failed' OR (${storageFailure}))
        AND ($13::boolean OR (bool_or(operation='suite_hero' AND options->>'heroFrame' IS NOT DISTINCT FROM $6 AND options->>'heroFrameKey' IS NOT DISTINCT FROM $7
          AND options->'heroShopCopy' IS NOT DISTINCT FROM $12::jsonb)
        AND bool_or(operation='suite_selling' AND options#>>'{brand,id}' IS NOT DISTINCT FROM $8 AND options#>>'{brand,name}' IS NOT DISTINCT FROM $9
          AND options#>>'{brand,connectionId}' IS NOT DISTINCT FROM $10)))
      ORDER BY max(created_at) DESC LIMIT 1`,[source.id,job.tenant_id,GENERATED.length,GENERATED,job.connection_id,frame?.mode??null,key,brand?.id??null,brand?.name??null,brand?.connection_id??null,SUITE_COPY_VERSION,design?.copy?JSON.stringify(design.copy):null,resumeUpload,settings?.auto_restyle_sku??false,source.collected_at])).rows[0]
    if(reusable)state.imageBatch=reusable.batch_id
  }
  const batchScope=`batch_id=$1 AND tenant_id=$2 AND collected_product_id=$3 AND options->>'listingConnectionId'=$4 AND options->>'unchecked'='true'`
  const batchParams=[state.imageBatch,job.tenant_id,source.id,job.connection_id]
  const plannedImages=state.imageBatch
    ? Number((await db.query(`SELECT count(*)::int AS count FROM image_assets WHERE ${batchScope}`,batchParams)).rows[0].count)
    : settings?GENERATED.length+(settings.auto_restyle_sku?skuImageGroups(variants).length:0):0
  await requireListingCredits(job.tenant_id,actor.id,plannedImages)
  if(state.imageBatch&&Number(state.storageRevivals||0)<MAX_STORAGE_REVIVALS){
    const revived=(await db.query(`UPDATE image_assets SET status=CASE WHEN task_id IS NULL THEN 'pending' ELSE 'processing' END,
      next_poll_at=now(),lease_until=NULL,error=CASE WHEN operation='sku_restyle' AND ${priorSkuReview('error')} THEN error END,updated_at=now()
      WHERE ${batchScope} AND applied_to IS NULL AND ${storageFailure} RETURNING id`,batchParams)).rows
    if(revived.length){
      state.storageRevivals=Number(state.storageRevivals||0)+1
      return {kind:'wait',message:`有 ${revived.length} 张 AI 图已生成但未保存成功，正在重新保存（不会重新生图），完成后继续上架。`}
    }
  }
  if(!state.imageBatch){
    if(resumeUpload||!settings)return {kind:'block',message:'找不到该店铺已生成的图片批次，请在采集商品的「商品图片」中核对。'}
    const facts=await productFacts(job.tenant_id,source.id)
    const batch=randomUUID()
    facts.heroReferenceFrame=frame
    facts.shopCopy=design?.copy
    facts.heroCopy=await heroCopy(facts,(await teamOf(job.tenant_id,actor.id)).textModel)
    const skuGroups=settings.auto_restyle_sku?skuImageGroups(variants):[]
    const client=await db.connect()
    try{
      await client.query('BEGIN')
      for(const type of GENERATED){
        const { prompt, options } = suiteDesign(type,facts,brand)
        await client.query(`INSERT INTO image_assets(tenant_id,collected_product_id,batch_id,operation,provider,model,reference_urls,options,prompt,trigger,created_by)
          VALUES($1,$2,$3,$4,'apimart',$5,$6,$7,$8,'agent',$9)`,[job.tenant_id,source.id,batch,type,settings.suite_model,JSON.stringify(refs),
          JSON.stringify({size:type.startsWith('detail_')?'3:4':'1:1',quality:settings.suite_quality,resolution:'1k',unchecked:true,listingConnectionId:job.connection_id,...options,
            ...(type==='suite_hero'?{skuRestyleEnabled:settings.auto_restyle_sku,skuRestyleCount:skuGroups.length}: {})}),prompt,actor.id])
      }
      for(const group of skuGroups)await client.query(`INSERT INTO image_assets(tenant_id,collected_product_id,batch_id,operation,provider,model,source_url,reference_urls,options,prompt,trigger,created_by)
        VALUES($1,$2,$3,'sku_restyle','apimart',$4,$5,$6,$7,$8,'agent',$9)`,[job.tenant_id,source.id,batch,settings.suite_model,group.url,JSON.stringify([group.url]),
        JSON.stringify({size:'1:1',quality:settings.suite_quality,resolution:'1k',unchecked:true,listingConnectionId:job.connection_id,skuVariantIds:group.ids,skuLabels:group.labels,skuVariants:group.variants,skuRestyleVersion:SKU_RESTYLE_VERSION,suiteCopyVersion:SUITE_COPY_VERSION}),skuRestylePrompt(group.labels),actor.id])
      await client.query('COMMIT')
    }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
    state.imageBatch=batch
    return {kind:'wait',message:`正在用 AI 生成 ${LISTING_MAIN_TYPES.length} 张主图和 ${DETAIL_TYPES.length} 张详情图${skuGroups.length?`，并微调 ${skuGroups.length} 张 SKU 图`:''}，完成后自动上传店铺相册并上架。`}
  }
  const rows=(await db.query(`SELECT * FROM image_assets WHERE ${batchScope}`,batchParams)).rows
  const mainAssets=GENERATED.map(type=>rows.find(r=>r.operation===type)).filter(Boolean) as Json[]
  const hero=mainAssets.find(a=>a.operation==='suite_hero')
  const restyleSku=hero?.options.skuRestyleEnabled===true
  const skuAssets=rows.filter(r=>r.operation==='sku_restyle').sort((a,b)=>a.source_url.localeCompare(b.source_url))
  if(restyleSku){
    if(!skuPlanMatches(variants,skuAssets,Number(hero?.options.skuRestyleCount)))return {kind:'block',message:'AI 生图失败：SKU 原图或规格对应关系已变化，请核对后重新生成。'}
  }else if(skuAssets.length)return {kind:'block',message:'AI 生图失败：SKU 图片批次配置不一致，请核对后重新生成。'}
  const ordered=[...mainAssets,...skuAssets]

  const failed=ordered.find(r=>r.status==='failed')
  if(failed||mainAssets.length<GENERATED.length)return {kind:'block',message:`AI 生图失败：${String(failed?.error||'部分图片缺失').replace(/[。.]+$/,'')}。请在采集商品的「商品图片」里重试后重新入队。`}
  const done=ordered.filter(r=>r.status==='completed').length
  if(done<ordered.length){
    // Finished at the provider but not yet saved: say why, so a stuck save is not mistaken for slow generation.
    const saving=ordered.filter(r=>r.status==='processing'&&String(r.error||'').includes('生成已完成，稍后自动重新保存'))
    const retrying=ordered.filter(r=>['pending','processing'].includes(r.status)&&r.error&&!saving.includes(r))
    const why=(saving.length?`其中 ${saving.length} 张已生成但保存未成功，正在自动重试（${String(saving[0].error).replace(/[。.]+$/,'')}）。`:'')
      +(retrying.length?`有 ${retrying.length} 张生成暂未成功，正在自动重试，完成后继续上架（${String(retrying[0].error).replace(/[。.]+$/,'')}）。`:'')
    return {kind:'wait',message:`AI 生图中：已生成 ${done}/${ordered.length} 张，完成后自动上传店铺相册并上架。${why}`}
  }
  const ctx={tenantId:job.tenant_id,actorId:actor.id,requestId:job.id}
  let album:string
  try{album=await ensureAlbum(ctx,job.connection_id)}
  catch(error){
    const reason=(error instanceof Error?error.message:'相册接口调用失败').replace(/[。.]+$/,'')
    const rounds=Number(state.uploadRounds||0)+1
    state.uploadRounds=rounds
    if(retryableUpload(error)&&rounds<MAX_UPLOAD_ROUNDS)return {kind:'wait',message:`AI 新图已生成，店铺相册初始化暂未完成：${reason}。稍后自动重试第 ${rounds+1} 轮。`}
    if(error instanceof IntegrationError)state.albumErrorCode=error.code
    const recovery=retryableUpload(error)||(error instanceof IntegrationError&&error.code==='ISP_ERROR')
      ?'相册恢复可用后将自动续传，也可核对后重新入队。':'请核对店铺连接及相册接口权限后重新入队。'
    return {kind:'block',message:`AI 新图已生成，但没能确定店铺相册：${reason}。${recovery}`}
  }
  const urls:string[]=[]
  // An upload that is not confirmed is tried again (and read back) here; if a round still fails, the job waits and comes
  // back, keeping the pictures already in the album, up to MAX_UPLOAD_ROUNDS rounds.
  try{for(const asset of ordered)urls.push(await ensurePhoto(ctx,asset,job.connection_id,album,{retry:true}))}
  catch(error){
    const reason=(error instanceof Error?error.message:'相册上传失败').replace(/[。.]+$/,'')
    if(!retryableUpload(error)){
      if(error instanceof IntegrationError)state.albumErrorCode=error.code
      return {kind:'block',message:`AI 新图上传店铺相册失败：${reason}。`}
    }
    const rounds=Number(state.uploadRounds||0)+1
    state.uploadRounds=rounds
    if(rounds>=MAX_UPLOAD_ROUNDS){
      if(error instanceof IntegrationError&&error.code==='11')state.albumErrorCode=error.code
      return {kind:'block',message:`AI 新图上传店铺相册 ${rounds} 轮仍未成功（已上传 ${urls.length}/${ordered.length} 张）：${reason}。请稍后重新入队。`}
    }
    return {kind:'wait',message:`有图片上传店铺相册未确认（已上传 ${urls.length}/${ordered.length} 张）：${reason}。稍后自动重试第 ${rounds+1} 轮并继续上架。`}
  }
  const mains=urls.slice(0,LISTING_MAIN_TYPES.length),details=urls.slice(LISTING_MAIN_TYPES.length,GENERATED.length)
  const client=await db.connect()
  try{
    await client.query('BEGIN')
    const updated=(await client.query('UPDATE collected_products SET main_image_url=$2,gallery_images=$3,detail_images=$4,updated_at=now() WHERE id=$1 AND tenant_id=$5 AND product_id IS NULL AND updated_at=(SELECT source_updated_at FROM integration_1688_collection_queue_jobs WHERE id=$6 AND worker_id=$7 AND status=\'processing\') RETURNING updated_at',[source.id,mains[0],JSON.stringify(mains),JSON.stringify(details),job.tenant_id,job.id,job.worker_id])).rows[0]
    if(!updated)throw new IntegrationError('QUEUE_SOURCE_CHANGED','采集商品已变化或已转正式产品，生成的图片未替换。',409)
    if(restyleSku){
      const current=(await client.query('SELECT id,label,attributes,image_url FROM collected_product_variants WHERE collected_product_id=$1 AND tenant_id=$2 FOR SHARE',[source.id,job.tenant_id])).rows
      if(!skuPlanMatches(current,skuAssets,skuAssets.length))throw new IntegrationError('QUEUE_SOURCE_CHANGED','SKU 资料已变化，微调图片未应用，请核对后重新生成。',409)
    }
    await client.query('UPDATE integration_1688_collection_queue_jobs j SET source_updated_at=p.updated_at FROM collected_products p WHERE j.id=$1 AND p.id=j.collected_product_id',[job.id])
    for(const [i,asset] of ordered.entries())await client.query('UPDATE image_assets SET applied_to=$2,applied_at=now(),updated_at=now() WHERE id=$1',[asset.id,JSON.stringify(i<mains.length
      ?{collectedProductId:source.id,index:i,placement:'replace',previousUrl:null,productId:null}:i<GENERATED.length?{collectedProductId:source.id,index:i-mains.length,placement:'detail',previousUrl:null,productId:null}
      :{collectedProductId:source.id,index:i-GENERATED.length,placement:'sku',variantIds:asset.options.skuVariantIds,previousUrl:asset.source_url,productId:null})])
    await client.query("INSERT INTO audit_logs(tenant_id,actor_id,action,entity_type,entity_id,after_data,request_id)VALUES($1,$2,'image.generated.listing','collected_product',$3,$4,$5)",[job.tenant_id,actor.id,source.id,JSON.stringify({batch:state.imageBatch,main:mains.length,details:details.length,sku:skuAssets.length,unchecked:true}),job.id])
    await client.query('COMMIT')
  }catch(error){await client.query('ROLLBACK');throw error}finally{client.release()}
  state.skuRestyleEnabled=restyleSku
  state.generatedSkuImages=skuAssets.length
  state.skuImageMap=Object.fromEntries(skuAssets.map((asset,i)=>[asset.source_url,urls[GENERATED.length+i]]))
  return {kind:'applied',count:urls.length}
}

async function processJob(job:QueueJob){
  if(job.draft_id)return resumeDraft(job)
  const source=(await db.query('SELECT * FROM collected_products WHERE id=$1 AND tenant_id=$2',[job.collected_product_id,job.tenant_id])).rows[0]
  if(!source||source.product_id||new Date(source.updated_at).getTime()!==new Date(job.source_updated_at).getTime())throw new IntegrationError('QUEUE_SOURCE_CHANGED','采集商品已变化或已转正式产品，请人工核对后再处理。',409)
  const actor=await activeActor(job)
  const allowed=(await db.query(`SELECT 1 FROM integration_1688_collection_queue_settings q JOIN integration_1688_agent_settings a ON a.connection_id=q.connection_id JOIN integration_1688_connections c ON c.id=q.connection_id WHERE q.connection_id=$1 AND q.tenant_id=$2 AND q.enabled AND a.enabled AND c.status='connected'`,[job.connection_id,job.tenant_id])).rows[0]
  if(!allowed)throw new IntegrationError('QUEUE_DISABLED','队列或 Agent 模式已关闭，任务未发布。',409)
  // Model choice is independent of billing; generation checks its planned picture count below.
  const team=await teamOf(job.tenant_id,actor.id)
  const variants=(await db.query('SELECT * FROM collected_product_variants WHERE collected_product_id=$1 AND tenant_id=$2 ORDER BY position',[source.id,job.tenant_id])).rows
  const images=checkedSource(source,variants)
  const previous=job.report||{}
  const settings=await autoImages(job.tenant_id)
  // Pictures are made with the team's image model (set by the super administrator).
  const auto=settings&&{...settings,suite_model:team.imageModel}
  if((auto||previous.imageBatch||previous.resumeAlbumUpload)&&!previous.generatedImages){
    const state:Json={sourceTitle:source.title,sourceCategoryId:source.source_category_id,imageBatch:previous.imageBatch,resumeAlbumUpload:previous.resumeAlbumUpload,autoResumes:previous.autoResumes,imageHostResumed:previous.imageHostResumed,skuReviewResumed:previous.skuReviewResumed,uploadRounds:previous.uploadRounds,storageRevivals:previous.storageRevivals,imageWaitSince:previous.imageWaitSince||new Date().toISOString()}
    if(Date.now()-Date.parse(state.imageWaitSince)>IMAGE_WAIT_MS){await finish(job,'blocked',`AI 生图等待超时（${IMAGE_WAIT_MS/60_000} 分钟），请在采集商品的「商品图片」里查看后重新入队。`,state);return}
    const refs=[...new Set([images.main,...images.gallery])].slice(0,4)
    const step=await generateListingImages(job,source,variants,actor,auto,state,refs)
    if(step.kind==='block'){await finish(job,'blocked',step.message,state);return}
    if(step.kind==='wait'){await defer(job,step.message,state);return}
    await defer(job,`已生成并上传 ${step.count} 张 AI 新图，继续上架。`,{...state,generatedImages:step.count},1)
    return
  }
  const restyledSku=previous.skuRestyleEnabled===true
  const skuImageMap=previous.skuImageMap??{}
  if(restyledSku&&variants.some(v=>v.image_url&&!skuImageMap[listingImageUrl(v.image_url)])){
    await finish(job,'blocked','AI 生图失败：微调后的 SKU 图片对应关系缺失，请核对后重新入队。',previous);return
  }
  const report:Json={
    images:[],imagesUnchecked:true,imageHostResumed:previous.imageHostResumed,generatedImages:previous.generatedImages,imageBatch:previous.imageBatch,
    skuRestyleEnabled:restyledSku,generatedSkuImages:previous.generatedSkuImages,skuImageMap,
    sourceTitle:source.title,sourceCategoryId:source.source_category_id,
  }
  // SKU pictures go into the shop's album first (the platform shows only its own album's pictures on sale values).
  const rehosted=new Map<string,string>()
  const skuPictures=[...new Set(variants.map(v=>v.image_url as string|null).filter((u):u is string=>Boolean(u)))]
  if(restyledSku){
    for(const url of skuPictures)rehosted.set(url,skuImageMap[listingImageUrl(url)])
    report.skuPictures={uploaded:rehosted.size,failed:0,restyled:true}
  }else if(skuPictures.length){
    const ctx={tenantId:job.tenant_id,actorId:actor.id,requestId:job.id}
    let failed=0
    try{
      const album=await ensureAlbum(ctx,job.connection_id)
      for(const [i,url] of skuPictures.slice(0,MAX_SKU_PICTURES).entries()){
        try{rehosted.set(url,await rehostToAlbum(ctx,job.connection_id,album,url,`sku-${source.id.slice(0,8)}-${i+1}.jpg`))}catch{failed++}
      }
    }catch{failed=skuPictures.length}
    failed+=Math.max(0,skuPictures.length-MAX_SKU_PICTURES)
    report.skuPictures={uploaded:rehosted.size,failed}
  }
  // A picture that did not make it into the album is left off: another shop's picture on a sale value is not accepted.
  const skuPicture=(url:string|null)=>url?rehosted.get(url)??null:null
  const client=await db.connect()
  let product:Json
  try{
    await client.query('BEGIN')
    const locked=(await client.query('SELECT * FROM collected_products WHERE id=$1 AND tenant_id=$2 FOR UPDATE',[source.id,job.tenant_id])).rows[0]
    if(!locked||locked.product_id||new Date(locked.updated_at).getTime()!==new Date(job.source_updated_at).getTime())throw new IntegrationError('QUEUE_SOURCE_CHANGED','处理期间采集商品已变化，本次未发布。',409)
    const description=`<p>${escapeHtml(source.title)}</p>${images.details.map(url=>`<p><img src="${escapeHtml(url)}" alt="商品详情"></p>`).join('')}`
    const price=variants.length?Math.min(...variants.map(v=>Number(v.price))):quantityQuote(source).price
    product=(await client.query(`INSERT INTO products(tenant_id,sku,name,category,description,specifications,base_price,base_currency,status,images,detail_images)VALUES($1,$2,$3,$4,$5,$6,$7,'CNY','active',$8,$9) RETURNING *`,[job.tenant_id,sourceSku(source),source.title.slice(0,200),source.category_path?.slice(0,120)||null,description,JSON.stringify(source.attributes||{}),price,JSON.stringify([...new Set([images.main,...images.gallery])]),JSON.stringify(images.details)])).rows[0]
    // The source listing's ladder ("¥39.00 (2 pieces) / ¥35.00 (10 pieces)") becomes the product's quantity price tiers.
    for(const tier of ladderTiers(source.attributes?.['阶梯价格']))await client.query('INSERT INTO product_prices(tenant_id,product_id,min_quantity,unit_price)VALUES($1,$2,$3,$4)',[job.tenant_id,product.id,tier.quantity,tier.price])
    for(const variant of variants)await client.query('INSERT INTO product_variants(tenant_id,product_id,source_variant_id,position,label,attributes,image_url,unit_price,stock)VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[job.tenant_id,product.id,variant.id,variant.position,variant.label,JSON.stringify({...variant.attributes,...collectedSkuAttributes(source,variant)}),skuPicture(variant.image_url),Number(variant.price),Number(variant.stock)])
    // The source's 件重尺 becomes the product's packaged weight and size (used before the shop template).
    const packaged=await saveCollectedPackage(client,job.tenant_id,product.id,actor.id,source.raw_data)
    if(packaged)report.package={weightG:packaged.package_weight_g,sizeMm:packaged.package_length_mm?[packaged.package_length_mm,packaged.package_width_mm,packaged.package_height_mm]:null}
    await client.query("UPDATE collected_products SET product_id=$2,processing_status='ready',updated_at=now() WHERE id=$1",[source.id,product.id])
    await client.query("UPDATE integration_1688_collection_queue_jobs SET phase='materializing',product_id=$2,report=$3::jsonb,updated_at=now() WHERE id=$1 AND worker_id=$4 AND status='processing'",[job.id,product.id,JSON.stringify(report),job.worker_id])
    await client.query('COMMIT')
  }catch(error){await client.query('ROLLBACK');if((error as {code?:string}).code==='23505')throw new IntegrationError('QUEUE_SKU_CONFLICT','来源商品货号已存在，请人工核对重复商品。',409);throw error}finally{client.release()}
  const draft=await createDraftFromProduct({tenantId:job.tenant_id,actorId:job.actor_id,requestId:job.id,connectionId:job.connection_id,product,catId:String(source.source_category_id),scene:'cbu',reuse:true,quantityPricing:!variants.length})
  await publishThroughAgent(job,draft,actor,report)
}

export async function runClaimedCollectionQueueJob(id:string,workerId:string){
  const job=(await db.query("SELECT * FROM integration_1688_collection_queue_jobs WHERE id=$1 AND worker_id=$2 AND status='processing'",[id,workerId])).rows[0] as QueueJob|undefined
  if(!job)return false
  const heartbeat=setInterval(()=>void db.query("UPDATE integration_1688_collection_queue_jobs SET lease_until=now()+interval '2 minutes' WHERE id=$1 AND worker_id=$2 AND status='processing'",[job.id,workerId]).catch(()=>{}),30_000)
  try{await processJob(job)}catch(error){
    const state=(await db.query('SELECT phase,report FROM integration_1688_collection_queue_jobs WHERE id=$1',[job.id])).rows[0]
    const known=error instanceof IntegrationError
    const message=known?error.message:'Agent 队列处理异常；未确认发布结果，请人工核对。'
    if(state?.phase==='screening'&&!known&&job.attempts<3){await db.query("UPDATE integration_1688_collection_queue_jobs SET status='queued',available_at=now()+($3::int * interval '15 seconds'),message=$4,worker_id=NULL,lease_until=NULL,updated_at=now() WHERE id=$1 AND worker_id=$2",[job.id,workerId,2**(job.attempts-1),message])}
    else await finish(job,state?.phase==='publishing'?'unknown':known?'blocked':'failed',message,state?.report??{})
  }finally{clearInterval(heartbeat)}
  return true
}

export async function runCollectionQueueOnce(workerId=randomUUID()){
  const job=await claim(workerId)
  if(!job)return false
  return runClaimedCollectionQueueJob(job.id,workerId)
}

export async function recoverCollectionQueue(tenantId?:string){
  // Legacy queued rows at the retry limit would violate the attempts CHECK on every claim and starve later jobs.
  await db.query(`UPDATE integration_1688_collection_queue_jobs SET status=CASE WHEN phase='publishing' AND draft_id IS NULL THEN 'unknown' ELSE 'failed' END,message=CASE WHEN phase='publishing' AND draft_id IS NULL THEN '任务已进入发布阶段但缺少草稿记录，请核对发布结果。' ELSE '任务已达到自动重试上限，请重新入队或删除采集记录。' END,worker_id=NULL,lease_until=NULL,updated_at=now()
    WHERE status='queued' AND attempts>=3 AND ($1::uuid IS NULL OR tenant_id=$1)`,[tenantId??null])
  // A disconnected shop or disabled queue cannot be claimed. Surface the reason instead of waiting forever.
  await db.query(`UPDATE integration_1688_collection_queue_jobs j SET status='blocked',message=CASE
      WHEN NOT EXISTS(SELECT 1 FROM integration_1688_connections c WHERE c.id=j.connection_id AND c.tenant_id=j.tenant_id AND c.status='connected') THEN '店铺连接已失效，请重新授权后重试，或取消排队。'
      ELSE '自动上架队列或 Agent 模式未启用，请开启后重试，或取消排队。' END,
      worker_id=NULL,lease_until=NULL,updated_at=now()
    WHERE j.status='queued' AND j.updated_at<now()-interval '2 minutes' AND ($1::uuid IS NULL OR j.tenant_id=$1)
      AND NOT EXISTS(SELECT 1 FROM integration_1688_connections c
        JOIN integration_1688_collection_queue_settings q ON q.connection_id=c.id AND q.tenant_id=c.tenant_id AND q.enabled
        JOIN integration_1688_agent_settings a ON a.connection_id=c.id AND a.tenant_id=c.tenant_id AND a.enabled
        WHERE c.id=j.connection_id AND c.tenant_id=j.tenant_id AND c.status='connected')`,[tenantId??null])
  await db.query(`UPDATE integration_1688_collection_queue_jobs SET status=CASE WHEN phase='screening' AND attempts<3 THEN 'queued' WHEN phase='screening' THEN 'failed' ELSE 'unknown' END,message=CASE WHEN phase='screening' THEN '执行进程中断，等待重试或人工核对。' ELSE '执行进程中断且可能已创建产品或提交平台，请人工核对，禁止自动重试。' END,available_at=now()+interval '15 seconds',worker_id=NULL,lease_until=NULL,updated_at=now() WHERE status='processing' AND (lease_until<now() OR (lease_until IS NULL AND updated_at<now()-interval '2 minutes')) AND ($1::uuid IS NULL OR tenant_id=$1)`,[tenantId||null])
}

/**
 * Jobs stopped by AI pictures (generation failed, waited too long, album upload) go back in line by themselves once their
 * pictures are all saved, or once pictures that finished but were not saved can be saved again; at most
 * MAX_AUTO_RESUMES times per job. The job then checks everything again as usual before listing.
 */
export async function resumeImageBlockedJobs(tenantId?:string){
  const albumResumed=await resumeMissingAlbumJobs(tenantId)
  // The old domain rejection happened before submission, sometimes after the draft was created.
  const hostResumed=(await db.query(`WITH sources AS MATERIALIZED (
    SELECT p.id,p.updated_at,j.id AS job_id,j.updated_at AS job_updated_at
    FROM integration_1688_collection_queue_jobs j
    JOIN collected_products p ON p.id=j.collected_product_id AND p.tenant_id=j.tenant_id
    JOIN collection_listing_shops shop ON shop.connection_id=j.connection_id AND shop.tenant_id=j.tenant_id
    LEFT JOIN integration_1688_publish_drafts d ON d.id=j.draft_id AND d.tenant_id=j.tenant_id
      AND d.connection_id=j.connection_id AND d.product_id=j.product_id
    WHERE ($1::uuid IS NULL OR j.tenant_id=$1) AND j.status IN ('blocked','failed')
      AND j.report->>'imageHostResumed' IS DISTINCT FROM 'true'
      AND j.message LIKE '自动检测仅接受阿里商品图片地址，被拦截的域名：%。请先上传到店铺相册。%'
      AND ((j.phase='screening' AND j.product_id IS NULL AND j.draft_id IS NULL AND p.product_id IS NULL)
        OR (p.product_id=d.product_id AND d.status IN ('draft','failed') AND d.offer_id IS NULL
          AND NOT EXISTS(SELECT 1 FROM integration_1688_agent_jobs a WHERE a.draft_id=d.id
            AND a.status IN ('analyzing','publishing','unknown','published'))))
    ORDER BY p.id FOR UPDATE OF p
  ), resumed AS (
    UPDATE integration_1688_collection_queue_jobs j SET status='queued',phase='screening',attempts=0,
      available_at=now(),source_updated_at=p.updated_at,message='已取消自动上架图片域名限制，重新入队。',
      worker_id=NULL,lease_until=NULL,updated_at=now(),
      report=(j.report-'imageWaitSince'-'uploadRounds'-'skuImageSample')||'{"imageHostResumed":true}'::jsonb
    FROM sources p WHERE j.id=p.job_id AND j.updated_at=p.job_updated_at AND j.status IN ('blocked','failed')
    RETURNING j.collected_product_id,j.tenant_id
  ) UPDATE collected_products p SET processing_status='ai_processing' FROM resumed r
    WHERE p.id=r.collected_product_id AND p.tenant_id=r.tenant_id RETURNING p.id`,[tenantId??null])).rows.length
  const legacyReviewJob=priorSkuReview('j.message','AI 生图失败：')
  const batchAssets=`a.batch_id=(j.report->>'imageBatch')::uuid AND a.tenant_id=j.tenant_id AND a.collected_product_id=p.id
    AND a.options->>'listingConnectionId'=j.connection_id::text AND a.options->>'unchecked'='true' AND a.created_at>=p.collected_at`
  const rows=(await db.query(`UPDATE integration_1688_collection_queue_jobs j SET status='queued',phase='screening',attempts=0,available_at=now(),source_updated_at=p.updated_at,
      message=CASE WHEN ${legacyReviewJob} THEN '已取消 SKU 图片视觉审核，恢复原批次后继续上架。' ELSE 'AI 图片可继续处理，已重新入队。' END,
      worker_id=NULL,lease_until=NULL,updated_at=now(),
      report=(j.report-'imageWaitSince'-'uploadRounds'-'storageRevivals')||jsonb_build_object('autoResumes',coalesce((j.report->>'autoResumes')::int,0)+1)
        ||CASE WHEN ${legacyReviewJob} THEN '{"skuReviewResumed":true}'::jsonb ELSE '{}'::jsonb END
    FROM collected_products p
    WHERE p.id=j.collected_product_id AND p.tenant_id=j.tenant_id AND p.product_id IS NULL
      AND j.status='blocked' AND j.phase='screening' AND j.product_id IS NULL AND j.draft_id IS NULL
      AND ($1::uuid IS NULL OR j.tenant_id=$1)
      AND EXISTS (SELECT 1 FROM collection_listing_shops s WHERE s.tenant_id=j.tenant_id AND s.connection_id=j.connection_id)
      AND (j.message LIKE 'AI 生图%' OR j.message LIKE 'AI 新图上传店铺相册%')
      AND j.report->>'albumErrorCode' IS NULL AND j.message !~ '1688 (接口调用失败（[0-9]+）|错误码 [0-9]+）)'
      AND (CASE WHEN ${legacyReviewJob} THEN j.report->>'skuReviewResumed' IS DISTINCT FROM 'true'
        ELSE j.updated_at>now()-interval '2 days' AND coalesce((j.report->>'autoResumes')::int,0)<$2 END)
      AND j.report->>'imageBatch' ~ '^[0-9a-f-]{36}$'
      AND EXISTS(SELECT 1 FROM image_assets a WHERE ${batchAssets})
      AND NOT EXISTS(SELECT 1 FROM image_assets a WHERE ${batchAssets} AND
        (a.status IN ('pending','processing') OR (a.status='failed' AND NOT ${recoverableImage('a.')})))
    RETURNING j.collected_product_id`,[tenantId??null,MAX_AUTO_RESUMES])).rows
  if(rows.length)await db.query("UPDATE collected_products SET processing_status='ai_processing' WHERE id=ANY($1::uuid[])",[rows.map(r=>r.collected_product_id)])
  return rows.length+albumResumed+hostResumed
}

export function startCollectionQueue(onError:(error:unknown)=>void=()=>{}){
  let running=0,stopped=false,ticking=false,lastResume=0
  const active=new Set<Promise<unknown>>()
  const tick=async()=>{
    if(stopped||ticking)return
    ticking=true
    try{
      await recoverCollectionQueue()
      if(Date.now()-lastResume>60_000){lastResume=Date.now();await resumeImageBlockedJobs()}
      while(!stopped&&running<config.AGENT_QUEUE_CONCURRENCY){
        running++
        const task=runCollectionQueueOnce().catch(onError).finally(()=>{running--;active.delete(task)})
        active.add(task)
      }
    }finally{ticking=false}
  }
  const timer=setInterval(()=>void tick().catch(onError),config.AGENT_QUEUE_POLL_MS)
  void tick().catch(onError)
  return async()=>{
    stopped=true;clearInterval(timer)
    let timeout:ReturnType<typeof setTimeout>|undefined
    try{await Promise.race([Promise.allSettled([...active]),new Promise(resolve=>{timeout=setTimeout(resolve,30_000)})])}
    finally{if(timeout)clearTimeout(timeout)}
  }
}
