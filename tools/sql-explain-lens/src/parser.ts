/* ============================================================
   EXPLAIN 透镜 · 解析器

   支持两种输入：
   1. EXPLAIN FORMAT=JSON 的输出（Mysql 5.7+ / 8.x）—— 结构最完整
   2. EXPLAIN 传统表格（tab 或 ASCII 表格都接受）

   设计原则：
   - 解析失败要给出「可操作」的错误，不是 "解析失败"
   - 字段缺失时给默认值并记录 warning，而不是直接崩
   - 不认识的节点不丢弃，挂到父节点上并标出来（诚实优先）
   ============================================================ */

import type { PlanNode, ParseResult, ExplainMeta } from './types.ts'

let uidCounter = 0
const nextId = () => `n${++uidCounter}`

/** 测试用：重置 id 计数器，保证 id 可预测 */
export function resetIds() {
  uidCounter = 0
}

/* ============================================================
   入口：自动判断是 JSON 还是表格
   ============================================================ */
export function parseExplain(raw: string): ParseResult {
  const text = raw.trim()
  if (!text) {
    return {
      ok: false,
      error: '还没输入内容',
      hint: '贴一段 EXPLAIN 的输出：`EXPLAIN FORMAT=JSON SELECT ...` 最理想',
    }
  }
  if (text.length > 200_000) {
    return { ok: false, error: '输入太长了（超过 20 万字符）', hint: '只贴 EXPLAIN 的输出即可' }
  }

  // MySQL 8 树格式（EXPLAIN FORMAT=TREE / EXPLAIN ANALYZE）：
  //   -> Nested loop inner join  (cost=4.70 rows=10)
  //       -> Table scan on t1  (cost=0.85 rows=10)
  // 必须先于 PostgreSQL 判断——MySQL 8 的树里也含 "Nested loop" 和 cost=，
  // 之前被误判成 PostgreSQL（深测反馈 SQL-1）。
  if (/^\s*->\s/.test(text) || /\n\s*->\s/.test(text)) {
    return parseTreeExplain(text)
  }

  // PostgreSQL 计划：专门提示，别笼统说"没识别出表格"
  // 典型特征：Seq Scan / Index Scan / Bitmap Heap Scan / cost=a..b rows=N width=N
  // 注意：PG 判据不再包含 "Nested Loop"（MySQL 树也有这个词，会误伤）。
  if (
    /\b(Seq Scan|Index Scan|Index Only Scan|Bitmap Heap Scan|Bitmap Index Scan|Hash Join|Merge Join)\b/i.test(
      text,
    ) ||
    /\(cost=\d+\.\d+\.\.\d+\.\d+ rows=\d+ width=\d+\)/.test(text)
  ) {
    return {
      ok: false,
      error: '看起来是 PostgreSQL 的执行计划（Seq Scan / cost=...）',
      hint:
        '本工具目前只支持 MySQL / MariaDB 的 EXPLAIN（FORMAT=JSON、传统表格或 FORMAT=TREE）。' +
        'PostgreSQL 的计划格式不同，暂未支持。',
    }
  }

  // 带 SQL 前缀的 JSON（Workbench / Navicat 复制常见）：
  // 例如 "EXPLAIN FORMAT=JSON SELECT ...;\n{ ... }"
  // 策略：如果文本里有 {，就从第一个 { 开始截到最后一个 }（含）再试 JSON。
  const firstBrace = text.indexOf('{')
  if (firstBrace > 0 && !text.startsWith('{')) {
    const lastBrace = text.lastIndexOf('}')
    if (lastBrace > firstBrace) {
      const candidate = text.slice(firstBrace, lastBrace + 1)
      const parsed = parseJsonExplain(candidate, true)
      if (parsed.ok) return parsed
      // 截取后仍失败 → 返回 JSON 错误（比"没识别出表格"更准确）
      return parsed
    }
  }

  // 看起来像 JSON
  if (text.startsWith('{') || text.startsWith('[')) {
    return parseJsonExplain(text)
  }

  // 看起来像表格（含 id / select_type / table 或带边框）
  return parseTableExplain(text)
}

