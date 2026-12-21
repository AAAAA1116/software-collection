/* ============================================================
   批量导出 · 核心逻辑测试
   运行：node --test --experimental-strip-types src/core.test.ts
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { mdToBlocks, classifyFiles, blocksToStats, docxFileName } from './core.ts'

describe('块级解析', () => {
  test('标题级别 1–6 保留', () => {
    const b = mdToBlocks('# H1\n###### H6')
    assert.equal(b[0]!.kind, 'heading')
    assert.equal((b[0] as { level: number }).level, 1)
    assert.equal((b[1] as { level: number }).level, 6)
  })

  test('#######（7 个井号）不是标题，是段落（CommonMark 行为）', () => {
    const b = mdToBlocks('####### H7')
    assert.equal(b[0]!.kind, 'para')
  })

  test('代码块：语言标注、去尾换行', () => {
    const b = mdToBlocks('```python\nprint(1)\n```')
    assert.equal(b[0]!.kind, 'code')
    const code = b[0] as { lang: string | null; text: string }
    assert.equal(code.lang, 'python')
    assert.equal(code.text, 'print(1)')
  })

  test('表格：表头 + 数据行', () => {
    const b = mdToBlocks('| a | b |\n|---|---|\n| 1 | 2 |\n| 3 | 4 |')
    assert.equal(b[0]!.kind, 'table')
    const t = b[0] as { header: unknown[]; rows: unknown[][] }
    assert.equal(t.header.length, 2)
    assert.equal(t.rows.length, 2)
    assert.equal(t.rows[0]!.length, 2)
  })

  test('嵌套列表压平并带层级', () => {
    const b = mdToBlocks('- l1\n  - l2\n    - l3')
    const list = b[0] as { kind: string; items: { level: number }[] }
    assert.equal(list.kind, 'list')
    assert.deepEqual(list.items.map((i) => i.level), [0, 1, 2])
  })

  test('有序列表 ordered 标志', () => {
    const b = mdToBlocks('1. a\n2. b')
    assert.equal((b[0] as { ordered: boolean }).ordered, true)
  })

  test('hr / quote', () => {
    const b = mdToBlocks('---\n> 引用内容')
    assert.equal(b[0]!.kind, 'hr')
    assert.equal(b[1]!.kind, 'quote')
  })

  test('围栏内的 # 不是标题', () => {
    const b = mdToBlocks('```\n# 注释行\n```')
    assert.equal(b.length, 1)
    assert.equal(b[0]!.kind, 'code')
  })
})

describe('内联解析', () => {
  const runsOf = (md: string) => (mdToBlocks(md)[0] as { runs: { text: string; bold?: boolean; italic?: boolean }[] }).runs

  test('粗+斜合并为同一 run 的两个标志', () => {
    const r = runsOf('***粗斜***')
    assert.equal(r[0]!.text, '粗斜')
    assert.equal(r[0]!.bold, true)
    assert.equal(r[0]!.italic, true)
  })

  test('codespan 带 code 标志', () => {
    const r = runsOf('用 `git add` 提交')
    assert.ok(r.some((x) => x.text === 'git add' && x.code === true))
  })

  test('链接携带 href', () => {
    const r = runsOf('[官网](https://example.com)')
    assert.equal(r[0]!.link, 'https://example.com')
    assert.equal(r[0]!.text, '官网')
  })

  test('图片转为文字占位，不静默丢', () => {
    const r = runsOf('看图：![架构图](arch.png)')
    assert.ok(r.some((x) => x.text.includes('图片')))
  })

  test('转义字符按字面', () => {
    const r = runsOf('a \\* b')
    assert.ok(r.map((x) => x.text).join('').includes('*'))
  })
})

describe('HTML 不执行（安全边界）', () => {
  test('块级 <script> 以原样文本呈现，不产生可执行节点', () => {
    const b = mdToBlocks('<script>alert(1)</script>')
    const flat = JSON.stringify(b)
    assert.ok(flat.includes('script')) // 内容保留为数据
    assert.ok(b.every((x) => x.kind === 'raw' || x.kind === 'para')) // 只有兜底块类型
  })

  test('行内 HTML <br> 转换行', () => {
    const b = mdToBlocks('a<br>b')
    const runs = (b[0] as { runs: { text: string }[] }).runs
    assert.ok(runs.some((r) => r.text.includes('\n')))
  })
})

describe('导入分类（TRUNC-1 原则：拒绝要明说）', () => {
  const mkFile = (name: string, size: number) =>
    ({ name, size, text: async () => '' }) as unknown as File

  test('非 md（含 .lnk 快捷方式）被拒', () => {
    const { accepted, rejected } = classifyFiles([mkFile('a.md', 10), mkFile('m01.lnk', 1024)])
    assert.equal(accepted.length, 1)
    assert.deepEqual(rejected, [{ name: 'm01.lnk', reason: 'notMd' }])
  })

  test('空文件被拒', () => {
    const { rejected } = classifyFiles([mkFile('empty.md', 0)])
    assert.equal(rejected[0]!.reason, 'empty')
  })

  test('超 5MB 被拒', () => {
    const { rejected } = classifyFiles([mkFile('big.md', 6 * 1024 * 1024)])
    assert.equal(rejected[0]!.reason, 'tooBig')
  })

  test('第 101 个文件被拒且说明原因，前 100 个照常进', () => {
    const many = Array.from({ length: 101 }, (_, i) => mkFile(`f${i}.md`, 10))
    const { accepted, rejected } = classifyFiles(many)
    assert.equal(accepted.length, 100)
    assert.equal(rejected.length, 1)
    assert.equal(rejected[0]!.reason, 'overCount')
  })

  test('大写 .MD 也认', () => {
    const { accepted } = classifyFiles([mkFile('UPPER.MD', 10)])
    assert.equal(accepted.length, 1)
  })
})

describe('统计与文件名', () => {
  test('stats 计数对得上', () => {
    const src = '# A\n## B\n\ntext\n\n```\ncode\n```\n\n| h |\n|---|\n| 1 |'
    const b = mdToBlocks(src)
    const s = blocksToStats(src, b)
    assert.equal(s.headings, 2)
    assert.equal(s.codeBlocks, 1)
    assert.equal(s.tables, 1)
  })

  test('输出文件名：非法字符替换、保证 .docx、中文名保留', () => {
    assert.equal(docxFileName('M1_第2-4周:多格式<u>.md'), 'M1_第2-4周_多格式_u_.docx')
    assert.equal(docxFileName('a.b.md'), 'a.b.docx')
  })
})
