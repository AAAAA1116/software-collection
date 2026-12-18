/* ============================================================
   行内 markdown 的「纯逻辑」部分（可被 node:test 直接测）

   为什么单独拆出来：
   Node 的 --experimental-strip-types 不能 import .tsx（React 组件），
   但 tokenizeInline 是纯函数，应该能被单测覆盖。
   渲染部分在 inline.tsx 里 import 这里的结果。
   ============================================================ */

export type InlineToken =
  | { type: 'text'; value: string }
  | { type: 'bold'; value: string }
  | { type: 'code'; value: string }

/**
 * 把一行文本切成 token。
 *
 * 规则：
 * - `code`  → code
 * - **bold** → bold
 * - 反引号优先于加粗（`**` 在代码里不应被当成粗体）
 * - 不配对的标记当普通文本（不吞内容）
 */
export function tokenizeInline(text: string): InlineToken[] {
  const tokens: InlineToken[] = []

  // 先按反引号切，再在非代码片段里处理加粗
  const parts = text.split(/(`[^`]+`)/g)
  for (const part of parts) {
    if (!part) continue

    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      tokens.push({ type: 'code', value: part.slice(1, -1) })
      continue
    }

    const boldParts = part.split(/(\*\*[^*]+\*\*)/g)
    for (const bp of boldParts) {
      if (!bp) continue
      if (bp.startsWith('**') && bp.endsWith('**') && bp.length >= 4) {
        tokens.push({ type: 'bold', value: bp.slice(2, -2) })
      } else {
        tokens.push({ type: 'text', value: bp })
      }
    }
  }

  return tokens
}