/* ============================================================
   JSON 解析（EXPLAIN FORMAT=JSON）
   ============================================================ */

interface JsonTable {
  table_name?: string
  access_type?: string
  possible_keys?: string[] | string
  key?: string | null
  key_length?: string
  rows_examined_per_scan?: number
  rows_produced_per_join?: number
  filtered?: string | number
  used_columns?: string[]
  attached_condition?: string
  cost_info?: Record<string, unknown>
  using_index?: boolean
  using_filesort?: boolean
  using_temporary_table?: boolean
  using_join_buffer?: string
  attached_subqueries?: JsonTable[]
  materialized_from_subquery?: Record<string, unknown>
  [k: string]: unknown
}

function parseJsonExplain(text: string, strippedPrefix = false): ParseResult {
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (err) {
    const first = (err as Error).message
    return {
      ok: false,
      error: `JSON 解析失败：${first}`,
      hint: strippedPrefix
        ? '已尝试剥掉 SQL 前缀再解析，但 JSON 本身仍不完整（检查括号是否成对、是否漏了结尾）'
        : '确认贴的是 `EXPLAIN FORMAT=JSON ...` 的完整输出（从 { 到 }），不要带 SQL 语句本身',
    }
  }

  const warnings: string[] = []
  const meta: ExplainMeta = { format: 'json', warnings }

  // 允许直接是 query_block，也允许外层包着 { "query_block": ... } 或数组
  const root = pickRoot(doc)
  if (!root) {
    return {
      ok: false,
      error: 'JSON 里没找到 query_block',
      hint: '需要 MySQL 的 `EXPLAIN FORMAT=JSON` 输出；最外层应包含 "query_block"',
    }
  }

  const plan = buildFromQueryBlock(root, meta, warnings)
  return { ok: true, plan, meta }
}

function pickRoot(doc: unknown): Record<string, unknown> | null {
  if (!doc || typeof doc !== 'object') return null
  const o = doc as Record<string, unknown>

  if (o.query_block && typeof o.query_block === 'object') {
    return o as Record<string, unknown>
  }
  // 有时用户只贴了 query_block 的内容（select_id 在根上）
  if ('select_id' in o) return { query_block: o }
  // 数组：取第一个元素
  if (Array.isArray(doc) && doc.length > 0 && typeof doc[0] === 'object') {
    return pickRoot(doc[0])
  }
  return null
}

function buildFromQueryBlock(
  root: Record<string, unknown>,
  meta: ExplainMeta,
  warnings: string[],
): PlanNode {
  const qb = (root.query_block ?? root) as Record<string, unknown>

  meta.selectId = typeof qb.select_id === 'number' ? qb.select_id : undefined
  const costInfo = qb.cost_info as Record<string, unknown> | undefined
  if (costInfo && typeof costInfo.query_cost === 'string') {
    const n = Number(costInfo.query_cost)
    if (Number.isFinite(n)) meta.queryCost = n
  }

  const queryNode: PlanNode = makeNode({
    kind: 'query',
    label: `查询 #${qb.select_id ?? '?'}`,
    rows: 0,
    extra: [],
    children: [],
  })

  // query_block 的子节点可能是 table、nested_loop、ordering_operation、
  // grouping_operation、duplicates_removal、union_result 等
  walkOperation(qb, queryNode, meta, warnings)

  // 如果什么都没解析出来，可能是结构不常见
  if (queryNode.children.length === 0) {
    warnings.push('query_block 里没有识别到 table / nested_loop 等节点')
  }

  return queryNode
}

