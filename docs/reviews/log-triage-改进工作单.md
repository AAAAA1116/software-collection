# log-triage 改进工作单 v1

> 目标读者：编码代理（human 只做验收）。本文件是**可直接执行的改造工单**，不是评测报告。
> 被测对象：`https://software-collection.pages.dev/tools/log-triage/`（构建产物 `assets/index-BlPrlO3r.js`，242 KB，React + 共享 `sc-*` 设计系统）。
> 源码仓库链接指向 `github.com/TODO/software_collection`（占位符，本次不可达），因此全部结论来自**运行时实测 + 打包产物反推**，函数名按压缩后标识符给出，同时标注其职责，便于在源码中定位。
> 实测数据集与复跑脚本：`lt-tests.json`、`lt-tests2.json`、`lt-tests3.json`，`lt-harness.mjs`/`lt-harness2.mjs`/`lt-harness3.mjs`（CDP over `127.0.0.1:9333`）。

---

## 0. 执行约定

1. 每个条目有稳定 ID（`TZ-1`、`TRUNC-1`…）。提交信息、测试名、PR 标题都引用 ID，便于追溯。
2. 任何改动都必须让第 9 节的回归矩阵全绿；矩阵里的期望值就是本文档实测行里写的"期望"。
3. **不许引入新依赖**（不许 date-fns / moment / drain3-js / lodash），包体预算：gzip 增量 ≤ +25 KB。
4. 不许破坏现有隐私承诺：**不产生任何网络请求**，日志不上传、不写远端。分析全部在页面本地完成。
5. 保持 `sc-*` 设计系统 token（`--sc-danger` / `--sc-warning` / `--sc-accent` / `--sc-ink-*` / `--sc-space-*` / `--sc-text-*` / `--sc-radius-*` / `--sc-font-mono`），不要自造颜色。

---

## 1. 反推出来的现状

### 1.1 处理管线（当前实现，单文件同步执行）

```
analyze(input)                                    // j1(g, opts)
  opts = { maxLines: 50000, detectSpikes: true }
  if (input.length > 5_000_000) throw "太大了（超过 500 万字符）…"
  s = input.trim()                                // 注意：trim 会吃掉首尾空白行
  lines = s.split(/\r?\n/)                        // 空行计入 totalLines，计入 skippedLines
  for line in lines:
      if blank: skipped++; continue
      if parsed++ >= 50000: break                 // ★ 静默截断，无任何提示
      rec = { lineNo, raw: line, ts: parseTs(line), level: detectLevel(line) }
  groups = Map<normalize(raw) → { count, firstTs, lastTs, level(max), samples[0..2], sampleLineNos, spike }>
  spike: mid = (firstTs+lastTs)/2
         每模式 half1 = #{ts<mid}, half2 = #{ts>=mid}
         spike ⇔ half2share ≥ 0.2 ∧ half2count ≥ 3 ∧ (half1=0 ∨ half2/half1 ≥ 2)
  sort: levelWeight(error0,warn1,unknown2,info3,debug4) → count desc → firstTs asc
  return { totalLines, parsedLines, timedLines, groups, firstTs, lastTs, levelCounts, skippedLines, elapsedMs }
```

### 1.2 关键函数表（压缩后标识符 → 职责）

| 标识符 | 职责 | 源码中应长得像 |
|---|---|---|
| `_1` / `A1` | 时间解析（3 条正则 + 校验） | `parseTimestamp` |
| `D1` | 级别推断（4 条正则） | `detectLevel` |
| `rd` | 归一化（`<TS> <HEX> <UUID> <IP> <N>`，240 截断） | `normalizeLine` |
| `j1` | 主分析 + 突增检测 + 排序 | `analyze` |
| `fn` | 时间格式化（本地时区） | `formatTs` |
| `B1` | Markdown 报告（前 30 组） | `buildReport` |
| `Y1` | 页面组件（状态、错误、结果渲染） | `LogTriagePage` |
| `q1` / `G1` | 示例菜单 / 内置事故样例生成 | `SampleMenu` |
| `X1` / `Gc` | 指标卡 / 单个指标块 | `SummaryCards` |
| `Q1` | 模式卡（含"查看样例"展开） | `PatternCard` |

### 1.3 常量与阈值（改造时要保留/替换）

| 名称 | 当前值 | 备注 |
|---|---|---|
| 最大分析行数 | 50 000 | 用户不可见、不可配 |
| 最大输入字符 | 5 000 000 | 超过直接报错，不截断 |
| 模式展示上限 | 15（"展开其余"可放开） | 一次性渲染全部 |
| 报告模式上限 | 30 | 静默截断 |
| 每个模式样例数 | 3（取前 3 次出现） | 不具代表性 |
| 模式串截断 | 240 字符 + `…` | ★ 会误合并，见 MERGE-1 |
| 突增判定 | 二分中点 + 占比阈值 | 见 SPIKE-1 |
| ISO 正则 | 无时区分支 | 见 TZ-1 |
| 时间格式 | 3 种（ISO / nginx / 斜杠） | 见 FMT-1 |

### 1.4 一句话能力边界

> 对"规则整齐、单行一条、时间戳带年份且同时区、级别用英文大写关键字"的日志（如 Spring Boot 默认格式），当前实现够用；
> 对**真实运维日志**（syslog / k8s / nginx access / 多行栈 / 混合时区 / epoch / 中文级别），它会产生**错误的聚类、错误的级别、错误的时间轴、静默丢数据**。

---

## 2. 实测证据（20 组，全部可复跑）

