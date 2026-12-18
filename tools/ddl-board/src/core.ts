/* ============================================================
   DDL 汇总台 · 核心逻辑

   设计原则（面试时可以直接讲）：
   1. 纯函数，无副作用 —— 便于写测试，也便于我推理
   2. 时间计算全部基于"相对当下的天数"，不做绝对日期硬编码
   3. 解析失败必须给出可操作的错误，不是静默失败
   ============================================================ */

export interface DdlItem {
  id: string
  /** 课程名，如「高等数学」 */
  course: string
  /** 任务名，如「作业 3」 */
  title: string
  /** 截止时间戳（毫秒） */
  dueAt: number
  /** 来源：群 / 教务 / 学习通 / 手记 */
  source: Source
  /** 权重 1-3，3 表示占比大的大作业 */
  weight: 1 | 2 | 3
  /** 已完成 */
  done: boolean
  createdAt: number
}

export type Source = 'wechat' | 'edu' | 'xuexitong' | 'note'

export const SOURCE_LABEL: Record<Source, string> = {
  wechat: '微信群',
  edu: '教务系统',
  xuexitong: '学习通',
  note: '随手记',
}

/** 紧急度分组 */
export type Urgency = 'overdue' | 'today-past' | 'today' | 'soon' | 'week' | 'later'

export const URGENCY_LABEL: Record<Urgency, string> = {
  overdue: '已逾期',
  'today-past': '今天（已过时刻）',
  today: '今天',
  soon: '3 天内',
  week: '本周',
  later: '更远',
}

const DAY_MS = 86_400_000

/**
 * 计算某条目相对 now 的紧急度。
 * 关键决策：用「自然日差」而不是「小时差」。
 * 理由：23:00 的 ddl 和 01:00 的 ddl 对我来说都是"今天要交"，
 *       按小时算会显示成"2小时后"和"4小时后"，没有区分意义。
 *
 * 但「今天已过时刻」必须单独成组（DDL-3）：
 * 之前按自然日分组，所以 19:30 已过的条目还在"今天"组，
 * 而卡片文案按毫秒判断显示"已逾期" → 头部统计/分组/卡片三处自相矛盾。
 * 现在：dueAt < now 且还是今天 → 'today-past'。
 */
export function getUrgency(dueAt: number, now = Date.now()): Urgency {
  const dueDay = startOfDay(dueAt)
  const today = startOfDay(now)
  const dayDiff = Math.round((dueDay - today) / DAY_MS)

  if (dayDiff < 0) return 'overdue'
  if (dayDiff === 0) return dueAt < now ? 'today-past' : 'today'
  if (dayDiff <= 3) return 'soon'
  if (dayDiff <= 7) return 'week'
  return 'later'
}

/**
 * 紧急度排序权重。
 * 注意：weight（任务重要性）只在同一紧急度内起作用，
 * 不能让一个"下周的重要大作业"排到"今晚截止的小作业"前面。
 */
const URGENCY_ORDER: Record<Urgency, number> = {
  overdue: 0,
  'today-past': 1,
  today: 2,
  soon: 3,
  week: 4,
  later: 5,
}

export function sortItems(items: DdlItem[], now = Date.now()): DdlItem[] {
  return [...items].sort((a, b) => {
    // 1. 未完成的排前面
    if (a.done !== b.done) return a.done ? 1 : -1

    // 2. 按紧急度
    const ua = URGENCY_ORDER[getUrgency(a.dueAt, now)]
    const ub = URGENCY_ORDER[getUrgency(b.dueAt, now)]
    if (ua !== ub) return ua - ub

    // 3. 同紧急度内，重要度高的优先
    if (a.weight !== b.weight) return b.weight - a.weight

    // 4. 最后按截止时间
    return a.dueAt - b.dueAt
  })
}

/** 按紧急度分组，空组不返回 */
export function groupByUrgency(
  items: DdlItem[],
  now = Date.now(),
): Array<{ urgency: Urgency; items: DdlItem[] }> {
  const sorted = sortItems(items, now)
  const order: Urgency[] = ['overdue', 'today-past', 'today', 'soon', 'week', 'later']
  const buckets = new Map<Urgency, DdlItem[]>()

  for (const item of sorted) {
    const u = getUrgency(item.dueAt, now)
    const list = buckets.get(u) ?? []
    list.push(item)
    buckets.set(u, list)
  }

  return order
    .filter((u) => buckets.has(u))
    .map((u) => ({ urgency: u, items: buckets.get(u)! }))
}

