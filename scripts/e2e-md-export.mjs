/* ============================================================
   md-batch-export · 端到端测试（Playwright）

   用法：
     pnpm --filter @sc/md-batch-export preview   # 端口 4181
     node scripts/e2e-md-export.mjs

   fixture 全部内联生成（含真实笔记的典型语法 + .lnk/空文件脏输入），
   不依赖桌面个人文件——CI 里也要能跑。
   ============================================================ */

import { chromium } from 'playwright'

const BASE = process.env.MD_EXPORT_URL ?? 'http://127.0.0.1:4181/tools/md-batch-export/'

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

/* ---------- 内联 fixture：模拟真实笔记的语法分布 ---------- */

const noteA = `# 环境与调用

| 周 | 任务 | 产出 |
|---|---|---|
| W1 | 装环境 | **可运行的 demo** |
| W2 | 调 API | 笔记 \`md-batch-export\` |

> 先跑通，再谈架构。

## 安装

\`\`\`bash
pnpm install
pnpm dev
\`\`\`

- 第一项
  - 嵌套项
- 第三项 [官网](https://example.com)
`

const noteB = `# 信息抽取器

普通段落，含*斜体*与***粗斜体***。

| a | b |
|---|---|
| 1 | 2 |

---

结尾裸文本。
`

const files = [
  { name: 'M0_第1周_环境与调用.md', buffer: Buffer.from(noteA, 'utf8') },
  { name: 'M1_第2-4周_多格式信息抽取器.md', buffer: Buffer.from(noteB, 'utf8') },
  // 脏输入：桌面真实存在过的干扰项
  { name: 'm01-extractor - 快捷方式.lnk', buffer: Buffer.from('junk') },
  { name: 'empty.md', buffer: Buffer.alloc(0) },
  // 安全样本：笔记里出现 HTML 标签
  { name: 'xss-check.md', buffer: Buffer.from('# 标题\n\n<script>alert(1)</script>\n\n普通段落\n', 'utf8') },
]
const cleanCount = 3 // 两个真笔记 + xss-check

const browser = await (chromium
  .launch({ channel: 'msedge' })
  .catch(() => chromium.launch()))

try {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 900 } })
  const page = await ctx.newPage()
  const errs = []
  page.on('console', (m) => m.type() === 'error' && errs.push(m.text()))
  page.on('pageerror', (e) => errs.push('pageerror: ' + e.message))

  await page.goto(BASE, { waitUntil: 'networkidle' })
  check('页面可打开', (await page.title()).includes('批量导出'))
  check('空态文案在', (await page.locator('body').innerText()).includes('还没有文件'))

  /* ---------- 导入与拒绝 ---------- */
  await page.locator('input[type=file]').setInputFiles(files)
  await page.waitForTimeout(900)
  let body = await page.locator('body').innerText()
  check(`导入 ${cleanCount} 个真实笔记`, body.includes(`${cleanCount} 个文件`))
  check('.lnk 明确拒绝并报原因', body.includes('快捷方式.lnk') && body.includes('不是 .md'))
  check('空文件明确拒绝并报原因', body.includes('empty.md') && body.includes('空文件'))
  check('统计条可见', /个文件 · .* · [\d,]+ 行/.test(body))

  /* ---------- 预览（IR 渲染，无 innerHTML） ---------- */
  check('表头单元格渲染', (await page.locator('table th').count()) >= 2)
  const previewText = await page.locator('#md-print-area').innerText().catch(() => '')
  check('预览显示当前选中文件内容', previewText.length > 0 && (previewText.includes('环境') || previewText.includes('抽取器')))

  // XSS 样本：script 只能以文本出现，页面里不得有可执行 script 节点
  await page.getByText('xss-check.md').first().click()
  await page.waitForTimeout(300)
  const xssPreview = await page.locator('#md-print-area').innerHTML()
  check('笔记里的 <script> 未成为可执行节点', !xssPreview.includes('<script'))

  /* ---------- 单文件导出 ---------- */
  await page.getByText('M0_第1周_环境与调用.md').first().click()
  await page.waitForTimeout(300)
  const [dl1] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: '转 Word' }).last().click(),
  ])
  const p1 = await dl1.path()
  const buf1 = p1 ? (await import('node:fs')).readFileSync(p1) : null
  check('单文件导出 docx（zip 魔数）', !!buf1 && buf1[0] === 0x50 && buf1[1] === 0x4b)
  check('文件名合法且中文保留', dl1.suggestedFilename() === 'M0_第1周_环境与调用.docx', dl1.suggestedFilename())

  /* ---------- 全部导出 zip ---------- */
  const [dl2] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: /全部导出 Word/ }).click(),
  ])
  const p2 = await dl2.path()
  const buf2 = p2 ? (await import('node:fs')).readFileSync(p2) : null
  check('zip 打包下载', !!buf2 && dl2.suggestedFilename().endsWith('.zip'))
  // 用同一仓库里的 jszip 解开数文件
  const JSZip = (await import('jszip')).default
  const zip = await JSZip.loadAsync(buf2)
  const docxNames = Object.keys(zip.files).filter((n) => n.endsWith('.docx'))
  check(`zip 内含 ${cleanCount} 个 docx`, docxNames.length === cleanCount, docxNames.join(','))
  // 抽查 zip 里的 docx 本身是合法 OOXML（含 document.xml + Heading 样式）
  const inner = await JSZip.loadAsync(await zip.file(docxNames[0]).async('nodebuffer'))
  const xml = await inner.file('word/document.xml').async('string')
  check('zip 内 docx 为真 OOXML（document.xml + Heading）', xml.includes('Heading1') || xml.includes('w:tbl'))

  /* ---------- 移除 / 清空 ---------- */
  await page.locator('button[aria-label^="移除"]').last().click()
  await page.waitForTimeout(300)
  body = await page.locator('body').innerText()
  check('移除后计数 -1', body.includes(`${cleanCount - 1} 个文件`))
  await page.getByRole('button', { name: '清空' }).click()
  await page.waitForTimeout(300)
  check('清空回空态', (await page.locator('body').innerText()).includes('还没有文件'))

  /* ---------- 移动端 ---------- */
  await page.setViewportSize({ width: 390, height: 844 })
  await page.locator('input[type=file]').setInputFiles(files.slice(0, 2))
  await page.waitForTimeout(600)
  const overflow = await page.evaluate(() => document.body.scrollWidth)
  check('移动端无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)

  check('无 console 错误', errs.length === 0, errs.slice(0, 3).join(' | '))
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
