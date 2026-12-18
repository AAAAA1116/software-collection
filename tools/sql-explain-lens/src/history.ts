/* ============================================================
   最近记录 + 改前改后对比（纯前端，localStorage）

   为什么值得做：
   - 用户照建议改完 SQL，再贴一次 EXPLAIN，最想知道的是「分数涨了吗、
     哪条问题消失了」——这正是「怎么确认改好了」的闭环
   - 全部本地解析，存 localStorage 没有隐私问题（SQL 本来就没出浏览器）

   存储策略：
   - 最多保留 MAX_HISTORY 条（默认 5）
   - 只存必要字段，不存完整 EXPLAIN（避免塞满 localStorage）
   - 任何读写失败都静默降级（隐私模式/配额满时不影响主功能）
   ============================================================ */

import type { Diagnosis, Diagnostic } from './types.ts'

const STORAGE_KEY = 'sc.sql-explain-lens.history.v1'
const MAX_HISTORY = 5

export interface HistoryEntry {
  id: string
  /** 分析时间 */
  ts: number
  /** 输入摘要（前 80 字符，去掉换行） */
  preview: string
  score: number
  rating: string
  ratingLabel: string
  format: 'json' | 'table' | 'tree'
  /** 诊断的规则组合，用于对比「哪条消失了 / 哪条新增了」 */
  rules: string[]
  /** 诊断标题（用于展示） */
  titles: string[]
}

export function loadHistory(): HistoryEntry[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(isEntry).slice(0, MAX_HISTORY)
  } catch {
    return []
  }
}

function isEntry(v: unknown): v is HistoryEntry {
  if (!v || typeof v !== 'object') return false
  const o = v as Record<string, unknown>
  return typeof o.id === 'string' && typeof o.score === 'number' && Array.isArray(o.rules)
}

export function saveHistory(entries: HistoryEntry[]): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(entries.slice(0, MAX_HISTORY)))
  } catch {
    // 配额满 / 隐私模式：忽略，不影响主功能
  }
}

export function makeEntry(
  diagnosis: Diagnosis,
  format: 'json' | 'table' | 'tree',
  input: string,
): HistoryEntry {
  return {
    id: `h-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    ts: Date.now(),
    preview: input.replace(/\s+/g, ' ').trim().slice(0, 80),
    score: diagnosis.score,
    rating: diagnosis.rating,
    ratingLabel: diagnosis.ratingLabel,
    format,
    rules: diagnosis.diagnostics.map((d) => d.rule),
    titles: diagnosis.diagnostics.map((d) => d.title),
  }
}

/** 把新记录插到最前，去重（同分同规则视为重复）、截断 */
export function pushHistory(entries: HistoryEntry[], entry: HistoryEntry): HistoryEntry[] {
  const sig = (e: HistoryEntry) => `${e.score}|${e.rules.join(',')}`
  const deduped = entries.filter((e) => sig(e) !== sig(entry))
  return [entry, ...deduped].slice(0, MAX_HISTORY)
}

/* ============================================================
   对比
   ============================================================ */

export interface Comparison {
  scoreDelta: number
  /** 这次新出现的问题（之前没有的 rule） */
  added: string[]
  /** 之前有、这次消失的问题（修好了） */
  resolved: string[]
  /** 两次都有的 */
  unchanged: string[]
  verdict: 'better' | 'worse' | 'same'
  verdictLabel: string
}

export function compareHistory(prev: HistoryEntry, curr: HistoryEntry): Comparison {
  const prevSet = new Set(prev.rules)
  const currSet = new Set(curr.rules)

  const added = curr.rules.filter((r) => !prevSet.has(r))
  const resolved = prev.rules.filter((r) => !currSet.has(r))
  const unchanged = curr.rules.filter((r) => prevSet.has(r))

  const scoreDelta = curr.score - prev.score

  let verdict: Comparison['verdict']
  let verdictLabel: string
  if (scoreDelta > 0 || resolved.length > added.length) {
    verdict = 'better'
    verdictLabel = '比上次好'
  } else if (scoreDelta < 0 || added.length > resolved.length) {
    verdict = 'worse'
    verdictLabel = '比上次差'
  } else {
    verdict = 'same'
    verdictLabel = '和上次一样'
  }

  return { scoreDelta, added, resolved, unchanged, verdict, verdictLabel }
}

/** 把 title 数组变短（用于展示「修好了哪些」） */
export function shortTitles(rules: string[], allTitles: string[], titles: string[]): string[] {
  return rules.map((r, i) => titles[i] ?? allTitles[i] ?? r)
}

/** 诊断里某条规则的可读名（给对比展示备用） */
export function ruleLabel(rules: string[], titles: string[]): string[] {
  return rules.map((r, i) => titles[i] ?? r)
}

export type { Diagnostic }

export const HISTORY_LIMIT = MAX_HISTORY

