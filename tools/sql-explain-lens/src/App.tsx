import { useState, useMemo, useCallback, useRef } from 'react'
import { ToolShell, toMessage } from '@sc/ui'
import { parseExplain, collectTables, walkPlan } from './parser'
import { diagnose } from './diagnose'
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

export function App() {
  const [input, setInput] = useState('')
  const [result, setResult] = useState<ParseResult | null>(null)
  const [diagnosis, setDiagnosis] = useState<Diagnosis | null>(null)
  const [error, setError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const handleAnalyze = useCallback(() => {
    try {
      const text = input.trim()
      if (!text) {
        setError('先把 EXPLAIN 的输出贴进来')
        setResult(null)
        setDiagnosis(null)
        return
      }
      setError(null)
      const parsed = parseExplain(text)
      setResult(parsed)
      if (parsed.ok) {
        setDiagnosis(diagnose(parsed.plan))
      } else {
        setDiagnosis(null)
      }
    } catch (err) {
      setError(toMessage(err))
      setResult(null)
      setDiagnosis(null)
    }
  }, [input])

  const handleClear = useCallback(() => {
    setInput('')
    setResult(null)
    setDiagnosis(null)
    setError(null)
    textareaRef.current?.focus()
  }, [])

  const plan = result?.ok ? result.plan : null

  return (
    <ToolShell
      title="EXPLAIN 透镜"
      subtitle="粘贴 SQL 和执行计划，用图讲清楚它到底走没走索引、慢在哪一步。"
      slug="sql-explain-lens"
      sourceUrl="https://github.com/TODO/software_collection/tree/main/tools/sql-explain-lens"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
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
            <SampleButton onPick={setInput} />
          </div>
          <p className="sc-hint">
            全部在本地解析，SQL 和计划不会上传。JSON 与表格两种格式都支持。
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
            <ScoreCard diagnosis={diagnosis} meta={result!.ok ? result!.meta : undefined} />

            {/* 诊断列表 */}
            {diagnosis.diagnostics.length > 0 && (
              <DiagnosticList diagnostics={diagnosis.diagnostics} />
            )}

            {/* 计划树 */}
            <section className="sc-card">
              <h2 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-2)' }}>
                执行计划树
              </h2>
              <p className="sc-hint" style={{ marginBottom: 'var(--sc-space-4)' }}>
                每一层是一个节点。有问题的节点会用红色/橙色标出来，点击可看详情。
              </p>
              <PlanTree node={plan} diagnostics={diagnosis.diagnostics} />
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
            minWidth: 200,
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
        </div>
      )}
    </div>
  )
}

/* ---------- 评分卡 ---------- */

function ScoreCard({ diagnosis, meta }: { diagnosis: Diagnosis; meta?: { format: string; queryCost?: number; warnings: string[] } }) {
  const color =
    diagnosis.rating === 'good'
      ? 'var(--sc-success)'
      : diagnosis.rating === 'ok'
        ? 'var(--sc-warning)'
        : 'var(--sc-danger)'

  return (
    <div
      className="sc-card"
      style={{ display: 'flex', alignItems: 'center', gap: 'var(--sc-space-5)', flexWrap: 'wrap' }}
    >
      <div style={{ textAlign: 'center', minWidth: 88 }}>
        <div style={{ fontSize: '2.4rem', fontWeight: 700, color, lineHeight: 1.1 }}>
          {diagnosis.score}
        </div>
        <div style={{ fontSize: 'var(--sc-text-xs)', color: 'var(--sc-ink-400)' }}>
          健康分
        </div>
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
        </div>
        <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)' }}>
          {diagnosis.summary}
        </p>
      </div>
    </div>
  )
}

/* ---------- 诊断列表 ---------- */

function DiagnosticList({ diagnostics }: { diagnostics: Diagnostic[] }) {
  return (
    <section className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
      <h2 style={{ fontSize: 'var(--sc-text-base)' }}>
        发现 {diagnostics.length} 个问题
      </h2>
      {diagnostics.map((d, i) => (
        <article
          key={`${d.rule}:${d.nodeId}`}
          className="sc-card"
          style={{ borderLeft: `3px solid ${SEVERITY_COLOR[d.severity]}` }}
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
            {d.why}
          </p>

          <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-3)', color: 'var(--sc-ink-700)' }}>
            怎么改
          </h4>
          <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginTop: 2, lineHeight: 1.7 }}>
            {d.fix}
          </p>

          <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-3)', color: 'var(--sc-ink-700)' }}>
            怎么确认改好了
          </h4>
          <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginTop: 2, lineHeight: 1.7 }}>
            {d.verify}
          </p>
        </article>
      ))}
    </section>
  )
}

/* ---------- 计划树 ---------- */

function PlanTree({ node, diagnostics }: { node: PlanNode; diagnostics: Diagnostic[] }) {
  const hasIssue = diagnostics.some((d) => d.nodeId === node.id)

  return (
    <div>
      <div
        className="sc-row sc-wrap"
        style={{
          gap: 'var(--sc-space-2)',
          padding: 'var(--sc-space-2) var(--sc-space-3)',
          background: 'var(--sc-ink-100)',
          borderRadius: 'var(--sc-radius-sm)',
          borderLeft: hasIssue ? '3px solid var(--sc-warning)' : '3px solid var(--sc-ink-200)',
          fontSize: 'var(--sc-text-sm)',
        }}
      >
        <span className="sc-mono" style={{ color: 'var(--sc-ink-400)', fontSize: 'var(--sc-text-xs)' }}>
          {node.kind === 'table' ? 'TABLE' : node.kind === 'query' ? 'QUERY' : 'OP'}
        </span>
        <strong>{node.label}</strong>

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
            <PlanTree key={c.id} node={c} diagnostics={diagnostics} />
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
