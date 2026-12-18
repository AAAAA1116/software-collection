/* ============================================================
   行内 markdown 渲染 + 历史记录/对比 的测试

   inline 渲染是纯函数（tokenizeInline），可以直接测；
   不测 React 渲染本身（那由端到端验证 DOM 里的 <code>/<strong> 数量）。
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { tokenizeInline } from './inline-tokens.ts'
import {
  compareHistory,
  makeEntry,
  pushHistory,
  type HistoryEntry,
} from './history.ts'
import { diagnose } from './diagnose.ts'
import { parseExplain, resetIds, collectTables } from './parser.ts'

const FULL_SCAN = JSON.stringify({
  query_block: {
    select_id: 1,
    table: {
      table_name: 'orders',
      access_type: 'ALL',
      rows_examined_per_scan: 200000,
    },
  },
})

describe('行内 markdown tokenize', () => {
  test('纯文本原样返回', () => {
    assert.deepEqual(tokenizeInline('hello world'), [
      { type: 'text', value: 'hello world' },
    ])
  })

  test('**粗体** 被识别', () => {
    const t = tokenizeInline('这是**重点**内容')
    assert.deepEqual(t, [
      { type: 'text', value: '这是' },
      { type: 'bold', value: '重点' },
      { type: 'text', value: '内容' },
    ])
  })

  test('`代码` 被识别', () => {
    const t = tokenizeInline('用 `pnpm build` 跑')
    assert.deepEqual(t, [
      { type: 'text', value: '用 ' },
      { type: 'code', value: 'pnpm build' },
      { type: 'text', value: ' 跑' },
    ])
  })

  test('反引号里的 ** 不会被当成粗体', () => {
    const t = tokenizeInline('看 `**不是粗体**` 这里')
    const code = t.find((x) => x.type === 'code')
    assert.ok(code)
    assert.equal(code!.value, '**不是粗体**')
    assert.ok(!t.some((x) => x.type === 'bold'))
  })

  test('混合：粗体 + 代码 + 文本', () => {
    const t = tokenizeInline('**别过度优化**：看 `type=ALL` 这里')
    assert.ok(t.some((x) => x.type === 'bold' && x.value === '别过度优化'))
    assert.ok(t.some((x) => x.type === 'code' && x.value === 'type=ALL'))
  })

  test('多个粗体', () => {
    const t = tokenizeInline('**一** 和 **二**')
    assert.equal(t.filter((x) => x.type === 'bold').length, 2)
  })

  test('空字符串', () => {
    assert.deepEqual(tokenizeInline(''), [])
  })

  test('不配对的 ** 当普通文本（不吞内容）', () => {
    const t = tokenizeInline('单个 ** 星号')
    assert.ok(t.every((x) => x.type === 'text'), '不配对的 ** 不应被当成粗体')
  })

  test('不配对的反引号当普通文本', () => {
    const t = tokenizeInline('单个 ` 反引号')
    assert.ok(t.every((x) => x.type === 'text'))
  })
})

describe('历史记录', () => {
  const entry = (score: number, rules: string[]): HistoryEntry => ({
    id: `id-${score}-${rules.join('')}`,
    ts: 1,
    preview: 'SELECT ...',
    score,
    rating: 'ok',
    ratingLabel: '有优化空间',
    format: 'json',
    rules,
    titles: rules,
  })

  test('新记录插到最前', () => {
    const h = pushHistory([entry(80, ['a'])], entry(50, ['b']))
    assert.equal(h[0]!.score, 50)
  })

  test('同分同规则去重', () => {
    const h = pushHistory([entry(80, ['a'])], entry(80, ['a']))
    assert.equal(h.length, 1)
  })

  test('最多保留 5 条', () => {
    let h: HistoryEntry[] = []
    for (let i = 0; i < 10; i++) h = pushHistory(h, entry(i, [`r${i}`]))
    assert.equal(h.length, 5)
  })

  test('makeEntry 从诊断生成', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN)
    if (!r.ok) return
    const d = diagnose(r.plan)
    const e = makeEntry(d, 'json', '  SELECT * FROM orders  \n  WHERE 1  ')
    assert.equal(e.score, d.score)
    assert.equal(e.preview, 'SELECT * FROM orders WHERE 1')
    assert.deepEqual(e.rules, d.diagnostics.map((x) => x.rule))
  })
})

describe('改前改后对比', () => {
  const e = (score: number, rules: string[]): HistoryEntry => ({
    id: `id-${score}-${rules.join('')}`,
    ts: 1,
    preview: '',
    score,
    rating: 'ok',
    ratingLabel: '',
    format: 'json',
    rules,
    titles: rules,
  })

  test('分数涨了 → better', () => {
    const c = compareHistory(e(50, ['full-table-scan']), e(90, []))
    assert.equal(c.verdict, 'better')
    assert.equal(c.scoreDelta, 40)
    assert.deepEqual(c.resolved, ['full-table-scan'])
  })

  test('分数降了 → worse', () => {
    const c = compareHistory(e(90, []), e(50, ['full-table-scan']))
    assert.equal(c.verdict, 'worse')
    assert.equal(c.scoreDelta, -40)
    assert.deepEqual(c.added, ['full-table-scan'])
  })

  test('一样 → same', () => {
    const c = compareHistory(e(80, ['a']), e(80, ['a']))
    assert.equal(c.verdict, 'same')
    assert.equal(c.scoreDelta, 0)
    assert.deepEqual(c.unchanged, ['a'])
  })

  test('问题集合部分变化', () => {
    const c = compareHistory(e(60, ['a', 'b']), e(70, ['b', 'c']))
    assert.deepEqual(c.resolved, ['a'])
    assert.deepEqual(c.added, ['c'])
    assert.deepEqual(c.unchanged, ['b'])
  })
})

