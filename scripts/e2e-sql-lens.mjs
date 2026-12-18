/* ============================================================
   EXPLAIN 透镜 · 端到端冒烟测试

   验证在真实浏览器里：
   1. 用示例分析（全表扫描 + 排序）→ 出评分、诊断、计划树
   2. 健康查询 → 满分、无诊断
   3. 表格格式输入 → 能解析
   4. 错误路径（空、乱贴）
   5. 移动端不溢出、无 console 错误

   用法：node scripts/e2e-sql-lens.mjs
   ============================================================ */

import { chromium } from 'playwright'

const BASE =
  process.env.SQL_LENS_URL ?? 'http://127.0.0.1:4178/tools/sql-explain-lens/'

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

const FULL_SCAN_JSON = JSON.stringify({
  query_block: {
    select_id: 1,
    cost_info: { query_cost: '205.50' },
    ordering_operation: {
      using_filesort: true,
      table: {
        table_name: 'orders',
        access_type: 'ALL',
        possible_keys: ['idx_user_id'],
        rows_examined_per_scan: 200000,
        filtered: '100.00',
        attached_condition: '(`db`.`orders`.`user_id` = 1)',
      },
    },
  },
})

const HEALTHY_JSON = JSON.stringify({
  query_block: {
    select_id: 1,
    table: {
      table_name: 'users',
      access_type: 'const',
      key: 'PRIMARY',
      rows_examined_per_scan: 1,
    },
  },
})

