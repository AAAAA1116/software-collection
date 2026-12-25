/* ============================================================
   cron-humanizer · 端到端测试
   用法：
     pnpm --filter @sc/cron-humanizer preview   # 端口 4184
     node scripts/e2e-cron-humanizer.mjs

   覆盖：人话→cron（含特殊句式）、表达式→解释+预览、错误路径、复制、移动端。
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.CRON_URL ?? 'http://127.0.0.1:4184/tools/cron-humanizer/'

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

const browser = await chromium.launch({ channel: 'msedge' }).catch(() => chromium.launch())

try {
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
  const errs = []
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message))

  await page.goto(BASE, { waitUntil: 'networkidle' })
  check('页面可打开', (await page.title()).includes('crontab'))
  const body0 = await page.locator('body').innerText()
  check('两个面板都在', body0.includes('① 说人话') && body0.includes('② 贴 crontab'))
  check('当前时区明示', /当前时区：/.test(body0))

  /* ---------- 人话 → cron ---------- */
  await page.locator('#cn-input').fill('每周一三五 8:30')
  await page.getByRole('button', { name: '生成', exact: true }).click()
  await page.waitForTimeout(300)
  let body = await page.locator('body').innerText()
  check('每周一三五 8:30 → 30 8 * * 1,3,5', body.includes('30 8 * * 1,3,5'))
  check('解释里点名周一/三/五', body.includes('周一') && body.includes('周三') && body.includes('周五'))
  check('预览出未来执行时间', /接下来 6 次执行/.test(body))

  // 特殊句式：标准 cron 表达不了 → 必须明示 + 给脚本 + 给真实触发日
  await page.locator('#cn-input').fill('每月最后一个工作日 9 点')
  await page.getByRole('button', { name: '生成', exact: true }).click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('最后工作日：明示标准 cron 不支持', body.includes('标准 Linux crontab 不支持'))
  check('最后工作日：给出脚本兜底', body.includes('脚本兜底方案'))
  check('最后工作日：列出真实触发日', body.includes('接下来 8 个真实触发日'))

  // 错误路径：不支持的句式
  await page.locator('#cn-input').fill('随便什么时候跑一下')
  await page.getByRole('button', { name: '生成', exact: true }).click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('不支持句式 → 明确报错不瞎猜', body.includes('没读到执行时间') || body.includes('句式不在支持清单里'))

  /* ---------- 表达式 → 解释 ---------- */
  await page.locator('#expr-input').fill('0 9 1 * 1 /bin/echo hi')
  await page.getByRole('button', { name: '解释', exact: true }).click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('日+周同时受限 → OR 语义警告', body.includes('OR 语义'))
  check('命令透传', body.includes('/bin/echo hi'))
  check('预览 10 次执行', body.includes('接下来 10 次执行'))

  // 字段数不足
  await page.locator('#expr-input').fill('0 9 * *')
  await page.getByRole('button', { name: '解释', exact: true }).click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('字段数不足 → 报错', body.includes('字段数不够'))

  // 系统 crontab 用户列（2026-12-25 真实使用抓到的 bug）
  await page.locator('#expr-input').fill('47 6 * * 7 root test -x /usr/sbin/anacron || run-parts /etc/cron.weekly')
  await page.getByRole('button', { name: '解释', exact: true }).click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('系统 crontab 用户列被识别（执行用户：root）', body.includes('执行用户：root'))
  check('用户名不混进执行命令', !/执行命令：root\b/.test(body) && body.includes('test -x /usr/sbin/anacron'))

  // 2 月 30 号：永不触发提示（不卡死）
  await page.locator('#expr-input').fill('0 0 30 2 *')
  await page.getByRole('button', { name: '解释', exact: true }).click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('2 月 30 号 → 明确"没有匹配时刻"提示', body.includes('没有匹配时刻'))

  // 示例按钮可用
  await page.locator('button', { hasText: '*/30 * * * *' }).first().click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('示例按钮填充并解释', body.includes('分钟'))

  /* ---------- 移动端 ---------- */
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
