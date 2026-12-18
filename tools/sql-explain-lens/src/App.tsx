import { useState, useMemo, useCallback, useRef } from 'react'
import { ToolShell, toMessage, LiveStatus } from '@sc/ui'
import { parseExplain, collectTables, walkPlan } from './parser'
import { diagnose, SCORE_RULES } from './diagnose'
import { renderInline } from './inline'
import {
  loadHistory,
  saveHistory,
  makeEntry,
  pushHistory,
  compareHistory,
  type HistoryEntry,
} from './history'
import {
  SEVERITY_LABEL,
  SEVERITY_COLOR,
  ACCESS_LABEL,
  type PlanNode,
  type ParseResult,
  type Diagnosis,
  type Diagnostic,
} from './types'

/* ============================================================
   EXPLAIN 透镜
   粘贴 SQL 的执行计划 → 讲清楚走没走索引、慢在哪一步
   ============================================================ */

/** 把诊断结果导出成 Markdown（复制报告用） */
function diagnosisToMarkdown(input: string, diagnosis: Diagnosis, meta?: { format: string; queryCost?: number; analyzed?: boolean }): string {
  const lines: string[] = []
  lines.push('# EXPLAIN 诊断报告')
  lines.push('')
  lines.push(`- 健康分：${diagnosis.score}（${diagnosis.ratingLabel}）`)
  lines.push(`- 结论：${diagnosis.summary}`)
  if (meta?.format) lines.push(`- 输入格式：${meta.format === 'json' ? 'FORMAT=JSON' : meta.format === 'tree' ? (meta.analyzed ? 'FORMAT=TREE + ANALYZE' : 'FORMAT=TREE') : '表格'}`)
  if (meta?.queryCost !== undefined) lines.push(`- query_cost：${meta.queryCost}`)
  lines.push('')
  lines.push('## 诊断')
  lines.push('')
  if (diagnosis.diagnostics.length === 0) {
    lines.push('没有发现明显问题。')
    lines.push('')
  }
  diagnosis.diagnostics.forEach((d, i) => {
    lines.push(`### ${i + 1}. ${d.title}  \`[${d.severity}]\``)
    lines.push('')
    lines.push(`- **节点**：${d.nodeLabel}`)
    lines.push(`- **证据**：\`${d.evidence}\``)
    lines.push(`- **为什么慢**：${d.why}`)
    lines.push(`- **怎么改**：${d.fix}`)
    lines.push(`- **怎么确认改好了**：${d.verify}`)
    lines.push('')
  })
  lines.push('## 原始输入')
  lines.push('')
  lines.push('```')
  lines.push(input.slice(0, 4000))
  lines.push('```')
  return lines.join('\n')
}

/** 两次记录是否完全一样（分数 + 问题集合都相同） */
function sameAs(a: HistoryEntry, b: HistoryEntry): boolean {
  return a.score === b.score && a.rules.join(',') === b.rules.join(',')
}

