/* ============================================================
   DDL 汇总台 · 核心逻辑测试

   为什么写测试：时间解析是最容易出错的地方。
   手点几下测试不算数——"周五"在不同日子点出来的结果不一样，
   必须用固定 now 才能验证真实行为。

   运行：node --test src/core.test.ts
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import {
  parseLine,
  parseNumber,
  getUrgency,
  sortItems,
  groupByUrgency,
  formatCountdown,
  startOfDay,
  toCsv,
  toIcs,
  findDuplicate,
  importCsv,
  importJson,
  type DdlItem,
} from './core.ts'

/** 固定基准时间：2026-12-17 是周四 14:30（本地时区） */
const NOW = new Date(2026, 11, 17, 14, 30, 0).getTime()

function mustParse(text: string) {
  const r = parseLine(text, NOW)
  assert.equal(r.ok, true, `期望解析成功，实际失败：${!r.ok ? r.error : ''} (${text})`)
  return (r as { ok: true; item: Omit<DdlItem, 'id' | 'createdAt' | 'done'> }).item
}

describe('日期解析', () => {
  test('绝对日期 12-25，默认 23:59', () => {
    const item = mustParse('数据结构 期末项目 12-25')
    assert.equal(item.course, '数据结构')
    assert.equal(item.title, '期末项目')
    const d = new Date(item.dueAt)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 25)
    assert.equal(d.getHours(), 23)
    assert.equal(d.getMinutes(), 59)
  })

  test('绝对日期 + 斜杠格式', () => {
    const item = mustParse('英语 作文 12/28')
    const d = new Date(item.dueAt)
    assert.equal(d.getDate(), 28)
  })

  test('明天', () => {
    const item = mustParse('高数 作业3 明天')
    const d = new Date(item.dueAt)
    assert.equal(d.getDate(), 18)
  })

  test('后天', () => {
    const item = mustParse('物理 实验报告 后天')
    const d = new Date(item.dueAt)
    assert.equal(d.getDate(), 19)
  })

  test('今晚默认 23:00', () => {
    const item = mustParse('思修 心得体会 今晚')
    const d = new Date(item.dueAt)
    assert.equal(d.getDate(), 17)
    assert.equal(d.getHours(), 23)
    assert.equal(d.getMinutes(), 0)
  })

  test('周五 = 明天（今天周四）', () => {
    const item = mustParse('高数 作业3 周五')
    const d = new Date(item.dueAt)
    assert.equal(d.getDay(), 5, '周五')
    assert.equal(d.getDate(), 18)
  })

  test('下周三 = 下周的周三，不是本周', () => {
    const item = mustParse('英语 演讲 下周三')
    const d = new Date(item.dueAt)
    assert.equal(d.getDay(), 3, '周三')
    assert.equal(d.getDate(), 23, '12-23 是下周三')
  })

  test('本周一（已过）→ 算下周一，不返回过去', () => {
    const item = mustParse('体育 打卡 周一')
    assert.ok(item.dueAt > NOW, '不能解析成过去的时间')
  })

  test('非法日期被拒绝', () => {
    const r = parseLine('高数 作业 13-45', NOW)
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /日期不合法/)
  })

  test('2 月 30 日被拒绝', () => {
    const r = parseLine('高数 作业 2-30', NOW)
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /没有这一天/)
  })
})

/* ============================================================
   以下两组是【用户真实使用后反馈的问题】补的回归测试
   ——"十天后、2027年1月1号这些都无法识别" + "CSV 全是 ?"
   ============================================================ */

