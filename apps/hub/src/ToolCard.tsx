import type { Tool } from './types'
import { STATUS_LABEL } from './types'

/* ============================================================
   ToolCard：门户的唯一卡片形态
   视觉照根目录 DESIGN.md（Vercel 规范）：
   - 纯白卡片 + 层叠小阴影 + 内嵌 hairline 环（.portal-card）
   - 信息不变：痛点 / 耗时 / 技术栈 / 在线状态
     原因：面试官扫一眼就能验证「快」和「真」
   ============================================================ */

interface ToolCardProps {
  tool: Tool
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
      // 保留 sc-card 类名：e2e 和门户以外的脚本按 a.sc-card 找卡片；
      // 视觉由 .portal-card 接管（portal.css 在 base.css 之后加载，同权重后者胜）
      className={`sc-card portal-card ${tool.status === 'archived' || tool.status === 'planned' ? 'is-muted' : ''}`}
    >
      <div className="portal-card-head">
        <div style={{ minWidth: 0 }}>
          <h3 className="portal-card-name">{tool.name}</h3>
          <span className="portal-card-slug">{tool.slug}</span>
        </div>

        <span className="portal-status" title={STATUS_LABEL[tool.status]}>
          <span
            aria-hidden
            className={`portal-status-dot ${tool.status === 'live' ? 'is-live' : tool.status === 'building' ? 'is-building' : ''}`}
          />
          {STATUS_LABEL[tool.status]}
        </span>
      </div>

      <p className="portal-card-summary">{tool.summary}</p>

      {/* 痛点 —— 这是「为什么值得做」的证据 */}
      <p className="portal-card-pain">痛点：{tool.pain}</p>

      {/* 归档原因 —— Lab 页的核心信息：为什么停，比停了什么更重要 */}
      {tool.status === 'archived' && tool.archiveReason && (
        <p className="portal-card-archived">
          <strong>为什么停：</strong>
          {tool.archiveReason}
        </p>
      )}

      <div className="portal-card-chips">
        {tool.hours > 0 && (
          <span className="portal-chip portal-chip-accent" title="真实开发耗时（来自耗时台账）">
            {tool.hours}h 交付
          </span>
        )}
        {tool.flagship && <span className="portal-chip portal-chip-strong">旗舰</span>}
        {tool.tags.slice(0, 2).map((tag) => (
          <span key={tag} className="portal-chip">
            {tag}
          </span>
        ))}
      </div>

      <div className="portal-card-foot">
        <span>{tool.stack.join(' · ')}</span>
        {clickable && (
          <span className="portal-card-arrow" aria-hidden>
            打开 →
          </span>
        )}
      </div>
    </Wrapper>
  )
}
