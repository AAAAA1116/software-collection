#!/bin/bash
# 修复 nginx 子路径 404 + default_server 冲突
set -euo pipefail

echo "===== 诊断当前问题 ====="
echo "--- 站点文件列表 ---"
ls -la /etc/nginx/sites-enabled/
echo ""
echo "--- 实际请求工具路径 ---"
curl -sS -o /dev/null -w "  /tools/ddl-board/ -> %{http_code}\n" http://127.0.0.1/tools/ddl-board/ || true
echo "--- 文件是否真的在 ---"
ls -la /var/www/software-collection/tools/ddl-board/ || echo "目录不存在"

echo ""
echo "===== 移除默认站（disable，不删除文件）====="
rm -f /etc/nginx/sites-enabled/default
echo "默认站已 disable（配置文件仍在 sites-available/default）"

echo ""
echo "===== 重写站点配置（修正 try_files）====="
cat > /etc/nginx/sites-available/software-collection.conf <<'NGINX_EOF'
server {
    listen 80 default_server;
    listen [::]:80 default_server;
    server_name _;

    root /var/www/software-collection;
    index index.html;

    gzip on;
    gzip_vary on;
    gzip_min_length 1024;
    gzip_types
        text/plain text/css text/javascript
        application/javascript application/json
        application/xml image/svg+xml;

    add_header X-Content-Type-Options nosniff always;
    add_header X-Frame-Options SAMEORIGIN always;
    add_header Referrer-Policy strict-origin-when-cross-origin always;

    location = /healthz {
        access_log off;
        add_header Content-Type text/plain;
        return 200 "ok\n";
    }

    # 带 hash 的静态资源：长缓存
    location ~* \.(js|css|woff2?|png|jpg|jpeg|gif|svg|ico|webp|avif)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
        try_files $uri =404;
    }

    # 门户首页：不缓存
    location = / {
        add_header Cache-Control "no-cache, must-revalidate" always;
        try_files /index.html =404;
    }

    # 工具子路径 + SPA fallback
    location /tools/ {
        try_files $uri $uri/ /tools/__slug__/index.html;
    }

    # 普通路径
    location / {
        try_files $uri $uri/ =404;
    }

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

echo "===== 校验并重载 ====="
nginx -t
systemctl reload nginx
sleep 1

echo ""
echo "===== 验证 ====="
for p in / /tools/ddl-board/ /tools/ddl-board /tools/hello-tool/ /healthz /assets/; do
  code=$(curl -sS -o /dev/null -w "%{http_code}" "http://127.0.0.1$p" || echo "ERR")
  echo "  $p -> $code"
done

echo ""
echo "DONE"