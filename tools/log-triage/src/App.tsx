import { useState, useMemo, useCallback, useRef } from 'react'
import { ToolShell, toMessage, LiveStatus } from '@sc/ui'
import {
  triage,
  toMarkdown,
  formatTs,
  formatPercent,
  type TriageResult,
  type PatternGroup,
  type Level,
} from './core'

/* ============================================================
   日志分拣
   贴进几万行日志 → 自动聚类、找出重复最多的模式、定位突增
   ============================================================ */

const LEVEL_COLOR: Record<Level, string> = {
  error: 'var(--sc-danger)',
  warn: 'var(--sc-warning)',
  info: 'var(--sc-accent)',
  debug: 'var(--sc-ink-400)',
  unknown: 'var(--sc-ink-400)',
}

const LEVEL_LABEL: Record<Level, string> = {
  error: '错误',
  warn: '警告',
  info: '信息',
  debug: '调试',
  unknown: '未知',
}

export function App() {
  const [input, setInput] = useState('')
  const [result, setResult] = useState<TriageResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [onlySpikes, setOnlySpikes] = useState(false)
  /** X-1：屏幕阅读器播报摘要 */
  const [announce, setAnnounce] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const handleTriage = useCallback((tail = false) => {
    try {
      const text = input.trim()
      if (!text) {
        setError('先把日志贴进来')
        setResult(null)
        setAnnounce('请先粘贴日志')
        return
      }
      if (text.length > 5_000_000) {
        setError('太大了（超过 500 万字符），先切一部分（比如只看最后几万行）')
        setResult(null)
        setAnnounce('输入过大，请先切分日志')
        return
      }
      setError(null)
      const r = triage(text, { tail })
      setResult(r)
      // X-1：分析完成后的摘要播报（含截断提醒）
      const truncNote = r.truncated
        ? `；注意只分析了 ${r.truncated.analysedLines} 行，另有 ${r.truncated.droppedLines} 行未参与`
        : ''
      setAnnounce(
        `分析完成：${r.parsedLines} 行，${r.groups.length} 个模式${truncNote}`,
      )
    } catch (err) {
      setError(toMessage(err))
      setResult(null)
      setAnnounce('分析失败：' + toMessage(err))
    }
  }, [input])

  const handleClear = useCallback(() => {
    setInput('')
    setResult(null)
    setError(null)
    setShowAll(false)
    setOnlySpikes(false)
    textareaRef.current?.focus()
  }, [])

  const visibleGroups = useMemo(() => {
    if (!result) return []
    const list = onlySpikes ? result.groups.filter((g) => g.spike) : result.groups
    return showAll ? list : list.slice(0, 15)
  }, [result, onlySpikes, showAll])

  const spikeCount = useMemo(
    () => (result ? result.groups.filter((g) => g.spike).length : 0),
    [result],
  )

  return (
    <ToolShell
      title="日志分拣"
      subtitle="贴进几万行服务器日志，自动聚类错误、找出重复最多的模式、定位第一次出现的时间点。"
      slug="log-triage"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
        {/* X-1：屏幕阅读器播报（视觉上不可见） */}
        <LiveStatus message={announce} />
        {/* ---------- 输入 ---------- */}
        <div className="sc-card">
          <label className="sc-label" htmlFor="log-input">
            粘贴日志
          </label>
          <textarea
            id="log-input"
            ref={textareaRef}
            className="sc-textarea"
            style={{ minHeight: 160 }}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              if (error) setError(null)
            }}
            placeholder={`2026-12-18T10:00:01 ERROR timeout after 30s
2026-12-18T10:00:02 INFO started
2026-12-18T10:00:03 ERROR timeout after 31s
...（几万行也可以，最多分析 5 万行）`}
            aria-invalid={Boolean(error)}
          />
          {error && (
            <p className="sc-error-text" role="alert">
              {error}
            </p>
          )}

          <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
            <button type="button" className="sc-btn sc-btn-primary" onClick={() => handleTriage(false)}>
              开始分拣
            </button>
            {input && (
              <button type="button" className="sc-btn sc-btn-ghost" onClick={handleClear}>
                清空
              </button>
            )}
            <SampleButton onPick={setInput} onAnalyze={() => setTimeout(() => {}, 0)} />
            {result && result.groups.length > 0 && (
              <button
                type="button"
                className="sc-btn sc-btn-ghost"
                onClick={() => {
                  navigator.clipboard?.writeText(toMarkdown(result)).catch(() => {})
                }}
              >
                复制报告
              </button>
            )}
          </div>
          <p className="sc-hint">
            纯本地分析，日志不上传。支持 ISO / nginx / 斜杠三种时间格式，无时间戳也能分析。
          </p>
        </div>

        {/* ---------- 结果 ---------- */}
        {result && result.groups.length === 0 && (
          <div className="sc-empty">
            <strong>没有可分析的内容</strong>
            <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 440 }}>
              贴进来的内容全是空行，或者长度太短。把日志贴全一点。
            </p>
          </div>
        )}

        {result && result.groups.length > 0 && (
          <>
            {/* TRUNC-1：超过上限时明确告知，并给用户切换权 */}
            {result.truncated && (
              <div
                className="sc-card"
                style={{
                  borderColor: 'var(--sc-warning)',
                  background: 'rgba(245, 158, 11, 0.08)',
                }}
                role="status"
              >
                <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
                  <div>
                    <strong style={{ color: 'var(--sc-warning)', fontSize: 'var(--sc-text-sm)' }}>
                      只分析了 {result.truncated.analysedLines.toLocaleString()} 行
                    </strong>
                    <p className="sc-hint" style={{ marginTop: 2 }}>
                      还有 {result.truncated.droppedLines.toLocaleString()} 行没有参与
                      （上限 {result.truncated.limit.toLocaleString()} 行）。
                      日志可能在被丢掉的那段里才出事。
                    </p>
                  </div>
                  <div className="sc-row" style={{ gap: 'var(--sc-space-2)', flexShrink: 0 }}>
                    <button
                      type="button"
                      className="sc-btn sc-btn-sm"
                      onClick={() => handleTriage(true)}
                    >
                      改看最后 5 万行
                    </button>
                  </div>
                </div>
              </div>
            )}

            {/* TZ-1：出现多种时区标记时给提示 */}
            {result.tzOffsets && result.tzOffsets.length >= 2 && (
              <div
                className="sc-card"
                style={{ borderColor: 'var(--sc-accent)', background: 'var(--sc-accent-soft)' }}
                role="status"
              >
                <strong style={{ fontSize: 'var(--sc-text-sm)' }}>
                  检测到 {result.tzOffsets.length} 种时区标记（{result.tzOffsets.join(' / ')}）
                </strong>
                <p className="sc-hint" style={{ marginTop: 2 }}>
                  已统一换算成绝对时间再排序/分组，所以时间范围不会被时区差拉歪；
                  但「今天/昨天」这类按本机时区的展示可能与你日志原时区相差数小时。
                </p>
              </div>
            )}

            {/* 概览 */}
            <Stats row={result} />

            {/* 突增提示 */}
            {spikeCount > 0 && (
              <div
                className="sc-card"
                style={{
                  borderColor: 'var(--sc-danger)',
                  background: 'rgba(239, 68, 68, 0.06)',
                }}
              >
                <div className="sc-row-between sc-wrap">
                  <div>
                    <strong style={{ color: 'var(--sc-danger)' }}>
                      发现 {spikeCount} 个突增模式
                    </strong>
                    <p className="sc-hint" style={{ marginTop: 2 }}>
                      这些模式在后半段的占比明显高于前半段——通常是「问题开始变多」的信号。
                    </p>
                  </div>
                  <label
                    className="sc-row"
                    style={{ gap: 'var(--sc-space-2)', cursor: 'pointer', fontSize: 'var(--sc-text-sm)', flexShrink: 0 }}
                  >
                    <input
                      type="checkbox"
                      checked={onlySpikes}
                      onChange={(e) => setOnlySpikes(e.target.checked)}
                    />
                    只看突增
                  </label>
                </div>
              </div>
            )}

            {/* 列表 */}
            <div className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
              {visibleGroups.map((g, i) => (
                <GroupCard key={g.pattern} group={g} rank={i + 1} />
              ))}
            </div>

            {!onlySpikes && result.groups.length > 15 && (
              <button
                type="button"
                className="sc-btn sc-btn-sm"
                onClick={() => setShowAll((v) => !v)}
              >
                {showAll ? '收起' : `展开其余 ${result.groups.length - 15} 个模式`}
              </button>
            )}
          </>
        )}
      </div>
    </ToolShell>
  )
}

