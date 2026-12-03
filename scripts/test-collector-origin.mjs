import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { webcrypto } from 'node:crypto'

const script=readFileSync(new URL('./1688-product-collector.user.js',import.meta.url),'utf8')
const production='https://laiben.tlh666.cn',legacy='https://xt.tlh666.cn',path='/api/product-collections'
const marker='    // ─── Add global styles'
assert.ok(script.includes(marker))
function settings(initial={}){
  const values=new Map(Object.entries(initial)),sandbox={URL,GM_getValue:(key,fallback)=>values.get(key)??fallback,GM_setValue:(key,value)=>values.set(key,value),GM_deleteValue:key=>values.delete(key)}
  runInNewContext(script.replace(marker,'    globalThis.originTest={getApiBase,getCrmOrigin,loadSessionFromStorage};return;\n'+marker),sandbox)
  return {values,...sandbox.originTest}
}
const session=JSON.stringify({token:'fixture-only',user:{id:'fixture'}})
assert.equal(settings({cc_auth_session:session}).loadSessionFromStorage(),null,'an unscoped legacy session is not carried to the new default')
const fresh=settings();assert.equal(fresh.getApiBase(),production+path);assert.equal(fresh.getCrmOrigin(),production)
for(const initial of [
  {cc_api_base:legacy+path,cc_crm_origin:legacy,cc_auth_session:session},
  {cc_api_base:legacy+path+'/',cc_auth_session:session},
  {cc_crm_origin:legacy+'/',cc_auth_session:session},
  {cc_api_base:legacy+path,cc_crm_origin:production,cc_auth_session:session},
]){
  const migrated=settings(initial);assert.equal(migrated.getApiBase(),production+path);assert.equal(migrated.getCrmOrigin(),production);assert.equal(migrated.loadSessionFromStorage(),null)
  const again=settings(Object.fromEntries(migrated.values));assert.equal(again.getApiBase(),production+path,'migration is idempotent')
}
for(const origin of ['http://127.0.0.1:3001','http://localhost:3001','https://custom.example.invalid',production]){
  const kept=settings({cc_api_base:origin+path,cc_crm_origin:origin,cc_auth_session:session})
  assert.equal(kept.getApiBase(),origin+path);assert.equal(kept.getCrmOrigin(),origin);assert.equal(kept.loadSessionFromStorage().token,'fixture-only')
}
const mixed=settings({cc_api_base:'http://localhost:3001'+path,cc_crm_origin:legacy,cc_auth_session:session})
assert.equal(mixed.getCrmOrigin(),'http://localhost:3001');assert.equal(mixed.loadSessionFromStorage().token,'fixture-only','a valid local API session is retained')
const impostor=settings({cc_api_base:legacy+'.evil.invalid'+path,cc_crm_origin:legacy+'.evil.invalid',cc_auth_session:session})
assert.equal(impostor.getCrmOrigin(),legacy+'.evil.invalid','migrate only the exact retired production origin')
assert.match(script,/\/\/ @connect\s+laiben\.tlh666\.cn/);assert.ok(!script.includes('// @connect      xt.tlh666.cn'))
assert.match(script,/placeholder="https:\/\/laiben\.tlh666\.cn"/)

const manifest=JSON.parse(readFileSync(new URL('../collector-extension/manifest.json',import.meta.url),'utf8'))
assert.equal(manifest.version,'2.4.1');assert.match(script,/\/\/ @version\s+2\.4\.1/)
assert.ok(manifest.host_permissions.includes(production+'/*'));assert.ok(!manifest.host_permissions.includes(legacy+'/*'))
let listener
const stored={crmCollectorKey:{origin:legacy,key:'retired-key'}},fetches=[],tabs=[]
const sandbox={URL,crypto:webcrypto,Uint8Array,TextEncoder,Date,btoa:value=>Buffer.from(value,'binary').toString('base64'),setTimeout,
  chrome:{storage:{local:{get:async key=>({[key]:stored[key]}),set:async value=>Object.assign(stored,value),remove:async key=>{delete stored[key]}}},tabs:{create:async tab=>tabs.push(tab)},runtime:{onMessage:{addListener:fn=>{listener=fn}}}},
  fetch:async(url,options)=>{fetches.push({url,options});return {status:200,statusText:'OK',url,json:async()=>({data:{key:'new-fixture-key',user:{id:'fixture'}}}),text:async()=>JSON.stringify({data:{id:'fixture'}})}}}
runInNewContext(readFileSync(new URL('../collector-extension/background.js',import.meta.url),'utf8'),sandbox)
const message=(type,payload)=>new Promise(resolve=>listener({type,payload},{},resolve))
assert.equal((await message('request',{url:production+path+'/session',headers:{'X-Collector-Key':'__extension__'}})).status,401)
assert.equal(fetches.length,0,'old background credential never goes to the new origin')
const connection=await message('connect',{origin:production,apiBase:production+path});assert.equal(connection.key,'__extension__')
assert.ok(tabs[0].url.startsWith(production+'/#/collector-connect?c='));assert.equal(stored.crmCollectorKey.origin,production)
await message('request',{url:production+path+'/session',headers:{'X-Collector-Key':'__extension__'}})
assert.equal(fetches.at(-1).options.headers['X-Collector-Key'],'new-fixture-key')
for(const url of [legacy+path+'/session',production+'.evil.invalid'+path+'/session',production.replace('https:','http:')+path+'/session']){
  const before=fetches.length;assert.ok((await message('request',{url})).error);assert.equal(fetches.length,before)
}
assert.equal((await message('connect',{origin:legacy,apiBase:legacy+path})).error,'CRM 地址无效')
assert.ok(!fetches.some(f=>f.url.startsWith(legacy)))
console.log('PASS collector production origin: fresh install, legacy settings migration, retained local/custom settings, version, permissions, approval tab, background requests and credential isolation')
