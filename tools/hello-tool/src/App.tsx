import { useState } from 'react'
import { ToolShell, toMessage, formatDuration } from '@sc/ui'

/* ============================================================
   Hello Tool
   Stage 0 用来验证流水线的空壳：真域名、真 CI、真 /health。

   待办（开工前先写 specs/spec.md，别急着写代码）：
   - [ ] 把 core.ts 里的 run() 换成真实逻辑
   - [ ] 覆盖错误路径：空输入 / 超长输入 / 网络失败
   - [ ] 手机上试一遍
   ============================================================ */

export function App() {
  const [input, setInput] = useState('')
  const [output, setOutput] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [elapsed, setElapsed] = useState<number | null>(null)

  async function handleRun() {
    // 输入校验是规则 4 的一部分，不许省
    if (!input.trim()) {
      setError('先输入点内容')
      return
    }

    setError(null)
    setBusy(true)
    setOutput(null)
    const started = performance.now()

    try {
      const { run } = await import('./core')
      const result = await run(input)
      setOutput(result)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setElapsed(performance.now() - started)
      setBusy(false)
    }
  }

  return (
    <ToolShell
      title="Hello Tool"
      subtitle="Stage 0 用来验证流水线的空壳：真域名、真 CI、真 /health。"
      slug="hello-tool"
      sourceUrl="https://github.com/TODO/software_collection/tree/main/tools/hello-tool"
    >
      <div className="sc-stack">
        <div>
          <label className="sc-label" htmlFor="sc-input">
            输入
          </label>
          <textarea
            id="sc-input"
            className="sc-textarea"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="在这里粘贴 / 输入…"
            aria-invalid={Boolean(error)}
          />
          {error && (
            <p className="sc-error-text" role="alert">
              {error}
            </p>
          )}
        </div>

        <div className="sc-row">
          <button
            type="button"
            className="sc-btn sc-btn-primary"
            onClick={handleRun}
            disabled={busy}
          >
            {busy ? '处理中…' : '开始'}
          </button>
          {output !== null && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost"
              onClick={() => {
                setInput('')
                setOutput(null)
                setError(null)
                setElapsed(null)
              }}
            >
              清空
            </button>
          )}
          {elapsed !== null && (
            <span className="sc-muted sc-mono" style={{ fontSize: 'var(--sc-text-xs)' }}>
              耗时 {formatDuration(elapsed)}
            </span>
          )}
        </div>

        {/* 加载态 */}
        {busy && (
          <div className="sc-stack" aria-live="polite">
            <div className="sc-skeleton" style={{ height: 20, width: '60%' }} />
            <div className="sc-skeleton" style={{ height: 20, width: '85%' }} />
            <div className="sc-skeleton" style={{ height: 20, width: '40%' }} />
          </div>
        )}

        {/* 空状态 */}
        {!busy && output === null && !error && (
          <div className="sc-empty">
            <strong>还没有结果</strong>
            <p style={{ fontSize: 'var(--sc-text-sm)' }}>
              填好上面的输入，点「开始」。
            </p>
          </div>
        )}

        {/* 结果 */}
        {output !== null && !busy && (
          <div>
            <label className="sc-label">结果</label>
            <pre
              className="sc-textarea"
              style={{ whiteSpace: 'pre-wrap', margin: 0 }}
            >
              {output}
            </pre>
          </div>
        )}
      </div>
    </ToolShell>
  )
}
