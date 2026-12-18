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
  /** 解析时跳过的行数（空行等） */
  skippedLines: number
  /** 处理耗时 ms */
  elapsedMs: number
}

/* ============================================================
   1. 时间 / 级别解析
   ============================================================ */

/** 常见时间格式（尽量宽松） */
const TS_PATTERNS: RegExp[] = [
  // ISO 8601: 2026-12-18T10:20:30 或 带时区、带毫秒
  /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?/,
  // nginx: 18/Dec/2026:10:20:30 +0800
  /(\d{2})\/([A-Za-z]{3})\/(\d{4}):(\d{2}):(\d{2}):(\d{2})/,
  // 2026/12/18 10:20:30
  /(\d{4})\/(\d{2})\/(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/,
]

const MONTHS: Record<string, number> = {
  Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5,
  Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11,
}

export function parseTimestamp(line: string): number | null {
  // ISO / 2026/12/18 ... 共用逻辑
  for (let i = 0; i < TS_PATTERNS.length; i++) {
    const re = TS_PATTERNS[i]!
    const m = line.match(re)
    if (!m) continue

    const d = buildTs(m, i)
    if (d !== null) return d
  }
  return null
}

function buildTs(m: RegExpMatchArray, kind: number): number | null {
  if (kind === 1) {
    // nginx: dd/Mon/yyyy:HH:MM:SS
    const day = Number(m[1])
    const mon = MONTHS[m[2] ?? '']
    const year = Number(m[3])
    if (mon === undefined) return null
    const d = new Date(year, mon, day, Number(m[4]), Number(m[5]), Number(m[6]))
    if (!Number.isFinite(d.getTime())) return null
    // 校验：2 月 30 日这类会被 Date 悄悄进位成 3 月 2 日，必须拦住
    if (d.getFullYear() !== year || d.getMonth() !== mon || d.getDate() !== day) return null
    return d.getTime()
  }

  // ISO / slash: yyyy-mm-dd HH:MM:SS(.mmm)
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  const hh = Number(m[4])
  const mm = Number(m[5])
  const ss = Number(m[6])
  const ms = m[7] ? Number(m[7].padEnd(3, '0')) : 0
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(year, month - 1, day, hh, mm, ss, ms)
  if (!Number.isFinite(d.getTime())) return null
  // 同样拦住不存在的日期（如 2026-02-30 → Date 会进位成 3-02）
  if (d.getFullYear() !== year || d.getMonth() !== month - 1 || d.getDate() !== day) return null
  return d.getTime()
}

/** 从一行里判断日志级别 */
export function parseLevel(line: string): Level {
  // 常见写法：ERROR / [error] / level=error / "level":"error" / ERR
  if (/\b(FATAL|CRITICAL|ERROR|ERR)\b|"level"\s*:\s*"(error|fatal)"|level=(error|fatal)|\bERRO\b/i.test(line)) {
    return 'error'
  }
  if (/\b(WARN|WARNING)\b|"level"\s*:\s*"warn"|level=warn/i.test(line)) return 'warn'
  if (/\b(DEBUG|TRACE)\b|"level"\s*:\s*"debug"|level=debug/i.test(line)) return 'debug'
  if (/\b(INFO|NOTICE)\b|"level"\s*:\s*"info"|level=info/i.test(line)) return 'info'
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

  // 截断过长的模式（防止一条超长日志变成"独一份"的模式）
  if (s.length > 240) s = s.slice(0, 240) + '…'

  return s
}

/* ============================================================
   3. 解析 + 分组
   ============================================================ */

export interface TriageOptions {
  /** 最多分析多少行（防超大输入卡死），默认 50000 */
  maxLines?: number
  /** 是否启用突增检测 */
  detectSpikes?: boolean
}

export function triage(raw: string, options: TriageOptions = {}): TriageResult {
  const started = typeof performance !== 'undefined' ? performance.now() : Date.now()
  const maxLines = options.maxLines ?? 50_000
  const detectSpikes = options.detectSpikes ?? true

  const allLines = raw.split(/\r?\n/)
  const skippedLines = allLines.filter((l) => l.trim().length === 0).length
  const lines: LogLine[] = []

  let n = 0
  for (let i = 0; i < allLines.length; i++) {
    const rawLine = allLines[i]!
    if (!rawLine.trim()) continue
    if (n >= maxLines) break

    n++
    lines.push({
      lineNo: i + 1,
      raw: rawLine,
      ts: parseTimestamp(rawLine),
      level: parseLevel(rawLine),
    })
  }

  const timedLines = lines.filter((l) => l.ts !== null).length

  // 时间范围 → 用于前后半段切分
  let firstTs: number | null = null
  let lastTs: number | null = null
  for (const l of lines) {
    if (l.ts === null) continue
    if (firstTs === null || l.ts < firstTs) firstTs = l.ts
    if (lastTs === null || l.ts > lastTs) lastTs = l.ts
  }

  const mid = firstTs !== null && lastTs !== null ? (firstTs + lastTs) / 2 : null

  // 分组
  const map = new Map<string, PatternGroup>()
  const levelCounts: Record<Level, number> = {
    error: 0, warn: 0, info: 0, debug: 0, unknown: 0,
  }

  for (const l of lines) {
    levelCounts[l.level]++
    const pattern = normalizeLine(l.raw)

    let g = map.get(pattern)
    if (!g) {
      g = {
        pattern,
        count: 0,
        firstTs: null,
        lastTs: null,
        level: l.level,
        samples: [],
        sampleLineNos: [],
        spike: false,
        firstHalfShare: 0,
        secondHalfShare: 0,
        changeRatio: null,
      }
      map.set(pattern, g)
    }

    g.count++
    if (g.samples.length < 3) {
      g.samples.push(l.raw)
      g.sampleLineNos.push(l.lineNo)
    }
    if (l.ts !== null) {
      if (g.firstTs === null || l.ts < g.firstTs) g.firstTs = l.ts
      if (g.lastTs === null || l.ts > g.lastTs) g.lastTs = l.ts
    }
    // 级别取"更严重"的（error 优先）
    if (levelRank(l.level) > levelRank(g.level)) g.level = l.level
  }

  const groups = [...map.values()]

  // 前后半段占比 + 突增检测（只在有时间信息时）
  if (detectSpikes && mid !== null) {
    let firstHalfTotal = 0
    let secondHalfTotal = 0

    for (const l of lines) {
      if (l.ts === null) continue
      if (l.ts < mid) firstHalfTotal++
      else secondHalfTotal++
    }

    // 再扫一遍，统计每个模式在两半里各出现多少次
    const firstHalf = new Map<string, number>()
    const secondHalf = new Map<string, number>()
    for (const l of lines) {
      if (l.ts === null) continue
      const p = normalizeLine(l.raw)
      const target = l.ts < mid ? firstHalf : secondHalf
      target.set(p, (target.get(p) ?? 0) + 1)
    }

    for (const g of groups) {
      const f = firstHalf.get(g.pattern) ?? 0
      const s = secondHalf.get(g.pattern) ?? 0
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
  lines.push(`- 空白行：${result.skippedLines}`)
  lines.push(`- 模式数：${result.groups.length}`)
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
