/* ============================================================
   cron-humanizer · 核心逻辑（纯函数，零依赖，可测试）

   服务的问题不是"结果好看"，是"写法不出错"：
   - crontab 字段范围写错 → 任务悄悄不跑
   - 日+周同时指定 → 是 OR 语义（标准 cron 的坑）
   - 标准 cron 表达不了"每月最后一个工作日" → 如实说并给替代方案
   所以这一层承担：字段解析 / 语义说明 / 调度模拟 / 人话翻译 / 特殊表达式。
   ============================================================ */

export interface CronSpec {
  minute: number[]
  hour: number[]
  dom: number[]
  month: number[]
  /** 0=周日 … 6=周六；输入里的 7 已归一为 0 */
  dow: number[]
  domStar: boolean
  dowStar: boolean
}

export interface CronParse {
  ok: true
  spec: CronSpec
  /** 原始表达式（去掉命令部分） */
  expr: string
  /** 系统 crontab（/etc/crontab、/etc/cron.d）里的用户列；用户级 crontab 没有这一列 */
  user: string | null
  /** 行里的命令部分，不含用户列，没有则为 null */
  command: string | null
}

export interface CronParseError {
  ok: false
  error: string
  hint: string
}

export type CronParseResult = CronParse | CronParseError

const MONTH_NAMES: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12,
}

const DOW_NAMES: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6,
}

/* ---------- 字段解析 ---------- */

/** 把单个字段解析成升序去重的合法数字集合；空串视为 '*' */
function parseField(raw: string, min: number, max: number, names?: Record<string, number>): CronParseError | number[] {
  const text = raw.trim()
  if (text === '' || text === '*') return Array.from({ length: max - min + 1 }, (_, i) => min + i)
  const out: number[] = []
  for (const part of text.split(',')) {
    const seg = part.trim()
    if (seg === '') return { ok: false, error: '字段里有空列表项', hint: `${raw} 的逗号之间不能有空白项` }
    const stepMatch = seg.match(/^(.*)\/(\d+)$/)
    const step = stepMatch ? Number(stepMatch[2]) : 1
    if (stepMatch && (step <= 0 || step > 60)) return { ok: false, error: '步长不合法', hint: `${raw}：步长必须在 1–60 之间` }
    const base = stepMatch ? (stepMatch[1] ?? '') : seg
    if (base === '*') {
      for (let v = min; v <= max; v += step) out.push(v)
      continue
    }
    const dash = base.indexOf('-')
    if (dash >= 0) {
      const lo = resolve(base.slice(0, dash), names, min, max)
      const hi = resolve(base.slice(dash + 1), names, min, max)
      if (lo === null || hi === null) return { ok: false, error: '字段值越界', hint: `${raw}：合法范围 ${min}–${max}` }
      if (lo > hi) return { ok: false, error: '区间方向反了', hint: `${raw}：应写成 ${lo}-${hi}，不是 ${hi}-${lo}` }
      for (let v = lo; v <= hi; v += step) out.push(v)
    } else {
      const lo = resolve(base, names, min, max)
      if (lo === null) return { ok: false, error: '字段值越界', hint: `${raw}：合法范围 ${min}–${max}` }
      // 单值：只有带步长时（如 5/15）才从该值步进到上限；否则就是这一个值
      if (stepMatch) {
        for (let v = lo; v <= max; v += step) out.push(v)
      } else {
        out.push(lo)
      }
    }
  }
  return [...new Set(out)].sort((a, b) => a - b)
}

function resolve(token: string, names: Record<string, number> | undefined, min: number, max: number): number | null {
  if (!/^\d+$/.test(token)) {
    if (!names) return null
    const key = token.toUpperCase()
    return key in names ? names[key]! : null
  }
  const n = Number(token)
  return n >= min && n <= max ? n : null
}

