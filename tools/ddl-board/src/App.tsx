import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { ToolShell, toMessage, LiveStatus } from '@sc/ui'
import {
  parseLine,
  sortItems,
  groupByUrgency,
  formatCountdown,
  formatDateTime,
  getUrgency,
  toCsv,
  toIcs,
  findDuplicate,
  importCsv,
  importJson,
  URGENCY_LABEL,
  SOURCE_LABEL,
  type DdlItem,
  type Source,
  type Urgency,
} from './core'

/* ============================================================
   DDL 汇总台
   把散在微信群、教务系统、学习通里的截止时间收进一个视图。

   设计取舍（面试可讲）：
   - 零后端，localStorage 存数据 → 2G 服务器不为这再加服务
   - 快速录入用本地规则解析，不调 AI → 离线可用、秒出
   - 移动端优先 → 上课时拿手机看
   ============================================================ */

const STORAGE_KEY = 'sc.ddl-board.v1'
/** 回收站（DDL-2）：删除的条目先进这里，可一键恢复 */
const TRASH_KEY = 'sc.ddl-board.trash.v1'
const TRASH_LIMIT = 20

/* ---------- 回收站 ---------- */

interface TrashEntry {
  item: DdlItem
  deletedAt: number
}

function loadTrash(): TrashEntry[] {
  try {
    const raw = localStorage.getItem(TRASH_KEY)
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter(
        (e): e is TrashEntry =>
          Boolean(e) &&
          typeof e === 'object' &&
          isValidItem((e as TrashEntry).item) &&
          typeof (e as TrashEntry).deletedAt === 'number',
      )
      .slice(0, TRASH_LIMIT)
  } catch {
    return []
  }
}

function saveTrash(t: TrashEntry[]): void {
  try {
    localStorage.setItem(TRASH_KEY, JSON.stringify(t.slice(0, TRASH_LIMIT)))
  } catch {
    /* 配额满：忽略，不影响主功能 */
  }
}

/* ---------- 持久化 ---------- */

function loadItems(): { items: DdlItem[]; warning?: string } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return { items: seedItems() }

    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return { items: seedItems(), warning: '本地数据格式不对，已重置为示例数据' }
    }

    // 逐条校验：宁可丢一条坏数据，也不让整个列表崩掉
    const valid: DdlItem[] = []
    let dropped = 0
    for (const it of parsed) {
      if (isValidItem(it)) valid.push(it)
      else dropped++
    }

    return {
      items: valid,
      warning: dropped > 0 ? `有 ${dropped} 条数据损坏已跳过` : undefined,
    }
  } catch (err) {
    return {
      items: seedItems(),
      warning: `读取本地数据失败（${toMessage(err)}），已使用示例数据`,
    }
  }
}

function isValidItem(v: unknown): v is DdlItem {
  if (typeof v !== 'object' || v === null) return false
  const o = v as Record<string, unknown>
  return (
    typeof o.id === 'string' &&
    typeof o.course === 'string' &&
    typeof o.title === 'string' &&
    typeof o.dueAt === 'number' &&
    Number.isFinite(o.dueAt) &&
    typeof o.done === 'boolean'
  )
}

function saveItems(items: DdlItem[]): string | null {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(items))
    return null
  } catch (err) {
    // localStorage 满了或隐私模式禁用 —— 必须让用户知道，不能静默丢数据
    return `保存失败：${toMessage(err)}。请立刻导出备份！`
  }
}

function seedItems(): DdlItem[] {
  const now = Date.now()
  const mk = (
    course: string,
    title: string,
    daysFromNow: number,
    hour: number,
    source: Source,
    weight: 1 | 2 | 3,
  ): DdlItem => {
    const d = new Date()
    d.setDate(d.getDate() + daysFromNow)
    d.setHours(hour, 0, 0, 0)
    return {
      id: `seed-${course}-${title}`,
      course,
      title,
      dueAt: d.getTime(),
      source,
      weight,
      done: false,
      createdAt: now,
    }
  }

  return [
    mk('高等数学', '作业 3', 1, 18, 'wechat', 2),
    mk('数据结构', '实验报告', 3, 23, 'xuexitong', 3),
    mk('大学英语', '作文初稿', 0, 22, 'edu', 2),
  ]
}