/** 人类可读的倒计时，如「还有 3 天」「今晚 23:00」「已逾期 2 天」 */
export function formatCountdown(dueAt: number, now = Date.now()): string {
  const ms = dueAt - now
  const dayDiff = Math.round((startOfDay(dueAt) - startOfDay(now)) / DAY_MS)

  if (ms < 0) {
    const overdueDays = Math.abs(dayDiff)
    if (overdueDays === 0) return '已逾期'
    return `已逾期 ${overdueDays} 天`
  }

  if (dayDiff === 0) {
    const h = Math.floor(ms / 3_600_000)
    if (h < 1) {
      const m = Math.max(1, Math.floor(ms / 60_000))
      return `${m} 分钟后`
    }
    return `今天还剩 ${h} 小时`
  }
  if (dayDiff === 1) return '明天'
  if (dayDiff <= 7) return `${dayDiff} 天后`
  if (dayDiff <= 30) return `${Math.floor(dayDiff / 7)} 周后`
  return `${Math.floor(dayDiff / 30)} 个月后`
}

export function startOfDay(ts: number): number {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/* ============================================================
   快速录入解析
   目标：一行字 → 结构化条目。规则解析，离线可用，秒出。
   ============================================================ */

export type ParseResult =
  | {
      ok: true
      item: Omit<DdlItem, 'id' | 'createdAt' | 'done'>
    }
  | {
      ok: false
      error: string
      hint?: string
    }

const WEEKDAY_MAP: Record<string, number> = {
  日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6,
  周日: 0, 周天: 0, 周一: 1, 周二: 2, 周三: 3, 周四: 4, 周五: 5, 周六: 6,
}

/* ---------- 中文数字 ---------- */

const CN_DIGIT: Record<string, number> = {
  零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4,
  五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
}

/** 数值片段：阿拉伯数字或中文数字（1–99） */
const NUM_SRC = '[0-9]{1,3}|[零〇一二两三四五六七八九十]{1,3}'

type TimeMatch =
  | { ok: true; dueAt: number; matchedTexts: string[] }
  | { ok: false; error: string; hint?: string }

/** 解析 1–99 的数字，支持「一 / 十 / 十二 / 二十 / 二十五 / 两」与阿拉伯数字 */
export function parseNumber(raw: string): number | null {
  const s = raw.trim()
  if (!s) return null
  if (/^\d+$/.test(s)) return Number(s)

  // 单独的「十」= 10（不能走下面的单位数分支，它不在 CN_DIGIT 里）
  if (s === '十') return 10

  if (s.length === 1) {
    const d = CN_DIGIT[s]
    return d === undefined ? null : d
  }

  const tenIdx = s.indexOf('十')
  if (tenIdx === -1) return null

  const tensPart = s.slice(0, tenIdx)
  const onesPart = s.slice(tenIdx + 1)

  let tens: number
  if (tensPart === '') tens = 1
  else {
    const t = CN_DIGIT[tensPart]
    if (t === undefined || tensPart.length !== 1) return null
    tens = t
  }

  let ones = 0
  if (onesPart !== '') {
    const o = CN_DIGIT[onesPart]
    if (o === undefined || onesPart.length !== 1) return null
    ones = o
  }

  return tens * 10 + ones
}

/** 当天 23:59（大多数 ddl 的默认时刻） */
function endOfDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(23, 59, 0, 0)
  return x
}

/** 构造日期并校验是否真实存在（拦住 2-30 这类） */
function buildDate(
  year: number,
  monthIndex: number,
  day: number,
  matched: string,
): Date | string {
  if (day < 1 || day > 31) return `日期不合法：${matched}`
  const probe = new Date(year, monthIndex, 1)
  const d = new Date(probe.getFullYear(), probe.getMonth(), day)
  if (d.getMonth() !== probe.getMonth() || d.getDate() !== day) {
    return `这个月没有这一天：${matched}`
  }
  return d
}