| # | 场景 | 输入要点 | 实测输出 | 判定 |
|---|---|---|---|---|
| E1 | 内置事故样例 | 30 行 ISO | 30 行 / 5 模式 / 突增 1（INFO→ERROR 切换） | ✅ 符合预期 |
| E2 | 空输入 / 纯空白 | `"   \n\n  "` | 报错"先把日志贴进来"，不渲染结果 | ✅ |
| E3 | RFC3164 syslog | `Dec 18 10:00:01 web01 nginx[3312]: upstream timed out…` ×3 | **带时间戳 0**，范围 `— → —`，模式串保留 `Dec <N> <N>:<N>:<N>` | ❌ FMT-1、NORM-1 |
| E4 | epoch 秒 | `1702872001 ERROR timeout…` | **带时间戳 0**，`<N> ERROR timeout after <N>s` | ❌ FMT-1 |
| E5 | ISO 混时区 | `…T10:00:01+08:00` / `…T02:00:02Z` / `…T10:00:03.123+08:00` | 范围 **02:00:02 → 10:00:03（跨 8 小时）**；模式串 `+<N>:<N>` 未归一 | ❌ TZ-1（P0） |
| E6 | Java 栈 | 1 条 ERROR + 6 行 `at …` + `Caused by` ×2 组 | 10 行 → **8 个模式**，其中 6 个是栈帧噪音；`NullPointerException … "x" is null` 与 `"y" is null` 分裂成两组 | ❌ MULTI-1 / NORM-1 |
| E7 | Python traceback | 7 行异常链 | 7 行 → **7 个模式**（每行一个） | ❌ MULTI-1 |
| E8 | Apache/nginx access | `10.1.2.3 - - [18/Dec/2026:10:00:01 +0800] "GET /api/x HTTP/1.1" 500 512` | 聚类正确（`<IP>`、`<TS>`、`<N>`），但**级别 = 未知**（500 未判错误），`+0800` 变 `+<N>` | ❌ LVL-1、TZ-1 |
| E9 | JSON lines | `{"ts":…,"level":"error","msg":"db timeout","trace_id":"<uuid>"}` | 正确：`level` 字段被识别，UUID → `<UUID>` | ✅ |
| E10 | 长行仅在 240 字符后不同 | 两条 320 字符行，仅尾部 `TAIL_ONE`/`TAIL_TWO` 不同 | 合并成 **1 个模式、2 次**，两条不同信息丢失 | ❌ MERGE-1（P0） |
| E11 | 60 000 行 | 每行 `timeout after (i%7)s id=i` | 总行数 60 000 / **有效行 50 000**，无任何截断提示；耗时 168.8 ms | ❌ TRUNC-1（P0） |
| E12 | 5.88 MB 输入 | 40 000 行 × 147 字符 | 报错"太大了（超过 500 万字符）…" | ✅（但缺"只分析末尾 N 行"的出路） |
| E13 | CRLF | `\r\n` 结尾 | 正常（2 行 2 有效） | ✅ |
| E14 | 混合格式 | ISO + nginx + 斜杠 + syslog 各一行 | 带时间戳 3/4（syslog 失败），前 3 行合并为同一模式 | ⚠️ FMT-1 |
| E15 | 2 万行完全相同 | 每行一致 | 1 模式 2 万次，33 ms | ✅ |
| E16 | 全部同一时刻 | 40 行 `10:00:01` | **弹出"发现 1 个突增模式"**（假阳性） | ❌ SPIKE-1 |
| E17 | 中文级别 + emoji | `2026-12-18 10:00:01 错误 用户登录失败 userId=8812 🚨` | 级别 = **未知**；聚类正确 | ❌ LVL-1 |
| E18 | 无时间戳纯文本 | 只给 `ERROR a` / `ERROR b` | 无时间戳、范围 `— → —`、级别错误/正确 | ✅（降级合理） |
| E19 | 3 万行 / 2 000 模式 | 30 000 行 | 计算 179.7 ms（同步阻塞）；只渲染 15 张卡 + "展开其余 1985 个模式" | ⚠️ WORKER-1 |
| E20 | HTTP 5xx / 4xx / panic / syslog 优先级 | `GET /x 503`、`GET /y 404`、`panic: runtime error`、`<3>Dec 18 svc: fail` | 只有 `panic: runtime error` 被判错误（因为正则里有 `ERROR` 且 `/i`）；503/404/`<3>` 全部**未知** | ❌ LVL-1 |

> 另有 UI/无障碍侧观察：
> * 页面 `aria-live` 区域数量 = **0**，分析完成后屏幕阅读器收不到任何通知；
> * 结果卡 `article.sc-card` 无 `role`、不可聚焦；
> * 示例菜单无"点击外部关闭"、无 `Escape` 关闭、无方向键导航（只有 `aria-expanded` 切换）；
> * 375 px 视口无横向溢出（✅ 该项不用改）；
> * 耗时显示 `0 ms`（`Math.round(x*10)/10` 后仍可能是 0，看起来像没跑）；
> * 报告 `## 级别分布` 只列 `error / warn / info / debug`，**丢掉 unknown**；E3 里 3 行全未知，报告却显示 `error 0 / warn 0 / info 0 / debug 0`；
> * 报告 `## 模式排行` 固定 `slice(0,30)`，超过静默丢弃。

---

## 3. P0 — 正确性问题（不改就是错的）

### TZ-1 时区偏移完全未解析，时间轴会错 8 小时

**现状**：ISO 正则 `(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,3}))?` 在 `+08:00` / `Z` 前就结束，偏移量被当成正文，`A1` 用 `new Date(y,m-1,d,h,mi,s,ms)` 按**浏览器本地时区**构造。
**后果**：E5 里三条本应相邻 2 秒的日志被排成跨 8 小时；时间范围、突增中点、模式首现时间全部失真。跨时区采集（多区域 k8s、CDN 边缘日志）几乎必然踩中。

**期望**：把偏移量解析成绝对时刻（epoch ms），展示层再按"原样 + 本地"双轨输出。

