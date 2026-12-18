#!/usr/bin/env node
/**
 * 工具脚手架生成器
 *
 * 用法：
 *   pnpm new:tool <slug> --name "工具中文名" --summary "一句话说明" [--backend]
 *
 * 例：
 *   pnpm new:tool env-doctor --name "环境体检" --summary "重装系统后快速复原开发环境" --backend
 *
 * 它做的事（这就是「30 秒一个工具」的物质基础）：
 *   1. 生成 tools/<slug>/ 完整工程（Vite + React + TS）
 *   2. 预置 ErrorBoundary、loading、空状态、错误提示 —— 满足 PROJECT_GUIDE 规则 4
 *   3. 生成 README.md / CHANGELOG.md / specs/spec.md —— 满足规则 2、3
 *   4. 自动登记到 apps/hub/src/tools.manifest.json —— 门户立刻可见
 *   5. --backend 时额外生成 Node 服务 + /health + Dockerfile
 */

import { mkdir, writeFile, readFile, access } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')

// ---------- 参数解析 ----------
function parseArgs(argv) {
  const positional = []
  const flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      const key = arg.slice(2)
      if (key === 'backend') {
        flags.backend = true
      } else {
        flags[key] = argv[++i]
      }
    } else {
      positional.push(arg)
    }
  }
  return { slug: positional[0], flags }
}

const { slug, flags } = parseArgs(process.argv.slice(2))

if (!slug) {
  console.error(`
用法: pnpm new:tool <slug> --name "中文名" --summary "一句话说明" [--backend]

  slug     必填，kebab-case，如 env-doctor
  --name   工具显示名
  --summary 一句话说明它解决什么
  --backend 生成带 Node 服务的版本（含 /health）
`)
  process.exit(1)
}

if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(slug)) {
  console.error(`✗ slug 必须是 kebab-case（小写字母数字 + 连字符）: ${slug}`)
  process.exit(1)
}

const displayName = flags.name || slug
const summary = flags.summary || '一句话说明这个工具解决什么痛点。'
const withBackend = Boolean(flags.backend)
const today = new Date().toISOString().slice(0, 10)

const toolDir = join(ROOT, 'tools', slug)

// ---------- 防重复 ----------
try {
  await access(toolDir)
  console.error(`✗ tools/${slug} 已存在，换个 slug 或先删掉它。`)
  process.exit(1)
} catch {
  // 不存在，继续
}

// ---------- 模板文件 ----------
const files = {}

files['package.json'] = JSON.stringify(
  {
    name: `@sc/${slug}`,
    version: '0.1.0',
    private: true,
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'tsc -b && vite build',
      preview: 'vite preview',
      ...(withBackend ? { 'dev:server': 'node --watch server/index.js', start: 'node server/index.js' } : {}),
    },
    dependencies: {
      '@sc/ui': 'workspace:*',
      react: '^19.0.0',
      'react-dom': '^19.0.0',
      ...(withBackend ? { fastify: '^5.2.0', 'pino-pretty': '^13.0.0' } : {}),
    },
    devDependencies: {
      '@types/react': '^19.0.0',
      '@types/react-dom': '^19.0.0',
      '@vitejs/plugin-react': '^4.3.4',
      typescript: '^5.7.2',
      vite: '^6.0.7',
    },
  },
  null,
  2,
) + '\n'

files['vite.config.ts'] = `import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  /** base 必须是 /tools/<slug>/，否则部署到子路径后资源 404 */
  base: '/tools/${slug}/',
  plugins: [react()],
  // 不设 @sc/ui 别名：交给 pnpm workspace 按 package.json exports 解析，
  // 这样 '@sc/ui' 和 '@sc/ui/tokens.css' 都能正确落到文件。
  server: {
    port: ${5300 + Math.floor(Math.random() * 400)},
    host: true,${withBackend ? `
    proxy: { '/api': 'http://127.0.0.1:${8100 + Math.floor(Math.random() * 400)}' },` : ''}
  },
  build: { outDir: 'dist', sourcemap: false },
})
`

files['tsconfig.json'] = JSON.stringify(
  {
    extends: '../../tsconfig.base.json',
    include: ['src', 'vite.config.ts'],
  },
  null,
  2,
) + '\n'

