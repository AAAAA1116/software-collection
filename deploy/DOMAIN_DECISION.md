# 域名与托管决策

> 回答一个很实际的问题：**域名是花钱租的吗？**
> 是的，按年付费。但你**现在完全不用租**——两条免费路径都已经打通了。

---

## 一句话结论

| 你需要什么 | 要不要花钱 | 方案 |
|---|---|---|
| 一个能发给别人点开的地址 | **不用** | 已有两个，见下表 |
| 一个**专业感强、可长期用**的地址 | 约 **¥60–90/年** | 自己租域名（可选） |

---

## 现在手上已经有两个免费地址

| 地址 | 托管 | 状态 | 适合用途 |
|---|---|---|---|
| **https://software-collection.pages.dev** | Cloudflare Pages | ✅ 已验证 12/12 | 发给别人看、海外访问快 |
| **http://180.76.227.104** | 自己的 2G 服务器 | ✅ 已验证 12/12 | 演示真运维能力 |

两个都是**真实可用的线上地址**，都已经过真实浏览器端到端测试。
`pages.dev` 是 Cloudflare 免费送的二级域名，**不需要买、不需要备案**。

### 现在就该用 pages.dev 作为主入口

原因：

1. **HTTPS**：浏览器不会显示"不安全"，观感更专业（IP 直连只有 HTTP）
2. **地址好记**：`software-collection.pages.dev` 比 `180.76.227.104` 强太多
3. **免备案**：国内服务器绑域名要备案（2–3 周），`pages.dev` 不用

但保留 IP 地址作为**第二入口**——因为"自己在服务器上配 nginx"这件事本身就是面试素材。

---

## 域名到底贵不贵（2026-12-17 用 CF Registrar 实测）

| 后缀 | 首年 | 续费 | 评价 |
|---|---|---|---|
| `.site` | $4.99 | **$27.7/年** | 首年便宜，续费贵，**不推荐**（陷阱） |
| `.dev` | $8.20 | $12.2/年 | 适合开发者，**强推** |
| `.com` | $11.17 | $11.17/年 | 最通用，续费稳定 |
| `.xyz` | $13.50 | $13.50/年 | 一般 |

换算成人民币（按 ~7.2）：

- `.dev`：首年约 **¥59**，之后每年约 **¥88**
- `.com`：每年约 **¥80**

> **注意 `.site` 这种"首年 $4.99、续费 $27.7"是典型的价格陷阱。**
> 看域名价格一定要看**续费价**，不是首年价。

---

## 如果你决定买，怎么买最省事

1. 打开 https://dash.cloudflare.com/ → 左侧 **Domain Registration** → **Register Domains**
2. 搜你想要的域名
3. 付款（支持支付宝/信用卡）

**CF Registrar 的好处**：注册完 DNS 自动托管，绑 Pages 只需一个按钮，
不用自己改 DNS 记录。

> ⚠️ 但如果你要绑**国内服务器**，域名必须**备案**（ICP 备案）。
> 备案需要：实名认证 + 服务器在境内 + 提交资料，通常 2–3 周。
> **这一步不能跳过**，否则国内访问会被拦截。

---

## 我的建议：现在别买

**理由：**

1. 你已经有 `pages.dev`，能发给人看、能写进简历，**功能上不缺任何东西**
2. 域名真正的价值是"个人品牌"——但现在工具只有 1 个在线，
   品牌效应还没建立起来，买了也是闲置
3. **Stage 3 投简历前买**最划算。那时工具数量够了，域名一绑就是完整作品集

**该买什么（到时候按这个买）：**

- 优先 `.dev` 或 `.com`
- 名字建议用**你名字的拼音**（如 `zhangsan.dev`），比 `mytools2026.xyz` 有品牌感
- 避开 `.site` / `.top` 这类续费陷阱

---

## 以后的完整架构（域名到位后）

```
                    ┌─ tools.你的域名.dev ────▶ Cloudflare Pages（主入口，HTTPS）
   访客 ────────────┤
                    └─ srv.你的域名.dev ─────▶ 2G 服务器（后端服务 + 运维故事）

   *.pages.dev / IP 地址  ──── 保留作为备用入口
```

- **静态门户 + 纯前端工具** → CF Pages（免运维、免费、全球可达）
- **需要后端的工具** → 自己的服务器（有真运维故事）
- 两边用**同一份 `site/` 产物**，路径结构一致

---

## 部署到 Cloudflare Pages 的完整命令（已验证可用）

```powershell
cd C:\Users\Administrator\Desktop\software_collection

# 1. 构建 + 组装
pnpm --filter @sc/hub build
pnpm -r --filter "./tools/*" build
node scripts/build-site.mjs

# 2. 设置凭据（当前 token 已放在 cloudflare.txt，勿提交 git）
$env:CLOUDFLARE_API_TOKEN = "<你的 token>"
$env:CLOUDFLARE_ACCOUNT_ID = "2c31d884d40af22f53fed13e0d157535"

# 3. 部署（首次需先建项目）
npx wrangler@latest pages project create software-collection --production-branch=main
npx wrangler@latest pages deploy site --project-name=software-collection --branch=main

# 4. 验收（必做）
$env:SITE_URL = "https://software-collection.pages.dev"
node scripts/e2e-site.mjs
```

---

## 两个部署目标对比

| | Cloudflare Pages | 自己的 2G 服务器 |
|---|---|---|
| 地址 | `software-collection.pages.dev` | `180.76.227.104` |
| HTTPS | ✅ 自动 | ❌ 需域名 + 证书 |
| 成本 | 免费 | 服务器已有 |
| 国内速度 | 一般（偶尔慢） | 快 |
| 备案 | 不需要 | 绑域名需要 |
| 能跑后端 | ❌（只有静态/Workers） | ✅ |
| 运维故事 | 弱（点一下就上） | **强（nginx/权限/swap 全是素材）** |
| 适合 | 主入口、展示 | 后端服务、演示运维 |

**结论：两个都要，各有用途。** 不是二选一。

---

## 安全提醒

你给的 API Token 权限非常大（Pages 写、DNS 写、域名注册、账户设置读写等）。

建议：
1. **不要提交到 git**（`cloudflare.txt` 应加入 `.gitignore`）
2. 如果这个 token 曾经贴在公开地方，去 CF 后台吊销重发
3. 更安全的做法：只给需要的权限（Pages Write + 该账户），而不是"账户级全权限"

我已在 `.gitignore` 中加入相关条目。