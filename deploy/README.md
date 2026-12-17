# 2G 轻量云部署指南

> 这份文档针对「1 台 2G 内存轻量云」这一个硬约束。
> 网上大部分教程默认你有 4G 以上，照抄会 OOM。

---

## 内存预算表（先算账，再部署）

| 组件 | 预算 | 说明 |
|---|---|---|
| 系统 + SSH | ~200MB | Alpine / Debian minimal |
| Nginx | 30–80MB | 纯静态分发，很轻 |
| Docker daemon | ~80MB | 空载 |
| 每个 Node 后端 | 60–120MB | 加了 `--max-old-space-size=256` 上限 |
| SQLite | ~5MB | 嵌入式，无独立进程 |
| **留给突发的余量** | **≥ 800MB** | 构建时的临时内存峰值、系统缓存 |

**红线：所有常驻服务合计 ≤ 900MB。** 超了先优化，不许加机器（加了也讲不出好故事）。

查实际占用：

```bash
docker stats --no-stream
free -h
```

---

## 部署形态

```
                    ┌─────────────────────────────┐
   公网 :443 ──────▶│  Nginx（唯一对外入口）       │
                    │  · /            → 门户 dist │
                    │  · /tools/x/    → 工具 dist │
                    │  · /tools/x/api → 后端容器  │
                    └─────────────────────────────┘
                                  │
                    ┌─────────────┴──────────────┐
                    ▼                            ▼
            [静态文件，零内存]          [Node 容器，按需]
```

**关键决策：纯静态工具不进容器。** 它们只是几个文件，让 Nginx 直接发就行，
一个工具省 60–120MB。只有真正需要服务端逻辑的工具才起容器。

---

## 第一次部署（从零到公网 200）

### 1. 服务器准备

```bash
# 装 Docker（Debian/Ubuntu）
curl -fsSL https://get.docker.com | sh
sudo usermod -aG docker $USER

# 装 Nginx（如果你不用 nginx 容器）
sudo apt install -y nginx certbot python3-certbot-nginx

# 加 swap —— 2G 机器的救命稻草，构建时不会因 OOM 被杀
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

> **swap 必须有。** 没有 swap 时，`vite build` 峰值内存就可能把整个进程杀掉，
> 而现象是"莫名其妙 exit code 137"，很难查。

### 2. 目录约定

```bash
sudo mkdir -p /opt/software-collection
sudo mkdir -p /var/www/software-collection/tools
sudo chown -R $USER:$USER /opt/software-collection /var/www/software-collection
```

### 3. 域名与证书

```bash
# DNS 把 your-domain.com 的 A 记录指到服务器 IP，等生效
sudo certbot certonly --nginx -d your-domain.com
```

> **注意备案问题**：如果域名在国内服务器上，未备案会被拦截。
> 见下方「风险与替代方案」。

### 4. 构建并同步产物

```bash
# 本地
pnpm install
pnpm --filter @sc/hub build
pnpm -r --filter "./tools/*" build

# 同步（CI 里会自动做，这里是手动版）
rsync -avz apps/hub/dist/ user@host:/var/www/software-collection/
rsync -avz tools/hello-tool/dist/ user@host:/var/www/software-collection/tools/hello-tool/
```

### 5. 起服务

```bash
# 服务器上
cd /opt/software-collection
# 把仓库的 deploy/ 目录传上来
docker compose -f deploy/docker-compose.yml up -d
```

### 6. 验证（这一步不做等于没部署）

```bash
curl -I https://your-domain.com                    # 期望 200
curl https://your-domain.com/healthz               # 期望 ok
curl https://your-domain.com/tools/hello-tool/health  # 期望 {"ok":true,...}
```

**用手机 4G 打开一次。** 别只用电脑和 WiFi 测——面试官就是这么点的。

---

## 常见故障与排查

| 现象 | 大概率原因 | 怎么查 |
|---|---|---|
| 页面白屏，console 报 `ChunkLoadError` | 发版后旧 hash 文件被删，或 `index.html` 被缓存 | 检查 Nginx 是否给 `index.html` 配了 `no-cache` |
| 工具子路径全部 404 | Vite 的 `base` 没配成 `/tools/<slug>/` | 看 `vite.config.ts` 的 `base` |
| 刷新子路由 404 | Nginx 缺 SPA fallback | `try_files $uri $uri/ /tools/x/index.html` |
| `exit code 137` | OOM 被杀 | `dmesg \| grep -i kill`，然后加 swap / 降内存上限 |
| 后端连不上 | 容器 healthcheck 没过，Nginx upstream 挂了 | `docker compose ps`、`docker logs <name>` |
| 服务半夜挂了没人知道 | 没配监控 | 见 `docs/故障档案.md` 的监控表 |

---

## 风险与替代方案

### 风险 1：域名备案要 2–3 周

**这是国内服务器最大的时间坑。** Stage 0 会直接卡住。

选项：

| 方案 | 优点 | 缺点 |
|---|---|---|
| **主站走 Cloudflare Pages**（推荐） | 免备案、全球可达、免费、自动 CI | 国内访问速度一般，但能打开 |
| 2G 机器只跑需要后端的服务 | 保留运维故事 | 后端域名仍需处理备案 |
| 用 IP + 端口直接访问 | 立刻可用 | 不专业，且证书问题 |

**建议组合**：门户 + 纯静态工具 → Cloudflare Pages；需要后端的 2–3 个 → 2G 机器。
这样 Stage 0 当天就能有公网地址，不被备案卡住。

### 风险 2：Vercel 在国内不稳定

面试官如果打不开你的主站，等于白做。
**主入口必须是国内可达的地址**（Cloudflare Pages 或自己的备案域名）。

### 风险 3：构建时 OOM

```bash
# 在服务器上构建时限制并发
pnpm --filter @sc/hub build --max-old-space-size=512
```

更好的做法：**本地或 CI 构建，服务器只接收产物**。服务器不该干构建的活。

---

## 每周运维动作

```bash
# 1. 看内存（有没有偷偷涨）
docker stats --no-stream

# 2. 看磁盘（日志有没有吃满）
df -h && du -sh /var/log/nginx

# 3. 看证书（会不会过期）
sudo certbot certificates

# 4. 巡检所有线上地址
pnpm check:urls

# 5. 看容器有没有重启过（重启次数多 = 有问题）
docker compose ps --format "table {{.Name}}\t{{.Status}}"
```

---

## 备份

```bash
# SQLite 每日备份（加到 crontab: 0 3 * * *）
0 3 * * * cp /var/www/data/*.sqlite /var/backups/db-$(date +\%F).sqlite && \
          find /var/backups -name "db-*.sqlite" -mtime +7 -delete
```

> **备份没验证过 = 没有备份。** 每季度真恢复一次。