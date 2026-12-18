/* ============================================================
   环境体检 · 端到端冒烟测试

   验证三块能力在真实浏览器里都能用：
   1. 报错诊断（命中 / 未命中 / 空输入）
   2. 环境快照（解析 / 版本告警 / 复现脚本）
   3. 规则库（搜索）
   4. 移动端不溢出、无 console 错误

   用法：node scripts/e2e-env-doctor.mjs
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.ENV_DOCTOR_URL ?? 'http://127.0.0.1:4176/tools/env-doctor/'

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

try {
  console.log(`\n验证目标: ${BASE}\n`)

  await page.goto(BASE, { waitUntil: 'networkidle' })
  check('页面可打开', true)
  check('标题包含「环境体检」', (await page.title()).includes('环境体检'))

  /* ---------- 1. 报错诊断：命中 ---------- */
  await page.locator('#err-input').fill(
    'Error: listen EADDRINUSE: address already in use :::5173\n    at Server.setupListenHandle (node:net:1940:16)',
  )
  await page.getByRole('button', { name: '开始诊断' }).click()
  await page.waitForTimeout(500)

  const body = await page.locator('body').innerText()
  check('诊断出「端口被占用」', body.includes('端口被占用'))
  check('显示根因', body.includes('为什么错') || body.includes('根因'))
  check('显示修复步骤', body.includes('怎么修'))
  check('显示验证方式', body.includes('怎么确认'))

  /* ---------- 2. 报错诊断：未命中不瞎猜 ---------- */
  await page.locator('#err-input').fill('今天天气不错，一切正常')
  await page.getByRole('button', { name: '开始诊断' }).click()
  await page.waitForTimeout(400)
  const body2 = await page.locator('body').innerText()
  check('未命中时明确说明', body2.includes('没匹配到已知规则'))

  /* ---------- 3. 报错诊断：空输入 ---------- */
  await page.locator('#err-input').fill('')
  await page.getByRole('button', { name: '开始诊断' }).click()
  await page.waitForTimeout(300)
  check('空输入有错误提示', (await page.getByRole('alert').count()) > 0)

  /* ---------- 4. 环境快照 ---------- */
  await page.getByRole('button', { name: '环境快照' }).click()
  await page.waitForTimeout(300)

  await page.locator('#snap-input').fill(
    'node=v16.20.0\nnpm=8.19.0\npnpm=not found\ngit=git version 2.30.0',
  )
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(400)

  const body3 = await page.locator('body').innerText()
  check('解析出环境字段', body3.includes('v16.20.0'))
  check('提示 Node 版本过旧', body3.includes('过旧') || body3.includes('低于'))
  check('提示 pnpm 缺失', body3.includes('pnpm'))
  check('生成复现脚本', body3.includes('复现脚本'))
  check('复现脚本含安装 Node 步骤', body3.includes('安装 Node'))

  /* ---------- 5. 规则库 ---------- */
  await page.getByRole('button', { name: /规则库/ }).click()
  await page.waitForTimeout(300)
  const body4 = await page.locator('body').innerText()
  check('规则库显示条数', /\d+ 条/.test(body4))

  await page.locator('input[placeholder="搜索规则…"]').fill('端口')
  await page.waitForTimeout(300)
  const body5 = await page.locator('body').innerText()
  check('规则搜索生效', body5.includes('端口被占用'))

  /* ---------- 5b. markdown 行内渲染（深测反馈连带发现） ---------- */
  // 规则文案里有 **粗体** 和 `代码`，必须渲染而不是字面显示
  await page.getByRole('button', { name: '报错诊断' }).click()
  await page.waitForTimeout(300)
  await page.locator('#err-input').fill('Error: database is locked\n  code: ERR_SQLITE_ERROR')
  await page.getByRole('button', { name: '开始诊断' }).click()
  await page.waitForTimeout(700)

  const checkedBody = await page.locator('body').innerText()
  check('markdown 的 `代码` 被渲染成 <code>', (await page.locator('code').count()) > 0)
  check('没有字面 ** 残留', !checkedBody.includes('**'))
  check('没有字面反引号残留', !checkedBody.includes('`'))
  check('页面有 <h1> 一级标题', (await page.locator('h1').count()) >= 1)

  /* ---------- 5c. 整站体检 P0 回归（FALSEPOS-1 / SUPERSEDE-1 / RULES-1 / SNAPSHOT-1） ---------- */
  await page.getByRole('button', { name: '报错诊断' }).click()
  await page.waitForTimeout(300)

  // FALSEPOS-1：正常英文不应被误诊
  await page.locator('#err-input').fill('Process was killed by the user after review.')
  await page.getByRole('button', { name: '开始诊断' }).click()
  await page.waitForTimeout(600)
  const noFpBody = await page.locator('body').innerText()
  check('FALSEPOS-1：正常英文不再误诊为 OOM', noFpBody.includes('没匹配到已知规则'))

  // SUPERSEDE-1：被折叠的规则有提示、可展开
  await page.locator('#err-input').fill("Cannot find package 'pino-pretty'")
  await page.getByRole('button', { name: '开始诊断' }).click()
  await page.waitForTimeout(600)
  const supBody = await page.locator('body').innerText()
  check('SUPERSEDE-1：显示「被折叠」提示', supBody.includes('被更具体的规则折叠'))
  const expandSup = page.getByRole('button', { name: '展开' }).first()
  if ((await expandSup.count()) > 0) {
    await expandSup.click()
    await page.waitForTimeout(300)
    check('SUPERSEDE-1：展开后能看到被折叠的规则', (await page.locator('body').innerText()).includes('module-not-found'))
  } else {
    check('SUPERSEDE-1：有展开按钮', false)
  }

  // RULES-1：规则库搜索能搜到错误码
  await page.getByRole('button', { name: /规则库/ }).click()
  await page.waitForTimeout(300)
  await page.locator('input[placeholder="搜索规则…"]').fill('EADDRINUSE')
  await page.waitForTimeout(400)
  check('RULES-1：搜 EADDRINUSE 能命中', (await page.locator('body').innerText()).includes('端口被占用'))

  // SNAPSHOT-1：通用复现脚本不含私有流水线；填仓库地址后才出现项目专属
  await page.getByRole('button', { name: '环境快照' }).click()
  await page.waitForTimeout(300)
  await page.locator('#snap-input').fill('node=v22.11.0\npnpm=12.3.4\ngit=git version 2.52.0')
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(600)
  const snapBody = await page.locator('body').innerText()
  check('SNAPSHOT-1：通用脚本不含 @sc/hub', !snapBody.includes('@sc/hub'))
  check('SNAPSHOT-1：通用脚本不含 wrangler', !snapBody.includes('wrangler'))
  const repoInput = page.locator('#repo-url')
  check('SNAPSHOT-1：有仓库地址输入框', (await repoInput.count()) > 0)
  if ((await repoInput.count()) > 0) {
    await repoInput.fill('https://github.com/me/repo')
    await page.waitForTimeout(300)
    check('SNAPSHOT-1：填地址后出现项目专属步骤', (await page.locator('body').innerText()).includes('本仓库专属'))
  }

  /* ---------- 6. 移动端 ---------- */
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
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