export function App() {
  const [input, setInput] = useState('')
  const [result, setResult] = useState<ParseResult | null>(null)
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const [history, setHistory] = useState<HistoryEntry[]>(() => loadHistory())
  /** 当前这次分析之前的记录，用于「改前 vs 改后」对比 */
  const [compareWith, setCompareWith] = useState<HistoryEntry | null>(null)
  /** 始终指向最新历史，供分析时同步读取（避免在 setState 里做副作用） */
  const historyRef = useRef<HistoryEntry[]>(history)
  historyRef.current = history
  /** 用户从「最近记录」里手工指定过的对比基准 */
  const pinnedCompareRef = useRef<HistoryEntry | null>(null)
  /** X-1：屏幕阅读器播报摘要 */
  const [announce, setAnnounce] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const diagRefs = useRef(new Map<string, HTMLElement>())

  const analyzeText = useCallback((text: string) => {
    try {
      const trimmed = text.trim()
      if (!trimmed) {
        setError('先把 EXPLAIN 的输出贴进来')
        setResult(null)
        setDiagnosis(null)
        setAnnounce('请先粘贴 EXPLAIN 的输出')
        return
      }
      setError(null)
      setSelectedNodeId(null)
      setCopied(false)
      const parsed = parseExplain(trimmed)
      setResult(parsed)
      if (parsed.ok) {
        const next = diagnose(parsed.plan)
        setDiagnosis(next)
        setAnnounce(
          `分析完成：${parsed.meta.format === 'json' ? 'FORMAT=JSON' : parsed.meta.format === 'tree' ? '树格式' : '表格格式'}，` +
            `评分 ${next.score}（${next.ratingLabel}），发现 ${next.diagnostics.length} 个问题`,
        )

        // 记录到「最近记录」，并和上一条比一比（改前 vs 改后）
        const prev = historyRef.current
        const entry = makeEntry(next, parsed.meta.format, trimmed)
        const prevEntry = prev[0] ?? null

        // 对比基准：用户手工点的优先；否则用上一条真正不同的记录
        const pinned = pinnedCompareRef.current
        let baseline: HistoryEntry | null = null
        const candidate = pinned ?? prevEntry
        if (candidate && !sameAs(candidate, entry)) {
          baseline = candidate
        }
        setCompareWith(baseline)
        // 对比只生效一次（下次分析重新判断）
        pinnedCompareRef.current = null

        const nextHistory = pushHistory(prev, entry)
        historyRef.current = nextHistory
        setHistory(nextHistory)
        saveHistory(nextHistory)
      } else {
        setDiagnosis(null)
        setCompareWith(null)
        setAnnounce(`解析失败：${parsed.error}`)
      }
    } catch (err) {
      setError(toMessage(err))
      setResult(null)
      setDiagnosis(null)
      setAnnounce('分析失败：' + toMessage(err))
    }
  }, [])

  const handleAnalyze = useCallback(() => analyzeText(input), [analyzeText, input])

  const handlePickSample = useCallback(
    (text: string) => {
      setInput(text)
      // 选完示例直接分析 —— 少点一次（用户反馈）
      analyzeText(text)
    },
    [analyzeText],
  )

  const handleClear = useCallback(() => {
    setInput('')
    setResult(null)
    setDiagnosis(null)
    setError(null)
    setSelectedNodeId(null)
    textareaRef.current?.focus()
  }, [])

  /** 点击计划树节点：选中它 → 高亮/滚动到对应诊断卡 */
  const handleSelectNode = useCallback((nodeId: string) => {
    setSelectedNodeId(nodeId)
    const hasDiag = diagnosis?.diagnostics.some((d) => d.nodeId === nodeId)
    if (hasDiag) {
      // 等 React 渲染出高亮后再滚
      requestAnimationFrame(() => {
        const el = diagRefs.current.get(nodeId)
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      })
    }
  }, [diagnosis])

  const handleCopyReport = useCallback(async () => {
    if (!diagnosis) return
    try {
      const md = diagnosisToMarkdown(input, diagnosis, result?.ok ? result.meta : undefined)
      await navigator.clipboard.writeText(md)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      setError('复制失败，请手动选中文本复制')
    }
  }, [diagnosis, input, result])

  const plan = result?.ok ? result.plan : null

  return (
    <ToolShell
      title="EXPLAIN 透镜"
      subtitle="粘贴 MySQL 的 EXPLAIN 输出，讲清楚它走没走索引、慢在哪一步。"
      slug="sql-explain-lens"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
        {/* X-1：屏幕阅读器播报（视觉上不可见） */}
        <LiveStatus message={announce} />
        {/* ---------- 输入 ---------- */}
        <div className="sc-card">
          <label className="sc-label" htmlFor="plan-input">
            粘贴 EXPLAIN 的输出
          </label>
          <textarea
            id="plan-input"
            ref={textareaRef}
            className="sc-textarea"
            style={{ minHeight: 180 }}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              if (error) setError(null)
            }}
            placeholder={`推荐：EXPLAIN FORMAT=JSON SELECT ... 的完整输出（从 { 到 }）

也支持传统表格：
+----+-------------+--------+------+------+---------+------+------+----------+----------------+
| id | select_type | table  | type | key  | key_len | rows | ... | Extra          |
+----+-------------+--------+------+------+---------+------+------+----------+----------------+
|  1 | SIMPLE      | orders | ALL  | NULL | NULL    | 1000 | ... | Using filesort |
+----+-------------+--------+------+------+---------+------+------+----------+----------------+`}
            aria-invalid={Boolean(error)}
          />
          {error && (
            <p className="sc-error-text" role="alert">
              {error}
            </p>
          )}

          <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
            <button type="button" className="sc-btn sc-btn-primary" onClick={handleAnalyze}>
              分析
            </button>
            {input && (
              <button type="button" className="sc-btn sc-btn-ghost" onClick={handleClear}>
                清空
              </button>
            )}
            <SampleButton onPick={handlePickSample} />
            {diagnosis && (
              <button type="button" className="sc-btn sc-btn-ghost" onClick={handleCopyReport}>
                {copied ? '已复制 ✓' : '复制报告'}
              </button>
            )}
          </div>
          <p className="sc-hint">
            全部在本地解析，SQL 和计划不会上传。支持 MySQL / MariaDB 的 JSON 与表格两种输出
            （带 SQL 前缀的 JSON 也能识别）。PostgreSQL 暂不支持。
          </p>
        </div>

        {/* ---------- 解析失败 ---------- */}
        {result && !result.ok && (
          <div className="sc-card" style={{ borderColor: 'var(--sc-danger)' }} role="alert">
            <strong style={{ color: 'var(--sc-danger)' }}>解析失败</strong>
            <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-2)' }}>
              {result.error}
            </p>
            {result.hint && (
              <p className="sc-hint" style={{ marginTop: 'var(--sc-space-2)' }}>
                提示：{result.hint}
              </p>
            )}
          </div>
        )}

        {/* ---------- 结果 ---------- */}
        {plan && diagnosis && (
          <>
            {/* 评分 */}
            <ScoreCard
              diagnosis={diagnosis}
              meta={result!.ok ? result!.meta : undefined}
              compareWith={compareWith}
            />

            {/* 改前 vs 改后 */}
            {compareWith && (
              <CompareCard prev={compareWith} curr={history[0]!} />
            )}

            {/* 诊断列表 */}
            {diagnosis.diagnostics.length > 0 && (
              <DiagnosticList
                diagnostics={diagnosis.diagnostics}
                selectedNodeId={selectedNodeId}
                registerRef={(id, el) => {
                  if (el) diagRefs.current.set(id, el)
                  else diagRefs.current.delete(id)
                }}
                onPickNode={handleSelectNode}
              />
            )}

            {/* 计划树 */}
            <section
              className="sc-card"
              onClick={(e) => {
                // 点空白处取消选中
                if (e.target === e.currentTarget) setSelectedNodeId(null)
              }}
            >
              <h2 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-2)' }}>
                执行计划树
              </h2>
              <p className="sc-hint" style={{ marginBottom: 'var(--sc-space-4)' }}>
                每一层是一个节点。有问题的节点会标出来——<strong>点击节点</strong>会跳到对应的诊断卡并高亮。
                {selectedNodeId && '（再点一次可取消选中）'}
              </p>
              <PlanTree
                node={plan}
                diagnostics={diagnosis.diagnostics}
                selectedNodeId={selectedNodeId}
                onSelect={handleSelectNode}
              />
            </section>

            {/* 节点详情（表格） */}
            <section className="sc-card">
              <h2 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-3)' }}>
                节点明细
              </h2>
              <NodeTable plan={plan} />
            </section>

            {/* 警告（解析时跳过的） */}
            {result?.ok && result.meta.warnings.length > 0 && (
              <div className="sc-card" style={{ borderColor: 'var(--sc-warning)' }}>
                <strong style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-warning)' }}>
                  解析时有 {result.meta.warnings.length} 条提示
                </strong>
                <ul
                  style={{
                    margin: 'var(--sc-space-2) 0 0',
                    paddingLeft: 20,
                    fontSize: 'var(--sc-text-sm)',
                    color: 'var(--sc-ink-600)',
                  }}
                >
                  {result.meta.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}

        {/* ---------- 最近记录 ---------- */}
        <HistoryPanel
          history={history}
          onPick={(entry) => {
            // 把某条历史当作「改前」基准，等下一次分析来对比
            pinnedCompareRef.current = entry
            setCompareWith(entry)
            window.scrollTo({ top: 0, behavior: 'smooth' })
          }}
          onClear={() => {
            setHistory([])
            setCompareWith(null)
            pinnedCompareRef.current = null
            historyRef.current = []
            saveHistory([])
          }}
        />
      </div>
    </ToolShell>
  )
}

