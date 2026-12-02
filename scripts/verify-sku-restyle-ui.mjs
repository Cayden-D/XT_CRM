import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

if (!process.env.PLAYWRIGHT_MODULE) throw new Error('PLAYWRIGHT_MODULE is required')
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE)
const root=fileURLToPath(new URL('../',import.meta.url)),name=`.sku-settings-ui-${randomUUID()}`
const paths=[`${root}${name}.html`,`${root}${name}.tsx`],output='/tmp/crm-sku-restyle-ui'
let browser
try {
  await mkdir(output,{recursive:true})
  await writeFile(paths[0],`<html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body><div id="root"></div><script type="module" src="/${name}.tsx"></script></body></html>`)
  await writeFile(paths[1],`import React from 'react';import{createRoot}from'react-dom/client';import{ImageAutomationSettings}from'./src/ImageWorkshop';import './src/styles.css';import './src/1688.css';import './src/redesign.css';createRoot(document.getElementById('root')!).render(<main style={{maxWidth:960,margin:'0 auto',padding:16}}><ImageAutomationSettings editable={!location.search.includes('readonly')}/></main>);`)
  browser=await chromium.launch({headless:true,channel:'chrome'})
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[],writes=[]
  let settings={suite_model:"gpt-image-2.5-flare",suite_quality:"medium",auto_replace:true,auto_restyle_sku:false,hero_badges:[],enabled_at:null,revision:1},failSave=false,generation=true,failRead=false
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/api/**',async route=>{
    const req=route.request(),path=new URL(req.url()).pathname
    const reply=(data,status=200)=>route.fulfill({status,contentType:'application/json',body:JSON.stringify(data)})
    if(path==='/api/image-workshop/hero-templates')return reply({data:[]})
    if(path==='/api/image-workshop/settings'){
      if(req.method()==='GET')return failRead?reply({message:'测试读取失败'},503):reply({data:settings,services:{apimart:generation,qwen:true,oss:true}})
      assert.equal(req.method(),'PUT')
      const input=req.postDataJSON();writes.push(input)
      if(failSave){failSave=false;return reply({message:'测试保存失败'},409)}
      assert.equal(input.revision,settings.revision)
      if(input.autoRestyleSku&&!settings.auto_restyle_sku)assert.equal(input.confirmed,true)
      settings={...settings,auto_replace:input.autoReplace,auto_restyle_sku:input.autoRestyleSku,revision:settings.revision+1}
      return reply({data:settings})
    }
    throw new Error(`Unexpected API request ${req.method()} ${path}`)
  })
  const url=`${process.env.CRM_UI_URL??'http://127.0.0.1:5177'}/${name}.html`
  const sku=()=>page.getByRole('switch',{name:'SKU 图微调',exact:true})
  const checked=async value=>page.waitForFunction(v=>document.querySelector('input[aria-labelledby="sku-restyle-title"]')?.checked===v,value)
  await page.goto(url);await sku().waitFor()
  assert.equal(await sku().isChecked(),false)
  await sku().focus();await page.keyboard.press('Space')
  const dialog=page.getByRole('dialog',{name:'开启 SKU 图微调'})
  await dialog.waitFor();assert.equal(await dialog.getByRole('button',{name:'开启',exact:true}).isEnabled(),false)
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'})
  assert.equal(await sku().evaluate(el=>el===document.activeElement),true,'return keyboard focus to the switch')
  assert.equal(writes.length,0,'opening/canceling confirmation does not save')
  await sku().click();await dialog.waitFor()
  await dialog.getByRole('checkbox').check()
  await dialog.getByRole('button',{name:'开启',exact:true}).click();await checked(true)
  assert.equal(writes.length,1)
  await page.reload();await checked(true)
  failSave=true;await sku().click();await page.getByText('测试保存失败',{exact:true}).waitFor()
  assert.equal(await sku().isChecked(),true,'a failed save cannot silently turn the switch off')
  await sku().click();await checked(false)
  assert.equal(settings.auto_restyle_sku,false)
  for(const width of [320,768,1024,1440]){
    await page.setViewportSize({width,height:1000})
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth+1),false,`no overflow at ${width}px`)
    await page.screenshot({path:`${output}/settings-${width}.png`,fullPage:true})
  }
  await page.setViewportSize({width:320,height:800});await sku().click();await dialog.waitFor()
  const box=await dialog.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=321)
  await page.screenshot({path:`${output}/confirmation-mobile.png`})
  await page.keyboard.press('Escape')
  const beforeReadonly=writes.length
  await page.goto(`${url}?readonly=1`);await sku().waitFor();assert.equal(await sku().isDisabled(),true)
  assert.equal(writes.length,beforeReadonly)
  settings={...settings,auto_replace:false};await page.goto(url);await sku().waitFor();assert.equal(await sku().isDisabled(),true)
  await page.getByText('请先开启 AI 图片自动处理；总开关关闭时不创建新的 SKU 微调任务。').waitFor()
  settings={...settings,auto_replace:true};generation=false;await page.reload();await sku().waitFor();assert.equal(await sku().isDisabled(),true)
  failRead=true;await page.reload();await page.getByText('测试读取失败',{exact:true}).waitFor()
  assert.deepEqual(errors,[])
  console.log(JSON.stringify({defaultOff:'ok',consent:'ok',keyboard:'ok',persistence:'ok',saveError:'ok',permissions:'ok',serviceUnavailable:'ok',masterSwitch:'ok',responsive:'320/768/1024/1440',consoleErrors:0,livePlatformWrites:0,screenshots:output}))
} finally {
  await browser?.close()
  await Promise.all(paths.map(path=>rm(path,{force:true})))
}