files['index.html'] = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <title>${displayName} · 软件集</title>
    <meta name="description" content="${summary}" />
    <!-- 内嵌 SVG 图标：不加的话浏览器会去请求 /favicon.ico 并报 404，污染 console -->
    <link
      rel="icon"
      href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E%3Crect width='32' height='32' rx='7' fill='%233b82f6'/%3E%3Cpath d='M9 11h14M9 16h14M9 21h9' stroke='white' stroke-width='2.4' stroke-linecap='round'/%3E%3C/svg%3E"
    />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`

files['src/main.tsx'] = `import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@sc/ui/tokens.css'
import '@sc/ui/base.css'
import { ErrorBoundary } from '@sc/ui'
import { App } from './App'

const rootEl = document.getElementById('root')
if (!rootEl) throw new Error('找不到 #root 挂载点')

createRoot(rootEl).render(
  <StrictMode>
    {/* ErrorBoundary 是硬性要求：不许白屏 */}
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)
`

files['src/App.tsx'] = `import { useState } from 'react'
import { ToolShell, toMessage, formatDuration } from '@sc/ui'

/* ============================================================
   ${displayName}
   ${summary}

   待办（开工前先写 specs/spec.md，别急着写代码）：
   - [ ] 把 core.ts 里的 run() 换成真实逻辑
   - [ ] 覆盖错误路径：空输入 / 超长输入 / 网络失败
   - [ ] 手机上试一遍
   ============================================================ */

