/* ============================================================
   验证用户反馈的两个 bug 已修复（真实浏览器）
   
   1. 时间解析：十天后 / 2027年1月1号 / 1月5号 等能录入
   2. CSV 下载：文件以 UTF-8 BOM 开头，中文不乱码
   
   用法：node scripts/verify-ddl-fixes.mjs
   ============================================================ */

import { chromium } from 'playwright'
import { readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const BASE = process.env.DDL_URL ?? 'http://127.0.0.1:4174/tools/ddl-board/'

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

try {
  console.log(`\n验证目标: ${BASE}\n`)

  // ---------- 1. 用户报的输入都能录入 ----------
  await page.goto(BASE, { waitUntil: 'networkidle' })

  const cases = [
    { input: '测试甲 作业 十天后', expectCourse: '测试甲', expectTitle: '作业' },
    { input: '测试乙 作业 2027年1月1号', expectCourse: '测试乙', expectTitle: '作业' },
    { input: '测试丙 论文 1月5号', expectCourse: '测试丙', expectTitle: '论文' },
    { input: '测试丁 作业 下个月1号', expectCourse: '测试丁', expectTitle: '作业' },
    { input: '测试戊 作业 周五之前', expectCourse: '测试戊', expectTitle: '作业' },
  ]

  for (const c of cases) {
    const input = page.locator('#ddl-input')
    await input.fill(c.input)
    await page.getByRole('button', { name: '添加' }).click()
    await page.waitForTimeout(250)

    // 检查没报错
    const errCount = await page.getByRole('alert').count()
    if (errCount > 0) {
      const errText = await page.getByRole('alert').first().textContent().catch(() => '')
      check(`录入「${c.input}」`, false, `报错: ${errText}`)
      continue
    }
    // 检查渲染出来了
    const hasCourse = (await page.getByText(c.expectCourse).count()) > 0
    // 检查标题没被污染（不出现「之前」）
    const bodyText = await page.locator('body').innerText()
    const polluted = bodyText.includes(`${c.expectTitle} 之前`)
    check(`录入「${c.input}」`, hasCourse && !polluted, polluted ? '标题被「之前」污染' : '未渲染')
  }

  // ---------- 2. CSV 下载必须带 BOM ----------
  console.log('')
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 })
  await page.getByRole('button', { name: 'CSV' }).click()
  const download = await downloadPromise

  const csvPath = join(tmpdir(), `ddl-verify-${Date.now()}.csv`)
  await download.saveAs(csvPath)
  const buf = await readFile(csvPath)

  const bom = buf.subarray(0, 3).toString('hex')
  check('CSV 以 UTF-8 BOM (EF BB BF) 开头', bom === 'efbbbf', `实际: ${bom}`)

  const text = buf.toString('utf8')
  check('CSV 中文字段可读（非乱码）', text.includes('测试甲') && text.includes('未完成'))
  check('CSV 含表头「课程」', text.includes('课程'))
  check('CSV 行尾为 CRLF', text.includes('\r\n'))

  console.log('')
  console.log('CSV 内容预览（已解码）:')
  console.log(text.slice(0, 300))

  // ---------- 3. 控制台无错 ----------
  console.log('')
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
  console.log(`${GREEN}全部通过：两个用户反馈的 bug 已修复${RESET}\n`)
}