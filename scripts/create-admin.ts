import { z } from 'zod'
import { db } from '../server/db.js'
import { saveAdminAccount } from '../server/admin-account.js'

try {
  const input=z.object({
    CRM_ADMIN_EMAIL:z.string().trim().email().max(255).default('admin@local.crm'),
    CRM_ADMIN_PASSWORD:z.string().min(12).max(72).refine(v=>/[A-Za-z]/.test(v)&&/\d/.test(v),'密码需包含字母和数字'),
    CRM_ADMIN_NAME:z.string().trim().min(1).max(80).default('系统管理员'),
    CRM_TENANT_SLUG:z.string().min(1).max(80).default('default'),
    CRM_ADMIN_USER_ID:z.string().uuid().optional(),
    CRM_PLATFORM_ADMIN:z.enum(['true','false']).optional(),
  }).parse(process.env)
  const user=await saveAdminAccount({email:input.CRM_ADMIN_EMAIL.toLowerCase(),password:input.CRM_ADMIN_PASSWORD,name:input.CRM_ADMIN_NAME,tenantSlug:input.CRM_TENANT_SLUG,userId:input.CRM_ADMIN_USER_ID,platformAdmin:input.CRM_PLATFORM_ADMIN===undefined?undefined:input.CRM_PLATFORM_ADMIN==='true'})
  console.log(JSON.stringify({id:user.id,email:user.email,name:user.display_name,scope:user.is_platform_admin?'全部工作区':'所属工作区'}))
} catch(error) {
  // Zod's complete diagnostic can contain the input; report field paths only, never passwords or SQL parameters.
  console.error(error instanceof z.ZodError?`账号配置不正确：${error.issues.map(i=>i.path.join('.')).join('、')}`:'管理员更新失败，请检查工作区、账号 ID、邮箱唯一性及数据库迁移。')
  process.exitCode=1
} finally {await db.end()}
