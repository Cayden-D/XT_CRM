import PDFDocument from 'pdfkit'
import ExcelJS from 'exceljs'
import { fileURLToPath } from 'node:url'
import type { Quotation } from '../../shared/catalog-quotation.js'

const font=fileURLToPath(new URL('../assets/fonts/NotoSansSC.ttf',import.meta.url))
const single=(v:string)=>v.replace(/\s+/g,' ').trim()
const contacts=(q:Quotation)=>[q.header.contactName&&`联系人：${q.header.contactName}`,q.header.phone&&`电话：${q.header.phone}`,q.header.email&&`邮箱：${q.header.email}`,q.header.address&&`地址：${q.header.address}`,q.header.website].filter(Boolean).map(v=>single(String(v))).join('   ')
const columns=[{label:'产品 / 货号',width:164},{label:'SKU / 规格',width:134},{label:'数量',width:55},{label:'单价',width:76},{label:'金额',width:82}]
export async function renderQuotationPdf(q:Quotation):Promise<Buffer>{
  const doc=new PDFDocument({size:'A4',margin:42,bufferPages:true,info:{Title:`报价单 ${q.number}`,Author:q.header.companyName}})
  const chunks:Buffer[]=[],result=new Promise<Buffer>((resolve,reject)=>{doc.on('data',b=>chunks.push(b));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject)})
  doc.registerFont('Chinese',font).font('Chinese')
  const left=42,right=553,bottom=775
  let y=42
  const text=(s:string,x:number,top:number,width:number,size=9,align:'left'|'right'='left')=>{doc.fontSize(size).fillColor('#243448').text(s,x,top,{width,align,lineGap:3})}
  function header(continued=false){
    if(q.header.logoContent)doc.image(Buffer.from(q.header.logoContent,'base64'),left,y,{fit:[105,42],valign:'center'})
    const x=q.header.logoContent?160:left,w=right-x
    doc.fontSize(16);const height=doc.heightOfString(single(q.header.companyName),{width:w,lineGap:3})
    text(single(q.header.companyName),x,y,w,16);y+=Math.max(42,height)+8
    if(!continued&&contacts(q)){doc.fontSize(8);const h=doc.heightOfString(contacts(q),{width:511,lineGap:3});text(contacts(q),left,y,511,8);y+=h+12}
    doc.moveTo(left,y).lineTo(right,y).strokeColor('#49647b').stroke();y+=12
  }
  function newPage(){doc.addPage();y=42;header(true);text(`报价单 ${single(q.number)}（续）`,left,y,511,9);y+=24}
  function tableHeader(){doc.rect(left,y,511,25).fill('#edf2f7');let x=left;for(const c of columns){text(c.label,x+6,y+6,c.width-12,9);x+=c.width}y+=25}
  header();text('报价单 / QUOTATION',left,y,511,18);y+=34
  for(const line of [`编号：${q.number}    日期：${q.date}`,`客户：${single(q.customer)||'—'}${q.customerContact?`    联系方式：${q.customerContact}`:''}`,`币种：${q.currency}${q.validUntil?`    有效期至：${q.validUntil}`:''}`]){
    doc.fontSize(9);const h=doc.heightOfString(line,{width:511,lineGap:3});if(y+h+7>bottom)newPage();text(line,left,y,511);y+=h+7
  }
  y+=8;if(y+50>bottom)newPage();tableHeader()
  const lineHeight=16
  function wrap(value:string,width:number){
    const lines:string[]=[]
    for(const paragraph of value.split('\n')){
      let line=''
      for(const char of paragraph){doc.fontSize(9);if(line&&doc.widthOfString(line+char)>width){lines.push(line);line=char}else line+=char}
      lines.push(line)
    }
    return lines
  }
  for(const [i,l] of q.lines.entries()){
    const values=[`${l.name}\n${l.sku}`,l.specification,`${l.quantity} ${l.unit}`,l.unitPrice,l.amount]
    const cells=values.map((v,n)=>wrap(v,columns[n].width-12)),count=Math.max(...cells.map(c=>c.length))
    let offset=0
    if(y+Math.max(42,count*lineHeight+16)>bottom&&count*lineHeight+16<400){newPage();tableHeader()}
    while(offset<count){
      if(y+42>bottom){newPage();tableHeader()}
      const take=Math.min(count-offset,Math.max(1,Math.floor((bottom-y-16)/lineHeight))),height=Math.max(42,take*lineHeight+16)
      if(i%2===1)doc.rect(left,y,511,height).fill('#f7f9fb')
      let x=left
      cells.forEach((cell,n)=>{cell.slice(offset,offset+take).forEach((v,j)=>text(v,x+6,y+8+j*lineHeight,columns[n].width-12,9,n>=2?'right':'left'));x+=columns[n].width})
      y+=height;doc.moveTo(left,y).lineTo(right,y).strokeColor('#e2e8f0').stroke();offset+=take
    }
  }
  if(y+55>bottom)newPage();y+=15;text(`合计  ${q.currency} ${q.total}`,left,y,511,14,'right');y+=40
  for(const [label,value] of [['付款条件',q.paymentTerms],['交付条件',q.deliveryTerms],['备注',q.notes]]){
    if(!value)continue
    // Wrap long terms into individually measured lines so multi-page notes never clip.
    const paragraphs=`${label}：${value}`.split('\n')
    for(const paragraph of paragraphs){
      let line=''
      for(const char of paragraph){doc.fontSize(9);if(doc.widthOfString(line+char)>505){if(y+18>bottom)newPage();text(line,left,y,511);y+=18;line=char}else line+=char}
      if(y+18>bottom)newPage();text(line||' ',left,y,511);y+=18
    }
    y+=8
  }
  const range=doc.bufferedPageRange()
  for(let i=0;i<range.count;i++){doc.switchToPage(i);doc.page.margins.bottom=0;doc.fontSize(8).fillColor('#708294').text(`${i+1} / ${range.count}`,left,805,{width:511,align:'right',lineBreak:false})}
  doc.end();return result
}
export async function renderQuotationExcel(q:Quotation):Promise<Buffer>{
  const book=new ExcelJS.Workbook();book.creator=q.header.companyName;book.created=new Date();book.calcProperties.fullCalcOnLoad=true
  const sheet=book.addWorksheet('报价单',{pageSetup:{paperSize:9,orientation:'portrait',fitToPage:true,fitToWidth:1,fitToHeight:0,margins:{left:.3,right:.3,top:.4,bottom:.4,header:.15,footer:.15}},views:[{state:'frozen',ySplit:9}]})
  sheet.columns=[{width:30},{width:22},{width:12},{width:10},{width:16},{width:18}]
  const merge=(row:number,start:number,end:number,value:string)=>{sheet.mergeCells(row,start,row,end);sheet.getCell(row,start).value=value}
  merge(1,q.header.logoContent?2:1,6,single(q.header.companyName));sheet.getRow(1).height=Math.max(50,Math.ceil(single(q.header.companyName).length/22)*26);sheet.getCell(1,q.header.logoContent?2:1).font={name:'Microsoft YaHei',size:18,bold:true,color:{argb:'FF243448'}}
  if(q.header.logoContent){const id=book.addImage({base64:q.header.logoContent,extension:'png'});const meta=await (await import('sharp')).default(Buffer.from(q.header.logoContent,'base64')).metadata();const scale=Math.min(160/(meta.width||160),55/(meta.height||55));sheet.addImage(id,{tl:{col:0,row:0},ext:{width:(meta.width||160)*scale,height:(meta.height||55)*scale}})}
  merge(2,1,6,contacts(q));sheet.getRow(2).height=Math.max(32,Math.ceil(contacts(q).length/55)*17)
  merge(3,1,6,'报价单 / QUOTATION');sheet.getRow(3).height=32;sheet.getCell('A3').font={name:'Microsoft YaHei',size:16,bold:true}
  merge(4,1,6,`编号：${single(q.number)}`);sheet.getRow(4).height=32;merge(5,1,6,`日期：${q.date}    ${q.validUntil?`有效期至：${q.validUntil}    `:''}币种：${q.currency}`)
  merge(6,1,6,`客户：${single(q.customer)||'—'}`);merge(7,1,6,`联系方式：${single(q.customerContact)||'—'}`);sheet.getRow(6).height=Math.max(24,Math.ceil(q.customer.length/65)*16);sheet.getRow(7).height=Math.max(24,Math.ceil(q.customerContact.length/65)*16)
  const titles=sheet.getRow(9);titles.values=['产品 / 货号','SKU / 规格','数量','单位',`单价 (${q.currency})`,`金额 (${q.currency})`];titles.height=28
  titles.eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFE9EFF5'}};c.font={name:'Microsoft YaHei',bold:true,color:{argb:'FF243448'}}})
  let end=10
  // Long specifications use continuation rows rather than Excel's limited row height.
  const parts=(value:string,max=120)=>{const chunks:string[]=[];let current='';let breaks=0;for(const c of value){if(current.length>=max||breaks>=8){chunks.push(current);current='';breaks=0}current+=c;if(c==='\n')breaks++}chunks.push(current);return chunks}
  q.lines.forEach((l,i)=>{
    const names=parts(`${l.name}\n${l.sku}`),specs=parts(l.specification),count=Math.max(names.length,specs.length)
    for(let n=0;n<count;n++){
      const row=sheet.getRow(end++),name=names[n]??'',spec=specs[n]??''
      row.values=[name,spec,n===0?Number(l.quantity):null,n===0?l.unit:'',n===0?Number(l.unitPrice):null,n===0?Number(l.amount):null]
      if(n===0)row.getCell(6).value={formula:`ROUND(C${row.number}*E${row.number},2)`,result:Number(l.amount)}
      row.height=Math.min(400,Math.max(42,Math.ceil(l.unit.length/5)*17+12,(Math.ceil(name.length/14)+name.split('\n').length)*17+12,(Math.ceil(spec.length/10)+spec.split('\n').length)*17+12))
      row.getCell(3).numFmt='0.####';row.getCell(5).numFmt='#,##0.00##';row.getCell(6).numFmt='#,##0.00'
      if(i%2===1)row.eachCell(c=>{c.fill={type:'pattern',pattern:'solid',fgColor:{argb:'FFF7F9FB'}}})
    }
  })
  merge(end,1,5,`合计 (${q.currency})`);sheet.getCell(end,6).value={formula:`SUM(F10:F${end-1})`,result:Number(q.total)};sheet.getCell(end,6).numFmt='#,##0.00';sheet.getRow(end).height=30;sheet.getRow(end).font={name:'Microsoft YaHei',bold:true,size:12}
  for(const [label,value] of [['付款条件',q.paymentTerms],['交付条件',q.deliveryTerms],['备注',q.notes]])if(value){
    for(const [i,part] of parts(value,500).entries()){end++;merge(end,1,6,`${label}${i?'（续）':''}：${part}`);sheet.getRow(end).height=Math.max(30,(Math.ceil(part.length/50)+part.split('\n').length)*17)}
  }
  sheet.eachRow(row=>row.eachCell(c=>{c.font={name:'Microsoft YaHei',size:10,...c.font};c.alignment={vertical:'middle',wrapText:true,...(Number(c.col)>=3&&Number(c.row)>=10?{horizontal:'right' as const}:{})}}))
  sheet.pageSetup.printTitlesRow='1:9';sheet.pageSetup.printArea=`A1:F${end}`;sheet.headerFooter.oddFooter='第 &P 页 / 共 &N 页'
  return Buffer.from(await book.xlsx.writeBuffer())
}