/* ---------- 示例 ---------- */

function SampleButton({ onPick }: { onPick: (text: string) => void }) {
  const samples = useMemo(
    () => [
      {
        name: '全表扫描 + 排序',
        text: JSON.stringify(
          {
            query_block: {
              select_id: 1,
              cost_info: { query_cost: '205.50' },
              ordering_operation: {
                using_filesort: true,
                table: {
                  table_name: 'orders',
                  access_type: 'ALL',
                  possible_keys: ['idx_user_id'],
                  rows_examined_per_scan: 200_000,
                  filtered: '100.00',
                  attached_condition: '(`db`.`orders`.`user_id` = 1)',
                },
              },
            },
          },
          null,
          2,
        ),
      },
      {
        name: '健康的索引查询',
        text: JSON.stringify(
          {
            query_block: {
              select_id: 1,
              cost_info: { query_cost: '1.20' },
              table: {
                table_name: 'users',
                access_type: 'const',
                possible_keys: ['PRIMARY'],
                key: 'PRIMARY',
                rows_examined_per_scan: 1,
                filtered: '100.00',
              },
            },
          },
          null,
          2,
        ),
      },
      {
        name: '表格格式',
        text: `+----+-------------+--------+------------+------+---------------+------+---------+------+--------+----------+----------------+
| id | select_type | table  | partitions | type | possible_keys | key  | key_len | ref  | rows   | filtered | Extra          |
+----+-------------+--------+------------+------+---------------+------+---------+------+--------+----------+----------------+
|  1 | SIMPLE      | orders | NULL       | ALL  | NULL          | NULL | NULL    | NULL | 200000 |   100.00 | Using filesort |
+----+-------------+--------+------------+------+---------------+------+---------+------+--------+----------+----------------+`,
      },
      {
        name: 'MySQL 8 树格式（EXPLAIN ANALYZE）',
        text: `-> Nested loop inner join  (cost=4.70 rows=10) (actual time=0.05..0.12 rows=8 loops=1)
    -> Table scan on t1  (cost=0.85 rows=10) (actual time=0.01..0.03 rows=10 loops=1)
    -> Index lookup on t2 using PRIMARY (id=t1.id)  (cost=0.25 rows=1) (actual time=0.01..0.01 rows=1 loops=8)`,
      },
    ],
    [],
  )

  const [open, setOpen] = useState(false)

  return (
    <div style={{ position: 'relative' }}>
      <button
        type="button"
        className="sc-btn sc-btn-ghost"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        用示例试一下
      </button>
      {open && (
        <div
          className="sc-card"
          style={{
            position: 'absolute',
            top: '100%',
            left: 0,
            marginTop: 4,
            zIndex: 20,
            padding: 'var(--sc-space-2)',
            minWidth: 220,
            boxShadow: 'var(--sc-shadow-lg)',
          }}
        >
          <div className="sc-stack" style={{ gap: 4 }}>
            {samples.map((s) => (
              <button
                key={s.name}
                type="button"
                className="sc-btn sc-btn-ghost sc-btn-sm"
                style={{ justifyContent: 'flex-start' }}
                onClick={() => {
                  onPick(s.text)
                  setOpen(false)
                }}
              >
                {s.name}
              </button>
            ))}
          </div>
          <p className="sc-hint" style={{ padding: '4px 8px', margin: 0 }}>
            选完会自动分析。表格示例没有 possible_keys，所以少一条「候选索引」警告，
            分数会比 JSON 示例略高——这是正常的。
          </p>
        </div>
      )}
    </div>
  )
}