/**
 * 解析完整一行（可带命令）。命令部分不影响字段语义，但要如实返回。
 *
 * ⚠️ 两种 crontab 格式（2026-12-25 真实使用抓到的坑）：
 * - 用户级 `crontab -l`：`分 时 日 月 周 命令`
 * - 系统级 `/etc/crontab`、`/etc/cron.d/*`：`分 时 日 月 周 用户 命令`
 *   （第二行起多一列用户名）
 * 之前一律把第 6 个 token 起当命令 → 服务器上 10/10 条系统 cron 的
 * 「执行命令」都显示成 `root ...`。这里用启发式识别：第 6 个 token
 * 看起来像用户名（不是命令、不是路径、不以引号开头），且后面还有内容，
 * 就当成用户列并单独暴露出来（不静默吞掉）。
 */
export function parseCronLine(line: string): CronParseResult {
  const text = line.trim()
  if (!text) return { ok: false, error: '输入为空', hint: '贴一段 crontab 表达式，例如：0 9 * * 1-5 /usr/local/bin/backup.sh' }
  const tokens = text.split(/\s+/)
  if (tokens.length < 5) {
    return { ok: false, error: '字段数不够 5 个', hint: `标准 crontab 是「分 时 日 月 周」，你贴了 ${tokens.length} 个字段` }
  }
  const [minute, hour, dom, month, dowRaw] = tokens as [string, string, string, string, string]
  const minuteSet = parseField(minute, 0, 59)
  if (!Array.isArray(minuteSet)) return minuteSet
  const hourSet = parseField(hour, 0, 23)
  if (!Array.isArray(hourSet)) return hourSet
  const domSet = parseField(dom, 1, 31)
  if (!Array.isArray(domSet)) return domSet
  const monthSet = parseField(month, 1, 12, MONTH_NAMES)
  if (!Array.isArray(monthSet)) return monthSet
  // 周字段：标准 cron 允许 7 表示周日，先按 0–7 解析再归一
  const dowRawSet = parseField(dowRaw, 0, 7, DOW_NAMES)
  if (!Array.isArray(dowRawSet)) return dowRawSet
  const dowSet = [...new Set(dowRawSet.map((v) => (v === 7 ? 0 : v)))].sort((a, b) => a - b)

  const rest = tokens.slice(5)
  let user: string | null = null
  let command: string | null = null
  if (rest.length > 0) {
    // 系统 crontab：第 6 个 token 是用户名，后面还有真正要执行的命令
    if (rest.length > 1 && isLikelyUser(rest[0]!)) {
      user = rest[0]!
      command = rest.slice(1).join(' ')
    } else {
      command = rest.join(' ')
    }
  }

  return {
    ok: true,
    spec: { minute: minuteSet, hour: hourSet, dom: domSet, month: monthSet, dow: dowSet, domStar: dom === '*', dowStar: dowRaw === '*' },
    expr: tokens.slice(0, 5).join(' '),
    user,
    command,
  }
}

/**
 * 判断 token 是否像系统 crontab 里的用户名列。
 * 保守规则：纯用户名（字母开头、只含字母数字连字符下划线），
 * 排除常见命令名与路径（不能用 /、.、引号、重定向）。
 * 宁可漏判成「命令」让人看见，也别把 `cd /` 这类命令误当用户名吞掉。
 */
function isLikelyUser(token: string): boolean {
  if (!/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/.test(token)) return false
  const notUser = new Set([
    'cd', 'sh', 'bash', 'env', 'test', 'run-parts', 'echo', 'cat', 'grep',
    'node', 'npm', 'pnpm', 'python', 'python3', 'curl', 'wget', 'systemctl',
    'docker', 'kill', 'sleep', 'true', 'false', 'if', 'then', 'fi',
  ])
  return !notUser.has(token)
}

/* ---------- 语义说明 ---------- */

function dowNames(dow: number[]): string {
  const names = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']
  return dow.map((d) => names[d] ?? String(d)).join('、')
}

