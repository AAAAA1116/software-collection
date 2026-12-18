# env-doctor 改进工作单 v1

> 目标读者：编码代理。human 只做验收。
> 被测对象：`https://software-collection.pages.dev/tools/env-doctor/`（构建产物 `assets/index-C4iEOz5w.js`，276 KB；React + 共享 `sc-*` 设计系统；与 log-triage 同一套壳）。
> 源码链接同样是 `github.com/TODO/software_collection` 占位符，不可达；结论全部来自**运行时实测 + 打包产物反推**（压缩后标识符 → 职责的对照见 1.3）。
> 证据文件：`ed-rules.json`（从 bundle 里抽出的 28 条规则数据）、`ed-tests.json`（三标签页行为实测）、`ed-harness.mjs`（CDP 复跑脚本）、`env-doctor.png`。
> 配套阅读：`log-triage-改进工作单.md`（同一套设计系统的姊妹工具，第 9 节的"一致性条款"要与它对齐）。

---

## 0. 执行约定

1. 条目 ID 进入提交信息与测试名。
2. 不许引入依赖（无 vitest 以外的测试框架、无 markdown 解析库）。
3. 保持零网络请求：诊断在本地完成，不查询任何在线错误码库。
4. 保持 `sc-*` token 与现有文案语气（"它不会瞎猜"这种克制口吻是产品资产，别改成营销腔）。
5. **规则数据要能通过"正例/反例"双向回归**——这是本次改造的核心验收手段，见第 8 节。

---

## 1. 现状

### 1.1 三个标签页

| 标签 | 组件 | 职责 |
|---|---|---|
| 报错诊断 | `xh` | 贴报错 → 匹配规则 → 展示"为什么错 / 怎么修 / 怎么确认修好了" |
| 环境快照 | `Dh` | 贴 `key=value` 采集输出 → 环境表 + 问题列表 + 生成"重装环境复现脚本" |
| 规则库 28 | `Rh` | 搜索 + `<details>` 列表 |

### 1.2 匹配算法（`Nh`）

```
match(input):
  text = input.trim()
  if empty → { ok:false }
  for rule of RULES:                         // 28 条
    hits = []
    for pattern of rule.patterns:            // 共 128 条，全部是字符串 → new RegExp(p, 'i')
      m = text.match(re)                     // ★ 全文任意位置，无锚点、无行上下文
      if m: hits.push(m[0].slice(0,120))
    if hits.length: matched.push({ rule, hits: [...new Set(hits)] })
  suppressed = ∪ { rule.supersedes } of matched
  result = matched − suppressed              // ★ 被 supersede 的规则直接删除，不留痕迹
  sort by (severity 权重 blocking<warning<info) → hits.length desc → rule.id localeCompare
  UI 默认只渲染前 3 条 + "展开其余 N 条"
```

### 1.3 关键函数表

| 标识符 | 职责 |
|---|---|
| `cn` | 规则数组（28 条，字段：`id/title/severity/tags/patterns/cause/fixes/verify/note/supersedes`） |
| `Nh` | 诊断匹配 + supersede 过滤 + 排序 |
| `_h` | 快照 `key=value` 解析 + 3 个 findings（node/pnpm/git） |
| `Oh` | 生成复现步骤 + 校验清单（**内容写死本仓库**） |
| `zh` | Markdown 报告 |
| `Ch` | 复现脚本纯文本 |
| `qi` | 采集命令（PowerShell / bash 两版） |
| `xh` / `Dh` / `Rh` | 三个标签页组件 |

### 1.4 规则数据体检（客观指标）

- 28 条规则 / **128 条 pattern** / **0 条非法正则**（`new RegExp` 全部可编译 ✅）。
- 严重度分布：blocking 17 / warning 8 / info 1（`proxy-detected`）。
- 每条都有 `cause` + `fixes` + `verify`；11 条有 `note`；2 条有 `supersedes`（`pnpm-ignored-builds → esbuild-eperm`、`pino-pretty-missing → module-not-found`）。
- 规则覆盖：依赖/构建 9、网络/证书 3、部署/nginx 4、Git 2、Docker 2、Node/TS 2、权限 2、其他 4。

### 1.5 一句话能力边界

