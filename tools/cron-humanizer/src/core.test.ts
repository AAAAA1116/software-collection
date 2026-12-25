/* ============================================================
   crontab 翻译器 · 核心逻辑测试
   运行：node --test --experimental-strip-types src/core.test.ts

   所有用例都以固定日期为基准（不用当前时间），保证可复跑。
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  cronFromChinese,
  explainCron,
  nextLastWorkdays,
  nextRuns,
  parseCronLine,
} from './core.ts'

/** 本地时间构造：避免用 UTC 字符串导致时区偏移 */
const at = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min)

function parse(expr: string) {
  const p = parseCronLine(expr)
  assert.equal(p.ok, true, `应能解析：${expr}`)
  return p
}

describe('字段解析', () => {
  test('通配符与数值', () => {
    const p = parse('0 9 * * *')
    assert.deepEqual(p.spec.minute, [0])
    assert.deepEqual(p.spec.hour, [9])
    assert.equal(p.spec.dom.length, 31)
    assert.equal(p.spec.month.length, 12)
    assert.equal(p.spec.dow.length, 7)
  })

  test('区间、列表、步长', () => {
    assert.deepEqual(parse('0 9 * * 1-5').spec.dow, [1, 2, 3, 4, 5])
    assert.deepEqual(parse('0 9 * * 1,3,5').spec.dow, [1, 3, 5])
    assert.deepEqual(parse('*/15 * * * *').spec.minute, [0, 15, 30, 45])
    assert.deepEqual(parse('0 */2 * * *').spec.hour, [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22])
    assert.deepEqual(parse('10-20/2 * * * *').spec.minute, [10, 12, 14, 16, 18, 20])
  })

  test('周一 7 归一为 0（标准 cron 允许 7=周日）', () => {
    assert.deepEqual(parse('0 9 * * 7').spec.dow, [0])
    assert.deepEqual(parse('0 9 * * 0,7').spec.dow, [0])
  })

  test('月份与星期的英文名', () => {
    assert.deepEqual(parse('0 9 1 JAN *').spec.month, [1])
    assert.deepEqual(parse('0 9 * * MON-FRI').spec.dow, [1, 2, 3, 4, 5])
  })

  test('带命令的整行：命令如实返回', () => {
    const p = parse('0 9 * * 1-5 /usr/local/bin/backup.sh --quiet')
    assert.equal(p.expr, '0 9 * * 1-5')
    assert.equal(p.command, '/usr/local/bin/backup.sh --quiet')
    assert.equal(p.user, null)
  })

  test('系统 crontab 多一列用户名（/etc/crontab、/etc/cron.d）', () => {
    const p = parse('17 * * * * root cd / && run-parts --report /etc/cron.hourly')
    assert.equal(p.expr, '17 * * * *')
    assert.equal(p.user, 'root')
    assert.equal(p.command, 'cd / && run-parts --report /etc/cron.hourly')
  })

  test('用户级 crontab 无用户列：纯命令不被误判成用户名', () => {
    const p = parse('0 9 * * * /usr/local/bin/backup.sh --quiet')
    assert.equal(p.user, null)
    assert.equal(p.command, '/usr/local/bin/backup.sh --quiet')
    const q = parse('0 9 * * * cd / && run-parts /etc/cron.hourly')
    assert.equal(q.user, null)
    assert.equal(q.command, 'cd / && run-parts /etc/cron.hourly')
  })

  test('空输入 / 字段不足 5 个 → 明确报错', () => {
    const a = parseCronLine('')
    assert.equal(a.ok, false)
    const b = parseCronLine('0 9 * *')
    assert.equal(b.ok, false)
    assert.match((b as { error: string }).error, /字段数不够/)
  })

  test('越界 / 反向区间 / 非法步长 → 报错带提示', () => {
    const cases = ['60 9 * * *', '0 24 * * *', '0 9 0 * *', '0 9 * 13 *', '0 9 * * 8', '0 9 * * 5-1', '*/0 * * * *']
    for (const c of cases) {
      const r = parseCronLine(c)
      assert.equal(r.ok, false, `应报错：${c}`)
      assert.ok((r as { hint: string }).hint.length > 0, `缺 hint：${c}`)
    }
  })
})

