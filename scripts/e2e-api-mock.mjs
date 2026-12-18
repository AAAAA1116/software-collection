/* ============================================================
   api-mock-studio · 端到端测试

   两部分：
   A. 后端 HTTP 真实调用（起真实 server，用 http 请求验证）
   B. 前端 UI（Playwright）

   用法：
     node scripts/e2e-api-mock.mjs
   需要后端已启动在 MOCK_BASE（默认 http://127.0.0.1:8113）
   前端在 UI_BASE（默认 http://127.0.0.1:4180/tools/api-mock-studio/）

   为简化：脚本自己起一个后端（用临时数据目录），测完关掉。
   ============================================================ */

import { chromium } from 'playwright'
import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const TOOL_DIR = join(ROOT, 'tools/api-mock-studio')
const BACKEND_PORT = 8113
const BACKEND = `http://127.0.0.1:${BACKEND_PORT}`
const UI_BASE = process.env.UI_BASE ?? 'http://127.0.0.1:4180/tools/api-mock-studio/'

const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const RESET = '\x1b[0m'

let failed = 0
function check(name, ok, detail = '') {
  if (ok) console.log(`${GREEN}✓${RESET} ${name}`)
  else {
    failed++
    console.log(`${RED}✗${RESET} ${name} ${detail}`)
  }
}

/* ---------- A. 起后端 ---------- */

const dataDir = await mkdtemp(join(tmpdir(), 'mock-e2e-'))
const backend = spawn(process.execPath, ['server/index.js'], {
  cwd: TOOL_DIR,
  env: { ...process.env, PORT: String(BACKEND_PORT), DATA_DIR: dataDir, NODE_ENV: 'production' },
  stdio: 'ignore',
})

async function waitForBackend() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BACKEND}/health`)
      if (r.ok) return true
    } catch {
      /* retry */
    }
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

const up = await waitForBackend()
check('后端启动成功（/health 200）', up, BACKEND)

if (up) {
  try {
    /* ---------- 1. 建路由 → 真实调用 ---------- */
    const createRes = await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        method: 'GET',
        path: '/users/:id',
        status: 200,
        body: { id: '{{id}}', name: 'mock user' },
        description: '测试用户详情',
      }),
    })
    check('创建路由返回 201', createRes.status === 201)

    const callRes = await fetch(`${BACKEND}/mock/users/42`)
    const callBody = await callRes.json()
    check('mock 调用返回 200', callRes.status === 200)
    check('路径参数已替换（{{id}} → 42）', callBody.id === '42', JSON.stringify(callBody))
    check('固定字段保留', callBody.name === 'mock user')

    /* ---------- 2. 延迟生效 ---------- */
    await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/slow', delayMs: 300, body: { slow: true } }),
    })
    const t0 = Date.now()
    await fetch(`${BACKEND}/mock/slow`)
    const elapsed = Date.now() - t0
    check('delayMs 生效（≥ 250ms）', elapsed >= 250, `实际 ${elapsed}ms`)

    /* ---------- 3. 自定义状态码 ---------- */
    await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/teapot', status: 418, body: { nope: true } }),
    })
    const teapot = await fetch(`${BACKEND}/mock/teapot`)
    check('自定义状态码 418 生效', teapot.status === 418)

    /* ---------- 4. 未匹配 → 404 ---------- */
    const notFound = await fetch(`${BACKEND}/mock/does-not-exist`)
    check('未匹配路由返回 404', notFound.status === 404)

    /* ---------- 5. 重复路由 → 409 ---------- */
    const dup = await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/users/:id' }),
    })
    check('重复路由被拒（409）', dup.status === 409)

    /* ---------- 6. 非法输入 ---------- */
    const badPath = await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: 'no-leading-slash' }),
    })
    check('非法 path 被拒（400）', badPath.status === 400)

    const badStatus = await fetch(`${BACKEND}/api/routes`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ method: 'GET', path: '/x', status: 999 }),
    })
    check('非法 status 被拒（400）', badStatus.status === 400)

    /* ---------- 7. 请求日志 ---------- */
    const logsRes = await fetch(`${BACKEND}/api/logs`)
    const logsJson = await logsRes.json()
    check('请求日志已记录', Array.isArray(logsJson.logs) && logsJson.logs.length >= 3)
    check('日志区分命中/未命中', logsJson.logs.some((l) => l.matched) && logsJson.logs.some((l) => !l.matched))

    /* ---------- 8. 删除路由 ---------- */
    const routesRes = await fetch(`${BACKEND}/api/routes`)
    const routesJson = await routesRes.json()
    const slowRoute = routesJson.routes.find((r) => r.path === '/slow')
    const del = await fetch(`${BACKEND}/api/routes/${slowRoute.id}`, { method: 'DELETE' })
    check('删除路由成功', del.status === 200)

    const after = await fetch(`${BACKEND}/mock/slow`)
    check('删除后该路由 404', after.status === 404)
  } catch (err) {
    failed++
    console.log(`${RED}✗ 后端测试中断：${err.message}${RESET}`)
  }
}

/* ---------- B. 前端 UI ---------- */

if (up) {
  const CHANNELS = ['msedge', 'chrome']
  let browser = null
  for (const c of CHANNELS) {
    try {
      browser = await chromium.launch({ channel: c })
      break
    } catch {
      /* next */
    }
  }
  if (!browser) browser = await chromium.launch()

  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
    const errors = []
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.goto(UI_BASE, { waitUntil: 'networkidle' })
    await page.waitForTimeout(800)

    const body = await page.locator('body').innerText()
    check('前端可打开', (await page.title()).includes('API Mock'))
    check('连上后端（显示运行中）', body.includes('运行中'))
    check('能看到已有路由', body.includes('/users/:id'))
    check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '))

    // 新建一条路由（用前端表单）
    await page.locator('#m-path').fill('/health-check')
    await page.locator('#m-method').selectOption('GET')
    await page.getByRole('button', { name: '创建路由' }).click()
    await page.waitForTimeout(800)
    const body2 = await page.locator('body').innerText()
    check('前端创建路由成功', body2.includes('/health-check'))

    // 试调
    const tryBtn = page.getByRole('button', { name: '试调' }).first()
    await tryBtn.click()
    await page.waitForTimeout(600)
    const body3 = await page.locator('body').innerText()
    check('试调显示响应', body3.includes('200') || body3.includes('/mock/'))

    // 移动端
    await page.setViewportSize({ width: 390, height: 844 })
    await page.waitForTimeout(300)
    const overflow = await page.evaluate(() => document.body.scrollWidth)
    check('移动端无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)
  } catch (err) {
    failed++
    console.log(`${RED}✗ UI 测试中断：${err.message}${RESET}`)
  } finally {
    await browser.close()
  }
}

/* ---------- 清理 ---------- */

try {
  backend.kill()
} catch {
  /* ignore */
}
await new Promise((r) => setTimeout(r, 300))
await rm(dataDir, { recursive: true, force: true }).catch(() => {})

console.log('')
if (failed > 0) {
  console.log(`${RED}${failed} 项失败${RESET}\n`)
  process.exit(1)
} else {
  console.log(`${GREEN}全部通过${RESET}\n`)
}