> 当输入**就是一段完整报错**且**包含明确错误码**时，这个工具的产出质量相当高（`cause` 写得具体，`fixes` 有取舍，`note` 有判断依据——这是它比同类工具强的地方）；
> 但匹配层是"裸正则全文命中"：**一句正常英文就能触发"阻塞级"误诊**，**被 supersede 的规则会消失得无影无踪**，**规则库搜不到错误码**，**生成的"复现脚本"其实是作者私有仓库的构建流水线**。

---

## 2. 实测证据

| # | 场景 | 输入 | 实测 | 判定 |
|---|---|---|---|---|
| E1 | 空输入 | — | 报错"先把报错贴进来" | ✅ |
| E2 | 正常文本 | `INFO server started on port 3000 / All checks passed.` | "没匹配到已知规则" | ✅ |
| E3 | **正常英文被误诊** | `Process was killed by the user after review.` | 命中 **`oom`（阻塞）** | ❌ FALSEPOS-1 |
| E4 | **正常英文被误诊** | `The date of the release is in the past, no action needed.` | 命中 **`ssl-time`（警告）** | ❌ FALSEPOS-1 |
| E5 | 问号串 | `Frequency: 6 ?????? marks` | 命中 `csv-bom`（`\?\?\?\?\?\?`） | ❌ FALSEPOS-1 |
| E6 | supersede 吞规则 | `Cannot find package 'pino-pretty'` + `ERR_MODULE_NOT_FOUND` | 只显示 `pino-pretty-missing`，`module-not-found` **无任何提示地消失** | ❌ SUPERSEDE-1 |
| E7 | 多规则 | EADDRINUSE + ECONNREFUSED + ERESOLVE + 0308010C + EBADENGINE | 命中 5 条，显示 3 条 + "展开其余 2 条"，顺序 = 严重度 → 命中片段数 | ⚠️ SCORE-1 |
| E8 | 超长 | 50 001 字符 | "太长了（超过 5 万字符），只贴最关键的几十行就够了" | ✅ |
| E9 | 复制报告 | EADDRINUSE 两条 | Markdown 生成成功；但 `**怎么确认修好了**` 被包进 ` ```bash `，内容是中文散文 + 反引号 → **不是可执行块** | ❌ REPORT-1 |
| E10 | 快照正常 | node=v18.20.4 / pnpm=9.1.0 / git=2.43 | 环境表正确；1 条 finding（Node 过旧）；6 步脚本 | ⚠️ 见 E11 |
| E11 | 快照脚本内容 | 同上 | `git clone <你的仓库地址> software_collection`、`pnpm dev # 门户 → http://localhost:5173`、`pnpm --filter @sc/hub build`、`node scripts/build-site.mjs`、`deploy/deploy-site.sh`、`wrangler pages deploy site` | ❌ SNAPSHOT-1（通用工具输出了私有仓库流水线） |
| E12 | 快照 Node 缺失 | `node=node : 无法将"node"项识别为 cmdlet 的名称` | 正确识别"未安装或不在 PATH 里" | ✅ |
| E13 | 快照垃圾输入 | `hello world / this is not a snapshot` | "没解析出任何字段" | ✅ |
| E14 | 规则库搜索错误码 | 搜 `EADDRINUSE` | **0 条**（搜索只覆盖 title/id/cause/tags） | ❌ RULES-1 |
| E15 | 规则库搜索词 | 搜 `docker` | 2 条 | ✅（靠 tags） |
| E16 | 无障碍 | 诊断结果区 | 无 `aria-live` / 无 `role=status`（只有"没匹配"空态带 `role=status`）；tab 用 `aria-pressed` 而非 tablist | ❌ A11Y-1 |
| E17 | 移动端 375px | — | 无横向溢出 | ✅ |
| E18 | 性能（离线基准，128 条 pattern） | 46.8k 字符 `updated date info` 重复 | 79.3 ms（`date.*past` 的贪婪回溯）；普通输入 ≈ 0 ms | ⚠️ PERF-1（低优先） |

**误诊率（小样本）**：11 条"本不该命中任何规则"的正常英文里，**6 条命中了规则**（`Killed`→OOM、`date…past`→证书时间、`permission denied`→EACCES、`????????`→CSV BOM）。这是这个工具最伤信任的地方——它自己写着"它不会瞎猜「可能是网络问题」——那没有帮助"，但一条"进程被用户手动 kill"的普通描述，会被判成"内存不足（阻塞）"。