/** 处理「操作型」节点（排序/分组/嵌套循环/去重/联合）并递归 */
function walkOperation(
  container: Record<string, unknown>,
  parent: PlanNode,
  meta: ExplainMeta,
  warnings: string[],
): void {
  // nested_loop：数组，每一项是 { table } 或 { table, ... }
  if (Array.isArray(container.nested_loop)) {
    const loopNode = makeNode({
      kind: 'operation',
      label: '嵌套循环 JOIN',
      rows: 0,
      extra: [],
      children: [],
    })
    parent.children.push(loopNode)
    for (const item of container.nested_loop as Record<string, unknown>[]) {
      walkOperation(item, loopNode, meta, warnings)
    }
    return
  }

  // ordering_operation / grouping_operation / duplicates_removal / windowing
  const opKeys: Array<[string, string]> = [
    ['ordering_operation', '排序 ORDER BY'],
    ['grouping_operation', '分组 GROUP BY'],
    ['duplicates_removal', '去重 DISTINCT'],
    ['windowing', '窗口函数'],
  ]

  let handledOp = false
  for (const [key, label] of opKeys) {
    const op = container[key]
    if (!op || typeof op !== 'object') continue

    const opObj = op as Record<string, unknown>
    const node = makeNode({
      kind: 'operation',
      label,
      rows: 0,
      extra: [],
      children: [],
    })
    if (opObj.using_temporary_table === true) node.usingTemporaryTable = true
    if (opObj.using_filesort === true) node.usingFilesort = true
    if (typeof opObj.cost_info === 'object' && opObj.cost_info) {
      const ci = opObj.cost_info as Record<string, unknown>
      node.cost = num(ci.prefix_cost) ?? num(ci.sort_cost)
    }

    parent.children.push(node)
    walkOperation(opObj, node, meta, warnings)
    handledOp = true
  }
  if (handledOp) return

  // 普通 table 节点
  if (container.table && typeof container.table === 'object') {
    const tableNode = buildTableNode(container.table as JsonTable, warnings)
    parent.children.push(tableNode)
    // 挂着的子查询（DEPENDENT SUBQUERY 等）
    const attached = (container.table as JsonTable).attached_subqueries
    if (Array.isArray(attached)) {
      for (const sub of attached) {
        if (sub && typeof sub === 'object') {
          walkSubquery(sub as Record<string, unknown>, tableNode, meta, warnings)
        }
      }
    }
    return
  }

  // 数组形态的 children（不常见）
  if (Array.isArray(container.children)) {
    for (const c of container.children as Record<string, unknown>[]) {
      walkOperation(c, parent, meta, warnings)
    }
    return
  }

  // 不认识的键：如果里面有对象，记 warning，不崩
  const known = new Set([
    'select_id',
    'cost_info',
    'table',
    'nested_loop',
    'ordering_operation',
    'grouping_operation',
    'duplicates_removal',
    'windowing',
    'attached_subqueries',
    'optimized_away_subqueries',
    'message',
    'query_block',
  ])
  for (const k of Object.keys(container)) {
    if (known.has(k)) continue
    const v = container[k]
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      // 可能是未覆盖的操作节点（如 union_result）；递归处理里面的 table
      if ('table' in v || 'nested_loop' in v || 'query_block' in v) {
        walkOperation(v as Record<string, unknown>, parent, meta, warnings)
      }
    }
  }
}

function walkSubquery(
  sub: Record<string, unknown>,
  parent: PlanNode,
  meta: ExplainMeta,
  warnings: string[],
): void {
  const qb = (sub.query_block ?? sub) as Record<string, unknown>
  const node = makeNode({
    kind: 'operation',
    label: `子查询 #${qb.select_id ?? '?'}`,
    rows: 0,
    extra: [],
    children: [],
  })
  parent.children.push(node)
  walkOperation(qb, node, meta, warnings)
}

