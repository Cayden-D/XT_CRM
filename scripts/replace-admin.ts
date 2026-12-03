import { parseArgs } from 'node:util'
import { z } from 'zod'
import { db } from '../server/db.js'
import { config } from '../server/config.js'
import { ADMIN_ROLE_MODE } from '../server/auth.js'
import { adminCandidates, handoverRoles, HandoverError, replaceAdministrator } from '../server/admin-handover.js'
import { terminalPrompts } from './terminal-prompts.js'

let prompts:ReturnType<typeof terminalPrompts>|undefined
try{
  const {values}=parseArgs({options:{from:{type:'string'},'admin-workspace':{type:'string',default:'system-administration'},help:{type:'boolean'}}})
  if(values.help){
    console.log('用法：npm run replace-admin -- --from "义乌市拓洋" [--admin-workspace system-administration]\n交互输入新管理员邮箱和密码；原账号只降权，保留登录、业务及1688店铺连接。')
  }else{
    prompts=terminalPrompts()
    const health=await fetch(`http://127.0.0.1:${config.API_PORT}/api/health`,{signal:AbortSignal.timeout(5000)}).then(r=>r.ok?r.json():null).catch(()=>null)
    if(health?.adminRoleMode!==ADMIN_ROLE_MODE||health?.database!==config.DB_NAME)throw new HandoverError('SERVER_NOT_READY','正在运行的 API 不支持管理员实时降权，或数据库配置不同。请先部署并重启配套版本；当前未修改任何账号。')
    const keyword=values.from?.trim().toLowerCase(),all=await adminCandidates()
    const candidates=keyword?all.filter(u=>[u.id,u.email,u.display_name,u.tenant_name,u.tenant_slug,...u.shops].some(v=>v.toLowerCase().includes(keyword))):all
    if(!candidates.length)throw new HandoverError('OLD_ADMIN_NOT_FOUND','未找到符合条件的原管理员。请用 --from 填写原登录邮箱、账号 ID 或工作区店铺名。')
    console.log(`数据库：${config.DB_HOST}:${config.DB_PORT}/${config.DB_NAME}\n选择原管理员（店铺名仅帮助识别工作区，不代表与该登录账号绑定）：`)
    candidates.forEach((u,i)=>console.log(`${i+1}. ${u.display_name} <${u.email}>\n   工作区：${u.tenant_name} (${u.tenant_slug})；状态：${u.status}；角色：${u.roles.map(r=>r.name).join('、')}${u.is_platform_admin?'；系统管理员':''}\n   账号 ID：${u.id}；工作区店铺：${u.shops.join('、')||'无'}`))
    const chosen=Number((await prompts.ask('请输入原管理员序号（不填则取消）：')).trim())
    if(!Number.isInteger(chosen)||chosen<1||chosen>candidates.length)throw new HandoverError('CANCELLED','已取消，未修改任何账号。')
    const old=candidates[chosen-1],roles=await handoverRoles(old.tenant_id)
    roles.forEach((r,i)=>console.log(`${i+1}. ${r.name} (${r.code})`))
    const roleIndex=Number((await prompts.ask('原账号降权后的业务角色序号（默认 1）：')).trim()||'1')
    if(!Number.isInteger(roleIndex)||roleIndex<1||roleIndex>roles.length)throw new HandoverError('ROLE_INVALID','业务角色序号不正确，未修改任何账号。')
    const email=(await prompts.ask('新系统管理员登录邮箱（须为未使用的新邮箱）：')).trim().toLowerCase()
    if(!z.string().email().max(255).safeParse(email).success)throw new HandoverError('EMAIL_INVALID','当前系统使用邮箱登录，请填写有效邮箱。')
    const name=(await prompts.ask('新管理员显示名称（默认 系统管理员）：')).trim()||'系统管理员'
    let password=await prompts.ask('新密码（至少12位，含字母和数字；输入不回显）：',true)
    let confirmation=await prompts.ask('再次输入新密码：',true)
    if(password!==confirmation)throw new HandoverError('PASSWORD_MISMATCH','两次密码不一致，未修改任何账号。')
    confirmation=''
    console.log(`\n交接预览：\n原账号：${old.display_name} <${old.email}>\n原工作区：${old.tenant_name} (${old.tenant_slug})\n原角色：${old.roles.map(r=>r.name).join('、')} → ${roles[roleIndex-1].name}\n新系统管理员：${name} <${email}>\n独立管理工作区：${values['admin-workspace']}；可管理全部工作区\n原账号的邮箱、密码、状态、登录会话、业务和店铺连接保留；只更换角色并取消其全局管理标记。\n其他管理员不变；团队积分余额不变，原账号降权后按普通团队规则计费。`)
    if((await prompts.ask('输入“更换管理员”确认，其余输入取消：')).trim()!=='更换管理员')throw new HandoverError('CANCELLED','已取消，未修改任何账号。')
    const result=await replaceAdministrator({oldUserId:old.id,expectedVersion:old.version,expectedRoleIds:old.roles.map(r=>r.id),email,name,password,businessRole:roles[roleIndex-1].code,adminWorkspaceSlug:values['admin-workspace']})
    password=''
    console.log(`管理员交接完成。\n新管理员邮箱：${result.email}\n新管理员账号 ID：${result.newUserId}\n原账号 ID：${result.oldUserId}；业务角色：${result.businessRole}\n新账号用系统邮箱和密码登录，无需1688授权。原账号状态和登录信息未改变，刷新页面后同步降权菜单。`)
  }
}catch(error){
  if(error instanceof HandoverError)console.error(`${error.code}：${error.message}`)
  else if(error instanceof Error&&error.name==='AbortError')console.error('已取消，未执行管理员交接。')
  else console.error('管理员交接未完成。请检查终端、数据库连接/迁移、邮箱唯一性；不要发送密码或数据库密钥。')
  process.exitCode=1
}finally{prompts?.close();await db.end()}
