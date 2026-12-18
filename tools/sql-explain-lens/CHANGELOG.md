# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.0] - 2026-12-18

首个可用版本，已上线。**旗舰项目**。

### Added

- **两种 EXPLAIN 输入**：
  - `EXPLAIN FORMAT=JSON`（推荐，信息最全）
  - 传统表格（ASCII 边框 / tab 分隔 / 多行）
- **执行计划树**：构建 `query_block → ordering/grouping → nested_loop → table` 结构，
  支持 `attached_subqueries`、`windowing`、`duplicates_removal`
- **诊断引擎 7 条规则**：
  - `full-table-scan`（按 rows 三档分级：info / warning / critical）
  - `full-index-scan`、`unused-possible-key`、`high-rows-ref`
  - `large-scan`、`filesort`、`temporary-table`、`join-buffer`
- **每条诊断四段**：证据 / 为什么会慢 / 怎么改 / 怎么确认改好了
- **健康分**：可枚举的扣分规则（critical −30 / warning −10 / info −2），
  评级：健康 / 有优化空间 / 需要优化
- **节点明细表**：表 / 访问方式 / 索引 / 扫描行数 / 候选索引 / Extra
- **内置示例**：全表扫描 + 排序、健康的索引查询、表格格式
- 移动端适配、无 console 错误

### Technical

- 27 个单元测试（JSON 解析、表格解析、各诊断分支、评分、错误路径）
- 20 项 Playwright 端到端测试
- 纯静态部署（零后端），产物 254KB / gzip 80KB
- 拆分为 `types.ts` / `parser.ts` / `diagnose.ts` 三个模块

### Fixed（开发中踩的坑）

- `filesort` 只在操作节点检查 → 表格格式输入的 `Using filesort` 在 table 节点 Extra 里被漏报
- `ROWS_WARN` 定义未使用 → 任意全表扫描都报 critical（会教人过度优化），
  改为三级分档，小表明确提示"别过度优化"
- ESM 下相对 import 必须带 `.ts` 扩展名
- 测试数据 rows=1000 与 critical 阈值不匹配 → 把数据改真实（20 万），而不是放松阈值

### Known Limitations

- **只支持 MySQL**（PostgreSQL / SQLite 计划格式不同，见 spec 否决记录）
- 不连数据库执行（需自己贴 EXPLAIN 输出）
- 不解析 `EXPLAIN ANALYZE` 的实际执行耗时（可后续加）
- 诊断基于计划估算，不是真实运行时数据；统计信息过期时结论可能不准
- 不自动生成/执行索引 DDL（只给建议）