function fieldSummary(list: number[], min: number, max: number): string {
  if (list.length === max - min + 1) return '不限制'
  return list.map(String).join('、')
}

/** 中文解释 + 坑提醒。只说事实，不做润色。 */
export function explainCron(parse: CronParse): { lines: string[]; warnings: string[] } {
  const { spec } = parse
  const lines: string[] = []
  const warnings: string[] = []
  const allStar = spec.domStar && spec.dowStar && spec.month.length === 12

  lines.push(`分钟：${fieldSummary(spec.minute, 0, 59)}`)
  lines.push(`小时：${fieldSummary(spec.hour, 0, 23)}`)
  if (allStar) {
    lines.push('日期/月份：不限制（按以上分钟、小时逐层触发）')
  } else if (spec.domStar && spec.dowStar) {
    lines.push(`月份：仅 ${spec.month.join('、')} 月触发`)
  } else if (spec.domStar) {
    lines.push(`日期：不限；星期：仅 ${dowNames(spec.dow)} 触发`)
  } else if (spec.dowStar) {
    lines.push(`日期：仅每月 ${spec.dom.join('、')} 号触发；星期：不限`)
  } else {
    lines.push(`日期：每月 ${spec.dom.join('、')} 号，**或** ${dowNames(spec.dow)} —— 两者同时受限时是 OR 语义（标准 cron 的坑）`)
    warnings.push('日、周字段同时被限定（都不是 *），匹配规则是 OR：任一满足即执行，不是 AND')
  }
  if (spec.month.length !== 12) lines.push(`月份：仅 ${spec.month.join('、')} 月触发`)
  if (!spec.domStar && spec.dom.includes(31)) {
    warnings.push('含 31 号：2、4、6、9、11 月没有 31 号，这些月不会在 31 号触发（日历事实，不是 bug）')
  }
  if (spec.month.length === 1 && spec.month[0] === 2 && spec.dom.length === 1 && spec.dom[0] === 29) {
    warnings.push('2 月 29 号：只在闰年触发，平年不触发')
  }
  if (spec.month.length === 1 && spec.month[0] === 2 && spec.dom.includes(30)) {
    warnings.push('2 月没有 30 号：这条永远不触发')
  }
  // 系统 crontab 的用户列：单独标出来，避免混进命令里（真实使用抓到的坑）
  if (parse.user) lines.push(`执行用户：${parse.user}（系统级 crontab 才有这一列）`)
  if (parse.command) lines.push(`执行命令：${parse.command}`)
  return { lines, warnings }
}

/* ---------- 调度模拟 ---------- */

function matches(d: Date, spec: CronSpec): boolean {
  if (!spec.minute.includes(d.getMinutes())) return false
  if (!spec.hour.includes(d.getHours())) return false
  if (!spec.month.includes(d.getMonth() + 1)) return false
  const domOk = spec.domStar || spec.dom.includes(d.getDate())
  const dowOk = spec.dowStar || spec.dow.includes(d.getDay())
  // 标准 crontab 语义：日、周任一为 * 时按另一个；两者都受限时是 OR
  if (spec.domStar) return dowOk
  if (spec.dowStar) return domOk
  return domOk || dowOk
}

/**
 * 从 from（不含）起，找出接下来 count 次执行。
 * 逐日遍历 + 小时内枚举，最多看 horizonYears 年（无法成立的表达式不卡死）。
 */