/* ---------- 评分卡 ---------- */

function ScoreCard({
  diagnosis,
  meta,
  compareWith,
}: {
  diagnosis: Diagnosis
  meta?: { format: string; queryCost?: number; warnings: string[]; analyzed?: boolean }
  compareWith?: HistoryEntry | null
}) {
  const color =
    diagnosis.rating === 'good'
      ? 'var(--sc-success)'
      : diagnosis.rating === 'ok'
        ? 'var(--sc-warning)'
        : 'var(--sc-danger)'

  const delta = compareWith ? diagnosis.score - compareWith.score : 0

  return (
    <div
      className="sc-card"
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--sc-space-5)', flexWrap: 'wrap' }}
    >
      <div style={{ textAlign: 'center', minWidth: 88 }}>
        <div
          style={{ fontSize: '2.4rem', fontWeight: 700, color, lineHeight: 1.1 }}
          title={SCORE_RULES}
          aria-label={`健康分 ${diagnosis.score}，${SCORE_RULES}`}
        >
          {diagnosis.score}
        </div>
        <div style={{ fontSize: 'var(--sc-text-xs)', color: 'var(--sc-ink-400)' }}>
          <abbr title={SCORE_RULES} style={{ textDecoration: 'underline dotted', cursor: 'help' }}>
            健康分
          </abbr>
        </div>
        {compareWith && delta !== 0 && (
          <div
            style={{
              fontSize: 'var(--sc-text-xs)',
              color: delta > 0 ? 'var(--sc-success)' : 'var(--sc-danger)',
              marginTop: 2,
              fontWeight: 550,
            }}
            title={`上次 ${compareWith.score} 分`}
          >
            {delta > 0 ? `+${delta}` : delta}
          </div>
        )}
      </div>

      <div style={{ flex: 1, minWidth: 200 }}>
        <div className="sc-row" style={{ gap: 'var(--sc-space-2)', marginBottom: 4 }}>
          <strong style={{ color }}>{diagnosis.ratingLabel}</strong>
          {meta?.format === 'json' && meta.queryCost !== undefined && (
            <span className="sc-badge sc-badge-neutral">query_cost {meta.queryCost}</span>
          )}
          {meta?.format === 'table' && (
            <span className="sc-badge sc-badge-neutral">表格格式</span>
          )}
          {meta?.format === 'tree' && (
            <span className="sc-badge sc-badge-neutral">
              树格式{meta.analyzed ? '（ANALYZE）' : ''}
            </span>
          )}
        </div>
        <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)' }}>
          {diagnosis.summary}
        </p>
        <p
          style={{
            fontSize: 'var(--sc-text-xs)',
            color: 'var(--sc-ink-400)',
            marginTop: 'var(--sc-space-2)',
          }}
        >
          计分方式（悬停「健康分」可看）：{SCORE_RULES}
        </p>
      </div>
    </div>
  )
}