---

## 3. P0 — 正确性

### FALSEPOS-1 裸正则全文命中 → 阻塞级误诊

**根因**：`for pattern of patterns: new RegExp(pattern,'i').test(整个输入)`。没有锚点、没有行上下文、没有词边界，`Killed` / `date.*past` / `permission denied` 这类"通用英文词组"直接当签名用。

**期望**：分成"签名型"和"宽松型"两级，并引入上下文要求。

**实现要点**：规则 schema 升级（见 6.1），把 `patterns: string[]` 换成：

```ts
interface Pattern {
  re: string;                                   // 正则源码
  anchor: 'line' | 'input' | 'lineStart';       // ★ 默认 'line'：逐行匹配，不跨行
  weight: number;                               // 1..3，越具体越高（含错误码 = 3）
  loose?: boolean;                              // true 时必须靠 requires/excludes 兜住
}
interface Rule {
  requires?: { anyOf?: string[]; allOf?: string[]; minHits?: number };  // 上下文要求
  excludes?: string[];                          // 负例正则，命中则整条规则作废
  errorCodes?: string[];                        // 供搜索与"错误码速查"用
}
```

具体修法：
- **锚定行**：`anchor:'line'` → `text.split('\n').some(line => re.test(line))`，命中片段取该行；这样 `date.*past` 不会跨两行误伤，`Killed` 也只在自己那一行起作用。
- **加 requires**：`oom` 规则要求同输入内至少再命中 `exit code 137|OutOfMemory|OOMKilled|JavaScript heap out of memory|Cannot allocate memory` 之一，或命中 `Killed` 的那一行同时含 `process|signal|pid` 之类。裸 `Killed` 单独出现 → 不出结论，只在"全部规则"里作为弱信号。
- **加 excludes**：`oom` 的负例 `/(was|been|is) killed (by|from) (the )?(user|review|request)/i`；`ssl-time` 的负例 `/\b(?:in|of|during) the past\b/i`（"in the past" 是时间状语，不是证书过期）；`csv-bom` 把 `\?\?\?\?\?\?` 从 pattern 里删掉，改成要求同输入含 `csv|excel|xlsx|导出`（requires）。
- **`permission denied`**：从 `eacces` 的独立签名降级为 `loose:true` + `requires:{anyOf:['EACCES','EPERM','EACCES: permission denied','open .* EACCES']}`。
- 判定阈值：一条规则要在"命中 ≥1 个 weight≥2 的 pattern"或"命中 ≥2 个 pattern"时才输出；否则只进"低置信"区。

**验收**：第 8 节的 11 条负面样例**全部 0 命中**；E1–E7 的正例仍按原样命中。

### SUPERSEDE-1 `supersedes` 静默删除规则

**现状**：`suppressed = ∪ matched.supersedes`，被压制规则**从结果里消失**。实测 E6：输入同时含 `Cannot find package 'pino-pretty'` 与 `ERR_MODULE_NOT_FOUND`，只输出前者。如果用户的真实问题是另一个模块（只是恰好也报了 pino），或者 pino 规则没修好，用户永远看不到第二条。
**期望**：**折叠而非删除**。
**实现要点**：
- `matched` 保留全量，给被压制的规则加 `suppressedBy: ruleId`；
- UI：在主规则卡片底部追加一行 `同时还命中 module-not-found（已折叠）· 展开`，展开后显示该规则完整内容（同一套渲染）；
- 报告：`> 已折叠：module-not-found（由 pino-pretty-missing 优先覆盖，理由：更具体）`；
- `supersedes` 数据结构从 `string[]` 升级成 `{ id: string; why: string }[]`，报告里输出 `why`。
**验收**：E6 必须能展开看到 `module-not-found`，且 Markdown 报告里出现"已折叠"条目。

### RULES-1 规则库搜不到错误码

