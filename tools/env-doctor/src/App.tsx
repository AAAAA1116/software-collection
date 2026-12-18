import { useState, useMemo, useCallback, useRef } from 'react'
import { ToolShell, toMessage, LiveStatus } from '@sc/ui'
import {
  diagnose,
  parseSnapshot,
  buildSetupPlan,
  buildProjectPlan,
  toMarkdown,
  type DiagnoseResult,
  type Snapshot,
} from './core'
import { RULES, COLLECT_COMMANDS } from './rules'
import { renderInline } from './inline'

/* ============================================================
   环境体检
   - 报错诊断：贴上报错 → 为什么错 / 怎么修 / 怎么验证
   - 环境快照：贴采集结果 → 哪些版本有风险 + 复现脚本
   ============================================================ */

type Tab = 'diagnose' | 'snapshot' | 'rules'

const SEVERITY_LABEL: Record<string, string> = {
  blocking: '阻塞',
  warning: '警告',
  info: '提示',
}

const SEVERITY_COLOR: Record<string, string> = {
  blocking: 'var(--sc-danger)',
  warning: 'var(--sc-warning)',
  info: 'var(--sc-accent)',
}

export function App() {
  const [tab, setTab] = useState<Tab>('diagnose')

  return (
    <ToolShell
      title="环境体检"
      subtitle="贴上报错，告诉你为什么错、怎么修、怎么确认修好了；顺带生成重装系统时的环境复现脚本。"
      slug="env-doctor"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
        {/* 标签页 */}
        <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
          <TabButton active={tab === 'diagnose'} onClick={() => setTab('diagnose')}>
            报错诊断
          </TabButton>
          <TabButton active={tab === 'snapshot'} onClick={() => setTab('snapshot')}>
            环境快照
          </TabButton>
          <TabButton active={tab === 'rules'} onClick={() => setTab('rules')}>
            规则库 {RULES.length}
          </TabButton>
        </div>

        {tab === 'diagnose' && <DiagnosePanel />}
        {tab === 'snapshot' && <SnapshotPanel />}
        {tab === 'rules' && <RulesPanel />}
      </div>
    </ToolShell>
  )
}

/* ---------- 标签按钮 ---------- */

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className={`sc-btn sc-btn-sm ${active ? 'sc-btn-primary' : ''}`}
      onClick={onClick}
      aria-pressed={active}
    >
      {children}
    </button>
  )
}

/* ============================================================
   面板 1：报错诊断
   ============================================================ */