/**
 * 没写年份时：如果算出来的日期已经是很久以前（>30 天），认为是明年的那一天。
 * 例：12 月输入「1月5号」→ 明年 1 月 5 号，而不是 11 个月前的日期。
 * 近期的过去日期保留（方便补录刚错过的 ddl，会显示「已逾期」）。
 */
function rollYearIfFarPast(d: Date, now: number): Date {
  const diff = d.getTime() - startOfDay(now)
  if (diff < -30 * DAY_MS) {
    const next = new Date(d)
    next.setFullYear(next.getFullYear() + 1)
    return next
  }
  return d
}

/** 在 base 日期上套用文本里的时刻；没写时刻则取当天 23:59 */
function withClock(text: string, baseDate: Date, dateText: string): TimeMatch {
  const clock = extractClock(text, baseDate)
  if (clock) {
    return {
      ok: true,
      dueAt: clock.dueAt,
      matchedTexts: [dateText, ...(clock.extra ? [clock.extra] : [])],
    }
  }
  return { ok: true, dueAt: endOfDay(baseDate).getTime(), matchedTexts: [dateText] }
}

/** 加 n 个月，并处理月底溢出（1-31 + 1 个月 → 2 月最后一天） */
function addMonths(base: Date, n: number): Date {
  const d = new Date(base)
  const day = d.getDate()
  d.setDate(1)
  d.setMonth(d.getMonth() + n)
  const lastDay = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  d.setDate(Math.min(day, lastDay))
  d.setHours(0, 0, 0, 0)
  return d
}

/**
 * 解析一行录入文本。
 *
 * 支持的格式示例：
 *   高数 作业3 周五18点
 *   英语 作文 @明天 23:00
 *   物理实验报告 下周三 中午12点
 *   数据结构 大作业 12-25 23:59 重要
 */
export function parseLine(raw: string, now = Date.now()): ParseResult {
  const text = raw.trim()
  if (!text) {
    return { ok: false, error: '还没输入内容', hint: '格式：课程 任务 时间，例如「高数 作业3 周五18点」' }
  }
  if (text.length > 200) {
    return { ok: false, error: '这一行太长了（超过 200 字）', hint: '一行只写一个 ddl，多出来的换行写' }
  }

  // ---- 提取权重标记 ----
  // 注意：只做标记，不从文本里删词。
  // 踩过的坑：最初把 "期末" 从 "期末项目" 里删掉了，标题变成"项目"。
  // 中文里这些词往往是任务名的一部分，删掉会丢信息。
  let weight: 1 | 2 | 3 = 2
  if (/(重要|大作业|期末|论文|占比高)/.test(text)) {
    weight = 3
  } else if (/(小测|练习|选做|可交可不交)/.test(text)) {
    weight = 1
  }
  const rest0 = text

  // ---- 提取时间 ----
  const timeResult = extractDueTime(rest0, now)
  if (!timeResult.ok) return timeResult

  // 逐段从文本里剔除命中的时间表达（可能有多段：日期 + 时刻）
  // 按长度倒序剔除：避免短片段先匹配把长片段拆坏
  // （例：匹配到「今晚」和「今晚12点」两段，先删短的会让长的失效）
  let rest = rest0
  const segments = [...timeResult.matchedTexts]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
  for (const t of segments) {
    rest = rest.replace(t, ' ')
  }
  // 剔除时间后的修饰词（「之前」「前」「截止」等），否则会污染任务名。
  // 例："高数 作业 周五之前" → 不剔除会变成标题「作业 之前」。
  // 要求前面有空白，避免误伤「课前」「考前」这类词。
  rest = rest.replace(/\s+(之前交|之前|以前|截止前|截止|前交|前)\s*$/g, ' ')
  rest = rest.replace(/\s+/g, ' ').trim()

  const dueAt = timeResult.dueAt

  // ---- 剩下的是课程 + 任务 ----
  // 约定：第一个空格前是课程，后面是任务
  const parts = rest.split(/\s+/).filter(Boolean)
  if (parts.length === 0) {
    return { ok: false, error: '识别到时间了，但没找到课程和任务名', hint: '格式：课程 任务 时间' }
  }

  const course = parts[0]!
  const title = parts.slice(1).join(' ').trim() || '（未命名任务）'

  return {
    ok: true,
    item: { course, title, dueAt, source: 'note', weight },
  }
}