function buildTableNode(t: JsonTable, warnings: string[]): PlanNode {
  const rows = num(t.rows_examined_per_scan) ?? 0
  const possibleKeys = toKeyList(t.possible_keys)
  const key = typeof t.key === 'string' && t.key ? t.key : null

  if (!t.table_name) {
    warnings.push('有一个 table 节点缺少 table_name')
  }

  const extra: string[] = []
  if (t.using_index === true) extra.push('Using index')
  if (t.using_join_buffer) extra.push(`Using join buffer (${t.using_join_buffer})`)
  if (t.using_filesort === true) extra.push('Using filesort')
  if (t.using_temporary_table === true) extra.push('Using temporary')

  const node = makeNode({
    kind: 'table',
    label: t.table_name ?? '(子查询结果)',
    tableName: t.table_name,
    accessType: typeof t.access_type === 'string' ? t.access_type : undefined,
    possibleKeys,
    key,
    keyLength: typeof t.key_length === 'string' ? t.key_length : undefined,
    rows,
    filtered: num(t.filtered),
    usedColumns: Array.isArray(t.used_columns) ? t.used_columns : [],
    attachedCondition: typeof t.attached_condition === 'string' ? t.attached_condition : undefined,
    extra,
    usingFilesort: t.using_filesort === true,
    usingTemporaryTable: t.using_temporary_table === true,
    cost: t.cost_info ? num(t.cost_info.prefix_cost) : undefined,
    children: [],
  })
  return node
}

function toKeyList(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string')
  if (typeof v === 'string' && v) return v.split(',').map((s) => s.trim()).filter(Boolean)
  return []
}

function num(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string') {
    const n = Number(v)
    if (Number.isFinite(n)) return n
  }
  return undefined
}

/* ============================================================
   MySQL 8 树格式解析（EXPLAIN FORMAT=TREE / EXPLAIN ANALYZE）

   形态：
     -> Nested loop inner join  (cost=4.70 rows=10)
         -> Table scan on t1  (cost=0.85 rows=10)
         -> Filter: (t1.a > 1)  (cost=0.35 rows=1) (actual time=0.05..0.05 rows=0 loops=1)

   缩进 4 空格 = 下一层。每行以 `-> ` 开头。
   解析出的节点挂进统一 PlanNode 树（kind=operation/table），
   这样诊断、评分、展示都不用另起一套。
   ============================================================ */


function parseTreeExplain(text: string): ParseResult {
  const warnings: string[] = []
  const meta: ExplainMeta = { format: 'tree', warnings }

  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)
  const nodes: Array<{ indent: number; node: PlanNode }> = []
  let anyActual = false

  for (const line of lines) {
    // 缩进：`->` 前的空格数
    const m = line.match(/^(\s*)->\s+(.*)$/)
    if (!m) continue
    const indent = m[1]!.length
    const rest = m[2]!.trim()
    if (!rest) continue

    const node = parseTreeNodeLine(rest, warnings)
    if (node.actual) anyActual = true
    nodes.push({ indent, node })
  }

  if (nodes.length === 0) {
    return {
      ok: false,
      error: '识别到树格式，但没有解析出任何节点',
      hint: '确认贴的是 `EXPLAIN FORMAT=TREE` / `EXPLAIN ANALYZE` 的输出（每行以 -> 开头）',
    }
  }

  // 用缩进建树：维护一条「祖先栈」
  const root = makeNode({
    kind: 'query',
    label: '执行计划（树）',
    rows: 0,
    extra: [],
    children: [],
  })

  const stack: Array<{ indent: number; node: PlanNode }> = [{ indent: -1, node: root }]

  for (const item of nodes) {
    while (stack.length > 1 && stack[stack.length - 1]!.indent >= item.indent) {
      stack.pop()
    }
    const parent = stack[stack.length - 1]!.node
    parent.children.push(item.node)
    stack.push(item)
  }

  meta.analyzed = anyActual
  return { ok: true, plan: root, meta }
}