/* ---------- 改前 vs 改后 ---------- */

function CompareCard({ prev, curr }: { prev: HistoryEntry; curr: HistoryEntry }) {
  const cmp = useMemo(() => compareHistory(prev, curr), [prev, curr])
  const color =
    cmp.verdict === 'better'
      ? 'var(--sc-success)'
      : cmp.verdict === 'worse'
        ? 'var(--sc-danger)'
        : 'var(--sc-ink-400)'

  return (
    <div className="sc-card" style={{ borderColor: color }}>
      <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
        <strong style={{ fontSize: 'var(--sc-text-sm)', color }}>{cmp.verdictLabel}</strong>
        <span className="sc-mono sc-muted" style={{ fontSize: 'var(--sc-text-xs)' }}>
          {prev.score} → {curr.score}
          {cmp.scoreDelta !== 0 ? `（${cmp.scoreDelta > 0 ? '+' : ''}${cmp.scoreDelta}）` : ''}
        </span>
      </div>

      {cmp.resolved.length > 0 && (
        <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-2)', color: 'var(--sc-ink-600)' }}>
          <strong style={{ color: 'var(--sc-success)' }}>已消失的问题：</strong>
          {cmp.resolved.join('、')}
        </p>
      )}
      {cmp.added.length > 0 && (
        <p style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-2)', color: 'var(--sc-ink-600)' }}>
          <strong style={{ color: 'var(--sc-danger)' }}>新出现的问题：</strong>
          {cmp.added.join('、')}
        </p>
      )}
      {cmp.resolved.length === 0 && cmp.added.length === 0 && cmp.scoreDelta === 0 && (
        <p className="sc-hint" style={{ marginTop: 'var(--sc-space-2)' }}>
          问题集合没有变化。
        </p>
      )}
    </div>
  )
}

