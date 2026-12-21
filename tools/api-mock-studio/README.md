# API Mock 工作室

> 把接口约定变成可用的 mock 服务：写几个响应模板，立刻拿到可调用的地址——前端不用等后端。

**第 5 个工具，带真实后端**。前 4 个都是纯静态；这个补齐「后端 + /health + 服务进程」这条线。

## 在线地址

- **完整功能（自建服务器，HTTP）**：http://180.76.227.104/tools/api-mock-studio/
- **mock 调用前缀**：`http://180.76.227.104/tools/api-mock-studio/mock/`
  （兼容根路径 `http://180.76.227.104/mock/`，页面实际展示和试调使用前者）
- **健康检查**：http://180.76.227.104/tools/api-mock-studio/health
- **静态镜像（Cloudflare Pages，HTTPS）**：https://software-collection.pages.dev/tools/api-mock-studio/
  镜像没有后端，只展示引导条；表单、示例、轮询都会被隐藏/跳过。

> ⚠️ 完整版目前只有 HTTP，没有 HTTPS。
> HTTPS 页面里的 `fetch('http://...')` 会被浏览器按 mixed-content 拦截，
> 所以从 `pages.dev` 或本地 `https://` 页面联调时，请用终端 curl，或直接打开上面的 HTTP 完整版。
> 需备案域名 + Let's Encrypt 证书后再升级 443。

## 痛点

- 后端接口还没好，前端要联调 → 只能硬编码假数据
- 假数据写死在组件里，后端格式一变，前端全得改
- 想测「接口慢会怎样」「报错时页面怎样」→ 没法测
- 前端跑在 `localhost:5173` / `pages.dev`，mock 服务在另一个源 → 浏览器 CORS 预检直接把请求拦了（curl 测不出来）

## 这个工具做什么

1. 在界面上配路由：`GET /users/:id` → 返回什么 JSON、什么状态码、延迟多久
2. 立刻拿到一个**真能 curl 的完整地址**（按当前页面 origin + 部署子路径动态生成，不写死 IP）
3. 响应体里可以写 `{{id}}`，会被路径参数替换；也支持 `{{id|默认值}}`、`{{now}}`、`{{uuid}}`，
   还能引用 query（`{{q}}`）和请求体字段（`{{user.name}}`）
4. 看最近的请求日志（谁、什么时候、调了什么、命中没、耗时多少）
5. 管理接口按浏览器 owner 隔离；mock URL 保持公开、可直接 curl
6. 支持路由编辑、复制 curl / fetch / axios、导入/导出 JSON、日志筛选和分页

## 真实耗时

| 环节 | 耗时 |
|---|---|
| 需求 + spec | 0.2 小时 |
| 后端（Fastify：CRUD + mock 服务 + 日志） | 0.7 小时 |
| 纯逻辑抽离 + 23 个单测 | 0.3 小时 |
| 前端界面 | 0.5 小时 |
| 端到端（22 项，含真实 HTTP） | 0.3 小时 |
| 部署（nginx 反代 + 进程管理） | 0.3 小时 |
| **首版合计** | **约 2.3 小时** |

> 第二轮（2026-12-18 晚，v0.2.0）的加固由真实体验反馈驱动，共 17 项；
> 当晚体检轮（v0.2.1）又补了 MOCK-1 模板上下文。两轮工时都**不混进首版 2.3 小时**，
> 记在 `docs/耗时台账.md`（5b / 5c / v1.1 行）；没记过的时间不乱估。

## 技术栈

- **前端**：Vite + React + TypeScript（静态）
- **后端**：Node + Fastify 5（单进程）
- **存储**：JSON 文件（`data/routes.json`），重启可恢复；请求日志只在内存
- **测试**：47 个后端单测 + 16 个前端纯逻辑单测 + 112 项端到端（真实 HTTP + Playwright UI）
- 后端内存上限：`--max-old-space-size=256`

### 为什么不用数据库

单人工具，每个浏览器 ≤ 200 条、全局 ≤ 1000 条路由。JSON 文件够用且零运维。
真要上去（比如多端共享）再换数据库——现在换是过度设计。

## 后端 API

