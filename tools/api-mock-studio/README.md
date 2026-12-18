# API Mock 工作室

> 把接口约定变成可用的 mock 服务：写几个响应模板，立刻拿到可调用的地址——前端不用等后端。

**第 5 个工具，带真实后端**。前 4 个都是纯静态；这个补齐「后端 + /health + 服务进程」这条线。

## 在线地址

- **前端**：https://software-collection.pages.dev/tools/api-mock-studio/
- **后端 mock 服务**：http://180.76.227.104/tools/api-mock-studio/mock/（走服务器，Cloudflare Pages 只托管静态）
- **健康检查**：http://180.76.227.104/tools/api-mock-studio/health

> ⚠️ 前端托管在 CF Pages（静态），后端在自建服务器——这是有意的：
> CF Pages 只有静态文件，mock 服务必须跑在能监听端口的进程上。

## 痛点

- 后端接口还没好，前端要联调 → 只能硬编码假数据
- 假数据写死在组件里，后端格式一变，前端全得改
- 想测「接口慢会怎样」「报错时页面怎样」→ 没法测

## 这个工具做什么

1. 在界面上配路由：`GET /users/:id` → 返回什么 JSON、什么状态码、延迟多久
2. 立刻拿到一个**真能 curl 的地址**：`/mock/users/42`
3. 响应体里可以写 `{{id}}`，会被路径参数替换
4. 看最近的请求日志（谁、什么时候、调了什么、命中没）

## 真实耗时

| 环节 | 耗时 |
|---|---|
| 需求 + spec | 0.2 小时 |
| 后端（Fastify：CRUD + mock 服务 + 日志） | 0.7 小时 |
| 纯逻辑抽离 + 23 个单测 | 0.3 小时 |
| 前端界面 | 0.5 小时 |
| 端到端（22 项，含真实 HTTP） | 0.3 小时 |
| 部署（nginx 反代 + 进程管理） | 0.3 小时 |
| **合计** | **约 2.3 小时** |

## 技术栈

- **前端**：Vite + React + TypeScript（静态）
- **后端**：Node + Fastify 5（单进程）
- **存储**：JSON 文件（`data/routes.json`），重启可恢复
- **测试**：23 个单测（纯逻辑）+ 22 项端到端（15 后端 HTTP + 7 前端）
- 后端内存上限：`--max-old-space-size=256`

### 为什么不用数据库

单人工具，路由数 ≤ 200 条。JSON 文件够用且零运维。
真要上去（比如多人协作）再换数据库——现在换是过度设计。

## 后端 API

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/tools/api-mock-studio/health` | 健康检查（含路由数、uptime） |
| GET | `/tools/api-mock-studio/api/routes` | 列出路由 |
| POST | `/tools/api-mock-studio/api/routes` | 新建（校验 method/path/status/delay） |
| DELETE | `/tools/api-mock-studio/api/routes/:id` | 删除 |
| GET | `/tools/api-mock-studio/api/logs` | 最近请求日志 |
| DELETE | `/tools/api-mock-studio/api/logs` | 清空日志 |
| **ALL** | `/tools/api-mock-studio/mock/*` | **对外 mock 服务（核心）** |

## 关键设计

### 路径匹配：精确优先于参数

`routes` 里同时有 `GET /users/me` 和 `GET /users/:id` 时：

- 请求 `/users/me` → 命中**精确**的那条
- 请求 `/users/42` → 命中参数路由，`params.id = "42"`

参数少的优先（所以 `/users/:id/posts/:postId` 不会被错配成 `/users/:id`）。

### 变量替换：只做字符串替换，不 eval

```
响应体：{ "id": "{{id}}", "name": "mock" }
请求：  /mock/users/42
响应：  { "id": "42", "name": "mock" }
```

**安全边界**：不支持 `{{id * 2}}` 这种表达式——那会需要 eval。
用户能控制响应体内容，如果不限制就等于开放远程代码执行。

### header 清洗

`content-length` / `transfer-encoding` / `connection` / `set-cookie`
这四个 header 会被忽略——它们会导致响应拆分或安全风险。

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

**教训**：子路径部署有三个地方都会出问题——
构建的 `base`、前端请求的路径、nginx 的反代路径。**三个都要对上**。

### 坑 3 · preview 模式也要配代理

`vite preview` 用的是 `preview.proxy` 而不是 `server.proxy`。
只配了 `server.proxy`，本地预览能打开但请求全 500。

**修法**：两处都配（`server.proxy` + `preview.proxy`）。

### 坑 4 · e2e 后端端口和 preview 代理不一致

e2e 脚本起后端在 8119，但 preview 代理指向 8113 → 前端请求 500。
**修法**：统一端口，或让 e2e 读环境变量。

## 部署与运维

### 后端进程管理

服务器上需要常驻跑一个 Node 进程。用 `systemd` 托管：

```bash
# /etc/systemd/system/sc-api-mock.service
[Unit]
Description=api-mock-studio backend
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/software-collection/api-mock-studio
Environment=NODE_ENV=production
Environment=PORT=8114
Environment=DATA_DIR=/var/lib/api-mock-studio
ExecStart=/usr/bin/node --max-old-space-size=256 server/index.js
Restart=always
RestartSec=5
MemoryMax=256M

[Install]
WantedBy=multi-user.target
```

### nginx 反代

在 `software-collection.conf` 加：

```nginx
location /tools/api-mock-studio/ {
    # 先看静态文件（前端产物）
    try_files $uri $uri/ /tools/api-mock-studio/index.html;
}

# 后端路径单独转发到 Node（注意末尾斜杠做路径剥离）
location /tools/api-mock-studio/api/ {
    proxy_pass http://127.0.0.1:8114/api/;
    proxy_read_timeout 60s;
}
location /tools/api-mock-studio/mock/ {
    proxy_pass http://127.0.0.1:8114/mock/;
    proxy_read_timeout 60s;
}
location = /tools/api-mock-studio/health {
    proxy_pass http://127.0.0.1:8114/health;
    access_log off;
}
```

## 面试表达（时间 + 动作 + 闭环 + 结果）

- **约 2.3 小时**完成第 5 个工具：Fastify 后端（CRUD + 真实 mock 服务 + 请求日志）
  + 前端管理台，23 单测 + 22 项端到端（15 项是真实 HTTP 调用）全绿。
- 这是**第一个带后端的工具**：补齐了 `/health`、结构化日志、全局错误处理、
  systemd 托管、nginx 反代、内存上限——PROJECT_GUIDE 规则 4 的"运维兜底"落在真服务上。
- 用真实 HTTP 测试抓到重构引入的 bug（`findRoute` 参数漏传 → 500）。
  **这类 bug 只有真跑接口才能发现**，编译、类型检查都拦不住。
- 安全边界：变量替换只做字符串替换不 eval；header 白名单过滤防响应拆分。

## 我自己用了几次？

- [ ] 第 1 次：
- [ ] 第 2 次：

> 刚上线。