/** 从文本中抽取截止时间，返回命中的原文片段以便从剩余文本里剔除 */
function extractDueTime(text: string, now: number): TimeMatch {
  const base = new Date(now)
  const todayStart = startOfDay(now)

  // --- 1. 带年份：2027年1月1号 / 2027年1月1日 ---
  const ymd = text.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*[号日]?/)
  if (ymd) {
    const full = ymd[0]
    const year = Number(ymd[1])
    const month = Number(ymd[2])
    const day = Number(ymd[3])
    if (month < 1 || month > 12) {
      return { ok: false, error: `月份不合法：${full}`, hint: '月份要在 1–12 之间' }
    }
    const d = buildDate(year, month - 1, day, full)
    if (typeof d === 'string') return { ok: false, error: d }
    return withClock(text, d, full)
  }

  // --- 2. 月日：1月5号 / 1月5日 / 十二月二十五号 ---
  const md = text.match(
    new RegExp(`(?<![\\d年])(${NUM_SRC})\\s*月\\s*(${NUM_SRC})\\s*[号日]`),
  )
  if (md) {
    const full = md[0]
    const month = parseNumber(md[1]!)
    const day = parseNumber(md[2]!)
    if (month === null || month < 1 || month > 12) {
      return { ok: false, error: `月份不合法：${full}`, hint: '月份要在 1–12 之间' }
    }
    if (day === null) {
      return { ok: false, error: `日期不合法：${full}` }
    }
    let d = buildDate(base.getFullYear(), month - 1, day, full)
    if (typeof d === 'string') return { ok: false, error: d }
    d = rollYearIfFarPast(d, now)
    return withClock(text, d, full)
  }

  // --- 3. 相对：N 天后 / 两周后 / 一个月后 ---
  const daysLater = text.match(
    new RegExp(`(${NUM_SRC})\\s*天\\s*(?:之?后|以后)`),
  )
  if (daysLater) {
    const n = parseNumber(daysLater[1]!)
    if (n === null || n < 0 || n > 3650) {
      return { ok: false, error: `天数不合法：${daysLater[0]}` }
    }
    const d = new Date(todayStart)
    d.setDate(d.getDate() + n)
    return withClock(text, d, daysLater[0])
  }

  const weeksLater = text.match(
    new RegExp(`(${NUM_SRC})\\s*(?:周|星期|礼拜)\\s*(?:之?后|以后)`),
  )
  if (weeksLater) {
    const n = parseNumber(weeksLater[1]!)
    if (n === null || n < 0 || n > 520) {
      return { ok: false, error: `周数不合法：${weeksLater[0]}` }
    }
    const d = new Date(todayStart)
    d.setDate(d.getDate() + n * 7)
    return withClock(text, d, weeksLater[0])
  }

  const monthsLater = text.match(
    new RegExp(`(${NUM_SRC})\\s*个?\\s*月\\s*(?:之?后|以后)`),
  )
  if (monthsLater) {
    const n = parseNumber(monthsLater[1]!)
    if (n === null || n < 0 || n > 120) {
      return { ok: false, error: `月数不合法：${monthsLater[0]}` }
    }
    return withClock(text, addMonths(new Date(todayStart), n), monthsLater[0])
  }

  // --- 3b. 本月底 / 月底 / 下月底（必须在「下个月」分支之前判断）---
  const monthEnd = text.match(/(下下|下|本|这个?)?\s*个?\s*月\s*底/)
  if (monthEnd) {
    const full = monthEnd[0]
    const step = monthEnd[1] === '下下' ? 2 : monthEnd[1] === '下' ? 1 : 0
    const target = addMonths(new Date(todayStart), step)
    // 目标月最后一天：下个月第 0 天 = 本月最后一天
    const last = new Date(target.getFullYear(), target.getMonth() + 1, 0)
    last.setHours(23, 59, 0, 0)
    return withClock(text, last, full)
  }

  // --- 3c. 下个月 / 下下个月（可带日期：下个月1号、下个月一号）---
  const nextMonth = text.match(
    new RegExp(
      `(下下|下)\\s*个?\\s*月\\s*(?:(?<![\\d年])(${NUM_SRC})\\s*[号日])?`,
    ),
  )
  if (nextMonth) {
    const full = nextMonth[0]
    const step = nextMonth[1] === '下下' ? 2 : 1
    const target = addMonths(new Date(todayStart), step)

    if (nextMonth[2] !== undefined) {
      const day = parseNumber(nextMonth[2])
      if (day === null) return { ok: false, error: `日期不合法：${full}` }
      // 目标月没有这一天（如 2 月 30 号）→ 报错而不是悄悄改期
      const lastDay = new Date(target.getFullYear(), target.getMonth() + 1, 0).getDate()
      if (day < 1 || day > lastDay) {
        return { ok: false, error: `${target.getMonth() + 1} 月没有 ${day} 号` }
      }
      target.setDate(day)
    }
    return withClock(text, target, full)
  }

  // --- 4. 绝对日期：12-25 / 12/25 / 2026-12-25 ---
  const absMatch = text.match(/(\d{4}[-/])?(\d{1,2})[-/](\d{1,2})/)
  if (absMatch) {
    const full = absMatch[0]
    const year = absMatch[1] ? Number(absMatch[1].slice(0, 4)) : base.getFullYear()
    const month = Number(absMatch[2])
    const day = Number(absMatch[3])

    if (month < 1 || month > 12 || day < 1 || day > 31) {
      return { ok: false, error: `日期不合法：${full}`, hint: '用「月-日」格式，如 12-25' }
    }

    let d = buildDate(year, month - 1, day, full)
    if (typeof d === 'string') return { ok: false, error: d }
    if (!absMatch[1]) d = rollYearIfFarPast(d, now)
    return withClock(text, d, full)
  }

  // --- 5. 相对日：今天 / 明天 / 后天 / 大后天 ---
  const relMatch = text.match(/(今天|今晚|明天|明晚|后天|大后天)/)
  if (relMatch) {
    const word = relMatch[1]!
    const offset = word.includes('大后天') ? 3 : word.includes('后天') ? 2 : word.includes('明') ? 1 : 0
    const d = new Date(todayStart)
    d.setDate(d.getDate() + offset)

    const timeResult = extractClock(text, d)
    if (timeResult) {
      return { ok: true, dueAt: timeResult.dueAt, matchedTexts: [word, ...(timeResult.extra ? [timeResult.extra] : [])] }
    }

    // 「今晚/明晚」默认 23:00，其他默认 23:59
    if (word.includes('晚')) d.setHours(23, 0, 0, 0)
    else d.setHours(23, 59, 0, 0)
    return { ok: true, dueAt: d.getTime(), matchedTexts: [word] }
  }

  // --- 6. 星期：周五 / 下周三 / 本周四 ---
  const weekMatch = text.match(/(下下|下|本|这)?(周|星期|礼拜)([一二三四五六日天])/)
  if (weekMatch) {
    const prefix = weekMatch[1] ?? ''
    const dayChar = weekMatch[3]!
    const targetDow = WEEKDAY_MAP[dayChar]
    if (targetDow === undefined) {
      return { ok: false, error: `不认识的星期：${weekMatch[0]}` }
    }

    const d = new Date(todayStart)
    const currentDow = d.getDay()
    let delta = targetDow - currentDow

    if (prefix === '下下') {
      delta += 14
      if (delta <= 0) delta += 7
    } else if (prefix === '下') {
      delta += 7
    } else {
      // 本周/这周/无前缀：取最近的未来那天（今天算今天）
      if (delta < 0) delta += 7
    }

    d.setDate(d.getDate() + delta)

    const timeResult = extractClock(text, d)
    if (timeResult) {
      return { ok: true, dueAt: timeResult.dueAt, matchedTexts: [weekMatch[0], ...(timeResult.extra ? [timeResult.extra] : [])] }
    }
    d.setHours(23, 59, 0, 0)
    return { ok: true, dueAt: d.getTime(), matchedTexts: [weekMatch[0]] }
  }

  // --- 7. 只有时刻：18点 / 18:00 ---
  const timeResult = extractClock(text, new Date(todayStart))
  if (timeResult) {
    // 如果这个时刻今天已经过了，算明天
    if (timeResult.dueAt < now) {
      const next = new Date(timeResult.dueAt)
      next.setDate(next.getDate() + 1)
      return { ok: true, dueAt: next.getTime(), matchedTexts: [timeResult.extra ?? text] }
    }
    return { ok: true, dueAt: timeResult.dueAt, matchedTexts: [timeResult.extra ?? text] }
  }

  return {
    ok: false,
    error: '没找到时间',
    hint: '试试：周五18点 / 12-25 / 1月5号 / 十天后 / 明天 / 下周三 中午12点',
  }
}

