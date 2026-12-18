/* ============================================================
   EXPLAIN 透镜 · 诊断引擎

   设计原则（每条都要能扛面试追问）：
   1. 每条诊断必须引用计划里的**具体字段**作为证据
   2. 有「修复」也要有「验证」——改完怎么知道好了
   3. 评分不是玄学：扣分项可枚举、可解释
   ============================================================ */

import type { Diagnostic, Diagnosis, PlanNode } from './types.ts'
import { ACCESS_LABEL } from './types.ts'
import { walkPlan } from './parser.ts'

/** 扫描行数阈值：一条查询估算扫描超过这个数就值得警惕 */
const ROWS_WARN = 1_000
const ROWS_CRITICAL = 100_000

export function diagnose(plan: PlanNode): Diagnosis {
  const diagnostics: Diagnostic[] = []

  walkPlan(plan, (node) => {
    /* ---------- 排序 / 临时表：对任何节点都检查 ----------
       踩过的坑：最初只在「操作节点」分支检查 filesort，
       结果表格输入时（Using filesort 在 table 节点的 Extra 里）完全漏报。
       测试抓到后改成对两种节点都检查。 */
    if (node.usingFilesort) {
      diagnostics.push({
        rule: 'filesort',
        severity: 'warning',
        title: '文件排序（Using filesort）',
        nodeId: node.id,
        nodeLabel: node.label,
        evidence: `节点「${node.label}」标记了 using_filesort`,
        why:
          'ORDER BY 的列没有可用的有序索引，MySQL 只能把所有行取出来在内存/磁盘上排序。' +
          '数据量小时无感，数据量一大就会慢到离谱，而且排序有内存上限，超了会落盘。',
        fix:
          '给 ORDER BY 的列建联合索引，并把 WHERE 里的等值条件列放在索引最前面；' +
          '例如 `WHERE status = 1 ORDER BY created_at` → 建 `(status, created_at)`。' +
          '如果分页只看很少几行，也可以加 `LIMIT` 配合索引提前结束。',
        verify:
          '重新 EXPLAIN，Extra 里不再出现 `Using filesort`；确认 key 用上了新索引。',
      })
    }
    if (node.usingTemporaryTable) {
      diagnostics.push({
        rule: 'temporary-table',
        severity: 'warning',
        title: '使用临时表（Using temporary）',
        nodeId: node.id,
        nodeLabel: node.label,
        evidence: `节点「${node.label}」标记了 using_temporary_table`,
        why:
          'GROUP BY / DISTINCT 的中间结果没法用索引直接得到，MySQL 先建一张临时表存中间结果，' +
          '排序或聚合后再读出。临时表可能落盘，数据量大时是明显瓶颈。',
        fix:
          '让 GROUP BY 的列走上索引（联合索引按「等值列 + 分组列」顺序）；' +
          '如果只是去重，检查 `SELECT DISTINCT` 是否可以用 `EXISTS` 或索引覆盖代替；' +
          'MySQL 8 可尝试 `GROUP BY` 使用索引有序性（Extra 出现 `Using index for group-by`）。',
        verify: '重新 EXPLAIN，Extra 不再出现 `Using temporary`；或出现 `Using index for group-by`。',
      })
    }

    if (node.kind !== 'table') {
      return
    }

    const tableName = node.tableName ?? node.label
    const access = (node.accessType ?? '').toUpperCase()

    /* ---------- 1. 全表扫描 ---------- */
    if (access === 'ALL') {
      // 三级分档：小表（< ROWS_WARN）只是提示，别过度优化；
      // 中等 warning；大表（>= ROWS_CRITICAL）critical。
      const tier =
        node.rows >= ROWS_CRITICAL ? 'critical' : node.rows >= ROWS_WARN ? 'warning' : 'info'
      const title =
        tier === 'critical'
          ? '全表扫描，且估算行数很大'
          : tier === 'warning'
            ? '全表扫描'
            : '小表全表扫描（通常无需优化）'
      diagnostics.push({
        rule: 'full-table-scan',
        severity: tier,
        title,
        nodeId: node.id,
        nodeLabel: tableName,
        evidence: `type=ALL，rows=${node.rows}`,
        why:
          `对 \`${tableName}\` 做的是全表扫描（type=ALL，即「${ACCESS_LABEL.ALL}」）：` +
          'MySQL 要逐行读整张表再过滤，而不是通过索引直接定位。表越大越慢，' +
          `行数估算已经到 ${node.rows.toLocaleString()}` +
          (tier === 'info'
            ? '——不过这个规模很小，全表扫描往往比走索引还快，**别过度优化**。'
            : '，说明优化器认为这张表不小。') +
          (node.attachedCondition
            ? `过滤条件在 \`${node.attachedCondition}\` —— 这也是为什么它需要逐行判断。`
            : ''),
        fix:
          tier === 'info'
            ? '通常不需要改。如果这张表以后会涨到几万行以上，再考虑给过滤列加索引。'
            : node.possibleKeys.length > 0
              ? `possible_keys 里有候选索引（${node.possibleKeys.join(', ')}）但没被选中 —— ` +
                '原因和排查步骤见下面「有候选索引但优化器没用」那张卡，这里不重复。'
              : '给 WHERE / JOIN 用到的过滤列建索引；联合索引按「等值条件列在前，范围条件列在后」。',
        verify:
          '重新 EXPLAIN，type 应变成 `ref` / `range` / `eq_ref`（不再是 ALL），' +
          '且 key 显示用了新建的索引、rows 明显下降。',
      })
    }

    /* ---------- 2. 全索引扫描 ---------- */
    if (access === 'INDEX') {
      diagnostics.push({
        rule: 'full-index-scan',
        severity: node.rows >= ROWS_CRITICAL ? 'warning' : 'info',
        title: '全索引扫描（type=index）',
        nodeId: node.id,
        nodeLabel: tableName,
        evidence: `type=index，rows=${node.rows}`,
        why:
          '`type=index` 是「扫描整棵索引树」，不是走索引快速查找。' +
          '它通常比全表扫描快（只读索引，不读数据行），但仍然是 O(索引大小) 的线性扫描，' +
          '和 `ALL` 一样吃行数。常出现在 `ORDER BY` 恰好命中索引、但没有过滤条件时。',
        fix:
          '如果本意是加过滤条件，补齐 WHERE 并让它和索引匹配；' +
          '如果只是按索引顺序取前几行，加 `LIMIT` 让优化器提前结束；' +
          '确认不是 `SELECT *` 导致不必要的索引遍历。',
        verify: '重新 EXPLAIN，type 不再是 `index`（能变成 `range` / `ref` 更好）。',
      })
    }

    /* ---------- 3. 有候选索引却没用上 ---------- */
    if (access === 'ALL' && node.possibleKeys.length > 0 && !node.key) {
      diagnostics.push({
        rule: 'unused-possible-key',
        severity: 'warning',
        title: '有候选索引但优化器没用',
        nodeId: node.id,
        nodeLabel: tableName,
        evidence: `possible_keys=[${node.possibleKeys.join(', ')}]，key=NULL`,
        why:
          `优化器评估过这些索引（${node.possibleKeys.join(', ')}），但最终一个都没选。` +
          '常见原因：① 列类型不匹配导致**隐式类型转换**（比如 VARCHAR 列传数字）；' +
          '② 条件列被函数包裹（`DATE(created_at) = ...`），索引失效；' +
          '③ 统计信息过期，优化器误判索引选择率；④ 表太小，全表扫反而更快。',
        fix:
          '先检查条件列的类型、字符集、排序规则是否和索引一致；把列从函数里拆出来；' +
          '统计信息过期就 `ANALYZE TABLE <表>`；' +
          '若确实是小表，全表扫描也无所谓——**别过度优化**。',
        verify:
          '`ANALYZE TABLE` 后重新 EXPLAIN；若 type 变成 `ref`/`range` 且 key 有值，说明修好了。',
      })
    }

    /* ---------- 4. 回表 / 二级索引代价 ---------- */
    if ((access === 'REF' || access === 'RANGE') && node.rows >= ROWS_CRITICAL) {
      diagnostics.push({
        rule: 'high-rows-ref',
        severity: 'warning',
        title: `索引扫描行数偏大（type=${node.accessType}）`,
        nodeId: node.id,
        nodeLabel: tableName,
        evidence: `type=${node.accessType}，rows=${node.rows}，key=${node.key ?? 'NULL'}`,
        why:
          `虽然走了索引（type=${node.accessType}），但估算要扫描 ${node.rows.toLocaleString()} 行。` +
          '如果走的是二级索引，每一行还要**回表**去主键索引取完整数据，代价可能比想象中大。' +
          (node.extra.includes('Using index')
            ? '不过 Extra 显示是覆盖索引（Using index），能避免回表，这点较好。'
            : 'Extra 里没有 `Using index`，说明不是覆盖索引，存在回表。'),
        fix:
          '① 把 SELECT 需要的列一起放进联合索引，做成**覆盖索引**，避免回表；' +
          '② 检查过滤条件是否足够窄（索引选择率如何），给更精确的列加索引；' +
          '③ 如果 rows 只是估算，先 `ANALYZE TABLE` 更新统计信息再看。',
        verify:
          '重新 EXPLAIN：rows 显著下降，或 Extra 出现 `Using index`（覆盖索引生效）。',
      })
    }

    /* ---------- 5. 行数类提示（兜底）---------- */
    if (node.rows >= ROWS_CRITICAL && access !== 'ALL' && access !== 'INDEX' && access !== 'REF' && access !== 'RANGE') {
      diagnostics.push({
        rule: 'large-scan',
        severity: 'warning',
        title: '扫描行数偏大',
        nodeId: node.id,
        nodeLabel: tableName,
        evidence: `rows=${node.rows}，type=${node.accessType ?? '未知'}`,
        why: `该节点估算扫描 ${node.rows.toLocaleString()} 行，不论访问方式如何，这都值得检查。`,
        fix: '检查过滤条件是否精确；确认索引是否覆盖了过滤列。',
        verify: '重新 EXPLAIN 确认 rows 明显下降。',
      })
    }

    /* ---------- 6. join buffer ---------- */
    if (node.extra.some((e) => /Using join buffer/i.test(e))) {
      diagnostics.push({
        rule: 'join-buffer',
        severity: 'warning',
        title: 'JOIN 用了 join buffer（无可用索引）',
        nodeId: node.id,
        nodeLabel: tableName,
        evidence: `Extra 含「${node.extra.find((e) => /join buffer/i.test(e))}」`,
        why:
          '被驱动的表在被连接列上没有可用索引，只能用 nested loop + join buffer 把行先缓存起来' +
          '逐批比较。这是**被驱动表没有索引**的典型信号。',
        fix:
          '为 JOIN 的连接列（ON 里的等值列）建索引；' +
          '同时确认连接列的类型和字符集一致（不一致会导致索引失效）。',
        verify: '重新 EXPLAIN，Extra 中不再出现 `Using join buffer`。',
      })
    }
  })

  /* ============================================================
     EXPLAIN ANALYZE 专属：估算 vs 实际（SQL-2）
     这是 EXPLAIN ANALYZE 最有价值的信号——统计信息不准时，
     优化器会按错误的行数估算选错计划。
     阈值：实际 rows / 估算 rows ≥ 10 或 ≤ 0.1（差一个数量级）。
     ============================================================ */
  walkPlan(plan, (node) => {
    if (!node.actual || node.rows <= 0) return
    const est = node.rows
    const act = node.actual.rows
    // actual rows 是按 loops 均摊还是总？MySQL 的 actual rows 是「每次循环」的均值
    const ratio = act / est
    if (ratio >= 10 || (act <= est / 10 && act >= 0)) {
      const under = ratio >= 10
      diagnostics.push({
        rule: 'estimate-mismatch',
        severity: 'warning',
        title: under ? '统计信息偏差：实际行数远多于估算' : '统计信息偏差：实际行数远少于估算',
        nodeId: node.id,
        nodeLabel: node.label,
        evidence: `估算 rows=${est}，实际 rows=${act}（${under ? '实际是估算的 ' + ratio.toFixed(1) + ' 倍' : '实际只有估算的 ' + (ratio * 100).toFixed(0) + '%'}）`,
        why:
          `优化器估算这个节点会返回 ${est} 行，实际执行返回了 ${act} 行——` +
          '两者差了一个数量级。**计划是基于错误估算选出来的**（优化器按估算行数决定走索引还是全表、JOIN 谁先谁后）。' +
          '常见原因：表统计信息过期、数据分布倾斜（某列取值极不均匀）、或某列有大量 NULL。',
        fix:
          '① `ANALYZE TABLE <表>` 更新统计信息；' +
          '② 如果数据倾斜严重，考虑给该列建直方图（MySQL 8 的 `ANALYZE TABLE ... UPDATE HISTOGRAM`）或改写查询让条件更精确；' +
          '③ 若统计信息没问题但估算仍偏差大，那可能是条件里用了函数/隐式转换导致选择性估算失真。',
        verify:
          '重新 `EXPLAIN ANALYZE`：估算 rows 与实际 rows 应落在同一数量级（ratio < 10）。',
      })
    }
  })

  // 去重：同一个 (rule, nodeId) 只保留一条
  const seen = new Set<string>()
  const uniq = diagnostics.filter((d) => {
    const k = `${d.rule}:${d.nodeId}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  })

  // 排序：critical → warning → info
  const order = { critical: 0, warning: 1, info: 2 }
  uniq.sort((a, b) => order[a.severity] - order[b.severity])

  const { score, rating, ratingLabel, summary } = scoreDiagnosis(uniq)

  return { diagnostics: uniq, score, rating, ratingLabel, summary }
}

/* ============================================================
   评分：扣分规则可枚举、可解释
   ============================================================ */
function scoreDiagnosis(diagnostics: Diagnostic[]): {
  score: number
  rating: Diagnosis['rating']
  ratingLabel: string
  summary: string
} {
  let score = 100
  let critical = 0
  let warning = 0

  for (const d of diagnostics) {
    if (d.severity === 'critical') {
      score -= 30
      critical++
    } else if (d.severity === 'warning') {
      score -= 10
      warning++
    } else {
      score -= 2
    }
  }

  score = Math.max(0, Math.min(100, score))

  let rating: Diagnosis['rating']
  let ratingLabel: string
  if (score >= 85) {
    rating = 'good'
    ratingLabel = '健康'
  } else if (score >= 55) {
    rating = 'ok'
    ratingLabel = '有优化空间'
  } else {
    rating = 'bad'
    ratingLabel = '需要优化'
  }

  let summary: string
  if (critical > 0 && warning > 0) {
    summary = `发现 ${critical} 个严重问题、${warning} 个警告，建议优先处理严重项。`
  } else if (critical > 0) {
    summary = `发现 ${critical} 个严重问题，建议优先处理。`
  } else if (warning > 0) {
    summary = `没有严重问题，但有 ${warning} 处可以优化。`
  } else if (diagnostics.length > 0) {
    summary = `整体健康，只有 ${diagnostics.length} 条提示。`
  } else {
    summary = '没有发现明显问题：访问方式合理，也没走文件排序或临时表。'
  }

  return { score, rating, ratingLabel, summary }
}

/**
 * 分数的扣分规则说明（用于界面上的 hover 提示）。
 * 与上面 scoreDiagnosis 的逻辑一致，改一处必须改另一处（测试会盯）。
 */
export const SCORE_RULES = '每条严重问题 −30 分，每条警告 −10 分，每条提示 −2 分；最低 0 分。'


