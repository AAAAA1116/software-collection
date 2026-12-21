/* ============================================================
   site-pulse · 前端核心逻辑（纯函数，可测试）

   数据契约（与探测器唯一共享点）：
   - status.json  当前状态快照
   - history.jsonl 每行一条 {ts, id, ok, ms}（按天分文件，前端只读近 24h）
   ============================================================ */

export interface StatusTarget {
  id: string
  label: string
  ok: boolean
  /** 延迟 ms；不可达为 null */
  latencyMs: number | null
  checkedAt: number
  /** 连续失败次数 */
  fails: number
  /** 仅慢/不可达但不定死（如出境探测超时） */
  soft?: boolean
  /** 失败原因（探测脚本给的 note，页面上解释"为什么红"） */
  note?: string | null
  url?: string
  chain?: boolean
  down?: boolean
}

export interface PulseStatus {
  generatedAt: number
  targets: StatusTarget[]
  summary: { up: number; total: number; soft?: number }
  /** 探测视角声明（整机宕机探测不到——盲区写在数据里而不是嘴上） */
  scope?: string
  /** 已存在 history 文件的天数（YYYY-MM-DD），页面只拉这些——不盲猜 404 */
  historyDays?: string[]
}

export interface HistoryRow {
  ts: number
  id: string
  ok: boolean
  ms: number | null
}

export type CellState = 'up' | 'slow' | 'down' | 'nodata'

/* ---------- 新鲜度 ---------- */

/** 数据超过 staleSec 秒没更新 → 探测器可能挂了（页面必须说出来，不能装没事） */
export function dataAge(generatedAt: number, now: number): { sec: number; stale: boolean } {
  const sec = Math.max(0, Math.round((now - generatedAt) / 1000))
  return { sec, stale: sec > 180 }
}

export function fmtAge(sec: number): string {
  if (sec < 60) return `${sec} 秒`
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`
  return `${(sec / 3600).toFixed(1)} 小时`
}

/* ---------- 时间线分桶 ---------- */

export interface Bucket {
  startTs: number
  state: CellState
  /** 桶内样本数 */
  samples: number
  /** 桶内失败样本数 */
  fails: number
  /** 慢样本数（成功但超阈值） */
  slows: number
}

/**
 * 把近 24h 的探测记录按 bucketSec 聚合成方格序列。
 * 规则（优先级）：
 *   无任何样本 → nodata（灰）
 *   失败占比 ≥ 0.5 → down（红）
 *   有失败样本或慢占比 ≥ 0.5 → slow（黄）
 *   否则 up（绿）
 * 时间戳一律向下取整到桶边界，保证同一时刻渲染可比。
 */
export function bucketize(rows: HistoryRow[], now: number, bucketSec = 300, count = 288): Bucket[] {
  const bucketMs = bucketSec * 1000
  const alignedNow = Math.floor(now / bucketMs) * bucketMs
  const start = alignedNow - (count - 1) * bucketMs
  const acc = new Map<number, { ok: number; fail: number; slow: number }>()

  for (const r of rows) {
    if (!Number.isFinite(r.ts)) continue
    // 窗口 = [start, start + count*bucket)；当前桶是「进行中」的半截桶，
    // 桶内稍晚于 now 的样本也属于本桶（按 floor 归桶，不按与 now 的关系裁）
    if (r.ts < start || r.ts >= start + count * bucketMs) continue
    const key = Math.floor(r.ts / bucketMs) * bucketMs
    let slot = acc.get(key)
    if (!slot) acc.set(key, (slot = { ok: 0, fail: 0, slow: 0 }))
    if (!r.ok) slot.fail++
    else slot.ok++
    // 成功但慢（>= 3s 视为慢，页面标黄不算宕）
    if (r.ok && r.ms !== null && r.ms >= 3000) slot.slow++
  }

  const out: Bucket[] = []
  for (let i = 0; i < count; i++) {
    const bucketStart = start + i * bucketMs
    const slot = acc.get(bucketStart)
    if (!slot) {
      out.push({ startTs: bucketStart, state: 'nodata', samples: 0, fails: 0, slows: 0 })
      continue
    }
    const total = slot.ok + slot.fail
    const failRatio = total > 0 ? slot.fail / total : 0
    const slowRatio = total > 0 ? slot.slow / total : 0
    let state: CellState = 'up'
    if (failRatio >= 0.5) state = 'down'
    else if (slot.fail > 0 || slowRatio >= 0.5) state = 'slow'
    out.push({ startTs: bucketStart, state, samples: total, fails: slot.fail, slows: slot.slow })
  }
  return out
}

/* ---------- 汇总 ---------- */

/** 24h 可用率：up + slow 都算在线（slow 是"能用但难受"，不是"死"） */
export function uptime24h(buckets: Bucket[]): number | null {
  const measured = buckets.filter((b) => b.state !== 'nodata')
  if (measured.length === 0) return null
  const up = measured.filter((b) => b.state === 'up' || b.state === 'slow').length
  return (up / measured.length) * 100
}

/** 最近一次宕机时刻（用于「上次故障：3 小时前」文案） */
export function lastDownTs(buckets: Bucket[]): number | null {
  for (let i = buckets.length - 1; i >= 0; i--) {
    if (buckets[i]!.state === 'down') return buckets[i]!.startTs
  }
  return null
}

export function fmtUptime(pct: number | null): string {
  if (pct === null) return '—'
  if (pct >= 100) return '100%'
  return `${pct.toFixed(2)}%`
}

/* ---------- 告警状态机（按单目标去重；探测器与测试共用） ---------- */

export type AlertEvent = 'none' | 'down' | 'recover'

export interface AlertInput {
  /** 该目标当前是否失败 */
  failed: boolean
  wasDown: boolean
  /** 含本轮的连续失败次数 */
  fails: number
  /** 连续失败达到该数才告警（防抖，默认 3） */
  threshold?: number
}

/**
 * 每个目标一条独立状态机，返回事件 + 新状态：
 *   未 down 且连续失败达阈值 → down（只在这一刻发一次）
 *   已 down 且本轮成功      → recover（然后回到未 down）
 *   其余                    → none
 * 去重是告警系统的第一原则：持续宕 1 小时只发 1 条，恢复发 1 条。
 * ⚠️ 与 probe/lib.mjs 的 decideAlert 行为必须一致（lib.test 逐案对齐）。
 */
export function nextAlertEvent(input: AlertInput): { event: AlertEvent; wasDown: boolean } {
  const threshold = input.threshold ?? 3
  if (!input.wasDown) {
    if (input.failed && input.fails >= threshold) {
      return { event: 'down', wasDown: true }
    }
    return { event: 'none', wasDown: false }
  }
  if (!input.failed) return { event: 'recover', wasDown: false }
  return { event: 'none', wasDown: true }
}
