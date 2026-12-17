#!/usr/bin/env node
/**
 * 组装统一发布目录
 *
 * 用法：node scripts/build-site.mjs
 *
 * 产出：site/
 *   ├── index.html            ← 门户
 *   ├── assets/               ← 门户资源
 *   └── tools/<slug>/         ← 每个工具
 *       ├── index.html
 *       └── assets/
 *
 * 为什么需要这一步：
 *   门户里的卡片链到 `/tools/ddl-board/`。如果每个工具单独建一个
 *   Cloudflare Pages 项目，这个路径不存在，点进去就是 404。
 *   所以统一组装成一个目录，门户和工具保持同样的相对路径结构，
 *   CF Pages 和 Nginx 都能直接吃。
 */

import { readdir, cp, rm, mkdir, access, stat } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const SITE = join(ROOT, 'site')

const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const DIM = '\x1b[2m'
const RESET = '\x1b[0m'

async function exists(p) {
  try {
    await access(p)
    return true
  } catch {
    return false
  }
}

// ---------- 清理 ----------
await rm(SITE, { recursive: true, force: true })
await mkdir(SITE, { recursive: true })

// ---------- 门户 ----------
const hubDist = join(ROOT, 'apps/hub/dist')
if (!(await exists(join(hubDist, 'index.html')))) {
  console.error(`${RED}✗${RESET} 门户没构建。先跑：pnpm --filter @sc/hub build`)
  process.exit(1)
}
await cp(hubDist, SITE, { recursive: true })
console.log(`${GREEN}✓${RESET} 门户 → site/`)

// ---------- 工具 ----------
const toolsDir = join(ROOT, 'tools')
let toolDirs = []
try {
  const entries = await readdir(toolsDir, { withFileTypes: true })
  toolDirs = entries.filter((e) => e.isDirectory()).map((e) => e.name)
} catch {
  toolDirs = []
}

let copied = 0
let skipped = []

for (const slug of toolDirs) {
  const dist = join(toolsDir, slug, 'dist')
  if (!(await exists(join(dist, 'index.html')))) {
    skipped.push(slug)
    continue
  }
  const target = join(SITE, 'tools', slug)
  await mkdir(target, { recursive: true })
  await cp(dist, target, { recursive: true })
  console.log(`${GREEN}✓${RESET} ${slug} → site/tools/${slug}/`)
  copied++
}

// ---------- 404 页（CF Pages 会用它）----------
await cp(join(SITE, 'index.html'), join(SITE, '404.html')).catch(() => {})

// ---------- 验证 ----------
const checks = [
  ['index.html', join(SITE, 'index.html')],
  ['404.html', join(SITE, '404.html')],
]
for (const slug of toolDirs) {
  if (skipped.includes(slug)) continue
  checks.push([`tools/${slug}/index.html`, join(SITE, 'tools', slug, 'index.html')])
}

let bad = 0
for (const [label, p] of checks) {
  if (!(await exists(p))) {
    console.log(`${RED}✗${RESET} 缺失：${label}`)
    bad++
  }
}

// ---------- 体积统计 ----------
async function dirSize(dir) {
  let total = 0
  const entries = await readdir(dir, { withFileTypes: true })
  for (const e of entries) {
    const full = join(dir, e.name)
    if (e.isDirectory()) total += await dirSize(full)
    else total += (await stat(full)).size
  }
  return total
}

const sizeMb = ((await dirSize(SITE)) / 1024 / 1024).toFixed(2)

console.log('')
if (skipped.length > 0) {
  console.log(`${YELLOW}!${RESET} 跳过（未构建）：${skipped.join(', ')}`)
}
console.log(`${DIM}发布目录：site/  共 ${copied} 个工具 + 门户，${sizeMb} MB${RESET}`)

if (bad > 0) {
  console.log(`${RED}${bad} 个必需文件缺失${RESET}\n`)
  process.exit(1)
}

console.log(`
${GREEN}可以部署了：${RESET}

  Cloudflare Pages（推荐第一次用网页拖拽）：
    把 site/ 文件夹里的内容拖进 https://dash.cloudflare.com → Workers & Pages

  或用命令行：
    npx wrangler pages deploy site --project-name=software-collection

  或部署到自己的服务器：
    rsync -avz site/ root@host:/var/www/software-collection/
`)