**实现要点**：
```ts
const ISO_RE = /(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2}):(\d{2})(?:[.,](\d{1,9}))?(Z|[+-]\d{2}:?\d{2})?/;

function fromIso(m: RegExpMatchArray, assumeTz: 'local' | 'utc'): number | null {
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const ms = m[7] ? Number(m[7].padEnd(3, '0').slice(0, 3)) : 0;
  if (h > 23 || mi > 59 || s > 59) return null;
  let t: number;
  const tz = m[8];
  if (tz === 'Z') t = Date.UTC(y, mo - 1, d, h, mi, s, ms);
  else if (tz) {
    const sign = tz[0] === '-' ? -1 : 1;
    const off = (Number(tz.slice(1, 3)) * 60 + Number(tz.slice(3).replace(':', ''))) * 60_000;
    t = Date.UTC(y, mo - 1, d, h, mi, s, ms) - sign * off;
  } else {
    // 无偏移：按本地时区解释（保持现有语义），可用选项改成 UTC
    const dt = new Date(y, mo - 1, d, h, mi, s, ms);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null;
    t = dt.getTime();
  }
  return Number.isFinite(t) ? t : null;
}
```
**展示**：结果里增加 `tzOffsets: Set<string>`（`'Z' | '+08:00' | 'local'`）。当出现 ≥2 种偏移时，在时间范围旁加提示："检测到 3 种时区标记，已统一换算到绝对时间"。
**验收**：E5 的时间范围必须是 `2026-12-18 10:00:01 → 2026-12-18 10:00:03.123`（本地 +08:00），而不是跨 8 小时；报告里也一样。

---

### TRUNC-1 超过 5 万行静默丢弃，用户以为分析完了

**现状**：`if (parsed >= 50000) break;` — `totalLines` 仍统计全文，于是出现"总行数 60 000 / 有效行 50 000"，而 UI 只解释"跳过空行"，**没有任何截断提示**。
**期望**：显式告知 + 给用户控制权。

**实现要点**：
1. `analyze` 返回 `truncated: { droppedLines: number; analysedLines: number; limit: number } | null`。
2. UI：结果卡下方加一条 `role="status"` 的警告条：`已分析前 50,000 行，后面 10,000 行没有参与（日志可能在截断点之后才出事）`，并提供两个按钮：
   - `切换到「分析最后 5 万行」`（重新 `slice(-N)`）
   - `提高上限到 20 万行`（走 Worker，见 WORKER-1）
3. `totalLines` 语义拆成三个数：`totalLines`（全部）、`analysedLines`、`droppedLines`，报告里三个都写。
4. **不要**把 `droppedLines` 混进 `skippedLines`（后者只表示空行）。
**验收**：E11 必须出现截断警告，且文案里的两个数字与输入一致。

---

### MERGE-1 240 字符截断把不同日志合并成同一模式

**现状**：`rd()` 最后 `z.length > 240 && (z = z.slice(0,240) + '…')`，**截断发生在生成聚类 key 之前**。
**后果**：E10 两条不同信息（尾部 `TAIL_ONE`/`TAIL_TWO`）合成 1 个模式；真实场景里 Java 长消息、带完整 SQL 的慢查询、带 URL query 的 access log 都会被这样吞掉。

**期望**：**key 用全量归一化串，截断只用于显示**。

**实现要点**：
```ts
const key = normalizeLine(raw);                            // 不截断
const display = key.length > 240 ? key.slice(0, 240) + '…' : key;
group = groups.get(key) ?? createGroup(key, display);
```
另加 `group.keyLen`，UI 上允许"展开完整模式"（`<details>` 或按钮），并在展开时高亮被截掉的部分。
**验收**：E10 必须得到 **2 个模式**；同时 E1 的样例仍为 5 个模式（不许因去掉截断而分裂出更多）。

---

### MULTI-1 没有"记录"概念，多行异常被打碎成十几个模式

**现状**：逐行独立成一个 pattern。Java 栈（E6）→ 8 个模式、Python traceback（E7）→ 7 个模式；其中"真凶"（`NullPointerException`）只出现 1 次，被淹没在"栈帧模式"里，而且 `"x" is null` / `"y" is null` 还因为引号内文本不归一而分裂。

**期望**：先做**物理行 → 逻辑记录**的装配，再对记录聚合。

**实现要点**：
```ts
const CONT = /^(?:\s+at\s|Caused by:|Suppressed:|\s*File "|Traceback \(most recent call last\):|\s*\.\.\. \d+ more|\s+|[{}]|at\s)/;
const HAS_NEW_TS = (line: string) => parseTs(line) !== null;

for (const line of lines) {
  if (HAS_NEW_TS(line)) { flush(); current = { startLine: i, raw: line }; continue; }
  if (!current) { current = { startLine: i, raw: line }; continue; }       // 无时间戳日志：首行开新记录
  if (CONT.test(line) || current.raw.length < 8000) current.raw += '\n' + line;
  else { flush(); current = { startLine: i, raw: line }; }                  // 长行后开新记录，防爆内存
}
```
配套：
- `records` 数量、`lines` 数量分开统计（UI 显示"10 行 / 1 条记录"）。
- 级别继承：记录内某行命中 error 关键字 → 整条记录 error（现在每个栈帧都是"未知"）。
- 归一化只作用于**首行 + 缩进骨架**：栈帧归一化成 `<STACK>`（`\n    at <STACK>`），`Caused by: <CLASS>: <MSG>` 保留类名。建议：记录级 key = `首行归一化 + '\n' + 栈骨架签名 + '\n' + 异常类名列表`。
**验收**：E6 → 2 个模式（`Failed to process request / NullPointerException…` 归为 1 类，栈骨架相同），且该模式级别为 error；E7 → 1 个模式（`Task failed` + traceback + `ValueError: bad payload`），级别 error。

---

### FMT-1 时间格式覆盖不足（这是"能不能用"的门槛）

**现状**：只有 ISO（无时区）、nginx（`18/Dec/2026:10:00:01`）、斜杠（`2026/12/18 10:00:01`）。
**实测缺失**：E3 syslog（RFC3164，无年份）、E4 epoch、E20 syslog 优先级前缀、以及下面这些常见格式。

