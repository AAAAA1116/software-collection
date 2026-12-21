/* ============================================================
   site-pulse · 端到端测试

   用法：
     pnpm --filter @sc/site-pulse preview          # 端口 4182（数据代理到线上服务器）
     node scripts/e2e-site-pulse.mjs

   数据侧不造假：vite preview 把 /tools/site-pulse/data 代理到真实服务器，
   这里验证的是「真数据 → 真渲染」的整条链路。
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.PULSE_UI_URL ?? 'http://127.0.0.1:4182/tools/site-pulse/'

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

const browser = await chromium
  .launch({ channel: 'msedge' })
  .catch(() => chromium.launch())

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  const errs = []
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message))

  await page.goto(BASE, { waitUntil: 'networkidle' })
  await page.waitForTimeout(800)
  const body = await page.locator('body').innerText()

  check('页面可打开', (await page.title()).includes('站点心跳'))
  check('总览在线/异常判定渲染', /全部在线|\d+ 个目标异常/.test(body))
  check('24h 可用率显示', /24h 可用率 [\d.]+%/.test(body))
  check('时间线渲染出格子（≥100）', (await page.locator('[aria-label="正常"], [aria-label="宕机"], [aria-label="慢/偶发失败"], [aria-label="无数据"]').count()) >= 100)
  check('目标列表含全链路事务探针', body.includes('Mock 全链路事务'))
  check('含观察型标注（soft 不进 SLO）', body.includes('观察型 · 不计入 SLO'))
  check('盲区声明在页面上（scope）', body.includes('本机视角'))
  check('新鲜度文案（自动刷新或 stale 警告）', body.includes('自动刷新') || body.includes('可能探测器挂了'))

  // 数据一致性：页面目标数 = status.json 的 targets 数
  const res = await fetch(new URL('data/status.json', BASE).href)
  const status = await res.json()
  const rowNames = status.targets.map((t) => t.label)
  const missing = rowNames.filter((n) => !body.includes(n))
  check('页面渲染了 status.json 的全部目标', missing.length === 0, missing.join(','))
  const upCount = (body.match(/●/) ?? []).length
  check('总览状态点存在', upCount >= 1)

  // 移动端
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  const overflow = await page.evaluate(() => document.body.scrollWidth)
  check('移动端无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)

  check('无 console 错误', errs.length === 0, errs.slice(0, 2).join(' | '))
} catch (err) {
  failed++
  console.log(`${RED}✗ 测试中断：${err.message}${RESET}`)
} finally {
  await browser.close()
}

console.log('')
if (failed > 0) {
  console.log(`${RED}${failed} 项失败${RESET}\n`)
  process.exit(1)
} else {
  console.log(`${GREEN}全部通过${RESET}\n`)
}
