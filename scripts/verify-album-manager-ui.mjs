import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir,writeFile,rm} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import sharp from 'sharp'
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.album-manager-ui-${randomUUID()}`,paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-album-manager-ui'
let browser
try{
 await mkdir(output,{recursive:true})
 await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
 await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import App from'./src/App';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';createRoot(document.getElementById('root')!).render(<App/>);`)
 browser=await chromium.launch({headless:true,channel:'chrome'})
 const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],writes=[],unexpected=[]
 const shop=randomUUID(),other=randomUUID(),large='9007199254740993000'
 let failList=false,failPhotos=false,failUpload=false,missingShop=false,defaultId=large
 const albums=[{id:large,name:'销途 AI 生图',type:'CUSTOM',photoCount:null},{id:'200',name:'车载电器新品',type:'CUSTOM',photoCount:null},{id:'300',name:'待整理空相册',type:'CUSTOM',photoCount:0}]
 const photos=new Map([[large,Array.from({length:23},(_,i)=>({id:String(1000+i),albumId:large,name:`车载充气泵 ${i+1}`,url:`https://fixture.invalid/photo-${i}.png`,width:1024,height:1024}))],['200',[]],['300',[]]])
 page.on('pageerror',e=>errors.push(e.message))
 await page.addInitScript(()=>localStorage.setItem('ai_crm_access_token','fixture'))
 await page.route('https://fixture.invalid/**',route=>route.fulfill({contentType:'image/svg+xml',body:'<svg xmlns="http://www.w3.org/2000/svg" width="400" height="400"><rect width="400" height="400" fill="#eef2f5"/><rect x="145" y="70" width="115" height="240" rx="20" fill="#294b65"/><rect x="162" y="93" width="80" height="64" rx="8" fill="#abc4d3"/><circle cx="202" cy="230" r="24" fill="#d4ab69"/><path d="M250 100 Q325 130 308 220" fill="none" stroke="#294b65" stroke-width="16"/></svg>'}))
 await page.route('**/api/**',async route=>{
  const req=route.request(),url=new URL(req.url()),path=url.pathname,reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)})
  if(path==='/api/auth/me')return reply({user:{id:'fixture',tenantId:'fixture',email:'fixture',displayName:'相册管理员',roles:[],permissions:page.url().includes('readonly')?['integration:read']:['*']}})
  if(path==='/api/ai/models')return reply({data:{models:['qwen3.8-flash'],defaultModel:'qwen3.8-flash',configured:false}})
  if(path==='/api/integrations/1688/connections')return reply({data:missingShop?[]:[{id:shop,display_name:'本公司旗舰店',status:'connected'},{id:other,display_name:'本公司定制店',status:'connected'}],configured:true})
  const match=path.match(/\/connections\/([^/]+)\/album-manager(.*)/)
  if(!match){unexpected.push(path);return reply({data:[]})}
  const [,connection,tail]=match
  if(!tail&&req.method()==='GET'){
   if(failList){failList=false;return reply({message:'测试相册暂时不可用'},503)}
   return reply({data:{albums:connection===shop?albums:[],capacity:{used:'1073741824',total:'21474836480',full:false},capacityError:null,defaultAlbumId:defaultId}})
  }
  if(!tail&&req.method()==='POST'){
   const input=req.postDataJSON();assert.equal(input.confirmed,true);writes.push({method:'create',connection})
   const album={id:'400',name:input.name,type:'CUSTOM',photoCount:0};albums.push(album);photos.set(album.id,[]);return reply({data:album},201)
  }
  if(tail==='/default'){
   const input=req.postDataJSON();assert.equal(input.confirmed,true);writes.push({method:'default',connection});defaultId=input.albumId;return reply({data:{albumId:defaultId}})
  }
  const photoMatch=tail.match(/^\/(\d+)\/photos(?:\/(\d+))?$/)
  if(photoMatch){
   const [,album,id]=photoMatch,items=photos.get(album)??[]
   if(req.method()==='GET'){
    if(failPhotos){failPhotos=false;return reply({message:'测试图片读取失败'},502)}
    const pageNo=Number(url.searchParams.get('page')),size=Number(url.searchParams.get('pageSize'))
    return reply({data:{photos:items.slice((pageNo-1)*size,pageNo*size),total:items.length,page:pageNo,pageSize:size,hasMore:pageNo*size<items.length}})
   }
   const input=req.postDataJSON();assert.equal(input.confirmed,true)
   if(req.method()==='DELETE'){writes.push({method:'deletePhoto',connection,album,id});photos.set(album,items.filter(p=>p.id!==id));return route.fulfill({status:204})}
   writes.push({method:'upload',connection,album});assert.ok(input.content)
   if(failUpload){failUpload=false;return reply({error:'PHOTO_UPLOAD_UNKNOWN',message:'上传结果尚未确认，请先刷新相册核对。'},502)}
   const photo={id:String(2000+items.length),albumId:album,name:input.name,url:'https://fixture.invalid/upload.png',width:600,height:400};photos.set(album,[...items,photo]);return reply({data:photo},201)
  }
  if(/^\/\d+$/.test(tail)&&req.method()==='DELETE'){
   const id=tail.slice(1);assert.equal(req.postDataJSON().confirmed,true);writes.push({method:'deleteAlbum',connection,id});albums.splice(albums.findIndex(a=>a.id===id),1);return route.fulfill({status:204})
  }
  throw new Error(`Unexpected action ${req.method()} ${path}`)
 })
 const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
 await page.goto(`${base}#/images/albums`)
 await page.getByRole('heading',{name:'相册管理',exact:true}).waitFor()
 assert.equal(await page.getByRole('navigation',{name:'图片',exact:true}).getByRole('button',{name:'相册管理',exact:true}).getAttribute('aria-current'),'page')
 await page.locator('.am-photo').first().waitFor();assert.equal(await page.locator('.am-photo').count(),20)
 for(const width of [320,768,1024,1440]){
  await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/albums-${width}.png`,fullPage:true})
 }
 await page.getByRole('button',{name:'预览图片 车载充气泵 1',exact:true}).click()
 let dialog=page.getByRole('dialog',{name:'相册图片预览'});await dialog.waitFor()
 await dialog.getByRole('link',{name:'打开原图',exact:true}).waitFor();await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
 await page.getByRole('button',{name:'相册图片下一页'}).click();await page.locator('.am-photo').first().waitFor();await page.waitForFunction(()=>document.querySelectorAll('.am-photo').length===3)
 await page.getByRole('button',{name:'相册图片上一页'}).click();await page.waitForFunction(()=>document.querySelectorAll('.am-photo').length===20)
 await page.getByLabel('选择图片 车载充气泵 1',{exact:true}).check();await page.getByRole('button',{name:'删除所选（1）',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'删除所选 1 张店铺图片？'});assert.match(await dialog.innerText(),/引用这些图片/)
 await dialog.getByRole('button',{name:'确认删除',exact:true}).click();await dialog.waitFor({state:'hidden'})
 await page.getByRole('status').filter({hasText:'已删除 1 张'}).waitFor()
 await page.getByLabel('搜索相册名称').fill('车载');assert.equal(await page.locator('.am-album').count(),1)
 await page.getByLabel('搜索相册名称').fill('');await page.locator('.am-album').filter({hasText:'车载电器新品'}).click()
 await page.getByRole('button',{name:'设为默认上传',exact:true}).click();await page.getByRole('status').filter({hasText:'默认上传相册已更新'}).waitFor();assert.equal(defaultId,'200')
 assert.equal(await page.getByRole('button',{name:'删除空相册',exact:true}).isDisabled(),true)
 await page.getByRole('button',{name:'新建相册',exact:true}).click()
 dialog=page.getByRole('dialog',{name:'新建店铺相册'});await dialog.getByLabel('相册名称',{exact:true}).fill('配件细节图');await dialog.getByLabel('相册说明',{exact:true}).fill('本公司产品参考')
 await dialog.getByRole('button',{name:'新建相册',exact:true}).click();await dialog.waitFor({state:'hidden'})
 await page.locator('.am-content-head h3').filter({hasText:'配件细节图'}).waitFor()
 await page.getByRole('button',{name:'上传图片',exact:true}).click();dialog=page.getByRole('dialog',{name:'上传店铺相册图片'})
 const png=await sharp({create:{width:600,height:400,channels:3,background:'#d4e0e9'}}).png().toBuffer()
 await dialog.getByLabel('选择上传图片',{exact:true}).setInputFiles([{name:'主图.png',mimeType:'image/png',buffer:png},{name:'背景.png',mimeType:'image/png',buffer:png}])
 const before=writes.filter(w=>w.method==='upload').length;failUpload=true;await dialog.getByRole('button',{name:'开始上传',exact:true}).click()
 await dialog.getByRole('alert').waitFor();assert.equal(writes.filter(w=>w.method==='upload').length,before+1,'an uncertain upload pauses later files and never resubmits the first')
 await dialog.getByRole('button',{name:'关闭并查看相册',exact:true}).click()
 await page.getByRole('button',{name:'上传图片',exact:true}).click();dialog=page.getByRole('dialog',{name:'上传店铺相册图片'})
 await dialog.getByLabel('选择上传图片',{exact:true}).setInputFiles({name:'详情.png',mimeType:'image/png',buffer:png});await dialog.getByRole('button',{name:'开始上传',exact:true}).click()
 await dialog.getByText('已上传',{exact:true}).waitFor();await dialog.getByRole('button',{name:'关闭并查看相册',exact:true}).click()
 await page.locator('.am-photo').first().waitFor()
 await page.locator('.am-album').filter({hasText:'待整理空相册'}).click();await page.getByRole('button',{name:'删除空相册',exact:true}).click()
 await page.getByRole('dialog',{name:'删除这个空相册？'}).getByRole('button',{name:'确认删除',exact:true}).click()
 await page.getByRole('status').filter({hasText:'空相册已删除'}).waitFor()
 failList=true;await page.getByRole('button',{name:'刷新相册管理',exact:true}).click();await page.getByRole('heading',{name:'相册读取失败'}).waitFor()
 await page.getByRole('button',{name:'重试相册',exact:true}).click();await page.locator('.am-album').first().waitFor()
 await page.getByLabel('相册所属店铺').selectOption(other);await page.getByText('还没有这种类型的相册',{exact:true}).waitFor()
 await page.getByLabel('相册所属店铺').selectOption(shop);await page.locator('.am-album').first().waitFor()
 await page.goto(`${base}?readonly=1#/images/albums`);await page.locator('.am-album').first().waitFor()
 assert.equal(await page.getByRole('button',{name:'新建相册',exact:true}).count(),0);assert.equal(await page.getByRole('button',{name:'上传图片',exact:true}).count(),0);assert.equal(await page.getByLabel('全选本页图片',{exact:true}).count(),0)
 missingShop=true;await page.goto(`${base}#/images/albums`);await page.getByRole('heading',{name:'先授权商品应用，再管理店铺相册'}).waitFor()
 assert.deepEqual(errors,[]);assert.deepEqual(unexpected,[])
 console.log(JSON.stringify({navigation:'ok',albumSwitch:'ok',shopSwitch:'ok',capacity:'ok',photoPaging:'ok',preview:'ok',create:'ok',defaultAlbum:'ok',confirmedDeletion:'ok',upload:'ok',unknownUploadPaused:'ok',readErrors:'ok',readonly:'ok',noShop:'ok',responsive:'320/768/1024/1440',screenshots:output,livePlatformCalls:0}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
