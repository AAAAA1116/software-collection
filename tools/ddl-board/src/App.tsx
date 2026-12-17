import { useState, useEffect, useMemo, useCallback, useRef } from 'react'
import { ToolShell, toMessage } from '@sc/ui'
import {
  parseLine,
  sortItems,
  groupByUrgency,
  formatCountdown,
  formatDateTime,
  getUrgency,
  toCsv,
  toIcs,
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
  const inputRef = useRef<HTMLInputElement>(null)

  // 首次加载
  useEffect(() => {
    const { items: loaded, warning: w } = loadItems()
    setItems(loaded)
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
      overdue: active.filter((i) => getUrgency(i.dueAt, now) === 'overdue').length,
      today: active.filter((i) => getUrgency(i.dueAt, now) === 'today').length,
      done: items.filter((i) => i.done).length,
    }
  }, [items, now])

  /* ---------- 操作 ---------- */

  const handleAdd = useCallback(() => {
    const r = parseLine(input, Date.now())
    if (!r.ok) {
      setInputError({ error: r.error, hint: r.hint })
      return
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
    inputRef.current?.focus()
  }, [input])

  const toggleDone = useCallback((id: string) => {
    setItems((prev) =>
      prev.map((i) => (i.id === id ? { ...i, done: !i.done } : i)),
    )
  }, [])

  const removeItem = useCallback((id: string) => {
    setItems((prev) => prev.filter((i) => i.id !== id))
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

  return (
    <ToolShell
      title="DDL 汇总台"
      subtitle="把散在微信群、教务系统、学习通的截止时间收进一个视图，按紧急度排。"
      slug="ddl-board"
      sourceUrl="https://github.com/TODO/software_collection/tree/main/tools/ddl-board"
    >
      <div className="sc-stack" style={{ gap: 'var(--sc-space-5)' }}>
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
                  className="sc-btn sc-btn-sm sc-btn-danger"
                  onClick={() => {
                    if (confirm('清空所有 DDL？这个操作不能撤销。')) {
                      setItems([])
                      localStorage.removeItem(STORAGE_KEY)
                    }
                  }}
                >
                  清空
                </button>
              </div>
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
  onToggle,
  onRemove,
}: {
  item: DdlItem
  now: number
  onToggle: () => void
  onRemove: () => void
}) {
  const urgency = getUrgency(item.dueAt, now)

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
        onClick={onRemove}
        aria-label="删除"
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