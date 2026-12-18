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

/* ============================================================
   以下整组是【深测反馈】补的回归测试
   ============================================================ */

describe('回归：带 SQL 前缀的 JSON', () => {
  test('EXPLAIN FORMAT=JSON SELECT ...; 后面贴 JSON 能识别', () => {
    resetIds()
    const text = `EXPLAIN FORMAT=JSON SELECT * FROM orders WHERE user_id = 1;

{
  "query_block": {
    "select_id": 1,
    "table": {
      "table_name": "orders",
      "access_type": "ALL",
      "rows_examined_per_scan": 5000
    }
  }
}`
    const r = parseExplain(text)
    assert.equal(r.ok, true, r.ok ? '' : r.error)
    if (!r.ok) return
    assert.equal(collectTables(r.plan)[0]!.tableName, 'orders')
  })

  test('剥掉前缀后 JSON 仍坏 → 报 JSON 错误（不是"没识别出表格"）', () => {
    const text = 'EXPLAIN FORMAT=JSON SELECT 1;\n{ "query_block": { oops }'
    const r = parseExplain(text)
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.error, /JSON 解析失败/)
      assert.match(r.hint ?? '', /剥掉 SQL 前缀|JSON 本身/)
    }
  })
})

describe('回归：PostgreSQL 计划专门提示', () => {
  test('Seq Scan + cost= → 提示是 PostgreSQL', () => {
    const r = parseExplain('Seq Scan on orders  (cost=0.00..35.50 rows=2550 width=4)')
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.error, /PostgreSQL/)
      assert.match(r.hint ?? '', /MySQL/)
    }
  })

  test('Index Scan 也识别为 PostgreSQL', () => {
    const r = parseExplain('Index Scan using idx_user on orders  (cost=0.29..8.30 rows=1 width=4)')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /PostgreSQL/)
  })

  test('普通乱贴不会被误判成 PostgreSQL', () => {
    const r = parseExplain('今天天气不错')
    assert.equal(r.ok, false)
    if (!r.ok) assert.doesNotMatch(r.error, /PostgreSQL/)
  })
})

describe('回归：子查询按 select_type 区分（不再画成 JOIN）', () => {
  const subqueryTable = `+----+--------------------+--------+------+---------------+------+---------+------+------+----------+-------------+
| id | select_type        | table  | type | possible_keys | key  | key_len | ref  | rows | filtered | Extra       |
+----+--------------------+--------+------+---------------+------+---------+------+------+----------+-------------+
|  1 | PRIMARY            | orders | ALL  | NULL          | NULL | NULL    | NULL | 1000 |   100.00 | NULL        |
|  2 | DEPENDENT SUBQUERY | users  | ref  | idx_user      | idx  | 8       | func |    1 |   100.00 | Using where |
+----+--------------------+--------+------+---------------+------+---------+------+------+----------+-------------+`

  test('PRIMARY + DEPENDENT SUBQUERY 不会变成「嵌套循环 JOIN」', () => {
    resetIds()
    const r = parseExplain(subqueryTable)
    assert.equal(r.ok, true)
    if (!r.ok) return

    const labels: string[] = []
    walkPlan(r.plan, (n) => labels.push(n.label))

    assert.ok(
      labels.some((l) => /子查询/.test(l)),
      `应有子查询节点，实际：${labels.join(' / ')}`,
    )
    assert.ok(
      !labels.some((l) => /嵌套循环 JOIN/.test(l)),
      'PRIMARY + 子查询不该画成 JOIN',
    )
    // 主查询的表仍是普通 table 节点
    const tables = collectTables(r.plan)
    assert.equal(tables[0]!.tableName, 'orders')
    assert.equal(tables[1]!.tableName, 'users')
    assert.equal(tables[1]!.selectType, 'DEPENDENT SUBQUERY')
  })

  test('真正的多表 JOIN 仍然有「嵌套循环 JOIN」节点', () => {
    resetIds()
    const r = parseExplain(JOIN_JSON)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const labels: string[] = []
    walkPlan(r.plan, (n) => labels.push(n.label))
    assert.ok(labels.some((l) => /嵌套循环 JOIN/.test(l)))
  })
})

describe('回归：0 个警告时不再写「0 个警告」', () => {
  test('只有严重问题 → 文案不提警告', () => {
    resetIds()
    const r = parseExplain(FULL_SCAN_JSON)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const d = diagnose(r.plan)
    const critical = d.diagnostics.filter((x) => x.severity === 'critical').length
    const warning = d.diagnostics.filter((x) => x.severity === 'warning').length
    if (critical > 0 && warning === 0) {
      assert.doesNotMatch(d.summary, /0 个警告/)
    } else if (critical > 0 && warning > 0) {
      assert.match(d.summary, /个警告/)
    }
  })
})

describe('回归：SCORE_RULES 与评分逻辑一致', () => {
  test('SCORE_RULES 文案存在且提到扣分档位', async () => {
    const { SCORE_RULES } = await import('./diagnose.ts')
    assert.match(SCORE_RULES, /30/)
    assert.match(SCORE_RULES, /10/)
    assert.match(SCORE_RULES, /2/)
  })
})

/* ============================================================
   以下整组是【整站体检报告】补的回归测试（S1 / S2 / S6）
   ============================================================ */

