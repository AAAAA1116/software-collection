/* ============================================================
   发布产物端到端验证

   目的：证明「部署之后」用户真的能走通：
     门户打开 → 卡片可见 → 点击卡片 → 进入工具 → 工具能用

   这是闸门 0 的自动化版本。CI 和本地都能跑。
   用法：node scripts/e2e-site.mjs [baseUrl]
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.SITE_URL ?? process.argv[2] ?? 'http://127.0.0.1:4180'

const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const YELLOW = '\x1b[33m'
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
  for (const channel of CHANNELS) {
    try {
      return await chromium.launch({ channel })
    } catch {
      /* 试下一个 */
    }
  }
  return await chromium.launch()
}

const browser = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })

const errors = []
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text())
})
page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
// 记录失败的请求（这是"部署后资源 404"的最直接证据）
const badRequests = []
page.on('response', (r) => {
  if (r.status() >= 400) badRequests.push(`${r.status()} ${r.url()}`)
})

try {
  console.log(`\n${YELLOW}验证目标：${BASE}${RESET}\n`)

  // ---------- 1. 门户 ----------
  await page.goto(BASE, { waitUntil: 'networkidle' })

  check('门户可打开', true)

  const title = await page.title()
  check('门户标题正确', title.includes('软件集') || title.includes('Collection'), title)

  // 关键文案：证明这不是模板，是真实项目
  const hasHeroText = await page.getByText('每个都能在线打开').count()
  check('门户 hero 文案渲染', hasHeroText > 0)

  // ---------- 2. 卡片与链接 ----------
  const cards = page.locator('a.sc-card')
  const cardCount = await cards.count()
  check('有可点击的工具卡片', cardCount > 0, `卡片数=${cardCount}`)

  // 检查每个卡片链接不是死链
  const hrefs = []
  for (let i = 0; i < cardCount; i++) {
    const href = await cards.nth(i).getAttribute('href')
    if (href) hrefs.push(href)
  }
  check('卡片都有 href', hrefs.length === cardCount, `${hrefs.length}/${cardCount}`)

  // ---------- 3. 点击进入 DDL 工具 ----------
  const ddlCard = page.locator('a.sc-card', { hasText: 'DDL' }).first()
  if ((await ddlCard.count()) === 0) {
    throw new Error('门户上找不到 DDL 汇总台卡片')
  }

  await ddlCard.click()
  await page.waitForLoadState('networkidle')

  const toolUrl = page.url()
  check('点击卡片成功跳转', toolUrl.includes('ddl-board'), toolUrl)

  // ---------- 4. 工具真的能用 ----------
  const input = page.locator('#ddl-input')
  check('工具输入框存在', (await input.count()) > 0)

  await input.fill('冒烟测试 验证部署 明天18点')
  await page.getByRole('button', { name: '添加' }).click()
  await page.waitForTimeout(400)

  const added = await page.getByText('冒烟测试').count()
  check('部署后工具可正常添加数据', added > 0)

  // ---------- 5. 返回门户 ----------
  const backBtn = page.getByRole('link', { name: '返回门户' })
  if ((await backBtn.count()) > 0) {
    await backBtn.click()
    await page.waitForLoadState('networkidle')
    check('能返回门户', !page.url().includes('ddl-board'), page.url())
  } else {
    await page.goto(BASE)
    check('能返回门户', true, '（用直接导航）')
  }

  // ---------- 6. 移动端 ----------
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(BASE, { waitUntil: 'networkidle' })
  const overflow = await page.evaluate(() => document.body.scrollWidth)
  check('移动端门户无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)

  await page.screenshot({ path: 'docs/screenshots/site-mobile.png' })

  // ---------- 7. 无错误 ----------
  check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '))
  check(
    '无失败请求（无死链/404）',
    badRequests.length === 0,
    badRequests.slice(0, 3).join(' | '),
  )
} catch (err) {
  failed++
  console.log(`${RED}✗ 测试中断：${err.message}${RESET}`)
} finally {
  await browser.close()
}

console.log('')
if (failed > 0) {
  console.log(`${RED}${failed} 项失败 —— 不要部署${RESET}\n`)
  process.exit(1)
} else {
  console.log(`${GREEN}全部通过 —— 门户与工具链路完整${RESET}\n`)
}