/** 在 base 日期上套用文本里的时刻，找不到返回 null */
function extractClock(
  text: string,
  base: Date,
): { dueAt: number; extra?: string } | null {
  // 中文时段词（小时可以是阿拉伯数字或中文数字：18点 / 十二点 / 三点半）
  const periodMatch = text.match(
    new RegExp(`(凌晨|早上|上午|中午|下午|傍晚|晚上|今晚)?\\s*(${NUM_SRC})\\s*[点时](?:半|(\\d{1,2})\\s*分)?`),
  )
  if (periodMatch) {
    const period = periodMatch[1] ?? ''
    let hour = parseNumber(periodMatch[2]!)
    if (hour === null) return null
    const half = periodMatch[0].includes('半')
    const min = half ? 30 : periodMatch[3] ? Number(periodMatch[3]) : 0

    // 24点 = 当天结束（很多作业写「24点截止」）。
    // 24:00 等价于次日 00:00，但用户语义是「今天结束前」，所以取 23:59。
    if (hour === 24) {
      const d = new Date(base)
      d.setHours(23, 59, 0, 0)
      return { dueAt: d.getTime(), extra: periodMatch[0] }
    }
    if (hour > 23) return null

    // 「今晚12点」「晚上12点」= 当天结束（24:00），不是中午 12 点。
    // 很多 ddl 写「今晚12点前」，语义就是今天结束前。
    if ((period.includes('晚') || period.includes('今晚')) && hour === 12) {
      const d = new Date(base)
      d.setHours(23, 59, 0, 0)
      return { dueAt: d.getTime(), extra: periodMatch[0] }
    }

    // 下午/晚上 的 1-11 点 → +12
    if ((period.includes('下午') || period.includes('傍晚') || period.includes('晚')) && hour < 12) {
      hour += 12
    }
    if (period.includes('中午') && hour < 12) hour = 12

    const d = new Date(base)
    d.setHours(hour, min, 0, 0)
    return { dueAt: d.getTime(), extra: periodMatch[0] }
  }

  // 数字时刻 18:00 / 18:00:00
  const clockMatch = text.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/)
  if (clockMatch) {
    const hour = Number(clockMatch[1])
    const min = Number(clockMatch[2])
    if (hour > 23 || min > 59) return null

    const d = new Date(base)
    d.setHours(hour, min, 0, 0)
    return { dueAt: d.getTime(), extra: clockMatch[0] }
  }

  // 只写时段词、不写小时：中午 / 晚上 / 早上
  // 例：「明天中午」→ 12:00；「今晚」由上层处理成 23:00
  const barePeriod = text.match(/(凌晨|早上|上午|中午|下午|傍晚)/)
  if (barePeriod) {
    const word = barePeriod[1]!
    const hourMap: Record<string, number> = {
      凌晨: 0, 早上: 8, 上午: 10, 中午: 12, 下午: 18, 傍晚: 18,
    }
    const hour = hourMap[word]
    if (hour !== undefined) {
      const d = new Date(base)
      d.setHours(hour, 0, 0, 0)
      return { dueAt: d.getTime(), extra: word }
    }
  }

  return null
}