管理接口都需要 `X-Mock-Owner`（浏览器 localStorage 里生成的随机串）；health / mock 不需要。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/tools/api-mock-studio/health` | 健康检查（含路由数、uptime、version） |
| GET | `/tools/api-mock-studio/api/routes` | 列出**当前 owner** 的路由；带 `?revision=` 可跳过未变化的全量列表 |
| POST | `/tools/api-mock-studio/api/routes` | 新建（校验 method/path/status/delay；写配额） |
| PUT | `/tools/api-mock-studio/api/routes/:id` | 编辑（仅 owner；不传 headers 时保留原 header） |
| DELETE | `/tools/api-mock-studio/api/routes/:id` | 删除（仅 owner） |
| GET | `/tools/api-mock-studio/api/logs` | 当前 owner 的日志；`?sinceSeq=` 增量拉取 |
| DELETE | `/tools/api-mock-studio/api/logs` | 清空**当前 owner** 的日志 |
| **ALL** | `/tools/api-mock-studio/mock/*` | **对外 mock 服务（核心）** |
| OPTIONS | `/tools/api-mock-studio/mock/*` | CORS 预检：204，不参与路由匹配、不记日志 |

兼容根路径：`/mock/*` 同样反代到 `:8114/mock/*`。

常见状态码：无/非法 owner → `401`；校验失败 → `400`；重复地址 → `409`；路径存在但方法不对 → `405 + Allow`；
单 owner 配额或全局配额满 → `429`。

## 安全模型（第二轮重点）

### 1. 浏览器 owner 隔离，不是账号系统

- 浏览器首次打开时生成 128 位随机 owner key，存 `localStorage`，请求管理 API 时带 `X-Mock-Owner`
- 创建路由时后端记录 owner；`GET /api/routes`、`PUT`、`DELETE`、`GET/DELETE /api/logs` 全部按 owner 过滤
- 别人打开页面看不到、改不了、删不了你的路由；mock 地址本身仍是公开的（前端联调必须能直接 curl）
- 配额：单 owner 默认 200 条、全局 1000 条，可用环境变量 `MAX_ROUTES_PER_OWNER` / `MAX_ROUTES_GLOBAL` 调整
- 404 提示只回显**调用者自己的**路由，且最多 5 条、限总长度；匿名请求不返回路由表
- 日志里只记录请求头**键名**，不记录值（`Authorization`、owner key 值都不会落日志）；请求体截断到 500 字符

**边界**：owner key 是 bearer 凭证，不是登录认证。能拿到 key 的人就能管理对应路由；清浏览器数据/换浏览器后会丢失访问权；
工具目前不支持多人协作，也不提供 admin token。需要团队共享时再升级账号或 admin 方案，现在不做。

配额也不是速率限制：清 localStorage / 换浏览器可以生成新的 owner，单 owner 配额可以被绕过，
全局 1000 条是最后的兜底。公开传播前建议在 nginx 加 `limit_req`，或定期清掉可疑 owner 的数据。

### 2. CORS 与预检

- 所有 `/mock/*` 响应（200/404/405/4xx 错误）统一带 `Access-Control-Allow-Origin: *`
- `OPTIONS` 直接 204：`Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS`；
  `Access-Control-Allow-Headers` 回显浏览器请求的自定义头（否则 `Authorization` 这类头无法用通配符）
- `OPTIONS` 不匹配路由、不记日志；`Access-Control-Expose-Headers` 暴露 `X-Mock-Route`、`Allow`
- 管理 API 不开跨域：owner 凭证不应随便跨源发送

### 3. 不再静默吞掉错方法

- 路径命中但方法不命中返回 `405` + `Allow: GET`，不再伪装成 404
- method 白名单：`GET/POST/PUT/PATCH/DELETE`；小写会归一大写，`FOO` 直接 400（API 直连也绕不过）

## 关键设计

### 路径匹配：精确优先于参数

`routes` 里同时有 `GET /users/me` 和 `GET /users/:id` 时：

- 请求 `/users/me` → 命中**精确**的那条
- 请求 `/users/42` → 命中参数路由，`params.id = "42"`

参数少的优先；`/users/:id/posts/:postId` 支持多参数，尾斜杠容错、静态段优先都保留。

### 模板：只做替换，不 eval

```
响应体：{ "id": "{{id}}", "name": "mock", "at": "{{now}}", "trace": "{{uuid}}" }
请求：  /mock/users/42
响应：  { "id": "42", "name": "mock", "at": "2026-12-18T...", "trace": "..." }
```

- `{{name}}` 的取值来源（优先级从高到低）：**路径参数**（`/users/:id` → `{{id}}`）、
  **query 字符串**（`?q=hello` → `{{q}}`）、**JSON 请求体**（`{"user":{"name":"A"}}` → `{{user.name}}`）
- `{{name|默认值}}` 在所有来源都没有值时用默认值；**都没找到且没写默认值 → 输出空串**
  （不是把 `{{missing}}` 原文漏进响应体——0.2.0 曾保留原文，体检轮按 M3 改掉）
- `{{now}}` 为一次调用内的 ISO 时间；`{{uuid}}` 为一次调用内的随机 UUID
- 路径参数优先于同名内置变量
- **安全边界**：不支持 `{{id * 2}}` 这种表达式——那会需要 eval / 动态执行。用户能控制响应体，放开等于 RCE。

### 日志：调试真正需要的字段

`{seq, ts, method, path, query, matched, routeId, status, reason, durationMs,
contentType, headerKeys, requestBody, requestBodyTruncated}`

- `durationMs` 是真实处理耗时（包含配置的 `delayMs`）
- `reason`: `matched` / `not_found` / `method_not_allowed`
- 页面点日志行展开详情；支持「只看未命中」、每页 20 条分页
- 轮询用增量：路由走 `?revision=` 条件拉取，日志走 `?sinceSeq=` 游标；日志被清空或服务重启时用 epoch 自动回退全量

### header 清洗

`content-length` / `transfer-encoding` / `connection` / `set-cookie`
这四个 header 会被忽略——它们会导致响应拆分或安全风险；CORS 头由后端统一覆盖，路由自定义 header 不能改坏它。

## AI 第一版哪里挂了，我怎么修的

### 坑 1 · 重构函数签名后调用处没同步（后端 500）

把纯逻辑从 `index.js` 抽到 `lib.js` 后，`findRoute` 的签名变成：

```js
findRoute(routes, method, urlPath)   // 3 个参数
```

但调用它的地方还是：

```js
findRoute(request.method, mockPath)  // 2 个参数 ← 漏了 routes
```

**结果**：`routes.filter is not a function` → 所有 mock 请求 500。

**发现方式**：重构后我特意又跑了一遍后端验证（不是"编译过了就完事"）。
因为这是 JS 后端，`tsc` 管不到，签名不匹配不会编译报错。

**教训**：
- 抽函数出来共用时，**调用处必须逐个核对**
- 后端没有类型检查兜底，**每次重构后都要跑真实 HTTP 测试**

### 坑 2 · 子路径部署：前端相对路径落到站点根

前端里写 `fetch('/api/routes')`——部署到 `/tools/api-mock-studio/` 后，
这个请求会跑到站点根 `/api/routes`，打到别的服务上。

**修法**：用 Vite 的 `import.meta.env.BASE_URL` 拼出正确前缀：

```js
const BASE = (import.meta.env.BASE_URL ?? '/').replace(/\/$/, '')
fetch(`${BASE}/api/routes`)
```

**教训**：子路径部署有三个地方都会出问题——构建的 `base`、前端请求的路径、nginx 的反代路径。**三个都要对上**。

### 坑 3 · preview 模式也要配代理

`vite preview` 用的是 `preview.proxy` 而不是 `server.proxy`。
只配了 `server.proxy`，本地预览能打开但请求全 500。

**修法**：两处都配（`server.proxy` + `preview.proxy`）。

### 坑 4 · e2e 后端端口和 preview 代理不一致

e2e 脚本起后端在 8119，但 preview 代理指向 8113 → 前端请求 500。
**修法**：统一端口，或让 e2e 读环境变量。

### 坑 5（第二轮）· 页面写的地址和 nginx 反代不是同一个

页面上写 `外部调用地址：/mock/...`、示例 `curl http://180.76.227.104/mock/users/42`，
但 nginx 只反代了 `/tools/api-mock-studio/mock/`。实测根路径被 SPA fallback 返回了 HTML。

**修法**：前端所有地址改为 `location.origin + BASE + "/mock"` 动态拼；nginx 同时加 `/mock/` 兼容别名；
每条路由增加「复制 curl」（含当前完整地址）。示例 URL 不再手写 IP。

### 坑 6（第二轮）· 白名单只在前端下拉框里

API 直连 `POST {"method":"FOO"}` 直接 201 成功，列表显示 `FOO`，变成死路由。

**修法**：后端 `normalizeMethod` + `isAllowedMethod`，白名单外 400；POST 和 PUT 共用同一套校验。

### 坑 7（第二轮）· 无 CORS：curl 测不出来，浏览器一测就挂

`OPTIONS` 预检返回 404，200 响应无 `Access-Control-Allow-Origin`。工具定位是「前端不用等后端」，
但这个功能在最常见的跨源场景下根本用不了。

**修法**：`onSend` 统一给所有 mock 响应（含错误）加 CORS；`OPTIONS` 在路由匹配之前直接 204，不记日志。
预检的自定义头用回显，避免 `Authorization` 被通配符漏掉。

### 坑 8（第二轮）· 谁都能读、改、删所有人的路由

无 cookie / token 时管理 API 直接返回全量路由和 body，404 hint 还回显完整路由表。
**修法**：浏览器本地 owner key + 后端按 owner 过滤；配额；404 hint 只回显自己的路由并限条数。

### 坑 9（第二轮）· 页面地址、登录、CORS 这三件事，都必须用真实浏览器/真实 curl 验

这轮的 P0 都是「代码看着对、接口也能通」但真实调用链断掉的例子：
- `curl http://.../mock/...` 404 是 nginx 配置，不是前端逻辑
- OPTIONS 404 是 CORS，curl 正常请求不会触发预检
- owner 隔离无法只靠单元测试证明，必须有双 owner 的真实 HTTP 请求

**修法/防复发**：e2e 同时覆盖「UI 展示的 URL 真的能调」「两个 owner 互相隔离」「OPTIONS 不写日志」「405 能拿到 Allow」，
并且用 pages.dev 域名分支验证静态镜像不再渲染表单。

### 坑 10（第二轮）· 删除按钮看着能点，其实 DELETE 一直 400

线上浏览器验收时发现：点「确认删除」后路由没消失，清空日志也没反应。查 nginx access log 才看到
`DELETE /api/routes/:id → 400`。原因是前端 `fetch` 对所有请求都加了 `Content-Type: application/json`，
而 DELETE 没有 body；Fastify 把「声明了 JSON 但 body 为空」当成错误拒绝。更糟的是，
本地 e2e 只验证了「取消删除」，没有真正点过「确认删除」。

**修法**：`requestJson` 只在确实有 body 时设置 `Content-Type`。e2e 新增真正的删除 + 清空日志断言。
**教训**：确认弹窗的取消路径不等于完成路径；**按钮的最终动作必须在真实环境跑一次**。
另外，HTTP 状态码不能只看 UI 有没有弹错，要去 access log 看实际请求。

## 部署与运维

### 后端进程管理

服务器上需要常驻跑一个 Node 进程。用 `systemd` 托管（仓库里是 `deploy/sc-api-mock.service`）：

```ini
[Unit]
Description=api-mock-studio backend
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/software-collection/api-mock
Environment=NODE_ENV=production
Environment=PORT=8114
Environment=DATA_DIR=/var/lib/api-mock-studio
Environment=APP_VERSION=0.2.0
ExecStart=/usr/local/bin/node --max-old-space-size=256 server/index.js
Restart=always
RestartSec=5
MemoryMax=256M

[Install]
WantedBy=multi-user.target
```

### nginx 反代

完整配置在 `deploy/nginx-mock-proxy.sh`。在 `software-collection.conf` 里需要：

```nginx
location = /tools/api-mock-studio/health {
    proxy_pass http://127.0.0.1:8114/health;
    access_log off;
}
location ^~ /tools/api-mock-studio/api/ {
    proxy_pass http://127.0.0.1:8114/api/;
    # ... Host / X-Forwarded-* / timeout
}
location ^~ /tools/api-mock-studio/mock/ {
    proxy_pass http://127.0.0.1:8114/mock/;
    # ...
}
# 兼容旧示例里的根路径；前端不依赖它
location ^~ /mock/ {
    proxy_pass http://127.0.0.1:8114/mock/;
    # ...
}
```

- 必须用 `^~`：配置里有 `location ~* \.(js|css)$`，否则 `/mock/...` 会被静态资源正则抢走
- `OPTIONS` 由后端处理，nginx 不需要额外配置；不要在这里把 `OPTIONS` 拦成 405
- 脚本幂等，重复执行不会重复插入

### 本轮部署步骤（实际执行）

```bash
# 1. 本机构建
pnpm --filter @sc/api-mock-studio build

# 2. 前端产物上传到服务器（只覆盖这个工具，不碰其它工具）
scp -r tools/api-mock-studio/dist/* prod:/var/www/software-collection/tools/api-mock-studio/

# 3. 后端 server 目录同步到 /opt/software-collection/api-mock/server/
# 4. 更新 systemd（如改了 service 文件）并重启
systemctl daemon-reload
systemctl restart sc-api-mock
systemctl is-active sc-api-mock

# 5. nginx 反代（含根 /mock/ 别名）
bash /root/nginx-mock-proxy.sh
```

### 部署后验收

```bash
curl -i http://180.76.227.104/tools/api-mock-studio/health
curl -i http://180.76.227.104/mock/users/42
curl -i -X OPTIONS http://180.76.227.104/mock/users/42 \
  -H 'Origin: http://localhost:5173' \
  -H 'Access-Control-Request-Method: GET'
```

- `/mock/users/42`：路由存在时 200；不存在时 404 JSON，**不是** HTML
- OPTIONS：204 + CORS 头，且日志数量不增加
- 管理 API 无 `X-Mock-Owner`：401
- e2e：`UI_BASE=http://127.0.0.1:4180/tools/api-mock-studio/ node scripts/e2e-api-mock.mjs`

### 静态镜像（Cloudflare Pages）

`pages.dev` 上只有前端。设计上走「只提示」分支：

- 用 `window.location.hostname.endsWith('.pages.dev')` 判断
- 不渲染表单/示例/日志，不发 `/api` 请求
- 完整版跳转地址优先读 `VITE_FULL_VERSION_URL`，未配置时回退到构建时写死的完整版 URL（唯一一处配置点）
- 构建命令：`VITE_FULL_VERSION_URL=https://你的域名/tools/api-mock-studio/ pnpm --filter @sc/api-mock-studio build`
  然后按项目 `build-site.mjs` / Pages 流程发布

## 面试表达（时间 + 动作 + 闭环 + 结果）

- **约 2.3 小时**完成第 5 个工具：Fastify 后端（CRUD + 真实 mock 服务 + 请求日志）
  + 前端管理台，23 单测 + 22 项端到端（含真实 HTTP）全绿。
- 这是**第一个带后端的工具**：补齐了 `/health`、结构化日志、全局错误处理、
  systemd 托管、nginx 反代、内存上限——PROJECT_GUIDE 规则 4 的"运维兜底"落在真服务上。
- 用真实 HTTP 测试抓到重构引入的 bug（`findRoute` 参数漏传 → 500）。
  **这类 bug 只有真跑接口才能发现**，编译、类型检查都拦不住。
- 第二轮拿到真实体验反馈后，补齐了 P0/P1/P2 共 17 项：owner 隔离、CORS/预检、405、
  方法白名单、中文错误、日志字段与增量轮询、PUT 编辑、导入导出、二次确认、模板增强；
  单测从 23 增到 63（后端 47 + 前端 16），e2e 从 22 增到 112。
- 安全边界：变量替换只做字符串替换不 eval；header 白名单过滤防响应拆分；请求头值不落日志。

## 我自己用了几次？

- [x] 第 1 次：2026-12-18，按清单逐项实测（建/删路由、延迟、状态码、路径参数、多表匹配、日志、CORS、鉴权），并把问题修进 0.2.0
- [ ] 第 2 次：

> 第 1 次暴露的 17 项问题见 CHANGELOG 0.2.0；故障复盘见 `docs/故障档案.md`。