**必须在 P0 补上的 6 类**（按优先级）：
1. **RFC3164 syslog**：`Dec 18 10:00:01`（无年份、无时区）→ 年份推断：若解析出的时刻比"现在"晚 30 天以上，则年份 -1。
2. **epoch 秒/毫秒**：`^\s*(\d{10}|\d{13})(\.\d{1,3})?\b`，并做合理性校验（2000–2100），避免把 `id=1702872001` 误判。建议仅在**行首**匹配。
3. **纯时间**：`^\s*(\d{2}):(\d{2}):(\d{2})[.,](\d{3})?`（只对无日期的日志生效；标记 `tsHasDate=false`，时间范围显示"同一日 时间范围"）。
4. **k8s / glog / Go**：`I1218 10:00:01.123456`、`E1218 ...`（首字母即级别）。
5. **Apache error_log**：`[Thu Dec 18 10:00:01.123456 2026]`。
6. **紧凑数字**：`20261218T100001Z`、`2026-12-18_10-00-01`（正则可选，成本低）。

实现结构改成**解析器数组**（表驱动，逐个试）：
```ts
type Parser = { id: string; re: RegExp; build(m: RegExpMatchArray, ctx: Ctx): number | null };
const PARSERS: Parser[] = [isoParser, nginxParser, slashParser, rfc3164Parser, epochParser, timeOnlyParser, glogParser, apacheErrParser];
```
`ctx = { now: Date, defaultYear: number, assumeTz: 'local'|'utc' }`，`parseTs` 返回 `{ t: number|null, hasDate: boolean, tz: string }`。
**验收**：E3 带时间戳 3/3 且范围为 3 秒内；E4 同样；E14 带时间戳 4/4。

---

### LVL-1 级别推断漏掉一半真实来源

**现状**：只认 `FATAL|CRITICAL|ERROR|ERR`、`"level":"…"`、`level=…`、`WARN|WARNING`、`DEBUG|TRACE`、`INFO|NOTICE`（全 `/i`）。
**实测漏判**：HTTP 500（E8/E20）、HTTP 404、syslog `<3>`（priority 0–3 = error）、`panic:`、中文"错误/失败/异常/致命"（E17）。

**期望**：多信号打分，最高分胜出；记录级（MULTI-1）继承。

**实现要点**，按此顺序（先验优先，不互相覆盖）：
```ts
const LEVELS = [
  // 1) 显式字段（最高优先）
  /(?:^|[\s,{"'])level["']?\s*[:=]\s*["']?(trace|debug|info|notice|warn|warning|error|err|fatal|critical|panic|alert|emergency)/i,
  /(?:severity|prio|priority)["']?\s*[:=]\s*["']?(\d|[a-z]+)/i,
  // 2) syslog 优先级括号
  /^<\s*([0-7])\s*>/,
  // 3) 括号/方括号级别（log4j/python/logrus）
  /[\[(](TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|ERR|FATAL|CRIT|CRITICAL|SEVERE|PANIC|ALERT)[\])]/i,
  // 4) 裸关键字（含中文）
  /\b(FATAL|CRITICAL|CRIT|ALERT|EMERG|EMERGENCY|PANIC|SEVERE|ERROR|ERR|WARN|WARNING|NOTICE|INFO|DEBUG|TRACE|VERBOSE)\b|\bERRO\b/i,
  /(致命|错误|失败|异常|超时|拒绝|崩溃|告警|警告|信息|调试)/,
  // 5) HTTP 状态码（最后兜底，避免误伤）
  /(?:\bstatus[=:\s]+|\s)([45]\d{2})\b(?:\s|$)/i,
];
```
映射规则：`0-3` → error，`4` → warn，`5-6` → info，`7` → debug；`5xx` → error，`4xx` → warn；
`panic/fatal/critical/emerg` → fatal（新增级别或并入 error 并在 UI 标红）。
**注意**：不要因为行内出现 "error" 字样就判错误（`0 errors`、`error_page` 会误伤）——建议加负例：`/\bno\s+(?:errors?|failures?)\b/i`、`/\b0\s+errors?\b/i` 先排除。
**验收**：E8 → error；E17 → error；E20 四行分别 error / warn / error / error；E1 五组级别不变。

---

## 4. P1 — 聚类质量（决定"好不好用"）

### TPL-1 用模板挖掘替代"整行精确匹配"

**现状**：`Map<归一化整串, group>`，本质是"精确去重 + 数字/ID 替换"。同义不同形的日志永远不合：`connection refused` vs `connection reset` vs `Connection timed out`；`timeout after 30s` vs `timed out after 30s`。
**期望**：Drain 风格的分层模板（业界标准做法，可本地实现，约 120 行）：

```ts
class TemplateTree {
  depth = 4;                    // 前 4 个 token 建索引树
  simThreshold = 0.5;           // token 相似度阈值
  root = new Map<string, Node>();  // 叶子持有 template: string[] 与 wildcardMask: boolean[]
  normalize(tokens: string[]): { template: string[]; mask: boolean[] } { /* 见下 */ }
}
```
规则：
- token 先按空白切分，`<N>` 之类占位符已由 `rd` 产出，直接复用；
- 前 `depth` 个 token 里，数字/占位符替换成 `*` 再进树；
- 到叶子后，与已有模板算"同位置相同 token 比例"，≥ 阈值则合并、把差异位标记为通配；否则新建模板；
- 每个模板保留 `sampleCount`、`wildcards` 位置列表。
**收益**：E6/E7 这类栈也能收敛；未知格式日志也能从"每行一个模式"变成"几十个模板"。
**验收**：新增 fixture `mixed-unknown-logs.txt`（50 行，含 5 组近义错误）→ 模板数 ≤ 12（现状约 40+）。

### SIM-1 模板级相似合并（二次收敛）

