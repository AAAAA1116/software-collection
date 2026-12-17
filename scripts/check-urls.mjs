#!/usr/bin/env node
/**
 * 线上地址巡检 —— 每周固定动作之一
 *
 * 用法：pnpm check:urls
 *       SITE_URL=https://xxx.pages.dev pnpm check:urls   （只查指定站点）
 *
 * 把 manifest 里所有 live 工具的 url 在每个站点上打一遍，任何一个不通就红字报警。
 * 面试前跑一遍，比什么准备都强。
 *
 * 站点来源优先级：
 *   1. 环境变量 SITE_URL（只查这一个）
 *   2. manifest.sites（查所有已登记站点）
 */

import { readFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifestPath = join(ROOT, 'apps/hub/src/tools.manifest.json')

const GREEN = '\x1b[32m'
const RED = '\x1b[31m'
const YELLOW = '\x1b[33m'
const DIM = '\x1b[2m'
const RESET = '\x1b[0m'

const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
const live = manifest.tools.filter((t) => t.status === 'live' && t.url)

if (live.length === 0) {
  console.log(`${DIM}没有状态为 live 且填了 url 的工具。${RESET}`)
  process.exit(0)
}

// 要巡检的站点
let sites = []
if (process.env.SITE_URL) {
  sites = [{ name: 'SITE_URL', base: process.env.SITE_URL.replace(/\/$/, '') }]
} else if (Array.isArray(manifest.sites) && manifest.sites.length > 0) {
  sites = manifest.sites
} else {
  console.log(`${RED}✗ 没有配置巡检站点。${RESET}`)
  console.log(`  在 tools.manifest.json 里加 "sites": [{ "name": "...", "base": "https://..." }]`)
  console.log(`  或临时用 SITE_URL=https://xxx pnpm check:urls`)
  process.exit(1)
}

console.log(`\n巡检 ${live.length} 个工具 × ${sites.length} 个站点…\n`)

let failed = 0
const tasks = []

for (const site of sites) {
  for (const tool of live) {
    tasks.push({ site, tool })
  }
}

await Promise.all(
  tasks.map(async ({ site, tool }) => {
    const url = tool.url.startsWith('http') ? tool.url : `${site.base}${tool.url}`
    const started = performance.now()

    try {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), 15_000)
      const res = await fetch(url, { signal: controller.signal, redirect: 'follow' })
      clearTimeout(timer)
      const ms = Math.round(performance.now() - started)

      if (res.ok) {
        console.log(
          `${GREEN}✓${RESET} ${String(ms).padStart(5)}ms  ${site.name.padEnd(8)} ${tool.slug}  ${DIM}${url}${RESET}`,
        )
      } else {
        failed++
        console.log(
          `${RED}✗${RESET} HTTP ${res.status}  ${site.name.padEnd(8)} ${tool.slug}  ${DIM}${url}${RESET}`,
        )
      }
    } catch (err) {
      failed++
      const reason = err.name === 'AbortError' ? '超时(15s)' : err.message
      console.log(
        `${RED}✗${RESET} ${reason}  ${site.name.padEnd(8)} ${tool.slug}  ${DIM}${url}${RESET}`,
      )
    }
  }),
)

console.log('')
if (failed > 0) {
  console.log(`${RED}${failed} 个地址不可用。别投简历。${RESET}\n`)
  process.exit(1)
} else {
  console.log(`${GREEN}全部可用。${RESET}\n`)
}