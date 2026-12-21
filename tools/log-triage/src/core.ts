/* ============================================================
   日志分拣 · 核心逻辑

   流水线：解析 → 归一化 → 分组 → 统计 → 异常检测
   全部纯函数，可测试；无依赖，离线可用。

   性能目标：5 万行在浏览器里 ≤ 500ms。
   ============================================================ */

export type Level = 'error' | 'warn' | 'info' | 'debug' | 'unknown'

export interface LogLine {
  /** 1-based 行号（原始行号，用于回溯） */
  lineNo: number
  raw: string
  /** 解析出的时间戳（毫秒）；解析不出为 null */
  ts: number | null
  level: Level
}

export interface PatternGroup {
  /** 归一化后的模式（含占位符） */
  pattern: string
  /** 出现次数 */
  count: number
  /** 首次 / 末次出现时间 */
  firstTs: number | null
  lastTs: number | null
  /** 主要级别（按出现次数取众数） */
  level: Level
  /** 代表性样例（原始行），最多保留 3 条 */
  samples: string[]
  /** 样例的原始行号 */
  sampleLineNos: number[]
  /** 是否被判定为"突增"（异常） */
  spike: boolean
  /** 前半段占比 vs 后半段占比（0–1） */
  firstHalfShare: number
  secondHalfShare: number
  /** 变化倍数（后半段占比 / 前半段占比），用于解释突增幅度 */
  changeRatio: number | null
  /** 该模式出现在哪些区间（如前半段/后半段）——用于解释 */
  growthNote?: string
  /** MERGE-1：完整模式串长度（展示层可能被截断） */
  keyLen?: number
  /** MERGE-1：完整模式（未截断，供「展开完整模式」用） */
  fullPattern?: string
}

export interface TriageResult {
  totalLines: number
  parsedLines: number
  /** 有时间的行数 */
  timedLines: number
  groups: PatternGroup[]
  /** 时间范围 */
  firstTs: number | null
  lastTs: number | null
  /** 级别分布 */
  levelCounts: Record<Level, number>
  /** 解析时跳过的行数（仅空行；截断的另算） */
  skippedLines: number
  /** 处理耗时 ms */
  elapsedMs: number
  /** TRUNC-1：截断信息（没超限为 null） */
  truncated?: { limit: number; analysedLines: number; droppedLines: number } | null
  /** TZ-1：出现过哪些时区标记（Z / +08:00 / local） */
  tzOffsets?: string[]
  /** TZ-1：是否有只有时间没有日期的日志 */
  hasTimeOnly?: boolean
  /** MULTI-1：逻辑记录数（物理行 / 记录） */
  recordCount?: number
}

/* ============================================================
   1. 时间 / 级别解析

   FMT-1：从「3 条正则」改成「表驱动解析器数组」。
   实测缺失：RFC3164 syslog（无年份）、epoch、纯时间、glog、apache error。
   TZ-1：ISO 的 +08:00 / Z 偏移必须解析成绝对时刻（epoch ms），
         否则跨时区日志时间轴会错 8 小时。
   ============================================================ */

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
}

const TZ_NAMES: Record<string, string> = {
  UTC: 'Z', GMT: 'Z', Z: 'Z',
  CST: '+08:00', HKT: '+08:00', SGT: '+08:00',
  JST: '+09:00', KST: '+09:00',
  EST: '-05:00', EDT: '-04:00', PST: '-08:00', PDT: '-07:00',
}

/** 时间解析结果：绝对时刻 + 是否有日期 + 时区标签 */
export interface ParsedTs {
  t: number
  hasDate: boolean
  tz: string
}

/** 把 ISO 的偏移串（如 +08:00 / +0800 / Z）换算成分钟差 */
function parseOffset(tz: string): number | null {
  if (tz === 'Z') return 0
  const m = tz.match(/^([+-])(\d{2}):?(\d{2})$/)
  if (!m) return null
  const sign = m[1] === '-' ? -1 : 1
  return sign * (Number(m[2]) * 60 + Number(m[3]))
}

/**
 * ISO 8601：`2026-12-18T10:00:01.123+08:00` / `...Z` / `2026-12-18 10:00:01`
 * 无偏移时按本地时区解释（与旧行为一致）。
 */
