import { useCallback, useMemo, useRef, useState, type DragEvent } from 'react'
import { ToolShell, toMessage } from '@sc/ui'
import {
  classifyFiles,
  docxFileName,
  mdToBlocks,
  blocksToStats,
  type Block,
  type InlineRun,
  type MdStats,
} from './core'

/* ============================================================
   批量导出
   拖入一堆 .md → 看见里面是什么 → 一键全转 Word（zip）/ 打印存 PDF
   ============================================================ */

interface MdFile {
  id: string
  name: string
  bytes: number
  source: string
  blocks: Block[]
  stats: MdStats
  exportError?: string
}

let fileSeq = 0
const nextId = () => `f-${++fileSeq}-${Date.now()}`

function fmtSize(n: number): string {
  return n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`
}

/* ---------- 预览渲染：IR → React 元素（全程无 innerHTML） ---------- */

function renderRuns(runs: InlineRun[]) {
  return runs.map((r, i) => {
    const style: React.CSSProperties = {
      fontWeight: r.bold ? 700 : undefined,
      fontStyle: r.italic ? 'italic' : undefined,
      textDecoration: r.strike ? 'line-through' : undefined,
      whiteSpace: 'pre-wrap',
    }
    let node: React.ReactNode = <span key={i} style={style}>{r.text}</span>
    if (r.code) {
      node = (
        <code key={i} style={{ background: 'rgba(132,148,168,0.16)', borderRadius: 4, padding: '0 4px', ...style }}>
          {r.text}
        </code>
      )
    }
    if (r.link) {
      node = (
        <a key={i} href={r.link} target="_blank" rel="noopener noreferrer" style={style}>
          {r.text}
        </a>
      )
    }
    return node
  })
}

function BlockView({ b }: { b: Block }) {
  switch (b.kind) {
    case 'heading': {
      const size = ['1.35rem', '1.2rem', '1.08rem', '1rem', '0.95rem', '0.9rem'][b.level - 1]
      return <p style={{ fontWeight: 700, fontSize: size, margin: '14px 0 6px' }}>{renderRuns(b.runs)}</p>
    }
    case 'para':
      return <p style={{ margin: '6px 0', whiteSpace: 'pre-wrap' }}>{renderRuns(b.runs)}</p>
    case 'code':
      return (
        <pre
          style={{
            margin: '8px 0',
            padding: 'var(--sc-space-3)',
            background: 'var(--sc-ink-100)',
            borderRadius: 'var(--sc-radius-sm)',
            fontFamily: 'var(--sc-font-mono)',
            fontSize: 'var(--sc-text-xs)',
            overflowX: 'auto',
            whiteSpace: 'pre',
          }}
        >
          {b.text}
        </pre>
      )
    case 'list':
      return (
        <div style={{ margin: '6px 0' }}>
          {b.items.map((it, i) => (
            <div key={i} style={{ paddingLeft: 12 + it.level * 16 }}>
              <span className="sc-muted">{b.ordered ? `${i + 1}.` : '•'}</span>{' '}
              {renderRuns(it.runs)}
            </div>
          ))}
        </div>
      )
    case 'quote':
      return (
        <div
          style={{
            margin: '8px 0',
            padding: '4px 12px',
            borderLeft: '3px solid var(--sc-accent)',
            background: 'var(--sc-ink-100)',
            color: 'var(--sc-ink-500)',
            whiteSpace: 'pre-wrap',
          }}
        >
          {renderRuns(b.runs)}
        </div>
      )
    case 'table':
      return (
        <div style={{ overflowX: 'auto', margin: '8px 0' }}>
          <table style={{ borderCollapse: 'collapse', fontSize: 'var(--sc-text-xs)', minWidth: 320 }}>
            <thead>
              <tr>
                {b.header.map((c, i) => (
                  <th key={i} style={{ border: 'var(--sc-border)', padding: '4px 8px', background: 'var(--sc-ink-100)', textAlign: 'left' }}>
                    {renderRuns(c)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((row, ri) => (
                <tr key={ri}>
                  {row.map((c, ci) => (
                    <td key={ci} style={{ border: 'var(--sc-border)', padding: '4px 8px' }}>
                      {renderRuns(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )
    case 'hr':
      return <hr style={{ border: 'none', borderTop: 'var(--sc-border)', margin: '12px 0' }} />
    case 'raw':
      return (
        <p className="sc-muted sc-mono" style={{ fontSize: 'var(--sc-text-xs)' }}>
          {b.text}
        </p>
      )
    default:
      return null
  }
}

/* ---------- 主组件 ---------- */

export function App() {
  const [files, setFiles] = useState<MdFile[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [reading, setReading] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  const flash = useCallback((msg: string) => setNotice(msg), [])

  const addFiles = useCallback(
    async (list: FileList | File[]) => {
      const arr = Array.from(list)
      if (arr.length === 0) return
      setError(null)
      setReading(true)
      try {
        const { accepted, rejected } = classifyFiles(arr)
        if (rejected.length > 0) {
          const label: Record<string, string> = {
            notMd: '不是 .md',
            empty: '空文件',
            tooBig: '超 5MB',
            overCount: '超出 100 个上限',
          }
          flash(
            `跳过 ${rejected.length} 个：` +
              rejected.slice(0, 3).map((r) => `${r.name}（${label[r.reason]}）`).join('、') +
              (rejected.length > 3 ? '…' : ''),
          )
        }
        const loaded: MdFile[] = []
        for (const f of accepted) {
          try {
            const source = await f.text()
            const blocks = mdToBlocks(source)
            loaded.push({ id: nextId(), name: f.name, bytes: f.size, source, blocks, stats: blocksToStats(source, blocks) })
          } catch (err) {
            setError(`${f.name} 读取失败：${toMessage(err)}`)
          }
        }
        if (loaded.length > 0) {
          setFiles((prev) => {
            // 同名覆盖（重选同一批文件是常态）
            const names = new Set(loaded.map((l) => l.name))
            return [...prev.filter((p) => !names.has(p.name)), ...loaded]
          })
          setSelectedId((cur) => cur ?? loaded[0]!.id)
          if (!rejected.length) flash(`已导入 ${loaded.length} 个文件`)
        } else if (accepted.length === 0 && rejected.length === 0) {
          setError('没有可选的文件')
        }
      } catch (err) {
        setError(toMessage(err))
      } finally {
        setReading(false)
      }
    },
    [flash],
  )

  const handleDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault()
      setDragOver(false)
      if (e.dataTransfer.files.length > 0) void addFiles(e.dataTransfer.files)
    },
    [addFiles],
  )

  const removeFile = useCallback((id: string) => {
    setFiles((prev) => {
      const next = prev.filter((f) => f.id !== id)
      setSelectedId((cur) => (cur === id ? (next[0]?.id ?? null) : cur))
      return next
    })
  }, [])

  const convertOne = useCallback(async (f: MdFile): Promise<Blob> => {
    const { blocksToDocxBlob } = await import('./docx-export')
    return blocksToDocxBlob(f.blocks, f.name.replace(/\.md$/i, ''))
  }, [])

  const downloadOne = useCallback(
    async (id: string) => {
      const f = files.find((x) => x.id === id)
      if (!f) return
      setError(null)
      try {
        const blob = await convertOne(f)
        saveBlob(blob, docxFileName(f.name))
        flash(`已导出 ${docxFileName(f.name)}`)
      } catch (err) {
        setFiles((prev) => prev.map((x) => (x.id === id ? { ...x, exportError: toMessage(err) } : x)))
        setError(`${f.name} 转换失败：${toMessage(err)}`)
      }
    },
    [files, convertOne, flash],
  )

  const exportAll = useCallback(async () => {
    if (files.length === 0) return
    setError(null)
    setExporting(true)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      const failed: string[] = []
      for (const f of files) {
        try {
          zip.file(docxFileName(f.name), await convertOne(f))
          setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...x, exportError: undefined } : x)))
        } catch (err) {
          failed.push(f.name)
          setFiles((prev) => prev.map((x) => (x.id === f.id ? { ...x, exportError: toMessage(err) } : x)))
        }
      }
      if (failed.length === files.length) {
        setError(`全部 ${failed.length} 个文件转换失败，见列表红字`)
        return
      }
      const blob = await zip.generateAsync({ type: 'blob' })
      const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
      saveBlob(blob, `md-export-${stamp}.zip`)
      flash(failed.length > 0 ? `已打包 ${files.length - failed.length} 个，${failed.length} 个失败` : `已打包 ${files.length} 个 Word 文档`)
    } catch (err) {
      setError(toMessage(err))
    } finally {
      setExporting(false)
    }
  }, [files, convertOne, flash])

  const clearAll = useCallback(() => {
    setFiles([])
    setSelectedId(null)
    setError(null)
  }, [])

  const selected = useMemo(() => files.find((f) => f.id === selectedId) ?? null, [files, selectedId])

  const totals = useMemo(
    () => ({
      bytes: files.reduce((s, f) => s + f.bytes, 0),
      lines: files.reduce((s, f) => s + f.stats.lines, 0),
      tables: files.reduce((s, f) => s + f.stats.tables, 0),
    }),
    [files],
  )

  return (
    <ToolShell
      title="批量导出"
      subtitle="拖进一堆 markdown 笔记：先看清每个文件是什么，再一键全转 Word（zip），或挑一个打印成 PDF。全程本地，笔记不上传。"
      slug="md-batch-export"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-4)' }}>
        {/* 导入区 */}
        <div
          className="sc-card"
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          style={dragOver ? { borderColor: 'var(--sc-accent)', background: 'var(--sc-accent-soft)' } : undefined}
        >
          <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-3)' }}>
            <button type="button" className="sc-btn sc-btn-primary" onClick={() => inputRef.current?.click()}>
              选择 .md 文件
            </button>
            <span className="sc-hint" style={{ marginTop: 0 }}>
              或直接拖进来。只收 .md；最多 100 个、单文件 ≤ 5MB。
            </span>
            <input
              ref={inputRef}
              type="file"
              accept=".md,text/markdown,text/x-markdown"
              multiple
              style={{ display: 'none' }}
              onChange={(e) => {
                if (e.target.files) void addFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
        </div>

        {/* 错误 / 提示 */}
        {error && (
          <div className="sc-card" style={{ borderColor: 'var(--sc-danger)', padding: 'var(--sc-space-3) var(--sc-space-4)' }} role="alert">
            <span style={{ color: 'var(--sc-danger)', fontSize: 'var(--sc-text-sm)' }}>{error}</span>
          </div>
        )}
        {notice && !error && (
          <div
            className="sc-card"
            style={{ borderColor: 'var(--sc-success)', background: 'rgba(16,185,129,0.06)', padding: 'var(--sc-space-3) var(--sc-space-4)' }}
            role="status"
          >
            <span style={{ color: 'var(--sc-success)', fontSize: 'var(--sc-text-sm)' }}>{notice}</span>
          </div>
        )}

        {files.length > 0 ? (
          <div style={{ display: 'grid', gap: 'var(--sc-space-4)', gridTemplateColumns: 'minmax(0, 340px) minmax(0, 1fr)' }}
            className="mdbe-layout"
          >
            {/* 文件列表 */}
            <section className="sc-card" style={{ padding: 'var(--sc-space-4)' }}>
              <div className="sc-row-between" style={{ marginBottom: 'var(--sc-space-3)' }}>
                <strong style={{ fontSize: 'var(--sc-text-sm)' }}>
                  {files.length} 个文件 · {fmtSize(totals.bytes)} · {totals.lines.toLocaleString()} 行 · {totals.tables} 表格
                </strong>
              </div>
              <div className="sc-stack" style={{ gap: 'var(--sc-space-2)', maxHeight: 420, overflowY: 'auto' }}>
                {files.map((f) => (
                  <div
                    key={f.id}
                    onClick={() => setSelectedId(f.id)}
                    style={{
                      padding: '8px 10px',
                      borderRadius: 'var(--sc-radius)',
                      border: f.id === selectedId ? '1px solid var(--sc-accent)' : 'var(--sc-border)',
                      background: f.id === selectedId ? 'var(--sc-accent-soft)' : 'transparent',
                      cursor: 'pointer',
                    }}
                  >
                    <div className="sc-row-between" style={{ gap: 'var(--sc-space-2)' }}>
                      <code className="sc-truncate" style={{ fontSize: 'var(--sc-text-sm)' }}>{f.name}</code>
                      <div className="sc-row" style={{ gap: 4, flexShrink: 0 }}>
                        <button
                          type="button"
                          className="sc-btn sc-btn-ghost sc-btn-sm"
                          onClick={(e) => {
                            e.stopPropagation()
                            void downloadOne(f.id)
                          }}
                        >
                          转 Word
                        </button>
                        <button
                          type="button"
                          className="sc-btn sc-btn-ghost sc-btn-sm"
                          onClick={(e) => {
                            e.stopPropagation()
                            removeFile(f.id)
                          }}
                          aria-label={`移除 ${f.name}`}
                        >
                          ✕
                        </button>
                      </div>
                    </div>
                    <p className="sc-hint" style={{ marginTop: 2 }}>
                      {fmtSize(f.bytes)} · {f.stats.lines} 行 · {f.stats.headings} 标题 · {f.stats.codeBlocks} 代码块 · {f.stats.tables} 表格
                    </p>
                    {f.exportError && (
                      <p className="sc-error-text">转换失败：{f.exportError}</p>
                    )}
                  </div>
                ))}
              </div>

              <div className="sc-row sc-wrap" style={{ marginTop: 'var(--sc-space-3)', gap: 'var(--sc-space-2)' }}>
                <button
                  type="button"
                  className="sc-btn sc-btn-primary"
                  onClick={() => void exportAll()}
                  disabled={exporting || reading}
                >
                  {exporting ? '转换中…' : `全部导出 Word（${files.length}）`}
                </button>
                <button type="button" className="sc-btn sc-btn-ghost" onClick={clearAll} disabled={exporting}>
                  清空
                </button>
              </div>
              <p className="sc-hint">
                导出 .docx 是 Word 原生格式（标题层级/表格/代码底纹都在），zip 一次下载；
                PDF 用右侧「打印」——浏览器「另存为 PDF」。文件多时首次加载导出组件稍慢。
              </p>
            </section>

            {/* 预览 */}
            <section className="sc-card" style={{ padding: 'var(--sc-space-4)', minWidth: 0 }}>
              {selected ? (
                <>
                  <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-2)', marginBottom: 'var(--sc-space-3)' }}>
                    <strong style={{ fontSize: 'var(--sc-text-sm)' }}>{selected.name}</strong>
                    <div className="sc-row" style={{ gap: 'var(--sc-space-2)' }}>
                      <button
                        type="button"
                        className="sc-btn sc-btn-ghost sc-btn-sm"
                        onClick={() => void downloadOne(selected.id)}
                      >
                        转 Word
                      </button>
                      <button type="button" className="sc-btn sc-btn-sm" onClick={() => window.print()}>
                        打印 / 存 PDF
                      </button>
                    </div>
                  </div>
                  <div id="md-print-area" style={{ maxHeight: 560, overflowY: 'auto', fontSize: 'var(--sc-text-sm)', lineHeight: 1.65 }}>
                    {selected.blocks.map((b, i) => (
                      <BlockView key={i} b={b} />
                    ))}
                    {selected.blocks.length === 0 && <p className="sc-hint">（这个文件解析出来是空的）</p>}
                  </div>
                </>
              ) : (
                <div className="sc-empty">
                  <strong>左边点一个文件看内容</strong>
                  <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 360 }}>
                    忘了这些笔记里是什么？选中即可预览，确认了再导出。
                  </p>
                </div>
              )}
            </section>
          </div>
        ) : (
          reading ? (
            <div className="sc-stack" aria-live="polite">
              <div className="sc-skeleton" style={{ height: 20, width: '60%' }} />
              <div className="sc-skeleton" style={{ height: 20, width: '85%' }} />
            </div>
          ) : (
            <div className="sc-empty">
              <strong>还没有文件</strong>
              <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 420 }}>
                把 .md 笔记拖进来。混在里面的快捷方式、空文件、超大文件会被明确跳过（不是静默丢）。
              </p>
            </div>
          )
        )}
      </div>

      {/* 打印样式：只让预览区可见 */}
      <style>{`
        @media print {
          body * { visibility: hidden !important; }
          #md-print-area, #md-print-area * { visibility: visible !important; }
          #md-print-area { position: absolute !important; left: 0; top: 0; width: 100%; max-height: none !important; overflow: visible !important; }
        }
        @media (max-width: 860px) {
          .mdbe-layout { grid-template-columns: minmax(0, 1fr) !important; }
        }
      `}</style>
    </ToolShell>
  )
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
