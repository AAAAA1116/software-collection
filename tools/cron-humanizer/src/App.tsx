import { useCallback, useMemo, useState } from 'react'
import { ToolShell } from '@sc/ui'
import {
  cronFromChinese,
  explainCron,
  nextLastWorkdays,
  nextRuns,
  parseCronLine,
  LAST_WORKDAY_SCRIPT,
  SUPPORTED_PATTERNS,
  type CronParse,
  type CronSpec,
} from './core'

/* ============================================================
   crontab 翻译器
   人话 ↔ crontab 双向翻译 + 未来执行时间预览。
   全部本地计算，输入不离开浏览器（无后端、无登录）。
   ============================================================ */

type TimeMode = 'local' | 'utc'

const EXAMPLES_CN = ['每天 9 点', '每周一三五 8:30', '工作日 18:00', '每月 1 号和 15 号 9 点', '每 30 分钟']
const EXAMPLES_EXPR = ['0 9 * * 1-5', '*/30 * * * *', '0 0 1 * *', '30 8 * * 1,3,5 /usr/local/bin/backup.sh']

/** 本地时间格式化（页面明示当前时区，避免"预览对不上服务器"的误解） */
function fmtTime(d: Date, mode: TimeMode): string {
  if (mode === 'utc') {
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`
  }
  const pad = (n: number) => String(n).padStart(2, '0')
  const dow = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'][d.getDay()]
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${dow} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const tzName = Intl.DateTimeFormat().resolvedOptions().timeZone || '本地时区'

export function App() {
  // 当前时刻只取一次，避免每次渲染抖动（预览是"接下来"的确定性结果，但刷新按钮可更新基准）
  const [now, setNow] = useState(() => new Date())
  const [mode, setMode] = useState<TimeMode>('local')
  const refreshNow = useCallback(() => setNow(new Date()), [])

  return (
    <ToolShell
      title="crontab 翻译器"
      subtitle="人话和 crontab 互译：预览未来执行时间，写错一眼看出来。全程本地计算，输入不离开浏览器。"
      slug="cron-humanizer"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
        <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
          <span className="sc-hint" style={{ marginTop: 0 }}>
            当前时区：<strong>{tzName}</strong> · 预览基准：{fmtTime(now, mode)}
          </span>
          <button type="button" className="sc-btn sc-btn-ghost sc-btn-sm" onClick={refreshNow}>
            刷新基准时间
          </button>
          <button
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-sm"
            onClick={() => setMode((m) => (m === 'local' ? 'utc' : 'local'))}
            title="切换预览显示的时区口径；模拟始终按本地时区计算"
          >
            切换为 {mode === 'local' ? 'UTC' : '本地时间'}
          </button>
        </div>

        <div
          style={{ display: 'grid', gap: 'var(--sc-space-4)', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 420px), 1fr))' }}
        >
          <HumanToCron now={now} mode={mode} />
          <CronToHuman now={now} mode={mode} />
        </div>

        {/* 支持的句式清单（规则翻译的边界必须明示） */}
        <details className="sc-card" style={{ padding: 'var(--sc-space-3) var(--sc-space-4)' }}>
          <summary style={{ cursor: 'pointer', fontSize: 'var(--sc-text-sm)' }}>
            支持的句式清单（规则翻译，不是模型——没覆盖的会明确报错）
          </summary>
          <ul className="sc-hint" style={{ marginTop: 'var(--sc-space-2)', paddingLeft: 18 }}>
            {SUPPORTED_PATTERNS.map((p) => (
              <li key={p}>{p}</li>
            ))}
            <li>时间可写：HH:MM、H 点、H 点 M 分、H 点半，可加 上午/下午/晚上/凌晨</li>
          </ul>
        </details>
      </div>
    </ToolShell>
  )
}

/* ---------- 面板 1：人话 → cron ---------- */

function HumanToCron({ now, mode }: { now: Date; mode: TimeMode }) {
  const [text, setText] = useState('')
  const [result, setResult] = useState<ReturnType<typeof cronFromChinese> | null>(null)

  const run = useCallback((input: string) => {
    setResult(cronFromChinese(input))
  }, [])

  const parse = useMemo(() => (result?.ok ? parseCronLine(result.cron) : null), [result])
  const preview = useMemo(() => {
    if (!parse || !parse.ok) return null
    return nextRuns(parse.spec, now, 6)
  }, [parse, now])
  const lastWorkdays = useMemo(() => {
    if (!result?.ok || !result.special) return null
    return nextLastWorkdays(now, 8, result.special.kind === 'last-workday' ? 'workday' : 'day')
  }, [result, now])

  return (
    <section className="sc-card" style={{ padding: 'var(--sc-space-4)' }}>
      <h2 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-2)' }}>① 说人话 → 生成 crontab</h2>
      <label className="sc-label" htmlFor="cn-input">
        用中文描述什么时候执行
      </label>
      <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)', marginBottom: 'var(--sc-space-2)' }}>
        <input
          id="cn-input"
          className="sc-input"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run(text)
          }}
          placeholder="例如：每周一三五 8:30"
          aria-invalid={Boolean(result && !result.ok)}
          style={{ flex: 1, minWidth: 180 }}
        />
        <button type="button" className="sc-btn sc-btn-primary" onClick={() => run(text)}>
          生成
        </button>
      </div>
      <div className="sc-row sc-wrap" style={{ gap: 6 }}>
        {EXAMPLES_CN.map((ex) => (
          <button
            key={ex}
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-sm"
            onClick={() => {
              setText(ex)
              run(ex)
            }}
          >
            {ex}
          </button>
        ))}
      </div>

      {result && !result.ok && (
        <p className="sc-error-text" role="alert" style={{ marginTop: 'var(--sc-space-3)' }}>
          {result.error}：{result.hint}
        </p>
      )}

      {result?.ok && (
        <div className="sc-stack" style={{ gap: 'var(--sc-space-3)', marginTop: 'var(--sc-space-3)' }}>
          <div>
            <label className="sc-label">crontab 行</label>
            <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
              <code
                className="sc-mono"
                style={{
                  flex: 1,
                  minWidth: 160,
                  padding: '8px 10px',
                  background: 'var(--sc-ink-100)',
                  borderRadius: 'var(--sc-radius-sm)',
                  fontSize: 'var(--sc-text-sm)',
                  userSelect: 'all',
                  wordBreak: 'break-all',
                }}
              >
                {result.cron}
              </code>
              <CopyButton value={result.cron} />
            </div>
            <p className="sc-hint" style={{ marginTop: 4 }}>
              {result.desc}
            </p>
            {result.notes.map((n) => (
              <p key={n} className="sc-hint" style={{ marginTop: 2 }}>
                · {n}
              </p>
            ))}
          </div>

          {result.warnings.length > 0 && (
            <div
              role="status"
              style={{
                border: '1px solid var(--sc-warning)',
                background: 'rgba(245,158,11,0.08)',
                borderRadius: 'var(--sc-radius-sm)',
                padding: '8px 10px',
              }}
            >
              {result.warnings.map((w) => (
                <p key={w} style={{ fontSize: 'var(--sc-text-xs)', color: 'var(--sc-ink-700)' }}>
                  ⚠ {w}
                </p>
              ))}
            </div>
          )}

          {result.special && (
            <SpecialPlan result={result} lastWorkdays={lastWorkdays} now={now} mode={mode} />
          )}

          {preview && preview.runs.length > 0 && (
            <div>
              <label className="sc-label">接下来 6 次执行（{mode === 'utc' ? 'UTC' : '本地时区'}）</label>
              <ol className="sc-mono" style={{ fontSize: 'var(--sc-text-xs)', paddingLeft: 20, lineHeight: 1.9 }}>
                {preview.runs.map((r) => (
                  <li key={r.getTime()}>{fmtTime(r, mode)}</li>
                ))}
              </ol>
            </div>
          )}
          {preview?.exhausted && (
            <p className="sc-error-text" role="alert">
              {preview.note ?? '该表达式在可预见的未来没有触发时刻，请检查写法'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

function SpecialPlan({
  result,
  lastWorkdays,
  now,
  mode,
}: {
  result: Extract<ReturnType<typeof cronFromChinese>, { ok: true }>
  lastWorkdays: Date[] | null
  now: Date
  mode: TimeMode
}) {
  return (
    <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
      <label className="sc-label">脚本兜底方案（标准 cron 表达不了相对定位）</label>
      <p className="sc-hint" style={{ marginTop: 0 }}>
        下方 cron 行只是「工作区间起跑」，真正只在命中日执行靠脚本判断。
      </p>
      <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
        <code
          className="sc-mono"
          style={{
            flex: 1,
            minWidth: 160,
            padding: '8px 10px',
            background: 'var(--sc-ink-100)',
            borderRadius: 'var(--sc-radius-sm)',
            fontSize: 'var(--sc-text-sm)',
            userSelect: 'all',
          }}
        >
          {result.special!.expression}
        </code>
        <CopyButton value={result.special!.expression} />
      </div>
      <pre
        className="sc-mono"
        style={{
          margin: 0,
          padding: 10,
          background: 'var(--sc-ink-100)',
          borderRadius: 'var(--sc-radius-sm)',
          fontSize: 'var(--sc-text-xs)',
          overflowX: 'auto',
        }}
      >
        {LAST_WORKDAY_SCRIPT}
      </pre>
      <div>
        <label className="sc-label">接下来 8 个真实触发日（脚本筛完的）</label>
        <ol className="sc-mono" style={{ fontSize: 'var(--sc-text-xs)', paddingLeft: 20, lineHeight: 1.9 }}>
          {(lastWorkdays ?? []).map((d) => (
            <li key={d.getTime()}>{fmtTime(d, mode)}</li>
          ))}
        </ol>
        <p className="sc-hint" style={{ marginTop: 2 }}>
          基准时间 {fmtTime(now, mode)}；这些日子才是脚本真正执行的日子。
        </p>
      </div>
    </div>
  )
}

/* ---------- 面板 2：cron → 人话 ---------- */

function CronToHuman({ now, mode }: { now: Date; mode: TimeMode }) {
  const [expr, setExpr] = useState('')
  const [parsed, setParsed] = useState<ReturnType<typeof parseCronLine> | null>(null)

  const run = useCallback((input: string) => {
    setParsed(parseCronLine(input))
  }, [])

  const explained = useMemo(() => (parsed?.ok ? explainCron(parsed) : null), [parsed])
  const preview = useMemo(() => (parsed?.ok ? nextRuns(parsed.spec, now, 10) : null), [parsed, now])

  return (
    <section className="sc-card" style={{ padding: 'var(--sc-space-4)' }}>
      <h2 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-2)' }}>② 贴 crontab → 说人话 + 预览</h2>
      <label className="sc-label" htmlFor="expr-input">
        标准 5 字段 crontab（可带命令）
      </label>
      <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)', marginBottom: 'var(--sc-space-2)' }}>
        <input
          id="expr-input"
          className="sc-input sc-mono"
          value={expr}
          onChange={(e) => setExpr(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') run(expr)
          }}
          placeholder="0 9 * * 1-5 /usr/local/bin/backup.sh"
          aria-invalid={Boolean(parsed && !parsed.ok)}
          style={{ flex: 1, minWidth: 180 }}
        />
        <button type="button" className="sc-btn sc-btn-primary" onClick={() => run(expr)}>
          解释
        </button>
      </div>
      <div className="sc-row sc-wrap" style={{ gap: 6 }}>
        {EXAMPLES_EXPR.map((ex) => (
          <button
            key={ex}
            type="button"
            className="sc-btn sc-btn-ghost sc-btn-sm"
            onClick={() => {
              setExpr(ex)
              run(ex)
            }}
          >
            {ex.length > 22 ? `${ex.slice(0, 22)}…` : ex}
          </button>
        ))}
      </div>

      {parsed && !parsed.ok && (
        <p className="sc-error-text" role="alert" style={{ marginTop: 'var(--sc-space-3)' }}>
          {parsed.error}：{parsed.hint}
        </p>
      )}

      {parsed?.ok && explained && (
        <div className="sc-stack" style={{ gap: 'var(--sc-space-3)', marginTop: 'var(--sc-space-3)' }}>
          <ul style={{ fontSize: 'var(--sc-text-sm)', paddingLeft: 18, lineHeight: 1.8 }}>
            {explained.lines.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
          {explained.warnings.length > 0 && (
            <div
              role="status"
              style={{
                border: '1px solid var(--sc-warning)',
                background: 'rgba(245,158,11,0.08)',
                borderRadius: 'var(--sc-radius-sm)',
                padding: '8px 10px',
              }}
            >
              {explained.warnings.map((w) => (
                <p key={w} style={{ fontSize: 'var(--sc-text-xs)', color: 'var(--sc-ink-700)' }}>
                  ⚠ {w}
                </p>
              ))}
            </div>
          )}
          {preview && preview.runs.length > 0 && (
            <div>
              <label className="sc-label">接下来 10 次执行（{mode === 'utc' ? 'UTC' : '本地时区'}）</label>
              <ol className="sc-mono" style={{ fontSize: 'var(--sc-text-xs)', paddingLeft: 20, lineHeight: 1.9 }}>
                {preview.runs.map((r) => (
                  <li key={r.getTime()}>{fmtTime(r, mode)}</li>
                ))}
              </ol>
              {preview.exhausted && (
                <p className="sc-hint">8 年内只找到 {preview.runs.length} 次（表达式匹配很稀疏）</p>
              )}
            </div>
          )}
          {preview?.exhausted && preview.runs.length === 0 && (
            <p className="sc-error-text" role="alert">
              {preview.note ?? '该表达式在可预见的未来没有触发时刻，请检查写法'}
            </p>
          )}
        </div>
      )}
    </section>
  )
}

/* ---------- 复制按钮 ---------- */

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false)
  const copy = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1500)
    } catch {
      // 剪贴板被拒时退回选中：内容已 select:all，用户可手动 Ctrl+C
      setCopied(false)
    }
  }, [value])
  return (
    <button type="button" className="sc-btn sc-btn-ghost sc-btn-sm" onClick={() => void copy()}>
      {copied ? '已复制' : '复制'}
    </button>
  )
}

/** 供测试/文档引用的类型（避免未使用告警） */
export type { CronParse, CronSpec }