**现状**：`Rh` 的过滤只查 `title / id / cause / tags`。实测搜 `EADDRINUSE` → **0 条**（而 `port-in-use` 的 patterns 里明明白白有它）。
**期望**：搜索这件事必须命中用户最自然的查询词。
**实现要点**：
- 搜索范围加 `patterns`（原始 pattern 源码）、`errorCodes`、`fixes`、`verify`；
- 结果里高亮命中词（`<mark>`），并在命中来自 pattern 时标注"命中签名：`EADDRINUSE`"；
- 顶部加"常见错误码"chips：`EADDRINUSE / ECONNREFUSED / ETIMEDOUT / ENOTFOUND / EACCES / EPERM / ERR_MODULE_NOT_FOUND / EINTEGRITY / ERESOLVE / EBADENGINE / 137 / 403 / ChunkLoadError / TS2307`；
- 空结果时给建议："试试错误码本身，或去「报错诊断」贴原文"。
**验收**：搜 `EADDRINUSE` ≥1 条；搜 `137` 命中 `oom`；搜 `TS2307` 命中 `ts-module-type`。

### REPORT-1 Markdown 报告结构坏

**现状**（实测 E9 的原文）：
```
**怎么确认修好了**

```bash
`ss -tlnp | grep :<端口>` 为空，或应用启动日志显示监听成功
```
```
`verify` 是"散文 + 内联反引号"，被硬塞进 ` ```bash ` 围栏 → 渲染成一段假命令。`hits` 也用内联反引号拼接，命中里若含反引号/换行会破格。
**期望**：报告要能直接贴进工单/文档。
**实现要点**：
- `verify` 用 ` ```text ` 围栏，或直接渲染成引用块；
- 规则 schema 增加 `verifyCommands?: string[]`（真正可执行的命令）与 `verifyText`（人读的判定标准），报告里分开输出；
- `hits` 用 `hits.map(h => '`' + h.replace(/`/g, "'") + '`')`；
- 标题行补规则 id：`## 1. 端口被占用 \`[blocking]\` · port-in-use`；
- 顶部加汇总：`命中 3 条（阻塞 2 / 警告 1）`；
- 结尾加"如果都不匹配"的分支（现在报告里完全没有），与 UI 空态的文案保持一致。

### SNAPSHOT-1 "环境复现脚本"输出的是作者私有仓库的流水线

**现状**（E11 实测）：`git clone <你的仓库地址> software_collection` / `pnpm dev # 门户 → http://localhost:5173` / `pnpm --filter @sc/hub build` / `node scripts/build-site.mjs` / `deploy/deploy-site.sh` / `wrangler pages deploy site`。
这是**公开站点**上的工具，任何访客点"分析"都会拿到这套只对作者本人有意义的命令；而页面承诺的是"重装系统时的环境复现脚本"，输出却是"克隆这个项目并构建"，概念错位。
**期望**：拆成两段，且默认只输出通用的那一段。
**实现要点**：
```
A. 通用环境复现（默认，对所有人生效）
   1. 系统与 shell（os= 字段）
   2. Node / npm / pnpm / corepack 版本与切换方式（nvm / fnm / winget / corepack）
   3. git 身份与 SSH 密钥（只在检测到缺失时给步骤）
   4. 代理变量与 registry（检测到 HTTP_PROXY/HTTPS_PROXY/ALL_PROXY、npm config get registry 时给出）
   5. 全局工具清单（有则记录，无则跳过）
B. 项目专属（可选，需要用户填仓库地址）
   输入框「仓库地址」→ 生成 clone / install / dev / build；未填则整段不出现
```
- 文案改成"通用环境复现脚本（可选：附加项目命令）"；
- UI 上 B 段默认折叠，并在标题旁标注"以本仓库为例"；
- **不要**在这些命令里出现 `@sc/hub`、`deploy-site.sh` 这类私有路径，除非用户填了对应仓库。
**验收**：不填仓库地址时，脚本里不出现任何 `@sc/`、`software_collection`、`wrangler` 字样；填了之后才出现，且用用户填的地址。

---

## 4. P1 — 判定质量

### SCORE-1 排序依据不可解释

**现状**：严重度 → **命中片段数** → id 字典序。命中片段数取决于该规则写了几条同义 pattern（`port-in-use` 3 条全命中 → 3 hits），不是错误相关性；同分时按 id 首字母，纯属偶然。
**期望**：排序 = `severity` × `specificity`，且 UI 说明依据。
**实现要点**：
- 每规则算 `score = Σ hit.weight`（pattern 级权重，见 FALSEPOS-1）+ `severityBonus`；
- 同分按 `firstHitPosition`（报错首行优先）→ `rule.id`；
- 结果头部加一行小字：`按「阻塞程度 + 签名具体度」排序`；
- 提供"按报错出现顺序"切换（容错：用户想按日志先后看）。
**验收**：E7 的 5 条里，`EADDRINUSE`（weight 3，含错误码）排在 `EBADENGINE` 之前；顺序与 hits 数量解耦。

