# EXPLAIN 透镜

> 粘贴 SQL 和执行计划，用图讲清楚它到底走没走索引、慢在哪一步。

**旗舰项目**。判定依据（`PROJECT_GUIDE.md §5`）：技术含量 5 分，可深挖解析器边界、
计划树遍历、诊断规则与评分设计。

## 在线地址

- **线上（主入口，HTTPS）**：https://software-collection.pages.dev/tools/sql-explain-lens/
- **线上（自建服务器）**：http://180.76.227.104/tools/sql-explain-lens/
- **门户入口**：https://software-collection.pages.dev/

## 痛点

写 SQL 的时候经常遇到：

1. **看不懂**：`EXPLAIN` 出来一堆带缩进的输出，不知道哪一步是瓶颈
2. **看不出问题**：不知道 `type: ALL` / `Using filesort` 到底意味着什么代价
3. **不会改**：知道慢，但不知道加什么索引、改完怎么验证好了

网上教程大多是"贴一个 EXPLAIN 截图，然后说这里有问题"——
给了结论但没讲**怎么从那些字段读出来**。

这个工具做的事：**把 EXPLAIN 的字段翻译成人话**，并给出可执行的修复 + 验证方式。

## 真实耗时

| 环节 | 耗时 |
|---|---|
| 需求 + spec（含 6 条否决） | 0.2 小时 |
| 解析器（JSON + 表格两种） | 0.6 小时 |
| 诊断引擎（7 条规则 + 评分） | 0.5 小时 |
| 27 个单元测试 + 修 4 个问题 | 0.4 小时 |
| UI（树 + 明细表 + 诊断） | 0.5 小时 |
| 端到端测试（20 项） | 0.2 小时 |
| 部署 | 0.1 小时 |
| **合计** | **约 2.5 小时** |

> 对比：没有底座的话，这个工具单独做大概要 10+ 小时（解析器 + 可视化 + 样式 + 部署）。

## 技术栈

- **前端**：Vite + React + TypeScript，纯静态（产物 254KB / gzip 80KB）
- **解析**：手写 MySQL EXPLAIN 解析器（JSON + 表格两种格式）
- **诊断**：规则引擎，7 条规则、每条都有根因/修复/验证
- **测试**：27 个单元测试 + 20 项端到端
- **共享底座**：`@sc/ui`

### 为什么零后端

1. SQL 和 EXPLAIN 输出里可能有**表名、字段名、过滤条件**——不该上传到任何服务器
2. 解析和诊断都是纯函数，浏览器里跑完全够
3. 2G 服务器已有 8 个生产服务，不为这个再加

## 功能

### 一、两种输入都支持

**推荐：`EXPLAIN FORMAT=JSON`**（信息最全）

- 嵌套结构 → 构建成执行计划树
- 能拿到 `cost_info` / `query_cost`
- 支持 `nested_loop`、`ordering_operation`、`grouping_operation`、`duplicates_removal`、`windowing`、`attached_subqueries`

**也支持传统表格**

- MySQL 的 ASCII 边框表格（`+----+`）
- tab 分隔（`mysql -B` 输出）
- 多行表格 → 自动放进嵌套循环节点

### 二、诊断引擎（7 条规则）

| 规则 | 触发条件 | 严重度 |
|---|---|---|
| `full-table-scan` | `type = ALL` | 按 rows 三档：**小表 info / 中等 warning / 大表 critical** |
| `full-index-scan` | `type = index` | warning / info |
| `unused-possible-key` | `possible_keys` 有但 `key` 为空，且 ALL | warning |
| `high-rows-ref` | `type = ref/range` 但 rows 很大 | warning |
| `large-scan` | 任意节点 rows ≥ 10 万 | warning |
| `filesort` | `using_filesort` | warning |
| `temporary-table` | `using_temporary_table` | warning |
| `join-buffer` | Extra 含 `Using join buffer` | warning |

**每条诊断都包含四段**：

- **证据**：来自计划的哪个字段（如 `type=ALL，rows=200000`）
- **为什么会慢**：机理
- **怎么改**：可执行步骤
- **怎么确认改好了**：验证方法

> 只给"你这里有问题"是百度一下；给出**证据 + 机理 + 改法 + 验证**才是透镜。

### 三、健康分

评分规则**可枚举、可解释**：

- 每条 critical 扣 30
- 每条 warning 扣 10
- 每条 info 扣 2

| 分数 | 评级 |
|---|---|
| ≥ 85 | 健康 |
| 55–84 | 有优化空间 |
| < 55 | 需要优化 |

不是"玄学打分"——你能看懂为什么是这个分。

### 四、可视化

- **执行计划树**：逐层缩进，有问题的节点左边有颜色条
- **节点明细表**：表名 / 访问方式 / 用到的索引 / 扫描行数 / 候选索引 / Extra
- 本地示例一键填入（全表扫描 / 健康查询 / 表格格式）