function fromIso(m: RegExpMatchArray, assumeTz: 'local' | 'utc' = 'local'): ParsedTs | null {
  const y = Number(m[1])
  const mo = Number(m[2])
  const d = Number(m[3])
  const h = Number(m[4])
  const mi = Number(m[5])
  const s = Number(m[6])
  const ms = m[7] ? Number(m[7].padEnd(3, '0').slice(0, 3)) : 0
  if (h > 23 || mi > 59 || s > 59 || mo < 1 || mo > 12 || d < 1 || d > 31) return null

  const tzRaw = m[8]
  const tzName = m[9]
  let t: number
  let tzLabel: string

  if (tzRaw === 'Z' || tzName === 'UTC' || tzName === 'GMT') {
    t = Date.UTC(y, mo - 1, d, h, mi, s, ms)
    tzLabel = 'Z'
  } else if (tzRaw) {
    const offMin = parseOffset(tzRaw)
    if (offMin === null) return null
    t = Date.UTC(y, mo - 1, d, h, mi, s, ms) - offMin * 60_000
    tzLabel = tzRaw
  } else if (tzName && TZ_NAMES[tzName.toUpperCase()]) {
    const offMin = parseOffset(TZ_NAMES[tzName.toUpperCase()]!)
    t = Date.UTC(y, mo - 1, d, h, mi, s, ms) - (offMin ?? 0) * 60_000
    tzLabel = TZ_NAMES[tzName.toUpperCase()]!
  } else if (assumeTz === 'utc') {
    t = Date.UTC(y, mo - 1, d, h, mi, s, ms)
    tzLabel = 'UTC'
  } else {
    // 无偏移：按本地时区解释；校验不存在的日期（2-30）
    const dt = new Date(y, mo - 1, d, h, mi, s, ms)
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
    t = dt.getTime()
    tzLabel = 'local'
  }
  if (!Number.isFinite(t)) return null
  return { t, hasDate: true, tz: tzLabel }
}

interface TsParser {
  id: string
  re: RegExp
  build: (m: RegExpMatchArray, now: number, ctx: TsContext) => ParsedTs | null
}

export interface TsContext {
  now: number
  assumeTz: 'local' | 'utc'
}