/* ---------- 最近记录 ---------- */

function HistoryPanel({
  history,
  onPick,
  onClear,
}: {
  history: HistoryEntry[]
  onPick: (entry: HistoryEntry) => void
  onClear: () => void
}) {
  if (history.length === 0) return null

  return (
    <section className="sc-card">
      <div className="sc-row-between" style={{ marginBottom: 'var(--sc-space-3)' }}>
        <h2 style={{ fontSize: 'var(--sc-text-base)' }}>最近记录</h2>
        <button type="button" className="sc-btn sc-btn-ghost sc-btn-sm" onClick={onClear}>
          清空记录
        </button>
      </div>
      <p className="sc-hint" style={{ marginBottom: 'var(--sc-space-3)' }}>
        只保存在这台浏览器里（localStorage）。点「比较」可以把某次当作「改前」，
        再贴新 EXPLAIN 看分数涨没涨。
      </p>
      <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
        {history.map((h) => (
          <div
            key={h.id}
            className="sc-row sc-wrap"
            style={{
              gap: 'var(--sc-space-2)',
              padding: 'var(--sc-space-2) var(--sc-space-3)',
              background: 'var(--sc-ink-100)',
              borderRadius: 'var(--sc-radius-sm)',
              fontSize: 'var(--sc-text-xs)',
            }}
          >
            <strong style={{ fontSize: 'var(--sc-text-sm)' }}>{h.score}</strong>
            <span className="sc-muted">{h.ratingLabel}</span>
            <span className="sc-mono sc-truncate" style={{ flex: 1, minWidth: 100 }}>
              {h.preview}
            </span>
            <button
              type="button"
              className="sc-btn sc-btn-ghost sc-btn-sm"
              onClick={() => onPick(h)}
              style={{ flexShrink: 0 }}
            >
              比较
            </button>
          </div>
        ))}
      </div>
    </section>
  )
}

/* ---------- 诊断列表 ---------- */