在 TPL-1 之后做一遍 O(n·k) 合并（k 为候选，用首 token 分桶）：
- 相似度 = 1 − Levenshtein(token 序列) / max(len)；
- ≥ 0.85 且级别相同 → 合并，保留"更具体"的那条作为显示名，另一条记为 `alias`；
- UI 上 `alias` 数量以 `+3 变体` 形式提示，点开可见。
**验收**：E6 的 `"x" is null` / `"y" is null` 必须落在同一组（引号内文本按 NORM-1 归一后自然合并）。

### NORM-1 归一化补全（当前只有 5 类占位符）

**现状**：`<TS> <HEX> <UUID> <IP> <N>` + 引号串（>60 字符 → `<STR>`，16+ 位纯 ID → `<ID>`）。
**漏掉的**（按收益排序，每条都要有用例）：

| 目标 | 正则/规则 | 备注 |
|---|---|---|
| 引号内**任意**字符串 | 保留语义时只把"看起来像数据"的替换：邮箱、URL、base64、路径 | 现在 61–80 字符才替换，>80 完全不处理（不一致） |
| 邮箱 | `[\w.+-]+@[\w-]+\.[\w.-]+` → `<EMAIL>` | |
| URL | `https?:\/\/[^\s"'）)]+` → `<URL>`；保留 `path` 可选 | access log 里必备 |
| 路径中的数字 | `/api/v1/users/8812` → `/api/<N>/users/<N>` | |
| IPv6 | `([0-9a-f]{1,4}:){2,7}[0-9a-f]{1,4}` → `<IP>` | 现在只有 IPv4 |
| 端口 | `:(\d{2,5})` 已并入 IP 分支，独立 host:port 需补 | |
| MAC | `([0-9a-f]{2}:){5}[0-9a-f]{2}` → `<MAC>` | |
| JWT | `eyJ[\w-]+\.[\w-]+\.[\w-]+` → `<JWT>` | |
| base64 长串 | `[A-Za-z0-9+/]{40,}={0,2}` → `<B64>` | |
| 时长 | `(\d+(?:\.\d+)?)\s?(ms|s|us|µs|ns|m|h)\b` → `<?DUR>`（保留单位） | 现在 `30s` → `<N>s` 可接受，但 `1.2s` → `<N>.<N>s` 会分裂 |
| 版本号 | `v?\d+\.\d+\.\d+` → `<VER>` | 现在 `v1.2.3` 会被拆成 `v1.<N>`，很难看 |
| HTTP 方法+路径 | `"(GET|POST|…) <path>"` → `"<METHOD> <PATH>"`，path 保留首段 | access log 聚类关键 |
| `level=` 值 | 值保留不归一（`level=error` 必须留下） | 否则 `level=<N>` 会毁掉级别展示 |
| 月名 | `Jan|Feb|…` → `<MON>`（配合 FMT-1 后仍需，防跨月分裂） | E3 里 `Dec` 留在了模板里 |
| 行尾空白/多空格 | 已 `\s+` 折叠，✅ | |
| 大小写 | 提供开关"忽略大小写"（默认关） | 某些日志 `ERROR`/`error` 混用 |

**实现细节**：把归一化改成**有序管道**，每步 `String → String`，且只跑一次（现在 `rd` 有 8 次 `replace` 遍历全文，5 万行 × 240 字符可接受，但注意合并成正则交替更省）。
**验收**：E8 的模式串必须形如 `<IP> - - [<TS> <TZ>] "<METHOD> <PATH> HTTP/<N>" <N> <N> "-" "<UA>"`；E3 必须形如 `<MON> <N> <N>:<N>:<N> web01 nginx[<N>]: upstream timed out (<N>: Connection timed out)`。

### SMP-1 样例没有代表性

**现状**：每个模式只存**前 3 次**出现（`samples.length < 3`），E19 里同一模式的三条样例来自第 1、2001、4001 行——纯属巧合；如果错误文案随版本演进，样例全是旧版本。
**期望**：最多 5 条，覆盖"首次 / 中段 / 末次"：
```ts
// 记录时维护 firstSeen / lastSeen，第 4 条选中间时点（按 ts 或行号）
samples = [first, middle, last, ...random2]   // 去重、去相邻重复
```
另外每条样例带 `lineNo` 与 `ts`，点击可高亮（见 UI-2）。
**验收**：一个 1 万行模式，样例必须同时出现"首次"和"末次"。

### SPIKE-1 突增检测是二分中点 + 拍脑袋阈值

**现状**：`mid = (firstTs + lastTs)/2`，`spike ⇔ half2share ≥ 0.2 ∧ half2count ≥ 3 ∧ (half1=0 ∨ ratio ≥ 2)`。
**缺陷**：
1. E16 所有行同一时刻 → `mid` 等于该时刻 → 全部落"后半"，**假阳性"新增"**；
2. 日志时间分布不均（夜间稀疏/白天密集）时，二分中点毫无意义；
3. 阈值 0.2 / 3 / 2 不可解释，也不看总量（10 条里 4 条也算突增）。

**期望**：改成**时间桶直方图 + 稳健基线**：
```
1. span = lastTs - firstTs；若 span < 60s 或 timedLines < 20 → 不做突增（返回 reason 供 UI 说明）
2. buckets = 30（等宽时间桶），count[pattern][bucket]
3. 基线 = 前 60% 桶的中位数 m；MAD = median(|x - m|)
4. score = (tailCount - m) / max(1, 1.4826 * MAD)        // 修改版 z
5. 同时满足：tailCount ≥ max(5, m * 3) 且 score ≥ 3.5 且 尾部桶数 ≥ 3 → spike
6. ratio = tailRate / max(eps, baseRate)（按桶均速算，不按总数）
```
UI 上把"突增"改成"**近 N 分钟/后 40% 时间段显著上升**"，并给出小柱状图（见 TL-1）。
**验收**：E16 不再出现突增卡；E1 仍需识别出 INFO→ERROR 的切换（可用 `buckets=30` 下 tailCount≥5 满足）。

