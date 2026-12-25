# 软件集 · Software Collection

> 一批我自己每天在用的工具，每个都能在线打开。
> 不是 Demo 截图 —— 每张卡片背后都有真实地址、真实工时和真实的踩坑记录。

**在线访问**：
- 主入口（HTTPS，推荐）：**https://software-collection.pages.dev**
- 自建服务器（运维演示）：http://180.76.227.104

**源码 / CI**：https://github.com/AAAAA1116/software-collection
（每次 push 自动跑：交付物自检 + 356 个单测 + 全工具构建；历史 = git log，工时 = docs/耗时台账.md）

**目标岗位**：全栈 / 不限　**部署**：Cloudflare Pages（静态）+ 自有 2G 轻量云（后端与运维）

---

## 这个仓库是什么

一个**「AI 时代的产品实验室」**。

用一批解决真实痛点的小工具，证明三件事：

1. **端到端闭环** —— 从识别需求到我手上线运维，一个人走完
2. **极速交付** —— 净开发工时平均 X 小时一个可用版本（数据在 [耗时台账](docs/耗时台账.md)）
3. **交付即稳定** —— 上线第一天就能用，出事能定位（案例在 [故障档案](docs/故障档案.md)）

**不是**：20 个 AI 套壳、UI 模板收藏夹、技术炫技库。

---

## 快速开始

```bash
# 环境要求：Node >= 22，pnpm >= 12
pnpm install

# 起门户
pnpm dev                    # → http://localhost:5173

# 起某个工具
pnpm --filter @sc/<slug> dev

# 生成一个新工具（0.1 秒，带完整骨架和文档）
pnpm new:tool my-tool --name "我的工具" --summary "一句话说清它解决什么" --backend

# 交付物自检（不通过就不算做完）
pnpm check

# 线上地址巡检（每周一跑，面试前必跑）
pnpm check:urls
```

---

## 目录结构

```
software_collection/
├── PROJECT_GUIDE.md        ★ 给 AI 的约束总纲（每次开新会话先读这个）
├── DESIGN.md               ★ 门户视觉规范（Vercel 设计规范，MIT；来源见 docs/设计规范应用.md）
├── ROADMAP.md              阶段规划 + 闸门 + 风险登记
├── BACKLOG.md              需求池与评分（必须保持 ≥8 个未做）
│
├── apps/
│   └── hub/                统一门户（卡片墙）
│
├── packages/
│   └── ui/                 ★ 共享底座：设计 token + ToolShell + ErrorBoundary + utils
│
├── tools/
│   └── <slug>/             每个工具（由 new:tool 生成）
│       ├── src/
│       ├── server/         可选：Node 后端（含 /health）
│       ├── specs/spec.md   ★ 需求拆分 + 方案否决记录（最值钱）
│       ├── README.md       痛点 / 真实耗时 / 踩坑 / 运维
│       └── CHANGELOG.md
│
├── scripts/
│   ├── new-tool.mjs        脚手架生成器
│   ├── check-deliverables.mjs  交付物自检
│   └── check-urls.mjs      线上地址巡检
│
├── deploy/
│   ├── docker-compose.yml  2G 内存预算编排
│   └── nginx.conf          子路径部署 + 缓存策略
│
└── docs/
    ├── 耗时台账.md          ★ "快"的唯一证据来源
    ├── 故障档案.md          ★ 最难伪造的运维证据
    ├── 面试证据索引.md      ★ 面试前 10 分钟翻这张
    └── 登记规则.md          manifest 字段与状态流转
```

---

## 三条硬性规则

任何工具不满足这三条，**不进门户首页**：

| # | 标准 | 自检怎么拦 |
|---|---|---|
| 1 | 有公开可访问的线上地址，手机能打开 | `pnpm check:urls` |
| 2 | README + CHANGELOG 写清痛点、真实耗时、踩坑与修复 | `pnpm check` |
| 3 | 有错误处理、`/health`、日志、可复现部署 | `pnpm check` |

完整验收标准见 [PROJECT_GUIDE.md](PROJECT_GUIDE.md) §4。

---

## 核心工作流

```
翻 BACKLOG 打分  →  pnpm new:tool  →  填 specs/spec.md  →  写 core.ts
                                                                  ↓
        门户可见  ←  登记 manifest  ←  pnpm check  ←  部署 + 填 README
                                                        ↓
                                          记耗时台账 / 故障档案 / 面试索引
```