describe('回归：中文日期与相对表达（用户反馈 #1）', () => {
  test('十天后', () => {
    const item = mustParse('高数 作业 十天后')
    const d = new Date(item.dueAt)
    assert.equal(d.getDate(), 27, '12-17 + 10 天 = 12-27')
    assert.equal(d.getHours(), 23)
    assert.equal(d.getMinutes(), 59)
  })

  test('三天后 / 两周后', () => {
    assert.equal(new Date(mustParse('英语 作业 三天后').dueAt).getDate(), 20)
    assert.equal(new Date(mustParse('英语 作业 两周后').dueAt).getDate(), 31)
  })

  test('一个月后', () => {
    const d = new Date(mustParse('论文 初稿 一个月后').dueAt)
    assert.equal(d.getMonth(), 0, '2027 年 1 月')
    assert.equal(d.getDate(), 17)
  })

  test('2027年1月1号（带年份）', () => {
    const item = mustParse('高数 作业 2027年1月1号')
    const d = new Date(item.dueAt)
    assert.equal(d.getFullYear(), 2027)
    assert.equal(d.getMonth(), 0)
    assert.equal(d.getDate(), 1)
    assert.equal(d.getHours(), 23)
  })

  test('2027年1月1日 + 时刻', () => {
    const item = mustParse('高数 作业 2027年1月1日 18点')
    const d = new Date(item.dueAt)
    assert.equal(d.getFullYear(), 2027)
    assert.equal(d.getHours(), 18)
  })

  test('1月5号（无年份，跨年推断到明年）', () => {
    const item = mustParse('英语 作文 1月5号')
    const d = new Date(item.dueAt)
    assert.equal(d.getMonth(), 0)
    assert.equal(d.getDate(), 5)
    // 现在 12 月，1 月 5 号应是明年
    assert.equal(d.getFullYear(), 2027, '不应解析成过去的 2026-01-05')
  })

  test('12月25号（无年份，今年）', () => {
    const item = mustParse('英语 作文 12月25号')
    const d = new Date(item.dueAt)
    assert.equal(d.getFullYear(), 2026)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 25)
  })

  test('中文数字：十二月二十五号', () => {
    const item = mustParse('高数 作业 十二月二十五号')
    const d = new Date(item.dueAt)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 25)
  })

  test('下个月1号', () => {
    const item = mustParse('英语 作业 下个月1号')
    const d = new Date(item.dueAt)
    assert.equal(d.getMonth(), 0, '下个月是 2027-01')
    assert.equal(d.getDate(), 1)
    assert.equal(d.getFullYear(), 2027)
  })

  test('下下个月', () => {
    const d = new Date(mustParse('英语 作业 下下个月').dueAt)
    assert.equal(d.getMonth(), 1, '2027-02')
  })

  test('不存在的日期被拒绝（下个月30号 → 2月无30号）', () => {
    const r = parseLine('高数 作业 2027年2月30号', NOW)
    assert.equal(r.ok, false)
  })

  test('2027年13月 → 月份非法', () => {
    const r = parseLine('高数 作业 2027年13月1号', NOW)
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /月份不合法/)
  })

  test('旧的写法仍然可用（回归保护）', () => {
    assert.equal(mustParse('高数 作业 12-25').course, '高数')
    assert.equal(mustParse('高数 作业 周五18点').course, '高数')
    assert.equal(mustParse('高数 作业 明天').course, '高数')
  })

  test('时间段被完整剔除，不污染课程/任务名', () => {
    const item = mustParse('高数 作业3 十天后')
    assert.equal(item.course, '高数')
    assert.equal(item.title, '作业3', '「十天后」不该留在标题里')
  })

  test('中文数字解析', () => {
    assert.equal(parseNumber('十'), 10)
    assert.equal(parseNumber('十五'), 15)
    assert.equal(parseNumber('二十'), 20)
    assert.equal(parseNumber('二十五'), 25)
    assert.equal(parseNumber('三'), 3)
    assert.equal(parseNumber('10'), 10)
    assert.equal(parseNumber(''), null)
  })

  test('「之前」「截止」不污染标题', () => {
    const a = mustParse('高数 作业 周五之前')
    assert.equal(a.title, '作业')
    const b = mustParse('高数 作业 12月31日截止')
    assert.equal(b.title, '作业')
  })

  test('24点 → 当天 23:59', () => {
    const d = new Date(mustParse('高数 作业 本周日 24点').dueAt)
    assert.equal(d.getHours(), 23)
    assert.equal(d.getMinutes(), 59)
  })

  test('今晚12点 → 当天 23:59（不是中午）', () => {
    const d = new Date(mustParse('高数 作业 今晚12点').dueAt)
    assert.equal(d.getDate(), 17)
    assert.equal(d.getHours(), 23)
    assert.equal(d.getMinutes(), 59)
  })

  test('明天中午（无具体小时）→ 12:00', () => {
    const d = new Date(mustParse('高数 作业 明天中午').dueAt)
    assert.equal(d.getDate(), 18)
    assert.equal(d.getHours(), 12)
  })

  test('月底 → 本月最后一天', () => {
    const d = new Date(mustParse('高数 作业 月底').dueAt)
    assert.equal(d.getMonth(), 11)
    assert.equal(d.getDate(), 31)
  })

  test('下个月底 → 下月最后一天', () => {
    const d = new Date(mustParse('高数 作业 下个月底').dueAt)
    assert.equal(d.getMonth(), 0)
    assert.equal(d.getDate(), 31, '2027 年 1 月 31 日')
  })

  test('中午文数字时刻：十二点 / 三点半 / 晚上八点', () => {
    assert.equal(new Date(mustParse('高数 作业 明天 十二点').dueAt).getHours(), 12)
    const half = new Date(mustParse('高数 作业 明天 三点半').dueAt)
    assert.equal(half.getHours(), 3)
    assert.equal(half.getMinutes(), 30)
    assert.equal(new Date(mustParse('高数 作业 明天 晚上八点').dueAt).getHours(), 20)
  })
})

