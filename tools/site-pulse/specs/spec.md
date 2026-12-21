# site-pulse · Spec

> **运维闭环工具**：前 6 个工具证明"我能上线"，这个证明"上线出事我能第一时间知道"。
> 诞生原因写在 `docs/故障档案.md`：12-18 体检发现 nginx 反代静默失效（上线即坏、没人知道），
> 监控表「可用性告警」至今是 ⚪。

## 1. 原始需求（当时的话，原样保留）

> "有什么就都补了 注意留痕"
> （指故障档案监控表：可用性告警 ⚪ → 目标"探测失败发通知"）

真实场景：
- nginx reload 失败 / systemd 服务挂了 → 只有下次有人打开页面才暴露
- `check:urls` 是手动跑的，不是告警
- 部署脚本的验证只覆盖部署那一刻

## 2. 模块拆分

| 模块 | 职责 | 边界（不做什么） |
|---|---|---|
| 探测器 probe.mjs | Node 一次性脚本：探全部目标 → 追加 history.jsonl → 生成 status.json | 不做常驻进程（见否决 1） |
| 调度 | systemd timer 每 60s 拉起 oneshot | 不做 cron 里的 bash 大脚本 |
| 链路探针 | 对 api-mock 走**真实事务**：建路由→调用→删除 | 不做全量 mock 功能回归（那是 e2e 的活） |
| 告警 | 连续 3 次失败→webhook（ntfy/Bark/ServerChan 通用 POST）；恢复再发一条；state 去重 | 不做邮件/短信；**不假装能发现整机宕机**（见否决 2） |
| 状态页 | 纯静态读同域 status.json：卡片 + 24h 时间线 + 汇总 | 不带后端、不登录；页面本身即被监控对象（盲区如实写） |

## 3. 约束（红线）

- **内存**：零常驻——systemd timer + oneshot 进程，峰值 <30MB。2G 机器已有 reminder(8100) / api-mock(8114) / bili-monitor，不新增常驻（PROJECT_GUIDE ≤900MB 红线）
- **磁盘**：history.jsonl 按天分文件 + 启动时清 7 天前；单日 <1MB，不引数据库
- **安全**：webhook 地址放 `/etc/site-pulse/config`（chmod 600），**不进 git**；探测结果 JSON 只含 URL/状态/延迟，不含 token
- **防误报**：单目标 8s 超时；连续 3 次失败才告警；恢复通知只在告警后发
- 前端产物 ≤ 300KB（走共享底座，天然满足）

## 4. 否决记录

| AI 提出的方案 | 我为什么否掉 | 替代方案 |
|---|---|---|
| Uptime Kuma（Docker 起一个） | 10 分钟就能"有监控"，但那是**集成**不是作品；2G 机器还要再养 ~150MB 常驻 Node 进程 | 自建 300 行探测脚本 + 状态页：调度、防抖、去重、链路探针全是我写的，面试每个决策都能讲 |
| 常驻 watcher 进程（setInterval） | 违反"按需起进程"的内存纪律；且常驻进程自己挂了没人监控它 | systemd timer + oneshot：进程死透也会被 systemd 记日志，且下次到点自然拉起 |
| 服务器探自己 = 完备监控 | 整机宕机时探测器也死了——这个盲区必须如实说，而不是假装解决 | MVP 接受盲区：真实故障里 nginx conf 错/服务崩溃 ≫ 整机宕；页面与告警文案明写"探测视角：本机"。跨机互探/外部拨测列入 P2 |
| 告警直接发到我微信（企业微信 bot） | 通道绑死一家、还要维护 access_token 刷新 | 通用 webhook POST（JSON 文案），ntfy/Bark/ServerChan 三选一自己配 |
| 探测结果存 SQLite | 每分钟一行 × 10 目标 = 一天 1.4 万行，杀鸡用牛刀；查询只有"读今天+昨天" | JSONL 按天分文件，追加写天然免锁 |
| mock 链路探针用 GET /health 代替 | **这个工具就是被"health 200 但链路 404"催生出来的**——GET health 检测不出反代/匹配层的断裂 | 真实事务探针：POST 建临时路由→GET 它拿到预期 body→DELETE→确认 404，四步全对才算链路通 |
| 状态页做登录保护 | 加了账号就违反"免登录试用"硬规则，而且告警本来走 webhook，页面只是事后看板 | 公开只读 JSON（无敏感信息），页面免登录 |

## 5. 关键设计

**探测目标清单**（v1）：门户 /、5 个工具页、api-mock health、api-mock 链路事务、
CF Pages 镜像（2s 短超时——国内服务器出境慢，超时不算宕机只标"慢/不可达"）。

**status.json 结构**：`{ generatedAt, targets: [{id,label,ok,latencyMs,checkedAt,fails}], summary:{up,total,uptime24h} }`——
探测器和前端**只共享这一个文件契约**，页面坏了不影响探测，探测坏了不影响页面渲染。

**时间线**：前端读 history 尾部 288 个 5 分钟桶渲染方格——绿/黄(慢)/红/灰(无数据)，
"什么时候坏的"一眼指给面试官看。

## 6. 验收对照（PROJECT_GUIDE §4）

- [x] 线上地址能打开，手机 4G 正常（门户第 7 张卡片）
- [x] 首屏 1 秒出内容（读一个静态 JSON 而已）
- [ ] 错误路径有提示（status.json 缺失/过期 → 明示"探测数据 N 分钟前，可能探测器挂了"）
- [x] README + CHANGELOG + 本节否决记录
- [x] 台账登记、manifest 登记
- [x] 真实使用：装到 prod 后 kill 掉 api-mock，down→recover 事件链全对（2026-12-21 演习）；
      **演习当场抓出 soft 状态污染 bug**（ok=true 却 down=true），见 CHANGELOG Fixed