### CONF-1 没有置信度，二值判断

**期望**：`confidence: 'high' | 'medium' | 'low'`。`low` 的卡片顶部提示"这句报错有歧义，先从最可能的一条试"，并默认排在 `high` 之后（即使它是 blocking——但要显式说明"低置信的阻塞项"）。
**验收**：E3/E4 这类宽松命中若有残留，必须是 `low` 且标注歧义。

### COVER-1 规则库缺口（从实测报错里长出来的）

按"真实报错高频"补 8 条（每条都要 28 条同款质量：cause + fixes + verify + note）：
1. `CORS` 预检失败（`blocked by CORS policy` / `No 'Access-Control-Allow-Origin'`）
2. Vite 端口被占后自动换端口导致 HMR 连不上（`Port 5173 is in use, trying another one`）
3. `sharp` / `canvas` 原生模块 `Could not load the "sharp" module`（node 版本/架构不匹配）
4. `ENOSPC` 磁盘满（`no space left on device`）
5. Windows `EPERM: operation not permitted, unlink`（杀软/文件占用，DSH 自己就踩过）
6. `git` `dubious ownership`（`detected dubious ownership in repository`）
7. Cloudflare Pages `Build failed` / `wrangler` 认证过期
8. Node ESM `ERR_REQUIRE_ESM` / `Cannot use import statement outside a module`
另外补 `errorCodes` 字段，让 COVER 的新规则也能被 RULES-1 搜到。

### PERF-1 预编译 + 行切分

**现状**：每次诊断重新 `new RegExp` 128 次；`.*` 会跨行贪婪（实测 46.8k 字符的 `date info` 重复耗时 79 ms）。
**实现要点**：模块加载时预编译一次（Map 缓存）；`anchor:'line'` 的 pattern 在**行数组**上跑，天然不跨行；给单次诊断加 ≤ 20 ms 的软预算与 `console.time` 埋点（超预算才告警）。
**验收**：E18 的输入耗时 ≤ 15 ms。

---

## 5. P1 — 产品/交互

### UI-1 结果区可操作性不足

期望补：
- 每条规则卡：`复制这条结论`（含 cause + fixes + verify）、`复制命令`（只复制 verifyCommands）；
- 顶部过滤：`只看阻塞 / 只看警告`；
- "把所有 fix 命令按顺序合成一个待办清单"（很多人真正想要的是这个）；
- 折叠区默认展开阻塞级，警告级折叠。

### UI-2 快照页的信息密度

- 环境表加"期望 vs 实际"列（`node 22+ / 实际 v18.20.4` → 直接红）；
- findings 关联规则 id，点击跳到「报错诊断」并预填示例（见 DEEP-1）；
- 增加"采集中缺少的项"提示：采集命令要求 6 个字段，若贴回来缺 `os` 或 `pnpm`，明确说"缺少 X，可能没贴全"。

### DEEP-1 三个标签页之间没有联动

- 规则库点某条 → 跳到诊断页并用该规则的 `examples[0]` 预填（schema 新增 `examples`）；
- 快照的 finding → 跳到对应规则；
- URL 化状态：`?tab=rules&q=EADDRINUSE`、`?tab=diagnose&rule=port-in-use`，可分享、可刷新保持（**只放规则 id 与搜索词，绝不放用户粘贴的原文**）。

### SNAPSHOT-2 采集与解析覆盖窄

**现状**：只采 `node/npm/pnpm/git/python/os`；解析后只有 node/pnpm/git 出 findings；`os`、`python` 解析了不用；重复 key 不告警；无长度上限（诊断页有 5 万限制，快照没有）。
**期望**：
- 采集命令扩到：`corepack --version`、`docker --version`、`npm config get registry`、`HTTP_PROXY/HTTPS_PROXY/ALL_PROXY`、`node -p process.arch`、磁盘剩余（`df -h .` / `Get-PSDrive C`）、`git config --get user.name`；
- findings 覆盖：registry 指向非官方源、代理变量存在（联动 `proxy-detected`）、Docker 缺失（联动 `docker-daemon`）、磁盘 < 2GB（联动 `ENOSPC`）；
- 解析：未知 key 显示"已忽略 N 行"，重复 key 报警，值里含换行要截断；
- 加输入上限（与诊断页对齐，5 万字符），文案一致。

