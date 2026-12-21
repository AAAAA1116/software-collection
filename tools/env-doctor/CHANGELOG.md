# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.2] - 2026-12-18

**整站体检 P0 修复**（提交 `95dce47`，工时并入 `docs/耗时台账.md`「全站 v1.1」行）。
> 本条目为 2026-12-19 补记，原因同 ddl-board 0.1.2。

### Fixed

- **FALSEPOS-1 误诊治理**（体检报告的头号问题）：旧匹配是「裸正则全文命中」，
  一句正常英文就能触发阻塞级误诊。现在每条规则可声明：
  - `excludes`：命中任一负例 → 整条规则作废
  - `requires`：必须至少命中一个上下文信号才算数
  原则是**收窄而不是删规则**——`Killed` 在真正的 OOM 语境里仍是真信号
- **SUPERSEDE-1**：被更具体规则折叠（supersedes）的匹配不再静默消失，
  进 `suppressed` 列表显式展示给用户

### Added

- **X-1 无障碍**：接入 `LiveStatus` 播报诊断结果

### Technical

- 单测 47 → **73**（误诊正反例、suppressed 折叠、规则审计）
- 端到端脚本同步扩充（`scripts/e2e-env-doctor.mjs`）

## [0.1.1] - 2026-12-18

**规则库扩充**：22 → 28 条。由**无对话记忆的新代理**完成（任务说明见 `docs/交给新会话干活.md`），
主会话验收后合并。

### Added

- 6 条新规则，覆盖此前空白的类别：

| 规则 | 类别 | 说明 |
|---|---|---|
| `git-push-rejected` | 版本控制 | push 被拒（non-fast-forward / fetch first）；区分 `--force` 与 `--force-with-lease` |
| `git-merge-conflict` | 版本控制 | 合并冲突；含冲突标记清理与 `git add` 流程 |
| `pip-externally-managed` | Python | PEP 668 拦截；强调「不是权限问题，加 sudo 更糟」 |
| `sqlite-database-locked` | 数据库 | SQLite 写锁；`busy_timeout=0` 是根因，WAL + 缩短事务 |
| `docker-build-copy-failed` | 容器 | COPY 源路径相对「构建上下文」，不是 Dockerfile 目录 |
| `integrity-mismatch` | 依赖安全 | EINTEGRITY；强调不能靠删 integrity 字段绕过校验 |

- 测试 37 → **47 个**（新增 10 个用例，含 `fetch first` / `non-fast-forward` / `SQLITE_BUSY` / COPY failed 等变体）

### 说明

- 其中 4 条规则的报错原文是**实测复现**的（git push/merge 临时仓实测、`node:sqlite` 实测默认锁行为、pip 真实输出）；
  docker 与 EINTEGRITY 用官方格式文本，未实际触发（受限环境无 daemon / 未损坏缓存）——已在规则 note 里标注判断依据。
- 验收（主会话独立复跑）：单测 47/47、构建通过、`pnpm check` 通过、
  `scripts/audit-rules.mjs` 审计 28 条全部合格、6 条新规则实测命中且对普通文本无误伤。

## [0.1.0] - 2026-12-17

首个可用版本，已上线。

### Added

- **报错诊断**：贴上报错原文 → 根因 / 修复步骤 / 验证方式 / 标签
  - 规则库 **22 条**，覆盖：依赖构建、网络证书、系统进程、前端部署
  - 每条规则含 `cause`（根因）、`fixes`（修复）、`verify`（验证）——缺一不收
  - `supersedes` 机制：更具体的规则命中时压掉泛规则，避免刷屏
  - 排序：阻塞级 → 警告 → 提示；同级内命中数多的优先
  - 未命中时明确说明 + 给排查建议，**不瞎猜**
- **环境快照**：
  - 一键复制采集命令（Windows / Linux 各一条）
  - 解析 `key=value` 输出，识别未安装项
  - 版本风险判断：Node < 20 阻塞 / 20–21 警告 / 22+ 通过
  - 生成**条件化**的新机器复现脚本（缺 Node 才生成安装步骤）
- **规则库浏览**：可搜索全部规则，查看根因与修复
- **导出报告**：诊断结果可复制为 Markdown
- **移动端适配**、无 console 错误、无失败请求

### Technical

- 47 个单元测试（含「规则库健康度」元测试：每条必须有 cause/fixes、正则必须能编译、supersedes 引用必须存在）
- 19 项 Playwright 端到端测试（真实输入报错 → 点诊断 → 校验输出）
- 纯静态部署（零后端），产物 265KB / gzip 85KB
- 内嵌 SVG favicon（避免浏览器自动请求 404）

### Known Limitations

- 规则库只覆盖已收集的 22 类，新报错需补充规则
- 不自动读取本机环境（浏览器限制），需手动跑采集命令
- 不覆盖所有平台差异（以 Windows + Linux 为主）
- 规则靠正则匹配，报错文案被改写时可能漏判
