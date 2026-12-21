import { useCallback, useEffect, useMemo, useState } from 'react'
import { LiveStatus } from '@sc/ui'
import type { Manifest, Tool } from './types'
import { MAX_FEATURED } from './types'
import { ToolCard } from './ToolCard'
import manifest from './tools.manifest.json'

type Filter = 'all' | 'live' | 'flagship'

const data = manifest as Manifest

/**
 * 视图路由用 hash（#/lab）而不是 History API。
 * 原因：门户挂在静态站上，/lab 这种真路径刷新即 404——
 * 要么 nginx/CF 两边都加 rewrite（双端配置漂移 = 事故面），
 * 要么 hash 零配置双端天然可用。MVP 选后者。
 */
function readView(): 'featured' | 'lab' {
  return window.location.hash.replace(/^#\/?/, '').toLowerCase() === 'lab' ? 'lab' : 'featured'
}

export function App() {
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [view, setView] = useState<'featured' | 'lab'>(readView)
  const showLab = view === 'lab'
  /** X-1：屏幕阅读器播报（筛选结果变化时） */
  const [announce, setAnnounce] = useState('')

  // 支持浏览器前进/后退切换视图
  useEffect(() => {
    const onHash = () => setView(readView())
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])

  const gotoView = useCallback((next: 'featured' | 'lab') => {
    window.location.hash = next === 'lab' ? '/lab' : '/'
    // hash 相同不触发 hashchange，兜底直接 setState
    setView(next)
  }, [])

  const { featured, lab, stats } = useMemo(() => {
    const all = data.tools.filter((t) => t.status !== 'archived')

    const featured = all
      .filter((t) => t.featured)
      .slice(0, MAX_FEATURED)

    // 未上首页的 + 已归档的，都进 /lab
    const featuredSlugs = new Set(featured.map((t) => t.slug))
    const lab = data.tools
      .filter((t) => !featuredSlugs.has(t.slug))
      .sort((a, b) => a.slug.localeCompare(b.slug))

    const liveCount = all.filter((t) => t.status === 'live').length
    const totalHours = all
      .filter((t) => t.hours > 0)
      .reduce((sum, t) => sum + t.hours, 0)

    return {
      featured,
      lab,
      stats: {
        live: liveCount,
        total: all.length,
        flagship: all.filter((t) => t.flagship).length,
        hours: Math.round(totalHours),
      },
    }
  }, [])

  const visible = useMemo(() => {
    let list: Tool[] = showLab ? lab : featured
    if (filter === 'live') list = list.filter((t) => t.status === 'live')
    if (filter === 'flagship') list = list.filter((t) => t.flagship)
    if (query.trim()) {
      const q = query.trim().toLowerCase()
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.slug.toLowerCase().includes(q) ||
          t.summary.toLowerCase().includes(q) ||
          t.tags.some((tag) => tag.toLowerCase().includes(q)),
      )
    }
    return list
  }, [featured, lab, filter, query, showLab])

  // X-1：筛选/搜索后播报当前结果数（只报数量，不泄露输入原文）
  useEffect(() => {
    if (!query.trim() && filter === 'all' && !showLab) {
      setAnnounce('')
      return
    }
    setAnnounce(`当前显示 ${visible.length} 个工具`)
  }, [visible.length, query, filter, showLab])

  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      {/* X-1：屏幕阅读器播报（视觉上不可见） */}
      <LiveStatus message={announce} />
      {/* ---------- Header ---------- */}
      <header
        style={{
          borderBottom: 'var(--sc-border)',
          position: 'sticky',
          top: 0,
          zIndex: 10,
          background: 'var(--sc-ink-50)',
          backdropFilter: 'blur(8px)',
        }}
      >
        <div className="sc-container sc-row-between" style={{ height: 'var(--sc-header-height)' }}>
          <div className="sc-row" style={{ gap: 'var(--sc-space-3)' }}>
            <strong style={{ fontSize: 'var(--sc-text-lg)' }}>软件集</strong>
            <span className="sc-badge sc-badge-neutral sc-mono">collection</span>
          </div>
          <nav className="sc-row" style={{ gap: 'var(--sc-space-2)' }}>
            <a className="sc-btn sc-btn-ghost sc-btn-sm" href="#about">
              说明
            </a>
            {/* 只在配置了真实仓库地址时才显示，避免假链接 */}
            {data.repo && (
              <a
                className="sc-btn sc-btn-ghost sc-btn-sm"
                href={data.repo}
                target="_blank"
                rel="noopener noreferrer"
              >
                源码
              </a>
            )}
          </nav>
        </div>
      </header>

      <main style={{ flex: 1 }}>
        {/* ---------- Hero ---------- */}
        <section className="sc-container" style={{ paddingBlock: 'var(--sc-space-7)' }}>
          <h1
            style={{
              fontSize: 'clamp(var(--sc-text-2xl), 5vw, var(--sc-text-3xl))',
              letterSpacing: '-0.02em',
              marginBottom: 'var(--sc-space-4)',
              maxWidth: 720,
            }}
          >
            一批我自己每天在用的工具，
            <br />
            <span style={{ color: 'var(--sc-accent)' }}>每个都能在线打开。</span>
          </h1>
          <p
            className="sc-muted"
            style={{ fontSize: 'var(--sc-text-base)', maxWidth: 620, marginBottom: 'var(--sc-space-5)' }}
          >
            不是 Demo 截图。每一张卡片后面都有一个可直接访问的线上地址、一份写清踩坑过程的
            README，和一段记录真实工时的提交时间线。
          </p>

          {/* 数据条：用事实代替形容词 */}
          <div
            className="sc-row sc-wrap"
            style={{ gap: 'var(--sc-space-5)', fontSize: 'var(--sc-text-sm)' }}
          >
            <Stat label="在线可用" value={`${stats.live}`} suffix={`/ ${stats.total}`} />
            <Stat label="旗舰项目" value={`${stats.flagship}`} />
            <Stat label="累计开发" value={`${stats.hours}`} suffix="小时" />
            <a
              href="#/lab"
              className="sc-muted"
              style={{ fontSize: 'var(--sc-text-sm)', textDecoration: 'underline', textUnderlineOffset: 3 }}
            >
              另有 {lab.filter((t) => t.status === 'archived').length} 个主动砍掉 · Lab
            </a>
          </div>
        </section>

        {/* ---------- Toolbar ---------- */}
        <section className="sc-container" style={{ paddingBottom: 'var(--sc-space-4)' }}>
          {showLab && (
            <div
              className="sc-card"
              style={{ background: 'var(--sc-ink-100)', padding: 'var(--sc-space-4)', marginBottom: 'var(--sc-space-4)' }}
            >
              <h2 style={{ fontSize: 'var(--sc-text-lg)', marginBottom: 'var(--sc-space-2)' }}>
                Lab：停掉的、没上首页的，都在这
              </h2>
              <p className="sc-muted" style={{ fontSize: 'var(--sc-text-sm)', maxWidth: 680 }}>
                首页只放最能打的。<strong style={{ color: 'var(--sc-ink-900)' }}>敢把砍掉的需求亮出来，
                比多摆五个工具更能说明我会做取舍</strong>——每张归档卡片都写了为什么停，
                未精选的在线工具照常可点可用。
              </p>
            </div>
          )}
          <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
            <button
              type="button"
              className={`sc-btn sc-btn-sm ${!showLab ? 'sc-btn-primary' : ''}`}
              onClick={() => gotoView('featured')}
              aria-pressed={!showLab}
            >
              精选 {featured.length}
            </button>
            <button
              type="button"
              className={`sc-btn sc-btn-sm ${showLab ? 'sc-btn-primary' : ''}`}
              onClick={() => gotoView('lab')}
              aria-pressed={showLab}
            >
              Lab · 归档与实验 {lab.length}
            </button>

            <div style={{ flex: 1 }} />

            <select
              className="sc-select sc-btn-sm"
              style={{ width: 'auto' }}
              value={filter}
              onChange={(e) => setFilter(e.target.value as Filter)}
              aria-label="筛选工具"
            >
              <option value="all">全部</option>
              <option value="live">仅在线可用</option>
              <option value="flagship">仅旗舰</option>
            </select>

            <input
              className="sc-input sc-btn-sm"
              style={{ width: 160 }}
              placeholder="搜索…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="搜索工具"
            />
          </div>
        </section>

        {/* ---------- Grid ---------- */}
        <section
          className="sc-container"
          style={{ paddingBottom: 'var(--sc-space-8)' }}
        >
          {visible.length === 0 ? (
            <div className="sc-empty">
              <strong>这里还空着</strong>
              <p className="sc-muted" style={{ fontSize: 'var(--sc-text-sm)' }}>
                {showLab
                  ? '还没有归档的工具 —— 这说明我还没失败过，或者还没开始。'
                  : '没有匹配的工具，换个关键词试试。'}
              </p>
            </div>
          ) : (
            <div
              style={{
                display: 'grid',
                gap: 'var(--sc-space-4)',
                gridTemplateColumns: 'repeat(auto-fill, minmax(min(100%, 320px), 1fr))',
              }}
            >
              {visible.map((tool) => (
                <ToolCard key={tool.slug} tool={tool} />
              ))}
            </div>
          )}
        </section>

        {/* ---------- About ---------- */}
        <section
          id="about"
          className="sc-container"
          style={{ paddingBottom: 'var(--sc-space-8)' }}
        >
          <div className="sc-card" style={{ background: 'var(--sc-ink-100)' }}>
            <h2 style={{ fontSize: 'var(--sc-text-xl)', marginBottom: 'var(--sc-space-3)' }}>
              这套东西是怎么做出来的
            </h2>
            <div
              style={{
                display: 'grid',
                gap: 'var(--sc-space-4)',
                gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 240px), 1fr))',
                fontSize: 'var(--sc-text-sm)',
                color: 'var(--sc-ink-600)',
              }}
            >
              <div>
                <strong style={{ color: 'var(--sc-ink-900)' }}>选题来自摩擦清单</strong>
                <p style={{ marginTop: 'var(--sc-space-1)' }}>
                  每个工具都对应一个我真实被烦过的场景，按「频次 × 痛感 × 可实现」打分后才开工。
                </p>
              </div>
              <div>
                <strong style={{ color: 'var(--sc-ink-900)' }}>AI 是引擎，判断是我的</strong>
                <p style={{ marginTop: 'var(--sc-space-1)' }}>
                  模块拆分、边界兜底、方案否决全部留痕在 <code>specs/</code> 里，可查。
                </p>
              </div>
              <div>
                <strong style={{ color: 'var(--sc-ink-900)' }}>交付即稳定</strong>
                <p style={{ marginTop: 'var(--sc-space-1)' }}>
                  统一底座、容器化部署、健康检查与日志是默认动作，不是事后补的。
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer
        style={{
          borderTop: 'var(--sc-border)',
          paddingBlock: 'var(--sc-space-5)',
          fontSize: 'var(--sc-text-xs)',
          color: 'var(--sc-ink-400)',
        }}
      >
        <div className="sc-container sc-row-between sc-wrap">
          <span>
            {data.owner} · 更新于 {data.updatedAt}
          </span>
          <span className="sc-mono">software collection</span>
        </div>
      </footer>
    </div>
  )
}

function Stat({ label, value, suffix }: { label: string; value: string; suffix?: string }) {
  return (
    <div style={{ display: 'flex', alignItems: 'baseline', gap: 6 }}>
      <strong style={{ fontSize: 'var(--sc-text-xl)', color: 'var(--sc-ink-900)' }}>{value}</strong>
      {suffix && <span className="sc-muted">{suffix}</span>}
      <span className="sc-muted">{label}</span>
    </div>
  )
}