**顺序不能反。** 先写 spec 再写代码，是这份仓库和前 90% 学生作品集的区别。

---

## 技术选型（每个选择都有 2G 内存的理由）

| 层 | 选型 | 为什么不用别的 |
|---|---|---|
| 前端 | Vite + React + TS，静态构建 | Next.js 常驻进程 baseline 200–400MB，挂几个工具就 OOM |
| 样式 | 纯 CSS + 设计 token | Tailwind 要额外插件，而我的需求只是统一视觉；产物 6.7KB |
| 后端 | Node + Fastify，按需引入 | 单实例 60–90MB，只在真需要时才有 |
| 存储 | SQLite（`node:sqlite` 内置） | MySQL 常驻 ~400MB，万级数据量不值 |
| 部署 | Docker Compose + Nginx | K8s 对 2G 单机是纯负担 |

---

## 进度

| 阶段 | 状态 |
|---|---|
| Stage 0 基建就绪 | ✅ 完成（公网已上线） |
| Stage 1 单点闭环 | ✅ 通过（真实使用→反馈→迭代闭环已跑通） |
| Stage 2 节奏起飞 | ✅ **达标：5 个工具，平均 2.34h/工具** |
| Stage 3 矩阵展示 | 🟡 **进行中：已 8 个**（目标 8–10）；**精选 8/8**、2 个旗舰、Lab 归档页已上线、源码入口已恢复 |
| Stage 4 旗舰抗打 | ⚪ |

**已上线工具**（8 个）：

| 工具 | 说明 | 工时 |
|---|---|---|
| [DDL 汇总台](https://software-collection.pages.dev/tools/ddl-board/) | 十几门课截止时间收进一个视图，按紧急度排 | 2.5h |
| [环境体检](https://software-collection.pages.dev/tools/env-doctor/) | 贴报错→根因/修法/验证；环境快照+复现脚本；28 条规则 | 2.2h |
| [EXPLAIN 透镜](https://software-collection.pages.dev/tools/sql-explain-lens/) ⭐旗舰 | MySQL 执行计划解析+诊断+计划树 | 2.5h |
| [日志分拣](https://software-collection.pages.dev/tools/log-triage/) | 日志聚类+突增检测 | 2.2h |
| [API Mock 工作室](http://180.76.227.104/tools/api-mock-studio/) ⭐旗舰 | 真实 mock 服务：配路由→curl 可调 | 2.3h |
| [批量导出](http://180.76.227.104/tools/md-batch-export/) | 一堆 md 笔记→先看内容→一键全转 Word/打印 PDF | **0.75h** |
| [站点心跳](http://180.76.227.104/tools/site-pulse/) | 站点自监控：全链路探针+24h 时间线+宕机告警 | **0.6h** |
| [crontab 翻译器](http://180.76.227.104/tools/cron-humanizer/) | 人话↔crontab 互译：预览未来执行时间，写错一眼看出来 | **0.65h** |

详见 [ROADMAP.md](ROADMAP.md)。

---

## 部署

```bash
# 1. 构建门户 + 所有工具
pnpm --filter @sc/hub build
pnpm -r --filter "./tools/*" build

# 2. 组装成统一发布目录（门户 + tools/<slug>/）
node scripts/build-site.mjs

# 3. 部署（二选一）
#    自建服务器：
scp -r site/* root@<host>:/var/www/software-collection/
ssh root@<host> "bash /root/deploy-site.sh"

#    Cloudflare Pages（备用镜像）：
npx wrangler pages deploy site --project-name=software-collection

# 4. 部署后必须验收（否则你不知道它是不是真能用）
SITE_URL=http://<host> node scripts/e2e-site.mjs
```

详见 [deploy/README.md](deploy/README.md) 和 [deploy/CLOUDFLARE_DEPLOY.md](deploy/CLOUDFLARE_DEPLOY.md)。

---

## 文档

- [PROJECT_GUIDE.md](PROJECT_GUIDE.md) —— 约束总纲，给 AI 也给自己
- [ROADMAP.md](ROADMAP.md) —— 阶段、闸门、时间账、风险
- [BACKLOG.md](BACKLOG.md) —— 需求池与打分口径
- [耗时台账](docs/耗时台账.md) —— 真实工时
- [故障档案](docs/故障档案.md) —— 真实事故
- [面试证据索引](docs/面试证据索引.md) —— 问答与证据映射
- [登记规则](docs/登记规则.md) —— manifest 规范