describe('语义解释（含 OR 语义警告）', () => {
  test('工作日：只描述星期', () => {
    const { lines, warnings } = explainCron(parse('0 9 * * 1-5'))
    assert.ok(lines.some((l) => l.includes('周一')))
    assert.equal(warnings.length, 0)
  })

  test('日与周同时受限 → OR 语义警告（标准 cron 第一坑）', () => {
    const { warnings } = explainCron(parse('0 9 1 * 1'))
    assert.ok(warnings.some((w) => w.includes('OR')))
  })

  test('31 号 → 小月不触发提醒', () => {
    const { warnings } = explainCron(parse('0 0 31 * *'))
    assert.ok(warnings.some((w) => w.includes('31')))
  })

  test('2 月 29 号 → 闰年提醒；2 月 30 号 → 永不触发提醒', () => {
    assert.ok(explainCron(parse('0 0 29 2 *')).warnings.some((w) => w.includes('闰年')))
    assert.ok(explainCron(parse('0 0 30 2 *')).warnings.some((w) => w.includes('30')))
  })

  test('命令透传到解释里', () => {
    const { lines } = explainCron(parse('0 9 * * * /bin/echo hi'))
    assert.ok(lines.some((l) => l.includes('/bin/echo hi')))
  })

  test('系统 crontab 用户列被识别并单独解释（真实服务器 crontab 抓到的坑）', () => {
    const { lines } = explainCron(parse('47 6 * * 7 root test -x /usr/sbin/anacron || run-parts /etc/cron.weekly'))
    assert.ok(lines.some((l) => l.includes('执行用户：root')))
    const cmdLine = lines.find((l) => l.startsWith('执行命令：')) ?? ''
    assert.ok(cmdLine.includes('test -x /usr/sbin/anacron'), cmdLine)
    assert.ok(!/执行命令：root\b/.test(cmdLine), '用户名不能混进命令：' + cmdLine)
  })
})

describe('调度模拟 nextRuns', () => {
  test('每天 9 点：从 12-21 10:00 起 → 下次是 12-22 09:00', () => {
    const spec = parse('0 9 * * *').spec
    const { runs } = nextRuns(spec, at(2026, 12, 21, 10, 0), 3)
    assert.deepEqual(
      runs.map((d) => `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`),
      ['12/22 9:00', '12/23 9:00', '12/24 9:00'],
    )
  })

  test('基准时刻本身不算（从下一分钟起）', () => {
    const spec = parse('0 9 * * *').spec
    const { runs } = nextRuns(spec, at(2026, 12, 22, 9, 0), 1)
    assert.equal(runs[0]!.getDate(), 23)
  })

  test('工作日 9 点：跳过周末（12-25 周五 → 下次 12-28 周一）', () => {
    const spec = parse('0 9 * * 1-5').spec
    const { runs } = nextRuns(spec, at(2026, 12, 25, 10, 0), 1)
    assert.equal(runs[0]!.getMonth() + 1, 12)
    assert.equal(runs[0]!.getDate(), 28)
  })

  test('每周一三五 8:30：日期与星期对得上', () => {
    const spec = parse('30 8 * * 1,3,5').spec
    const { runs } = nextRuns(spec, at(2026, 12, 21, 9, 0), 4)
    assert.deepEqual(
      runs.map((d) => `${d.getMonth() + 1}/${d.getDate()}`),
      ['12/23', '12/25', '12/28', '12/30'],
    )
    assert.ok(runs.every((d) => [1, 3, 5].includes(d.getDay())))
    assert.ok(runs.every((d) => d.getHours() === 8 && d.getMinutes() === 30))
  })

  test('每月 1 号 0 点：跨年正确（12-21 → 2027-01-01）', () => {
    const spec = parse('0 0 1 * *').spec
    const { runs } = nextRuns(spec, at(2026, 12, 21, 10, 0), 2)
    assert.equal(runs[0]!.getFullYear(), 2027)
    assert.equal(runs[0]!.getMonth() + 1, 1)
    assert.equal(runs[0]!.getDate(), 1)
  })

  test('OR 语义：每月 1 号 **或** 周一 → 两者都出现（不是 AND）', () => {
    const spec = parse('0 9 1 * 1').spec
    const { runs } = nextRuns(spec, at(2026, 12, 21, 10, 0), 8)
    const hasFirst = runs.some((d) => d.getDate() === 1)
    const hasMonday = runs.some((d) => d.getDay() === 1)
    assert.ok(hasFirst && hasMonday, `应同时包含 1 号和周一：${runs.map((d) => d.toDateString()).join(' | ')}`)
    // AND 语义时会只剩「既1号又是周一」；这里应远多于 1 次
    assert.ok(runs.length === 8)
  })

  test('2 月 30 号：永不触发，给出说明而不是卡死', () => {
    const spec = parse('0 0 30 2 *').spec
    const { runs, exhausted, note } = nextRuns(spec, at(2026, 1, 1), 3, 4)
    assert.equal(runs.length, 0)
    assert.equal(exhausted, true)
    assert.match(note ?? '', /没有匹配/)
  })

  test('每 15 分钟：当天余下时间按顺序给出', () => {
    const spec = parse('*/15 * * * *').spec
    const { runs } = nextRuns(spec, at(2026, 12, 21, 10, 7), 4)
    assert.deepEqual(
      runs.map((d) => `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`),
      ['10:15', '10:30', '10:45', '11:00'],
    )
  })
})

