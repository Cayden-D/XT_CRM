import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

if(!process.env.PLAYWRIGHT_MODULE)throw new Error('PLAYWRIGHT_MODULE is required')
const {chromium}=await import(process.env.PLAYWRIGHT_MODULE),root=fileURLToPath(new URL('../',import.meta.url)),name=`.product-library-ui-${randomUUID()}`
const paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-product-library-ui'
const f=(sale,cost,tax=0,other=0)=>({sale,cost,tax,other,profit:cost==null||tax==null||other==null?null:sale-cost-tax-other,margin:cost==null||tax==null||other==null||!sale?null:Math.round((sale-cost-tax-other)/sale*10000)/100})
const range=n=>({min:n,max:n})
let browser
try{
  await mkdir(output,{recursive:true})
  await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
  await writeFile(paths[1],`import React from'react';import{createRoot}from'react-dom/client';import ProductCatalogPage from'./src/ProductCatalogPage';import'./src/styles.css';import'./src/1688.css';import'./src/redesign.css';const user={id:'fixture',tenantId:'fixture',displayName:'产品管理员',roles:[],permissions:location.search.includes('readonly')?['product:read']:['*']};createRoot(document.getElementById('root')!).render(<main style={{padding:20,maxWidth:1600,margin:'auto'}}><ProductCatalogPage user={user}/></main>);`)
  const docs=new Map(),records=[],shops=[{id:randomUUID(),display_name:'本公司旗舰店'},{id:randomUUID(),display_name:'定制方案店铺'},{id:randomUUID(),display_name:'暂无在售商品店铺'}],requests=[]
  for(const [i,type] of ['stock','oem','odm','reference'].entries()){
    const id=randomUUID(),finance=f(128+i*20,i===3?null:68+i*10,6,4)
    const p={id,sku:`PRD-0${i+1}`,name:['便携数显车载充气泵 · 标准款','无线泡沫喷壶 · OEM 配色方案','智能空气循环扇 · ODM 设计方案','便携清洁电器 · 同行同类产品'][i],category:i%2===0?'车载电器':'清洁小家电',description:'产品资料示例，支持独立保存图片、规格及单件核算信息。',catalog_type:type,catalog_group:['车载电器','清洁电器','定制方案','清洁电器'][i],supplier_name:i===3?'同行电器':'本公司',reference_url:null,status:'active',base_currency:'CNY',catalog_revision:1,base_price:finance.sale,cost_price:finance.cost,tax_fee:6,other_fee:4,image_refs:[`https://fixture.invalid/product-${i}.png`],detail_image_refs:[],images:[`https://fixture.invalid/product-${i}.png`],detail_images:[],variants:[],attributes:[{label:'材质',value:'ABS',group_name:'产品特性',confirmed_at:new Date().toISOString()}],measurement:{revision:1,package_weight_g:500,carton_quantity:12},listings:i===0?[{id:randomUUID(),offer_id:'710001',shop:'本公司旗舰店',status:'published'}]:[],financials:finance,prices:[]}
    docs.set(id,p);records.push(p)
  }
  records[0].listings[0].connection_id=shops[0].id
  records[1].listings=[{id:randomUUID(),connection_id:shops[1].id,offer_id:'710002',shop:shops[1].display_name,status:'published'}]
  records[2].listings=shops.slice(0,2).map((s,i)=>({id:randomUUID(),connection_id:s.id,offer_id:`71000${i+3}`,shop:s.display_name,status:'published'}))
  records.push({...records[0],id:randomUUID(),name:'已下架产品应当过滤',listings:[{...records[0].listings[0],status:'expired'}]},{...records[3],id:randomUUID(),name:'本地停用产品应当过滤',status:'inactive'})
  const item=p=>({id:p.id,kind:'product',name:p.name,sku:p.sku,catalog_type:p.catalog_type,catalog_group:p.catalog_group,category:p.category,supplier_name:p.supplier_name,currency:p.base_currency,status:p.status,image_url:p.catalog_cover_url??p.images[0]??null,listings:p.listings,sku_count:p.variants.length,updated_at:new Date().toISOString(),summary:{sale:range(p.financials.sale),cost:range(p.financials.cost),tax:range(p.financials.tax),profit:range(p.financials.profit),margin:range(p.financials.margin),incomplete:p.financials.profit==null?1:0,total:1}})
  browser=await chromium.launch({headless:true,channel:'chrome'})
  const page=await browser.newPage({viewport:{width:1440,height:1100}}),errors=[],saves=[],uploads=[]
  let failRead=false,failSave=false,platformCalls=0,hideGroups=false
  const photoAlbums=new Map()
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('https://fixture.invalid/**',route=>{
    const n=Number(/product-(\d)/.exec(route.request().url())?.[1]??0),colors=['#27465f','#557373','#575d73','#78716a']
    // Native fixture artwork exercises image sizing without depending on external product hosting.
    const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="#edf1f3"/><ellipse cx="320" cy="345" rx="115" ry="15" fill="#d1d9df"/><rect x="245" y="65" width="150" height="260" rx="30" fill="${colors[n%4]}"/><rect x="269" y="102" width="102" height="80" rx="9" fill="#adc8d4"/><circle cx="320" cy="240" r="27" fill="#d5aa69"/><path d="M390 110Q490 135 460 245" fill="none" stroke="${colors[n%4]}" stroke-width="20"/></svg>`
    return route.fulfill({contentType:'image/svg+xml',body:svg})
  })
  await page.route('**/api/**',async route=>{
    const req=route.request(),url=new URL(req.url()),path=url.pathname,reply=(body,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(body)})
    if(path==='/api/products/library'&&req.method()==='GET'){
      if(failRead){failRead=false;return reply({message:'测试目录读取失败'},503)}
      requests.push(Object.fromEntries(url.searchParams))
      const eligible=records.filter(p=>p.status!=='inactive'&&(!p.listings.length||p.listings.some(l=>l.status.trim().toLowerCase()==='published')))
      let rows=eligible.filter(p=>(!url.searchParams.get('connectionId')||p.listings.some(l=>l.connection_id===url.searchParams.get('connectionId')&&l.status==='published'))&&(!url.searchParams.get('search')||`${p.name}${p.sku}${p.supplier_name}`.includes(url.searchParams.get('search')))&&(!url.searchParams.get('group')||p.catalog_group===url.searchParams.get('group')))
      if(url.searchParams.get('origin')==='local')rows=rows.filter(p=>!p.listings.length)
      if(url.searchParams.get('origin')==='platform')rows=rows.filter(p=>p.listings.length)
      const choices=rows.filter(p=>!url.searchParams.get('type')||p.catalog_type===url.searchParams.get('type'))
      const categories=[...new Set(choices.map(p=>p.category).filter(Boolean))].map(name=>({name,count:choices.filter(p=>p.category===name).length}))
      if(url.searchParams.get('category'))rows=rows.filter(p=>p.category===url.searchParams.get('category'))
      const facets=Object.fromEntries(['stock','oem','odm','reference','other'].map(t=>[t,rows.filter(p=>p.catalog_type===t).length]))
      if(url.searchParams.get('type'))rows=rows.filter(p=>p.catalog_type===url.searchParams.get('type'))
      return reply({data:rows.map(item),total:rows.length,page:1,pageSize:24,groups:hideGroups?[]:[...new Set(eligible.filter(p=>!url.searchParams.get('connectionId')||p.listings.some(l=>l.connection_id===url.searchParams.get('connectionId'))).map(p=>p.catalog_group))],categories,shops,facets})
    }
    if(path==='/api/products/library/images'){
      assert.equal(req.method(),'POST');assert.ok(req.postDataJSON().content)
      const ref=`library-image:${randomUUID()}`;uploads.push(ref)
      return reply({data:{ref,url:'https://fixture.invalid/uploaded.png',width:600,height:400}},201)
    }
    if(path.startsWith('/api/products/catalog/photos/product/')){
      const id=path.split('/').pop()
      const album=photoAlbums.get(id)??{photos:[],coverId:null,coverUrl:null,limit:20}
      if(req.method()==='PATCH'){
        const {action,imageId,photoId}=req.postDataJSON()
        if(action==='add'){
          assert.equal(`library-image:${imageId}`,uploads.at(-1))
          album.photos.push({id:randomUUID(),url:'https://fixture.invalid/actual.png'})
        }
        if(action==='remove')album.photos=album.photos.filter(photo=>photo.id!==photoId)
        if(action==='cover')album.coverId=photoId
        album.coverUrl=album.photos.find(photo=>photo.id===album.coverId)?.url??null
        docs.get(id).catalog_cover_url=album.coverUrl
        photoAlbums.set(id,album)
      }else assert.equal(req.method(),'GET')
      return reply({data:album})
    }
    if(path==='/api/products/library'&&req.method()==='POST'||path.startsWith('/api/products/library/products/')&&req.method()==='PUT'){
      const input=req.postDataJSON();saves.push(input)
      if(failSave){failSave=false;return reply({message:'测试保存失败，资料仍保留在表单中'},409)}
      const id=req.method()==='POST'?randomUUID():path.split('/').pop(),finance=f(input.salePrice,input.costPrice,input.taxFee,input.otherFee)
      const p={...input,id,base_currency:'CNY',catalog_revision:2,base_price:input.salePrice,cost_price:input.costPrice,tax_fee:input.taxFee,other_fee:input.otherFee,catalog_type:input.type,catalog_group:input.group,supplier_name:input.supplierName,reference_url:input.referenceUrl,image_refs:input.images,detail_image_refs:input.detailImages,images:input.images.map(r=>r.startsWith('library-image:')?'https://fixture.invalid/uploaded.png':r),detail_images:[],variants:input.variants.map((v,i)=>({...v,id:v.id??randomUUID(),image_ref:v.image,image_url:v.image?'https://fixture.invalid/uploaded.png':null,unit_price:v.salePrice,cost_price:v.costPrice,tax_fee:v.taxFee,other_fee:v.otherFee,financials:f(v.salePrice,v.costPrice??input.costPrice,v.taxFee??input.taxFee,v.otherFee??input.otherFee)})),measurement:{...input.measurement,revision:1},attributes:input.attributes.map(a=>({...a,group_name:a.groupName,confirmed_at:new Date().toISOString()})),financials:finance,listings:[],prices:[]}
      docs.set(id,p);const existing=records.findIndex(r=>r.id===id);if(existing>=0)records[existing]=p;else records.unshift(p)
      return reply({data:p},req.method()==='POST'?201:200)
    }
    if(path.startsWith('/api/customer-products/'))return reply({data:[],total:0,page:1,pageSize:10,summary:{order_count:0,quantity:null,amount:null,refunded_orders:0,customers:0,products:0},gaps:{unidentified_items:0,unlinked_orders:0},shops:[]})
    if(path.startsWith('/api/products/library/products/'))return reply({data:docs.get(path.split('/').pop())})
    platformCalls++;throw new Error(`Unexpected API request ${req.method()} ${path}`)
  })
  const base=`${process.env.CRM_UI_URL??'http://127.0.0.1:5178'}/${name}.html`
  await page.goto(base);await page.getByRole('button',{name:`查看产品 ${records[0].name}`,exact:true}).waitFor()
  for(const width of [320,768,1024,1440]){
    await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,`no overflow at ${width}`)
    await page.screenshot({path:`${output}/catalog-${width}.png`,fullPage:true})
  }
  assert.equal(await page.getByText('已下架产品应当过滤',{exact:true}).count(),0);assert.equal(await page.getByText('本地停用产品应当过滤',{exact:true}).count(),0)
  const shopFilter=page.getByLabel('筛选产品店铺')
  await shopFilter.selectOption(shops[0].id);await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===2)
  assert.equal(requests.at(-1).connectionId,shops[0].id)
  await page.getByLabel('筛选产品来源').selectOption('local');await page.getByRole('heading',{name:'没有符合条件的产品'}).waitFor()
  assert.equal(await shopFilter.inputValue(),shops[0].id);assert.equal(await shopFilter.locator('option').count(),4)
  await page.getByRole('button',{name:'清除筛选',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===4);assert.equal(await shopFilter.inputValue(),'')
  await shopFilter.selectOption(shops[1].id);await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===2)
  await page.getByRole('button',{name:/^OEM 定制/}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===1)
  assert.equal(requests.at(-1).connectionId,shops[1].id);assert.equal(requests.at(-1).type,'oem')
  await page.getByRole('button',{name:/^全部产品/}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===2)
  for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/shop-filter-${width}.png`,fullPage:true})}
  await shopFilter.selectOption(shops[2].id);await page.getByRole('heading',{name:'没有符合条件的产品'}).waitFor();assert.equal(await shopFilter.inputValue(),shops[2].id)
  await page.getByRole('button',{name:'清除筛选',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===4)
  const classification=page.getByLabel('筛选产品分类')
  assert.equal(await classification.locator('optgroup[label="产品类目"] option').count(),2)
  await classification.selectOption('category:车载电器');await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===2)
  assert.equal(await classification.locator('option[value="category:清洁小家电"]').count(),1,'other category remains reachable')
  await classification.selectOption('group:车载电器');await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===1)
  assert.equal(await classification.inputValue(),'group:车载电器','same-named group and category remain distinct')
  await classification.selectOption('category:车载电器');await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===2)
  await page.getByLabel('搜索产品目录').fill('没有匹配产品');await page.getByRole('heading',{name:'没有符合条件的产品'}).waitFor()
  assert.equal(await classification.inputValue(),'category:车载电器');assert.equal(await classification.locator('option:checked').innerText(),'车载电器（0）')
  await page.getByRole('button',{name:'清除筛选',exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===4)
  assert.equal(await classification.inputValue(),'')
  await page.getByRole('button',{name:/^OEM 定制/}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===1)
  await page.getByRole('button',{name:/^全部产品/}).click();await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===4)
  await page.getByRole('button',{name:'紧凑视图',exact:true}).click();assert.equal(await page.locator('.pl-compact').count(),1)
  await page.getByRole('button',{name:'卡片视图',exact:true}).click()
  await page.getByRole('button',{name:`查看产品 ${records[0].name}`,exact:true}).click()
  let viewer=page.getByRole('dialog',{name:'产品资料',exact:true});await viewer.waitFor()
  await viewer.getByRole('heading',{name:records[0].name,exact:true}).waitFor()
  await page.screenshot({path:`${output}/detail-desktop.png`})
  await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'})
  await page.getByRole('button',{name:'添加产品',exact:true}).click()
  const editor=page.getByRole('dialog',{name:'添加产品',exact:true});await editor.waitFor()
  await editor.getByLabel('产品名称',{exact:true}).fill('ODM 多功能料理机')
  await editor.getByLabel('产品货号',{exact:true}).fill('ODM-LOCAL-01')
  await editor.getByLabel('产品类型',{exact:true}).selectOption('odm')
  await editor.getByLabel('自定义分类',{exact:true}).fill('厨房配件')
  await editor.getByLabel('生产商或参考公司').fill('自有设计')
  await editor.getByLabel('默认售价',{exact:true}).fill('120')
  await editor.getByLabel('默认成本价',{exact:true}).fill('70')
  await editor.getByLabel('单件税费',{exact:true}).fill('6')
  await editor.getByLabel('其他单件费用',{exact:true}).fill('4')
  assert.match(await editor.locator('.pl-profit-preview').innerText(),/40\.00/)
  await editor.getByLabel('单件税费',{exact:true}).fill('');assert.match(await editor.locator('.pl-profit-preview').innerText(),/未录入/)
  await editor.getByLabel('单件税费',{exact:true}).fill('6')
  await editor.getByRole('button',{name:'添加 SKU',exact:true}).click();await editor.getByLabel('SKU 1 名称').fill('黑色')
  await editor.getByLabel('SKU 1 属性').fill('颜色: 黑色')
  await editor.getByRole('button',{name:'添加 SKU',exact:true}).click();await editor.getByLabel('SKU 2 名称').fill('白色')
  await editor.getByLabel('SKU 2 属性').fill('颜色: 白色')
  await editor.getByRole('button',{name:'移除 SKU 1',exact:true}).click()
  assert.equal(await editor.getByLabel('SKU 1 属性').inputValue(),'颜色: 白色','removing a new SKU must not swap the remaining attribute editor')
  const png=await sharp({create:{width:600,height:400,channels:3,background:'#dce7ec'}}).png().toBuffer()
  for(const label of ['上传产品图片','上传SKU 1 图片']){
    await editor.getByLabel(label,{exact:true}).setInputFiles({name:'product.png',mimeType:'image/png',buffer:png})
    await page.waitForFunction(()=>!document.querySelector('.pl-editor button[type="submit"]')?.disabled)
  }
  await editor.getByRole('button',{name:'添加属性',exact:true}).click()
  await editor.getByLabel('属性 1 名称').fill('材质');await editor.getByLabel('属性 1 内容').fill('ABS')
  await editor.getByLabel('含包装重量(g)',{exact:true}).fill('500')
  await editor.getByLabel('每箱数量',{exact:true}).fill('12')
  await page.setViewportSize({width:320,height:900});await editor.getByLabel('产品名称',{exact:true}).scrollIntoViewIfNeeded()
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.screenshot({path:`${output}/editor-mobile.png`})
  failSave=true;await editor.getByRole('button',{name:'保存到系统',exact:true}).click()
  await editor.getByRole('alert').filter({hasText:'测试保存失败'}).waitFor()
  assert.equal(await editor.getByLabel('产品名称',{exact:true}).inputValue(),'ODM 多功能料理机')
  await editor.getByRole('button',{name:'保存到系统',exact:true}).click();await editor.waitFor({state:'hidden'})
  assert.equal(saves.length,2);const saved=saves.at(-1)
  assert.equal(saved.type,'odm');assert.equal(saved.group,'厨房配件');assert.equal(saved.costPrice,70)
  assert.equal(saved.measurement.package_weight_g,500);assert.equal(saved.measurement.carton_quantity,12)
  assert.deepEqual(saved.variants[0].attributes,{颜色:'白色'})
  assert.equal(saved.images[0],uploads[0]);assert.equal(saved.variants[0].image,uploads[1])
  await page.getByRole('button',{name:'查看产品 ODM 多功能料理机',exact:true}).click();viewer=page.getByRole('dialog',{name:'产品资料',exact:true});await viewer.waitFor()
  let realPhotos=viewer.getByRole('region',{name:'实拍图',exact:true})
  await realPhotos.getByText('暂无实拍图。').waitFor()
  await realPhotos.getByLabel('选择实拍图文件').setInputFiles({name:'actual.png',mimeType:'image/png',buffer:png})
  await realPhotos.getByRole('button',{name:'将实拍图 1 设为目录主图',exact:true}).click()
  await realPhotos.getByText('目录主图',{exact:true}).waitFor()
  assert.equal(await viewer.locator('.pl-gallery-main img').getAttribute('src'),'https://fixture.invalid/actual.png')
  const newItem=page.getByRole('button',{name:'查看产品 ODM 多功能料理机',exact:true})
  await page.waitForFunction(()=>document.querySelector('.pl-card-image[aria-label="查看产品 ODM 多功能料理机"] img')?.getAttribute('src')==='https://fixture.invalid/actual.png')
  assert.equal(await newItem.locator('img').getAttribute('src'),'https://fixture.invalid/actual.png')
  await realPhotos.scrollIntoViewIfNeeded()
  await page.screenshot({path:`${output}/detail-mobile.png`});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false)
  await page.keyboard.press('Escape');await viewer.waitFor({state:'hidden'})
  await newItem.click();viewer=page.getByRole('dialog',{name:'产品资料',exact:true})
  realPhotos=viewer.getByRole('region',{name:'实拍图',exact:true})
  await realPhotos.getByRole('button',{name:'恢复默认主图',exact:true}).click()
  await realPhotos.getByText('已恢复默认主图。',{exact:true}).waitFor()
  assert.equal(await viewer.locator('.pl-gallery-main img').getAttribute('src'),'https://fixture.invalid/uploaded.png')
  await page.keyboard.press('Escape')
  await page.goto(`${base}?readonly=1`);await page.locator('.pl-card').first().waitFor()
  assert.equal(await page.getByRole('button',{name:'添加产品',exact:true}).count(),0)
  assert.equal(await page.getByRole('button',{name:/^编辑产品 /}).count(),0)
  await page.getByRole('button',{name:'查看产品 ODM 多功能料理机',exact:true}).click()
  viewer=page.getByRole('dialog',{name:'产品资料',exact:true})
  await viewer.getByRole('link',{name:'查看实拍图 1',exact:true}).waitFor()
  assert.equal(await viewer.getByRole('button',{name:'上传实拍图',exact:true}).count(),0)
  await page.keyboard.press('Escape')
  failRead=true;await page.getByRole('button',{name:'刷新产品目录',exact:true}).click();await page.getByRole('heading',{name:'产品目录加载失败'}).waitFor()
  await page.getByRole('button',{name:'重试',exact:true}).click();await page.locator('.pl-card').first().waitFor()
  hideGroups=true;await page.goto(base);await page.locator('.pl-card').first().waitFor()
  assert.equal(await classification.locator('option[value^="group:"]').count(),0)
  await classification.selectOption('category:车载电器');await page.waitForFunction(()=>document.querySelectorAll('.pl-card').length===2)
  for(const width of [320,768,1024,1440]){await page.setViewportSize({width,height:1100});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false);await page.screenshot({path:`${output}/category-filter-${width}.png`})}
  assert.deepEqual(errors,[]);assert.equal(platformCalls,0)
  console.log(JSON.stringify({catalogLayout:'ok',detail:'ok',typeFilter:'ok',categoryFilter:'ok',shopFilter:'ok',shopEmptyAndReset:'ok',publishedOnly:'ok',emptyCustomGroups:'ok',compactView:'ok',localCreate:'ok',skuIdentity:'ok',imageUpload:'ok',catalogCoverUploadSelectionAndReset:'ok',profitPreview:'ok',measurement:'ok',saveError:'ok',readError:'ok',readOnly:'ok',responsive:'320/768/1024/1440',livePlatformCalls:0,screenshots:output}))
}finally{await browser?.close();await Promise.all(paths.map(path=>rm(path,{force:true})))}