function DiagnosticList({
  diagnostics,
  selectedNodeId,
  registerRef,
  onPickNode,
}: {
  diagnostics: Diagnostic[]
  selectedNodeId: string | null
  registerRef: (nodeId: string, el: HTMLElement | null) => void
  onPickNode: (nodeId: string) => void
}) {
  return (
    <section className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
      <h2 style={{ fontSize: 'var(--sc-text-base)' }}>
        发现 {diagnostics.length} 个问题
      </h2>
      {diagnostics.map((d, i) => {
        const active = selectedNodeId === d.nodeId
        return (
          <article
            key={`${d.rule}:${d.nodeId}`}
            ref={(el) => registerRef(d.nodeId, el)}
            className="sc-card"
            style={{
              borderLeft: `3px solid ${SEVERITY_COLOR[d.severity]}`,
              // 被计划树选中时高亮
              outline: active ? '2px solid var(--sc-accent)' : 'none',
              outlineOffset: 2,
              boxShadow: active ? 'var(--sc-shadow-lg)' : undefined,
              transition: 'box-shadow 160ms, outline-color 160ms',
              cursor: 'pointer',
            }}
            onClick={() => onPickNode(d.nodeId)}
          >
            <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)', alignItems: 'flex-start' }}>
              <span
                className="sc-badge"
                style={{
                  background: 'transparent',
                  border: `1px solid ${SEVERITY_COLOR[d.severity]}`,
                  color: SEVERITY_COLOR[d.severity],
                  flexShrink: 0,
                }}
              >
                {SEVERITY_LABEL[d.severity]}
              </span>
              <strong style={{ fontSize: 'var(--sc-text-sm)' }}>
                {i + 1}. {d.title}
              </strong>
              <span
                className="sc-badge sc-badge-neutral sc-mono"
                style={{ marginLeft: 'auto', flexShrink: 0 }}
              >
                {d.nodeLabel}
              </span>
            </div>

            {/* 证据 */}
            <div
              style={{
                marginTop: 'var(--sc-space-2)',
                padding: 'var(--sc-space-2) var(--sc-space-3)',
                background: 'var(--sc-ink-100)',
                borderRadius: 'var(--sc-radius-sm)',
                fontFamily: 'var(--sc-font-mono)',
                fontSize: 'var(--sc-text-xs)',
                color: 'var(--sc-ink-500)',
                overflowX: 'auto',
              }}
            >
              证据：{d.evidence}
            </div>

            <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-3)', color: 'var(--sc-ink-700)' }}>
              为什么会慢
            </h4>
            <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginTop: 2, lineHeight: 1.7 }}>
              {renderInline(d.why)}
            </p>

            <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-3)', color: 'var(--sc-ink-700)' }}>
              怎么改
            </h4>
            <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginTop: 2, lineHeight: 1.7 }}>
              {renderInline(d.fix)}
            </p>

            <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-3)', color: 'var(--sc-ink-700)' }}>
              怎么确认改好了
            </h4>
            <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginTop: 2, lineHeight: 1.7 }}>
              {renderInline(d.verify)}
            </p>
          </article>
        )
      })}
    </section>
  )
}

/* ---------- 计划树 ---------- */