---

## 6. 目标架构

### 6.1 规则 schema（v2）

```ts
interface RuleV2 {
  id: string;
  title: string;
  severity: 'blocking' | 'warning' | 'info';
  confidence?: 'high' | 'medium' | 'low';       // CONF-1
  platform?: ('windows' | 'linux' | 'mac' | 'any')[];
  tags: string[];
  errorCodes?: string[];                         // RULES-1 搜索
  patterns: Pattern[];                           // FALSEPOS-1
  requires?: { anyOf?: string[]; allOf?: string[]; minHits?: number };
  excludes?: string[];
  cause: string;
  fixes: string[];
  verifyText?: string;
  verifyCommands?: string[];                     // REPORT-1
  examples?: { input: string; expect: boolean }[];  // DEEP-1 + 回归
  related?: string[];
  supersedes?: { id: string; why: string }[];    // SUPERSEDE-1
  note?: string;
}
```

迁移要求：现有 28 条**逐条**补 `patterns[].anchor/weight`、`errorCodes`、`examples`；`verify` 拆成 `verifyText` + `verifyCommands`。这是一个机械但必须做完的 PR（可脚本化：先按"含错误码 → weight 3、含命令输出骨架 → 2、纯英文词 → 1 + loose"自动分类，再人工复核 28 条）。

### 6.2 代码结构

```
src/
  App.tsx                 // Ah，tab 路由（含 DEEP-1 URL 状态）
  tabs/DiagnoseTab.tsx    // xh
  tabs/SnapshotTab.tsx    // Dh
  tabs/RulesTab.tsx       // Rh
  lib/rules.ts            // 规则数据（v2 schema）+ 预编译缓存
  lib/match.ts            // Nh v2：行级锚定 + requires/excludes + 评分 + 折叠
  lib/snapshot.ts         // _h + Oh（通用/项目两段）
  lib/report.ts           // zh（修好的 Markdown）
  lib/collect.ts          // qi 采集命令（按平台生成）
  components/RuleCard.tsx // 复用给诊断结果、折叠区、规则库
```

### 6.3 匹配流水线（v2）

```
lines = input.split('\n')
perLine = lines.map((line, i) => matchersFor(line))       // anchor:'line'/'lineStart'
whole   = matchersFor(input)                              // anchor:'input'（多行签名，如栈/构建日志）
hits    = merge(perLine, whole)
for rule:
  if excludes.some(re => re.test(input)) continue
  if !requiresSatisfied(hits[rule]) continue
  score = Σ hit.weight + severityBonus
  confidence = derive(score, hits)
matched.sort(by score desc, firstHitPos asc)
suppressed = matched.filter(r => matched.some(o => o.supersedes?.some(s => s.id === r.id)))
→ 保留全部，标记折叠
```

---

## 7. 实施顺序

| PR | 内容 | 验收 |
|---|---|---|
| PR-1 | 规则 schema v2 + 迁移 28 条 + 匹配器 v2（锚定/requires/excludes/评分/折叠） | 第 8 节正负例全绿；E3–E6 修好 |
| PR-2 | 报告修复（REPORT-1）+ 结果区交互（UI-1）+ 排序说明（SCORE-1） | E9 报告可粘贴；E7 顺序合理 |
| PR-3 | 规则库搜索与导航（RULES-1）+ 深链（DEEP-1）+ 新增 8 条规则（COVER-1） | 搜 `EADDRINUSE/137/TS2307` 有结果 |
| PR-4 | 快照重写（SNAPSHOT-1、SNAPSHOT-2） | 不填仓库时脚本无私有路径 |
| PR-5 | 无障碍（A11Y-1）+ 性能（PERF-1）+ 一致性收尾 | 键盘可走完诊断全流程 |

---

## 8. 回归矩阵（直接当 fixture）

**正例（必须命中，括号内为必须出现的内容）**

