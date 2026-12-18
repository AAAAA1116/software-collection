/* ============================================================
   EXPLAIN 透镜 · 核心测试

   覆盖：
   1. JSON 解析（含真实 MySQL 输出结构）
   2. 表格解析（ASCII 表格 + tab 分隔）
   3. 诊断规则各分支
   4. 错误路径（空/非 JSON/缺字段/超长）
   ============================================================ */

import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { parseExplain, resetIds, walkPlan, collectTables, countNodes } from './parser.ts'
import { diagnose } from './diagnose.ts'

/* 一段真实形态的 EXPLAIN FORMAT=JSON 输出（全表扫描 + filesort）
   rows 用 20 万：真实业务里「全表扫描」的典型场景就是大表 */
const FULL_SCAN_JSON = JSON.stringify({
  query_block: {
    select_id: 1,
    cost_info: { query_cost: '205.50' },
    ordering_operation: {
      using_filesort: true,
      cost_info: { sort_cost: '20.00' },
      table: {
        table_name: 'orders',
        access_type: 'ALL',
        possible_keys: ['idx_user_id'],
        rows_examined_per_scan: 200_000,
        rows_produced_per_join: 200_000,
        filtered: '100.00',
        cost_info: { read_cost: '185.50', prefix_cost: '185.50' },
        used_columns: ['id', 'user_id', 'created_at'],
        attached_condition: '(`db`.`orders`.`user_id` = 1)',
      },
    },
  },
})

/* 走索引的健康查询 */
const HEALTHY_JSON = JSON.stringify({
  query_block: {
    select_id: 1,
    cost_info: { query_cost: '1.20' },
    table: {
      table_name: 'users',
      access_type: 'const',
      possible_keys: ['PRIMARY'],
      key: 'PRIMARY',
      rows_examined_per_scan: 1,
      filtered: '100.00',
    },
  },
})

/* 嵌套循环 join */
const JOIN_JSON = JSON.stringify({
  query_block: {
    select_id: 1,
    nested_loop: [
      {
        table: {
          table_name: 'orders',
          access_type: 'ALL',
          possible_keys: ['idx_user_id'],
          rows_examined_per_scan: 5000,
          filtered: '100.00',
        },
      },
      {
        table: {
          table_name: 'users',
          access_type: 'eq_ref',
          key: 'PRIMARY',
          rows_examined_per_scan: 1,
          filtered: '100.00',
          using_join_buffer: 'Block Nested Loop',
        },
      },
    ],
  },
})

/* 真实形态的表格输出（MySQL ASCII 边框） */
const TABLE = `+----+-------------+--------+------------+------+---------------+------+---------+------+------+----------+----------------+
| id | select_type | table  | partitions | type | possible_keys | key  | key_len | ref  | rows | filtered | Extra          |
+----+-------------+--------+------------+------+---------------+------+---------+------+------+----------+----------------+
|  1 | SIMPLE      | orders | NULL       | ALL  | NULL          | NULL | NULL    | NULL | 1000 |   100.00 | Using filesort |
+----+-------------+--------+------------+------+---------------+------+---------+------+------+----------+----------------+`

/* tab 分隔（mysql -B） */
const TAB_TABLE = `id\tselect_type\ttable\ttype\tpossible_keys\tkey\trows\tExtra
1\tSIMPLE\torders\tALL\tNULL\tNULL\t2000\tUsing temporary; Using filesort`

describe('JSON 解析', () => {
  test('全表扫描 + 排序：树结构正确', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    assert.equal(r.ok, true)
    if (!r.ok) return

    assert.equal(r.meta.format, 'json')
    assert.equal(r.meta.queryCost, 205.5)

    // query_block → ordering_operation（含 filesort）→ table(orders)
    const tables = collectTables(r.plan)
    assert.equal(tables.length, 1)
    assert.equal(tables[0]!.tableName, 'orders')
    assert.equal(tables[0]!.accessType, 'ALL')
    assert.equal(tables[0]!.rows, 200_000)
    assert.deepEqual(tables[0]!.possibleKeys, ['idx_user_id'])
  })

  test('ordering_operation 被识别为排序节点', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    assert.equal(r.ok, true)
    if (!r.ok) return

    let found = false
    walkPlan(r.plan, (n) => {
      if (n.kind === 'operation' && /排序/.test(n.label) && n.usingFilesort) found = true
    })
    assert.ok(found, '应有一个标了 usingFilesort 的排序操作节点')
  })

  test('健康查询：无 filesort / 无临时表', () => {
    resetIds()
    const r = parseExplain(HEALTHY_JSON)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const t = collectTables(r.plan)[0]!
    assert.equal(t.accessType, 'const')
    assert.equal(t.usingFilesort, false)
    assert.equal(t.usingTemporaryTable, false)
  })

  test('nested_loop 解析成嵌套循环 + 两个表', () => {
    resetIds()
    const r = parseExplain(JOIN_JSON)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const tables = collectTables(r.plan)
    assert.equal(tables.length, 2)
    assert.equal(tables[0]!.tableName, 'orders')
    assert.equal(tables[1]!.tableName, 'users')
    assert.equal(tables[1]!.accessType, 'eq_ref')
  })

  test('节点 id 唯一', () => {
    resetIds()
    const r = parseExplain(JOIN_JSON)
    if (!r.ok) return
    const ids: string[] = []
    walkPlan(r.plan, (n) => ids.push(n.id))
    assert.equal(new Set(ids).size, ids.length)
  })

  test('允许只贴 query_block 内容（没有外层 query_block 包装）', () => {
    resetIds()
    const inner = JSON.stringify({
      select_id: 1,
      table: { table_name: 't', access_type: 'ALL', rows_examined_per_scan: 10 },
    })
    const r = parseExplain(inner)
    assert.equal(r.ok, true)
  })
})