describe('人话 → cron（规则翻译）', () => {
  test('每天 9 点', () => {
    const r = cronFromChinese('每天 9 点') as { ok: true; cron: string }
    assert.equal(r.cron, '0 9 * * *')
  })

  test('每周一三五 8:30', () => {
    const r = cronFromChinese('每周一三五 8:30') as { ok: true; cron: string }
    assert.equal(r.cron, '30 8 * * 1,3,5')
  })

  test('工作日 18:00', () => {
    assert.equal((cronFromChinese('工作日 18:00') as { cron: string }).cron, '0 18 * * 1-5')
  })

  test('每月 1 号和 15 号 9 点', () => {
    const r = cronFromChinese('每月 1 号和 15 号 9 点') as { ok: true; cron: string }
    assert.equal(r.cron, '0 9 1,15 * *')
  })

  test('每 30 分钟 / 每 2 小时 / 每小时', () => {
    assert.equal((cronFromChinese('每 30 分钟') as { cron: string }).cron, '*/30 * * * *')
    assert.equal((cronFromChinese('每 2 小时') as { cron: string }).cron, '0 */2 * * *')
    assert.equal((cronFromChinese('每小时') as { cron: string }).cron, '0 * * * *')
  })

  test('下午 3 点半 → 15:30', () => {
    const r = cronFromChinese('每天下午 3 点半') as { ok: true; cron: string }
    assert.equal(r.cron, '30 15 * * *')
  })

  test('周末 10 点', () => {
    assert.equal((cronFromChinese('周末 10 点') as { cron: string }).cron, '0 10 * * 0,6')
  })

  test('每年 3 月 8 日 9 点', () => {
    assert.equal((cronFromChinese('每年 3 月 8 日 9 点') as { cron: string }).cron, '0 9 8 3 *')
  })

  test('不支持的句式 → 明确报错 + 提示，不瞎猜', () => {
    for (const bad of ['随便什么时候', '隔三差五跑一下', '我想让它经常执行']) {
      const r = cronFromChinese(bad)
      assert.equal(r.ok, false, `应拒绝：${bad}`)
      assert.ok((r as { hint: string }).hint.length > 0)
    }
  })

  test('空输入 / 时间越界 → 报错', () => {
    assert.equal(cronFromChinese('').ok, false)
    assert.equal(cronFromChinese('每天 25 点').ok, false)
    assert.equal(cronFromChinese('每 0 分钟').ok, false)
    assert.equal(cronFromChinese('每月 32 号 9 点').ok, false)
  })

  test('人话生成的 cron 必须能被解析器接受（闭环）', () => {
    for (const text of ['每天 9 点', '每周一三五 8:30', '工作日 18:00', '每月 1 号和 15 号 9 点', '每 15 分钟', '每年 3 月 8 日 9 点']) {
      const r = cronFromChinese(text)
      assert.equal(r.ok, true, text)
      const p = parseCronLine((r as { cron: string }).cron)
      assert.equal(p.ok, true, `${text} -> ${(r as { cron: string }).cron}`)
    }
  })

  test('所有支持句式生成的都是恰好 5 字段（多写一个 * 会让任务永远不跑）', () => {
    for (const text of ['每天 9 点', '每周一三五 8:30', '工作日 18:00', '周末 10 点', '每月 1 号 9 点', '每月 1 号和 15 号 9 点', '每年 3 月 8 日 9 点', '每天下午 3 点半']) {
      const r = cronFromChinese(text) as { ok: true; cron: string }
      const fields = r.cron.trim().split(/\s+/)
      assert.equal(fields.length, 5, `${text} -> "${r.cron}" 有 ${fields.length} 段`)
    }
  })
})

describe('特殊表达式：每月最后一个工作日', () => {
  test('不伪造标准 cron 支持：明确报「标准表达不了」并给脚本方案', () => {
    const r = cronFromChinese('每月最后一个工作日 9 点') as {
      ok: true
      special?: { kind: string; expression: string }
      warnings: string[]
    }
    assert.equal(r.ok, true)
    assert.equal(r.special?.kind, 'last-workday')
    assert.equal(r.special?.expression, '0 9 * * 1-5')
    assert.ok(r.warnings.some((w) => w.includes('标准 Linux crontab 不支持')))
  })

  test('真实触发日：2026-12 的最后工作日是 12-31（周四），2027-01 是 01-29（周五）', () => {
    const days = nextLastWorkdays(at(2026, 12, 1), 2, 'workday')
    assert.deepEqual(
      days.map((d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`),
      ['2026-12-31', '2027-1-29'],
    )
    // 12-31 是周四；01-29 是周五（月末 31 是周日 → 往前周五）
    assert.equal(days[0]!.getDay(), 4)
    assert.equal(days[1]!.getDay(), 5)
  })

  test('最后一天模式：12-31、01-31', () => {
    const days = nextLastWorkdays(at(2026, 12, 1), 2, 'day')
    assert.deepEqual(
      days.map((d) => `${d.getMonth() + 1}-${d.getDate()}`),
      ['12-31', '1-31'],
    )
  })

  test('跨年：从 12-31 之后取最后工作日 → 01-29', () => {
    const days = nextLastWorkdays(at(2026, 12, 31, 12), 1, 'workday')
    assert.equal(days[0]!.getMonth() + 1, 1)
    assert.equal(days[0]!.getDate(), 29)
  })

  test('每月最后一天 9 点 也走脚本方案（不是 L 语法）', () => {
    const r = cronFromChinese('每月最后一天 9 点') as { ok: true; special?: { kind: string } }
    assert.equal(r.ok, true)
    assert.equal(r.special?.kind, 'last-day')
  })
})
