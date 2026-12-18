/* ============================================================
   LiveStatus —— 无障碍 live region

   背景：整站体检发现 5/5 页面「零 live region」，
   分析完成/报错/数据变更对屏幕阅读器完全静默。

   用法：
     const [announce, setAnnounce] = useState('')
     ...
     <LiveStatus message={announce} />
     setAnnounce('分析完成：1.2 万行，37 个模式')

   设计：
   - 固定存在的容器（不要条件渲染），只改文本 —— 条件渲染的 live region
     在某些读屏器里不会被播报
   - visually hidden（.sc-sr-only），不占布局
   - role=status + aria-live=polite：不打断用户，排队播报
   - aria-atomic=true：整段重读，避免只念变化部分
   ============================================================ */

interface LiveStatusProps {
  /** 要播报的摘要。空串表示无内容（容器仍在，只是不念） */
  message: string
  /** 'polite'（默认，不打断）或 'assertive'（打断，用于错误） */
  mode?: 'polite' | 'assertive'
}

export function LiveStatus({ message, mode = 'polite' }: LiveStatusProps) {
  return (
    <div
      className="sc-sr-only"
      role="status"
      aria-live={mode}
      aria-atomic="true"
      data-testid="live-status"
    >
      {message}
    </div>
  )
}

/** 把若干计数拼成一句可播报的摘要（工具间统一口径） */
export function summarize(parts: Record<string, string | number>): string {
  return Object.entries(parts)
    .filter(([, v]) => v !== '' && v !== undefined)
    .map(([k, v]) => `${k} ${v}`)
    .join('，')
}
