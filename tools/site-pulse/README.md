# 站点心跳

> 这个站点自己监控自己：每分钟探一次全链路，宕机 3 分钟告警。

## 在线地址

- 线上（自建服务器）：http://180.76.227.104/tools/site-pulse/
- Pages 镜像：https://software-collection.pages.dev/tools/site-pulse/
  （镜像无探测数据，只显示引导条——数据由服务器上的 timer 每分钟写入站点目录）

## 痛点

**12-18 体检时抓到的现行**：api-mock 的 nginx 反代压根没生效，
`http://IP/mock/users/42` 从上线那天起就是 404——而 `/health` 返回 200，
页面看起来一切正常。这类"上线即坏、没人知道"的故障，靠手动跑
`check:urls` 拦不住，靠 `/health` 更看不见（它绿着，坏的是链路）。

监控表（`docs/故障档案.md`）里「可用性告警」一栏一直是 ⚪。这个工具把它补成 ✅。

## 这个工具做什么

1. **全链路事务探针**：不是 GET 一下 `/health`，而是 POST 建一条临时 mock 路由 →
   GET 它验响应体和 CORS → DELETE → 再确认 404。四步全对才算链路通。
   **这才是 12-18 那种故障的检测手段。**
2. **状态墙 + 24h 时间线**：每个目标一行，方格=5 分钟，绿/黄/红/灰一眼看到"什么时候坏的"
3. **防抖告警**：连续 3 次失败才发 webhook（ntfy/Bark/ServerChan 通用 POST）；
   持续宕 1 小时只发 1 条，恢复补 1 条
4. **盲区如实声明**：探测器和站点同机，整机断电看不见——这句话写进 `status.json`
   的 `scope` 字段和页面底部，不吹无所不能

## 真实耗时

| 环节 | 耗时 |
|---|---|
| 需求 + spec（含 7 条否决） | 0.15 小时 |
| 探测核心（HTTP/链路/状态机）+ 前端逻辑 | 0.2 小时 |
| 35 个单测（前端 20 + 探测器 15） | 0.1 小时 |
| 装服务器 + 故障演习 + 修 soft bug | 0.15 小时 |
| **合计** | **约 0.6 小时** |

> 数据来源：`docs/耗时台账.md`。

## 技术栈

- **零常驻进程**：systemd timer 每 60s 拉起 `probe.mjs`（oneshot，跑完即走，峰值 <30MB）
- 前端纯静态，只读同域 `status.json` / `history-*.jsonl`
- 探测器和页面**唯一共享点是 status.json 契约**：页面坏了不影响探测，探测坏了页面明说

### 为什么不用 Uptime Kuma

Docker 起一个 10 分钟就"有监控"了，但那是**集成**不是作品——而且要在 2G 机器上
再养一个 ~150MB 常驻 Node 进程。自建这 300 行：调度、防抖、去重、链路探针、
soft 语义全是我写的决策，面试每个都能讲。（详见 `specs/spec.md` 否决记录）

### 数据布局

```
/var/www/software-collection/tools/site-pulse/data/   ← nginx 直接发，无推送环节
  ├── status.json               每 60s 原子覆盖
  └── history-2026-12-21.jsonl  按天追加，保留 7 天
/var/lib/site-pulse/states.json 告警状态机（防轰炸的去重依据）
/etc/site-pulse/config.json     webhook 配置，chmod 600，不进 git
```

## 部署与运维

```bash
# 本机构建后：
scp tools/site-pulse/probe/*.mjs deploy/install-site-pulse.sh \
    deploy/site-pulse.{service,timer} prod:/tmp/site-pulse-probe-stage/
ssh prod 'bash /tmp/site-pulse-probe-stage/install-site-pulse.sh'
```

看运行情况 / 改配置：

```bash
systemctl status site-pulse.timer
journalctl -u site-pulse.service -n 20
cat /var/log/site-pulse/probe.log
vim /etc/site-pulse/config.json   # 见下方「告警通道接入」示例
```

## 告警通道接入（真实使用记录 #2，2026-12-23）

ntfy JSON API 已配好并端到端验证：停 `sc-api-mock` → 3 轮后日志出现
`down:mock-health(sent)`、`down:mock-chain(sent)`，ntfy 实际收到 2 条
（标题「🔴 宕机：…」/ 正文含地址、失败次数、时间、原因 / priority / tags / click 全对）；
恢复后收到 2 条 `recover`。手机装 ntfy App 订阅同一 topic 即可收到。

配置示例（服务器 `/etc/site-pulse/config.json`，chmod 600，**不进 git**）：

```json
{
  "webhook": {
    "url": "https://ntfy.sh",
    "method": "POST",
    "payload": {
      "topic": "<随机 topic，不写进仓库>",
      "title": "TITLE",
      "message": "MESSAGE",
      "priority": 4,
      "tags": ["rotating_light"],
      "click": "http://180.76.227.104/tools/site-pulse/"
    }
  }
}
```

`TITLE` / `MESSAGE` 占位符在**对象层级**替换后再序列化——旧写法先 `JSON.stringify`
再 `replaceAll`，正文里的换行会变成 JSON 字符串里的裸换行（非法 JSON），
ntfy 会把整段 JSON 当纯文本存。接入真实通道才暴露，见 CHANGELOG 0.1.1。

## 故障演习（真实使用记录 #1，2026-12-21）

主动制造故障验证告警链路端到端：

```bash
systemctl stop sc-api-mock      # 杀掉后端，页面/静态目标仍 200
# → 3 轮后：mock-health 与 mock-chain 都 down=true，事件 down:... 各 1 条
systemctl start sc-api-mock     # 恢复
# → 下一轮：事件 recover:mock-health, recover:mock-chain；up=11/11
```

**演习还顺手抓出一个真 bug**：状态页出现 `ok=true` 却 `down=true` 的自相矛盾——
soft（出境抽测）目标被 `ok && !soft` 折算成"永远失败"，成功轮也在累积 fails 并永久挂 down。
修法：soft 是配置属性不是当轮结果，整个不进告警状态机。见 CHANGELOG。

## 明确不做什么

| 不做 | 原因 |
|---|---|
| 跨机互探 / 外部拨测 | MVP 接受"整机宕机看不见"这个盲区（页面明写）；P2 可做两台机器互 ping |
| 指标数据库 / 图表 | 每分钟 11 行 JSONL 足够，SQLite 都嫌重 |
| 登录保护状态页 | 违反"免登录试用"硬规则；页面内容无敏感信息，告警走 webhook |
| 邮件/短信通道 | 通用 webhook POST 让 ntfy/Bark/ServerChan 自选，不绑死一家 |
| 告警升级 / 值班轮转 | 单机个人站用不上，过度设计 |

## 面试表达（时间 + 动作 + 闭环 + 结果）

- **0.6 小时**把监控表最后一个 ⚪ 补成 ✅：systemd timer + oneshot 零常驻，
  35 个单测（含"探测器状态机与前端行为逐案对齐"的一致性测试）。
- 核心不是"写了个定时器"，而是**探针形态对准真实故障**：
  `/health` 200 但链路 404 是这里踩过的坑，所以做四步事务探针——讲得出因果。
- 故障演习不是走形式：它当场抓出一个"成功却挂 down"的状态污染，
  证明**监控工具自己也需要被验证**（同一天还靠它反向确认了 api-mock 数据零残留）。
