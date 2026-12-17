#!/bin/bash
# ============================================================
# 部署静态产物到服务器（在服务器上执行）
#
# 用法：bash /root/deploy-site.sh
#
# 关键点（踩过的坑）：
#   scp -r 上传的目录权限是 700，只有 root 能进，
#   而 nginx worker 以 www-data 运行 → Permission denied → 404。
#   所以每次部署后必须修正权限和属主。
# ============================================================
set -euo pipefail

APP_DIR=/var/www/software-collection

echo "===== [1/4] 修正权限 ====="
# 目录要可进入（755），文件要可读（644）
find "$APP_DIR" -type d -exec chmod 755 {} \;
find "$APP_DIR" -type f -exec chmod 644 {} \;
# 属主给 root，组给 www-data，nginx 就能读了
chown -R root:www-data "$APP_DIR"
echo "权限已修正"

echo "===== [2/4] 校验结构 ====="
test -f "$APP_DIR/index.html" || { echo "缺少门户 index.html"; exit 1; }
echo "门户 OK"
for d in "$APP_DIR"/tools/*/; do
  [ -d "$d" ] || continue
  slug=$(basename "$d")
  if [ -f "$d/index.html" ]; then
    echo "工具 $slug OK"
  else
    echo "工具 $slug 缺少 index.html"
  fi
done

echo "===== [3/4] 重载 nginx ====="
nginx -t
systemctl reload nginx
sleep 1

echo "===== [4/4] 验证 ====="
fail=0
check() {
  local path="$1" want="$2"
  local code
  code=$(curl -sS -o /dev/null -w "%{http_code}" "http://127.0.0.1$path" || echo "ERR")
  if [ "$code" = "$want" ]; then
    echo "  ✓ $path -> $code"
  else
    echo "  ✗ $path -> $code (期望 $want)"
    fail=1
  fi
}

check "/" 200
check "/healthz" 200
check "/404.html" 200
for d in "$APP_DIR"/tools/*/; do
  [ -d "$d" ] || continue
  slug=$(basename "$d")
  check "/tools/$slug/" 200
done

echo ""
if [ $fail -eq 0 ]; then
  echo "DEPLOY_OK"
else
  echo "DEPLOY_FAILED"
  echo "--- 最近错误日志 ---"
  tail -10 /var/log/nginx/sc-error.log 2>/dev/null || true
  exit 1
fi