### ORD-1 排序把"未知"排在 INFO 之前

**现状**：权重 `error 0 / warn 1 / unknown 2 / info 3 / debug 4` —— 大量"未知"（栈帧、无级别 access log）会挤掉 INFO 模式。
**期望**：默认 `error → warn → info → debug → unknown`（未知垫底，因为它信息密度低），并给排序下拉：`按次数 / 首次出现 / 突增倍数 / 级别`。默认顺序仍要保证"错误在顶部"。
**验收**：E20 的结果第一张卡必须是 503/panic 那组（错误），未知组在末尾。

### DEDUP-1（可选但便宜）"同一秒内完全相同行"折叠

真实日志常有同秒重复（重试风暴）。在记录层做 `(ts, key)` 计数，展示时标 `×N 同秒`，避免把重试当成不同事件。低优先级，别影响 count 语义。

---

## 5. P1 — 产品/交互

### IN-1 只能粘贴，不能上传文件

**现状**：只有一个 `<textarea>`。运维拿到的日志是 `.log`/`.txt`/`.json`/`.gz` 文件，几十 MB，**粘不进浏览器**。
**期望**：
- 支持 `拖拽文件到页面任意位置`（`dragover` 高亮整页、`drop` 读取）；
- 支持 `选择文件`（`<input type="file" multiple accept=".log,.txt,.json,.ndjson,.csv,.gz">`）；
- 多文件按顺序拼接，并在结果里标"来源文件"分段；
- `.gz` 用 `DecompressionStream('gzip')`（原生，零依赖）解压；
- 大文件用 `file.stream()` + `TextDecoderStream` 分块读，边读边计数，**不把整个字符串塞进 state**（配合 WORKER-1）。
- 拖拽/上传都只读本地，不发网络。
**验收**：拖入 20 MB `.log` 能分析；拖入 `.gz` 能解压；不产生网络请求（DevTools Network 面板留空）。

### WORKER-1 同步计算阻塞主线程，没有进度和取消

**现状**：`j1(K)` 在点击回调里同步跑；60 000 行 168 ms、30 000 行 180 ms，5 MB 输入时主线程会明显卡；无 loading、无取消、无进度。
**期望**：
- 把 `analyze` 抽成纯函数放 `analyze.ts`，用 `new Worker(new URL('./analyze.worker.ts', import.meta.url), { type: 'module' })` 跑；
- Worker 内分块（每 5 000 行 `postMessage({ type:'progress', done, total })` 并 `await new Promise(r => setTimeout(r, 0))` 让出），UI 显示进度条 + "取消"；
- 主线程只负责把 `records` 的展示数据（≤ 2 000 组）传回；
- 取消用 `AbortController`（Worker 内轮询 `signal.aborted`）+ `worker.terminate()` 兜底。
**预算**：5 万行 ≤ 250 ms（当前 168 ms，允许退化 50%）；20 万行 ≤ 1.2 s；主线程单次阻塞 < 16 ms。
**验收**：分析 20 万行时页面能滚动、能点"取消"并立即复位。

### FLT-1 没有搜索与过滤

**现状**：只有"只看突增"复选框和"展开其余 N 个模式"。
**期望**（按实现成本从低到高）：
1. 搜索框：对 `pattern` + `samples` 做子串匹配，支持 `正则` 开关；命中数实时显示；
2. 级别 chips（错误/警告/信息/调试/未知）多选，带每级计数；
3. "只看此模式"（模式卡上的按钮）→ 过滤掉其它组；
4. 排序下拉（ORD-1）；
5. 键盘：`/` 聚焦搜索框，`Esc` 清空。
**验收**：搜索 `timeout` 时只剩含该词的组，计数同步变化。

### TL-1 没有时间维度可视化

**现状**：只有一行"时间范围：A → B"和"首现时间"。
**期望**：
- 顶部一条**全局时间柱状图**（30 桶，纯 `<svg>`/`<div>` 实现，CSS 高度），点选桶 → 过滤到该时间窗；
- 每个模式卡内嵌**迷你分布条**（同 30 桶，`aria-label="分布"`），能一眼看出"突然开始爆"还是"一直存在"；
- 柱状图 hover 显示 `bucket 时间范围 + 条数`；键盘可达（`tabindex=0` + 方向键）。
**验收**：E1 的全局柱状图必须能看出后半段变高；模式 `ERROR timeout` 的迷你条同样。

### RANGE-1 没有"时间窗"选择

**期望**：`最近 5 分钟 / 30 分钟 / 1 小时 / 全程`，以及"只看最后 N 行"。切换只重算展示，不重新解析（records 缓存）。
**验收**：切到"最近 1 分钟"后 count/范围同步更新，且不闪烁。

### EXP-1 报告只有 Markdown，且只导 30 组

**现状**：`B1` 生成 Markdown，`slice(0,30)`；复制失败静默（`catch(()=>{})`）；`级别分布` 丢 unknown；不含样例。
**期望**：
- 三种导出：`Markdown`（人看）、`CSV`（表格：`rank,count,level,first_ts,last_ts,pattern,sample_line_nos`）、`JSON`（完整结构，含 samples 与 buckets，便于二次分析）；
- Markdown 增加：`## 未知级别占比`、`## 时间分布`、每组 ≤ 2 条样例（可选开关）；
- 模式数量：默认全量，提供"只导前 N"；
- 复制失败要有 toast/`role="status"` 提示，且提供 `下载 .md/.csv/.json` 兜底（`Blob` + `URL.createObjectURL`）；
- 文件名带时间戳：`log-triage-2026-12-18T1059.md`。
**验收**：E3 的报告必须写明 `unknown 3`；CSV 用 Excel 打开不乱码（加 BOM）。

### UI-2 模式卡信息密度不够