## AI 第一版哪里挂了，我怎么修的

### 坑 1 · 只在操作节点检查 filesort（漏报）

第一版诊断是这样写的：

```ts
if (node.kind !== 'table') {
  if (node.usingFilesort) { /* 报 filesort */ }
  return
}
```

**问题**：表格格式输入时，`Using filesort` 在 **table 节点的 Extra 里**，不是操作节点。
于是 DDL 式的表格输入完全漏报排序。

**修法**：把 filesort / temporary 检查**提到 `kind !== 'table'` 判断之前**，
对两种节点都检查。测试里"表格输入的 ALL + filesort 也能诊断"就是为这个写的。

**教训**：两种输入格式不会自动对齐——它们走不同的代码路径，测试要**分别覆盖**。

### 坑 2 · 阈值没参与分级（`ROWS_WARN` 定义了却没用）

我定义了 `ROWS_WARN = 1000` 和 `ROWS_CRITICAL = 100000`，但代码里只用了 `ROWS_CRITICAL`。
结果：**任何全表扫描都被报成 critical**，哪怕只有 50 行的小表。

这会导致一个反向问题：**教人过度优化**。50 行的小表全表扫描往往比走索引还快。

**修法**：三档分级——

- `rows < 1000` → info，文案明确写「**别过度优化**」
- `1000–100000` → warning
- `≥ 100000` → critical

**教训**：**"发现问题"和"值得修"是两回事**。只报问题不给量级，会误导用户。

### 坑 3 · 测试数据和阈值不匹配

`FULL_SCAN_JSON` 里 rows 写的是 1000，但测试断言 `severity === 'critical'`（阈值 10 万）。
一开始看是"测试写错了"，但想了一下——**是数据不真实**：1000 行的全表扫描根本不算严重，
真实业务里值得报 critical 的全表扫描都是几十万行起步。

**修法**：把测试数据的 rows 改成 20 万（更接近真实场景），而不是改阈值去迁就测试。

**教训**：测试失败时先问「是代码错了，还是测试数据不真实」。
**不要为了让测试通过而放松标准**。

### 坑 4 · ESM 下 import 必须带 `.ts` 扩展名

Node 的 ESM 解析要求显式扩展名，`from './types'` 直接报 `ERR_MODULE_NOT_FOUND`。
改成 `from './types.ts'` 才行（tsconfig 里开了 `allowImportingTsExtensions`）。

**这和前几个工具不同**：前几个工具的 core.ts 单文件没拆模块。现在拆成 `types/parser/diagnose`
三个文件，第一次遇到这个问题。

## 部署与运维

纯静态，无后端：

```bash
pnpm --filter @sc/sql-explain-lens build
node scripts/build-site.mjs
# 然后按 README 的部署步骤同步到服务器 / Cloudflare Pages
```

### 为什么这个工具能当旗舰

对照 `PROJECT_GUIDE.md §5` 的旗舰标准：

| 标准 | 这个工具 |
|---|---|
| 真实服务端复杂度 | 手写解析器（两种格式）+ 计划树遍历 + 规则引擎 |
| 可观测性 | 无后端，但诊断有证据链（每个结论能指到字段） |
| 真实事故 | 见上面 4 个坑（其中 2 个是设计缺陷） |
| 测试 | 27 个单测 + 20 项端到端 |
| 被真实使用 | 待使用验证 |

**能聊 20 分钟的点**：
- 为什么只支持 MySQL（否决了 PG/SQLite）
- 为什么不用 LLM 诊断
- 两种输入格式的取舍与对齐
- 评分的设计（为什么是 30/10/2 而不是拍脑袋）
- 阈值三级分档背后的"别过度优化"原则

## 面试表达（时间 + 动作 + 闭环 + 结果）

- **约 2.5 小时**完成一个旗舰工具：手写 MySQL EXPLAIN 解析器（JSON + 表格两种格式）、
  7 条诊断规则、评分模型、计划树可视化，27 个单测 + 20 项端到端全绿。
- 用测试抓到 **2 个设计缺陷**：filesort 只检查操作节点漏报表格式；
  `ROWS_WARN` 阈值没参与分级导致小表也被报 critical（会教人过度优化）。
- 主动做减法：拒绝 LLM 诊断（不可解释/要网络/含敏感信息）、
  只做 MySQL（三家格式同时做 MVP 做不完）、
  不自动执行索引 DDL（改生产库结构是危险操作）。

## 我自己用了几次？

<!-- 诚实记录 -->

- [ ] 第 1 次：
- [ ] 第 2 次：

> 刚上线。下一步拿真实项目里的慢 SQL 试一遍，看能不能真的指出问题。
