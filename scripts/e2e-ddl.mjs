/* ============================================================
   DDL 汇总台 · 浏览器端到端冒烟测试
   
   目的：验证真实交互，而不只是"页面能打开"。
   截图只能看静态布局，这个脚本能证明：
   输入 → 解析 → 添加 → 渲染 → 持久化 全链路通。
   
   用法：node scripts/e2e-ddl.mjs
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.DDL_URL ?? 'http://127.0.0.1:4174/tools/ddl-board/'

const RED = '\x1b[31m'
const GREEN = '\x1b[32m'
const RESET = '\x1b[0m'

let failed = 0

function check(name, condition, detail = '') {
  if (condition) {
    console.log(`${GREEN}✓${RESET} ${name}`)
  } else {
    failed++
    console.log(`${RED}✗${RESET} ${name} ${detail}`)
  }
}

// 复用系统已装的 Edge/Chrome，避免下载几百 MB 的 playwright 浏览器
const CHANNELS = ['msedge', 'chrome']

async function launchBrowser() {
  for (const channel of CHANNELS) {
    try {
      return await chromium.launch({ channel })
    } catch {
      // 试下一个
    }
  }
  throw new Error(
    '找不到可用的浏览器。装 Edge/Chrome，或运行 `npx playwright install chromium`',
  )
}

const browser = await launchBrowser()
const page = await browser.newPage({ viewport: { width: 1100, height: 900 } })

const consoleErrors = []
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text())
})
page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`))

try {
  console.log(`\n测试目标: ${BASE}\n`)

  await page.goto(BASE, { waitUntil: 'networkidle' })

  // ---- 1. 首屏渲染 ----
  check('页面标题正确', (await page.title()).includes('DDL'))

  // ---- 2. 示例数据存在（首次访问灌入） ----
  const initialCards = await page.locator('.sc-card').count()
  check('首屏有内容渲染', initialCards > 0, `卡片数=${initialCards}`)

  // ---- 3. 添加一条 DDL ----
  const input = page.locator('#ddl-input')
  await input.fill('测试课程 测试任务 明天18点')
  await page.getByRole('button', { name: '添加' }).click()
  await page.waitForTimeout(300)

  const hasNew = await page.getByText('测试课程').count()
  check('添加后出现在列表', hasNew > 0)

  // ---- 4. 输入框被清空 ----
  check('添加后输入框清空', (await input.inputValue()) === '')

  // ---- 5. 错误处理：无时间输入 ----
  await input.fill('没有时间的任务')
  await page.getByRole('button', { name: '添加' }).click()
  await page.waitForTimeout(300)
  const errorVisible = await page.getByRole('alert').count()
  check('非法输入显示错误提示', errorVisible > 0)

  // ---- 6. 错误提示后输入框仍保留（不清空用户输入） ----
  check('错误后不清空用户输入', (await input.inputValue()) === '没有时间的任务')

  // ---- 7. 持久化：刷新后数据还在 ----
  await input.fill('')
  await page.reload({ waitUntil: 'networkidle' })
  await page.waitForTimeout(400)
  const persisted = await page.getByText('测试课程').count()
  check('刷新后数据持久化（localStorage）', persisted > 0)

  // ---- 8. 勾选完成 ----
  const firstCheckbox = page.locator('input[type="checkbox"]').first()
  await firstCheckbox.check()
  await page.waitForTimeout(300)
  const stillThere = await page.getByText('测试课程').count()
  check('勾选完成后条目仍在（未消失）', stillThere > 0)

  // ---- 9. 控制台无报错 ----
  check('无 console 错误', consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '))

  // ============================================================
  // 以下是【整站体检报告】P0 回归断言（DDL-1/2/3）
  // ============================================================

  // ---- 10. DDL-1 编辑 ----
  const editBtns = page.getByRole('button', { name: /^编辑 / })
  check('每张卡有编辑按钮', (await editBtns.count()) > 0, `count=${await editBtns.count()}`)
  if ((await editBtns.count()) > 0) {
    await editBtns.first().click()
    await page.waitForTimeout(300)
    const editInput = page.locator('input[id^="ddl-edit-"]')
    check('点编辑出现编辑输入框', (await editInput.count()) > 0)
    if ((await editInput.count()) > 0) {
      await editInput.fill('测试课程 测试任务 2027年2月1号')
      await page.getByRole('button', { name: '保存' }).click()
      await page.waitForTimeout(400)
      const afterEdit = await page.locator('body').innerText()
      check('编辑保存后时间更新', afterEdit.includes('2027-02-01'))
    }
  }

  // ---- 11. DDL-2 删除 → 回收站 → 恢复 ----
  const delBtn = page.getByRole('button', { name: /^删除 / }).first()
  if ((await delBtn.count()) > 0) {
    await delBtn.click()
    await page.waitForTimeout(400)
    let b = await page.locator('body').innerText()
    check('删除后出现撤销条', b.includes('已删除'))
    check('删除后进入回收站', b.includes('回收站'))
    const restoreBtn = page.getByRole('button', { name: '恢复' }).first()
    if ((await restoreBtn.count()) > 0) {
      await restoreBtn.click()
      await page.waitForTimeout(400)
      check('回收站恢复后条目回来', (await page.getByRole('button', { name: /^删除 / }).count()) > 0)
    } else {
      check('回收站有恢复按钮', false)
    }
  }

  // ---- 12. DDL-2 导入（回灌） ----
  const importToggle = page.getByRole('button', { name: '导入', exact: true })
  check('有导入按钮', (await importToggle.count()) > 0)
  if ((await importToggle.count()) > 0) {
    await importToggle.click()
    await page.waitForTimeout(300)
    const importArea = page.locator('#ddl-import')
    check('导入面板可展开', (await importArea.count()) > 0)
    if ((await importArea.count()) > 0) {
      await importArea.fill(
        '课程,任务,截止时间,来源,重要度,状态\r\n导入课程,导入任务,2027-03-01 12:00,随手记,2,未完成',
      )
      await page.getByRole('button', { name: '导入', exact: true }).last().click()
      await page.waitForTimeout(500)
      const afterImport = await page.locator('body').innerText()
      check('CSV 导入成功（回灌）', afterImport.includes('导入课程'))
    }
  }

  // ---- 13. DDL-3 分组标签合理（今天 / 已过时刻 任一）----
  const groupLabels = await page.locator('section h2').allInnerTexts()
  const hasToday =
    groupLabels.some((t) => t.includes('今天')) ||
    groupLabels.some((t) => t.includes('3 天内')) ||
    groupLabels.some((t) => t.includes('本周'))
  check('有合理的时间分组', hasToday, `labels=${JSON.stringify(groupLabels)}`)

  // ---- 14. 移动端视口不错位 ----
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(300)
  const bodyWidth = await page.evaluate(() => document.body.scrollWidth)
  check(
    '移动端无横向溢出',
    bodyWidth <= 390 + 2,
    `scrollWidth=${bodyWidth}`,
  )

  await page.screenshot({ path: 'docs/screenshots/ddl-board-e2e.png', fullPage: false })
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