export function nextRuns(spec: CronSpec, from: Date, count = 10, horizonYears = 8): { runs: Date[]; exhausted: boolean; note?: string } {
  const runs: Date[] = []
  const hours = [...spec.hour].sort((a, b) => a - b)
  const minutes = [...spec.minute].sort((a, b) => a - b)
  // 从下一分钟开始，整分钟对齐
  let cursor = new Date(from.getTime() + 60_000)
  cursor = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate(), cursor.getHours(), cursor.getMinutes())
  const limitYear = cursor.getFullYear() + horizonYears
  const deadline = new Date(limitYear, 0, 1).getTime()

  while (runs.length < count && cursor.getTime() < deadline) {
    const day = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate())
    // 该日是否被月/日/周条件接受（与 matches 保持同一 OR 语义，否则预过滤会漏掉合法日）
    const monthOk = spec.month.includes(day.getMonth() + 1)
    const domOk = spec.domStar || spec.dom.includes(day.getDate())
    const dowOk = spec.dowStar || spec.dow.includes(day.getDay())
    const dayOk = monthOk && (spec.domStar ? dowOk : spec.dowStar ? domOk : domOk || dowOk)
    if (dayOk) {
      for (const h of hours) {
        for (const m of minutes) {
          const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), h, m)
          if (at.getTime() < cursor.getTime()) continue
          if (matches(at, spec)) {
            runs.push(at)
            if (runs.length >= count) break
          }
        }
        if (runs.length >= count) break
      }
    }
    // 下一天 0 点
    cursor = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  }
  const exhausted = runs.length < count
  return {
    runs,
    exhausted,
    note: exhausted && runs.length === 0 ? `未来 ${horizonYears} 年内没有匹配时刻——表达式可能不成立（如 2 月 30 号）` : undefined,
  }
}

/* ---------- 人话 → cron ---------- */

/** 支持的句式清单（UI 与报错共用） */
export const SUPPORTED_PATTERNS = [
  '每 N 分钟',
  '每 N 小时',
  '每小时',
  '每天 / 每日 / 天天 HH:MM（或 H 点 M 分、H 点半）',
  '每周一/二/三/四/五/六/日（可组合：每周一三五、每周一/周三）HH:MM',
  '工作日 HH:MM',
  '周末 HH:MM',
  '每月 N 号（可多个：每月 1 号和 15 号）HH:MM',
  '每年 M 月 N 日 HH:MM',
  '每月最后一个工作日 HH:MM',
  '每月最后一天 HH:MM',
] as const

export interface ChineseCronResult {
  ok: true
  cron: string
  desc: string
  warnings: string[]
  notes: string[]
  /** 特殊语义（标准 cron 表达不了，用脚本兜底） */
  special?: { kind: 'last-workday' | 'last-day'; expression: string }
}