describe('表格解析', () => {
  test('ASCII 边框表格：解析出表名、type、rows、Extra', () => {
    resetIds()
    const r = parseExplain(TABLE)
    assert.equal(r.ok, true)
    if (!r.ok) return
    assert.equal(r.meta.format, 'table')

    const t = collectTables(r.plan)[0]!
    assert.equal(t.tableName, 'orders')
    assert.equal(t.accessType, 'ALL')
    assert.equal(t.rows, 1000)
    assert.ok(t.usingFilesort, 'Extra 里的 Using filesort 应被识别')
  })

  test('tab 分隔表格：识别 Using temporary + filesort', () => {
    resetIds()
    const r = parseExplain(TAB_TABLE)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const t = collectTables(r.plan)[0]!
    assert.equal(t.tableName, 'orders')
    assert.equal(t.rows, 2000)
    assert.ok(t.usingTemporaryTable)
    assert.ok(t.usingFilesort)
  })

  test('多行表格 → 放进嵌套循环节点', () => {
    resetIds()
    const multi = `| id | select_type | table | type | possible_keys | key | rows | Extra |
| 1 | SIMPLE | a | ALL | NULL | NULL | 100 | NULL |
| 1 | SIMPLE | b | ref | idx_x | idx_x | 10 | NULL |`
    const r = parseExplain(multi)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const tables = collectTables(r.plan)
    assert.equal(tables.length, 2)
    assert.equal(tables[0]!.tableName, 'a')
    assert.equal(tables[1]!.tableName, 'b')
  })
})

describe('诊断：全表扫描', () => {
  test('type=ALL 且 rows 大 → critical 全表扫描', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    const hit = d.diagnostics.find((x) => x.rule === 'full-table-scan')
    assert.ok(hit, '应命中 full-table-scan')
    assert.equal(hit!.severity, 'critical')
    assert.match(hit!.evidence, /type=ALL/)
    assert.ok(hit!.why.includes('全表扫描'))
    assert.ok(hit!.fix.length > 10)
    assert.ok(hit!.verify.length > 5)
  })

  test('filesort 诊断被报出', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.diagnostics.some((x) => x.rule === 'filesort'))
  })

  test('健康查询：无诊断、评分高', () => {
    resetIds()
    const r = parseExplain(HEALTHY_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.equal(d.diagnostics.length, 0)
    assert.equal(d.score, 100)
    assert.equal(d.rating, 'good')
  })

  test('诊断按严重度排序（critical 在 warning 前）', () => {
    resetIds()
    // 全表扫描的 join：有 critical 的 ALL + join buffer warning
    const r = parseExplain(JOIN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    const order = { critical: 0, warning: 1, info: 2 }
    for (let i = 1; i < d.diagnostics.length; i++) {
      assert.ok(
        order[d.diagnostics[i - 1]!.severity] <= order[d.diagnostics[i]!.severity],
        '诊断应按严重度排序',
      )
    }
  })

  test('重复诊断被去重（同 rule + 同 node）', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    const keys = d.diagnostics.map((x) => `${x.rule}:${x.nodeId}`)
    assert.equal(new Set(keys).size, keys.length)
  })
})

describe('诊断：索引与 JOIN', () => {
  test('有 possible_keys 但 key=NULL + ALL → unused-possible-key', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.diagnostics.some((x) => x.rule === 'unused-possible-key'))
  })

  test('join buffer → join-buffer 规则', () => {
    resetIds()
    const r = parseExplain(JOIN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.diagnostics.some((x) => x.rule === 'join-buffer'))
  })

  test('表格输入的 ALL + filesort 也能诊断', () => {
    resetIds()
    const r = parseExplain(TABLE)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.diagnostics.some((x) => x.rule === 'full-table-scan'))
    assert.ok(d.diagnostics.some((x) => x.rule === 'filesort'))
  })

  test('表格输入的 Using temporary 能诊断', () => {
    resetIds()
    const r = parseExplain(TAB_TABLE)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.diagnostics.some((x) => x.rule === 'temporary-table'))
  })
})

describe('评分', () => {
  test('全表扫描 + filesort + unused key → 低分', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.score < 70, `期望低分，实际 ${d.score}`)
    assert.notEqual(d.rating, 'good')
  })

  test('分数在 0–100 之间', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(d.score >= 0 && d.score <= 100)
  })
})

describe('错误路径', () => {
  test('空输入', () => {
    const r = parseExplain('   ')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /还没输入/)
  })

  test('超长输入', () => {
    const r = parseExplain('x'.repeat(250_000))
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /太长/)
  })

  test('坏 JSON 给出可操作提示', () => {
    const r = parseExplain('{ "query_block": { oops }')
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.error, /JSON 解析失败/)
      assert.ok(r.hint, '应给出提示')
    }
  })

  test('JSON 里没有 query_block', () => {
    const r = parseExplain('{ "foo": 1 }')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /query_block/)
  })

  test('既不是 JSON 也不是表格', () => {
    const r = parseExplain('今天天气不错')
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.error, /没识别出 EXPLAIN 表格/)
      assert.ok(r.hint)
    }
  })

  test('表格缺少必需列', () => {
    const r = parseExplain(`| id | select_type | table |
| 1 | SIMPLE | t |`)
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /缺少必需的列/)
  })
})

describe('工具函数', () => {
  test('countNodes', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    if (!r.ok) return
    assert.ok(countNodes(r.plan) >= 3)
  })
})
