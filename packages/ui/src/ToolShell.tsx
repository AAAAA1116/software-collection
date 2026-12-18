import type { ReactNode } from 'react'

/* ============================================================
   ToolShell：每个工具的统一外壳
   保证「统一感」不是靠自觉，而是靠这个组件强制
 
   用法：
   <ToolShell title="..." subtitle="..." slug="xxx" sourceUrl="...">
     ...工具本体...
   </ToolShell>
   ============================================================ */

interface ToolShellProps {
  /** 工具名 */
  title: string
  /** 一句话说明这个工具解决什么 */
  subtitle?: string
  /** 工具 slug，用于「← 返回门户」链接 */
  slug?: string
  /** 源码地址（面试官会点） */
  sourceUrl?: string
  /** 工具本体 */
  children: ReactNode
  /** 侧栏/底部额外内容 */
  aside?: ReactNode
}

export function ToolShell({
  title,
  subtitle,
  slug,
  sourceUrl,
  children,
  aside,
}: ToolShellProps) {
  return (
    <div style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column' }}>
      <header
        style={{
          position: 'sticky',
          top: 0,
          zIndex: 10,
          height: 'var(--sc-header-height)',
          display: 'flex',
          alignItems: 'center',
          borderBottom: 'var(--sc-border)',
          background: 'var(--sc-ink-50)',
          backdropFilter: 'blur(8px)',
        }}
      >
        <div className="sc-container sc-row-between" style={{ width: '100%' }}>
          <div className="sc-row" style={{ gap: 'var(--sc-space-3)', minWidth: 0 }}>
            <a
              href="/"
              className="sc-btn sc-btn-ghost sc-btn-sm"
              title="返回软件集门户"
              aria-label="返回门户"
            >
              ←
            </a>
            {/* 工具标题用 <h1>：之前是 <strong>，整页没有一级标题，
                对无障碍/SEO 是扣分项（用户反馈）*/}
            <h1
              className="sc-truncate"
              style={{ fontSize: 'var(--sc-text-base)', margin: 0, fontWeight: 650 }}
            >
              {title}
            </h1>
            {slug && (
              <span className="sc-badge sc-badge-neutral sc-mono sc-truncate">
                {slug}
              </span>
            )}
          </div>

          <div className="sc-row" style={{ gap: 'var(--sc-space-2)' }}>
            {sourceUrl && (
              <a
                href={sourceUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="sc-btn sc-btn-ghost sc-btn-sm"
              >
                源码
              </a>
            )}
          </div>
        </div>
      </header>

      <main className="sc-container" style={{ flex: 1, paddingBlock: 'var(--sc-space-5)' }}>
        {subtitle && (
          <p className="sc-muted" style={{ marginBottom: 'var(--sc-space-5)', fontSize: 'var(--sc-text-sm)' }}>
            {subtitle}
          </p>
        )}
        <div
          style={{
            display: 'grid',
            gap: 'var(--sc-space-5)',
            gridTemplateColumns: aside ? 'minmax(0, 1fr)' : 'minmax(0, 1fr)',
          }}
        >
          {children}
          {aside}
        </div>
      </main>

      <footer
        style={{
          borderTop: 'var(--sc-border)',
          paddingBlock: 'var(--sc-space-4)',
          fontSize: 'var(--sc-text-xs)',
          color: 'var(--sc-ink-400)',
        }}
      >
        <div className="sc-container sc-row-between sc-wrap">
          <span>软件集 · AI 时代的产品实验室</span>
          <a href="/">查看全部工具</a>
        </div>
      </footer>
    </div>
  )
}