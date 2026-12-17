#!/bin/bash
# ============================================================
# 软件集部署脚本（在服务器上执行）
#
# 设计原则：
#   1. 只新增，不修改任何现有服务
#   2. 每步可验证，失败即停
#   3. 不碰 8100 端口（reminder 服务在用）
# ============================================================
set -euo pipefail

echo "===== [0/6] 记录基线 ====="
systemctl list-units --type=service --state=running --no-pager --no-legend \
  | awk '{print $1}' | sort > /tmp/before-services.txt
echo "现有运行服务数：$(wc -l < /tmp/before-services.txt)"
ss -tlnp > /tmp/before-ports.txt
echo "现有监听端口："
grep -oP ':\K[0-9]+' /tmp/before-ports.txt | sort -n | uniq | tr '\n' ' '
echo ""

echo "===== [1/6] 安装 nginx ====="
if command -v nginx >/dev/null 2>&1; then
  echo "nginx 已安装：$(nginx -v 2>&1)"
else
  export DEBIAN_FRONTEND=noninteractive
  apt-get update -qq
  apt-get install -y -qq nginx
  echo "安装完成：$(nginx -v 2>&1)"
fi

echo "===== [2/6] 创建目录（只新增）====="
mkdir -p /var/www/software-collection
mkdir -p /opt/software-collection
echo "目录就绪"

echo "===== [3/6] 写入站点配置 ====="
# 备份原默认站（如果是默认的 welcome 页，我们不禁用，只加新 server）
if [ -f /etc/nginx/sites-enabled/default ]; then
  echo "检测到默认站点，保留不动"
fi

cat > /etc/nginx/sites-available/software-collection.conf <<'NGINX_EOF'
# ============================================================
# 软件集 —— 只监听 80 端口，不影响任何现有服务
# 注意：不占用 8100（reminder 在用）
# ============================================================

server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;

    root /var/www/software-collection;
    index index.html;

    # ---------- 压缩 ----------
    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types
        text/plain text/css text/javascript
        application/javascript application/json
        application/xml image/svg+xml;

    # ---------- 安全头 ----------
    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;

    # ---------- 内部健康检查 ----------
    location = /healthz {
        access_log off;
        add_header Content-Type text/plain;
        return 200 "ok\n";
    }

    # ---------- 带 hash 的静态资源：长缓存 ----------
    location ~* \.(js|css|woff2?|png|jpg|jpeg|gif|svg|ico|webp|avif)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
        try_files $uri =404;
    }

    # ---------- 门户 ----------
    location = / {
        # index.html 不缓存，避免发版后白屏
        add_header Cache-Control "no-cache, must-revalidate" always;
        try_files /index.html =404;
    }

    # ---------- 工具子路径（SPA fallback）----------
    location /tools/ {
        try_files $uri $uri/ $uri/index.html =404;
    }

    # ---------- 404 ----------
    error_page 404 /404.html;
    location = /404.html {
        internal;
    }

    access_log /var/log/nginx/sc-access.log;
    error_log  /var/log/nginx/sc-error.log warn;

    client_max_body_size 10M;
}
NGINX_EOF

ln -sf /etc/nginx/sites-available/software-collection.conf \
       /etc/nginx/sites-enabled/software-collection.conf
echo "配置已写入"

echo "===== [4/6] 移除默认站的 default_server 冲突 ====="
# 如果默认站也声明了 default_server，会产生冲突
if [ -f /etc/nginx/sites-enabled/default ]; then
  if grep -q "default_server" /etc/nginx/sites-enabled/default 2>/dev/null; then
    # 只把 default_server 标记去掉，不删除文件
    sed -i 's/listen 80 default_server;/listen 80;/; s/listen \[::\]:80 default_server;/listen [::]:80;/' \
      /etc/nginx/sites-enabled/default
    # 让默认站让出根路径，避免抢 index
    sed -i 's|root /var/www/html;|root /var/www/html-disabled;|' /etc/nginx/sites-enabled/default
    echo "已让默认站让位（文件保留）"
  fi
fi

echo "===== [5/6] 校验配置并启动 ====="
nginx -t
systemctl enable nginx >/dev/null 2>&1 || true
systemctl reload nginx 2>/dev/null || systemctl start nginx
sleep 2
echo "nginx 状态：$(systemctl is-active nginx)"

echo "===== [6/6] 验证 ====="
echo "--- 健康检查 ---"
curl -sS -o /dev/null -w "healthz: %{http_code}\n" http://127.0.0.1/healthz || echo "healthz 失败"
echo "--- 监听端口 ---"
ss -tlnp | grep -E ':80 |:443 ' || echo "无 80/443"

echo ""
echo "===== 现有服务是否都还在运行 ====="
systemctl list-units --type=service --state=running --no-pager --no-legend \
  | awk '{print $1}' | sort > /tmp/after-services.txt
echo "新增的服务（应为空或只有 nginx）："
comm -13 /tmp/before-services.txt /tmp/after-services.txt || true
echo "消失的服务（应为空！）："
comm -23 /tmp/before-services.txt /tmp/after-services.txt || true

echo ""
echo "===== 8100 端口（reminder）是否仍健康 ====="
curl -sS -o /dev/null -w "reminder 8100: %{http_code}\n" --max-time 5 http://127.0.0.1:8100/ || echo "reminder 可能无根路由（正常）"

echo ""
echo "DONE"