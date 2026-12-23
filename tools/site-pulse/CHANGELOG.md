# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)。

## [0.1.1] - 2026-12-23

告警通道首次真接通（ntfy）；三条 bug 都是接真实通道 + 真实断服演习抓出来的。

### Changed

- 告警通道已配置并端到端验证：`/etc/site-pulse/config.json` 接 ntfy JSON API
  （配置在服务器，不进 git）。2026-12-23 演习实测
  `down:mock-health(sent)`、`down:mock-chain(sent)` 与
  `recover:... (sent)` 均送达，ntfy 实际收到 4 条消息，标题/正文/priority/tags/click 正确。
  0.1.0 的「告警通道未配真实 webhook」限制解除
- 单测 15 → 19（renderPayload 3 项 + 自定义阈值 1 项）

### Fixed

- **告警模板先序列化后替换 → 正文含换行时产出非法 JSON**（真实 ntfy 接入时暴露）：
  旧写法 `JSON.stringify(template).replaceAll('TITLE'|'MESSAGE', ...)` 会把裸换行
  塞进 JSON 字符串字面量；ntfy 把整段 JSON 当纯文本消息存（上一版实际出发就是
  `message` 里嵌一坨原始 JSON）。改为 `renderPayload` 在对象层级替换后再 stringify，
  并对旧写法加了反证测试（旧写法产物 JSON.parse 必炸）
- **`PULSE_ALERT_THRESHOLD` 读了但没传下去**：`updateTargetState` 恒用默认 3。
  现在传入 `decideAlert`，补单测
- **mock-chain 结果 `chain: true` 覆盖了 chain URL**：告警正文地址显示成 `true`。
  结果映射保留 `url: t.chain`，恢复消息已实测正确

## [0.1.0] - 2026-12-21

首个可用版本，已上线并做过故障演习。

### Added

- **零常驻探测架构**：systemd timer 每 60s 拉起 `probe/probe.mjs`（oneshot），
  跑完即走；结果原子写 `status.json` + 按天追加 `history-YYYY-MM-DD.jsonl`，
  由 nginx 直接发，**没有任何推送/常驻服务环节**（2G 机器内存纪律）
- **mock 全链路事务探针**：POST 建临时路由 → GET 验响应体 + CORS 头 → DELETE →
  确认 404，四步全对才算通；**无论哪步失败 finally 都会删**（探针零残留，
  演习后核对过 routes.json 仍为 `[]`）。存在理由：本工具诞生于
  「/health 200 但 /mock 404」的真实事故，只探 health 看不见链路断裂
- **内容断言探活**：目标可配 `mustInclude`（200 但内容缺标记 = 失败，
  正是 SPA fallback 劫持形态）与 `jsonOkField`
- **告警状态机**：连续 3 次失败才发 down（防抖），持续宕只发 1 条，恢复发 recover；
  去重状态持久化在 `states.json`。webhook 通用 POST（ntfy/Bark/ServerChan 自选），
  配置在 `/etc/site-pulse/config.json`（chmod 600，不进 git）
- **soft（观察型）目标**：出境抽测超时只标黄、不进 SLO、不告警
- **状态页**（纯静态读同域 JSON）：总览 + 24h 时间线（5 分钟/格）+
  每目标迷你时间线 + 最近宕机时刻 + 24h 可用率
- **新鲜度自检**：数据超 3 分钟未更新 → 页面显式警告"探测器可能挂了"，不装没事
- **盲区声明**：`status.json.scope` + 页面底部明写"本机视角，整机断电看不见"
- 24h 可用率把「有数据」作为分母（全 nodata → null，不谎报 100%）
- Pages 镜像分支：只显示引导条，不发探测请求

### Fixed

- **soft 目标状态污染（故障演习抓到）**：初版用 `ok && !soft` 折算成败，
  导致观察型目标「永远算失败」——成功轮也在累积 fails 并永久挂 down，
  状态页出现 `ok=true` 与 `down=true` 同框的自相矛盾。
  修法：soft 是**配置属性**不是当轮结果；状态机 `continue` 跳过 soft 目标，
  `buildStatus` 原样透传。补回归用例锁死（成功轮 soft 仍为 true 且不进总数）。
- **bucketize 窗口参数**：测试里把毫秒当 `bucketSec` 传，窗口变成 100 天——
  修的是测试不是实现；同时把窗口边界从 `> alignedNow` 改为
  `[start, start+count·bucket)`，进行中的半截桶参与统计

### Technical

- 35 个单元测试：前端 `core.test.ts` 20（分桶/可用率/新鲜度/告警状态机）
  + 探测器 `lib.test.mjs` 15（HTTP 探活全分支、链路事务五场景、含
  **探测器与前端状态机逐案一致性**——两份实现，测试锁死）
- 全部 IO 与决策分离：`lib.mjs` 无 fs 依赖，假 fetch 即可测全链路
- 磁盘治理：history 按天分文件，启动清 7 天前（`PULSE_KEEP_DAYS`）

### Verified（部署侧）

- 服务器实装 11 目标全绿；cf-portal 出境 ~1.0–1.8s 正常
- 故障演习：停 `sc-api-mock` → 3 轮内 `mock-health`/`mock-chain` 出 down 事件；
  恢复 → 出 recover 事件；期间页面与数据文件状态自洽
- `/tools/site-pulse/data/status.json` HTTP 200（同域直读，无 CORS 依赖）

### Known Limitations

- **整机断电/断网探测不到**（同机盲区）——已写进 scope，跨机互探留 P2
- 告警通道未配真实 webhook（演习验证到"事件生成 + 去重"，
  发送逻辑走统一 POST，等你配 ntfy/Bark 后即生效）
- 时间线只画到目标级，无响应时间曲线
- 无历史告警归档页面（事件只进 /var/log/site-pulse/probe.log）
