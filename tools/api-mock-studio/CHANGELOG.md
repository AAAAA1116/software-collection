# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.0] - 2026-12-18

首个可用版本，已上线。**第一个带后端的工具**。

### Added

- **后端（Fastify）**：
  - 路由 CRUD：`GET/POST /api/routes`、`DELETE /api/routes/:id`
  - 真实 mock 服务：`ALL /mock/*` —— 可被 curl / Postman / 移动端直接调用
  - 请求日志：最近 200 条，记录命中与否
  - `/health`：含 uptime、路由数
  - 全局错误处理（不泄漏堆栈）
- **路径匹配**：`/users/:id` 参数、`/users/:id/posts/:postId` 多参数；
  **精确匹配优先于参数匹配**
- **变量替换**：响应体里的 `{{id}}` 被路径参数替换（支持嵌套对象/数组）
- **状态注入**：自定义状态码（100–599）、延迟（0–10000ms）
- **安全边界**：变量替换只做字符串替换不 eval；header 清洗（剔除 content-length /
  transfer-encoding / connection / set-cookie）；输入校验（path 必须以 / 开头、status 范围）
- **前端管理台**：新建路由、列表、试调、请求日志、错误提示
- **持久化**：`data/routes.json`，重启可恢复；上限 200 条路由

### Technical

- 23 个单元测试（**纯逻辑抽到 `server/lib.js`**：路径匹配、变量替换、header 清洗、
  路由查找优先级）
- 22 项端到端（15 项真实 HTTP 后端 + 7 项前端 UI）
- 后端单进程，内存上限 256MB（`--max-old-space-size=256`）
- 前端 236KB / gzip 74KB

### Fixed（开发中踩的坑）

- **重构后调用处未同步**：`findRoute(routes, method, urlPath)` 被传成 2 个参数 →
  `routes.filter is not a function` → 所有 mock 请求 500（真实 HTTP 测试抓到的）
- **子路径部署**：前端 `fetch('/api/...')` 落到站点根 → 改用 `import.meta.env.BASE_URL`
- **preview 缺代理**：只配了 `server.proxy`，`vite preview` 不生效 → 补 `preview.proxy`
- **e2e 端口不一致**：e2e 后端 8119 vs preview 代理 8113 → 统一

### Known Limitations

- 单人工具，**无账号/权限**（谁能访问就有写权限）
- 不做 GraphQL / WebSocket mock
- 不做 OpenAPI 导入（手动配）
- 数据是 JSON 文件，**不适合多人并发写**
- 路径参数只支持 `:name` 形式，不支持正则路由
- 前端在 CF Pages、后端在自建服务器（跨域由 nginx 同源反代解决）