/* ---------- 示例 ---------- */

function SampleButton({
  onPick,
  onAnalyze,
}: {
  onPick: (text: string) => void
  onAnalyze: () => void
}) {
  const [open, setOpen] = useState(false)

  const samples = useMemo(
    () => [
      {
        name: '服务超时暴增（事故日志）',
        text: buildSample1(),
      },
      {
        name: '几种常见错误混在一起',
        text: `2026-12-18T10:00:01 ERROR connect timeout to 10.0.0.5:5432 after 30s
2026-12-18T10:00:02 INFO healthcheck ok
2026-12-18T10:00:03 ERROR connect timeout to 10.0.0.6:5432 after 31s
2026-12-18T10:00:04 WARN slow query took 1200ms
2026-12-18T10:00:05 ERROR connect timeout to 10.0.0.7:5432 after 32s
2026-12-18T10:00:06 INFO healthcheck ok
2026-12-18T10:00:07 WARN slow query took 1500ms
2026-12-18T10:00:08 ERROR connect timeout to 10.0.0.8:5432 after 29s`,
      },
    ],
    [],
  )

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
            minWidth: 240,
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
                  onAnalyze()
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

/** 构造一段「后半段超时暴增」的示例日志 */
function buildSample1(): string {
  const lines: string[] = []
  for (let i = 0; i < 30; i++) {
    const t = `10:${String(Math.floor(i / 6)).padStart(2, '0')}:${String((i * 10) % 60).padStart(2, '0')}`
    if (i < 15) {
      lines.push(`2026-12-18T${t} INFO request ok took ${10 + i}ms`)
    } else {
      lines.push(`2026-12-18T${t} ERROR timeout after 30s`)
    }
  }
  return lines.join('\n')
}

/* ---------- 概览 ---------- */

function Stats({ row }: { row: TriageResult }) {
  return (
    <div className="sc-card">
      <div
        style={{
          display: 'grid',
          gap: 'var(--sc-space-3)',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 140px), 1fr))',
        }}
      >
        <StatBlock label="总行数" value={row.totalLines.toLocaleString()} />
        <StatBlock label="有效行" value={row.parsedLines.toLocaleString()} />
        <StatBlock label="模式数" value={row.groups.length.toLocaleString()} />
        <StatBlock label="带时间戳" value={row.timedLines.toLocaleString()} />
        {typeof row.recordCount === 'number' && (
          <StatBlock label="逻辑记录" value={row.recordCount.toLocaleString()} />
        )}
      </div>

      <div
        className="sc-row sc-wrap"
        style={{ gap: 'var(--sc-space-3)', marginTop: 'var(--sc-space-4)', fontSize: 'var(--sc-text-xs)' }}
      >
        <span className="sc-muted">
          时间范围：{formatTs(row.firstTs)} → {formatTs(row.lastTs)}
        </span>
        <span className="sc-muted">耗时 {row.elapsedMs} ms</span>
        {row.skippedLines > 0 && <span className="sc-muted">跳过空行 {row.skippedLines}</span>}
        {row.hasTimeOnly && <span className="sc-muted">仅时间（无日期）</span>}
      </div>

      <div
        className="sc-row sc-wrap"
        style={{ gap: 'var(--sc-space-2)', marginTop: 'var(--sc-space-3)' }}
      >
        {(['error', 'warn', 'info', 'debug', 'unknown'] as Level[]).map((lv) =>
          row.levelCounts[lv] > 0 ? (
            <span
              key={lv}
              className="sc-badge"
              style={{
                background: 'transparent',
                border: `1px solid ${LEVEL_COLOR[lv]}`,
                color: LEVEL_COLOR[lv],
              }}
            >
              {LEVEL_LABEL[lv]} {row.levelCounts[lv].toLocaleString()}
            </span>
          ) : null,
        )}
      </div>
    </div>
  )
}