describe('回归：CSV 中文乱码（用户反馈 #2）', () => {
  test('CSV 以 UTF-8 BOM 开头', () => {
    const csv = toCsv([{
      id: 'x', course: '高数', title: '作业', dueAt: NOW,
      source: 'note', weight: 2, done: false, createdAt: NOW,
    }])
    assert.equal(csv.charCodeAt(0), 0xfeff, '必须带 BOM，否则 Excel 打开中文变 ?')
  })

  test('BOM 的字节形式是 EF BB BF', () => {
    const csv = toCsv([])
    const hex = Buffer.from(csv, 'utf8').subarray(0, 3).toString('hex')
    assert.equal(hex, 'efbbbf')
  })

  test('中文内容完整（BOM 不影响数据）', () => {
    const csv = toCsv([{
      id: 'x', course: '高等数学', title: '作业三', dueAt: NOW,
      source: 'wechat', weight: 2, done: false, createdAt: NOW,
    }])
    assert.match(csv, /高等数学/)
    assert.match(csv, /微信群/)
    assert.match(csv, /未完成/)
  })

  test('行尾用 CRLF（Excel 更兼容）', () => {
    const csv = toCsv([{
      id: 'x', course: '高数', title: '作业', dueAt: NOW,
      source: 'note', weight: 2, done: false, createdAt: NOW,
    }])
    assert.match(csv, /\r\n/)
  })
})

describe('时刻解析', () => {
  test('周五18点', () => {
    const item = mustParse('高数 作业3 周五18点')
    const d = new Date(item.dueAt)
    assert.equal(d.getDay(), 5)
    assert.equal(d.getHours(), 18)
  })

  test('23:59 冒号格式', () => {
    const item = mustParse('英语 作文 12-25 23:59')
    const d = new Date(item.dueAt)
    assert.equal(d.getHours(), 23)
    assert.equal(d.getMinutes(), 59)
  })

  test('晚上8点 → 20:00', () => {
    const item = mustParse('社团 总结 明天 晚上8点')
    const d = new Date(item.dueAt)
    assert.equal(d.getHours(), 20)
  })

  test('下午3点 → 15:00', () => {
    const item = mustParse('班会 明天 下午3点')
    const d = new Date(item.dueAt)
    assert.equal(d.getHours(), 15)
  })

  test('中午12点 → 12:00', () => {
    const item = mustParse('物理 实验 下周三 中午12点')
    const d = new Date(item.dueAt)
    assert.equal(d.getHours(), 12)
  })

  test('点半', () => {
    const item = mustParse('高数 补交 明天 18点半')
    const d = new Date(item.dueAt)
    assert.equal(d.getHours(), 18)
    assert.equal(d.getMinutes(), 30)
  })

  test('只写时刻且今天已过 → 顺延到明天', () => {
    // NOW 是 14:30，写 10 点应该算明天
    const item = mustParse('英语 默写 10点')
    const d = new Date(item.dueAt)
    assert.equal(d.getDate(), 18)
    assert.equal(d.getHours(), 10)
  })
})