**现状**：`#rank | 级别 | N 次 | [突增 x倍] | 首现时间`，下面一整块等宽模式串，再下面"查看样例（3 条，来自第 … 行）"。
**期望补齐**：
- `末次时间`、`持续时长`、`每分钟速率`（有 ts 时）；
- 模式串**行内高亮** `<N>`/`<TS>`/`<IP>` 占位符（用 `<mark>` 或 span 上色，弱化变量，突出结构）；
- 点击行号跳到 `textarea` 对应行并选中（`el.setSelectionRange(start,end)` + `scrollTop` 计算）；
- "复制此模式"按钮（只复制 pattern 原文）；
- "只看此模式"、"与上一组对比"；
- 展开区加"该模式全部出现行号"（前 200 个），便于回原文定位。

### SAMPLE-1 示例菜单缺常规交互

**现状**：`aria-expanded` 切换；无外点关闭、无 Esc、无方向键；点了示例**不会**自动分析（源码里 `onAnalyze: () => setTimeout(()=>{},0)` 是死代码，见 DEAD-1）。
**期望**：`role="menu"` / `menuitem`，`Esc` 关闭、`click-outside` 关闭（`pointerdown` 监听）、上下键选择、回车触发；选择后**自动开始分析**并聚焦结果区。
**验收**：键盘可从"用示例试一下"进入菜单、选第 2 项、回车后结果出现。

### UI-3 空态/引导

**现状**：空态只有一句"先把日志贴进来"。
**期望**：空态展示 3 个格式示例（点击即填）+ "拖入文件"提示 + "分析在本地完成"说明（强化隐私卖点）。另加一行"支持：ISO / nginx / syslog / epoch / 纯时间 / 多行栈"。

---

## 6. P2 — 工程与无障碍

### A11Y-1 结果区没有 live region

**要求**：分析结束（含报错、截断、0 结果）后，用 `role="status" aria-live="polite"` 播报一句摘要：`分析完成：1.2 万行，37 个模式，8 个错误模式，2 个突增`。加 `.sc-sr-only` 工具类（`position:absolute;clip-path:inset(50%)`）。
### A11Y-2 结果卡不可聚焦
**要求**：`article.sc-card` 加 `tabindex="0"`（或改成标题 + `aria-labelledby`），`查看样例` 按钮加 `aria-controls` 指向唯一 id 的样例区，`aria-expanded` 与 `hidden` 同步。
### A11Y-3 色彩不能是唯一编码
**要求**：级别除颜色外必须有文字（现在有 `错误/警告/…` 徽章 ✅，保持）；突增徽章除红色外带 `↑` 图标。
### DEAD-1 死代码与假接口
`onAnalyze: () => setTimeout(() => {}, 0)` 是空实现；`elapsedMs` 保留但显示 `0 ms`（E1）。修：示例选择后直接调 `runAnalyze()`；耗时 `< 0.1` 时显示 `<0.1 ms`，或改用 `performance.measure` 并显示微秒。
### MSG-1 文案与数字一致性
- `总行数 / 有效行` 不一致时必须解释（TRUNC-1）；
- "跳过空行 N" 与 `skippedLines` 语义对齐（空白行，不含截断）；
- 报告与 UI 用同一套术语（建议 UI 用"行/记录/模式"，报告用同名）。
### PERF-1 渲染上限
"展开其余 N 个模式"会一次性插 2 000 个 `article`（E19）。加窗口化：默认挂 200，滚动加载（`IntersectionObserver`），或直接 `content-visibility: auto; contain-intrinsic-size: 0 120px`。
### CACHE-1 无状态保持
刷新即丢输入。用 `sessionStorage` 存最后一次输入（>1 MB 就不存），顶栏给"恢复上次"；**不要**默认恢复（隐私）。
### DARK-1 深色模式
现有 `sc-*` token 已抽象，补 `@media (prefers-color-scheme: dark)` 下 `--sc-ink-*` 反色即可；`<mark>` 高亮色需单独校验对比度 ≥ 4.5:1。
### TEST-1 零测试
把第 9 节矩阵做成 `analyze.test.ts`（vitest，纯函数，无 DOM），fixture 直接抄本文档的输入串。CI 门槛：`analyze` 行覆盖率 ≥ 85%。
### BUNDLE-1 体积
不要把 `analyze.ts` 和 React 打包在一起；Worker 独立 chunk，主 chunk 增量 ≤ 10 KB gzip。
### SEC-1 隐私自证
保持零请求；可选加一行"本次分析未产生任何网络请求"（用 `PerformanceObserver` 统计 `resource` 条目数，纯本地判断，不上报）。
### I18N-1（可选）
界面中文已够用；但**级别关键词**必须多语言（见 LVL-1 的中文分支），这才是真正的 i18n 需求。

---

## 7. 目标架构

```
src/
  App.tsx                    // 页面（现有 Y1），只做布局/交互
  components/
    SummaryCards.tsx         // X1
    PatternCard.tsx          // Q1 + TL-1 迷你分布
    Timeline.tsx             // 新增：全局桶状图 + 时间窗选择
    SampleMenu.tsx           // q1 + SAMPLE-1 交互
    ExportMenu.tsx           // 新增：md/csv/json
    DropZone.tsx             // 新增：IN-1
  lib/
    analyze.ts               // 纯函数：records → groups → result（可在 Worker 里跑）
    parse-time.ts            // FMT-1 + TZ-1 的解析器数组
    detect-level.ts          // LVL-1
    normalize.ts             // NORM-1
    template.ts              // TPL-1 Drain + SIM-1
    spike.ts                 // SPIKE-1 桶化
    report.ts                // B1 的三格式导出
  workers/analyze.worker.ts  // WORKER-1
  styles/sc-*.css            // 沿用设计系统
```

### 数据模型（Worker 边界，必须可结构化克隆）