/** 解析一个树节点行：`Table scan on t1  (cost=0.85 rows=10) (actual time=0.05..0.05 rows=0 loops=1)` */
function parseTreeNodeLine(rest: string, warnings: string[]): PlanNode {
  // 拆出末尾的两组括号：cost 和 actual
  let body = rest

  const actualMatch = body.match(/\(actual time=([\d.]+)\.\.([\d.]+)\s+rows=(\d+|[\d.]+)\s+loops=(\d+)\)\s*$/)
  if (actualMatch) {
    body = body.slice(0, actualMatch.index).trim()
  }

  const costMatch = body.match(/\(cost=([\d.]+)(?:\.\.([\d.]+))?\s+rows=([\d.]+)(?:\s+width=(\d+))?\)\s*$/)
  if (costMatch) {
    body = body.slice(0, costMatch.index).trim()
  }

  const cost = costMatch ? Number(costMatch[1]) : undefined
  const estRows = costMatch ? Number(costMatch[3]) : 0

  const actual = actualMatch
    ? {
        firstMs: Number(actualMatch[1]),
        lastMs: Number(actualMatch[2]),
        rows: Number(actualMatch[3]),
        loops: Number(actualMatch[4]),
      }
    : undefined

  // 从节点描述推断类型与表名
  const lower = body.toLowerCase()
  let kind: PlanNode['kind'] = 'operation'
  let accessType: string | undefined
  let tableName: string | undefined
  let key: string | null = null

  const onTable = body.match(/\bon\s+([A-Za-z_][\w$]*)/)
  if (onTable) tableName = onTable[1]

  if (/table scan on/.test(lower)) {
    kind = 'table'
    accessType = 'ALL'
  } else if (/index scan on|covering index scan on|index only scan on/.test(lower)) {
    kind = 'table'
    accessType = 'index'
  } else if (/index range scan on/.test(lower)) {
    kind = 'table'
    accessType = 'range'
  } else if (/index lookup on|single-row index lookup/.test(lower)) {
    kind = 'table'
    accessType = 'ref'
  } else if (/constant row from/.test(lower)) {
    kind = 'table'
    accessType = 'const'
  } else if (/full-text index search/.test(lower)) {
    kind = 'table'
    accessType = 'fulltext'
  }

  // 用到的索引：`using PRIMARY` / `using idx_user`
  const usingMatch = body.match(/\busing\s+([A-Za-z_][\w$]*)/i)
  if (usingMatch) key = usingMatch[1]!

  // 排序 / 临时表 / join buffer 在树里的写法
  const usingFilesort = /using filesort|sort row|sort/i.test(body)
  const usingTemporaryTable = /using temporary|temporary table/i.test(body)
  const extra: string[] = []
  if (/filesort/i.test(body)) extra.push('Using filesort')
  if (/temporary/i.test(body)) extra.push('Using temporary')
  if (/using join buffer|hash join|nested loop/i.test(body)) extra.push('Using join buffer')

  if (!body) {
    warnings.push('有一个树节点没有描述文本')
  }

  return makeNode({
    kind,
    label: tableName ?? body.slice(0, 80),
    tableName,
    accessType,
    possibleKeys: [],
    key,
    rows: estRows,
    extra,
    usingFilesort,
    usingTemporaryTable,
    cost,
    actual,
    children: [],
  })
}

/* ============================================================
   表格解析（EXPLAIN 传统输出）

   兼容：
   - MySQL ASCII 边框：| id | select_type | table | ...
   - tab 分隔（mysql -t / -B 输出）
   - 多行（多个 select_id）
   ============================================================ */

const TABLE_COLS = [
  'id',
  'select_type',
  'table',
  'partitions',
  'type',
  'possible_keys',
  'key',
  'key_len',
  'ref',
  'rows',
  'filtered',
  'Extra',
]

