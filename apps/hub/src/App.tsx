import { useCallback, useEffect, useMemo, useState } from 'react'
import { LiveStatus } from '@sc/ui'
import type { Manifest, Tool } from './types'
import { MAX_FEATURED } from './types'
import { ToolCard } from './ToolCard'
import manifest from './tools.manifest.json'
import './portal.css'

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

  const archivedCount = lab.filter((t) => t.status === 'archived').length

  return (
    <div className="portal">
      {/* X-1：屏幕阅读器播报（视觉上不可见） */}
      <LiveStatus message={announce} />

      {/* ---------- Header（nav-bar：64px，白底 hairline） ---------- */}
      <header className="portal-header">
        <div className="sc-container portal-header-inner">
          <a className="portal-brand" href="#/">
            <span className="portal-mark" aria-hidden>
              <i />
              <i />
              <i />
            </span>
            <strong className="portal-brand-name">软件集</strong>
            <span className="portal-brand-tag">collection</span>
          </a>
          <nav className="portal-nav">
            <a className="portal-navlink" href="#about">
              说明
            </a>
            <a className="portal-navlink" href="#/lab">
              Lab
            </a>
            {/* 只在配置了真实仓库地址时才显示，避免假链接 */}
            {data.repo && (
              <a
                className="portal-navlink"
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
        {/* ---------- Hero（mesh 渐变大气背板 + 负字距大标题） ---------- */}
        <section className="portal-hero">
          <div className="portal-mesh" aria-hidden />
          <div className="sc-container portal-hero-inner">
            <p className="portal-eyebrow">
              PERSONAL SOFTWARE COLLECTION · 2026
            </p>
            <h1 className="portal-title">
              一批我自己每天在用的工具，
              <br />
              每个都能在线打开。
            </h1>
            <p className="portal-sub">
              不是 Demo 截图。每一张卡片后面都有一个可直接访问的线上地址、一份写清踩坑过程的
              README，和一段记录真实工时的提交时间线。
            </p>

            <div className="portal-cta-row">
              <a className="portal-cta portal-cta-primary" href="#tools">
                看全部 {stats.total} 个工具
              </a>
              <a className="portal-cta portal-cta-secondary" href="#/lab">
                我砍掉的 {archivedCount} 个 →
              </a>
            </div>

            {/* 数据条：用事实代替形容词 */}
            <div className="portal-stats">
              <div className="portal-stat">
                <span className="portal-stat-value">
                  {stats.live}
                  <span className="portal-stat-suffix">/ {stats.total}</span>
                </span>
                <span className="portal-stat-label">在线可用</span>
              </div>
              <div className="portal-stat">
                <span className="portal-stat-value">{stats.flagship}</span>
                <span className="portal-stat-label">旗舰项目</span>
              </div>
              <div className="portal-stat">
                <span className="portal-stat-value">
                  {stats.hours}
                  <span className="portal-stat-suffix">小时</span>
                </span>
                <span className="portal-stat-label">累计开发</span>
              </div>
              <a className="portal-stat portal-stat-link" href="#/lab">
                <span className="portal-stat-value">另有 {archivedCount} 个主动砍掉 · Lab</span>
                <span className="portal-stat-label">每个都写了为什么停</span>
              </a>
            </div>
          </div>
        </section>

        {/* ---------- Toolbar ---------- */}
        <section id="tools" className="portal-section">
          <div className="sc-container">
            {showLab && (
              <div className="portal-note">
                <h2>Lab：停掉的、没上首页的，都在这</h2>
                <p>
                  首页只放最能打的。
                  <strong>敢把砍掉的需求亮出来，比多摆五个工具更能说明我会做取舍</strong>
                  ——每张归档卡片都写了为什么停，未精选的在线工具照常可点可用。
                </p>
              </div>
            )}
            <div className="portal-toolbar">
              <div className="portal-tabs">
                <button
                  type="button"
                  className="portal-tab"
                  onClick={() => gotoView('featured')}
                  aria-pressed={!showLab}
                >
                  精选 {featured.length}
                </button>
                <button
                  type="button"
                  className="portal-tab"
                  onClick={() => gotoView('lab')}
                  aria-pressed={showLab}
                >
                  Lab · 归档与实验 {lab.length}
                </button>
              </div>

              <div className="portal-spacer" />

              <select
                className="portal-field"
                value={filter}
                onChange={(e) => setFilter(e.target.value as Filter)}
                aria-label="筛选工具"
              >
                <option value="all">全部</option>
                <option value="live">仅在线可用</option>
                <option value="flagship">仅旗舰</option>
              </select>

              <input
                className="portal-field"
                type="search"
                style={{ width: 180 }}
                placeholder="搜索…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="搜索工具"
              />
            </div>
          </div>
        </section>

        {/* ---------- Grid ---------- */}
        <section className="portal-section">
          <div className="sc-container">
            {visible.length === 0 ? (
              <div className="sc-empty">
                <strong>这里还空着</strong>
                <p style={{ fontSize: 'var(--sc-text-sm)' }}>
                  {showLab
                    ? '还没有归档的工具 —— 这说明我还没失败过，或者还没开始。'
                    : '没有匹配的工具，换个关键词试试。'}
                </p>
              </div>
            ) : (
              <div className="portal-grid">
                {visible.map((tool) => (
                  <ToolCard key={tool.slug} tool={tool} />
                ))}
              </div>
            )}
          </div>
        </section>

        {/* ---------- About（墨黑反色带：深色带就是层次） ---------- */}
        <section id="about" className="portal-band-dark">
          <div className="sc-container">
            <p className="portal-eyebrow">HOW IT WAS BUILT</p>
            <h2 className="portal-band-title">这套东西是怎么做出来的</h2>
            <div className="portal-band-grid">
              <div className="portal-band-item">
                <strong>选题来自摩擦清单</strong>
                <p>
                  每个工具都对应一个我真实被烦过的场景，按「频次 × 痛感 × 可实现」打分后才开工。
                  没被烦到的候选，宁可砍掉也不做。
                </p>
              </div>
              <div className="portal-band-item">
                <strong>AI 是引擎，判断是我的</strong>
                <p>
                  模块拆分、边界兜底、方案否决全部留痕在 <code>specs/</code> 里，可查。
                  每个工具至少 6 条方案否决记录。
                </p>
              </div>
              <div className="portal-band-item">
                <strong>交付即稳定</strong>
                <p>
                  统一底座、自动巡检、健康检查与日志是默认动作，不是事后补的；
                  站点自己监控自己（site-pulse）。
                </p>
              </div>
            </div>
          </div>
        </section>
      </main>

      <footer className="portal-footer">
        <div className="sc-container portal-footer-inner">
          <span>
            {data.owner} · 更新于 {data.updatedAt}
          </span>
          <span>software collection</span>
        </div>
      </footer>
    </div>
  )
}