function PlanTree({
  node,
  diagnostics,
  selectedNodeId,
  onSelect,
}: {
  node: PlanNode
  diagnostics: Diagnostic[]
  selectedNodeId: string | null
  onSelect: (nodeId: string) => void
}) {
  const nodeDiagnostics = diagnostics.filter((d) => d.nodeId === node.id)
  const hasIssue = nodeDiagnostics.length > 0
  const selected = selectedNodeId === node.id
  const worst = nodeDiagnostics[0]?.severity

  const borderColor = selected
    ? 'var(--sc-accent)'
    : hasIssue
      ? SEVERITY_COLOR[worst ?? 'warning']
      : 'var(--sc-ink-200)'

  return (
    <div>
      <div
        role="button"
        tabIndex={0}
        aria-pressed={selected}
        onClick={() => onSelect(node.id)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            onSelect(node.id)
          }
        }}
        style={{
          gap: 'var(--sc-space-2)',
          padding: 'var(--sc-space-2) var(--sc-space-3)',
          background: selected ? 'var(--sc-accent-soft)' : 'var(--sc-ink-100)',
          borderRadius: 'var(--sc-radius-sm)',
          borderLeft: `3px solid ${borderColor}`,
          fontSize: 'var(--sc-text-sm)',
          cursor: 'pointer',
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          transition: 'background 160ms',
        }}
      >
        <span className="sc-mono" style={{ color: 'var(--sc-ink-400)', fontSize: 'var(--sc-text-xs)' }}>
          {node.kind === 'table' ? 'TABLE' : node.kind === 'query' ? 'QUERY' : 'OP'}
        </span>
        <strong>{node.label}</strong>

        {node.selectType && (
          <span className="sc-badge sc-badge-neutral sc-mono">{node.selectType}</span>
        )}

        {node.accessType && (
          <span className="sc-badge sc-badge-neutral">
            {node.accessType}
            {ACCESS_LABEL[node.accessType] ? ` · ${ACCESS_LABEL[node.accessType]}` : ''}
          </span>
        )}

        {node.key && <span className="sc-badge">key {node.key}</span>}
        {node.rows > 0 && (
          <span className="sc-mono sc-muted" style={{ fontSize: 'var(--sc-text-xs)' }}>
            rows={node.rows.toLocaleString()}
          </span>
        )}
        {node.usingFilesort && <span className="sc-badge sc-badge-neutral">filesort</span>}
        {node.usingTemporaryTable && <span className="sc-badge sc-badge-neutral">temporary</span>}

        {/* 有问题时给个提示，告诉用户点它会跳去哪 */}
        {hasIssue && (
          <span
            className="sc-badge"
            style={{
              background: 'transparent',
              border: `1px solid ${SEVERITY_COLOR[worst ?? 'warning']}`,
              color: SEVERITY_COLOR[worst ?? 'warning'],
              marginLeft: 'auto',
              flexShrink: 0,
            }}
          >
            {nodeDiagnostics.length} 个问题 {selected ? '· 已定位' : '↓ 点击查看'}
          </span>
        )}
      </div>

      {node.children.length > 0 && (
        <div
          style={{
            marginLeft: 14,
            paddingLeft: 14,
            borderLeft: '1px dashed var(--sc-ink-200)',
            marginTop: 'var(--sc-space-2)',
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--sc-space-2)',
          }}
        >
          {node.children.map((c) => (
            <PlanTree
              key={c.id}
              node={c}
              diagnostics={diagnostics}
              selectedNodeId={selectedNodeId}
              onSelect={onSelect}
            />
          ))}
        </div>
      )}
    </div>
  )
}

/* ---------- 节点明细表 ---------- */

function NodeTable({ plan }: { plan: PlanNode }) {
  const tables = useMemo(() => collectTables(plan), [plan])

  if (tables.length === 0) {
    return <p className="sc-muted">没有 table 节点。</p>
  }

  return (
    <div style={{ overflowX: 'auto' }}>
      <table
        style={{
          width: '100%',
          borderCollapse: 'collapse',
          fontSize: 'var(--sc-text-xs)',
          minWidth: 560,
        }}
      >
        <thead>
          <tr style={{ textAlign: 'left', color: 'var(--sc-ink-400)' }}>
            <th style={th}>表</th>
            <th style={th}>访问方式</th>
            <th style={th}>用到的索引</th>
            <th style={th}>扫描行数</th>
            <th style={th}>候选索引</th>
            <th style={th}>Extra</th>
          </tr>
        </thead>
        <tbody>
          {tables.map((t) => (
            <tr key={t.id} style={{ borderTop: 'var(--sc-border)' }}>
              <td style={td}>
                <strong>{t.tableName ?? t.label}</strong>
              </td>
              <td style={td}>
                <span className="sc-mono">{t.accessType ?? '—'}</span>
              </td>
              <td style={td}>
                <span className="sc-mono">{t.key ?? '—'}</span>
              </td>
              <td style={td} className="sc-mono">
                {t.rows.toLocaleString()}
              </td>
              <td style={td} className="sc-mono">
                {t.possibleKeys.length > 0 ? t.possibleKeys.join(', ') : '—'}
              </td>
              <td style={td} className="sc-mono">
                {t.extra.length > 0 ? t.extra.join('; ') : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

const th: React.CSSProperties = {
  padding: '6px 8px',
  fontWeight: 550,
  whiteSpace: 'nowrap',
}

const td: React.CSSProperties = {
  padding: '8px',
  verticalAlign: 'top',
  color: 'var(--sc-ink-600)',
}

// 避免未使用告警（walkPlan 在 diagnose 里已用）
void walkPlan