/** 把中文句式翻译成 cron。规则翻译，非模型；没匹配的句式明确报错。 */
export function cronFromChinese(text: string): ChineseCronResult | CronParseError {
  const t = text.trim()
  if (!t) return { ok: false, error: '输入为空', hint: '例如：每天 9 点 / 每周一三五 8:30 / 每月最后一个工作日 9 点' }

  // 特殊表达式优先（标准 cron 表达不了，单独给方案）
  const lastWorkday = t.includes('最后一个工作日')
  const lastDay = /最后一天|最后一日|最后一个自然日/.test(t)
  if (lastWorkday || lastDay) {
    const time = parseTimeAnywhere(t)
    if (!time) return { ok: false, error: '没读到执行时间', hint: '句式末尾要有执行时间，如「每月最后一个工作日 9 点」' }
    const kind = lastWorkday ? 'last-workday' : 'last-day'
    const word = lastWorkday ? '最后一个工作日' : '最后一天'
    // 工作区间行：time 已是「分 时」两段，加上 日 月 周 共 5 字段
    const expr = `${time} * * 1-5`
    return {
      ok: true,
      cron: expr,
      desc: `标准 cron 表达不了「每月${word}」——给出「工作区间 + 脚本兜底」方案，真实触发由脚本筛出。`,
      warnings: ['标准 Linux crontab 不支持相对定位（L/F 等），直接用会把任务写坏——这正是本工具要防的事故'],
      notes: [`crontab 行（工作日 ${time} 起跑，脚本判断是否命中）`, `脚本见下方「脚本兜底」，另存为文件后由 cron 调起`],
      special: { kind, expression: expr },
    }
  }

  // 每 N 分钟 / 每 N 小时 / 每小时
  const everyMinute = t.match(/每\s*(\d+)\s*分钟/)
  if (everyMinute) {
    const n = Number(everyMinute[1])
    if (!(n >= 1 && n <= 59)) return { ok: false, error: '分钟数不合法', hint: '「每 N 分钟」的 N 在 1–59' }
    return { ok: true, cron: `*/${n} * * * *`, desc: `每 ${n} 分钟执行一次。`, warnings: [], notes: [] }
  }
  const everyHour = t.match(/每\s*(\d+)\s*小时/)
  if (everyHour) {
    const n = Number(everyHour[1])
    if (!(n >= 1 && n <= 24)) return { ok: false, error: '小时数不合法', hint: '「每 N 小时」的 N 在 1–24' }
    return { ok: true, cron: `0 */${n} * * *`, desc: `每 ${n} 小时执行一次（每小时的第 0 分钟）。`, warnings: [], notes: [] }
  }
  if (t.includes('每小时')) return { ok: true, cron: '0 * * * *', desc: '每小时整点执行。', warnings: [], notes: [] }

  // 时间解析（必须带 点/时/:，避免把 "每月 1 号" 的 1 当成小时）
  const time = parseTimeAnywhere(t)
  if (!time) return { ok: false, error: '没读到执行时间', hint: '支持 HH:MM / H点 / H点M分 / H点半，可加 上午/下午/晚上' }

  // 工作日 / 周末
  if (t.includes('工作日')) {
    return { ok: true, cron: `${time} * * 1-5`, desc: '工作日（周一至周五）执行。', warnings: [], notes: [] }
  }
  if (t.includes('周末')) {
    return { ok: true, cron: `${time} * * 0,6`, desc: '周六、周日执行。', warnings: [], notes: [] }
  }

  // 每年 M 月 N 日（必须在每月之前判断，避免误匹配）
  const yearMatch = t.match(/每年?\s*(\d+)\s*月\s*(\d+)\s*[日号]?/)
  if (yearMatch) {
    const m = Number(yearMatch[1])
    const d = Number(yearMatch[2])
    if (!(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return { ok: false, error: '日期越界', hint: '每年 M 月 N 日：M 1–12、N 1–31' }
    // 只在该日期确实不存在的月份才警告（3 月 8 日这种合法日期不该被警告）
    const exists = new Date(2000, m, 0).getDate() >= d // 闰年 2 月 29 视为存在，平年不触发由执行期决定
    return {
      ok: true,
      cron: `${time} ${d} ${m} *`,
      desc: `每年 ${m} 月 ${d} 日执行。`,
      warnings: exists ? [] : [`${m} 月没有 ${d} 号，这条永远不触发`],
      notes: [],
    }
  }

  // 每月 N 号（可多个：每月 1 号和 15 号）
  // 注意：必须完整匹配「每月」——写成「每月?」会误吞「每天 9 点」「每周一 8:30」
  // （AI 第一版踩的坑，单测「每天 9 点」抓出来的）
  const monthDays = t.match(/每月\s*(\d[\d、和,，\s号日]*?)(?=\s*(?:上午|中午|下午|晚上|凌晨|早上|\d{1,2}\s*[点时:：]|$))/)
  if (monthDays) {
    const days = (monthDays[1]!.match(/\d+/g) ?? []).map(Number)
    if (days.length === 0) return { ok: false, error: '没读到日期', hint: '例如：每月 1 号 9 点 / 每月 1 号和 15 号 9 点' }
    const bad = days.find((v) => v < 1 || v > 31)
    if (bad !== undefined) return { ok: false, error: '日期越界', hint: `${bad} 超出 1–31；例如：每月 1 号和 15 号` }
    return {
      ok: true,
      cron: `${time} ${days.join(',')} * *`,
      desc: `每月 ${days.join('、')} 号执行。`,
      warnings: days.includes(31) ? ['含 31 号：2/4/6/9/11 月无 31 号，这些月份不触发'] : [],
      notes: [],
    }
  }

  // 每周 X（可组合）
  const dowMatch = t.match(/每(?:周|星期)([一二三四五六日天、,，\s]+)/)
  if (dowMatch) {
    const days = extractDowSet(dowMatch[1]!)
    if (days.length === 0) return { ok: false, error: '没解析出星期', hint: '例如：每周一 / 每周一三五 / 每周一、周三' }
    return { ok: true, cron: `${time} * * ${days.join(',')}`, desc: `每周 ${dowNames(days)} 执行。`, warnings: [], notes: [] }
  }

  // 每天
  if (/每天|每日|天天/.test(t)) return { ok: true, cron: `${time} * * *`, desc: '每天执行。', warnings: [], notes: [] }

  return { ok: false, error: '句式不在支持清单里', hint: `支持：${SUPPORTED_PATTERNS.slice(0, 5).join('；')} …（完整清单见输入框下方）` }
}

/** 解析时间片段：要求 点/时/: 作分隔符。返回 "M H" 两段（与 crontab「分 时」顺序一致，24 小时制）。 */
function parseTimeAnywhere(text: string): string | null {
  const m = text.match(/(上午|中午|下午|晚上|凌晨|早上)?\s*(\d{1,2})\s*(?:[点时:：])\s*(半|(\d{1,2})\s*分?)?/)
  if (!m) return null
  const period = m[1] ?? ''
  let hour = Number(m[2])
  if (hour > 23) return null
  if ((period === '下午' || period === '晚上') && hour < 12) hour += 12
  const minute = m[3] === '半' ? 30 : m[4] !== undefined ? Number(m[4]) : 0
  if (minute > 59) return null
  return `${minute} ${hour}`
}

function extractDowSet(text: string): number[] {
  const map: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }
  const days: number[] = []
  for (const ch of text) {
    const v = map[ch]
    if (v !== undefined && !days.includes(v)) days.push(v)
  }
  return days.sort((a, b) => a - b)
}

/* ---------- 特殊表达式的真实预览 ---------- */

function isLastWorkday(d: Date): boolean {
  const last = new Date(d.getFullYear(), d.getMonth() + 1, 0)
  while (last.getDay() === 0 || last.getDay() === 6) last.setDate(last.getDate() - 1)
  return d.getFullYear() === last.getFullYear() && d.getMonth() === last.getMonth() && d.getDate() === last.getDate()
}

function isLastDay(d: Date): boolean {
  return d.getDate() === new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
}

/** 算出「每月最后一个工作日 / 最后一天」接下来 count 个真实触发日 */
export function nextLastWorkdays(from: Date, count = 6, mode: 'workday' | 'day' = 'workday'): Date[] {
  const out: Date[] = []
  const cursor = new Date(from.getFullYear(), from.getMonth(), from.getDate())
  const stopYear = from.getFullYear() + 3
  while (out.length < count && cursor.getFullYear() <= stopYear) {
    cursor.setDate(cursor.getDate() + 1)
    const hit = mode === 'day' ? isLastDay(cursor) : isLastWorkday(cursor)
    if (hit) out.push(new Date(cursor))
  }
  return out
}

/** 供 UI 展示：把脚本兜底方案完整给出来 */
export const LAST_WORKDAY_SCRIPT = `#!/bin/sh
# 判「今天是本月最后一个工作日」才执行；由 crontab 工作日 9:00 起跑
d=$(date +%u)   # 5=周五, 6=周六, 7=周日；工作日是 1–5
if [ "$d" -eq 5 ]; then
  # 周五：若下周一已跨月，说明今天是本月最后一个工作日
  [ "$(date -d '+3 days' +%m)" -ne "$(date +%m)" ] || exit 0
else
  # 周一至周四：明天跨月，则今天是最后一个工作日
  [ "$(date -d '+1 day' +%m)" -ne "$(date +%m)" ] || exit 0
fi
exec "$@"
`