```ts
type Level = 'fatal' | 'error' | 'warn' | 'info' | 'debug' | 'unknown';

interface Record {            // 逻辑记录（MULTI-1）
  startLine: number;          // 1-based，原始行号
  endLine: number;
  raw: string;
  ts: number | null;          // epoch ms（TZ-1 统一后）
  tz: string;                 // 'Z' | '+08:00' | 'local'
  hasDate: boolean;
  level: Level;
}

interface Group {
  key: string;                // 全量归一化模板（MERGE-1）
  display: string;            // ≤240 字符 + …
  template: string[];         // TPL-1
  wildcards: number[];
  count: number;
  level: Level;
  firstTs: number | null;
  lastTs: number | null;
  buckets: number[];          // length = bucketCount
  samples: { lineNo: number; ts: number | null; text: string; truncated: boolean }[];
  aliases: string[];          // SIM-1 合并进来的变体
  spike: { score: number; tailCount: number; baseRate: number; ratio: number } | null;
}

interface AnalysisResult {
  totalLines: number; analysedLines: number; droppedLines: number; blankLines: number;
  recordCount: number; timedRecords: number;
  groups: Group[];
  firstTs: number | null; lastTs: number | null;
  levelCounts: Record<Level, number>;
  buckets: number; bucketMs: number;
  tzOffsets: string[];
  timings: { parse: number; cluster: number; detect: number; total: number };
  warnings: { code: 'TRUNCATED' | 'NO_TS' | 'SPIKE_DISABLED' | 'OVER_LIMIT'; detail: string }[];
}
```

---

## 8. 实施顺序（6 个 PR，每个独立可验收）

| PR | 内容 | 依赖 | 验收 |
|---|---|---|---|
| PR-1 | `parse-time.ts` + `detect-level.ts` + `normalize.ts` 抽模块；FMT-1 / TZ-1 / LVL-1 / NORM-1 | — | 矩阵 E3–E5、E8、E14、E17、E20 全绿 |
| PR-2 | 记录装配（MULTI-1）+ key/display 分离（MERGE-1）+ 样例代表化（SMP-1） | PR-1 | E6、E7、E10 |
| PR-3 | TPL-1 + SIM-1 + SPIKE-1 + ORD-1 + 截断提示（TRUNC-1） | PR-2 | E11、E16、新增近义 fixture |
| PR-4 | Worker + 进度/取消（WORKER-1）+ 渲染上限（PERF-1） | PR-3 | 20 万行 < 1.2 s，可取消 |
| PR-5 | IN-1 文件/拖拽 + RANGE-1 + FLT-1 + TL-1 + UI-2 | PR-4 | 20 MB 文件可分析；搜索/过滤可用 |
| PR-6 | EXP-1 + A11Y-* + SAMPLE-1 + DEAD-1 + CACHE-1 + DARK-1 + TEST-1 | PR-5 | 报告含 unknown/样例；键盘全流程通 |

每个 PR 的 DoD：矩阵对应行通过 + `analyze.test.ts` 覆盖新增分支 + 无新增网络请求 + 包体增量达标。

---

## 9. 回归矩阵（直接当 fixture 用）

| ID | 输入 | 期望（验收） |
|---|---|---|
| R-ISO | 30 行内置事故样例 | 30 行 / 5 模式 / 1 突增 / 级别分布 16 INFO + 14 ERROR（与原样例一致） |
| R-TZ | `T10:00:01+08:00`、`T02:00:02Z`、`T10:00:03.123+08:00` | 范围 `10:00:01 → 10:00:03.123`；模式串 `[<TS>+<TZ>]`；`tzOffsets = ['+08:00','Z']` |
| R-FMT1 | 3 行 RFC3164 | 带时间戳 3/3 |
| R-FMT2 | 3 行 epoch 秒 | 带时间戳 3/3，年份 2023 |
| R-FMT3 | 4 行四格式混合 | 带时间戳 4/4 |
| R-JAVA | E6 输入 | 模式数 = 2；顶级模式级别 error；`+1 变体` |
| R-PY | E7 输入 | 模式数 = 1 |
| R-APACHE | 2 行 access 500 | 级别 error；模式串含 `"<METHOD> <PATH>"`；`+0800` 归一到 `<TZ>` |
| R-LONG | 2 行 320 字符仅尾不同 | 模式数 = 2 |
| R-TRUNC | 60 000 行 | `analysedLines=50000`、`droppedLines=10000`、UI 显示截断警告 |
| R-SPIKE-TIE | 40 行同一时刻 | 不出现突增；`warnings` 含 `SPIKE_DISABLED` |
| R-LEVELS | `503` / `404` / `panic:` / `<3>` | error / warn / error / error |
| R-CN | 中文"错误"两行 | 级别 error，模式数 1 |
| R-NOISE | 50 行近义未知日志 | 模板数 ≤ 12 |
| R-EMPTY | 空白输入 | 报错文案不变："先把日志贴进来" |
| R-LIMIT | 5.88 MB | 报错文案不变，且提供"只分析最后 N 行"入口 |
| R-A11Y | 屏幕阅读器/键盘 | 分析后播报摘要；`Esc` 关菜单；`/` 聚焦搜索 |

---

## 10. 不要做的事（保住现有优点）

1. **不要**改成服务端分析——"纯本地、日志不上传"是这个工具唯一的差异化卖点，别为了性能破例。
2. **不要**为了聚类引入云端 LLM 调用（违反第 1 条，也违反离线可用）。
3. **不要**把界面做重：现在"贴 → 点 → 看"三步是对的，新增能力必须收在折叠区/次级面板里。
4. **不要**改文案里的承诺数字（"最多分析 5 万行"）除非同步改实现——现状是文案说 5 万，实现也 5 万，但**不告诉用户被截了**，这是唯一要补的。
5. **不要**把所有模式一次性渲染到 DOM（E19 已经证明会膨胀）。
6. **不要**丢掉键盘可达性（现在 textarea/button 天然可用，别用 div+onClick 替换）。