try {
  console.log(`\n验证目标: ${BASE}\n`)

  await page.goto(BASE, { waitUntil: 'networkidle' })
  check('页面可打开', true)
  check('标题包含「EXPLAIN 透镜」', (await page.title()).includes('EXPLAIN'))

  /* ---------- 1. 全表扫描 ---------- */
  await page.locator('#plan-input').fill(FULL_SCAN_JSON)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(700)

  let body = await page.locator('body').innerText()
  check('识别出全表扫描', body.includes('全表扫描') || body.includes('type=ALL'))
  check('识别出 Using filesort', body.includes('文件排序') || body.includes('filesort'))
  check('显示健康分', /健康分/.test(body) && /\d+/.test(body))
  check('显示「为什么会慢」', body.includes('为什么会慢'))
  check('显示「怎么改」', body.includes('怎么改'))
  check('显示「怎么确认改好了」', body.includes('怎么确认改好了'))
  check('显示执行计划树', body.includes('执行计划树'))
  check('显示节点明细表', body.includes('节点明细'))
  check('表名 orders 出现', body.includes('orders'))
  check('给出候选索引提示', body.includes('idx_user_id'))

  /* ---------- 2. 健康查询 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill(HEALTHY_JSON)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(600)
  body = await page.locator('body').innerText()
  check('健康查询显示「健康」', body.includes('健康'))
  check('健康查询没有诊断项', !body.includes('发现 1 个问题') && !body.includes('发现 2 个问题'))

  /* ---------- 3. 表格格式 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  const tableInput = `+----+-------------+--------+------------+------+---------------+------+---------+------+--------+----------+----------------+
| id | select_type | table  | partitions | type | possible_keys | key  | key_len | ref  | rows   | filtered | Extra          |
+----+-------------+--------+------------+------+---------------+------+---------+------+--------+----------+----------------+
|  1 | SIMPLE      | orders | NULL       | ALL  | NULL          | NULL | NULL    | NULL | 200000 |   100.00 | Using filesort |
+----+-------------+--------+------------+------+---------------+------+---------+------+--------+----------+----------------+`
  await page.locator('#plan-input').fill(tableInput)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(600)
  body = await page.locator('body').innerText()
  check('表格格式也能解析', body.includes('表格格式') || body.includes('orders'))

  /* ---------- 4. 错误路径 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(300)
  check('空输入有错误提示', (await page.getByRole('alert').count()) > 0)

  await page.locator('#plan-input').fill('今天天气不错')
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(400)
  body = await page.locator('body').innerText()
  check('乱贴内容有解析失败提示', body.includes('解析失败'))

  /* ---------- 5. 移动端 ---------- */
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill(FULL_SCAN_JSON)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(600)
  const overflow = await page.evaluate(() => document.body.scrollWidth)
  check('移动端无横向溢出', overflow <= 392, `scrollWidth=${overflow}`)

  /* ---------- 6. 无错误 ---------- */
  check('无 console 错误', errors.length === 0, errors.slice(0, 2).join(' | '))
  check('无失败请求', badRequests.length === 0, badRequests.slice(0, 2).join(' | '))

  /* ============================================================
     以下是【深测反馈】补的回归断言
     ============================================================ */

  /* ---------- 7. markdown 行内渲染 ---------- */
  await page.setViewportSize({ width: 1100, height: 900 })
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill(FULL_SCAN_JSON)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(700)

  const codeCount = await page.locator('code').count()
  const strongCount = await page.locator('strong').count()
  const bodyText = await page.locator('body').innerText()
  check('markdown 的 `代码` 被渲染成 <code>', codeCount > 0, `code=${codeCount}`)
  check('markdown 的 **粗体** 被渲染成 <strong>', strongCount > 0, `strong=${strongCount}`)
  check('没有字面 ** 残留', !bodyText.includes('**'))
  check('没有字面反引号残留', !bodyText.includes('`'))

  /* ---------- 8. 页面有 h1 ---------- */
  check('页面有 <h1> 一级标题', (await page.locator('h1').count()) >= 1)

  /* ---------- 9. 选示例自动分析 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.getByRole('button', { name: '用示例试一下' }).click()
  await page.waitForTimeout(200)
  await page.getByRole('button', { name: '健康的索引查询' }).click()
  await page.waitForTimeout(800)
  const afterSample = await page.locator('body').innerText()
  check('选示例后自动分析（不用再点按钮）', afterSample.includes('健康分'))

  /* ---------- 10. 节点点击 → 高亮诊断卡 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill(FULL_SCAN_JSON)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(700)

  const clickableNode = page.locator('[role="button"]').filter({ hasText: '点击查看' }).first()
  check('计划树有问题节点可点击', (await clickableNode.count()) > 0)
  if ((await clickableNode.count()) > 0) {
    await clickableNode.click()
    await page.waitForTimeout(700)
    check('点击后节点被选中', (await page.locator('[role="button"][aria-pressed="true"]').count()) > 0)
    // 至少有一张诊断卡被高亮（outline solid）
    let highlighted = 0
    const articles = page.locator('article')
    const n = await articles.count()
    for (let i = 0; i < n; i++) {
      if ((await articles.nth(i).evaluate((e) => getComputedStyle(e).outlineStyle)) === 'solid') {
        highlighted++
      }
    }
    check('点击节点后对应诊断卡高亮', highlighted > 0, `highlighted=${highlighted}`)
  }

  /* ---------- 11. 复制报告 ---------- */
  check('有复制报告按钮', (await page.getByRole('button', { name: '复制报告' }).count()) > 0)

  /* ---------- 12. 带 SQL 前缀的 JSON ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill(`EXPLAIN FORMAT=JSON SELECT * FROM orders;\n\n${FULL_SCAN_JSON}`)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(800)
  check('带 SQL 前缀的 JSON 能解析', !(await page.locator('body').innerText()).includes('解析失败'))

  /* ---------- 13. PostgreSQL 专门提示 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill('Seq Scan on orders  (cost=0.00..35.50 rows=2550 width=4)')
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(500)
  const pgBody = await page.locator('body').innerText()
  check('PostgreSQL 计划有专门提示', pgBody.includes('PostgreSQL'))

  /* ---------- 14. 子查询按 select_type 区分 ---------- */
  await page.getByRole('button', { name: '清空', exact: true }).click()
  await page.locator('#plan-input').fill(`+----+--------------------+--------+------+---------------+------+---------+------+------+----------+-------------+
| id | select_type        | table  | type | possible_keys | key  | key_len | ref  | rows | filtered | Extra       |
+----+--------------------+--------+------+---------------+------+---------+------+------+----------+-------------+
|  1 | PRIMARY            | orders | ALL  | NULL          | NULL | NULL    | NULL | 1000 |   100.00 | NULL        |
|  2 | DEPENDENT SUBQUERY | users  | ref  | idx_user      | idx  | 8       | func |    1 |   100.00 | Using where |
+----+--------------------+--------+------+---------------+------+---------+------+------+----------+-------------+`)
  await page.getByRole('button', { name: '分析' }).click()
  await page.waitForTimeout(700)
  const sqBody = await page.locator('body').innerText()
  check('子查询不会被画成「嵌套循环 JOIN」', !sqBody.includes('嵌套循环 JOIN'))
  check('子查询有专门节点', sqBody.includes('子查询'))

  /* ---------- 15. 1 个严重问题时不写「0 个警告」 ---------- */
  check('不出现「0 个警告」', !sqBody.includes('0 个警告'))

  /* ---------- 16. 最近记录（localStorage） ---------- */
  check('有最近记录面板', (await page.locator('body').innerText()).includes('最近记录'))
  const stored = await page.evaluate(() => {
    try {
      return localStorage.getItem('sc.sql-explain-lens.history.v1')
    } catch {
      return null
    }
  })
  check('分析结果写入 localStorage', Boolean(stored && stored.length > 2))

  /* ---------- 17. 源码链接不再是 TODO 占位 ---------- */
  const allHrefs = await page.locator('a[href]').evaluateAll((els) =>
    els.map((e) => e.getAttribute('href') ?? ''),
  )
  check(
    '没有 github.com/TODO 死链',
    !allHrefs.some((h) => h.includes('github.com/TODO')),
    allHrefs.filter((h) => h.includes('TODO')).join(' | '),
  )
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


