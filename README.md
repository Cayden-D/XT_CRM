# 销途 AI CRM

面向 1688 店铺的 AI 经营系统：商品采集与上架、客服绩效、线上客户经营。早期产品范围见 [PRD.md](./PRD.md)。

## 已实现

- 经营看板（默认首页）：成交、退款、接待、转化、首次响应及趋势，待处理事项直达，客服表现、客户结构与商品上架进度
- 客户经营：1688 线上客户档案、分层筛选、跟进与复购、附件、导出
- 客户（线下客户）：国内省市区地址、统一社会信用代码、联系人和客户 360，可与线上客户关联
- 产品目录：默认产品总览，系统本地产品与已同步的平台商品统一展示；直接保存图片、属性、SKU、尺寸箱规、成本/售价/税费，按单件核算预估利润及利润率；支持现货/OEM/ODM/同行产品类型、自定义分类、公司搜索和卡片/紧凑视图。平台商品支持每日后台同步和库存操作，属性模板、导入导出和批量整理位于“资料维护”。
- 客服绩效：1688 绩效应用授权、客服对比、聊天分析、订单归属（9 种方案）、KPI 排行与工资
- 图片工作台：采集商品详情展示主图与详情图并检测他人水印/品牌 Logo；「图片编辑」做白底图、换背景（千问）和改尺寸；「电商套图」用 GPT-Image-2.5 生成白底、场景、细节、模特、卖点、规格 6 张主图；可开启 Agent 为被标记的主图自动生成替代图（不修改、不去除原图水印）
- 账户管理（仅超级管理员）：开设账号（默认“管理员”：全部业务功能但不能管理账号）、调整角色、停用、重置密码；停用/改密/改角色后该账号的登录立即失效
- 聊天与询盘：旺旺聊天记录、询盘分析（转化漏斗、每日 / 时段、各客服、买家关键词，可展开命中的会话并旺旺联系）、按买家旺旺名查找聊天与订单、一键旺旺联系买家（平台解密只在点击时进行，不展示也不保存昵称）
- 订单：店铺订单列表（状态分组、搜索、归属客服）与 1688 实时订单详情（商品、金额、物流、脱敏收货信息）；聊天记录与客户经营中的订单号也可直接打开详情
- 店铺连接：商品连接可确认连同本地发布记录一起删除；绩效应用仍保护跟进、附件及已锁定工资单，删除前须停用并核对影响
- JWT 登录、租户隔离、RBAC、审计日志和 PostgreSQL 迁移
- 1688 店铺连接、加密令牌、平台商品同步、采集审核转正式产品、发布草稿和库存确认工作台（真实平台写入尚待验收）

全局 AI 助手已接入阿里云百炼千问。2026-10-14 起下线了线索、商机、报价、销售作战台（演示数据）和订单履约占位页：真实租户中没有任何线索、商机或报价记录，1688 询盘与成交已由「客户经营」「客服绩效」覆盖。对应数据表保留未删除，代码备份在 `backups/2026-10-14-legacy-crm-modules.tar.gz`。

