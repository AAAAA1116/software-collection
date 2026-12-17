# Hello Tool

> Stage 0 用来验证流水线的空壳：真域名、真 CI、真 /health。

## 在线地址

- 线上：https://example.com/tools/hello-tool/（**占位，第一次真部署后替换成你的域名**）
- 源码：https://github.com/TODO/software_collection/tree/main/tools/hello-tool

> 这个工具没有真实业务价值，它的价值是**证明整条链路是通的**：
> monorepo 构建 → 静态产物 → Docker → Nginx → 公网 200 → `/health` 返回 ok。
> 保留在 `/lab` 归档页，当流水线的冒烟测试用例。

## 痛点

无真实痛点。它是 Stage 0 的产物，用来回答一个问题：
**"从 `git init` 到公网能访问，中间到底有多少个坑？"**

答案（这就是它的产出）：
1. 子路径部署（`base: '/tools/xxx/'`）忘了配 → 资源全 404
2. 后端 `pino-pretty` 没进依赖 → 启动即崩
3. Nginx 没配 SPA fallback → 刷新页面 404

## 真实耗时

| 环节 | 耗时 |
|---|---|
| 需求 + spec | 0.3 小时 |
| 开发（脚手架 + 骨架） | 1.5 小时 |
| 调试 + 部署 | 1.2 小时 |
| **合计** | **3 小时** |

> 数据来源：`docs/耗时台账.md`。

## 技术栈

- 前端：Vite + React + TypeScript（静态构建，产物 ~230KB / gzip 72KB）
- 后端：Node + Fastify（含 `/health`、结构化日志、全局错误处理）
- 共享底座：`@sc/ui`（设计 token + ToolShell + ErrorBoundary）

## AI 第一版哪里挂了，我怎么修的

**坑 1：`@sc/ui` 子路径导入解析失败**

AI 第一版在 `vite.config.ts` 里加了 `resolve.alias`，把 `@sc/ui` 硬指向 `packages/ui/src/index.ts`。
结果 `import '@sc/ui/tokens.css'` 被解析成 `.../src/index.ts/tokens.css` —— 把文件当目录拼了。

修法：**删掉别名**，让 pnpm workspace 链接按 `package.json` 的 `exports` 字段解析。
这暴露了一个认知：alias 会劫持所有子路径导入，在 workspace 场景下是负资产。

**坑 2：`spawnSync EPERM`**

esbuild 的 postinstall 用 `spawnSync` 校验二进制，在受限环境下被拒。
判断：平台二进制包（`@esbuild/win32-x64`）已随依赖下载，校验只是保险，
于是改用 `ignoredBuiltDependencies` + `--ignore-scripts`，实测二进制版本正常。

**坑 3：后端启动即崩**

`pino-pretty` 只写在 logger 配置里，没写进 `dependencies`。开发环境用了 `transport.target`，
Node 找不到模块直接抛 `unable to determine transport target`。
修法：显式加依赖，并区分生产/开发两种 logger 形态（生产输出纯 JSON，便于采集）。

## 部署与运维

```bash
# 构建
pnpm --filter @sc/hello-tool build

# 后端（生产）
NODE_ENV=production PORT=8080 node --max-old-space-size=256 server/index.js

# 健康检查
curl http://127.0.0.1:8080/health
# → {"ok":true,"service":"hello-tool","uptimeSec":5,"version":"0.1.0"}
```

- 日志：结构化 JSON 输出到 stdout，由 Docker 采集并轮转
- 自动重启：`restart: unless-stopped`
- 内存上限：容器 256MB，防止单服务吃满 2G 机器

## 面试表达（时间 + 动作 + 闭环 + 结果）

- **3 小时**内从零搭起 monorepo 与部署流水线，产出可公网访问的完整服务，
  带 `/health`、结构化日志与内存上限，成为后续所有工具的模板。
- 沉淀出 `pnpm new:tool` 脚手架：**新工具从 0 到可跑从数小时压到 0.1 秒生成 + 10 分钟改造**。
- 期间定位并修复 3 个链路级问题（子路径 404、依赖缺失致启动崩溃、workspace 别名劫持），
  每一个都写进了模板，后续工具不再复发。