/* ============================================================
   导出
   ============================================================ */

/**
 * 导出 CSV。
 *
 * ⚠️ 开头必须带 UTF-8 BOM（\uFEFF）。
 * 踩过的坑：不加 BOM 时，中文版 Excel 会用 ANSI（GBK）去读 UTF-8 文件，
 * 结果中文全变成「??????」——只有数字和标点还正常。
 * 这也是用户实测反馈后修掉的问题。
 */
export function toCsv(items: DdlItem[]): string {
  const header = ['课程', '任务', '截止时间', '来源', '重要度', '状态']
  const rows = items.map((it) => [
    it.course,
    it.title,
    formatDateTime(it.dueAt),
    SOURCE_LABEL[it.source],
    String(it.weight),
    it.done ? '已完成' : '未完成',
  ])

  const body = [header, ...rows]
    .map((row) => row.map(escapeCsv).join(','))
    .join('\r\n')

  return '\uFEFF' + body
}

function escapeCsv(v: string): string {
  // DDL-4 CSV 公式注入：以 = + - @ 或制表符开头的单元格会被 Excel 当公式求值。
  // 前置一个单引号让表格软件把它当文本（'=1+1 在单元格里显示 =1+1）。
  let s = v
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/** RFC 5545：每行不超过 75 个 octet，续行以单个空格开头（DDL-5） */
function foldIcsLine(line: string): string {
  if (line.length === 0) return line
  // 纯 ASCII 快路径（绝大多数情况）
  let ascii = true
  for (let i = 0; i < line.length; i++) {
    if (line.charCodeAt(i) > 0x7f) {
      ascii = false
      break
    }
  }
  if (ascii && line.length <= 75) return line

  const encoder = new TextEncoder()
  const out: string[] = []
  let cur = ''
  let curBytes = 0
  let limit = 75
  for (const ch of line) {
    const b = encoder.encode(ch).length
    if (curBytes + b > limit) {
      out.push(cur)
      cur = ''
      curBytes = 0
      limit = 74 // 续行要加一个前导空格，所以本行内容最多 74
    }
    cur += ch
    curBytes += b
  }
  out.push(cur)
  return out.join('\r\n ')
}

/** ICS 日历格式，能导入手机日历 */
export function toIcs(items: DdlItem[], calendarName = 'DDL 汇总台'): string {
  const fmt = (ts: number) => {
    const d = new Date(ts)
    const p = (n: number) => String(n).padStart(2, '0')
    return (
      `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}` +
      `T${p(d.getUTCHours())}${p(d.getUTCMinutes())}00Z`
    )
  }

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//software-collection//ddl-board//CN',
    `X-WR-CALNAME:${calendarName}`,
  ]

  for (const it of items) {
    if (it.done) continue
    lines.push(
      'BEGIN:VEVENT',
      `UID:${it.id}@ddl-board`,
      `DTSTAMP:${fmt(Date.now())}`,
      `DTSTART:${fmt(it.dueAt)}`,
      `DTEND:${fmt(it.dueAt + 1_800_000)}`,
      `SUMMARY:${escapeIcs(`[${it.course}] ${it.title}`)}`,
      `DESCRIPTION:${escapeIcs(`来源：${SOURCE_LABEL[it.source]}；重要度：${it.weight}`)}`,
      'END:VEVENT',
    )
  }

  lines.push('END:VCALENDAR')
  return lines.map(foldIcsLine).join('\r\n')
}