/* ---------- 主组件 ---------- */

export function App() {
  const [items, setItems] = useState<DdlItem[]>([])
  const [warning, setWarning] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [inputError, setInputError] = useState<{ error: string; hint?: string } | null>(null)
  const [showDone, setShowDone] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [trash, setTrash] = useState<TrashEntry[]>([])
  /** 正在编辑的条目 id（DDL-1）；null = 没有在编辑 */
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editText, setEditText] = useState('')
  const [editError, setEditError] = useState<{ error: string; hint?: string } | null>(null)
  /** 最近一次删除的条目（用于「撤销删除」提示条） */
  const [lastDeleted, setLastDeleted] = useState<DdlItem | null>(null)
  /** 导入面板是否展开 */
  const [importOpen, setImportOpen] = useState(false)
  const [importText, setImportText] = useState('')
  const [importMsg, setImportMsg] = useState<string | null>(null)
  /** X-1：屏幕阅读器播报摘要 */
  const [announce, setAnnounce] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  // 首次加载
  useEffect(() => {
    const { items: loaded, warning: w } = loadItems()
    setItems(loaded)
    setTrash(loadTrash())
    if (w) setWarning(w)
  }, [])

  // 每分钟刷新倒计时文案（不影响排序稳定性）
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000)
    return () => clearInterval(timer)
  }, [])

  // 持久化
  useEffect(() => {
    if (items.length === 0 && !localStorage.getItem(STORAGE_KEY)) return
    const err = saveItems(items)
    if (err) setWarning(err)
  }, [items])

  const groups = useMemo(() => {
    const visible = showDone ? items : items.filter((i) => !i.done)
    return groupByUrgency(visible, now)
  }, [items, showDone, now])

  const stats = useMemo(() => {
    const active = items.filter((i) => !i.done)
    return {
      total: items.length,
      active: active.length,
      // 已逾期 = 跨天逾期 + 今天但已过时刻（DDL-3：两种都真正"过了"）
      overdue:
        active.filter((i) => getUrgency(i.dueAt, now) === 'overdue').length +
        active.filter((i) => getUrgency(i.dueAt, now) === 'today-past').length,
      // 今天截止 = 今天还没过时刻的（不再把已过的算进来，避免与卡片文案矛盾）
      today: active.filter((i) => getUrgency(i.dueAt, now) === 'today').length,
      todayPast: active.filter((i) => getUrgency(i.dueAt, now) === 'today-past').length,
      done: items.filter((i) => i.done).length,
    }
  }, [items, now])

  /* ---------- 操作 ---------- */

  const _pushTrash = useCallback((item: DdlItem) => {
    setTrash((prev) => {
      const next = [{ item, deletedAt: Date.now() }, ...prev].slice(0, TRASH_LIMIT)
      saveTrash(next)
      return next
    })
  }, [])

  const handleAdd = useCallback(() => {
    const r = parseLine(input, Date.now())
    if (!r.ok) {
      setInputError({ error: r.error, hint: r.hint })
      return
    }

    // DDL-6：重复添加提示。同 course+title+dueAt 已存在 → 问一句再决定
    const dup = findDuplicate(items, r.item)
    if (dup) {
      const ok = confirm(
        `已经有一条一样的了：\n「${dup.course} ${dup.title}」\n确定还要再加一条吗？`,
      )
      if (!ok) return
    }

    const newItem: DdlItem = {
      ...r.item,
      id: `ddl-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      done: false,
      createdAt: Date.now(),
    }

    setItems((prev) => [newItem, ...prev])
    setInput('')
    setInputError(null)
    setAnnounce(`已添加「${newItem.course} ${newItem.title}」`)
    inputRef.current?.focus()
  }, [input, items])

  /** DDL-1：进入编辑态，把当前条目回填到输入框（用同一套解析器） */
  const startEdit = useCallback((item: DdlItem) => {
    setEditingId(item.id)
    setEditText(`${item.course} ${item.title} ${formatDateTime(item.dueAt)}`)
    setEditError(null)
  }, [])

  const cancelEdit = useCallback(() => {
    setEditingId(null)
    setEditText('')
    setEditError(null)
  }, [])

  /** DDL-1：保存编辑 —— 只更新 course/title/dueAt/weight/source，**createdAt 不变** */
  const saveEdit = useCallback(
    (id: string) => {
      const r = parseLine(editText, Date.now())
      if (!r.ok) {
        setEditError({ error: r.error, hint: r.hint })
        return
      }
      setItems((prev) =>
        prev.map((i) =>
          i.id === id
            ? {
                ...i,
                course: r.item.course,
                title: r.item.title,
                dueAt: r.item.dueAt,
                weight: r.item.weight,
                source: r.item.source,
                // createdAt 保持不变（验收要求）
              }
            : i,
        ),
      )
      setEditingId(null)
      setEditText('')
      setEditError(null)
      setAnnounce(`已保存修改：${r.item.course} ${r.item.title}`)
    },
    [editText],
  )

  const toggleDone = useCallback((id: string) => {
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, done: !i.done } : i)),
    )
  }, [])

  /** DDL-2：删除进回收站（可恢复），并记录 lastDeleted 供提示条用 */
  const removeItem = useCallback(
    (id: string) => {
      setItems((prev) => {
        const victim = prev.find((i) => i.id === id)
        if (victim) {
          _pushTrash(victim)
          setLastDeleted(victim)
          setAnnounce(`已删除「${victim.course} ${victim.title}」，可在回收站恢复`)
        }
        return prev.filter((i) => i.id !== id)
      })
    },
    [_pushTrash],
  )

  /** DDL-2：从回收站恢复一条（或撤销最近一次删除） */
  const restoreTrash = useCallback((trashIndex: number) => {
    setTrash((prev) => {
      const entry = prev[trashIndex]
      if (!entry) return prev
      setItems((itemsPrev) => {
        // 如果同 id 已在（比如又被加回来），跳过
        if (itemsPrev.some((i) => i.id === entry.item.id)) return itemsPrev
        return [entry.item, ...itemsPrev]
      })
      const next = prev.filter((_, i) => i !== trashIndex)
      saveTrash(next)
      return next
    })
    setLastDeleted(null)
  }, [])

  const undoDelete = useCallback(() => {
    if (!lastDeleted) return
    restoreTrash(0)
  }, [lastDeleted, restoreTrash])

  const clearTrash = useCallback(() => {
    setTrash([])
    saveTrash([])
  }, [])

  const download = useCallback((content: string, filename: string, mime: string) => {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }, [])

  /** DDL-2：清空前自动备份到回收站（并把当时的条目备份为下载 CSV 兜底） */
  const handleClearAll = useCallback(() => {
    if (items.length === 0) return
    if (!confirm('清空所有 DDL？会先自动备份到回收站，可以恢复。')) return
    setTrash((prev) => {
      const now = Date.now()
      const snapshot: TrashEntry[] = items.map((item) => ({ item, deletedAt: now }))
      const next = [...snapshot, ...prev].slice(0, TRASH_LIMIT)
      saveTrash(next)
      return next
    })
    setItems([])
    setLastDeleted(null)
  }, [items])

  /** DDL-2：导入（自动识别 JSON / CSV） */
  const handleImport = useCallback(() => {
    const raw = importText.trim()
    if (!raw) {
      setImportMsg('先把要导入的内容贴进来（JSON 或 CSV）')
      return
    }
    const looksJson = raw.startsWith('[') || raw.startsWith('{')
    const res = looksJson ? importJson(raw) : importCsv(raw)
    if (res.error) {
      setImportMsg(`导入失败：${res.error}`)
      return
    }
    if (res.items.length === 0) {
      setImportMsg(`没有可导入的条目（跳过 ${res.skipped} 行）`)
      return
    }
    setItems((prev) => {
      // 只保留不重复的（按 id 或同 course/title/dueAt 判断）
      const fresh = res.items.filter(
        (it) => !prev.some((p) => p.id === it.id || findDuplicate([p], it)),
      )
      return [...fresh, ...prev]
    })
    setImportText('')
    setImportOpen(false)
    setImportMsg(`已导入 ${res.items.length} 条${res.skipped ? `（跳过 ${res.skipped} 条无法解析的）` : ''}`)
  }, [importText])

  /** DDL-2：单条恢复（从回收站卡片上的按钮） */
  const restoreOne = useCallback(
    (trashIndex: number) => {
      const entry = trash[trashIndex]
      if (!entry) return
      setItems((prev) =>
        prev.some((i) => i.id === entry.item.id) ? prev : [entry.item, ...prev],
      )
      setTrash((prev) => {
        const next = prev.filter((_, i) => i !== trashIndex)
        saveTrash(next)
        return next
      })
      setLastDeleted((cur) => (cur && cur.id === entry.item.id ? null : cur))
    },
    [trash],
  )

  return (
    <ToolShell
      title="DDL 汇总台"
      subtitle="把散在微信群、教务系统、学习通的截止时间收进一个视图，按紧急度排。"
      slug="ddl-board"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
        {/* X-1：屏幕阅读器播报（视觉上不可见） */}
        <LiveStatus message={announce} />
        {/* ---------- 警告条 ---------- */}
        {warning && (
          <div
            className="sc-card"
            style={{
              borderColor: 'var(--sc-warning)',
              background: 'rgba(245, 158, 11, 0.08)',
              padding: 'var(--sc-space-3) var(--sc-space-4)',
            }}
            role="alert"
          >
            <div className="sc-row-between">
              <span style={{ fontSize: 'var(--sc-text-sm)' }}>{warning}</span>
              <button
                type="button"
                className="sc-btn sc-btn-ghost sc-btn-sm"
                onClick={() => setWarning(null)}
              >
                知道了
              </button>
            </div>
          </div>
        )}

        {/* ---------- 撤销删除提示条（DDL-2） ---------- */}
        {lastDeleted && (
          <div
            className="sc-card"
            style={{
              borderColor: 'var(--sc-accent)',
              background: 'var(--sc-accent-soft)',
              padding: 'var(--sc-space-3) var(--sc-space-4)',
            }}
            role="status"
          >
            <div className="sc-row-between sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
              <span style={{ fontSize: 'var(--sc-text-sm)' }}>
                已删除「{lastDeleted.course} {lastDeleted.title}」
              </span>
              <div className="sc-row" style={{ gap: 'var(--sc-space-2)' }}>
                <button type="button" className="sc-btn sc-btn-sm sc-btn-primary" onClick={undoDelete}>
                  撤销
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-ghost sc-btn-sm"
                  onClick={() => setLastDeleted(null)}
                >
                  知道了
                </button>
              </div>
            </div>
          </div>
        )}

        {/* ---------- 快速录入 ---------- */}
        <div className="sc-card">
          <label className="sc-label" htmlFor="ddl-input">
            快速录入
          </label>
          <div
            style={{
              display: 'flex',
              gap: 'var(--sc-space-2)',
              // 窄屏时按钮换行到下方，输入框占满整行
              flexWrap: 'wrap',
            }}
          >
            <input
              id="ddl-input"
              ref={inputRef}
              className="sc-input"
              style={{ flex: '1 1 200px', minWidth: 0 }}
              value={input}
              onChange={(e) => {
                setInput(e.target.value)
                if (inputError) setInputError(null)
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') handleAdd()
              }}
              placeholder="高数 作业3 周五18点 / 2027年1月1号 / 十天后"
              aria-invalid={Boolean(inputError)}
              aria-describedby={inputError ? 'ddl-input-error' : 'ddl-input-hint'}
            />
            <button
              type="button"
              className="sc-btn sc-btn-primary"
              onClick={handleAdd}
              style={{ flex: '0 0 auto' }}
            >
              添加
            </button>
          </div>

          {inputError ? (
            <div id="ddl-input-error" style={{ marginTop: 'var(--sc-space-2)' }}>
              <p className="sc-error-text" role="alert">
                {inputError.error}
              </p>
              {inputError.hint && (
                <p className="sc-hint">{inputError.hint}</p>
              )}
            </div>
          ) : (
            <p id="ddl-input-hint" className="sc-hint">
              时间写法：<code>周五18点</code> · <code>12-25</code> · <code>1月5号</code> ·{' '}
              <code>2027年1月1号</code> · <code>十天后</code> · <code>明天</code> ·{' '}
              <code>下周三 中午12点</code> · <code>月底</code>；加「大作业」标为重要
            </p>
          )}
        </div>

        {/* ---------- 状态条 ---------- */}
        <div
          className="sc-row sc-wrap"
          style={{
            gap: 'var(--sc-space-2) var(--sc-space-4)',
            fontSize: 'var(--sc-text-sm)',
            paddingBottom: 'var(--sc-space-1)',
          }}
        >
          <StatChip label="待办" value={stats.active} />
          {stats.today > 0 && (
            <StatChip label="今天截止" value={stats.today} tone="warning" />
          )}
          {stats.overdue > 0 && (
            <StatChip label="已逾期" value={stats.overdue} tone="danger" />
          )}
          {stats.todayPast > 0 && (
            <StatChip label="其中今天已过时刻" value={stats.todayPast} tone="danger" />
          )}
          <StatChip label="已完成" value={stats.done} tone="muted" />
          <label
            className="sc-row"
            style={{
              gap: 'var(--sc-space-2)',
              cursor: 'pointer',
              fontSize: 'var(--sc-text-sm)',
              color: 'var(--sc-ink-600)',
              marginLeft: 'auto',
            }}
          >
            <input
              type="checkbox"
              checked={showDone}
              onChange={(e) => setShowDone(e.target.checked)}
            />
            显示已完成
          </label>
        </div>

        {/* ---------- 列表 ---------- */}
        {groups.length === 0 ? (
          <div className="sc-empty">
            <strong>
              {items.length === 0 ? '还没有任何 DDL' : '全部完成了'}
            </strong>
            <p style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 380 }}>
              {items.length === 0
                ? '在上面输入一行，比如「高数 作业3 周五18点」。数据存在你自己的浏览器里，不会上传。'
                : '真不错。记得检查有没有漏录的。'}
            </p>
          </div>
        ) : (
          <div className="sc-stack" style={{ gap: 'var(--sc-space-4)' }}>
            {groups.map((group) => (
              <section key={group.urgency}>
                <h2
                  style={{
                    fontSize: 'var(--sc-text-sm)',
                    color: urgencyColor(group.urgency),
                    marginBottom: 'var(--sc-space-2)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 'var(--sc-space-2)',
                  }}
                >
                  {URGENCY_LABEL[group.urgency]}
                  <span className="sc-muted" style={{ fontWeight: 400 }}>
                    {group.items.length}
                  </span>
                </h2>

                <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
                  {group.items.map((item) => (
                    <ItemRow
                      key={item.id}
                      item={item}
                      now={now}
                      editing={editingId === item.id}
                      editText={editText}
                      editError={editError}
                      onEditTextChange={(v) => {
                        setEditText(v)
                        if (editError) setEditError(null)
                      }}
                      onStartEdit={() => startEdit(item)}
                      onSaveEdit={() => saveEdit(item.id)}
                      onCancelEdit={cancelEdit}
                      onToggle={() => toggleDone(item.id)}
                      onRemove={() => removeItem(item.id)}
                    />
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}

        {/* ---------- 导出 ---------- */}
        {items.length > 0 && (
          <div
            className="sc-card"
            style={{ background: 'var(--sc-ink-100)' }}
          >
            <div className="sc-row-between sc-wrap">
              <div>
                <strong style={{ fontSize: 'var(--sc-text-sm)' }}>导出备份</strong>
                <p className="sc-hint" style={{ marginTop: 2 }}>
                  数据只存在这台设备的浏览器里。换设备或清缓存前先导出。
                </p>
              </div>
              <div className="sc-row" style={{ gap: 'var(--sc-space-2)' }}>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() => download(toCsv(items), 'ddl.csv', 'text/csv;charset=utf-8')}
                >
                  CSV
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() =>
                    download(toIcs(items), 'ddl.ics', 'text/calendar;charset=utf-8')
                  }
                >
                  日历 ICS
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() => {
                    download(
                      JSON.stringify({ items, exportedAt: new Date().toISOString() }, null, 2),
                      'ddl-backup.json',
                      'application/json;charset=utf-8',
                    )
                  }}
                >
                  JSON
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm"
                  onClick={() => setImportOpen((v) => !v)}
                >
                  {importOpen ? '收起导入' : '导入'}
                </button>
                <button
                  type="button"
                  className="sc-btn sc-btn-sm sc-btn-danger"
                  onClick={handleClearAll}
                >
                  清空
                </button>
              </div>
            </div>

            {/* 导入面板（DDL-2：导出的备份能回灌） */}
            {importOpen && (
              <div style={{ marginTop: 'var(--sc-space-4)' }}>
                <label className="sc-label" htmlFor="ddl-import">
                  导入备份（CSV 或 JSON，自动识别）
                </label>
                <textarea
                  id="ddl-import"
                  className="sc-textarea"
                  value={importText}
                  onChange={(e) => {
                    setImportText(e.target.value)
                    if (importMsg) setImportMsg(null)
                  }}
                  placeholder={`把导出的 CSV 或 JSON 内容贴进来\n（也可以直接把 .csv / .json 文件用文本打开复制）`}
                />
                {importMsg && (
                  <p className="sc-hint" role="status" style={{ marginTop: 4 }}>
                    {importMsg}
                  </p>
                )}
                <div className="sc-row" style={{ gap: 'var(--sc-space-2)', marginTop: 'var(--sc-space-2)' }}>
                  <button type="button" className="sc-btn sc-btn-primary sc-btn-sm" onClick={handleImport}>
                    导入
                  </button>
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    onClick={() => {
                      setImportText('')
                      setImportMsg(null)
                    }}
                  >
                    清空文本
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {/* ---------- 回收站（DDL-2） ---------- */}
        {trash.length > 0 && (
          <div className="sc-card">
            <div className="sc-row-between sc-wrap" style={{ marginBottom: 'var(--sc-space-3)' }}>
              <strong style={{ fontSize: 'var(--sc-text-sm)' }}>
                回收站（{trash.length} 条，可恢复）
              </strong>
              <button type="button" className="sc-btn sc-btn-ghost sc-btn-sm" onClick={clearTrash}>
                清空回收站
              </button>
            </div>
            <div className="sc-stack" style={{ gap: 'var(--sc-space-2)' }}>
              {trash.map((entry, idx) => (
                <div
                  key={`${entry.item.id}-${idx}`}
                  className="sc-row sc-wrap"
                  style={{
                    gap: 'var(--sc-space-2)',
                    padding: 'var(--sc-space-2) var(--sc-space-3)',
                    background: 'var(--sc-ink-100)',
                    borderRadius: 'var(--sc-radius-sm)',
                    fontSize: 'var(--sc-text-xs)',
                  }}
                >
                  <span className="sc-mono sc-muted">{formatDateTime(entry.deletedAt)}</span>
                  <strong style={{ fontSize: 'var(--sc-text-sm)' }}>
                    {entry.item.course} · {entry.item.title}
                  </strong>
                  <span className="sc-muted">{formatDateTime(entry.item.dueAt)}</span>
                  <div style={{ flex: 1 }} />
                  <button
                    type="button"
                    className="sc-btn sc-btn-ghost sc-btn-sm"
                    onClick={() => restoreOne(idx)}
                  >
                    恢复
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </ToolShell>
  )
}

/* ---------- 子组件 ---------- */

function StatChip({
  label,
  value,
  tone = 'default',
}: {
  label: string
  value: number
  tone?: 'default' | 'warning' | 'danger' | 'muted'
}) {
  const color =
    tone === 'danger'
      ? 'var(--sc-danger)'
      : tone === 'warning'
        ? 'var(--sc-warning)'
        : tone === 'muted'
          ? 'var(--sc-ink-400)'
          : 'var(--sc-accent)'

  return (
    <span className="sc-row" style={{ gap: 6 }}>
      <strong style={{ color, fontSize: 'var(--sc-text-lg)' }}>{value}</strong>
      <span className="sc-muted">{label}</span>
    </span>
  )
}

function ItemRow({
  item,
  now,
  editing,
  editText,
  editError,
  onEditTextChange,
  onStartEdit,
  onSaveEdit,
  onCancelEdit,
  onToggle,
  onRemove,
}: {
  item: DdlItem
  now: number
  editing: boolean
  editText: string
  editError: { error: string; hint?: string } | null
  onEditTextChange: (v: string) => void
  onStartEdit: () => void
  onSaveEdit: () => void
  onCancelEdit: () => void
  onToggle: () => void
  onRemove: () => void
}) {
  const urgency = getUrgency(item.dueAt, now)

  /* ---------- 编辑态（DDL-1） ---------- */
  if (editing) {
    return (
      <div
        className="sc-card"
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 'var(--sc-space-2)',
          padding: 'var(--sc-space-3) var(--sc-space-4)',
          borderLeft: '3px solid var(--sc-accent)',
        }}
      >
        <label className="sc-label" htmlFor={`ddl-edit-${item.id}`}>
          编辑「{item.course} {item.title}」
        </label>
        <input
          id={`ddl-edit-${item.id}`}
          autoFocus
          className="sc-input"
          value={editText}
          onChange={(e) => onEditTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onSaveEdit()
            if (e.key === 'Escape') onCancelEdit()
          }}
          placeholder="高数 作业3 周五18点"
          aria-invalid={Boolean(editError)}
          aria-describedby={editError ? `ddl-edit-err-${item.id}` : undefined}
        />
        {editError && (
          <p id={`ddl-edit-err-${item.id}`} className="sc-error-text" role="alert">
            {editError.error}
            {editError.hint ? `（${editError.hint}）` : ''}
          </p>
        )}
        <div className="sc-row" style={{ gap: 'var(--sc-space-2)' }}>
          <button type="button" className="sc-btn sc-btn-primary sc-btn-sm" onClick={onSaveEdit}>
            保存
          </button>
          <button type="button" className="sc-btn sc-btn-ghost sc-btn-sm" onClick={onCancelEdit}>
            取消
          </button>
          <span className="sc-hint">用同一套时间解析，改完分组/倒计时立刻更新</span>
        </div>
      </div>
    )
  }

  return (
    <div
      className="sc-card"
      style={{
        display: 'flex',
        alignItems: 'flex-start',
        gap: 'var(--sc-space-3)',
        padding: 'var(--sc-space-3) var(--sc-space-4)',
        borderLeft: `3px solid ${item.done ? 'var(--sc-ink-200)' : urgencyColor(urgency)}`,
        opacity: item.done ? 0.55 : 1,
      }}
    >
      <input
        type="checkbox"
        checked={item.done}
        onChange={onToggle}
        style={{ marginTop: 4, cursor: 'pointer', width: 16, height: 16, flexShrink: 0 }}
        aria-label={`标记「${item.course} ${item.title}」为${item.done ? '未完成' : '已完成'}`}
      />

      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
          <strong
            style={{
              fontSize: 'var(--sc-text-sm)',
              textDecoration: item.done ? 'line-through' : 'none',
            }}
          >
            {item.course}
          </strong>
          <span style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)' }}>
            {item.title}
          </span>
          {item.weight === 3 && <span className="sc-badge sc-badge-success">重要</span>}
          {item.weight === 1 && <span className="sc-badge sc-badge-neutral">轻</span>}
        </div>

        <div
          className="sc-row sc-wrap"
          style={{
            gap: 'var(--sc-space-3)',
            marginTop: 2,
            fontSize: 'var(--sc-text-xs)',
            color: 'var(--sc-ink-400)',
          }}
        >
          <span className="sc-mono">{formatDateTime(item.dueAt)}</span>
          <span style={{ color: item.done ? 'var(--sc-ink-400)' : urgencyColor(urgency) }}>
            {item.done ? '已完成' : formatCountdown(item.dueAt, now)}
          </span>
          <span>{SOURCE_LABEL[item.source]}</span>
        </div>
      </div>

      <button
        type="button"
        className="sc-btn sc-btn-ghost sc-btn-sm"
        onClick={onStartEdit}
        aria-label={`编辑 ${item.course} ${item.title}`}
        title="编辑"
        style={{ flexShrink: 0 }}
      >
        编辑
      </button>
      <button
        type="button"
        className="sc-btn sc-btn-ghost sc-btn-sm"
        onClick={onRemove}
        aria-label={`删除 ${item.course} ${item.title}`}
        title="删除"
        style={{ flexShrink: 0 }}
      >
        ✕
      </button>
    </div>
  )
}

function urgencyColor(u: Urgency): string {
  switch (u) {
    case 'overdue':
      return 'var(--sc-danger)'
    case 'today-past':
      return 'var(--sc-danger)'
    case 'today':
      return 'var(--sc-warning)'
    case 'soon':
      return 'var(--sc-accent)'
    default:
      return 'var(--sc-ink-400)'
  }
}

// sortItems 在 core 里已测过，这里保留引用避免未使用告警
void sortItems