1688 接入范围、配置、测试命令及尚未开放的接口见 [1688 接入设计与验收](./docs/1688-integration-design.md#8-首批实现与验收2026-09-29)。

## 技术栈

- 前端：React、TypeScript、Vite
- 后端：Fastify、TypeScript、Zod
- 数据库：PostgreSQL

## 本地启动

```powershell
npm install
Copy-Item .env.example .env.local
./database/init-db.ps1 -HostName 127.0.0.1 -Port 5432 -AdminUser postgres -DatabaseName ai_crm
npm run create-admin
```

复制后先填写 `.env.local`，移除未使用的 1688 回调占位值，确保脚本参数与数据库配置一致。运行初始化脚本前设置 `CRM_DB_PASSWORD`，运行管理员脚本前设置 12–72 位、含字母和数字的 `CRM_ADMIN_PASSWORD`；需管理全部工作区时显式设置 `CRM_PLATFORM_ADMIN=true`（先应用迁移 079）。

分别启动前端和 API：

```powershell
npm run dev
npm run dev:api
```

前端默认地址为 `http://127.0.0.1:5173`，后端默认地址为 `http://127.0.0.1:3001`。

## 部署到服务器

以下以 Ubuntu 或 Debian 上的 **Nginx + systemd + PostgreSQL** 为例。Nginx 提供前端并转发同域的 `/api/`，API 仅监听本机 `127.0.0.1:3001`。示例目录是 `/opt/xiaotu-crm`，服务名是 `xiaotu-crm`。已有线上站点请沿用现有域名、数据库、令牌密钥和服务配置，将下文的路径与服务名替换为实际值。

### 1. 准备服务器与数据库

使用有 `sudo` 权限的普通部署账号，在同一个 Bash 会话执行以下命令。先安装 Node.js 22.12+（22.x）或 24.x（含 npm），并把实际域名解析到服务器。PostgreSQL 至少需要 15，客户端 `pg_dump` 的主版本应等于或高于服务器版本。以下软件包命令适用于默认仓库提供 PostgreSQL 15 或以上的系统。[Node.js 官方下载](https://nodejs.org/en/download) · [PostgreSQL 备份文档](https://www.postgresql.org/docs/current/app-pgdump.html)

```bash
sudo apt-get update
sudo apt-get install -y git nginx postgresql postgresql-client curl openssl ca-certificates
sudo systemctl enable --now postgresql
node --version
npm --version
psql --version
nginx -v

CRM_ROOT=/opt/xiaotu-crm
CRM_REPO='https://github.com/Cayden-D/XT_CRM.git'
sudo install -d -m 755 -o "$(id -un)" -g "$(id -gn)" "$CRM_ROOT"
install -d -m 755 "$CRM_ROOT/releases"
install -d -m 700 "$CRM_ROOT/shared" "$CRM_ROOT/shared/backups"
git clone "$CRM_REPO" "$CRM_ROOT/source"
```

仓库需要身份验证时，先为部署账号配置读取权限。使用 SSH 时，将 `CRM_REPO` 改为 `git@github.com:Cayden-D/XT_CRM.git`。

首次部署且本机还没有应用数据库时，创建独立数据库用户和数据库。`createuser` 会提示设置密码。新库使用 `ai_crm`，因为迁移 `001` 和 `008` 直接引用这个库名。已有数据库核对账号能连接维护库 `postgres`、能应用目标库迁移，以及实际库名对应的历史迁移均已应用。

```bash
sudo -u postgres psql -Atc 'SHOW server_version;'
sudo -u postgres createuser --pwprompt crm_app
sudo -u postgres createdb --owner=crm_app --encoding=UTF8 --template=template0 ai_crm
```

### 2. 保存生产配置

后端从工作目录读取 `.env.local`。把生产配置保存在共享目录，各发布目录通过链接读取。首次部署可用 `openssl rand -hex 32` 分别生成 JWT 签名密钥和 1688 令牌加密密钥。已有店铺授权应继续使用原令牌加密密钥，否则数据库中已保存的令牌无法解密。若从曾自动生成 `.1688-key.local` 的开发环境迁移，将该文件中的密钥填入生产配置的 `ALI1688_TOKEN_ENCRYPTION_KEY`。

```bash
if [ ! -f "$CRM_ROOT/shared/.env.local" ]; then
    install -m 600 /dev/null "$CRM_ROOT/shared/.env.local"
fi
"${EDITOR:-nano}" "$CRM_ROOT/shared/.env.local"
```

```dotenv
NODE_ENV=production
API_HOST=127.0.0.1
API_PORT=3001
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=ai_crm
DB_USER=crm_app
DB_PASSWORD='替换为数据库用户的密码'
JWT_SECRET='替换为独立的随机密钥'
CORS_ORIGIN=https://crm.example.com
ALI1688_TOKEN_ENCRYPTION_KEY=替换为64位十六进制密钥
```

`CORS_ORIGIN` 填真实前端来源，末尾无 `/`。按启用的功能补齐下列配置，启用前填写真实值，未启用的可选项留在文件之外。

| 功能 | 配置 |
| --- | --- |
| 1688 商品应用（仅 Token 授权） | `ALI1688_APP_KEY`、`ALI1688_APP_SECRET`；新授权无需 `ALI1688_REDIRECT_URI` |
| 1688 绩效应用（仅网页授权） | `ALI1688_PERFORMANCE_APP_KEY`、`ALI1688_PERFORMANCE_APP_SECRET`、`ALI1688_PERFORMANCE_REDIRECT_URI`，三项一起配置，使用独立应用 |
| 千问 | `DASHSCOPE_API_KEY`、`DASHSCOPE_BASE_URL`，可选 `QWEN_DEFAULT_MODEL` |
| 图片生成和私有存储 | `APIMART_API_KEY`、`OSS_REGION`、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID`、`OSS_ACCESS_KEY_SECRET`，详见下文图片配置 |

1688 回调地址应指向本 CRM 的前端页面，例如 `https://crm.example.com/oauth/1688` 和 `https://crm.example.com/oauth/1688-performance`。配置的来源和路径要与开放平台登记值完全一致。示例中的 Nginx 会把这些路径交给前端处理，前端再调用对应的授权完成 API。

### 3. 构建目标版本

首次部署和每次更新都构建到新的发布目录。`origin/main` 可换成已确认的发布标签或提交。`VITE_API_URL=''` 在**构建时**让前端使用同域 `/api/`，部署时仅修改后端环境变量不会更新前端地址。

```bash
set -euo pipefail
CRM_ROOT=/opt/xiaotu-crm
CRM_DOMAIN=crm.example.com  # 改成实际域名
git -C "$CRM_ROOT/source" fetch origin --tags
CRM_REV=$(git -C "$CRM_ROOT/source" rev-parse --verify 'origin/main^{commit}')
CRM_RELEASE="$CRM_ROOT/releases/$(date +%Y%m%d-%H%M%S)-${CRM_REV:0:12}"
mkdir "$CRM_RELEASE"
git -C "$CRM_ROOT/source" archive "$CRM_REV" | tar -x -C "$CRM_RELEASE"
cd "$CRM_RELEASE"
ln -s "$CRM_ROOT/shared/.env.local" .env.local
rm -rf -- dist dist-server  # 只清理刚解包的新发布目录中的旧构建产物
npm ci --include=dev
VITE_API_URL='' npm run build
npm run build:api
test -f dist/index.html
test -f dist-server/server/index.js
```

Nginx 的站点根目录指向 `current/dist`。API 以整个发布目录为工作目录，从这里读取 `.env.local`、采集脚本和插件文件。`npm run build:api` 同时复制后端用到的首图模板素材。

### 4. 应用数据库迁移

以下命令用在新发布目录。数据库参数必须与生产 `.env.local` 一致。脚本按编号运行 `database/migrations` 下未登记的文件，已应用的迁移以 `schema_migrations` 为准。已有正式流量时按后文「更新线上版本」先停 API 并备份，再执行本步。

```bash
cd "$CRM_RELEASE"
read -r -s -p '数据库密码: ' CRM_MIGRATION_PASSWORD
printf '\n'
CRM_DB_PASSWORD="$CRM_MIGRATION_PASSWORD" bash database/mac.sh 127.0.0.1 5432 crm_app ai_crm
unset CRM_MIGRATION_PASSWORD
psql -h 127.0.0.1 -U crm_app -d ai_crm \
  -c 'SELECT filename, applied_at FROM schema_migrations ORDER BY filename DESC LIMIT 5;'
```

首次部署需要建立管理员。该命令会重置所属工作区内同邮箱账号的密码并授予工作区超级管理员权限；示例中的 `CRM_PLATFORM_ADMIN=true` 另行授予全部工作区的系统管理权限，常规发布跳过账号初始化。

```bash
read -r -p '管理员邮箱: ' CRM_ADMIN_EMAIL_INPUT
read -r -s -p '管理员密码（至少 12 位）: ' CRM_ADMIN_PASSWORD_INPUT
printf '\n'
CRM_ADMIN_EMAIL="$CRM_ADMIN_EMAIL_INPUT" CRM_ADMIN_PASSWORD="$CRM_ADMIN_PASSWORD_INPUT" CRM_PLATFORM_ADMIN=true npm run create-admin
unset CRM_ADMIN_EMAIL_INPUT CRM_ADMIN_PASSWORD_INPUT
```

### 5. 首次启动 API 与 Nginx

把首次发布指向 `current` 并配置 systemd 服务。`command -v node` 应返回部署账号和 systemd 可执行的绝对路径。采集队列、图片处理、绩效同步和复盘 worker 随 API 启动。

```bash
ln -s "$CRM_RELEASE" "$CRM_ROOT/current"
CRM_NODE=$(command -v node)
sudo tee /etc/systemd/system/xiaotu-crm.service >/dev/null <<EOF
[Unit]
Description=Xiaotu CRM API
After=network.target

[Service]
User=$(id -un)
WorkingDirectory=$CRM_ROOT/current
ExecStart=$CRM_NODE $CRM_ROOT/current/dist-server/server/index.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=180

[Install]
WantedBy=multi-user.target
EOF
sudo systemctl daemon-reload
sudo systemctl enable --now xiaotu-crm
curl --fail-with-body --retry 5 --retry-connrefused http://127.0.0.1:3001/api/health
```

使用 Ubuntu 或 Debian 的 Nginx 站点目录配置反向代理。`proxy_pass` 这里结尾无 `/`，以保留 `/api/` 路径。上传请求的大小上限留足 Base64 编码空间，API 响应关闭缓冲以支持流式输出。[Nginx 反向代理文档](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_pass)

```bash
sudo tee /etc/nginx/sites-available/xiaotu-crm >/dev/null <<EOF
server {
    listen 80;
    server_name $CRM_DOMAIN;
    root $CRM_ROOT/current/dist;
    index index.html;
    client_max_body_size 16m;

    # 服务市场回跳可能附带一次性 code，避免 Nginx 记录完整查询串。
    location = /api/auth/1688/marketplace {
        access_log off;
        proxy_set_header Host \$host;
        proxy_pass http://127.0.0.1:3001;
    }

    location /api/ {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_read_timeout 180s;
        proxy_buffering off;
    }

    location /assets/ {
        try_files \$uri =404;
    }

    location / {
        try_files \$uri \$uri/ /index.html;
    }
}
EOF
sudo ln -s /etc/nginx/sites-available/xiaotu-crm /etc/nginx/sites-enabled/xiaotu-crm
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
# 首次配置证书时安装 Certbot 的 Nginx 插件
sudo apt-get install -y certbot python3-certbot-nginx
# DNS 已解析且 80/443 可访问时申请证书
sudo certbot --nginx -d "$CRM_DOMAIN" --redirect
curl --fail-with-body "https://$CRM_DOMAIN/api/health"
```

已有 HTTPS 站点可在现有 `server` 块里更新静态目录和代理。部署后确认健康接口返回 `status: "ok"`，再在浏览器验证登录、采集箱和店铺授权页。

1688 服务市场可使用 `https://CRM域名/api/auth/1688/marketplace` 作为进入工作台的地址。后台将请求跳转到 `CORS_ORIGIN` 对应的 CRM 首页。已登录用户继续使用当前会话，未登录用户使用 CRM 系统账号登录。此入口仅用于导航，平台传入的查询参数不会带入工作台，也不参与店铺授权。升级已有站点时，仍使用旧市场入口的站点可同步上面的精确代理配置，避免记录回跳参数。该修复无需数据库迁移，回归命令为 `npm run test:1688-marketplace-entry`。

### 6. 更新线上版本与回退

先完成第 3 步，在新目录把前后端构建好。再在维护窗口暂停接收上架任务，等正在向 1688 提交的任务结束，停服务并备份。以下示例数据库参数同样须按生产配置替换。

```bash
CRM_PREVIOUS=$(readlink -f "$CRM_ROOT/current")
CRM_BACKUP="$CRM_ROOT/shared/backups/ai_crm-$(date +%Y%m%d-%H%M%S).dump"
sudo systemctl stop xiaotu-crm
pg_dump -h 127.0.0.1 -U crm_app -d ai_crm -Fc -f "$CRM_BACKUP"
pg_restore --list "$CRM_BACKUP" >/dev/null
printf '上个发布目录 %s\n数据库备份 %s\n' "$CRM_PREVIOUS" "$CRM_BACKUP"
```

完成第 4 步迁移并核对最新记录后，切换发布目录并启动。迁移有报错时保留日志和备份，核对实际库结构后再处理。健康检查验证 API 和数据库连接，迁移记录验证数据库版本，两者都要检查。

```bash
ln -sfn "$CRM_RELEASE" "$CRM_ROOT/current.next"
mv -Tf -- "$CRM_ROOT/current.next" "$CRM_ROOT/current"
sudo systemctl start xiaotu-crm
curl --fail-with-body --retry 5 --retry-connrefused http://127.0.0.1:3001/api/health
curl --fail-with-body "https://$CRM_DOMAIN/api/health"
sudo journalctl -u xiaotu-crm -n 100 --no-pager
```

确认数据库与上一版兼容时，可用刚记录的发布目录回退代码。

```bash
test -f "$CRM_PREVIOUS/dist-server/server/index.js"
sudo systemctl stop xiaotu-crm
ln -sfn "$CRM_PREVIOUS" "$CRM_ROOT/current.next"
mv -Tf -- "$CRM_ROOT/current.next" "$CRM_ROOT/current"
sudo systemctl start xiaotu-crm
curl --fail-with-body --retry 5 --retry-connrefused http://127.0.0.1:3001/api/health
```

如果迁移与旧代码不兼容，先把部署前备份恢复到独立数据库并验证，再切换旧版本和数据库连接。备份时间点之后的写入需单独核对。数据库备份和生产 `.env.local` 分开安全保管，恢复旧店铺授权时需要对应的令牌加密密钥。

```bash
sudo -u postgres createdb --owner=crm_app --encoding=UTF8 --template=template0 ai_crm_recovery
pg_restore -h 127.0.0.1 -U crm_app -d ai_crm_recovery --exit-on-error --no-owner --no-privileges "$CRM_BACKUP"
psql -h 127.0.0.1 -U crm_app -d ai_crm_recovery \
  -c 'SELECT filename, applied_at FROM schema_migrations ORDER BY filename DESC LIMIT 5;'
```

常用排查命令：

```bash
sudo systemctl status xiaotu-crm --no-pager
sudo journalctl -u xiaotu-crm -f
sudo nginx -t
sudo tail -n 100 /var/log/nginx/error.log
# 修改生产 .env.local 后使配置生效
sudo systemctl restart xiaotu-crm
```

## 验证

```powershell
npm run build
npm run build:api
npm run test:api
npm run test:customers
npm run test:products
npm run test:product-collection
npm run test:ai
npm run test:ai-assistant
npm run test:catalog-pages
npm run test:1688-performance-keywords
npm run test:image-workshop
npm run test:users-admin
npm run test:chat-inquiry
npm run test:1688-categories
npm run test:order-list
```

## 应用授权方式

### 系统账号与跨工作区管理

**管理员交接：原账号只降权，另建独立管理员。** 配套脚本和实时角色校验已于 2026-12-03 随运行版 `71c9ffa99190` 上线，真实账号尚未交接。在服务器运行：

```bash
cd /opt/xiaotu-crm/current
bash scripts/replace-admin.sh --from "义乌市拓洋"
```

脚本会列出匹配的管理员及其登录邮箱、账号 ID、归属工作区和工作区店铺，必须手动选择原账号；店铺名只用于定位工作区，不会据此自动替换某个用户。随后选择原账号保留的业务角色、输入新管理员的**登录邮箱**（现有系统使用邮箱登录）、显示名称及两次新密码。密码输入不回显、不进入命令行参数或 readline 历史；出现交接预览后，只有输入“更换管理员”才执行。Ctrl-C、输入取消或任何检查失败时不会完成交接；无需发送密码到聊天。

新管理员为新的账号 ID，默认位于独立的 `system-administration` 工作区，可通过系统邮箱和密码登录并管理全部工作区，不依赖 1688 账号。默认工作区标识已被普通业务工作区占用或系统管理工作区已绑定店铺时会拒绝操作，保留原配置；可用 `--admin-workspace 新标识` 指定另一个未使用的标识。新邮箱必须未被任何现有系统账号占用，避免误改旧账号。

原管理员的邮箱、密码、账号 ID、状态、登录会话、工作区、业务数据、积分余额和店铺连接均保留，只替换为确认过的业务角色并取消全局管理标记。默认“业务操作员”保留原工作区的业务功能，移除账号/团队管理与跨工作区权限；降权后按普通团队的模型与积分规则处理，不再享有管理员的免积分特权，脚本不转移或补发积分。其他管理员不变。旧管理令牌逐请求读取最新角色，交接提交后便失去管理权限，原账号不必更换密码或退出登录；刷新页面即可同步菜单。

脚本在一个事务中建立独立管理员、降权原账号并写入脱敏审计；提交失败全部回滚，账号版本/角色发生并发修改时要求重新选择。开始前会检查本机运行中的 `/api/health` 是否支持 `live-admin-roles-v1`，以防只复制脚本而未更新 API 导致旧令牌残留权限。生产脚本优先运行已编译的 JS，开发环境也可运行 `npm run replace-admin -- --from "义乌市拓洋"`；无新增数据库迁移，需已应用 079。

交接验证：独立测试库运行 `npm run test:admin-handover`，覆盖原密码/旧会话保留、旧 JWT 即时降权、业务及凭据不变、独立新账号登录/跨区、失败回滚、冲突和审计；该测试还通过伪终端完整执行交互脚本。`python3 scripts/test-terminal-prompts.py` 验证隐藏输入、禁止密码历史回显及取消恢复终端。

系统登录使用独立的邮箱和密码，不要求绑定或授权 1688 账号。登录时不填写工作区标识，会优先查找该邮箱的系统管理员账号；普通账号仍登录 `default`，其他工作区的普通账号可展开“指定工作区”填写标识。同邮箱的普通账号与系统账号并存时，显式指定工作区可选择对应的普通账号。

先部署迁移 `079_platform_administrators.sql` 和前后端，再通过服务器命令显式启用系统管理员；迁移不会自动提升已有管理员。系统管理员的登录邮箱在所有系统管理员之间唯一，工作区 `super_admin` / `admin` 角色及 `*` 权限本身不会授予跨工作区能力。无需配置 `ALI1688_APP_KEY` 或 Token 才能创建、修改及登录系统账号。

在项目发布目录中使用以下 Bash 命令更新现有管理员的名称、密码并启用跨工作区权限。填写该账号原来的邮箱与归属工作区标识可保留原 ID；数据库配置从 `.env.local` 读取。

```bash
read -r -p '管理员邮箱: ' CRM_ADMIN_EMAIL_INPUT
read -r -p '账号归属工作区标识（如 default）: ' CRM_ADMIN_WORKSPACE_INPUT
read -r -p '管理员显示名称: ' CRM_ADMIN_NAME_INPUT
read -r -s -p '新密码（12–72 位，含字母和数字）: ' CRM_ADMIN_PASSWORD_INPUT
printf '\n'
CRM_ADMIN_EMAIL="$CRM_ADMIN_EMAIL_INPUT" CRM_ADMIN_PASSWORD="$CRM_ADMIN_PASSWORD_INPUT" \
CRM_ADMIN_NAME="$CRM_ADMIN_NAME_INPUT" CRM_TENANT_SLUG="$CRM_ADMIN_WORKSPACE_INPUT" \
CRM_PLATFORM_ADMIN=true npm run create-admin
unset CRM_ADMIN_EMAIL_INPUT CRM_ADMIN_WORKSPACE_INPUT CRM_ADMIN_NAME_INPUT CRM_ADMIN_PASSWORD_INPUT
```

如需修改登录邮箱，同一命令额外设置 `CRM_ADMIN_USER_ID` 为原账号 UUID，并将 `CRM_ADMIN_EMAIL` 填为新邮箱；脚本按 ID 修改原记录，保持工作区、账号 ID 和已有业务关联，不会另建账号或移动数据。未提供 ID 时按“工作区＋邮箱”新增/更新账号；未设置 `CRM_PLATFORM_ADMIN` 会保留已有标记（新账号默认关闭），显式设为 `false` 可撤销全局管理能力。名称、密码、角色和标记在同一事务中保存并记录脱敏审计，修改后应重新登录；命令输出 ID、邮箱、名称和管理范围，不输出密码。

系统管理员登录后，侧栏显示全部工作区，选择并点击“切换工作区”可查看及管理该工作区的业务数据和账号；账号自身仍保留原来的归属工作区。每次请求都验证数据库中的系统管理员标记，普通账号伪造工作区参数会被拒绝；切换后重新加载页面以清除旧工作区编辑器、店铺选择和 AI 会话状态。当前工作区只保存在当前浏览器标签页，会随退出登录清除；普通 JSON 请求、导出和 AI 流式请求使用相同工作区范围，写入与审计保留真实操作者。跨工作区操作沿用系统管理员自己的模型设置与免积分规则，不扣所选工作区团队的积分。

登录密码可在账号归属工作区的“设置 → 账号权限”中找到自己的账号后重置；邮箱和系统管理员标记通过上述服务器命令维护，工作区管理员不能给自己授予全局权限或修改其他系统管理员。1688 授权仍独立属于各工作区：系统管理员切换工作区不会移动店铺、转移 Token 或绕过店铺账号归属保护。采集器连接在批准时固定所属工作区，浏览器之后切换不会改变其归属；跨区采集密钥及尚未执行的上架任务也会核实系统管理员当前状态，撤销全局能力后不能继续处理其他工作区。

验证：在独立测试库应用迁移后运行 `npm run test:platform-admin`、`npm run test:users-admin`、`npm run test:team-credits`、`npm run test:1688-queue` 和 `npm run test:collector-connect`，采集器及发布网关均为模拟。启动 Vite 后设置 `PLAYWRIGHT_MODULE`，运行 `node scripts/verify-platform-admin-ui.mjs`，覆盖无 1688 登录、工作区读取/切换失败重试、重新加载、JSON/导出/流式请求范围、退出清理和 320/768/1024/1440 布局。

### 1688 店铺连接

商品应用直接保存平台已授权的持久 accessToken。在“设置 → 店铺授权”的商品应用区域点击“添加店铺”，粘贴 **1688 开放平台 → 当前商品应用 → 多用户授权 → 已确认用户 → 已授权token**，可选填写店铺名称后保存。保存期间只做本地格式校验、加密与数据库写入，不调用账号接口、不请求平台重新授权、不换取或刷新 OAuth 令牌。后续商品 API 请求由服务器签名并直接携带该 `access_token`。本地官方文档副本见 [API 授权](docs/api授权.html)、[API 调用](docs/api调用.html)、[签名规则](docs/签名规则.html)。

已有店铺应从原连接的“更新 Token”替换凭据，保留连接 ID、原有账号资料和所有业务关联；请填写此店铺的 Token。未配置工作区店铺归属保护的旧部署仍可直接保存未知账号身份的 Token，`ali_id` 保存为 NULL，不从商品、图片或名称猜测账号身份，因此依赖同卖家账号 ID 的跨应用购买关联仍只匹配已知身份的店铺。同应用的相同 Token 通过服务端摘要去重，重复保存和并发重试保留原连接；已有跨租户凭据和跨租户连接禁止覆盖。Token 采用 AES-GCM 加密，明文及摘要不回传列表、不进入审计正文或浏览器存储，密码框关闭后清空；保存失败时凭据、名称与审计一起回滚。持久 Token 不虚构到期时间，不设置定时 OAuth 刷新；平台撤销后可在原连接替换。

启用工作区店铺归属保护的部署（已有 `tenants.ali1688_owner_id` / `tenant_1688_shops`）会从本地配置列出所属店铺。新增界面默认不选账号，已保存的账号会标记并禁止在新增入口重复选择；工作区有多个账号时，服务端也要求明确选择。不同账号可分别保存并同时存在；已有同应用/同账号连接时返回冲突提示，不会因更换名称或粘贴其他 Token 而覆盖。更新凭据必须从原记录的“更新 Token”提交明确的 connectionId，保留 ID 和业务关联。相同 Token 的幂等重试只读取原连接，不改名、不移动归属、不替换凭据；已停用记录或不同名称的重复保存会提示从原记录操作。没有这些工作区配置的部署继续支持未知账号身份的直接保存。该过程不调用平台账号接口，不改变或停用数据库已有的工作区保护规则。

“所属店铺”选择的是当前工作区内的账号归属，不会切换工作区。Token 决定 API 实际访问的平台账号，选择项决定系统内商品、任务及同卖家跨应用关联所用的账号；必须选择 Token 实际所属的店铺。可为列表中尚未保存的账号新增连接，店铺名称只是显示名称，不能据此建立另一个平台账号；同账号已有连接时请从原记录更新 Token。

列表外的新店铺：在 Token 保存窗口点击“手动添加新店铺”，填写该 Token 对应的 **1688 主账号数字 ID**、店铺名称（可选）和 Token 后保存，需要 `integration:manage` 权限。系统只在当前工作区新增连接，不创建或切换工作区，不调用平台重新授权或账号查询接口；账号 ID 为人工指定，系统不从 Token 猜测身份。已归属其他工作区的账号、已保存的其他 Token 或已有店铺连接不会被覆盖或转移。受限工作区的新账号归属、加密凭据和审计同事务提交，任一步失败全部回滚；并发新增同一账号只能保留一条。旧的非受限工作区保持原行为，新增已知账号不会让已有未知账号连接失效。

部署先按顺序执行待应用迁移（含 `083_manual_workspace_shop_registration.sql`）并更新前后端。083 仅在不存在时建立店铺归属登记表及查询索引，不修改既有归属触发器。工作区权限/跨区并发/保存失败回滚/原连接保留/旧部署兼容验证：独立库运行 `npm run test:console-token-workspace`，并运行原有 `test:console-token-authorization`、`test:platform-admin`；`scripts/verify-console-token-ui.mjs` 覆盖手动新增、切回选择、错误保留重试、保存后已绑定禁选及 320/768/1024/1440 布局。未调用真实平台或修改生产工作区。

商品连接行提供“改名”，无需重新填写 Token，只修改系统显示名称并记录审计；并发改名冲突时提示刷新。各状态均可打开“删除”检查影响，确认后先停用再删除系统连接和列出的本地同步数据，正式产品保留，平台商品和订单不受影响。已发布的本地记录会在影响清单中显示数量，确认后与连接、同步记录、草稿及关联任务一起删除；发布记录不可恢复，不会自动退款。执行中/结果待核对的草稿、队列、Agent 任务仍会阻止删除，需先等待或核对结果。调用日志、积分流水、正式产品、采集原始数据及共享图片文件保留，不删除或下架平台商品。删除接口以 `deletePublishedRecords: true` 表达一并删除发布记录的确认；旧客户端缺少确认时返回 `CONFIRM_PUBLISHED_DELETE`，不自动清理历史。删除连接不移除工作区的账号授权配置，也不撤销平台 Token；同账号仍可能出现在“添加店铺”列表。改名、停用、删除需要 `integration:manage` 权限。本次界面与操作调整无新增迁移，需发布前后端才会生效。

店铺记录验证：在独立测试库执行 `npm run test:connection-delete`，覆盖改名、版本冲突、凭据保留、租户/权限、执行任务保护、确认删除发布记录、产品/积分流水保留及审计；启动 Vite 后设置 `PLAYWRIGHT_MODULE`，运行 `node scripts/verify-shop-record-ui.mjs` 验证真实设置页祖先样式下的按钮宽度、弹窗标题、改名/停用并删除、只读及 320/768/1024/1440 布局。该脚本与其他界面脚本依次执行，避免临时页面触发 Vite 热更新干扰另一场景。

“测试连接”是单独的可选操作，只读取一条商品列表，支持没有商品的店铺，检查商品 API 是否可用，不调用 `alibaba.account.basic` 或作为保存的前置条件。签名、限流或接口权限错误不会自动把 Token 标记为失效；只有平台明确拒绝访问令牌才提示更新，旧 Token 的延迟失败不会影响已保存的新 Token。保存错误显示本地数据库/加密配置问题及诊断编号，升级时需执行全部待执行迁移（含 075、078）。

绩效应用仅支持网页授权。在绩效应用区域点击“授权绩效应用”，使用店铺主账号完成 1688 网页授权，返回系统后自动完成连接，再点击“验证”核实主账号和子账号。绩效应用保留独立的 AppKey、AppSecret、回调地址及 OAuth 自动刷新，不能复用商品 Token。旧客户端提交商品网页授权或绩效 Token 请求会收到停用提示且不调用平台；网页回跳仅提交绩效接口。商品历史 OAuth 连接通过原连接的“更新 Token”转换，历史绩效 Token 连接提供“重新网页授权”；历史商品 OAuth 后台刷新保持兼容，页面不提供手动刷新入口。

部署：执行 `database/migrations/078_store_console_tokens_directly.sql` 及其他待执行迁移，更新前后端并重启 API/worker。本次真实 Token 已在隔离测试库完成直接保存（HTTP 201、平台请求数 0）、加密读取、商品连接测试（HTTP 200）和商品列表读取（1,361 条）；测试数据已清理，未写业务库或调用平台写接口。模拟回归：`npm run test:console-token-authorization`、`npm run test:1688`、`npm run test:1688-performance`、`npm run test:customer-products`。界面验证：启动 Vite（默认端口 5178），设置 `PLAYWRIGHT_MODULE` 和可选 `CRM_UI_URL`，运行 `node scripts/verify-console-token-ui.mjs`，覆盖保存/更新、可选名称、错误重试、旧连接、绩效回跳隔离、键盘、只读权限及 320/768/1024/1440 布局。

保存故障排查：服务日志事件 `console_token_save_failed` 与弹窗诊断编号关联，返回失败步骤及经过过滤的 SQLSTATE/系统错误代码，调用记录保留同一错误码；不记录原始异常消息、SQL 参数、Token、密文或密钥。`42P10` 表示去重索引不完整，`42501` 表示数据库权限不足，`crm_1688_workspace_owner` / `23514` 表示当前工作区不允许该账号（包括未关联店铺而被归属规则拒绝），`encrypt` 步骤的 `EACCES`/`EROFS` 表示本地加密密钥文件访问失败；应使用既有加密密钥及正确权限，不能通过换密钥修复既有数据。回滚失败会保留原始诊断并丢弃该连接。工作区兼容回归：在显式指定的隔离测试库执行 `npm run test:console-token-workspace`，该测试安装生产 069/072 风格的触发器 fixture，不应运行在业务库。

### 店铺详情图追加模板

在“设置 → 自动上架 → 详情图追加模板”展开目标店铺，上传公司介绍、实力展示、定制需求等图片，调整名称、顺序和单图开关，勾选“启用追加”并保存。每个店铺独立配置；手动发布与采集自动上架在提交时将启用图片按顺序接在商品原详情后面，草稿可预览。失败重试会替换系统追加区块，不重复叠图；修改模板只影响后续发布，不修改其他店铺、产品原详情或已发布商品。

图片直接上传到对应店铺相册并复用，不参与 AI 生图和图片积分计费。支持静态 PNG/JPG/WebP，每张最大 8 MB，每店最多 20 张；长图保持比例，服务端压缩为平台支持的 JPEG。移除配置不删除相册原图或已发布详情。配置需要同时拥有 `integration:manage` 与 `integration:publish` 权限。原详情为外链时需先转换为图文详情，再追加模板。

部署需应用新增迁移 `081_shop_detail_append_templates.sql` 并更新前后端；未配置的店铺默认关闭。独立测试库运行 `npm run test:shop-detail-append`、`npm run test:1688-queue` 和 `npm run test:1688-queue-images`，覆盖店铺/工作区隔离、上传归属、排序、并发配置、重试去重及自动发布；启动 Vite 后设置 `PLAYWRIGHT_MODULE`，运行 `node scripts/verify-shop-detail-append-ui.mjs` 验证上传、开关、排序、删除、只读、失败重试与四档响应式布局。平台调用均为模拟，真实相册上传与生产部署待执行。

### 商品属性检查与 AI 补齐

新上架：每次运行 Agent（包括旧草稿重试）先按当前店铺、类目和发布场景重新读取 `alibaba.new.product.getSchema`，再进行属性映射和 AI 补齐。新必填项、选填项以及选项 ID/类型变化均纳入处理；相同文本的选项换 ID 时解析到当前合法 ID，价格、库存、图片和产品自定义属性保留，销售规格规则变化时要求重新核对 SKU 映射。支持当前文本/数值/单选/多选约束，类目较大时每批最多 16 项，避免响应截断漏掉后面的选填项；来源事实优先，无法证实的选填规格或资质保留未填原因。原有必填普通属性的估算回退维持兼容，并在任务报告标明推测、待人工核对；历史在售商品的建议扫描不使用该估算回退。

已有商品：在“产品目录 → 平台商品详情 → 平台属性检查与 AI 补齐”展开面板，选择对应发布场景，点击“扫描并生成建议”。系统用 `alibaba.product.get` 和带 `offerId` 的 `getSchema` 读取平台现值及当前编辑规则；声明支持级联的组件通过 `getSubSchema` 读取子规则。展示必填/选填建议、依据、置信度和仍缺资料，并读取 `com.alibaba.cbu.offer.quality.advice.query` 的星级建议；质量建议接口不可用时说明原因并继续基础规则检查。扫描只保存系统建议，不修改平台。支持已有平台商品，无需先建立 CRM 产品资料。

逐项勾选建议并确认后，服务端重新读取规则与现值，规则有变或属性已被人工填入时要求重新扫描。根据用户提供的《1688新版商品方案接口》中的类目属性增量示例，仅调用 `product.increment.editInfo`，请求体固定为 `{"formValues":{"catProp":{"属性name":"已确认的建议值"}}}`，不发送标题、详情、价格、库存等字段，也不全量重发商品。更新成功需通过平台回读确认；超时、响应不明或回读尚未生效时保留“待核对”，点击“核对平台更新结果”只读取结果，不重复写入。此类执行中/结果未知任务会阻止删除商品与店铺连接，避免丢失核对记录。扫描及确认需要同时拥有 `integration:manage` 和 `integration:publish` 权限，查看结果需要 `integration:read`。

部署：执行新增迁移 `082_listing_attribute_reviews.sql`，更新前后端并重启 API。增加 `ALI1688_APP_NAME`，必须与开放平台商品应用名称完全一致；确认更新前按文档初始化官方 JS SDK（`appKey`、`appName`、`spaType: 'hash'`），只将公开应用信息交给浏览器，Token 和 Secret 仍留在服务端。可选设置 `ATTRIBUTE_RULE_CHECKS_ENABLED=true` 启用后台每日只读复查已使用的店铺/类目/场景；默认关闭，每分钟最多查一个到期组合，单组合失败退避一小时，不自动生成 AI 建议或修改商品。规则哈希/差异和检查时间存储在 `integration_1688_category_rule_checks`，商品修改仍须逐项确认。

验证：独立测试库执行 `npm run test:1688-attribute-review`、`npm run test:1688-attribute-fill`、`npm run test:1688-agent`、`npm run test:1688-queue`、`npm run test:1688-queue-images`、`npm run test:1688` 和 `npm run test:connection-delete`。启动 Vite 后设置 `PLAYWRIGHT_MODULE`，运行 `node scripts/verify-attribute-review-ui.mjs`，检查逐项选择、SDK 加载失败重试、待核对、只读权限、键盘及 320/768/1024/1440 布局。网关/模型/SDK 均为模拟；真实平台编辑、平台异步生效及 SDK 正式应用配置仍待线上验收，未修改任何真实商品。

## 1688 商品采集

1. 登录 CRM，进入“1688 商品采集 → 配置采集器”。
2. 安装 Tampermonkey 脚本，生成并复制专用采集密钥。
3. 在 1688 商品详情页点击右下角商品采集器，填写 CRM API 地址与密钥。
4. 点击“采集此商品”即可保存完整商品；在列表页可启动本页或多页批量采集。

采集结果会按来源商品 ID 幂等更新，完整保留标题、主图、详情图、视频、卖家、源类目、商品属性、价格区间、SKU 维度、规格价格、库存和原始商品快照，作为后续 AI 清洗与官方接口发布的输入。重新生成采集密钥会立即吊销旧密钥。

采集后自动上架支持无 SKU 的真实单品：有明确人民币单价或完整阶梯报价时使用按数量报价，保留阶梯起订量，不虚构规格或库存。第一起订档的单价作为系统产品基础价；有真实 SKU 时仍逐项校验价格和库存。只有不明确的价格区间、定制加价项、缺失价格或未采全的规格组合会提示人工核对，平台必填项仍需满足。采集卡片可直接展示商品级报价；历史记录已有阶梯价但被旧规则拦截的，更新服务后可点击重试，无需为了补建默认 SKU 而重新采集。回归：独立库运行 `npm run test:1688-queue`。

采集器 2.4.1 默认连接生产地址 `https://laiben.tlh666.cn/api/product-collections`，油猴 `@connect` 和浏览器插件后台/Manifest 权限同步更新。已保存的旧 `xt.tlh666.cn` 默认地址会自动迁移，并清除该地址对应的页面登录态，避免把旧凭证带往新服务器；需要在新 CRM 重新点击授权连接。已有本地或自定义 API 地址保留，本地开发可使用 `http://127.0.0.1:3001/api/product-collections`。下载接口禁用缓存；更新浏览器插件时用新版文件替换原插件目录并重新加载扩展，再刷新已打开的 1688/Alibaba 页面（避免同时启用旧、新两个插件）。回归：`npm run test:collector-origin` 和独立测试库的 `npm run test:collector-connect`。

采集器 2.1.2 优先读取 `window.context.result.data.Root.fields.dataJson.tempModel.postCategoryId`，并与 `offerBaseInfo.catId` 核对后作为来源商品的发布子类目 ID；`topCategoryId` 只是顶级类目，不用于自动上品。明确 ID 缺失或冲突时仍会拦截自动发布；其它类目字段和面包屑链接仅作兜底。请在 Tampermonkey 更新本项目的 `scripts/1688-product-collector.user.js` 后重新采集缺类目的商品。若旧任务因类目缺失而被拦截，重新采集补齐 ID 后会自动重新入队（已生成正式产品或发布结果未知的任务不会自动重试）。本地提取回归：`npm run test:1688-collector-category`。

## 使用教程（动画）

`docs/tutorial/index.html` 是约 4 分 21 秒的动画教程（经营看板、商品采集、图片工坊、上架队列、产品目录、订单、客户经营、聊天与询盘、客服绩效、回复质量、关键词库、数据同步、账户管理、AI 助手），浏览器直接打开即可播放、拖动进度、按章节跳转（空格暂停，←/→ 快退快进）；示意界面中的店铺、客户与金额均为虚构数据。`docs/tutorial/销途CRM使用教程.mp4` 为渲染好的 1920×1080、30fps 视频（画面无字幕）；`销途CRM使用教程.srt` 是与画面同步的 78 条中文讲解字幕；`销途CRM使用教程-软字幕.mp4` 内嵌可开关的字幕轨（QuickTime/VLC/PotPlayer 等可显示）；`销途CRM使用教程-字幕版.mp4` 字幕直接烧录在画面上，适合上传到不读取外挂字幕的平台。讲解文案在 `index.html` 的 `NARRATION`（按场景的相对秒数），网页播放器同样显示字幕，可用“字幕”按钮开关。修改教程后重新渲染（需要本机 Chrome、`playwright-core` 和带 libx264 的 ffmpeg，例如 `npm i playwright-core ffmpeg-static` 装在任意目录）：

```bash
PLAYWRIGHT_MODULE=/path/to/node_modules/playwright-core/index.mjs FFMPEG=/path/to/ffmpeg node scripts/render-tutorial.mjs
```

加 `--stills 5000,20000 --dir 输出目录` 只导出指定毫秒的静帧用于检查；`--srt 文件.srt` 导出字幕；`--burn-subs --out 文件.mp4` 渲染烧录字幕版。软字幕版用 ffmpeg 封装：`ffmpeg -i 视频.mp4 -i 字幕.srt -map 0:v -map 1:s -c:v copy -c:s mov_text -metadata:s:s:0 language=chi 输出.mp4`。

## 系统产品目录

「产品目录 → 平台商品 → 同步设置」可以设置或关闭每日同步，默认北京时间 03:00，应用于当前工作区的所有已连接商品店铺。服务器在设定时间后的两小时内启动当日同步，首次读取全量，之后读取变动商品。已排队的任务即使跨过启动窗口也会继续。

「同步变动」和「全量同步」会按当前店铺筛选加入后台队列。离开页面后任务继续执行，回来可在同步设置查看各店铺进度、结果或停止任务。服务端逐页保存进度，重启可从已保存页码继续。同一家店铺同时只有一项任务，临时网关错误自动重试。停止、失败或同步期间平台列表变化时，已保存的商品可继续查看，下次增量同步会重新读取未完成的时间段。同步设置和控制需要 `integration:manage` 权限。

部署前应用迁移 `084_1688_listing_background_sync.sql`，再更新并重启 API 和前端。独立测试库回归命令为 `npm run test:1688-listing-sync`，1688 接口使用模拟。

部署前先按顺序应用现有迁移及 `database/migrations/074_product_library.sql`，再更新前后端。迁移增加产品类型、内部分类、单件成本与费用、SKU 成本覆盖值、版本号及上传图片索引；历史产品默认归入“本公司现货”，成本与费用保持未知，需人工补全。

- “产品目录 → 产品总览 → 添加产品”直接保存到系统，不会创建平台发布草稿或调用上架接口。主图最多 20 张、详情图最多 30 张，每个 SKU 可保存图片、销售属性、售价与库存；尺寸、重量、箱规和阶梯报价继续使用原有资料表。平台商品首次编辑会建立并关联本地资料，目录自动去重；在这里保存资料不会同步修改平台价格或库存。
- 类型为“本公司现货 / OEM 定制 / ODM 定制 / 同行产品 / 其他产品”，另外可自由填写内部分类（与平台行业类目独立）、生产商或参考公司及来源链接。支持按店铺、类型、分类、系统/已关联平台来源筛选，按名称/货号/公司搜索、排序、分页和卡片/紧凑展示。原平台同步、资料模板、属性 CSV 导入导出及批量删除入口仍保留。
- “全部店铺”包含未关联店铺的手动产品；选择具体店铺时，只显示该店铺仍在售的平台商品及已关联本地资料。同一产品跨店铺发布只展示一份，分类、类型计数、结果总数与分页同步筛选，零结果时仍可切换其他店铺或清除筛选。
- 产品总览中的平台记录仅显示已同步为 `published` 且删除状态正常的商品，过滤过期、下架、失效及非在售记录；已关联本地资料的商品在所有平台关联均非在售时也隐藏，避免退回“系统产品”重新出现。本地停用产品隐藏，未上架的手动产品/草稿保留；只影响展示，不删除资料。平台状态以最近同步结果为准，可在“平台商品”执行同步后刷新目录。此调整无需数据库迁移，更新前后端后生效。
- 金额按单件、与产品同币种记录，最多四位小数。税费是手动输入的金额，不自动套用税率。预估利润 = 售价 − 成本 − 税费 − 其他单件费用；利润率 = 预估利润 ÷ 售价。任一必需金额未知时不核算利润，售价为零时不计算利润率。SKU 成本、税费、其他费用留空时继承产品默认值；列表按实际 SKU 显示区间，部分 SKU 缺资料会提示“核算待完善”，亏损款以文字和颜色标识。
- 图片可填写 HTTPS 地址或本地上传 PNG/JPG/WebP（单张不超过 8MB）。本地上传使用现有 OSS 配置；数据库保存稳定图片引用，每次读取刷新私有预览地址，避免保存过期签名链接。原上架选品和 SKU 映射入口会转换为可用图片地址。
- 打开本地产品或平台商品详情，在「实拍图」上传 JPG、PNG 或 WebP（单张不超过 8 MB，每个目录商品最多添加 20 张），点击「设为主图」即可替换目录封面。可恢复默认主图或移除实拍图。已关联的平台商品与本地产品共享实拍图和目录封面。目录封面独立于发布草稿及 1688 商品图片。上传和设置需要 `product:update`，部署前应用迁移 `085_product_catalog_photos.sql`，复用现有 OSS 配置。
- 查看使用 `product:read` 或 `integration:read`，新建/编辑沿用 `product:create` / `product:update`。产品、SKU、属性、箱规和阶梯价在同一事务保存；版本冲突会保留编辑表单并提示重新打开，已关联平台的 SKU 不允许直接移除。

验证：`npm run test:product-library` 使用独立测试租户及模拟 OSS，覆盖本地保存、SKU/阶梯报价、核算、目录去重、并发冲突、权限和租户隔离。目录界面验证：启动 Vite（默认 `http://127.0.0.1:5178`），设置 `PLAYWRIGHT_MODULE` 为本地 Playwright 模块路径，可用 `CRM_UI_URL` 覆盖地址，再运行 `node scripts/verify-product-library-ui.mjs`；全部 API 为模拟，覆盖 320/768/1024/1440 宽度、只读权限、错误重试、图片上传及录入保存。

## 千问大模型

服务端通过阿里云百炼 OpenAI 兼容接口调用千问。将配置写入 `.env.local` 后重启 API：

```env
DASHSCOPE_API_KEY=YOUR_DASHSCOPE_API_KEY
DASHSCOPE_BASE_URL=https://YOUR_WORKSPACE_ID.cn-beijing.maas.aliyuncs.com/compatible-mode/v1
QWEN_DEFAULT_MODEL=qwen3.8-flash
QWEN_TIMEOUT_MS=60000
```

右侧「销途 AI」助手会按问题调用只读工具查询系统数据（经营概览、客户列表与资料、客服绩效、商品销量、回复质量与站外交易风险、关键词命中；有绩效管理权限时，客户资料还带客服最近发给该客户的话，已遮盖联系方式），只读本地已同步数据，不消耗 1688 调用额度；工具按当前用户权限提供。提问时会附带当前页面、店铺和正在查看的客户（客户资料弹窗内可直接“问 AI”）。AI 不直接改数据：要求它写跟进、加/移除标签（可批量、可新建标签）或改所属客服（指定客服或恢复自动分配）时会生成确认卡片，点击“确认执行”后才保存（仅提问人、24 小时内、一次，执行时再校验 `customer_ops:update`）。侧栏右上角“历史对话”可恢复或删除以前的对话。回答以流式（SSE，`POST /api/ai/chat/stream`）边生成边显示，查询数据时显示正在读取的内容；一般 5 秒左右开始出字，整段含多次查询约 20–30 秒。经 Nginx 反向代理时接口已返回 `X-Accel-Buffering: no` 关闭缓冲，无需额外配置。验证：`npm run test:ai-assistant`（模拟千问，无需管理员密码）。

将地址中的 `YOUR_WORKSPACE_ID` 替换为真实北京业务空间 ID；API Key 必须具有该空间及目标模型的访问权限。允许使用 `qwen3.8-flash`、`qwen3.7-flash`、`qwen3.7-plus` 和 `qwen3.6-plus`，默认选择 `qwen3.8-flash`。API Key 仅由后端读取，不会发送到浏览器。现有旧地域地址仍可用于其获批模型，不保证可访问新版模型。

「系统设置 → Agent 上品 → 公共发布模板」可配置计量单位、库存扣减设置、供货方式、网上订购、报价方式及公共件重尺，当前企业的全部店铺共用。先应用数据库迁移 `020_1688_publish_template.sql`。初始不预选交易条款；保存后新草稿自动补齐，已有草稿可点击“应用公共模板（仅补空值）”，或重新运行 Agent。已填值保留，平台未开放或禁用的选项不会强行套用。按规格报价仍需 SKU 单价和库存。件重尺模板按商品配置含包装重量（正整数 g）、可选长宽高（cm，最多一位小数，长 ≥ 宽 ≥ 高），体积自动计算。商品草稿可手动修改覆盖；已有任一件重尺数值或按 SKU 数据时保留整组，不与模板混合补齐。清空件重尺模板只影响后续带入，不删除商品已填值。模板保存需要集成管理及发布权限，并通过版本号避免覆盖他人修改。`npm run test:1688-template` 验证配置和草稿应用；清空模板不会删除草稿已有值。

「系统设置」提供每店铺的 Agent 上品模式，默认关闭。确认图片/商品使用权、资料发送至百炼及自动发布授权后，新建发布草稿将自动生成标题、填写有依据的枚举属性、映射正式 SKU、筛查发布图片并校验规则，然后提交店铺；已有草稿可手动启动 Agent。图片检查仅对置信度至少 0.98、可读出具体公司/店铺名的水印或可准确指名的知名品牌 Logo 阻断；整图不可读、缺少必要资料或版本冲突也会中止。普通营销文字、车型轮廓和模糊标识不作为图片阻断理由。未知价格库存不猜填。AI 检查不能证明图片授权或给出法律侵权结论。

发布草稿中的「AI 图片工作台」可使用 `qwen-image-3.0`、`qwen-image-3.0-pro` 或 `qwen-image-2.1-pro` 文生图/图生图。图生图只接受草稿中已审核且通过同一图片检查的主图；生成图再次检测，明确公司水印、知名品牌 Logo 或整图不可读时禁止应用。新生成的 PNG 经校验后以私有对象持久化到阿里云 OSS；界面通过一小时有效的 V4 签名链接预览，过期后重新打开工作台可获取新链接。旧版尚未持久化的预览仍受原百炼链接的有效期限制。人工确认后填写店铺相册 ID，可将生成图上传至相册并替换/追加到本地草稿主图；此动作不会自动发布商品，也不会移除水印或替代授权核验。生成、OSS 存储和相册上传可能产生费用。若相册上传结果不确定，先核对相册，勿直接重试。模拟 OSS/网关和真实数据库验证命令：`npm run test:1688-images`；真实 OSS 上传与店铺相册写入尚待验收。

启用图片生成前，在 `.env.local` 配置 `OSS_REGION=oss-cn-beijing`（按实际 Bucket 地域填写）、`OSS_BUCKET`、`OSS_ACCESS_KEY_ID` 和 `OSS_ACCESS_KEY_SECRET`，然后重启 API。请使用私有 Bucket、最小权限 RAM 凭据，并限制其对 `1688-agent-images/` 前缀的读写权限；不要在浏览器或聊天中传递密钥。未配置 OSS 时，图片工作台会在计费的模型调用前返回配置错误。

可选设置 `OSS_CUSTOM_DOMAIN=https://img.example.com` 作为私有图片预览域名。先在 OSS 将该精确域名绑定至同一个 Bucket，配置指向 Bucket 外网域名的 CNAME 和有效 HTTPS 证书，再重启 API。此设置只改变一小时有效的 V4 签名预览链接；服务端上传、读取和删除仍使用 OSS 原生 endpoint。未设置时预览继续使用 Bucket 原生域名。不要把已有签名链接的域名直接替换成自定义域名，因为 V4 签名包含请求 Host。

已有发布草稿的 Agent 流程从已审核产品及明确类目开始；采集队列另有独立开关和来源资料校验。任务结果入库，发布结果未知不自动重试。API/模型/店铺首次真实写入验收需另行验证。`npm run test:1688-agent` 使用模拟模型与网关验证自动提交及中止保护，不写真实店铺。模型配置调整后重启 API，在系统设置使用「测试模型连接」验证权限。

「采集 Agent 队列」是独立的自动化开关，默认关闭。在「设置 → 自动上架」为各目标店铺启用 Agent 上品和“采集后自动上架”。应用迁移 `060_collector_listing_options.sql` 并更新采集器到 2.4.0 后，单品和批量采集都可选择已启用的 1688 店铺，或仅保存到采集箱。价格调整填写百分比，20 表示加价 20%，-10 表示降价 10%，由服务端统一调整价格区间、SKU 和阶梯价。旧版采集器沿用最早启用的可用店铺，旧采集记录可在详情中手动入队。后台按 `AGENT_QUEUE_CONCURRENCY`（默认 2）有限并发处理，`AGENT_QUEUE_POLL_MS`（默认 3000 毫秒）轮询；关闭队列或 Agent 模式会取消尚未开始的任务，并在平台提交前阻止正在处理的任务。队列核实原类目 ID、人民币报价、SKU 库存和必要图片地址，跳过图片域名、水印和 Logo 审查。关闭 AI 生图时沿用原主图和详情图；SKU 图仍按平台要求尝试转存店铺相册。标题由现有 Agent 生成；来源类目与平台规则一致时，按名称精确映射采集属性，直接预填文本输入，并只在枚举值唯一匹配时预填选项；占位文字、歧义和缺失值不猜填。已有草稿再次运行 Agent 时也会补入尚未填写的来源属性，不覆盖人工值。规则校验通过后提交平台，平台可能继续审核，不能把“已提交”视为最终上架。提交结果未知或进程在提交阶段中断时不会自动重试，须人工核对。数据库/模拟模型与网关验证：`npm run test:1688-queue`；真实店铺写入尚未验收。

采集箱中尚未开始的商品可点击卡片上的「取消排队」，随后重新入队或删除；直接删除未开始的商品也会在事务内一并取消排队。失败/已取消商品提供单件和批量重试，重新采集上传未建档的失败/取消商品也会重新入队，新采集图片不复用旧批次。已有正式产品或发布草稿的商品继续在 CRM 内处理。读取采集箱、队列或后台轮询时会修复旧任务的重试次数耗尽、空租约等状态；店铺授权失效或队列/Agent 未开启会显示原因。正在执行、已提交或发布结果未知的任务仍需先核对发布草稿，不能直接取消删除。无需新增迁移，更新前后端服务后生效。回归：`npm run test:queue-recovery`；界面：启动 Vite，设置 `PLAYWRIGHT_MODULE` 和可选 `CRM_UI_URL`（默认端口 5178），运行 `node scripts/verify-queue-recovery-ui.mjs`，接口均为模拟。

「上架队列」独立显示任务列表，支持按商品标题、任务状态及目标店铺筛选，并按每页 10 / 20 / 50 条进行服务端分页。商品标题、店铺名称和处理结果最多展示两行，点击商品标题或「详情」查看完整内容；手机端使用卡片布局。自动上架开关集中在页面顶部可展开的「自动上架设置」中。

自动图片检测接受 HTTPS 的 `cbu数字.alicdn.com` 图片，以及 `img.alicdn.com/imgextra/` 商品详情图；外域或其他地址会显示被拦截的域名。修复后已有失败队列任务需手动重试，原历史错误不会自动清除。

Agent 只向模型提供尚未填写的类目枚举规则；模型越界返回的字段、文本输入建议或无事实支持的选项会被忽略，不能进入发布数据。真实必填项仍由平台 schema 在提交前校验。已生成草稿但被队列拦截的任务不会自动重试，可在发布工作台核对草稿后手动重新运行 Agent。

对采集脚本只给正式 SKU 留下合并标签（如「黑色>有线款」）的情况，若来源 `skuProps` 明确给出相同顺序的维度及每个候选值，Agent 会逐项验证后还原「颜色分类」「规格尺寸」等属性，再按平台规格规则生成 SKU 表。维度数量、顺序或候选值不能一一对应时不猜测，仍需人工映射；已有草稿在发布工作台重新运行 Agent 时可使用来源记录补齐映射。

真实模型样例测试：设置 `RUN_LIVE_QWEN=1` 和 `PLAYWRIGHT_MODULE`（可用 Playwright 的 `index.mjs` 路径），运行 `npm run test:qwen-agent-live`。此测试调用百炼并产生模型费用，包含一张已同步商品图及自建水印测试图，不向真实店铺上传或发布。当前真实文本/图像样例联调已通过，真实商品发布验收仍待指定测试商品与类目。

## 客户已购产品与购买客户

在「客户 → 客户资料 → 已购产品」汇总该客户全部已同步历史中的商品，按店铺及平台商品 ID 识别，显示下单时商品名称、规格、订单数、数量、商品明细金额及首次/最近下单时间；「查看订单」分页展示对应商品的订单与规格。默认使用有付款时间且未关闭/终止的订单，可切换全部、未付款、已关闭和有退款的订单，也可按下单日期及名称/ID/规格搜索。此汇总独立分页，不受原客户资料“最近 20 笔订单”限制。

在「产品目录 → 产品资料 / 平台商品详情 → 购买客户」反查购买客户，并可查看对应订单或该客户的其他已购产品。系统产品合并其不同店铺、不同已关联平台商品的购买记录；同一客户的买家身份别名沿用现有身份表，跨店铺买家不凭相同昵称或加密 ID 合并。只读取本地同步数据，不实时调用平台、补抓订单或消耗平台额度；“数据范围”展示相关绩效店铺的同步窗口和授权状态，历史未补齐时不能视为完整终身购买记录。

关联链路为「客户身份 → 订单 → 订单商品 ID → 同店铺平台商品 → 系统产品」。商品应用和绩效应用用同租户的卖家 `ali_id` 对应店铺，不能直接比较两种连接 UUID。已有平台商品与系统产品的关联优先采用；多个平台连接给出冲突产品时不猜选。未匹配目录、已下架的历史商品仍保留订单名称和规格展示，可通过“关联产品”选择系统中已有的现货/OEM/ODM 等产品，或解除历史关联。历史关联对该绩效店铺和商品 ID 的全部客户订单生效，保存带版本校验和审计，不改写订单、平台商品或 SKU；已有平台关联需到原平台商品资料中维护。

查看购买关系需要 `customer_ops:read`；产品侧反查还需 `product:read` 或 `integration:read`。仅客户查看权限的账号看不到系统产品关联信息；手动关联需要同时具有 `customer_ops:read`、`integration:manage` 和 `product:read`，只能选择当前租户已启用的产品。金额使用订单商品明细金额，不能当作含运费的实付或退款后的净额；退款只显示订单级标记与金额，不分摊给某个商品。SKU 规格保留为历史文字，不按名称自动对应系统 SKU。缺少商品 ID 的明细不合并到产品统计，并提示缺失数量；缺失的数量/金额显示“未记录”。

部署先执行 `database/migrations/077_customer_purchased_products.sql`，再更新前后端；此前未执行的 075/076 也须按顺序执行。077 增加历史订单商品关联表及订单 JSONB 索引，直接使用已有订单，无需回填购买关系表。接口前缀 `/api/customer-products`；回归 `npm run test:customer-products`、`npm run test:customer-ops`、`npm run test:product-library`。界面启动 Vite，设置 `PLAYWRIGHT_MODULE` 和可选 `CRM_UI_URL`，运行 `node scripts/verify-customer-products-ui.mjs`（默认端口 5178，接口均为模拟）。

## 团队积分与图片计费

采集商品链接按最终上架资料中**实际采用的不同改动图片数量 × 2 积分**扣费，包含主图、详情图和 SKU 图。例如 5 张主图、3 张详情图、2 张不同的 SKU 图，共 10 张，扣 20 积分。原图未修改、仅搬运到相册的 SKU 原图、失败或未采用的图片不计入；一张改图被多个 SKU 或位置共用只计一次，生图和上传重试不增加计费张数。只改文字、未改图片时本项费用为 0；手工建档产品和超级管理员团队沿用原免扣规则。

生成前按整批主图、详情和不同 SKU 原图预检查余额，余额不足会提示张数、所需积分及当前余额。提交上架时，服务器根据已应用的图片资产、目标店铺和最终发布资料重新核算，在认领草稿的同一事务内扣费。积分明细记录“改动图片 10 张 × 2 积分”，数据库保存张数、单价和资产 ID 快照；同一草稿存在待确认扣费时不重复扣款。平台明确拒绝后按原扣费金额退回一次，结果未知不自动退款或重发；确认退款后重试按当次最终图片重新核算。历史固定 10 分流水不改写，退款仍按原实际扣费金额。

部署先执行 `database/migrations/076_image_credit_billing.sql`，再同步更新前后端及后台 worker；若尚未部署授权方式改动，迁移 075 也需先执行。积分 API 的费率字段由 `perListing` 改为 `perImage`，值为 2。「我的积分」「团队额度与模型」「上架队列」同步显示按张计费。回归：`npm run test:team-credits`、`npm run test:1688-queue-images`、`npm run test:1688`；界面验证启动 Vite，设置 `PLAYWRIGHT_MODULE` 和可选 `CRM_UI_URL`，运行 `node scripts/verify-image-billing-ui.mjs`（默认端口 5178，接口为模拟）。

## 图片编辑与电商套图

- **商品图片**：采集商品详情里按顺序展示主图（首图在前，最多 6 张）和详情图，可放大查看；「检测水印/Logo」用 qwen3.8-flash 检查明确的他人公司/店铺水印和知名品牌 Logo，结果按图片缓存。
- **图片编辑**（左侧菜单）：白底图、换背景使用千问 `qwen-image-3.0` / `-pro` / `2.1-pro`，在后台排队生成；改尺寸在本地完成（800×800、750×1000、790×1000 等或自定义，补白或智能裁切）。原图可来自采集商品、上传图片或已生成图片。
- **电商套图**（左侧菜单）：选择采集商品（或填写商品名）和 1–4 张参考图，用 APIMart `gpt-image-2.5-flare`（快）或 `-sunburst`（细节更准）生成白底、场景氛围、细节、模特场景、卖点、规格尺寸 6 张图；卖点和规格只使用商品资料与填写的信息。需在服务器配置 `APIMART_API_KEY`。
- **SKU 图微调**（设置 → 自动上架 → AI 图片自动处理，默认关闭）：需先开启 AI 图片自动处理。开启后，新建的采集上架图片批次按不同 SKU 原图去重生成微调图，优先从可辨认的方向轻微调整拍摄机位，例如从正面换到浅侧前方，并保留商品款式、颜色、材质、结构、配件数量和规格文字。原图是规格示意图、平面图或不足以确认换角后的外观时，保留机位并明显调整背景布局或说明文字排版。生成后用团队模型核对原图与结果，区分透视变化、镜像和裁切。商品或文字不一致、可以换角却未换角，或原角度下排版和背景无明显变化时，单图最多自动重试 3 次。校验服务暂时失败时复用已生成结果，持续失败时暂停上架。多个 SKU 共用原图时共用处理结果，采集原图保留追溯，正式 SKU 使用各自对应的相册新图，不混入主图或详情图。每件商品最多 30 张不同 SKU 原图，未提供图片的 SKU 不补造图片。开关切换不改变已创建批次；每张图增加生图和校验费用。先执行迁移 `073_sku_image_restyle.sql`，再更新服务。回归：`npm run test:image-workshop`、`npm run test:1688-queue-images`；界面：启动 Vite 后设置 `PLAYWRIGHT_MODULE` 和可选 `CRM_UI_URL`，运行 `node scripts/verify-sku-restyle-ui.mjs`（默认端口 5177，接口均为模拟）。
- **固定模板首图**：新任务只生成模板商品窗口内的内容，按窗口选择生图比例，再由程序等比放入窗口；比例差异用边缘背景延伸补齐，不拉伸商品或裁掉文案。模板上下图案按宽度等比缩放，清理与窗口连通的近白底色并保留封闭色块内的白字。兼容现有模板，不需要重新上传；已排队的旧任务继续使用原合成方式，已生成图片需要重新生成。可用 `npm run test:hero-content` 验证合成，`HERO_QA_DIR=/tmp/crm-hero-content-qa npm run test:hero-content` 保存测试图片。
- **AI 图片自动处理**（系统设置，默认关闭）：开启后，Agent 检查之后新采集商品的主图；对带明确他人水印或品牌 Logo 的位置，只用其余干净图片作参考生成替代图，原图保持不变，结果在商品详情里人工确认后使用。
- **不提供去水印**：带他人水印或品牌 Logo 的图片不会被编辑或用作参考，提示词中要求去水印/Logo 也会被拒绝——去除别人的水印和商标属于侵权。
- **上传相册并替换主图**：生成图卡片上的「替换主图」把图片上传到所选店铺的 1688 相册（填写相册 ID，按店铺记住），再替换或追加到采集商品的主图；已转正式产品的同步更新产品图片，可随时「撤销」恢复原图。复检未通过的图不能上传；相册上传结果不确定时会标记“待核对”，不会自动重传。商品若在 Agent 队列被拦截，换图后可直接重新提交。需要 `integration:publish` 权限。
- 所有结果以私有对象存入 OSS（`image-workshop/<租户>/`），生成后再次检测，页面用一小时有效的签名链接预览，可下载 PNG。生成会产生百炼 / APIMart 费用。
- 迁移 `039_image_workshop.sql`、`040_image_album_apply.sql`；模拟接口测试 `npm run test:image-workshop`。

## 店铺相册管理

进入「图片 → 相册管理」，选择已连接的商品应用店铺，可按相册类型和名称查找相册，查看空间用量、分页预览图片、复制图片地址及打开原图。容量读取失败时仍可浏览相册，具体功能依赖当前应用的相册接口权限；接口契约参考 [1688 Cloud Hub 官方 API 文档](https://alibaba-pdf.oss-ap-southeast-1.aliyuncs.com/1688%20Cloud%20Hub%20API%20Reference-0723.pdf)。

新建相册与上传需要 `integration:publish` 权限；默认相册设置与删除还需要 `integration:manage`，浏览需要 `integration:read`。可新建私有自定义相册，上传到自定义或系统相册，每批最多 20 张、单张不超过 8MB，支持 JPG/PNG/WebP；服务端校正旋转、将透明底转白底并压缩为不超过 2MB 的 JPEG。上传结果不明确时会停止后续上传，请刷新核对后再选择补传图片。设为默认上传后，后续自动上传沿用所选相册，原有自动换册逻辑继续生效。

自动上架的新店铺会按店铺加锁查找或创建“销途 AI 生图”私有相册，首次上传成功并读回图片后才确认可用。遇到“相册不存在（11）”，新相册先留出 60 秒同步时间，自动上传每轮最多尝试 3 次、队列最多 4 轮（通常间隔 45 秒）；仍失败则暂停。旧相册仅在有效相册列表确认不存在后才复用其他自动相册或重建，列表异常不创建；权限错误继续提示核对。初始化网络失败或上传重试复用已生成/已上传的图片，不额外增加计费图片数。

更新服务后，首次确认新相册可用时自动恢复同店铺因错误 11/13 停下的未发布任务；对于已有相册正常使用的店铺，每分钟依据该店铺当前相册在失败之后的成功上传记录恢复旧错误 11 和可识别的临时初始化失败任务，每个错误 11 任务最多自动恢复 3 次。跨店铺、停用队列、已转正式产品、已进入发布或发布结果不明的任务不处理。曾因旧图片域名规则停下的采集自动上架任务，在店铺队列启用且草稿确认未提交时会自动重新入队一次，已有草稿继续使用原草稿。服务器直接下载图片时仍使用受信来源。无需新增数据库迁移；回归 `DB_NAME=<独立测试库> npm run test:album-initialization` 和 `npm run test:1688-queue-images`，全部外部接口为模拟。

删除图片需要确认，可能影响引用图片的商品；批量删除在首次失败时停止并刷新结果。只能删除已确认无图片的非默认自定义相册，存在上传中或待核对任务时也会阻止删除。同店铺相册变更与自动上传共用锁，避免相互覆盖。本功能复用现有相册设置，无新增迁移；本分支的控制台 Token 授权仍需执行迁移 `075_console_token_authorization.sql`。

验证：独立数据库运行 `npm run test:album-manager`，所有平台接口为模拟；界面验证先启动 Vite，再设置 `PLAYWRIGHT_MODULE` 为 Playwright 模块路径，运行 `node scripts/verify-album-manager-ui.mjs`（`CRM_UI_URL` 默认 `http://127.0.0.1:5178`）。覆盖 320/768/1024/1440 布局、店铺切换、分页、预览、新建、上传、默认相册、删除确认和只读权限。真实店铺接口联调与生产部署待执行。

## 数据模型约定

- 所有业务金额统一使用人民币 `CNY`，数据库使用定点数存储。
- 线下客户使用省、市、区县及详细地址描述国内区域。
- 产品价格按数量和客户等级匹配，不维护外币或海外区域价格。
- 时间统一存储为 UTC，界面按 `Asia/Shanghai` 展示。
- 已部署结构只通过新的编号迁移演进，不改写历史迁移。

平台商品详情支持“移入回收站”，需要集成管理和发布权限并确认目标店铺、商品及 ID。先应用迁移 `021_1688_listing_deletion.sql`。仅 `isSuccess: true` 标记删除成功，本地产品和关联记录保留；超时或结果不明时停止重复提交，需在 1688 网站核对。网站可手动恢复或永久清除，CRM 不执行永久删除。`npm run test:1688-delete` 使用模拟网关验证，无真实删除。

## 1688 客服绩效

绩效应用是独立的 1688 应用，必须单独授权，不能复用商品令牌。在 `.env.local` 配置 `ALI1688_PERFORMANCE_APP_KEY`、`ALI1688_PERFORMANCE_APP_SECRET`、`ALI1688_PERFORMANCE_REDIRECT_URI`（三项必须同时配置，且 AppKey 不能与商品应用相同），应用迁移 `022_1688_performance_app.sql` 后重启 API。进入「客服绩效 → 绩效应用授权」，用店铺**主账号**完成网页授权，回跳后自动连接，再点击“验证”确认主账号和子账号数；子账号授权会被提示重新授权。「指标口径」可修改询单归属窗口（默认 72 小时）和未回复判定（默认 180 秒），需要 `performance:manage`；默认绩效方案（默认方案 1：优先给促成下单的客服）仅财务（`payroll:manage`）可修改。模拟网关与真实数据库验证：`npm run test:1688-performance`。

应用迁移 `023_1688_performance_reception.sql`、`024_1688_performance_reply_modes.sql` 后，API 进程会每 15 分钟（`PERF_SYNC_INTERVAL_MS`）自动增量同步主/子账号与旺旺会话消息；首次同步最近 `PERF_SYNC_INITIAL_DAYS`（默认 7）天，「客服账号」中可手动“立即同步”，本次范围可选今天 / 近 7 天 / 近 30 天（只拉该时间段的订单、退款和会话，调用少、完成快）或全部（含历史补齐）；“历史数据范围”可选近 7/30/60/90 天（默认 30 天，迁移 `036_perf_sync_scope.sql`），自动同步只补齐到该范围，范围外已同步的数据保留但不再继续拉取，状态栏显示订单/会话补齐进度、待拉取会话数和今日调用次数。客服消息文本随同步采集（平台不提供买家原文）：保存前遮盖手机号、微信号、QQ 号与长数字，文本保留 90 天；「关键词」页维护店铺的旺旺关键词库（保存在 1688，对所有客服账号生效）：可按分类添加或删除、一键添加常用词（售后退款、投诉差评、物流催单、发票、议价、定制大单）、与平台核对；买家消息正文被平台隐藏，关键词命中是了解买家意图的唯一途径，且只对添加之后的新消息生效。页面统计每个词被买家和客服提到的次数并可打开会话，经营看板提示命中“售后退款/投诉差评”的会话。规则调整后可运行 `npx tsx scripts/reclassify-agent-text.ts`（先加 `--dry-run` 预览）对已保存的遮盖文本重新判定；规则用例 `npm run test:chat-text`。「回复质量」页按客服统计平均回复字数、极短回复、图片/卡片、生硬用语，并列出站外交易风险（发手机号、微信、QQ、站外付款用语、非阿里系链接），经营看板待处理同步提示。为节省调用额度，只拉会话时间有变化的会话（不再每小时重拉当天会话），定时同步对近 7 天没有会话的客服账号每 2 小时查一次，手动同步始终查询全部账号。打开页面只读取本地数据，不会触发同步（应用迁移 `030_perf_sync_history.sql` 后回补可续传：平台限流或中断后，后续定时同步从断点继续；平台会话关系只保留近 90 天；调用频率由 `PERF_SYNC_MAX_QPS` 控制，默认 4 次/秒），并把每个子账号绑定到一个系统用户。只保存消息元数据（方向、时间、类型），不保存聊天正文。「客服对比」「分时接待」按所选店铺和日期统计；只有 `performance:read_own` 的业务员只能看到绑定到自己的账号。客服侧“其他消息”接口不提供内容，默认不计为人工回复，可在「指标口径」切换。应用迁移 `031_perf_work_hours.sql` 后，响应时间按客服工作时段计算（默认 09:00–22:00，北京时间，可在「指标口径」关闭或修改）：时段外进来的咨询从下一次上班开始计时，当天未回复的轮次取次日同会话的首条人工回复。模拟网关验证：`npm run test:1688-performance-sync`。应用迁移 `032_perf_owner_memo_schemes.sql` 后，9 种绩效方案全部可选：方案 5 按订单备注中的“@客服名”或「客服账号」页设置的旗帜对应客服归属；方案 8/9 使用客户的所属客服（「客户经营」资料中可手动指定，未指定时自动归给最早付款订单的方案2 客服）；方案 7/9 分成比例和自动指派在「指标口径」由财务维护。应用迁移 `034_perf_commission_tiers.sql` 后，「工资管理 → 工资规则」可选择按客服比例或阶梯提成（超额累进/全额累进，带试算），并可设置提成最低为 0；工资单明细显示分档计算过程。

应用迁移 `025_1688_performance_orders.sql` 后，同步同时拉取订单与退款（只读，不保存收货地址和联系方式），并按买家下单/付款前在归属窗口内收到的最后一条人工回复，计算 6 种绩效方案下的订单归属。「客服对比」增加询单、售后、新客、转化率和绩效销售额；「聊天分析」按未下单、下单未付款、促成付款、售后分类；「订单归属」显示每个订单归属的客服与依据，可切换方案对比。默认方案由财务在「指标口径」设置（方案 5、8、9 暂不可用）。模拟网关验证：`npm run test:1688-performance-orders`。

应用迁移 `026`–`028` 后：「综合排行」按销售经理设置的指标与权重计算综合能力指数（同期最优者为 100 分）；「我关注的」按账号保存关注指标，可导出 CSV；「工资管理」仅财务（`payroll:manage`）可配置规则并生成月度工资单：工资 = 基本工资 +（当月付款的绩效销售额 − 当月退款）× 提成比例 + KPI 名次奖金 + 奖惩，草稿可重算，锁定后不可修改。验证：`npm run test:1688-performance-payroll`。规划与后续阶段见 [1688 客服绩效与客户经营规划](./docs/1688-performance-crm-plan.md)。

## 客户经营（1688 线上客户）

应用迁移 `029_customer_operations.sql` 后，左侧「客户经营」管理 1688 买家（线上客户）；线下客户仍在「客户」模块，可在客户资料中关联。平台不提供买家姓名和联系方式，名称、电话、旺旺号等需在「资料」中手动维护；购买次数、累计金额、客单价、购买周期、最近/首次交易由同步的订单自动统计（购买周期系统规则：（最后一次 − 首次购买日期）÷（购买次数 − 1））。客户列表支持按购买类型、客户类型、会员身份、分销渠道、客户等级、客单价、标签、回访次数、超期未购和购买周期筛选，可批量打标签；「写跟进」记录跟进方式与下次跟进时间，「待跟进」列出到期客户；「未成交客户」列出下单未付款和咨询未下单的买家；「分层与标签」由销售经理调整分层阈值（立即生效）和标签库。权限：`customer_ops:read/update/manage`。验证：`npm run test:customer-ops`。应用迁移 `033_customer_attachments_overdue.sql` 后：客户资料可上传图片（≤2MB）和文件（≤1MB），各最多 10 个，存私有 OSS（需配置 `OSS_*`），通过 10 分钟签名链接查看；超期未购的客户会自动出现在「待跟进」（可在「分层与标签」关闭）；销售经理可按当前筛选导出客户 CSV（含联系方式，记录审计日志）。


## 产品目录分类筛选

「全部分类」下拉框分别列出“产品类目”和“自定义分类”。产品类目包含系统产品的行业品类及平台商品已有类目，显示数量，可与店铺、产品类型、搜索和来源一起筛选；无需逐个补填自定义分类。本地产品没有填写类目时，会读取仍在售的关联平台商品类目，已选择店铺时限定该店铺；手动填写的本地类目优先，筛选不会改写原资料。已下架失效的目录记录不参与分类或类型计数。

## 产品目录报价单

产品目录勾选产品（支持跨页，最多 100 件）后点击「导出报价单」，选择 SKU、填写数量与报价单价，可下载 PDF 或 Excel（`.xlsx`）。本地产品及未建立本地资料的平台商品均可报价；不调用 1688，不更改目录价格或商品信息。多 SKU 产品须明确选择规格，可添加多行分别报价。报价只含对客产品信息，不输出成本、内部税费核算或利润。不同币种分开导出，不自动换汇；阶梯价、税费与运费条件由报价人确认。

公司名称、Logo、联系人、电话、邮箱、地址和网站可保存为工作区独立抬头模板，支持默认模板、更新、另存和删除；模板不随切换工作区共用。Logo 支持 PNG/JPEG/WebP，最大 2 MB，服务端校验并缩放成 PNG 后保存，不依赖 OSS。报价窗口还可填写客户信息、报价编号、有效期、付款及交付条件和备注。模板操作与导出记录审计，PDF 自动分页并嵌入中文字体，Excel 金额带可重新计算的公式和初始缓存结果；两种文件初始金额均按每行四舍五入到分后汇总。

部署需新增迁移 `080_catalog_quotation_templates.sql`，然后安装锁文件依赖、构建前端及 API 并重启。使用独立数据库角色运行 API 时，确认该角色对新表具有 SELECT/INSERT/UPDATE/DELETE 权限（或已配置默认权限）。读目录权限（`product:read` 或 `integration:read`）可导出；保存/修改/删除抬头模板需 `product:update`。报价文件按本次输入生成，不保存报价单正文；公司模板保存到数据库。导出前重新核对产品及 SKU，资料变化时提示重新选择。

验证：在独立测试库应用迁移后运行 `DB_NAME=<测试库> npm run test:catalog-quotations`。界面验证：`PLAYWRIGHT_MODULE=<playwright/index.mjs> node scripts/verify-catalog-quotations-ui.mjs`（Vite 默认 `http://127.0.0.1:5178`，可用 `CRM_UI_URL` 指定）。