function parseTableExplain(text: string): ParseResult {
  const warnings: string[] = []
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0)

  // 找表头行
  const headerIdx = lines.findIndex((l) => {
    const lower = l.toLowerCase()
    return lower.includes('select_type') && (lower.includes('table') || lower.includes('rows'))
  })

  if (headerIdx === -1) {
    return {
      ok: false,
      error: '没识别出 EXPLAIN 表格',
      hint:
        '支持两种输入：① `EXPLAIN FORMAT=JSON SELECT ...` 的 JSON；' +
        '② `EXPLAIN SELECT ...` 的表格（需含 select_type / table 表头）',
    }
  }

  // 解析表头列名
  const headerCols = splitRow(lines[headerIdx]!)
  const colIndex = new Map<string, number>()
  headerCols.forEach((c, i) => {
    const key = c.toLowerCase()
    if (key) colIndex.set(key, i)
  })

  const required = ['id', 'select_type', 'table', 'type', 'rows']
  const missing = required.filter((k) => !colIndex.has(k))
  if (missing.length > 0) {
    return {
      ok: false,
      error: `表格缺少必需的列：${missing.join(', ')}`,
      hint: '请贴完整的 EXPLAIN 输出（包含 id/select_type/table/type/rows/Extra 等列）',
    }
  }

  // 解析数据行
  const rows: Record<string, string>[] = []
  for (let i = headerIdx + 1; i < lines.length; i++) {
    const line = lines[i]!
    const cells = splitRow(line)
    if (cells.length < 3) continue
    if (/^[+\-=| ]+$/.test(line)) continue // 分隔行

    const row: Record<string, string> = {}
    for (const [name, idx] of colIndex) {
      row[name] = (cells[idx] ?? '').trim()
    }
    // 跳过空行
    if (!row.id && !row.table) continue
    rows.push(row)
  }

  if (rows.length === 0) {
    return {
      ok: false,
      error: '表头识别到了，但没有数据行',
      hint: '确认 EXPLAIN 输出里确实有结果行（不要只贴表头）',
    }
  }

  // 构建计划：按 select_id 分组（一般 1 行 = 1 个 table）
  const queryNode = makeNode({
    kind: 'query',
    label: `查询 #${rows[0]!.id || '1'}`,
    rows: 0,
    extra: [],
    children: [],
  })

  const meta: ExplainMeta = { format: 'table', warnings, selectId: Number(rows[0]!.id) || 1 }

  // 构建计划。表格格式里 select_type 决定「这是主查询还是子查询」：
  //   SIMPLE / PRIMARY                → 主查询的表，多表 = 嵌套循环 JOIN
  //   DEPENDENT SUBQUERY / SUBQUERY / UNION / DERIVED / MATERIALIZED …
  //                                   → 子查询节点，不要混进 JOIN
  // 踩过的坑：最初把所有行都塞进一个「嵌套循环 JOIN」，结果
  // `PRIMARY` + `DEPENDENT SUBQUERY` 两行被画成 JOIN —— 语义完全错了。
  const tableNodes: PlanNode[] = rows.map((row) => {
    const extraRaw = row.extra ?? ''
    const extra: string[] = extraRaw
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean)
    const possibleKeys = (row.possible_keys ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== 'NULL')
    const key = row.key && row.key !== 'NULL' ? row.key : null
    const rowsNum = Number(row.rows)
    const selectType = (row.select_type ?? '').trim().toUpperCase()

    return makeNode({
      kind: 'table',
      label: row.table || '(结果)',
      tableName: row.table && row.table !== 'NULL' ? row.table : undefined,
      selectType: selectType || undefined,
      accessType: row.type || undefined,
      possibleKeys,
      key,
      keyLength: row.key_len && row.key_len !== 'NULL' ? row.key_len : undefined,
      rows: Number.isFinite(rowsNum) ? rowsNum : 0,
      filtered: row.filtered !== undefined && row.filtered !== 'NULL' ? Number(row.filtered) : undefined,
      usedColumns: [],
      extra,
      usingFilesort: /filesort/i.test(extraRaw),
      usingTemporaryTable: /temporary/i.test(extraRaw),
      children: [],
    })
  })

  const isSubqueryType = (st?: string) => Boolean(st && /SUBQUERY|UNION|DERIVED|MATERIALIZED/i.test(st))

  const mainTables = tableNodes.filter((t) => !isSubqueryType(t.selectType))
  const subTables = tableNodes.filter((t) => isSubqueryType(t.selectType))

  if (mainTables.length === 1) {
    queryNode.children.push(mainTables[0]!)
  } else if (mainTables.length > 1) {
    const loopNode = makeNode({
      kind: 'operation',
      label: '嵌套循环 JOIN',
      rows: 0,
      extra: [],
      children: [],
    })
    loopNode.children.push(...mainTables)
    queryNode.children.push(loopNode)
  }

  // 子查询：按 (select_id, select_type) 分组挂成「子查询」节点
  const subGroups = new Map<string, { selectType: string; tables: PlanNode[] }>()
  for (const t of subTables) {
    const id = t.selectType ?? ''
    const key = id
    const g = subGroups.get(key) ?? { selectType: id, tables: [] }
    g.tables.push(t)
    subGroups.set(key, g)
  }
  for (const [key, g] of subGroups) {
    const subNode = makeNode({
      kind: 'operation',
      label: `子查询（${key}）`,
      selectType: g.selectType,
      rows: 0,
      extra: [],
      children: g.tables,
    })
    queryNode.children.push(subNode)
  }

  return { ok: true, plan: queryNode, meta }
}