describe('重要度识别', () => {
  test('大作业 → weight 3', () => {
    const item = mustParse('数据结构 大作业 12-25')
    assert.equal(item.weight, 3)
  })

  test('小测 → weight 1', () => {
    const item = mustParse('高数 小测 周五')
    assert.equal(item.weight, 1)
  })

  test('默认 weight 2', () => {
    const item = mustParse('英语 作业 周五')
    assert.equal(item.weight, 2)
  })
})

describe('错误处理', () => {
  test('空输入', () => {
    const r = parseLine('   ', NOW)
    assert.equal(r.ok, false)
  })

  test('超长输入', () => {
    const r = parseLine('高数 '.repeat(100), NOW)
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /太长/)
  })

  test('没有时间', () => {
    const r = parseLine('高数 作业3', NOW)
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.error, /没找到时间/)
      assert.ok(r.hint, '应该给出修改提示')
    }
  })
})

describe('紧急度计算', () => {
  test('已逾期', () => {
    assert.equal(getUrgency(startOfDay(NOW) - 86_400_000, NOW), 'overdue')
  })

  test('今天（还没到时刻）', () => {
    assert.equal(getUrgency(NOW + 3_600_000, NOW), 'today')
  })

  test('DDL-3：今天但已过时刻 → today-past（不再混进"今天"组）', () => {
    // NOW = 2026-12-17 14:30；今天 10:00 已过
    const todayPast = new Date(2026, 11, 17, 10, 0, 0).getTime()
    assert.equal(getUrgency(todayPast, NOW), 'today-past')
  })

  test('DDL-3：今天恰好等于 now（不是过去）→ today', () => {
    assert.equal(getUrgency(NOW, NOW), 'today')
  })

  test('DDL-3：昨天 23:59 → overdue（跨天）', () => {
    const lastNight = new Date(2026, 11, 16, 23, 59, 0).getTime()
    assert.equal(getUrgency(lastNight, NOW), 'overdue')
  })

  test('DDL-3：today-past 排在 today 之前（更紧急）', () => {
    const past = new Date(2026, 11, 17, 10, 0, 0).getTime()
    const future = new Date(2026, 11, 17, 23, 0, 0).getTime()
    const base = {
      course: '课',
      title: '任务',
      source: 'note' as const,
      weight: 2 as const,
      done: false,
      createdAt: NOW,
    }
    const items = [
      { ...base, id: 'future', dueAt: future },
      { ...base, id: 'past', dueAt: past },
    ]
    const sorted = sortItems(items, NOW)
    assert.equal(sorted[0]!.id, 'past', '今天已过时刻的应排在今天未到时刻之前')
  })

  test('3 天内', () => {
    assert.equal(getUrgency(NOW + 2 * 86_400_000, NOW), 'soon')
  })

  test('本周', () => {
    assert.equal(getUrgency(NOW + 5 * 86_400_000, NOW), 'week')
  })

  test('更远', () => {
    assert.equal(getUrgency(NOW + 30 * 86_400_000, NOW), 'later')
  })
})