| ID | 输入 | 期望 |
|---|---|---|
| P1 | `Error: listen EADDRINUSE: address already in use :::5173` | `port-in-use`，命中片段含 `EADDRINUSE` |
| P2 | `Cannot find package 'pino-pretty' imported from /app/server.js` | `pino-pretty-missing` + 折叠 `module-not-found`（可展开） |
| P3 | `error:0308010C:digital envelope routines::unsupported` | `openssl-legacy` |
| P4 | `npm ERR! code ERESOLVE / unable to resolve dependency tree` | `eresolve` |
| P5 | `npm ERR! code EINTEGRITY / Unsupported tarball checksum sha512-…` | `integrity-mismatch` |
| P6 | `failed (13: Permission denied)` + nginx 上下文 | `nginx-permission-403` |
| P7 | `remote: [rejected] main -> main (fetch first)` | `git-push-rejected` |
| P8 | `TS2307: Cannot find module 'x' or its corresponding type declarations` | `ts-module-type` |
| P9 | `JavaScript heap out of memory` + `exit code 137` | `oom`，confidence high |
| P10 | `docker: Cannot connect to the Docker daemon` | `docker-daemon` |

**反例（必须 0 命中，这些是当前的真实误报）**

| ID | 输入 | 当前（错误） | 期望 |
|---|---|---|---|
| N1 | `Process was killed by the user after review.` | `oom` | 0 |
| N2 | `The date of the release is in the past, no action needed.` | `ssl-time` | 0 |
| N3 | `Frequency: 6 ?????? marks` | `csv-bom` | 0 |
| N4 | `permission denied message was expected in the test` | `eacces` | 0 或 confidence low |
| N5 | `INFO server started on port 3000 / All checks passed.` | 0 | 0（保持） |
| N6 | `Killed the useless feature from backlog.` | `oom` | 0 |
| N7 | `updated at 3pm, past deadline but ok` | `ssl-time` | 0 |
| N8 | `This module is not found in the docs index but works.` | 0 | 0（保持，注意别新引入） |
| N9 | 纯 JSON 日志 `{"level":"info","msg":"ok"}` | 0 | 0 |
| N10 | 空/空白输入 | 报错 | 报错（保持） |
| N11 | 50 001 字符 | 报错 | 报错（保持） |

**数据约束**（PR-1 的 CI 检查）：
1. 每条规则 `examples` ≥ 1 正例 1 反例；
2. 每条 pattern 必须 `new RegExp` 可编译（现状 128/128 ✅，别退化）；
3. `loose:true` 的 pattern 必须带 `requires` 或 `excludes`；
4. 不许出现纯英文单词（长度 < 12 且不含错误码/路径/命令骨架）作为 `anchor:'input'` 的签名；
5. `verifyCommands` 必须能被 `sh -n` / PowerShell AST 解析（至少不能是散文）。

---

## 9. 不要做的事

1. **不要**接在线错误码库或 LLM 猜因——"本地规则、不瞎猜"是这个工具的信誉来源。
2. **不要**让规则自动执行命令（现在只输出文本，正确）。
3. **不要**为了降低误报把 `Killed` 之类直接删掉——它们在某些上下文里是真信号；用 `requires/excludes` 收窄，而不是删除。
4. **不要**把"规则库"做成不可搜索的长列表——搜索必须覆盖错误码（RULES-1）。
5. **不要**改掉现在这句话：`它不会瞎猜「可能是网络问题」——那没有帮助。` 它是产品的道德承诺，但要让它**成立**（FALSEPOS-1）。
6. **不要**在 URL 里放用户粘贴的报错原文（隐私）。

---

## 10. 与 log-triage 的一致性条款（两份工单共用）

两个工具是同一套壳，改造时必须对齐：

| 维度 | 统一目标 |
|---|---|
| 结果可见数量 | 都是"前 3~15 条 + 展开其余"，且展开状态要有记忆（现在两边都是纯 `useState`，切换 tab 就丢） |
| 复制反馈 | env-doctor 有失败提示，log-triage 是静默 `catch(()=>{})` → 统一成"成功 toast / 失败提示 + 下载兜底" |
| aria-live | 两边都缺 → 统一加 `role="status"` 摘要播报 |
| 输入上限文案 | 都是"超过 N 就报错"，log-triage 另需补"截断提示"（见其 TRUNC-1） |
| 空态语气 | env-doctor 的"没匹配到已知规则 + 下一步建议"是范本，log-triage 应向它靠 |
| 导出 | 都只有 Markdown；统一补 `CSV`（带 BOM）+ `JSON` |