/** 常见时间格式（表驱动，逐个试） */
const TS_PARSERS: TsParser[] = [
  {
    // ISO 8601：带可选毫秒 + 可选时区
    id: 'iso',
    re: /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?\s*(Z|[+-]\d{2}:?\d{2})?(?:\s*(UTC|GMT))?/,
    build: (m, _now, ctx) => fromIso(m, ctx.assumeTz),
  },
  {
    // nginx：18/Dec/2026:10:20:30 +0800
    id: 'nginx',
    re: /(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})(?:\s*([+-]\d{4}|Z))?/,
    build: (m) => {
      const day = Number(m[1])
      const mon = MONTHS[m[2] ?? '']
      const year = Number(m[3])
      if (mon === undefined) return null
      const tzRaw = m[7]
      const offMin = tzRaw ? parseOffset(tzRaw) : null
      if (tzRaw && offMin === null) return null
      const base = offMin !== null
        ? Date.UTC(year, mon, day, Number(m[4]), Number(m[5]), Number(m[6])) - offMin * 60_000
        : new Date(year, mon, day, Number(m[4]), Number(m[5]), Number(m[6])).getTime()
      if (!Number.isFinite(base)) return null
      // 校验日期存在
      const probe = new Date(base)
      if (offMin === null) {
        if (probe.getFullYear() !== year || probe.getMonth() !== mon || probe.getDate() !== day) return null
      }
      return { t: base, hasDate: true, tz: tzRaw ?? 'local' }
    },
  },
  {
    // 斜杠：2026/12/18 10:20:30
    id: 'slash',
    re: /(\d{4})\/(\d{2})\/(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/,
    build: (m) => {
      const y = Number(m[1])
      const mo = Number(m[2])
      const d = Number(m[3])
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
      const dt = new Date(y, mo - 1, d, Number(m[4]), Number(m[5]), Number(m[6]))
      if (!Number.isFinite(dt.getTime())) return null
      if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
      return { t: dt.getTime(), hasDate: true, tz: 'local' }
    },
  },
  {
    // Apache error_log：[Thu Dec 18 10:00:01.123456 2026]
    id: 'apache-error',
    re: /\[[A-Za-z]{3}\s+([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?\s+(\d{4})\]/,
    build: (m) => {
      const mon = MONTHS[m[1] ?? '']
      if (mon === undefined) return null
      const ms = m[6] ? Number(m[6].padEnd(3, '0').slice(0, 3)) : 0
      const dt = new Date(Number(m[7]), mon, Number(m[2]), Number(m[3]), Number(m[4]), Number(m[5]), ms)
      if (!Number.isFinite(dt.getTime())) return null
      if (dt.getMonth() !== mon || dt.getDate() !== Number(m[2])) return null
      return { t: dt.getTime(), hasDate: true, tz: 'local' }
    },
  },
  {
    // RFC3164 syslog：Dec 18 10:00:01（无年份、无时区）
    // 年份推断：若解析出的时刻比现在晚 30 天以上，则年份 -1
    id: 'rfc3164',
    re: /(?:^|\s)([A-Za-z]{3})\s+(\d{1,2})\s+(\d{2}):(\d{2}):(\d{2})(?!\d)/,
    build: (m, now) => {
      const mon = MONTHS[m[1] ?? '']
      if (mon === undefined) return null
      const day = Number(m[2])
      if (day < 1 || day > 31) return null
      const nowDate = new Date(now)
      let year = nowDate.getFullYear()
      let dt = new Date(year, mon, day, Number(m[3]), Number(m[4]), Number(m[5]))
      if (dt.getMonth() !== mon || dt.getDate() !== day) return null
      if (dt.getTime() - now > 30 * 86_400_000) {
        year -= 1
        dt = new Date(year, mon, day, Number(m[3]), Number(m[4]), Number(m[5]))
      }
      return { t: dt.getTime(), hasDate: true, tz: 'local' }
    },
  },
  {
    // glog / Go：I1218 10:00:01.123456（首字母 = 级别）
    id: 'glog',
    re: /^([IWEF])(\d{2})(\d{2})\s+(\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?/,
    build: (m, now) => {
      const mon = Number(m[2])
      const day = Number(m[3])
      if (mon < 1 || mon > 12 || day < 1 || day > 31) return null
      const ms = m[7] ? Number(m[7].padEnd(3, '0').slice(0, 3)) : 0
      const year = new Date(now).getFullYear()
      const dt = new Date(year, mon - 1, day, Number(m[4]), Number(m[5]), Number(m[6]), ms)
      if (!Number.isFinite(dt.getTime())) return null
      if (dt.getMonth() !== mon - 1 || dt.getDate() !== day) return null
      return { t: dt.getTime(), hasDate: true, tz: 'local' }
    },
  },
  {
    // 紧凑数字：20261218T100001Z
    id: 'compact',
    re: /(\d{4})(\d{2})(\d{2})[T_](\d{2})(\d{2})(\d{2})Z?/,
    build: (m) => {
      const mo = Number(m[2])
      const d = Number(m[3])
      if (mo < 1 || mo > 12 || d < 1 || d > 31) return null
      const dt = new Date(Number(m[1]), mo - 1, d, Number(m[4]), Number(m[5]), Number(m[6]))
      if (!Number.isFinite(dt.getTime())) return null
      if (dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
      return { t: dt.getTime(), hasDate: true, tz: 'local' }
    },
  },
  {
    // epoch 秒 / 毫秒（只在行首匹配，避免把 id=1702872001 误判）
    id: 'epoch',
    re: /^\s*(\d{10}|\d{13})(?:\.(\d{1,3}))?(?:\s|$)/,
    build: (m) => {
      const raw = m[1]!
      const n = Number(raw)
      // 合理性：2000-01-01 ~ 2100-01-01
      const sec = raw.length === 10 ? n : n / 1000
      if (sec < 946_684_800 || sec > 4_102_444_800) return null
      const msPart = m[2] ? Number(m[2].padEnd(3, '0')) : 0
      return { t: Math.round(sec) * 1000 + (raw.length === 10 ? msPart : 0), hasDate: true, tz: 'UTC' }
    },
  },
  {
    // 纯时间：10:00:01（无日期）—— 只在行首匹配
    id: 'time-only',
    re: /^\s*(\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?/,
    build: (m, now) => {
      const h = Number(m[1])
      const mi = Number(m[2])
      const s = Number(m[3])
      if (h > 23 || mi > 59 || s > 59) return null
      const ms = m[4] ? Number(m[4].padEnd(3, '0')) : 0
      const base = new Date(now)
      base.setHours(h, mi, s, ms)
      return { t: base.getTime(), hasDate: false, tz: 'local' }
    },
  },
]

/** 解析时间（绝对时刻 epoch ms）；解析不出返回 null */
export function parseTimestamp(line: string, now = Date.now()): number | null {
  return parseTimestampInfo(line, now)?.t ?? null
}

/** 解析时间 + 附加信息（是否有日期、时区标签） */
export function parseTimestampInfo(line: string, now = Date.now()): ParsedTs | null {
  for (const parser of TS_PARSERS) {
    const m = line.match(parser.re)
    if (!m) continue
    const r = parser.build(m, now, { now, assumeTz: 'local' })
    if (r !== null) return r
  }
  return null
}

/** 从一行里判断日志级别（LVL-1：多信号，补 HTTP 状态码 / syslog 优先级 / panic / 中文） */
export function parseLevel(line: string): Level {
  // 负例优先：'0 errors' / 'no errors' 不能算错误
  const cleaned = line.replace(/\b(?:0|no|zero)\s+(?:errors?|failures?|warnings?)\b/gi, ' ')

  // 1) 显式字段（最高优先）
  const explicit =
    cleaned.match(/(?:^|[\s,{"'])level["']?\s*[:=]\s*["']?(trace|debug|info|notice|warn|warning|error|err|fatal|critical|panic|alert|emergency)/i) ||
    cleaned.match(/(?:severity|prio|priority)["']?\s*[:=]\s*["']?([a-z]+|\d+)/i)
  if (explicit) {
    const raw = explicit[1]!.toLowerCase()
    if (['trace', 'debug'].includes(raw)) return 'debug'
    if (['info', 'notice'].includes(raw)) return 'info'
    if (['warn', 'warning'].includes(raw)) return 'warn'
    if (['error', 'err', 'fatal', 'critical', 'panic', 'alert', 'emergency'].includes(raw)) return 'error'
    if (/^\d+$/.test(raw)) {
      // syslog severity numeric: 0-3 error, 4 warn, 5-6 info, 7 debug
      const n = Number(raw)
      if (n <= 3) return 'error'
      if (n === 4) return 'warn'
      if (n <= 6) return 'info'
      return 'debug'
    }
  }

  // 2) syslog 优先级括号：<3> / <4>
  const syslogPrio = cleaned.match(/^<\s*(\d)\s*>/)
  if (syslogPrio) {
    const p = Number(syslogPrio[1])
    if (p <= 3) return 'error'
    if (p === 4) return 'warn'
    if (p <= 6) return 'info'
    return 'debug'
  }

  // 2b) 组合日志格式（nginx/apache）：`"METHOD /p HTTP/x.x" STATUS BYTES`。
  //     优先级放在裸关键字**之前**：access log 的 URL 是用户可控数据，
  //     `GET /info.php …" 404` 的 "info" 不能当级别词，`"GET /error-report" 200`
  //     的 "error" 也不能。引号后第一个三位数才是状态码；
  //     后面的数字是**字节数**，不能当状态码（真实反馈 2026-12-19）。
  if (/\bHTTP\/[0-9.]+/i.test(cleaned)) {
    const quotedTail = cleaned.match(/"\s+(\d{3})(?=\s|$)/)
    if (quotedTail) {
      const code = Number(quotedTail[1])
      if (code >= 500) return 'error'
      if (code >= 400) return 'warn'
      if (code >= 100) return 'info' // 1xx–3xx = 正常访问，不是异常
    }
  }

  // 3) 括号/方括号级别（log4j / python / logrus）
  const bracketed = cleaned.match(/[\[(](TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|ERR|FATAL|CRIT|CRITICAL|SEVERE|PANIC|ALERT)[\])]/i)
  if (bracketed) {
    const w = bracketed[1]!.toUpperCase()
    if (['TRACE', 'DEBUG'].includes(w)) return 'debug'
    if (['INFO', 'NOTICE'].includes(w)) return 'info'
    if (['WARN', 'WARNING'].includes(w)) return 'warn'
    return 'error'
  }

  // 4) 裸关键字（含中文）
  if (/\b(FATAL|CRITICAL|CRIT|ALERT|EMERG|EMERGENCY|PANIC|SEVERE|ERROR|ERR|WARN|WARNING|NOTICE|INFO|DEBUG|TRACE|VERBOSE)\b|\bERRO\b/i.test(cleaned)) {
    if (/\b(FATAL|CRITICAL|CRIT|ALERT|EMERG|EMERGENCY|PANIC|SEVERE|ERROR|ERR)\b|\bERRO\b/i.test(cleaned)) return 'error'
    if (/\b(WARN|WARNING)\b/i.test(cleaned)) return 'warn'
    if (/\b(DEBUG|TRACE|VERBOSE)\b/i.test(cleaned)) return 'debug'
    return 'info'
  }
  if (/(致命|错误|失败|异常|超时|拒绝|崩溃)/.test(cleaned)) return 'error'
  if (/(告警|警告)/.test(cleaned)) return 'warn'
  if (/(信息|调试)/.test(cleaned)) return 'info'

  // 5) 通用兜底：status=NNN / 裸 4xx/5xx 数字。
  //    （组合 access log 已在 2b 处理完，这里只剩简写行和非 HTTP 日志）
  const httpStatus = cleaned.match(/(?:\bstatus[=:\s]+|\s)([45]\d{2})\b(?:\s|$)/i)
  if (httpStatus) {
    return httpStatus[1]!.startsWith('5') ? 'error' : 'warn'
  }

  return 'unknown'
}

/* ============================================================
   2. 归一化：把一行变成「模式」
   ============================================================ */

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi
const HEX_RE = /\b(?:0x)?[0-9a-f]{16,}\b/gi
const IP_RE = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g
const ISO_TS_RE = /\d{4}[-/]\d{2}[-/]\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?/g
const NGINX_TS_RE = /\d{2}\/[A-Za-z]{3}\/\d{4}:\d{2}:\d{2}:\d{2}/g
const NUM_RE = /(?<![A-Za-z0-9])\d+(?:\.\d+)?/g
const QUOTED_RE = /"([^"]{0,80})"/g

/**
 * 归一化一行日志。
 * 做法：先把「有辨识度的东西」替换成占位符，再收尾。
 *
 * 顺序很重要：
 *   时间戳 → 长十六进制 → UUID → IP → 数字
 * 如果先替换数字，时间戳会被拆碎，后面就没法识别了。
 *
 * MERGE-1：这里**不再截断**——截断会让不同日志合并成同一个模式
 * （key 用全量归一化串，截断只发生在展示层 displayPattern）。
 */
export function normalizeLine(raw: string): string {
  let s = raw.trim()

  // 去掉开头的时间戳（保留时间信息已单独解析过）
  s = s.replace(ISO_TS_RE, '<TS>')
  s = s.replace(NGINX_TS_RE, '<TS>')

  // 长十六进制串（比 UUID 更宽，先处理）
  s = s.replace(HEX_RE, '<HEX>')
  // UUID（可能带大写）
  s = s.replace(UUID_RE, '<UUID>')
  // IP（含端口）
  s = s.replace(IP_RE, '<IP>')

  // 引号里的短字符串保留（它们往往是错误信息主体），
  // 但太长/带数字的也归一化掉，避免把不同的请求 ID 当成不同模式
  s = s.replace(QUOTED_RE, (full, inner: string) => {
    if (inner.length > 60) return '"<STR>"'
    // 完全由数字/ID 构成的引号内容 → 占位符
    if (/^[A-Za-z0-9_-]{16,}$/.test(inner)) return '"<ID>"'
    return full
  })

  // 兜底：所有数字（含小数）→ <N>
  s = s.replace(NUM_RE, '<N>')

  // 压缩空白
  s = s.replace(/\s+/g, ' ').trim()

  return s
}

/** 展示用：截断超长模式（只在展示层用，不参与聚类 key） */
export function displayPattern(pattern: string, limit = 240): string {
  return pattern.length > limit ? pattern.slice(0, limit) + '…' : pattern
}

/* ============================================================
   3. 解析 + 分组
   ============================================================ */

export interface TriageOptions {
  /** 最多分析多少行（防超大输入卡死），默认 50000 */
  maxLines?: number
  /** 是否启用突增检测 */
  detectSpikes?: boolean
  /** TRUNC-1：分析最后 N 行（默认 false = 从前 5 万行） */
  tail?: boolean
  /** 多行记录装配（MULTI-1），默认开启 */
  multiLine?: boolean
}

/** TRUNC-1：截断信息（超限时非 null） */
export interface Truncation {
  limit: number
  analysedLines: number
  droppedLines: number
}

/** 一条「逻辑记录」（MULTI-1）：首行 + 续行（栈帧等） */
export interface LogRecord {
  /** 记录首行的原始行号 */
  lineNo: number
  /** 记录内所有物理行（原始） */
  raw: string
  /** 记录首行 */
  head: string
  ts: number | null
  level: Level
  /** 续行数 */
  continuationLines: number
}

/** 多行续行判定（MULTI-1）：栈帧 / Caused by / traceback / 缩进续行 */
const CONT_RE =
  /^(?:\s+at\s|Caused by:|Suppressed:|\s*File "|Traceback \(most recent call last\):|\s*\.\.\. \d+ more|\s+|[{}]|at\s)/

/**
 * 异常类行（MULTI-1）：`java.lang.NullPointerException: ...` / `ValueError: ...`
 * 这类行没有缩进，但显然是上一条记录的延续。
 */
const EXC_RE = /^[A-Za-z_][\w.$]*(?:Exception|Error|Throwable|Fault)\b/

/** 把物理行装配成逻辑记录（MULTI-1） */
function assembleRecords(lines: LogLine[]): LogRecord[] {
  const records: LogRecord[] = []
  let cur: { lineNo: number; parts: string[]; firstTs: number | null; firstLevel: Level } | null = null

  const flush = () => {
    if (!cur) return
    const raw = cur.parts.join('\n')
    // 级别继承：整条记录取最严重（栈帧里可能藏着真凶）
    let level = cur.firstLevel
    for (const p of cur.parts) {
      const lv = parseLevel(p)
      if (levelRank(lv) > levelRank(level)) level = lv
    }
    records.push({
      lineNo: cur.lineNo,
      raw,
      head: cur.parts[0] ?? '',
      ts: cur.firstTs,
      level,
      continuationLines: cur.parts.length - 1,
    })
    cur = null
  }

  for (const l of lines) {
    const hasNewTs = l.ts !== null
    if (hasNewTs) {
      flush()
      cur = { lineNo: l.lineNo, parts: [l.raw], firstTs: l.ts, firstLevel: l.level }
      continue
    }
    if (!cur) {
      cur = { lineNo: l.lineNo, parts: [l.raw], firstTs: l.ts, firstLevel: l.level }
      continue
    }
    // 续行：栈帧特征、异常类行；否则开启新记录。
    // 注意：不再用「当前记录短就继续拼」——那会把没有时间戳的
    // 独立日志（ERROR a / INFO b）全并成一条记录。
    if (CONT_RE.test(l.raw) || EXC_RE.test(l.raw)) {
      cur.parts.push(l.raw)
    } else {
      flush()
      cur = { lineNo: l.lineNo, parts: [l.raw], firstTs: l.ts, firstLevel: l.level }
    }
  }
  flush()
  return records
}

/** 记录 → 聚类 key（head 归一化 + 栈骨架 + 异常类名） */
function recordKey(rec: LogRecord): string {
  const head = normalizeLine(rec.head)
  if (rec.continuationLines === 0) return head
  // 栈骨架：续行里的异常类名列表 + 缩进结构签名
  const causeClasses: string[] = []
  for (const line of rec.raw.split('\n').slice(1)) {
    const m = line.match(/^\s*(?:Caused by:\s*)?([A-Za-z_][\w.$]*(?:Exception|Error|Throwable|Fault))\b/)
    if (m) causeClasses.push(m[1]!)
    const tm = line.match(/^(?:ValueError|TypeError|KeyError|IndexError|RuntimeError|Exception|AssertionError)\b/)
    if (tm) causeClasses.push(tm[0])
  }
  const uniq = [...new Set(causeClasses)]
  return head + '\n<STACK>' + (uniq.length ? ' ' + uniq.join(',') : '')
}

export function triage(raw: string, options: TriageOptions = {}): TriageResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const maxLines = options.maxLines ?? 50_000
  const detectSpikes = options.detectSpikes ?? true
  const useTail = options.tail ?? false
  const multiLine = options.multiLine ?? true
  const now = Date.now()

  const allLines = raw.split(/\r?\n/)
  const skippedLines = allLines.filter((l) => l.trim().length === 0).length

  // TRUNC-1：先决定分析哪一段，并把「被丢掉的物理行数」如实报出来
  const nonEmpty: Array<{ lineNo: number; raw: string }> = []
  for (let i = 0; i < allLines.length; i++) {
    if (!allLines[i]!.trim()) continue
    nonEmpty.push({ lineNo: i + 1, raw: allLines[i]! })
  }

  let chosen = nonEmpty
  let truncated: Truncation | null = null
  if (nonEmpty.length > maxLines) {
    chosen = useTail ? nonEmpty.slice(-maxLines) : nonEmpty.slice(0, maxLines)
    truncated = {
      limit: maxLines,
      analysedLines: chosen.length,
      droppedLines: nonEmpty.length - chosen.length,
    }
  }

  const lines: LogLine[] = chosen.map((c) => ({
    lineNo: c.lineNo,
    raw: c.raw,
    ts: parseTimestamp(c.raw, now),
    level: parseLevel(c.raw),
  }))

  const timedLines = lines.filter((l) => l.ts !== null).length

  // TZ-1：统计出现过的时区标记（Z / +08:00 / local），跨时区时给提示
  const tzOffsets = new Set<string>()
  for (const l of lines) {
    const info = parseTimestampInfo(l.raw, now)
    if (info) tzOffsets.add(info.tz)
  }
  // 是否出现过「无日期（只有时间）」的时间格式
  const hasTimeOnly = lines.some((l) => {
    const info = parseTimestampInfo(l.raw, now)
    return info !== null && !info.hasDate
  })

  // 时间范围 → 用于前后半段切分
  let firstTs: number | null = null
  let lastTs: number | null = null
  for (const l of lines) {
    if (l.ts === null) continue
    if (firstTs === null || l.ts < firstTs) firstTs = l.ts
    if (lastTs === null || l.ts > lastTs) lastTs = l.ts
  }

  const mid = firstTs !== null && lastTs !== null ? (firstTs + lastTs) / 2 : null

  // MULTI-1：物理行 → 逻辑记录
  const records = multiLine ? assembleRecords(lines) : lines.map((l) => ({
    lineNo: l.lineNo,
    raw: l.raw,
    head: l.raw,
    ts: l.ts,
    level: l.level,
    continuationLines: 0,
  }))

  // 分组
  const map = new Map<string, PatternGroup>()
  const levelCounts: Record<Level, number> = {
    error: 0, warn: 0, info: 0, debug: 0, unknown: 0,
  }

  for (const rec of records) {
    const pattern = recordKey(rec)
    let g = map.get(pattern)
    if (!g) {
      g = {
        pattern: displayPattern(pattern),
        count: 0,
        firstTs: null,
        lastTs: null,
        level: rec.level,
        samples: [],
        sampleLineNos: [],
        spike: false,
        firstHalfShare: 0,
        secondHalfShare: 0,
        changeRatio: null,
        keyLen: pattern.length,
        fullPattern: pattern,
      }
      map.set(pattern, g)
    }

    g.count++
    if (g.samples.length < 3) {
      g.samples.push(rec.raw)
      g.sampleLineNos.push(rec.lineNo)
    }
    if (rec.ts !== null) {
      if (g.firstTs === null || rec.ts < g.firstTs) g.firstTs = rec.ts
      if (g.lastTs === null || rec.ts > g.lastTs) g.lastTs = rec.ts
    }
    if (levelRank(rec.level) > levelRank(g.level)) g.level = rec.level
  }

  const groups = [...map.values()]

  // 级别分布按物理行统计（保留旧语义：能看到每行的级别）
  for (const l of lines) levelCounts[l.level]++

  // 前后半段占比 + 突增检测（以记录为单位，时间按记录首行）
  if (detectSpikes && mid !== null) {
    let firstHalfTotal = 0
    let secondHalfTotal = 0

    for (const rec of records) {
      if (rec.ts === null) continue
      if (rec.ts < mid) firstHalfTotal++
      else secondHalfTotal++
    }

    const firstHalf = new Map<string, number>()
    const secondHalf = new Map<string, number>()
    for (const rec of records) {
      if (rec.ts === null) continue
      const key = recordKey(rec)
      const target = rec.ts < mid ? firstHalf : secondHalf
      target.set(key, (target.get(key) ?? 0) + 1)
    }

    for (const g of groups) {
      const key = g.fullPattern ?? g.pattern
      const f = firstHalf.get(key) ?? 0
      const s = secondHalf.get(key) ?? 0
      g.firstHalfShare = firstHalfTotal > 0 ? f / firstHalfTotal : 0
      g.secondHalfShare = secondHalfTotal > 0 ? s / secondHalfTotal : 0

      // 突增判定：后半段占比 ≥ 20%，且是前半段的 2 倍以上，且后半段至少 3 次
      if (
        secondHalfTotal > 0 &&
        g.secondHalfShare >= 0.2 &&
        s >= 3 &&
        (f === 0 || s / f >= 2)
      ) {
        g.spike = true
        g.changeRatio = f === 0 ? null : s / f
      }
    }
  }

  // 排序：error 优先 → 次数多 → 首次出现早
  const LEVEL_ORDER: Record<Level, number> = {
    error: 0, warn: 1, unknown: 2, info: 3, debug: 4,
  }
  groups.sort((a, b) => {
    const la = LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]
    if (la !== 0) return la
    if (a.count !== b.count) return b.count - a.count
    return (a.firstTs ?? 0) - (b.firstTs ?? 0)
  })

  const ended = typeof performance !== 'undefined' ? performance.now() : Date.now()

  return {
    totalLines: allLines.length,
    parsedLines: lines.length,
    timedLines,
    groups,
    firstTs,
    lastTs,
    levelCounts,
    skippedLines,
    elapsedMs: Math.round((ended - started) * 10) / 10,
    truncated,
    tzOffsets: [...tzOffsets],
    hasTimeOnly,
    recordCount: records.length,
  }
}

function levelRank(l: Level): number {
  switch (l) {
    case 'error':
      return 3
    case 'warn':
      return 2
    case 'info':
      return 1
    default:
      return 0
  }
}

/* ============================================================
   4. 输出格式
   ============================================================ */

export function formatTs(ts: number | null): string {
  if (ts === null) return '—'
  const d = new Date(ts)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

export function formatPercent(v: number): string {
  return `${(v * 100).toFixed(1)}%`
}

/** 导出为 markdown 报告 */
export function toMarkdown(result: TriageResult): string {
  const lines: string[] = []
  lines.push('# 日志分拣报告')
  lines.push('')
  lines.push(`- 总行数：${result.totalLines}`)
  lines.push(`- 有效行：${result.parsedLines}（其中带时间戳 ${result.timedLines}）`)
  if (typeof result.recordCount === 'number') {
    lines.push(`- 逻辑记录：${result.recordCount}（多行异常/栈帧已合并成一条记录）`)
  }
  lines.push(`- 空白行：${result.skippedLines}`)
  lines.push(`- 模式数：${result.groups.length}`)
  if (result.truncated) {
    lines.push(
      `- **截断**：只分析了 ${result.truncated.analysedLines} 行（上限 ${result.truncated.limit}），` +
        `另有 ${result.truncated.droppedLines} 行未参与分析`,
    )
  }
  if (result.tzOffsets && result.tzOffsets.length >= 2) {
    lines.push(`- 时区：检测到 ${result.tzOffsets.join(' / ')}，已统一换算成绝对时间`)
  }
  lines.push(`- 时间范围：${formatTs(result.firstTs)} → ${formatTs(result.lastTs)}`)
  lines.push(`- 级别分布：error ${result.levelCounts.error} / warn ${result.levelCounts.warn} / info ${result.levelCounts.info} / debug ${result.levelCounts.debug}`)
  lines.push('')
  lines.push('## 模式排行')
  lines.push('')
  lines.push('| # | 次数 | 级别 | 模式 |')
  lines.push('|---|---|---|---|')
  result.groups.slice(0, 30).forEach((g, i) => {
    lines.push(`| ${i + 1} | ${g.count} | ${g.level} | ${g.pattern.replace(/\|/g, '\\|')} |`)
  })
  lines.push('')

  const spikes = result.groups.filter((g) => g.spike)
  if (spikes.length > 0) {
    lines.push('## 突增模式（后半段占比明显上升）')
    lines.push('')
    for (const g of spikes) {
      lines.push(`- **${g.pattern}**：前半段 ${formatPercent(g.firstHalfShare)} → 后半段 ${formatPercent(g.secondHalfShare)}（${g.count} 次）`)
    }
    lines.push('')
  }

  return lines.join('\n')
}


