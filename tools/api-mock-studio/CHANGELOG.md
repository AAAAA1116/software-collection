# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.2.1] - 2026-12-18

**整站体检 P0 修复**（提交 `95dce47`，工时并入 `docs/耗时台账.md`「全站 v1.1」行）。
> 本条目为 2026-12-19 补记：改动当时已上线，但 CHANGELOG 停在 0.2.0——
> 教训见 `docs/故障档案.md`「修复已上线，留痕没跟上」。

### Added

- **MOCK-1 模板上下文扩展**：`{{...}}` 的取值来源从「只有路径参数」扩为
  **路径参数 > query > JSON body**（body 支持点号路径 `{{user.name}}`）——
  之前 `?q=hello` 里的 `{{q}}` 永远落空，模板卖点名不副实
- 页面文案同步说明取值优先级（响应体编辑器下方 hint）
- **X-1 无障碍**：接入 `LiveStatus`，操作提示（复制/创建/删除）同步播报给屏幕阅读器

### Changed

- **未知变量语义调整**：没有默认值的 `{{missing}}` 从「原样保留」改为**输出空串**。
  理由（工作单 M3）：把模板原文漏进响应体更像事故而不是特性。
  0.2.0 文档里写的「未定义变量保持原样」自此作废，以本条为准。

### Technical

- 后端单测 39 → **47**（query/body 上下文、点号路径、优先级、空串语义）
- 端到端 107 → **112 项**（新增 M1–M4 模板上下文断言 + 镜像页无障碍检查）

## [0.2.0] - 2026-12-18

第二轮：真实体验反馈后的 P0/P1/P2 加固。

### Security（P0）

- **按浏览器 owner 隔离数据**：localStorage 生成随机 owner key，请求头 `X-Mock-Owner`；
  路由、日志、编辑/删除全部按 owner 过滤；`owner` token 不作为响应或日志值返回
- **配额**：单 owner 默认 200 条、全局 1000 条（`MAX_ROUTES_PER_OWNER` / `MAX_ROUTES_GLOBAL` 可调），超限 429
- **无凭证访问被拒绝**：管理接口无 / 非法 owner → 401；匿名 404 不再回显全量路由表
- **404 hint 收敛**：只列调用者自己的路由，最多 5 条、限制总长度
- **日志脱敏**：记录请求头键名，不记录值；请求体截断 500 字符
- **CORS**：所有 mock 响应（含 404/405/4xx 错误）统一 `Access-Control-Allow-Origin: *`；
  支持自定义头回显、`Access-Control-Expose-Headers`

### Added

- **CORS 预检**：`OPTIONS /mock/*` 直接 204，带 `Access-Control-Allow-Methods` / `Allow-Headers`；不参与路由匹配、不记日志
- **405 Method Not Allowed**：路径命中但方法不命中时返回 405，`Allow` 同时放响应头和 JSON
- **PUT 路由编辑**：`PUT /api/routes/:id`；未传 headers 时保留原 headers；前端列表增加「编辑」回填
- **模板增强**：`{{name|默认值}}`、`{{now}}`、`{{uuid}}`；路径参数优先于内置变量；不 eval 的边界不变
- **日志字段**：`query`、`contentType`、`headerKeys`、`requestBody`、`requestBodyTruncated`、`durationMs`、`reason`
- **日志体验**：点行展开详情；「只看未命中」筛选；每页 20 条分页；每页轮询改增量（`sinceSeq` + epoch / `revision`）
- **试调参数输入**：路径参数不再写死 123，可为每个 `:param` 填值；空值回退 123
- **复制调用代码**：每条路由「复制 curl」；展开 fetch / axios 片段也可复制
- **导入 / 导出 JSON**：带 `version` 的导出文件；导入支持 `{routes}` 或裸数组，逐条创建并汇总失败原因
- **删除二次确认**：第一次点击只变「确认删除」，可取消
- **静态镜像精简**：pages.dev 分支只渲染引导条，不渲染表单/错例，也不发管理 API 请求
- **前端工具单测**：新增 `src/ui-utils.ts` 与 16 个测试

### Changed

- 前端 mock 地址改为 `location.origin + BASE + "/mock"` 动态拼接，不再写死 IP；复制/试调回显同步
- 页面明确提示「完整版仅 HTTP，HTTPS 页面请用 curl」；镜像页同样提示
- 完整版跳转地址支持 `VITE_FULL_VERSION_URL` 注入（唯一配置点）
- 错误处理器统一：非法 JSON → 「请求体不是合法 JSON」；过大/媒体类型等 4xx 也映射为中文
- 路由响应增加 `revision`，支持 `?revision=` 条件拉取
- 日志上限从 200 条提升到 1000 条（`MAX_LOG_ENTRIES`），前端保留最近 500 条
- 更新 nginx 反代脚本：保留子路径，同时加根 `/mock/` 兼容别名
- 版本 0.1.0 → 0.2.0；`/health` 默认 version 同步

### Fixed

- 页面展示 `/mock/...` 但 nginx 只反代 `/tools/api-mock-studio/mock/`，导致展示地址 404
- method 白名单只在前端下拉框、API 直连可创建 `FOO` 死路由
- 缺少 CORS 导致跨源前端请求（localhost:5173 / pages.dev）被浏览器拦截
- 方法不匹配误报 404，无法区分「路径不存在」与「方法不对」
- 日志字段过少、无法判断请求是否带 query / body / 自定义头 / 实际耗时
- 试调路径参数写死 123，无法验证不同参数值
- 删除路由无二次确认
- 页面多处硬编码 IP / 示例地址（现在只有镜像页的完整版配置回退保留一处）
- **空 JSON 体导致前端删路由 / 清空日志 400**：`requestJson` 对没有 body 的 DELETE 也强制带
  `Content-Type: application/json`，Fastify 按空 JSON 体拒绝；现在只有真的有 body 才带 Content-Type。
  这个 bug 是线上浏览器验收时才发现的：本地 e2e 只测了「取消删除」，没点过真正的删除

### Technical

- 后端单测 23 → 47（其中本条目 39 → **47**）；前端纯逻辑单测 16；e2e 22 → **112**
  （0.2.0 记为 107，当晚体检轮与 12-19 补强后实跑为 112）
- 后端仍无新增运行时依赖；内存上限 256MB 不变
- 前端产物 251KB / gzip 78KB（限制 ≤ 300KB）

### Known Limitations

- **仍无账号/团队共享**：owner key 是浏览器 bearer 凭证，不是登录；清 localStorage / 换浏览器会失去管理权限；
  需要团队共享时需再加 admin token 或账号体系，本轮按 P0 建议选择 owner 隔离
- **配额不是速率限制**：换 owner key 可以绕过单 owner 配额，全局 1000 条是兜底；没有加 `limit_req` / 自动清道夫
- **仍只有 HTTP**：没有域名/证书，443 未启用；HTTPS 页面无法直接 fetch，页面已明确提示用 curl。
  启用 HTTPS 需要域名 + Let's Encrypt，属于外部依赖
- 日志在内存，重启清空；数据文件仍是 JSON，不适合高并发写
- 导入是逐条创建，不做事务回滚 / OpenAPI 解析
- 不做 GraphQL / WebSocket mock
- 路径参数只支持 `:name`，不支持正则路由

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