describe('排序与分组', () => {
  const mk = (over: Partial<DdlItem>): DdlItem => ({
    id: Math.random().toString(36).slice(2),
    course: '课',
    title: '任务',
    dueAt: NOW + 86_400_000,
    source: 'note',
    weight: 2,
    done: false,
    createdAt: NOW,
    ...over,
  })

  test('未完成排前，已完成沉底', () => {
    const done = mk({ done: true, dueAt: NOW + 3_600_000 })
    const undone = mk({ done: false, dueAt: NOW + 10 * 86_400_000 })
    const sorted = sortItems([done, undone], NOW)
    assert.equal(sorted[0]!.done, false)
  })

  test('紧急度优先于重要度：今晚的小作业排在远处的大作业前', () => {
    const urgentMinor = mk({ weight: 1, dueAt: NOW + 3_600_000 })
    const farMajor = mk({ weight: 3, dueAt: NOW + 20 * 86_400_000 })
    const sorted = sortItems([farMajor, urgentMinor], NOW)
    assert.equal(sorted[0]!.weight, 1, '紧急的应该在前')
  })

  test('同紧急度内重要度高的在前', () => {
    const a = mk({ weight: 1, dueAt: NOW + 5 * 86_400_000 })
    const b = mk({ weight: 3, dueAt: NOW + 5 * 86_400_000 })
    const sorted = sortItems([a, b], NOW)
    assert.equal(sorted[0]!.weight, 3)
  })

  test('分组不含空组', () => {
    const groups = groupByUrgency([mk({ dueAt: NOW + 3_600_000 })], NOW)
    assert.equal(groups.length, 1)
    assert.equal(groups[0]!.urgency, 'today')
  })
})

describe('倒计时文案', () => {
  test('逾期', () => {
    assert.match(formatCountdown(NOW - 2 * 86_400_000, NOW), /逾期/)
  })

  test('今天', () => {
    assert.match(formatCountdown(NOW + 3 * 3_600_000, NOW), /今天/)
  })

  test('明天', () => {
    const tomorrow = startOfDay(NOW) + 86_400_000 + 10 * 3_600_000
    assert.equal(formatCountdown(tomorrow, NOW), '明天')
  })
})

describe('导出', () => {
  const sample: DdlItem[] = [{
    id: 'x1',
    course: '高数, 上',
    title: '作业"3"',
    dueAt: NOW,
    source: 'wechat',
    weight: 2,
    done: false,
    createdAt: NOW,
  }]

  test('CSV 正确转义逗号和引号', () => {
    const csv = toCsv(sample)
    assert.match(csv, /"高数, 上"/)
    assert.match(csv, /"作业""3"""/)
  })

  test('ICS 结构完整', () => {
    const ics = toIcs(sample)
    assert.match(ics, /BEGIN:VCALENDAR/)
    assert.match(ics, /BEGIN:VEVENT/)
    assert.match(ics, /END:VEVENT/)
    assert.match(ics, /END:VCALENDAR/)
    assert.match(ics, /SUMMARY:\[高数\\, 上\]/)
  })

  test('ICS 跳过已完成', () => {
    const ics = toIcs([{ ...sample[0]!, done: true }])
    assert.doesNotMatch(ics, /BEGIN:VEVENT/)
  })
})

/* ============================================================
   以下整组是【整站体检报告】补的回归测试（DDL-4/5/6 + 导入）
   ============================================================ */

describe('DDL-4 CSV 公式注入', () => {
  const mkItem = (course: string, title: string): DdlItem => ({
    id: 'x',
    course,
    title,
    dueAt: NOW,
    source: 'note',
    weight: 2,
    done: false,
    createdAt: NOW,
  })

  test('以 = 开头的字段前置单引号', () => {
    const csv = toCsv([mkItem('=1+1', '普通任务')])
    assert.ok(csv.includes("'=1+1"), `期望单引号前缀，实际：${csv}`)
  })

  test('以 + - @ 开头同样前置单引号', () => {
    for (const prefix of ['+', '-', '@']) {
      const csv = toCsv([mkItem('普通', `${prefix}1+1`)])
      assert.ok(csv.includes(`'${prefix}1+1`), `前缀 ${prefix} 应被转义`)
    }
  })

  test('普通内容不加单引号', () => {
    const csv = toCsv([mkItem('高数', '作业3')])
    assert.ok(csv.includes('高数,作业3'))
    assert.ok(!csv.includes("'高数"))
  })
})