function escapeIcs(v: string): string {
  return v.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n')
}

export function formatDateTime(ts: number): string {
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/* ============================================================
   DDL-6 重复检测
   ============================================================ */

/** 判断两个条目是否「同一条」：课程 + 任务 + 截止时间都相同 */
export function isDuplicate(
  a: { course: string; title: string; dueAt: number },
  b: { course: string; title: string; dueAt: number },
): boolean {
  return a.course === b.course && a.title === b.title && a.dueAt === b.dueAt
}

/** 在新条目里找是否已存在重复 */
export function findDuplicate(items: DdlItem[], candidate: { course: string; title: string; dueAt: number }): DdlItem | null {
  return items.find((it) => isDuplicate(it, candidate)) ?? null
}

/* ============================================================
   DDL-2 导入（CSV / JSON 回灌）

   导出是 CSV/ICS，但之前只能导出不能回灌。这里实现：
   - JSON：`importJson` —— 接受 `DdlItem[]`（自己导出的完整结构）
   - CSV：`importCsv` —— 接受自己导出的 CSV（含 BOM 也接受）
   解析是「宽松」的：能读回自己导出的格式即可，不追求兼容任意 CSV。
   ============================================================ */

export interface ImportResult {
  items: DdlItem[]
  skipped: number
  error?: string
}

/** 从 JSON 字符串导入（支持数组，也支持 {items: [...]}） */
export function importJson(raw: string): ImportResult {
  let doc: unknown
  try {
    doc = JSON.parse(raw)
  } catch (e) {
    return { items: [], skipped: 0, error: `不是合法 JSON：${(e as Error).message}` }
  }
  const list = Array.isArray(doc)
    ? doc
    : doc && typeof doc === 'object' && Array.isArray((doc as { items?: unknown }).items)
      ? (doc as { items: unknown[] }).items
      : null
  if (!list) return { items: [], skipped: 0, error: 'JSON 里没找到条目数组' }

  const items: DdlItem[] = []
  let skipped = 0
  for (const v of list) {
    if (
      v &&
      typeof v === 'object' &&
      typeof (v as DdlItem).course === 'string' &&
      typeof (v as DdlItem).title === 'string' &&
      typeof (v as DdlItem).dueAt === 'number'
    ) {
      const o = v as Partial<DdlItem>
      items.push({
        id: typeof o.id === 'string' ? o.id : `imp-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        course: o.course!,
        title: o.title!,
        dueAt: o.dueAt!,
        source: (o.source as Source) ?? 'note',
        weight: (o.weight as 1 | 2 | 3) ?? 2,
        done: Boolean(o.done),
        createdAt: typeof o.createdAt === 'number' ? o.createdAt : Date.now(),
      })
    } else {
      skipped++
    }
  }
  return { items, skipped }
}

/** 简单 CSV 切分（支持双引号转义） */
function splitCsvRow(line: string): string[] {
  const out: string[] = []
  let cur = ''
  let inQuotes = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        cur += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      out.push(cur)
      cur = ''
    } else {
      cur += ch
    }
  }
  out.push(cur)
  return out
}

/** 从自己导出的 CSV 导入（表头：课程,任务,截止时间,来源,重要度,状态） */
export function importCsv(raw: string): ImportResult {
  const text = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const lines = text.split('\n').filter((l) => l.trim().length > 0)
  if (lines.length === 0) return { items: [], skipped: 0, error: 'CSV 是空的' }

  const header = splitCsvRow(lines[0]!)
  const col = (name: string) => header.findIndex((h) => h.trim() === name)
  const iCourse = col('课程')
  const iTitle = col('任务')
  const iDue = col('截止时间')
  const iSource = col('来源')
  const iWeight = col('重要度')
  const iDone = col('状态')
  if (iCourse < 0 || iTitle < 0 || iDue < 0) {
    return { items: [], skipped: 0, error: 'CSV 缺少必需的列（课程/任务/截止时间）' }
  }

  const sourceLabelToKey = new Map<string, Source>()
  for (const [k, v] of Object.entries(SOURCE_LABEL)) sourceLabelToKey.set(v, k as Source)

  const items: DdlItem[] = []
  let skipped = 0
  for (let i = 1; i < lines.length; i++) {
    const cells = splitCsvRow(lines[i]!)
    const course = (cells[iCourse] ?? '').trim()
    const title = (cells[iTitle] ?? '').trim()
    const dueStr = (cells[iDue] ?? '').trim()
    // 截止时间是 "YYYY-MM-DD HH:mm"（本地时间）
    const m = dueStr.match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/)
    if (!course || !title || !m) {
      skipped++
      continue
    }
    const dueAt = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
    ).getTime()
    if (!Number.isFinite(dueAt)) {
      skipped++
      continue
    }
    const sourceLabel = (cells[iSource] ?? '').trim()
    const weightNum = Number((cells[iWeight] ?? '').trim())
    items.push({
      id: `imp-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 6)}`,
      course,
      title,
      dueAt,
      source: sourceLabelToKey.get(sourceLabel) ?? 'note',
      weight: weightNum === 1 || weightNum === 3 ? weightNum : 2,
      done: (cells[iDone] ?? '').trim() === '已完成',
      createdAt: Date.now(),
    })
  }
  return { items, skipped }
}