function StatBlock({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 'var(--sc-text-xl)', fontWeight: 650, color: 'var(--sc-ink-900)' }}>
        {value}
      </div>
      <div style={{ fontSize: 'var(--sc-text-xs)', color: 'var(--sc-ink-400)' }}>{label}</div>
    </div>
  )
}

/* ---------- 模式卡片 ---------- */

function GroupCard({ group, rank }: { group: PatternGroup; rank: number }) {
  const [open, setOpen] = useState(false as boolean)

  return (
    <article
      className="sc-card"
      style={{
        borderLeft: `3px solid ${group.spike ? 'var(--sc-danger)' : LEVEL_COLOR[group.level]}`,
        padding: 'var(--sc-space-3) var(--sc-space-4)',
      }}
    >
      <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)', alignItems: 'flex-start' }}>
        <span className="sc-mono sc-muted" style={{ fontSize: 'var(--sc-text-xs)', flexShrink: 0 }}>
          #{rank}
        </span>

        <span
          className="sc-badge"
          style={{
            background: 'transparent',
            border: `1px solid ${LEVEL_COLOR[group.level]}`,
            color: LEVEL_COLOR[group.level],
            flexShrink: 0,
          }}
        >
          {LEVEL_LABEL[group.level]}
        </span>

        <strong style={{ fontSize: 'var(--sc-text-sm)', flexShrink: 0 }}>
          {group.count.toLocaleString()} 次
        </strong>

        {group.spike && (
          <span
            className="sc-badge"
            style={{
              background: 'transparent',
              border: '1px solid var(--sc-danger)',
              color: 'var(--sc-danger)',
              flexShrink: 0,
            }}
            title={`前半段 ${formatPercent(group.firstHalfShare)} → 后半段 ${formatPercent(group.secondHalfShare)}`}
          >
            突增 {group.changeRatio ? `${group.changeRatio.toFixed(1)}×` : '新增'}
          </span>
        )}

        <span className="sc-muted sc-mono" style={{ fontSize: 'var(--sc-text-xs)', marginLeft: 'auto', flexShrink: 0 }}>
          {formatTs(group.firstTs)}
        </span>
      </div>

      {/* 模式本身 */}
      <div
        style={{
          marginTop: 'var(--sc-space-2)',
          padding: 'var(--sc-space-2) var(--sc-space-3)',
          background: 'var(--sc-ink-100)',
          borderRadius: 'var(--sc-radius-sm)',
          fontFamily: 'var(--sc-font-mono)',
          fontSize: 'var(--sc-text-xs)',
          color: 'var(--sc-ink-600)',
          overflowX: 'auto',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-word',
        }}
      >
        {group.pattern}
      </div>

      {/* 突增解释 */}
      {group.spike && (
        <p style={{ fontSize: 'var(--sc-text-xs)', color: 'var(--sc-danger)', marginTop: 'var(--sc-space-2)' }}>
          前半段占比 {formatPercent(group.firstHalfShare)} → 后半段 {formatPercent(group.secondHalfShare)}
          {group.changeRatio ? `（${group.changeRatio.toFixed(1)} 倍）` : '（前半段没出现过）'}
        </p>
      )}

      {/* 样例 */}
      <button
        type="button"
        className="sc-btn sc-btn-ghost sc-btn-sm"
        style={{ marginTop: 'var(--sc-space-2)', paddingLeft: 0 }}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
      >
        {open ? '收起样例' : `查看样例（${group.samples.length} 条，来自第 ${group.sampleLineNos.join(', ')} 行）`}
      </button>

      {open && (
        <div className="sc-stack" style={{ gap: 'var(--sc-space-2)', marginTop: 'var(--sc-space-2)' }}>
          {group.samples.map((s, i) => (
            <div key={i}>
              <span className="sc-mono sc-muted" style={{ fontSize: 'var(--sc-text-xs)' }}>
                第 {group.sampleLineNos[i]} 行：
              </span>
              <pre
                style={{
                  margin: '2px 0 0',
                  padding: 'var(--sc-space-2)',
                  background: 'var(--sc-ink-100)',
                  borderRadius: 'var(--sc-radius-sm)',
                  fontSize: 'var(--sc-text-xs)',
                  fontFamily: 'var(--sc-font-mono)',
                  whiteSpace: 'pre-wrap',
                  wordBreak: 'break-all',
                  overflowX: 'auto',
                }}
              >
                {s}
              </pre>
            </div>
          ))}
        </div>
      )}
    </article>
  )
}