describe('DDL-5 ICS 行宽（RFC 5545 要求 ≤ 75 octet）', () => {
  const longItem: DdlItem = {
    id: 'long',
    course: '数据结构',
    title: '非常长的任务标题'.repeat(15),
    dueAt: NOW,
    source: 'note',
    weight: 2,
    done: false,
    createdAt: NOW,
  }

  test('导出的每一行都不超过 75 个字符（纯 ASCII 检查足够近似）', () => {
    const ics = toIcs([longItem])
    const lines = ics.split('\r\n')
    const tooLong = lines.filter((l) => l.length > 75)
    assert.equal(tooLong.length, 0, `有 ${tooLong.length} 行超过 75 字符，最长 ${Math.max(...lines.map((l) => l.length))}`)
  })

  test('长行被折行（续行以空格开头）', () => {
    const ics = toIcs([longItem])
    assert.match(ics, /\r\n /, '应有以空格开头的续行')
  })
})

describe('DDL-6 重复检测', () => {
  const base: DdlItem = {
    id: 'a',
    course: '高数',
    title: '作业3',
    dueAt: NOW,
    source: 'note',
    weight: 2,
    done: false,
    createdAt: NOW,
  }

  test('课程+任务+截止时间全同 → 判重', () => {
    assert.ok(findDuplicate([base], { course: '高数', title: '作业3', dueAt: NOW }))
  })

  test('截止时间不同 → 不算重复', () => {
    assert.equal(findDuplicate([base], { course: '高数', title: '作业3', dueAt: NOW + 1000 }), null)
  })

  test('任务名不同 → 不算重复', () => {
    assert.equal(findDuplicate([base], { course: '高数', title: '作业4', dueAt: NOW }), null)
  })
})

describe('DDL-2 导入（CSV / JSON 回灌）', () => {
  test('JSON 导入自己的导出格式', () => {
    const items: DdlItem[] = [{
      id: 'j1', course: '高数', title: '作业', dueAt: NOW,
      source: 'wechat', weight: 3, done: false, createdAt: NOW,
    }]
    const raw = JSON.stringify({ items, exportedAt: new Date().toISOString() })
    const res = importJson(raw)
    assert.equal(res.error, undefined)
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0]!.course, '高数')
    assert.equal(res.items[0]!.weight, 3)
  })

  test('JSON 裸数组也能导入', () => {
    const raw = JSON.stringify([{ course: 'a', title: 'b', dueAt: NOW }])
    const res = importJson(raw)
    assert.equal(res.items.length, 1)
  })

  test('坏 JSON 给出错误', () => {
    const res = importJson('{ not json')
    assert.ok(res.error)
  })

  test('CSV 导入自己导出的格式', () => {
    const csv = toCsv([{
      id: 'x', course: '高数', title: '作业3', dueAt: NOW,
      source: 'note', weight: 2, done: false, createdAt: NOW,
    }])
    const res = importCsv(csv)
    assert.equal(res.error, undefined)
    assert.equal(res.items.length, 1)
    assert.equal(res.items[0]!.course, '高数')
    assert.equal(res.items[0]!.title, '作业3')
    assert.equal(res.items[0]!.dueAt, new Date(2026, 11, 17, 14, 30).getTime())
  })

  test('CSV 带 BOM 也能导入', () => {
    const csv = toCsv([{
      id: 'x', course: 'a', title: 'b', dueAt: NOW,
      source: 'note', weight: 2, done: false, createdAt: NOW,
    }])
    assert.equal(csv.charCodeAt(0), 0xfeff)
    const res = importCsv(csv)
    assert.equal(res.items.length, 1)
  })

  test('CSV 缺列时报错', () => {
    const res = importCsv('a,b,c\n1,2,3')
    assert.ok(res.error)
  })
})