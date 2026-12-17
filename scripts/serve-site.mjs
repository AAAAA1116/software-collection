#!/usr/bin/env node
/**
 * 本地静态服务器 —— 精确模拟 Cloudflare Pages / Nginx 的分发行为
 *
 * 用法：node scripts/serve-site.mjs [port]
 *
 * 为什么需要它：
 *   "构建成功" 不等于 "部署后能点开"。本地 vite preview 用的是 dev
 *   服务器的行为，和 CDN 不一样。这个脚本按真实静态托管规则来：
 *   - 目录请求 → 找 index.html
 *   - 缺文件 → 404.html
 *   - 带 hash 的静态资源 → 长缓存头
 *   - index.html → 不缓存
 *   用它验证门户链接、子路径、刷新子路由是否都正常。
 */

import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, extname, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', 'site')
const PORT = Number(process.argv[2] ?? 4180)

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
}

const HASHED = /-[A-Za-z0-9_]{8,}\.(js|css|woff2?|png|jpg|svg)$/

async function tryFile(p) {
  try {
    const s = await stat(p)
    if (s.isFile()) return s
  } catch {
    // 不存在
  }
  return null
}

const server = createServer(async (req, res) => {
  const started = Date.now()
  const url = new URL(req.url ?? '/', `http://${req.headers.host}`)
  let pathname = decodeURIComponent(url.pathname)

  // 安全：阻止目录穿越
  if (pathname.includes('..')) {
    res.writeHead(400).end('bad request')
    return
  }

  let filePath = join(ROOT, pathname)
  let s = await tryFile(filePath)

  // 目录 → index.html
  if (!s) {
    const asIndex = await tryFile(join(filePath, 'index.html'))
    if (asIndex) {
      // 和 CF/Nginx 一致：目录不带斜杠时重定向
      if (!pathname.endsWith('/')) {
        res.writeHead(301, { Location: pathname + '/' }).end()
        return
      }
      filePath = join(filePath, 'index.html')
      s = asIndex
    }
  }

  // SPA fallback：工具子路径下的深层路径回退到该工具的 index.html
  if (!s) {
    const m = pathname.match(/^(\/tools\/[^/]+\/)/)
    if (m) {
      const fallback = join(ROOT, m[1], 'index.html')
      const st = await tryFile(fallback)
      if (st) {
        filePath = fallback
        s = st
      }
    }
  }

  // 最终 404
  if (!s) {
    const notFound = await tryFile(join(ROOT, '404.html'))
    if (notFound) {
      const body = await readFile(join(ROOT, '404.html'))
      res.writeHead(404, {
        'Content-Type': MIME['.html'],
        'Cache-Control': 'no-cache',
      })
      res.end(body)
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('404 Not Found')
    }
    console.log(`\x1b[31m404\x1b[0m ${pathname}`)
    return
  }

  const ext = extname(filePath).toLowerCase()
  const body = await readFile(filePath)

  // 缓存策略：带 hash 的永久缓存，html 不缓存
  const cacheControl = HASHED.test(filePath)
    ? 'public, max-age=31536000, immutable'
    : 'no-cache, must-revalidate'

  res.writeHead(200, {
    'Content-Type': MIME[ext] ?? 'application/octet-stream',
    'Cache-Control': cacheControl,
    'Content-Length': body.length,
  })
  res.end(body)

  console.log(
    `\x1b[32m200\x1b[0m ${String(Date.now() - started).padStart(4)}ms ${pathname}`,
  )
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`
静态服务器已启动（模拟 Cloudflare Pages / Nginx 行为）
  http://127.0.0.1:${PORT}/
  根目录: site/
`)
})