export function App() {
  const [input, setInput] = useState('')
  const [output, setOutput] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState<number | null>(null)

  async function handleRun() {
    // 输入校验是规则 4 的一部分，不许省
    if (!input.trim()) {
      setError('先输入点内容')
      return
    }

    setError(null)
    setBusy(true)
    setOutput(null)
    const started = performance.now()

    try {
      const { run } = await import('./core')
      const result = await run(input)
      setOutput(result)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setElapsed(performance.now() - started)
      setBusy(false)
    }
  }

  return (
    <ToolShell
      title="${displayName}"
      subtitle="${summary}"
      slug="${slug}"
      sourceUrl="https://github.com/TODO/software_collection/tree/main/tools/${slug}"
    >
      <div className="sc-stack">
        <div>
          <label className="sc-label" htmlFor="sc-input">
            输入
          </label>
          <textarea
            id="sc-input"
            className="sc-textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="在这里粘贴 / 输入…"
            aria-invalid={Boolean(error)}
          />
          {error && (
            <p className="sc-error-text" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="sc-row">
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            onClick={handleRun}
            disabled={busy}
          >
            {busy ? '处理中…' : '开始'}
          </button>
          {output !== null && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost"
              onClick={() => {
                setInput('')
                setOutput(null)
                setError(null)
                setElapsed(null)
              }}
            >
              清空
            </button>
          )}
          {elapsed !== null && (
            <span className="sc-muted sc-mono" style={{ fontSize: 'var(--sc-text-xs)' }}>
              耗时 {formatDuration(elapsed)}
            </span>
          )}
        </div>

        {/* 加载态 */}
        {busy && (
          <div className="sc-stack" aria-live="polite">
            <div className="sc-skeleton" style={{ height: 20, width: '60%' }} />
            <div className="sc-skeleton" style={{ height: 20, width: '85%' }} />
            <div className="sc-skeleton" style={{ height: 20, width: '40%' }} />
          </div>
        )}

        {/* 空状态 */}
        {!busy && output === null && !error && (
          <div className="sc-empty">
            <strong>还没有结果</strong>
            <p style={{ fontSize: 'var(--sc-text-sm)' }}>
              填好上面的输入，点「开始」。
            </p>
          </div>
        )}

        {/* 结果 */}
        {output !== null && !busy && (
          <div>
            <label className="sc-label">结果</label>
            <pre
              className="sc-textarea"
              style={{ whiteSpace: 'pre-wrap', margin: 0 }}
            >
              {output}
            </pre>
          </div>
        )}
      </div>
    </ToolShell>
  )
}
`

files['src/core.ts'] = `/* ============================================================
   核心逻辑 —— 面试官真正会看的部分
   把它写成纯函数，方便写测试（旗舰项目必须有测试）
   ============================================================ */

/** 最小可用的占位实现：把输入原样返回，并附一行说明 */
export async function run(input: string): Promise<string> {
  const trimmed = input.trim()

  // 边界：超长输入
  if (trimmed.length > 200_000) {
    throw new Error('输入太长了（超过 20 万字符），先切小一点')
  }

  return \`收到 \${trimmed.length} 个字符：\\n\${trimmed}\`
}
`

files['src/vite-env.d.ts'] = '/// <reference types="vite/client" />\n'

// ---------- README（规则 2） ----------
files['README.md'] = `# ${displayName}

> ${summary}

## 在线地址

<!-- 上线后填这里，没填就不算交付完成 -->
- 线上：TODO
- 源码：https://github.com/TODO/software_collection/tree/main/tools/${slug}

## 痛点

<!-- 写你真实被烦到的场景，不要写"提升效率"这种空话 -->
TODO

## 真实耗时

| 环节 | 耗时 |
|---|---|
| 需求 + spec | TODO |
| 开发 | TODO |
| 调试 + 部署 | TODO |
| **合计** | **TODO 小时** |

> 数据来源：\`docs/耗时台账.md\`，不许估。

## 技术栈

${withBackend ? '- 前端：Vite + React + TypeScript（静态构建）\n- 后端：Node + Fastify（含 `/health`）' : '- Vite + React + TypeScript（纯静态，无后端）'}
- 共享底座：\`@sc/ui\`（设计 token + ToolShell + ErrorBoundary）

## AI 第一版哪里挂了，我怎么修的

<!-- 这一节是面试必问项，必须写具体 -->
TODO

## 部署与运维

<!-- 怎么部署、日志在哪看、挂了怎么重启 -->
TODO

## 面试表达（时间 + 动作 + 闭环 + 结果）

<!-- 完成后提炼 2–3 条，直接可放简历 -->
- TODO
`

files['CHANGELOG.md'] = `# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [Unreleased]

## [0.1.0] - ${today}

### Added
- 脚手架生成，基础骨架就绪
`

// ---------- spec（规则 3） ----------
files['specs/spec.md'] = `# ${slug} · Spec

> 开工前先写这份文件。规则 3 说得很清楚：**这是"AI 写的，你干了啥"的唯一硬证据。**

## 1. 原始需求（我当时那句模糊的话，原样保留）

<!-- 不要美化，就写你当时脑子里想的那句口语 -->
TODO

## 2. 模块拆分

<!-- 我把它翻译成了哪几个部分，各自的边界在哪 -->
| 模块 | 职责 | 边界（不做什么） |
|---|---|---|
| TODO | TODO | TODO |

## 3. 约束（红线）

- 内存：2G 服务器，常驻服务 ≤ 900MB
- TODO: 性能 / 安全 / 成本上的其他红线

## 4. 否决记录（最值钱的一节）

| AI 提出的方案 | 我为什么否掉 | 替代方案 |
|---|---|---|
| TODO | TODO | TODO |

---

## 验收对照（PROJECT_GUIDE §4）

- [ ] 线上地址能打开，手机 4G 也正常
- [ ] 首屏 1 秒出内容，免登录可试用
- [ ] 错误路径有提示（空/超长/超时/脏数据）
- [ ] README 完整（真实耗时 + 踩坑 + 运维）
- [ ] CHANGELOG 有首版记录
- [ ] 本节有否决记录
- [ ] 已登记 docs/耗时台账.md
- [ ] 已加入 tools.manifest.json
- [ ] 真实使用过，并记录了使用中发现的问题（有反馈 → 修复 → 回归测试）
`

// ---------- 可选后端 ----------
if (withBackend) {
  files['server/index.js'] = `import Fastify from 'fastify'

/* ============================================================
   ${slug} 后端
   规则 4：必须有 /health、结构化日志、全局错误捕获
   ============================================================ */

const app = Fastify({
  // 结构化日志：线上排障靠它，不靠 console.log
  // 生产环境输出纯 JSON（方便 grep / 采集），开发环境用人话格式
  logger:
    process.env.NODE_ENV === 'production'
      ? { level: process.env.LOG_LEVEL ?? 'info' }
      : {
          level: process.env.LOG_LEVEL ?? 'info',
          transport: { target: 'pino-pretty', options: { translateTime: 'HH:MM:ss' } },
        },
})

const startedAt = Date.now()

/** 健康检查 —— 部署脚本和监控都打这个 */
app.get('/health', async () => ({
  ok: true,
  service: '${slug}',
  uptimeSec: Math.round((Date.now() - startedAt) / 1000),
  version: process.env.APP_VERSION ?? '0.1.0',
}))

/** 业务接口：换成你的真实逻辑 */
app.post('/api/run', async (request) => {
  const { input } = request.body ?? {}
  if (typeof input !== 'string' || !input.trim()) {
    const err = new Error('input 不能为空')
    err.statusCode = 400
    throw err
  }
  return { ok: true, output: \`收到 \${input.length} 个字符\` }
})

/** 全局错误处理：不许把堆栈漏给前端 */
app.setErrorHandler((error, request, reply) => {
  const status = error.statusCode ?? 500
  if (status >= 500) request.log.error({ err: error }, '请求处理失败')
  reply.status(status).send({
    ok: false,
    message: status >= 500 ? '服务器开小差了，稍后再试' : error.message,
  })
})

const port = Number(process.env.PORT ?? ${8100 + Math.floor(Math.random() * 400)})
await app.listen({ port, host: '0.0.0.0' })
app.log.info(\`${slug} listening on \${port}\`)
`

  files['Dockerfile'] = `# 多阶段构建：产物小，2G 机器友好
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json pnpm-lock.yaml* ./
RUN corepack enable && pnpm install --frozen-lockfile=false
COPY . .
RUN pnpm build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/dist ./dist
COPY server ./server
COPY package.json ./
RUN corepack enable && pnpm install --prod --frozen-lockfile=false

EXPOSE 8080
# 健康检查：容器挂了 Docker 会自动重启
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \\
  CMD node -e "fetch('http://127.0.0.1:8080/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 内存上限：单服务不超过 256MB，给 2G 机器留余量
CMD ["node", "--max-old-space-size=256", "server/index.js"]
`
}

// ---------- 写文件 ----------
for (const [rel, content] of Object.entries(files)) {
  const full = join(toolDir, rel)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content, 'utf8')
}

// ---------- 登记到门户 ----------
const manifestPath = join(ROOT, 'apps/hub/src/tools.manifest.json')
let manifest
try {
  manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
} catch {
  manifest = { owner: 'TODO', updatedAt: today, tools: [] }
}

if (!manifest.tools.some((t) => t.slug === slug)) {
  manifest.tools.push({
    slug,
    name: displayName,
    summary,
    status: 'building',
    featured: false,
    flagship: false,
    url: '',
    source: `https://github.com/TODO/software_collection/tree/main/tools/${slug}`,
    pain: 'TODO: 一句话写清痛点',
    hours: 0,
    stack: withBackend ? ['Vite', 'React', 'Fastify'] : ['Vite', 'React'],
    tags: ['TODO'],
  })
  manifest.updatedAt = today
  await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  console.log(`✓ 已登记到门户 manifest`)
}

// ---------- 提示 ----------
console.log(`
✓ 已生成 tools/${slug}/
${withBackend ? '  ├── server/        (Node 服务 + /health)\n  ├── Dockerfile     (多阶段构建，内存限制 256MB)\n' : ''}  ├── src/           (App.tsx / core.ts)
  ├── README.md      (规则 2：必须填满，尤其"AI 第一版哪里挂了")
  ├── CHANGELOG.md
  └── specs/spec.md  (规则 3：尤其"否决记录")

下一步（顺序别反）：
  1. 填 specs/spec.md 的模块拆分和否决记录   ← 先想清楚
  2. 改 src/core.ts 写真实逻辑
  3. pnpm --filter @sc/${slug} dev
  4. 部署后回来填 README 的在线地址和真实耗时
`)