/* ============================================================
   EXPLAIN 透镜 · 类型定义

   统一模型：无论输入是 MySQL 的表格还是 FORMAT=JSON，
   都归一化成同一棵 PlanNode 树，诊断引擎只面向这棵树。
   ============================================================ */

export type Severity = 'critical' | 'warning' | 'info'

export type AccessType =
  | 'ALL'
  | 'index'
  | 'range'
  | 'ref'
  | 'eq_ref'
  | 'const'
  | 'system'
  | 'fulltext'
  | 'ref_or_null'
  | 'index_merge'
  | 'unique_subquery'
  | 'index_subquery'
  | string

export interface PlanNode {
  id: string
  kind: 'query' | 'operation' | 'table'
  /** 展示用标签：表名，或「排序 (ORDER BY)」这类操作名 */
  label: string
  tableName?: string
  /** 表格格式的 select_type（SIMPLE / PRIMARY / DEPENDENT SUBQUERY / SUBQUERY / UNION ...） */
  selectType?: string
  accessType?: AccessType
  possibleKeys: string[]
  key: string | null
  keyLength?: string
  /** 估算扫描行数（rows_examined_per_scan） */
  rows: number
  /** 过滤后保留百分比（0–100） */
  filtered?: number
  usedColumns: string[]
  attachedCondition?: string
  extra: string[]
  usingFilesort: boolean
  usingTemporaryTable: boolean
  /** 该节点代价（read_cost / prefix_cost） */
  cost?: number
  /** EXPLAIN ANALYZE 的实测值（actual time=A..B rows=R loops=L） */
  actual?: {
    /** 实际返回行数 */
    rows: number
    /** 循环次数 */
    loops: number
    /** 首行耗时 ms */
    firstMs: number
    /** 末行耗时 ms */
    lastMs: number
  }
  /** 累积扫描行数（JOIN 时 = 父累积 × rows × filtered/100；见 SQL-3） */
  totalRows?: number
  children: PlanNode[]
}

export interface ExplainMeta {
  format: 'json' | 'table' | 'tree'
  queryCost?: number
  selectId?: number
  selectType?: string
  /** 解析时跳过的行数 / 警告 */
  warnings: string[]
  /** 是否为 EXPLAIN ANALYZE（带实际耗时） */
  analyzed?: boolean
}

export interface ParseSuccess {
  ok: true
  plan: PlanNode
  meta: ExplainMeta
}

export interface ParseFailure {
  ok: false
  error: string
  hint?: string
}

export type ParseResult = ParseSuccess | ParseFailure

export interface Diagnostic {
  rule: string
  severity: Severity
  title: string
  nodeId: string
  nodeLabel: string
  /** 来自计划的直接证据，如 "type=ALL, rows=1000" */
  evidence: string
  why: string
  fix: string
  verify: string
}

export interface Diagnosis {
  diagnostics: Diagnostic[]
  /** 0–100，越高越好 */
  score: number
  rating: 'good' | 'ok' | 'bad'
  ratingLabel: string
  /** 一句话结论 */
  summary: string
}

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: '严重',
  warning: '警告',
  info: '提示',
}

export const SEVERITY_COLOR: Record<Severity, string> = {
  critical: 'var(--sc-danger)',
  warning: 'var(--sc-warning)',
  info: 'var(--sc-accent)',
}

export const ACCESS_LABEL: Record<string, string> = {
  ALL: '全表扫描',
  index: '全索引扫描',
  range: '范围扫描',
  ref: '非唯一索引查找',
  eq_ref: '唯一索引查找',
  const: '常量查找',
  system: '系统表',
  fulltext: '全文索引',
  ref_or_null: '索引查找含 NULL',
  index_merge: '索引合并',
  unique_subquery: '子查询唯一查找',
  index_subquery: '子查询索引查找',
}