describe('回归：MySQL 8 树格式（SQL-1）', () => {
  const TREE = `-> Nested loop inner join  (cost=4.70 rows=10)
    -> Table scan on t1  (cost=0.85 rows=10)
    -> Index lookup on t2 using PRIMARY (id=t1.id)  (cost=0.25 rows=1)`

  test('S1: 树格式解析成功，不再误判成 PostgreSQL', () => {
    resetIds()
    const r = parseExplain(TREE)
    assert.equal(r.ok, true, r.ok ? '' : r.error)
    if (!r.ok) return
    assert.equal(r.meta.format, 'tree')
  })

  test('S1: 树节点被正确建树（t1 / t2 是同一父节点下的表）', () => {
    resetIds()
    const r = parseExplain(TREE)
    if (!r.ok) return
    const tables = collectTables(r.plan)
    assert.equal(tables.length, 2)
    assert.equal(tables[0]!.tableName, 't1')
    assert.equal(tables[0]!.accessType, 'ALL')
    assert.equal(tables[1]!.tableName, 't2')
    assert.equal(tables[1]!.key, 'PRIMARY')
  })

  test('S1: 嵌套层级正确（Nested loop 下的子节点）', () => {
    resetIds()
    const r = parseExplain(TREE)
    if (!r.ok) return
    const labels: string[] = []
    walkPlan(r.plan, (n) => labels.push(n.label))
    assert.ok(labels.some((l) => /Nested loop/i.test(l)))
    assert.ok(labels.some((l) => l === 't1'))
  })

  test('S1: 缩进 4 空格决定父子关系', () => {
    resetIds()
    const r = parseExplain(`-> Sort  (cost=10.0 rows=5)
    -> Table scan on a  (cost=1.0 rows=5)
        -> Index lookup on b  (cost=0.5 rows=1)`)
    assert.equal(r.ok, true)
    if (!r.ok) return
    // 根 → Sort → a → b（b 是 a 的子）
    let depthOfB = -1
    walkPlan(r.plan, (n, depth) => {
      if (n.label === 'b') depthOfB = depth
    })
    assert.ok(depthOfB >= 3, `b 的深度应为 3，实际 ${depthOfB}`)
  })
})

describe('回归：EXPLAIN ANALYZE（SQL-2）', () => {
  const ANALYZE = `-> Filter: (t1.a > 1)  (cost=0.35 rows=1) (actual time=0.05..0.05 rows=0 loops=1)
    -> Table scan on t1  (cost=0.35 rows=1) (actual time=0.01..0.03 rows=1 loops=1)`

  test('S2: ANALYZE 输出能解析', () => {
    resetIds()
    const r = parseExplain(ANALYZE)
    assert.equal(r.ok, true, r.ok ? '' : r.error)
    if (!r.ok) return
    assert.equal(r.meta.analyzed, true)
  })

  test('S2: actual 字段被解析（rows / loops / time）', () => {
    resetIds()
    const r = parseExplain(ANALYZE)
    if (!r.ok) return
    let found = false
    walkPlan(r.plan, (n) => {
      if (n.actual) {
        found = true
        assert.equal(typeof n.actual.rows, 'number')
        assert.equal(typeof n.actual.loops, 'number')
      }
    })
    assert.ok(found, '应有节点带 actual 数据')
  })

  test('S2: 估算 vs 实际 差一个数量级 → 统计信息偏差', () => {
    resetIds()
    const big = `-> Filter: (t1.a > 1)  (cost=0.35 rows=1) (actual time=0.05..12.0 rows=5000 loops=1)
    -> Table scan on t1  (cost=0.35 rows=1) (actual time=0.01..8.0 rows=5000 loops=1)`
    const r = parseExplain(big)
    assert.equal(r.ok, true)
    if (!r.ok) return
    const d = diagnose(r.plan)
    const hit = d.diagnostics.find((x) => x.rule === 'estimate-mismatch')
    assert.ok(hit, '应命中 estimate-mismatch')
    assert.match(hit!.why, /估算|实际/)
    assert.ok(hit!.fix.includes('ANALYZE TABLE'))
  })

  test('S2: 估算与实际接近 → 不误报', () => {
    resetIds()
    const okPlan = `-> Filter: (t1.a > 1)  (cost=0.35 rows=100) (actual time=0.05..0.5 rows=95 loops=1)`
    const r = parseExplain(okPlan)
    if (!r.ok) return
    const d = diagnose(r.plan)
    assert.ok(!d.diagnostics.some((x) => x.rule === 'estimate-mismatch'))
  })
})

describe('回归：真 PostgreSQL 仍被拒绝（S6）', () => {
  test('Seq Scan + cost=a..b rows=N width=N → 拒绝并点名 PostgreSQL', () => {
    const r = parseExplain('Seq Scan on orders  (cost=0.00..35.50 rows=2550 width=4)\n  Filter: (user_id = 1)')
    assert.equal(r.ok, false)
    if (!r.ok) {
      assert.match(r.error, /PostgreSQL/)
      assert.match(r.hint ?? '', /MySQL/)
    }
  })

  test('PG 的 Index Scan 也被拒绝', () => {
    const r = parseExplain('Index Scan using idx_user on orders  (cost=0.29..8.30 rows=1 width=4)')
    assert.equal(r.ok, false)
    if (!r.ok) assert.match(r.error, /PostgreSQL/)
  })
})
