/* ============================================================
   行内 markdown 渲染（React 部分）

   需求很小：诊断文案里有 **粗体** 和 `代码`，但界面直接显示了字面量。
   自己渲染（而不是上 markdown 库）的理由：
   - 只需要两种语法，引一个库会加几十 KB，不值得
   - 没有 HTML 注入面：全程用文本节点构造，不拼 HTML 字符串

   纯逻辑在 inline-tokens.ts（可被单测覆盖），这里只负责渲染。
   ============================================================ */

import { Fragment, type ReactNode } from 'react'
import { tokenizeInline } from './inline-tokens.ts'

export { tokenizeInline }

/** 渲染成 React 节点（不拼 HTML，避免注入） */
export function renderInline(text: string): ReactNode {
  const tokens = tokenizeInline(text)
  if (tokens.length === 1 && tokens[0]!.type === 'text') return tokens[0]!.value

  return (
    <>
      {tokens.map((t, i) => {
        if (t.type === 'code') {
          return (
            <code
              key={i}
              style={{
                fontFamily: 'var(--sc-font-mono)',
                fontSize: '0.88em',
                background: 'var(--sc-ink-100)',
                padding: '1px 5px',
                borderRadius: 4,
                color: 'var(--sc-ink-700)',
              }}
            >
              {t.value}
            </code>
          )
        }
        if (t.type === 'bold') {
          return (
            <strong key={i} style={{ color: 'var(--sc-ink-800)' }}>
              {t.value}
            </strong>
          )
        }
        return <Fragment key={i}>{t.value}</Fragment>
      })}
    </>
  )
}
