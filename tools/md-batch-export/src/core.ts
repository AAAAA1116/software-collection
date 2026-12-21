/* ============================================================
   批量导出 · 核心逻辑（可测试层）

   架构：marked 只做「词法分析」，产物先进我的中间表示（Block IR），
   docx 生成和页面预览都从 IR 渲染——
   ① IR 是纯数据，能单测（解析对不对一目了然）；
   ② 预览层永远不碰 innerHTML，笔记里的 <script> 无处执行；
   ③ 换输出格式（比如以后加 LaTeX）只需再写一个 IR 渲染器。

   解析器自己不写——sql-explain-lens 的教训：解析器是无底洞。
   ============================================================ */

import { Lexer } from 'marked'

const LEXER_OPTS = { gfm: true, breaks: false } as const

/* ---------- 中间表示 ---------- */

export interface InlineRun {
  text: string
  bold?: boolean
  italic?: boolean
  strike?: boolean
  code?: boolean
  /** 链接地址（渲染层自行决定是超链接还是纯文本） */
  link?: string
}

export type Block =
  | { kind: 'heading'; level: number; runs: InlineRun[] }
  | { kind: 'para'; runs: InlineRun[] }
  | { kind: 'code'; lang: string | null; text: string }
  | { kind: 'list'; ordered: boolean; items: { level: number; runs: InlineRun[] }[] }
  | { kind: 'quote'; runs: InlineRun[] }
  | { kind: 'table'; header: InlineRun[][]; rows: InlineRun[][][] }
  | { kind: 'hr' }
  /** 行内 HTML 兜底：不执行、原样以文本呈现，保证内容不静默丢失 */
  | { kind: 'raw'; text: string }

type AnyToken = { type?: string; [key: string]: unknown }

/* ---------- 内联层 ---------- */

/**
 * marked 的 inline tokens → InlineRun[]。
 * 递归展开 strong/em/del，样式标志合并（粗+斜 → 同一个 run）。
 */
export function inlineToRuns(tokens: unknown): InlineRun[] {
  const out: InlineRun[] = []
  walkInlines(tokens as AnyToken[] | undefined, {}, out)
  return out
}

interface StyleFlags {
  bold?: boolean
  italic?: boolean
  strike?: boolean
}

function walkInlines(tokens: AnyToken[] | undefined, style: StyleFlags, out: InlineRun[]) {
  if (!tokens) return
  for (const t of tokens) {
    switch (t.type) {
      case 'strong':
        walkInlines(t.tokens as AnyToken[], { ...style, bold: true }, out)
        break
      case 'em':
        walkInlines(t.tokens as AnyToken[], { ...style, italic: true }, out)
        break
      case 'del':
        walkInlines(t.tokens as AnyToken[], { ...style, strike: true }, out)
        break
      case 'codespan':
        out.push({ text: String(t.text ?? ''), ...style, code: true })
        break
      case 'br':
        out.push({ text: '\n', ...style })
        break
      case 'link': {
        // 链接子 token 递归时不带 link 标志，只在最外层 run 上挂 href
        const linkOut: InlineRun[] = []
        walkInlines(t.tokens as AnyToken[], style, linkOut)
        const href = String(t.href ?? '')
        if (linkOut.length === 0) linkOut.push({ text: href })
        for (const r of linkOut) r.link = href
        out.push(...linkOut)
        break
      }
      case 'image':
        // MVP 不嵌图片：明确标注，不静默丢（alt 或文件名总比空白好）
        out.push({ text: `[图片：${String(t.alt ?? t.href ?? '')}]`, italic: true, ...style })
        break
      case 'escape':
        out.push({ text: String(t.text ?? ''), ...style })
        break
      case 'html':
        // 行内 HTML（如 <br>）：br 转换行，其余按原文呈现
        if (/^<br\s*\/?>$/i.test(String(t.raw ?? t.text ?? '').trim())) {
          out.push({ text: '\n', ...style })
        } else {
          out.push({ text: String(t.raw ?? t.text ?? ''), ...style })
        }
        break
      default: {
        // text：可能自带嵌套 tokens（如 "前缀**粗**" 的整段）
        const text = t as { text?: unknown; tokens?: AnyToken[] }
        if (text.tokens && text.tokens.length > 0) {
          walkInlines(text.tokens, style, out)
        } else {
          const s = String(text.text ?? '')
          if (s) out.push({ text: s, ...style })
        }
      }
    }
  }
}

/** 从 block 级 tokens 里抽内联（paragraph/heading/text 自带 tokens） */
function blockToRuns(token: AnyToken): InlineRun[] {
  const t = token as { tokens?: AnyToken[]; text?: string }
  if (t.tokens) return inlineToRuns(t.tokens)
  return inlineToRuns([{ type: 'text', text: String(t.text ?? '') }])
}

/* ---------- 块级层 ---------- */

/**
 * markdown 源文本 → Block IR（同步，无 DOM 依赖，可单测）
 *
 * ⚠️ 每次必须 new Lexer：marked 的实例不是重入安全的，
 * 复用会把上一次的 token 队列状态带进下一次解析。
 * （这个坑是 core.test.ts 连续解析多段时抓出来的）
 */
