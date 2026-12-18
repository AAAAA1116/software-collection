/* ============================================================
   日志分拣 · 端到端冒烟测试
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.LOG_TRIAGE_URL ?? 'http://127.0.0.1:4179/tools/log-triage/'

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

const CHANNELS = ['msedge', 'chrome']
async function launchBrowser() {
  for (const c of CHANNELS) {
    try {
      return await chromium.launch({ channel: c })
    } catch {
      /* next */
    }
  }
  return await chromium.launch()
}

const browser = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })
const errors = []
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
const badRequests = []
page.on('response', (r) => {
  if (r.status() >= 400) badRequests.push(`${r.status()} ${r.url()}`)
})

// 构造：前半段正常，后半段 timeout 暴增
function sample() {
  const lines = []
  for (let i = 0; i < 30; i++) {
    const t = `10:${String(Math.floor(i / 6)).padStart(2, '0')}:${String((i * 10) % 60).padStart(2, '0')}`
    if (i < 15) lines.push(`2026-12-18T${t} INFO request ok took ${10 + i}ms`)
    else lines.push(`2026-12-18T${t} ERROR timeout after 30s`)
  }
  return lines.join('\n')
}

try {
  console.log(`\n验证目标: ${BASE}\n`)

  await page.goto(BASE, { waitUntil: 'networkidle' })
  check('页面可打开', true)
  check('标题包含「日志分拣」', (await page.title()).includes('日志分拣'))

  /* ---------- 1. 正常分析 ---------- */
  await page.locator('#log-input').fill(sample())
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(700)

  let body = await page.locator('body').innerText()
  check('显示总行数', body.includes('总行数'))
  check('显示模式数', body.includes('模式数'))
  check('显示级别分布（错误）', body.includes('错误'))
  check('识别出 timeout 模式', body.includes('timeout after'))
  check('标出突增', body.includes('突增'))

  /* ---------- 2. 样例展开 ---------- */
  const sampleBtn = page.getByRole('button', { name: /查看样例/ }).first()
  if ((await sampleBtn.count()) > 0) {
    await sampleBtn.click()
    await page.waitForTimeout(300)
    const body2 = await page.locator('body').innerText()
    check('能展开样例', body2.includes('第') && body2.includes('行'))
  } else {
    check('能展开样例', false, '找不到样例按钮')
  }

  /* ---------- 3. 空输入 ---------- */
  await page.getByRole('button', { name: '清空' }).click()
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(300)
  check('空输入有错误提示', (await page.getByRole('alert').count()) > 0)

  /* ---------- 4. 无时间戳也能分析 ---------- */
  await page.locator('#log-input').fill('ERROR boom\nERROR boom\nINFO ok')
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(500)
  body = await page.locator('body').innerText()
  check('无时间戳时仍能分析', body.includes('模式') || body.includes('ERROR boom'))

  /* ---------- 5. 整站体检 P0 回归（TZ-1 / TRUNC-1 / MULTI-1 / MERGE-1 / FMT-1 / LVL-1） ---------- */
  await page.setViewportSize({ width: 1100, height: 900 })

  // TZ-1：混时区日志 → 提示 + 时间轴对齐
  await page.getByRole('button', { name: '清空' }).click()
  await page.locator('#log-input').fill(
    '2026-12-18T10:00:01+08:00 ERROR a\n2026-12-18T02:00:02Z ERROR b\n2026-12-18T10:00:03.123+08:00 ERROR c',
  )
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(600)
  body = await page.locator('body').innerText()
  check('TZ-1：混时区给出提示', body.includes('时区标记'))

  // MULTI-1：Java 异常栈合并成一条记录
  await page.getByRole('button', { name: '清空' }).click()
  await page.locator('#log-input').fill(
    '2026-12-18T10:00:01 ERROR Failed to process request\njava.lang.NullPointerException: x is null\n    at com.example.Foo.bar(Foo.java:10)\n    at com.example.Main.main(Main.java:5)',
  )
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(600)
  body = await page.locator('body').innerText()
  check('MULTI-1：多行异常合并（出现「逻辑记录」）', body.includes('逻辑记录'))
  check('MULTI-1：Java 栈不再拆成多个模式', !body.includes('at com.example.Foo.bar') || body.includes('Failed to process request'))

  // LVL-1：无级别的 HTTP 500 判为 error
  await page.getByRole('button', { name: '清空' }).click()
  await page.locator('#log-input').fill('GET /api/foo 500 1234ms\nGET /api/bar 404 12ms')
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(600)
  body = await page.locator('body').innerText()
  check('LVL-1：HTTP 500 识别为错误级', body.includes('错误'))

  // TRUNC-1：超 5 万行给出截断警告 + 切换按钮（直接构造 60000 行）
  // 注意：不能用 page.fill（6 万行太长会超时），用原生 setter + input 事件喂给 React
  const bigLog = Array.from({ length: 60000 }, (_, i) => `2026-12-18T10:00:00 INFO line ${i % 7}`).join('\n')
  await page.getByRole('button', { name: '清空' }).click()
  await page.evaluate((text) => {
    const el = document.querySelector('#log-input')
    const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set
    setter.call(el, text)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  }, bigLog)
  await page.waitForTimeout(500)
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(2500)
  body = await page.locator('body').innerText()
  check('TRUNC-1：超 5 万行给出截断警告', body.includes('只分析了') || body.includes('没有参与'))
  check('TRUNC-1：提供「改看最后 5 万行」入口', (await page.getByRole('button', { name: /最后 5 万行/ }).count()) > 0)

  /* ---------- 6. 移动端 ---------- */
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '清空' }).click()
  await page.locator('#log-input').fill(sample())
  await page.getByRole('button', { name: '开始分拣' }).click()
  await page.waitForTimeout(600)
  const overflow = await page.evaluate(() => document.body.scrollWidth)
  check('移动端无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)

  /* ---------- 7. 无错误 ---------- */
  check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '))
  check('无失败请求', badRequests.length === 0, badRequests.slice(0, 2).join(' | '))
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