function DiagnosePanel() {
  const [input, setInput] = useState('')
  const [result, setResult] = useState<DiagnoseResult | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const [showSuppressed, setShowSuppressed] = useState(false)
  /** X-1：屏幕阅读器播报用的摘要 */
  const [announce, setAnnounce] = useState('')
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  const handleDiagnose = useCallback(() => {
    try {
      const text = input.trim()
      if (!text) {
        setError('先把报错贴进来')
        setResult(null)
        setAnnounce('请先粘贴报错内容')
        return
      }
      if (text.length > 50_000) {
        setError('太长了（超过 5 万字符），只贴最关键的几十行就够了')
        setResult(null)
        setAnnounce('输入过长，请只粘贴最关键的几十行')
        return
      }
      setError(null)
      const r = diagnose(text)
      setResult(r)
      // X-1：结果就绪时播报一句摘要
      if (r.matches.length === 0) {
        setAnnounce('诊断完成，没有匹配到已知规则')
      } else {
        setAnnounce(`诊断完成，命中 ${r.matches.length} 条规则，最高严重度 ${r.matches[0]!.rule.severity}`)
      }
    } catch (err) {
      setError(toMessage(err))
      setResult(null)
      setAnnounce('诊断失败：' + toMessage(err))
    }
  }, [input])

  const handleCopyReport = useCallback(async () => {
    if (!result) return
    try {
      await navigator.clipboard.writeText(toMarkdown(result))
      setError(null)
      setAnnounce('报告已复制到剪贴板')
    } catch {
      setError('复制失败，请手动选择文本复制')
      setAnnounce('复制失败，请手动选择文本复制')
    }
  }, [result])

  const shown = useMemo(() => {
    if (!result) return []
    return showAll ? result.matches : result.matches.slice(0, 3)
  }, [result, showAll])

  return (
    <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
      {/* X-1：屏幕阅读器播报（视觉上不可见） */}
      <LiveStatus message={announce} />
      <div className="sc-card">
        <label className="sc-label" htmlFor="err-input">
          把报错原文贴进来
        </label>
        <textarea
          id="err-input"
          ref={textareaRef}
          className="sc-textarea"
          style={{ minHeight: 160 }}
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (error) setError(null)
          }}
          placeholder={`例：
Error: listen EADDRINUSE: address already in use :::5173
    at Server.setupListenHandle ...`}
          aria-invalid={Boolean(error)}
        />
        {error && (
          <p className="sc-error-text" role="alert">
            {error}
          </p>
        )}

        <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
          <button type="button" className="sc-btn sc-btn-primary" onClick={handleDiagnose}>
            开始诊断
          </button>
          {input && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost"
              onClick={() => {
                setInput('')
                setResult(null)
                setError(null)
                textareaRef.current?.focus()
              }}
            >
              清空
            </button>
          )}
          {result && result.matches.length > 0 && (
            <button type="button" className="sc-btn sc-btn-ghost" onClick={handleCopyReport}>
              复制报告
            </button>
          )}
        </div>
        <p className="sc-hint">
          本地规则匹配，不上传任何内容。贴得越完整（含错误码）越准。
        </p>
      </div>

      {/* 结果 */}
      {result && result.matches.length === 0 && (
        <div className="sc-empty" role="status">
          <strong>没匹配到已知规则</strong>
          <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 460 }}>
            这条报错还不在规则库里。建议：把错误码或最关键的一行单独贴出来再试，
            或者去「规则库」标签看看现在覆盖了哪些类型。
            <br />
            <span className="sc-muted">它不会瞎猜「可能是网络问题」——那没有帮助。</span>
          </p>
        </div>
      )}

      {result && result.matches.length > 0 && (
        <>
          <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-3)', fontSize: 'var(--sc-text-sm)' }}>
            <span>
              命中 <strong style={{ color: 'var(--sc-accent)' }}>{result.matches.length}</strong> 条
            </span>
            <span className="sc-muted">
              输入 {result.input.length} 字符 / {result.input.lines} 行
            </span>
          </div>

          {shown.map((m, i) => (
            <article key={m.rule.id} className="sc-card">
              <div className="sc-row-between sc-wrap" style={{ alignItems: 'flex-start' }}>
                <div className="sc-row" style={{ gap: 'var(--sc-space-2)', minWidth: 0 }}>
                  <span
                    className="sc-badge"
                    style={{
                      background: 'transparent',
                      border: `1px solid ${SEVERITY_COLOR[m.rule.severity]}`,
                      color: SEVERITY_COLOR[m.rule.severity],
                    }}
                  >
                    {SEVERITY_LABEL[m.rule.severity]}
                  </span>
                  <h3 style={{ fontSize: 'var(--sc-text-base)' }}>
                    {i + 1}. {m.rule.title}
                  </h3>
                </div>
                <span className="sc-mono sc-muted" style={{ fontSize: 'var(--sc-text-xs)' }}>
                  {m.rule.id}
                </span>
              </div>

              {/* 命中片段 */}
              <div
                style={{
                  marginTop: 'var(--sc-space-3)',
                  padding: 'var(--sc-space-2) var(--sc-space-3)',
                  background: 'var(--sc-ink-100)',
                  borderRadius: 'var(--sc-radius-sm)',
                  fontFamily: 'var(--sc-font-mono)',
                  fontSize: 'var(--sc-text-xs)',
                  color: 'var(--sc-ink-500)',
                  overflowX: 'auto',
                }}
              >
                {m.hits.join('  |  ')}
              </div>

              {/* 根因 */}
              <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-4)', color: 'var(--sc-ink-700)' }}>
                为什么错
              </h4>
              <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginTop: 4, lineHeight: 1.7 }}>
                {renderInline(m.rule.cause)}
              </p>

              {/* 修复 */}
              <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-4)', color: 'var(--sc-ink-700)' }}>
                怎么修
              </h4>
              <ul
                style={{
                  margin: '6px 0 0',
                  paddingLeft: 20,
                  fontSize: 'var(--sc-text-sm)',
                  color: 'var(--sc-ink-600)',
                  lineHeight: 1.9,
                }}
              >
                {m.rule.fixes.map((f, idx) => (
                  <li key={idx} style={{ whiteSpace: 'pre-wrap' }}>
                    {renderInline(f)}
                  </li>
                ))}
              </ul>

              {/* 验证 */}
              {m.rule.verify && (
                <>
                  <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-4)', color: 'var(--sc-ink-700)' }}>
                    怎么确认修好了
                  </h4>
                  <p
                    style={{
                      margin: '6px 0 0',
                      padding: 'var(--sc-space-3)',
                      background: 'var(--sc-ink-100)',
                      borderRadius: 'var(--sc-radius-sm)',
                      fontSize: 'var(--sc-text-sm)',
                      color: 'var(--sc-ink-600)',
                      lineHeight: 1.7,
                    }}
                  >
                    {renderInline(m.rule.verify)}
                  </p>
                </>
              )}

              {m.rule.note && (
                <p
                  style={{
                    marginTop: 'var(--sc-space-3)',
                    fontSize: 'var(--sc-text-xs)',
                    color: 'var(--sc-ink-400)',
                    borderLeft: '2px solid var(--sc-accent)',
                    paddingLeft: 'var(--sc-space-3)',
                  }}
                >
                  判断依据：{renderInline(m.rule.note)}
                </p>
              )}

              <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
                {m.rule.tags.map((t) => (
                  <span key={t} className="sc-badge sc-badge-neutral">
                    {t}
                  </span>
                ))}
              </div>
            </article>
          ))}

          {result.matches.length > 3 && (
            <button
              type="button"
              className="sc-btn sc-btn-sm"
              onClick={() => setShowAll((v) => !v)}
            >
              {showAll ? '收起' : `展开其余 ${result.matches.length - 3} 条`}
            </button>
          )}

          {/* SUPERSEDE-1：被折叠的规则不再静默消失 */}
          {(result.suppressed ?? []).length > 0 && (
            <div className="sc-card" style={{ background: 'var(--sc-ink-100)' }}>
              <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
                <span style={{ fontSize: 'var(--sc-text-sm)' }}>
                  另有{' '}
                  <strong>{(result.suppressed ?? []).length}</strong> 条规则被更具体的规则折叠
                  （点开可看）
                </span>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  onClick={() => setShowSuppressed((v) => !v)}
                >
                  {showSuppressed ? '收起' : '展开'}
                </button>
              </div>
              {showSuppressed && (
                <div className="sc-stack" style={{ gap: 'var(--sc-space-2)', marginTop: 'var(--sc-space-3)' }}>
                  {(result.suppressed ?? []).map((m) => (
                    <div
                      key={m.rule.id}
                      style={{
                        padding: 'var(--sc-space-2) var(--sc-space-3)',
                        background: 'var(--sc-ink-50)',
                        borderRadius: 'var(--sc-radius-sm)',
                        fontSize: 'var(--sc-text-xs)',
                        color: 'var(--sc-ink-500)',
                      }}
                    >
                      <strong style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-700)' }}>
                        {m.rule.title}
                      </strong>{' '}
                      <span className="sc-mono">{m.rule.id}</span>
                      <p className="sc-hint" style={{ marginTop: 2 }}>
                        被 {(m.suppressedBy ?? []).map((x) => `「${x}」`).join('、')} 折叠 ——
                        同一段报错里更具体的规则已给出结论，这条就不重复展开了。
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </div>
  )
}

/* ============================================================
   面板 2：环境快照
   ============================================================ */

function SnapshotPanel() {
  const [input, setInput] = useState('')
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** SNAPSHOT-1：项目专属步骤的仓库地址（用户填了才展示那部分） */
  const [repoUrl, setRepoUrl] = useState('')

  const handleParse = useCallback(() => {
    const text = input.trim()
    if (!text) {
      setError('先把采集命令的输出贴进来')
      setSnapshot(null)
      return
    }
    setError(null)
    setSnapshot(parseSnapshot(text))
  }, [input])

  const plan = useMemo(() => (snapshot ? buildSetupPlan(snapshot) : null), [snapshot])
  /** 填了仓库地址才生成「项目专属」步骤（避免把本仓库流水线当通用复现） */
  const projectPlan = useMemo(
    () => (repoUrl.trim() ? buildProjectPlan(repoUrl) : null),
    [repoUrl],
  )

  const copyText = useCallback(
    async (text: string) => {
      try {
        await navigator.clipboard.writeText(text)
      } catch {
        setError('复制失败，请手动选中复制')
      }
    },
    [],
  )

  return (
    <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
      <div className="sc-card">
        <h3 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-2)' }}>
          第一步：采集你的环境
        </h3>
        <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', marginBottom: 'var(--sc-space-3)' }}>
          复制对应系统的命令，在终端执行，然后把输出整段贴到下面。
        </p>

        <div className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
          <CommandBlock
            label="Windows (PowerShell)"
            command={COLLECT_COMMANDS.windows}
            onCopy={() => copyText(COLLECT_COMMANDS.windows)}
          />
          <CommandBlock
            label="Linux / macOS"
            command={COLLECT_COMMANDS.linux}
            onCopy={() => copyText(COLLECT_COMMANDS.linux)}
          />
        </div>
      </div>

      <div className="sc-card">
        <label className="sc-label" htmlFor="snap-input">
          第二步：粘贴采集结果
        </label>
        <textarea
          id="snap-input"
          className="sc-textarea"
          style={{ minHeight: 140 }}
          value={input}
          onChange={(e) => {
            setInput(e.target.value)
            if (error) setError(null)
          }}
          placeholder={`node=v22.11.0
npm=10.9.0
pnpm=12.3.4
git=git version 2.52.0
python=Python 3.12.1`}
          aria-invalid={Boolean(error)}
        />
        {error && (
          <p className="sc-error-text" role="alert">
            {error}
          </p>
        )}
        <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
          <button type="button" className="sc-btn sc-btn-primary" onClick={handleParse}>
            分析
          </button>
          {input && (
            <button
              type="button"
              className="sc-btn sc-btn-ghost"
              onClick={() => {
                setInput('')
                setSnapshot(null)
                setError(null)
              }}
            >
              清空
            </button>
          )}
        </div>
        <p className="sc-hint">
          解析 `key=value` 行。识别不出的行会被忽略，不会报错。
        </p>
      </div>

      {snapshot && !snapshot.parsed && (
        <div className="sc-empty">
          <strong>没解析出任何字段</strong>
          <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 460 }}>
            需要形如 <code>node=v22.11.0</code> 的行。请确认贴的是采集命令的输出。
          </p>
        </div>
      )}

      {snapshot && snapshot.parsed && (
        <>
          {/* 字段表 */}
          <div className="sc-card">
            <h3 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-3)' }}>
              你的环境
            </h3>
            <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
              {snapshot.fields.map((f) => (
                <div
                  key={f.key}
                  className="sc-row-between"
                  style={{
                    padding: 'var(--sc-space-2) var(--sc-space-3)',
                    background: 'var(--sc-ink-100)',
                    borderRadius: 'var(--sc-radius-sm)',
                    fontSize: 'var(--sc-text-sm)',
                  }}
                >
                  <span className="sc-mono" style={{ color: 'var(--sc-ink-500)' }}>
                    {f.key}
                  </span>
                  <span
                    className="sc-mono"
                    style={{
                      color: f.missing ? 'var(--sc-danger)' : 'var(--sc-ink-800)',
                      fontWeight: 550,
                    }}
                  >
                    {f.value || '—'}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* 风险发现 */}
          {snapshot.findings.length > 0 && (
            <div className="sc-card" style={{ borderColor: 'var(--sc-warning)' }}>
              <h3 style={{ fontSize: 'var(--sc-text-base)', marginBottom: 'var(--sc-space-3)' }}>
                发现 {snapshot.findings.length} 个需要注意的点
              </h3>
              <div className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
                {snapshot.findings.map((f, i) => (
                  <div key={i} className="sc-row" style={{ alignItems: 'flex-start', gap: 'var(--sc-space-2)' }}>
                    <span
                      className="sc-badge"
                      style={{
                        background: 'transparent',
                        border: `1px solid ${SEVERITY_COLOR[f.severity]}`,
                        color: SEVERITY_COLOR[f.severity],
                        flexShrink: 0,
                      }}
                    >
                      {SEVERITY_LABEL[f.severity]}
                    </span>
                    <div>
                      <p style={{ fontSize: 'var(--sc-text-sm)', fontWeight: 550 }}>{f.message}</p>
                      <p className="sc-muted" style={{ fontSize: 'var(--sc-text-xs)', marginTop: 2 }}>
                        {f.suggestion}
                      </p>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* 复现脚本 */}
          {plan && (
            <div className="sc-card" style={{ background: 'var(--sc-ink-100)' }}>
              <div className="sc-row-between sc-wrap" style={{ marginBottom: 'var(--sc-space-3)' }}>
                <h3 style={{ fontSize: 'var(--sc-text-base)' }}>
                  新机器环境复现脚本
                </h3>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() => copyText(planToText(plan))}
                >
                  复制全部
                </button>
              </div>
              <p className="sc-hint" style={{ marginBottom: 'var(--sc-space-3)' }}>
                按顺序执行即可在新机器上跑起你的项目。{!snapshot.fields.some((f) => f.key === 'node' && !f.missing) ? '（检测到你没有 Node，已包含安装步骤）' : ''}
                <br />
                这是「通用环境复现」——不含任何特定仓库的构建/部署命令。
              </p>

              <div className="sc-stack" style={{ gap: 'var(--sc-space-3)' }}>
                {plan.steps.map((step, i) => (
                  <div key={i}>
                    <p style={{ fontSize: 'var(--sc-text-sm)', fontWeight: 550, marginBottom: 4 }}>
                      {i + 1}. {step.title}
                    </p>
                    <pre
                      style={{
                        margin: 0,
                        padding: 'var(--sc-space-3)',
                        background: 'var(--sc-ink-50)',
                        border: 'var(--sc-border)',
                        borderRadius: 'var(--sc-radius-sm)',
                        fontSize: 'var(--sc-text-xs)',
                        fontFamily: 'var(--sc-font-mono)',
                        whiteSpace: 'pre-wrap',
                        overflowX: 'auto',
                      }}
                    >
                      {step.commands.join('\n')}
                    </pre>
                  </div>
                ))}
              </div>

              <h4 style={{ fontSize: 'var(--sc-text-sm)', marginTop: 'var(--sc-space-4)', marginBottom: 4 }}>
                复现后验证
              </h4>
              <pre
                style={{
                  margin: 0,
                  padding: 'var(--sc-space-3)',
                  background: 'var(--sc-ink-50)',
                  border: 'var(--sc-border)',
                  borderRadius: 'var(--sc-radius-sm)',
                  fontSize: 'var(--sc-text-xs)',
                  fontFamily: 'var(--sc-font-mono)',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {plan.checks.join('\n')}
              </pre>

              {/* SNAPSHOT-1：项目专属流水线单独一段，需用户填仓库地址才出现 */}
              <div style={{ marginTop: 'var(--sc-space-5)' }}>
                <label className="sc-label" htmlFor="repo-url">
                  想顺便生成「这个仓库的构建/部署步骤」？填仓库地址（可选）
                </label>
                <input
                  id="repo-url"
                  className="sc-input"
                  value={repoUrl}
                  onChange={(e) => setRepoUrl(e.target.value)}
                  placeholder="https://github.com/you/your-repo"
                />
                {projectPlan && (
                  <>
                    <p className="sc-hint" style={{ marginTop: 4 }}>
                      下面是**本仓库专属**的构建/部署流水线（只在填了仓库地址后出现，不作为通用复现）。
                    </p>
                    <div className="sc-stack" style={{ gap: 'var(--sc-space-3)', marginTop: 'var(--sc-space-2)' }}>
                      {projectPlan.steps.map((step, i) => (
                        <div key={i}>
                          <p style={{ fontSize: 'var(--sc-text-sm)', fontWeight: 550, marginBottom: 4 }}>
                            {step.title}
                          </p>
                          <pre
                            style={{
                              margin: 0,
                              padding: 'var(--sc-space-3)',
                              background: 'var(--sc-ink-50)',
                              border: 'var(--sc-border)',
                              borderRadius: 'var(--sc-radius-sm)',
                              fontSize: 'var(--sc-text-xs)',
                              fontFamily: 'var(--sc-font-mono)',
                              whiteSpace: 'pre-wrap',
                              overflowX: 'auto',
                            }}
                          >
                            {step.commands.join('\n')}
                          </pre>
                        </div>
                      ))}
                    </div>
                    <pre
                      style={{
                        margin: 'var(--sc-space-2) 0 0',
                        padding: 'var(--sc-space-3)',
                        background: 'var(--sc-ink-50)',
                        border: 'var(--sc-border)',
                        borderRadius: 'var(--sc-radius-sm)',
                        fontSize: 'var(--sc-text-xs)',
                        fontFamily: 'var(--sc-font-mono)',
                        whiteSpace: 'pre-wrap',
                      }}
                    >
                      {projectPlan.checks.join('\n')}
                    </pre>
                    <button
                      type="button"
                      className="sc-btn sc-btn-sm"
                      style={{ marginTop: 'var(--sc-space-2)' }}
                      onClick={() => copyText(planToText(projectPlan))}
                    >
                      复制项目专属步骤
                    </button>
                  </>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  )
}

function CommandBlock({
  label,
  command,
  onCopy,
}: {
  label: string
  command: string
  onCopy: () => void
}) {
  return (
    <div>
      <div className="sc-row-between" style={{ marginBottom: 4 }}>
        <span style={{ fontSize: 'var(--sc-text-xs)', fontWeight: 550, color: 'var(--sc-ink-500)' }}>
          {label}
        </span>
        <button type="button" className="sc-btn sc-btn-ghost sc-btn-sm" onClick={onCopy}>
          复制
        </button>
      </div>
      <pre
        style={{
          margin: 0,
          padding: 'var(--sc-space-3)',
          background: 'var(--sc-ink-100)',
          borderRadius: 'var(--sc-radius-sm)',
          fontSize: 'var(--sc-text-xs)',
          fontFamily: 'var(--sc-font-mono)',
          whiteSpace: 'pre-wrap',
          wordBreak: 'break-all',
        }}
      >
        {command}
      </pre>
    </div>
  )
}

function planToText(plan: ReturnType<typeof buildSetupPlan>): string {
  const lines: string[] = ['# 新机器环境复现脚本', '']
  plan.steps.forEach((s, i) => {
    lines.push(`# ${i + 1}. ${s.title}`)
    lines.push(...s.commands)
    lines.push('')
  })
  lines.push('# 验证')
  lines.push(...plan.checks)
  return lines.join('\n')
}

/* ============================================================
   面板 3：规则库
   ============================================================ */

function RulesPanel() {
  const [query, setQuery] = useState('')

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return RULES
    // RULES-1：搜索范围必须覆盖「错误码」——搜 EADDRINUSE 要能命中。
    // 错误码长在 patterns / fixes 里，之前只搜 title/id/cause/tags → 搜不到。
    return RULES.filter(
      (r) =>
        r.title.toLowerCase().includes(q) ||
        r.id.includes(q) ||
        r.cause.toLowerCase().includes(q) ||
        r.tags.some((t) => t.toLowerCase().includes(q)) ||
        r.patterns.some((p) => p.toLowerCase().includes(q)) ||
        r.fixes.some((f) => f.toLowerCase().includes(q)) ||
        (r.verify ?? '').toLowerCase().includes(q) ||
        (r.note ?? '').toLowerCase().includes(q),
    )
  }, [query])

  return (
    <div className="sc-stack" style={{ gap: 'var(--sc-space-4)' }}>
      <div className="sc-card">
        <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
          <div>
            <strong style={{ fontSize: 'var(--sc-text-sm)' }}>
              规则库：{RULES.length} 条
            </strong>
            <p className="sc-hint" style={{ marginTop: 2 }}>
              每条都包含「根因 + 修复步骤 + 验证方式」。只给命令不解释原因的不收。
            </p>
          </div>
          <input
            className="sc-input"
            style={{ width: 200 }}
            placeholder="搜索规则…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label="搜索规则"
          />
        </div>
      </div>

      {filtered.length === 0 ? (
        <div className="sc-empty">
          <strong>没有匹配的规则</strong>
          <p style={{ fontSize: 'var(--sc-text-sm)' }}>
            换个关键词试试。
          </p>
        </div>
      ) : (
        filtered.map((r) => (
          <details key={r.id} className="sc-card" style={{ cursor: 'pointer' }}>
            <summary
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 'var(--sc-space-2)',
                listStyle: 'none',
                cursor: 'pointer',
              }}
            >
              <span
                className="sc-badge"
                style={{
                  background: 'transparent',
                  border: `1px solid ${SEVERITY_COLOR[r.severity]}`,
                  color: SEVERITY_COLOR[r.severity],
                  flexShrink: 0,
                }}
              >
                {SEVERITY_LABEL[r.severity]}
              </span>
              <strong style={{ fontSize: 'var(--sc-text-sm)' }}>{r.title}</strong>
              <span
                className="sc-mono sc-muted"
                style={{ fontSize: 'var(--sc-text-xs)', marginLeft: 'auto', flexShrink: 0 }}
              >
                {r.id}
              </span>
            </summary>

            <div style={{ marginTop: 'var(--sc-space-3)' }}>
              <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', lineHeight: 1.7 }}>
                <strong style={{ color: 'var(--sc-ink-800)' }}>根因：</strong>
                {renderInline(r.cause)}
              </p>

              <ul
                style={{
                  margin: 'var(--sc-space-2) 0 0',
                  paddingLeft: 20,
                  fontSize: 'var(--sc-text-sm)',
                  color: 'var(--sc-ink-600)',
                  lineHeight: 1.8,
                }}
              >
                {r.fixes.map((f, i) => (
                  <li key={i} style={{ whiteSpace: 'pre-wrap' }}>
                    {renderInline(f)}
                  </li>
                ))}
              </ul>

              {r.verify && (
                <p className="sc-muted" style={{ fontSize: 'var(--sc-text-xs)', marginTop: 'var(--sc-space-2)' }}>
                  <strong>验证：</strong>
                  {renderInline(r.verify)}
                </p>
              )}
            </div>
          </details>
        ))
      )}
    </div>
  )
}

