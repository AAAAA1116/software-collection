# 部署现状与 Cloudflare Pages 说明

> **重要：主站已经部署好了，你现在不需要动 Cloudflare。**
> 这份文档先讲现状，再讲 CF 什么时候用、怎么用。

---

## 现状（2026-12-17 核实）

| 项 | 值 |
|---|---|
| **主站地址** | **http://180.76.227.104/** |
| 托管方式 | 自己的 2G 轻量云 + nginx（Debian 12） |
| 门户 | http://180.76.227.104/ |
| DDL 汇总台 | http://180.76.227.104/tools/ddl-board/ |
| 健康检查 | http://180.76.227.104/healthz |
| 验证状态 | 真实浏览器端到端 12/12 全绿 |

**闸门 0 已通过。** 你现在就可以把地址发给别人看。

---

## 那 Cloudflare Pages 还要不要做？

**要，但不是现在。** 它的定位是**镜像和备用**，理由如下：

### 为什么主站不放 CF

| 考虑 | 说明 |
|---|---|
| **国内可达性** | `*.pages.dev` 在国内速度不稳定，面试官可能打不开 |
| **运维故事** | "自己有台服务器、配 nginx、修权限问题" 比 "点了下免费平台" 有说服力 |
| **后端扩展** | 后面需要后端的工具必须在服务器上跑 |
| **可控性** | 出了问题自己能查日志，不用等平台 |

### CF Pages 真正有用的三个场景

1. **备份入口**：主站挂了时，CF 上还有一份能打开（虽然数据不同步，但至少证明作品存在）
2. **给海外的人看**：CF 全球可达，比国内服务器快
3. **简历上的"多环境部署"**：同一份产物同时部署到两个平台，是加分项

> 建议时机：**Stage 3 开始投简历之前**。那时工具数量够多了，做一次镜像有意义。
> 现在做属于过度工程。

---

## 如果现在就想部署到 CF（照着点）

### 方式 A：网页拖拽（5 分钟，不需要任何凭据）

1. 登录 https://dash.cloudflare.com/
2. 左侧 **Workers & Pages** → 右上角 **Create**
3. 选 **Pages** 标签 → **Upload assets**
   > 不要选 "Connect to Git"，那个要授权 GitHub，多绕一步
4. **Project name** 填 `software-collection`
   > 项目名全球唯一。被占用就加后缀，如 `sc-hub-2026`
   > 你的地址会是 `software-collection.pages.dev`
5. **Create project**
6. 把本地这个文件夹**里面的内容**拖进去：
   ```
   C:\Users\Administrator\Desktop\software_collection\site
   ```
   > ⚠️ 拖 `site` 里面的文件（`index.html`、`assets/`、`tools/`），
   > 不是拖 `site` 文件夹本身。根目录必须直接是 `index.html`。
7. **Deploy site**
8. 等 10–30 秒，拿到：`https://software-collection.pages.dev`
9. 手机 4G 打开验证

### 方式 B：命令行（每次部署一条命令）

```powershell
cd C:\Users\Administrator\Desktop\software_collection

# 第一次需要登录（会弹浏览器，点 Allow）
npx wrangler@latest login

# 构建并组装
pnpm --filter @sc/hub build
pnpm -r --filter "./tools/*" build
node scripts/build-site.mjs

# 部署
npx wrangler@latest pages deploy site --project-name=software-collection
```

> `wrangler.jsonc` 已配好 `pages_build_output_dir: ./apps/hub/dist`，
> 但用上面的命令显式传 `site` 目录更准确（`site` 是门户+工具组装后的完整产物）。

---

## 一个真实的坑：CF 和服务器要传的是同一个东西

门户卡片链到 `/tools/ddl-board/`（相对路径）。

如果你只把 `apps/hub/dist` 传上去，**点卡片会 404** —— 因为工具不在那个包里。

所以有了 `scripts/build-site.mjs`：它把门户和所有工具组装成：

```
site/
├── index.html          ← 门户
├── assets/
├── 404.html
└── tools/
    ├── ddl-board/
    │   ├── index.html
    │   └── assets/
    └── hello-tool/
        └── ...
```

**CF Pages 和 nginx 都直接吃这个目录**，路径结构完全一致。
这就是为什么两边都能用一套产物。

---

## 后面配自定义域名（等域名备案下来）

1. CF Pages 项目页 → **Custom domains**
2. **Set up a custom domain** → 输入 `tools.你的域名.com`
3. 按提示加 CNAME 指向 `software-collection.pages.dev`
4. CF 自动签 SSL（免费）

> 如果域名解析在阿里云/腾讯云，去那边加 CNAME。
> 如果域名托管在 CF，它自动帮你加。

---

## 常见问题

| 问题 | 原因 | 解决 |
|---|---|---|
| 白屏 | 传的是文件夹而非内容 | 根目录必须有 `index.html` |
| 工具 404 | 没传 `tools/` 子目录 | 用 `build-site.mjs` 组装后再传 |
| 项目名被占 | 全球唯一 | 换个名字 |
| 每次地址都变 | 那是预览地址 | 固定地址是 `<project>.pages.dev` |
| 打开是旧内容 | CDN 缓存 | `Ctrl+Shift+R` 强刷 |

---

## 部署相关的脚本清单

| 脚本 | 用途 |
|---|---|
| `scripts/build-site.mjs` | 组装门户+工具成 `site/`，含完整性校验 |
| `scripts/serve-site.mjs` | 本地模拟 CDN 行为（缓存头、SPA fallback、404） |
| `scripts/e2e-site.mjs` | 端到端验收，**部署后必跑** |
| `deploy/deploy-site.sh` | 服务器端：修权限 + 校验 + 自动验收 |
| `deploy/finalize-nginx.sh` | nginx 配置收尾与验收 |
| `deploy/CLOUDFLARE_DEPLOY.md` | 本文档 |