export function mdToBlocks(source: string): Block[] {
  const tokens = new Lexer(LEXER_OPTS).lex(source)
  const blocks: Block[] = []
  for (const t of tokens as AnyToken[]) {
    switch (t.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(t.depth ?? 1)))
        blocks.push({ kind: 'heading', level, runs: blockToRuns(t) })
        break
      }
      case 'paragraph':
        blocks.push({ kind: 'para', runs: blockToRuns(t) })
        break
      case 'code':
        blocks.push({
          kind: 'code',
          lang: t.lang ? String(t.lang) : null,
          text: String(t.text ?? '').replace(/\n$/, ''),
        })
        break
      case 'list': {
        const ordered = Boolean(t.ordered)
        const items: { level: number; runs: InlineRun[] }[] = []
        flattenListItems(t as AnyToken, 0, items)
        blocks.push({ kind: 'list', ordered, items })
        break
      }
      case 'blockquote': {
        // 引用里的块级内容压平成一个 run 序列（段落间补换行）
        const runs: InlineRun[] = []
        for (const child of (t.tokens ?? []) as AnyToken[]) {
          if (child.type === 'paragraph' || child.type === 'text') {
            if (runs.length > 0) runs.push({ text: '\n' })
            runs.push(...blockToRuns(child))
          } else if (child.type === 'list') {
            const sub: { level: number; runs: InlineRun[] }[] = []
            flattenListItems(child, 0, sub)
            for (const it of sub) {
              if (runs.length > 0) runs.push({ text: '\n' })
              runs.push({ text: '• ' }, ...it.runs)
            }
          } else {
            if (runs.length > 0) runs.push({ text: '\n' })
            runs.push(...blockToRuns(child))
          }
        }
        blocks.push({ kind: 'quote', runs })
        break
      }
      case 'table': {
        const header = ((t.header ?? []) as AnyToken[]).map((h) =>
          h.type === 'tablecell' ? blockToRuns({ ...h, tokens: (h as AnyToken).tokens }) : blockToRuns(h),
        )
        const rows = ((t.rows ?? []) as AnyToken[][]).map((row) =>
          row.map((cell) => blockToRuns(cell)),
        )
        blocks.push({ kind: 'table', header, rows })
        break
      }
      case 'hr':
        blocks.push({ kind: 'hr' })
        break
      case 'html': {
        const text = String(t.raw ?? t.text ?? '').trim()
        if (text) blocks.push({ kind: 'raw', text })
        break
      }
      case 'space':
        break
      default:
        // 未知类型按段落兜底，宁可样式糙也不丢内容
        blocks.push({ kind: 'para', runs: blockToRuns(t) })
    }
  }
  return blocks
}

/** 列表（含嵌套）压平为 {level, runs}，level 封顶 4 层 */
function flattenListItems(
  listToken: AnyToken,
  level: number,
  acc: { level: number; runs: InlineRun[] }[],
) {
  const items = (listToken.items ?? []) as AnyToken[]
  for (const item of items) {
    const runs: InlineRun[] = []
    const nested: AnyToken[] = []
    for (const child of (item.tokens ?? []) as AnyToken[]) {
      if (child.type === 'list') {
        nested.push(child)
      } else if (child.type === 'paragraph' || child.type === 'text') {
        if (runs.length > 0) runs.push({ text: '\n' })
        runs.push(...blockToRuns(child))
      } else {
        runs.push(...blockToRuns(child))
      }
    }
    acc.push({ level: Math.min(level, 4), runs })
    for (const nl of nested) flattenListItems(nl, level + 1, acc)
  }
}

/* ---------- 文件分类（导入闸门） ---------- */

export const MAX_FILE_BYTES = 5 * 1024 * 1024 // 单文件 5MB
export const MAX_FILES = 100

export type RejectReason = 'notMd' | 'empty' | 'tooBig' | 'overCount'

export interface Classified {
  accepted: File[]
  rejected: { name: string; reason: RejectReason }[]
}

/**
 * 只收 .md；空文件、超 5MB、超出数量上限都明确拒绝并报原因。
 * 教训来源：log-triage TRUNC-1——超限必须说出来，不许静默丢。
 * （桌面 Mmd/ 里混着 .lnk 快捷方式，就是这条规则的真实理由）
 */
export function classifyFiles(files: File[]): Classified {
  const accepted: File[] = []
  const rejected: Classified['rejected'] = []
  for (const f of files) {
    if (!/\.md$/i.test(f.name)) {
      rejected.push({ name: f.name, reason: 'notMd' })
      continue
    }
    if (f.size === 0) {
      rejected.push({ name: f.name, reason: 'empty' })
      continue
    }
    if (f.size > MAX_FILE_BYTES) {
      rejected.push({ name: f.name, reason: 'tooBig' })
      continue
    }
    if (accepted.length >= MAX_FILES) {
      rejected.push({ name: f.name, reason: 'overCount' })
      continue
    }
    accepted.push(f)
  }
  return { accepted, rejected }
}

/* ---------- 统计（列表里给用户看的「这是什么」） ---------- */

export interface MdStats {
  lines: number
  headings: number
  codeBlocks: number
  tables: number
  blocks: number
}

export function blocksToStats(source: string, blocks: Block[]): MdStats {
  return {
    lines: source.split(/\r?\n/).length,
    headings: blocks.filter((b) => b.kind === 'heading').length,
    codeBlocks: blocks.filter((b) => b.kind === 'code').length,
    tables: blocks.filter((b) => b.kind === 'table').length,
    blocks: blocks.length,
  }
}

/* ---------- 输出文件名 ---------- */

/** Windows/Word 都吃的字符清掉；保证 .docx 后缀 */
export function docxFileName(mdName: string): string {
  const base = mdName.replace(/\.md$/i, '').replace(/[\\/:*?"<>|]/g, '_').trim()
  return `${base || 'document'}.docx`
}
