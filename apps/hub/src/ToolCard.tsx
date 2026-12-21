import type { Tool } from './types'
import { STATUS_LABEL } from './types'

/* ============================================================
   ToolCard：门户的唯一卡片形态
   卡片信息刻意固定为：痛点 / 耗时 / 技术栈 / 在线状态
   原因：面试官扫一眼就能验证「快」和「真」
   ============================================================ */

interface ToolCardProps {
  tool: Tool
}

const statusDot: Record<Tool['status'], string> = {
  live: 'var(--sc-success)',
  building: 'var(--sc-warning)',
  planned: 'var(--sc-ink-300)',
  archived: 'var(--sc-ink-300)',
}

export function ToolCard({ tool }: ToolCardProps) {
  const clickable = tool.status === 'live' && Boolean(tool.url)

  // 同页跳转，不新开标签页。
  // 原因：从门户点进工具再返回，是最高频的动作；
  // 新开标签页会让用户回不到门户（尤其中老年/手机端），体验断裂。
  // 工具内部有「← 返回门户」，所以同页跳转是闭环的。
  const Wrapper = clickable ? 'a' : 'div'
  const wrapperProps = clickable ? { href: tool.url } : {}

  return (
    <Wrapper
      {...wrapperProps}
      className="sc-card"
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: 'var(--sc-space-3)',
        textDecoration: 'none',
        color: 'inherit',
        cursor: clickable ? 'pointer' : 'default',
        opacity: tool.status === 'planned' || tool.status === 'archived' ? 0.62 : 1,
      }}
    >
      <div className="sc-row-between" style={{ alignItems: 'flex-start' }}>
        <div style={{ minWidth: 0 }}>
          <h3
            style={{
              fontSize: 'var(--sc-text-lg)',
              marginBottom: 'var(--sc-space-1)',
              color: 'var(--sc-ink-900)',
            }}
          >
            {tool.name}
          </h3>
          <span className="sc-mono sc-muted" style={{ fontSize: 'var(--sc-text-xs)' }}>
            {tool.slug}
          </span>
        </div>

        <span
          className="sc-badge sc-badge-neutral"
          style={{ flexShrink: 0 }}
          title={STATUS_LABEL[tool.status]}
        >
          <span
            aria-hidden
            style={{
              width: 6,
              height: 6,
              borderRadius: '50%',
              background: statusDot[tool.status],
              display: 'inline-block',
            }}
          />
          {STATUS_LABEL[tool.status]}
        </span>
      </div>

      <p style={{ fontSize: 'var(--sc-text-sm)', color: 'var(--sc-ink-600)', flex: 1 }}>
        {tool.summary}
      </p>

      {/* 痛点 —— 这是「为什么值得做」的证据 */}
      <p
        className="sc-muted"
        style={{ fontSize: 'var(--sc-text-xs)', fontStyle: 'italic' }}
      >
        痛点：{tool.pain}
      </p>

      {/* 归档原因 —— Lab 页的核心信息：为什么停，比停了什么更重要 */}
      {tool.status === 'archived' && tool.archiveReason && (
        <p
          style={{
            fontSize: 'var(--sc-text-xs)',
            color: 'var(--sc-ink-500)',
            background: 'var(--sc-ink-100)',
            borderRadius: 'var(--sc-radius-sm)',
            padding: '6px 10px',
          }}
        >
          <strong>为什么停：</strong>
          {tool.archiveReason}
        </p>
      )}

      <div className="sc-row sc-wrap" style={{ gap: 'var(--sc-space-2)' }}>
        {tool.hours > 0 && (
          <span className="sc-badge" title="真实开发耗时（来自耗时台账）">
            {tool.hours}h 交付
          </span>
        )}
        {tool.flagship && (
          <span className="sc-badge sc-badge-success">旗舰</span>
        )}
        {tool.tags.slice(0, 2).map((tag) => (
          <span key={tag} className="sc-badge sc-badge-neutral">
            {tag}
          </span>
        ))}
      </div>

      <div
        className="sc-row sc-wrap"
        style={{
          gap: 'var(--sc-space-2)',
          paddingTop: 'var(--sc-space-2)',
          borderTop: 'var(--sc-border)',
          fontSize: 'var(--sc-text-xs)',
          color: 'var(--sc-ink-400)',
        }}
      >
        <span className="sc-mono">{tool.stack.join(' · ')}</span>
      </div>
    </Wrapper>
  )
}