/** 把一行拆成单元格：支持 ASCII 边框 `| a | b |` 与 tab 分隔 */
function splitRow(line: string): string[] {
  const trimmed = line.trim()
  if (trimmed.startsWith('|')) {
    return trimmed
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((s) => s.trim())
  }
  if (trimmed.includes('\t')) {
    return trimmed.split('\t').map((s) => s.trim())
  }
  // 多个空格分隔（小心 Extra 里本身有空格——只用于表头识别，够用）
  return trimmed.split(/\s{2,}/).map((s) => s.trim())
}

/* ============================================================
   公共：构造节点
   ============================================================ */
function makeNode(partial: Partial<PlanNode> & { kind: PlanNode['kind']; label: string }): PlanNode {
  return {
    id: nextId(),
    kind: partial.kind,
    label: partial.label,
    tableName: partial.tableName,
    selectType: partial.selectType,
    accessType: partial.accessType,
    possibleKeys: partial.possibleKeys ?? [],
    key: partial.key ?? null,
    keyLength: partial.keyLength,
    rows: partial.rows ?? 0,
    filtered: partial.filtered,
    usedColumns: partial.usedColumns ?? [],
    attachedCondition: partial.attachedCondition,
    extra: partial.extra ?? [],
    usingFilesort: partial.usingFilesort ?? false,
    usingTemporaryTable: partial.usingTemporaryTable ?? false,
    cost: partial.cost,
    actual: partial.actual,
    totalRows: partial.totalRows,
    children: partial.children ?? [],
  }
}

/* ============================================================
   遍历工具
   ============================================================ */

export function walkPlan(
  node: PlanNode,
  visit: (node: PlanNode, depth: number, parent: PlanNode | null) => void,
  parent: PlanNode | null = null,
  depth = 0,
): void {
  visit(node, depth, parent)
  for (const c of node.children) walkPlan(c, visit, node, depth + 1)
}

export function countNodes(node: PlanNode): number {
  let n = 1
  for (const c of node.children) n += countNodes(c)
  return n
}

/** 所有 table 类型的节点 */
export function collectTables(node: PlanNode): PlanNode[] {
  const out: PlanNode[] = []
  walkPlan(node, (n) => {
    if (n.kind === 'table') out.push(n)
  })
  return out
}

export { TABLE_COLS }


