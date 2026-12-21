# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.2] - 2026-12-18

**整站体检 P0 修复**（提交 `95dce47`，工时并入 `docs/耗时台账.md`「全站 v1.1」行）。
> 本条目为 2026-12-19 补记，原因同 ddl-board 0.1.2。

### Added

- **MySQL 8 树格式解析**（`EXPLAIN FORMAT=TREE` / `EXPLAIN ANALYZE`）：
  之前只认 JSON 和传统表格，树格式输入整段解析失败
- 不支持的输入现在给出明确引导：「本工具目前只支持 MySQL / MariaDB 的 EXPLAIN
  （FORMAT=JSON、传统表格或 FORMAT=TREE）」，不再输出半截结果

### Fixed

- **actual rows 语义**：MySQL 的 actual rows 是「每次循环」的均值而非总数，
  按 loops 换算，避免 ANALYZE 输入下的行数误报

### Technical

- 单测（core + ui）53 → **63**（树格式、loops 换算、诊断规则扩充）
- 端到端 35 → **38 项**（`scripts/e2e-sql-lens.mjs`）

## [0.1.1] - 2026-12-18

**深度测试反馈修复**（约 10 个用例，由外部深测 + DOM 检查发现）。

### Fixed（P0）

- **诊断文案里的 markdown 全部按字面显示**：反引号代码和 `**粗体**` 没被渲染
  → 新增 `inline-tokens.ts`（纯逻辑）+ `inline.tsx`（React 渲染），
  不引 markdown 库、不拼 HTML 字符串（无注入面）。DOM 里 `<code>` 从 0 个变成 17 个。
- **「点击可看详情」是空头承诺**：计划树节点原本不能点 → 现在可点击，
  点中后高亮对应诊断卡并滚动过去（`aria-pressed` 同步，键盘 Enter/Space 可用）。
- **源码链接是死链**：`github.com/TODO/...` → 仓库尚未公开，
  统一移除占位链接（所有工具 + 模板），等仓库开源后再填。
  「没有源码按钮」好过「点开 404」。

### Fixed（P1）

- **子查询被画成「嵌套循环 JOIN」**：表格格式 `PRIMARY` + `DEPENDENT SUBQUERY`
  两行被塞进同一个 JOIN 节点 → 新增 `selectType` 字段，按 `select_type` 分组：
  主查询表进 JOIN，`SUBQUERY / DEPENDENT SUBQUERY / UNION / DERIVED` 挂「子查询」节点。
- **选示例不自动分析**：现在选完直接出结果（少点一次）。
- **带 SQL 前缀的 JSON 解析失败**：`EXPLAIN FORMAT=JSON SELECT ...;` 后贴 JSON
  → 自动截取第一个 `{` 到最后一个 `}` 再解析（Workbench/Navicat 常见）。
- **PostgreSQL 计划没有专门提示**：检测到 `Seq Scan` / `cost=` 时明确说
  「看起来是 PostgreSQL，目前只支持 MySQL/MariaDB」。
- **「发现 1 个严重问题、0 个警告」**：0 条时不写「0 个警告」。

### Added（P2 / 产品层）

- **复制报告**：一键把「分数 + 问题 + 改法」复制成 Markdown。
- **改前 vs 改后对比**：`history.ts` + localStorage 存最近 5 次；
  再贴一次 EXPLAIN 会显示「分数 +40、已消失的问题：全表扫描」。
- **最近记录**：刷新不清空（localStorage，只存摘要不存完整 EXPLAIN）。
- **分数说明**：健康分旁显示计分规则（严重 −30 / 警告 −10 / 提示 −2），悬停可看。
- **内容去重**：「全表扫描」的「怎么改」在已有候选索引时改为引用
  「有候选索引但优化器没用」那张卡，不重复讲一遍。

### Changed

- 副标题改为「粘贴 MySQL 的 EXPLAIN 输出，讲清楚它走没走索引、慢在哪一步。」
  （原来写「粘贴 SQL 和执行计划」但界面只有 EXPLAIN 输入框）。
- 页面标题改用 `<h1>`（`ToolShell`）——之前整页没有一级标题。
- 表格示例旁加说明：表格没有 possible_keys，所以分数比 JSON 示例略高，正常。

### Technical

- 单测 27 → **53**（新增 `ui.test.ts`：markdown tokenize、历史、对比）
- 端到端 20 → **35 项**
- 把 `tokenizeInline` 拆到 `inline-tokens.ts`（Node 不能直接 import `.tsx`）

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
  改为三级分档，小表明确提示「别过度优化」
- ESM 下相对 import 必须带 `.ts` 扩展名
- 测试数据 rows=1000 与 critical 阈值不匹配 → 把数据改真实（20 万），而不是放松阈值

### Known Limitations

- **只支持 MySQL**（PostgreSQL / SQLite 计划格式不同，见 spec 否决记录）
- 不连数据库执行（需自己贴 EXPLAIN 输出）
- 不解析 `EXPLAIN ANALYZE` 的实际执行耗时（可后续加）
- 诊断基于计划估算，不是真实运行时数据；统计信息过期时结论可能不准
- 不自动生成/执行索引 DDL（只给建议）