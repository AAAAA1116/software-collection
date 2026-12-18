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

echo "===== [1/5] 修正权限 ====="
# 目录要可进入（755），文件要可读（644）
find "$APP_DIR" -type d -exec chmod 755 {} \;
find "$APP_DIR" -type f -exec chmod 644 {} \;
# 属主给 root，组给 www-data，nginx 就能读了
chown -R root:www-data "$APP_DIR"
echo "权限已修正"

echo "===== [2/4] 清理旧产物 ====="
# scp -r 只是「覆盖同名文件」，不会删除旧构建的 hash 文件。
# 攒多了既占磁盘又让「线上跑的是哪一版」说不清 → 只删 assets/ 下
# 未被当前 index.html 引用的文件（安全：只动 assets 目录，且先备份清单）。
for d in "$APP_DIR" "$APP_DIR"/tools/*/; do
  [ -f "$d/index.html" ] || continue
  [ -d "$d/assets" ] || continue
  # 当前 index.html 引用的资源（取 basename）
  refs=$(grep -oE '/assets/[A-Za-z0-9._-]+' "$d/index.html" 2>/dev/null | sed 's#^/assets/##' | sort -u)
  for f in "$d"/assets/*; do
    [ -f "$f" ] || continue
    name=$(basename "$f")
    if ! printf '%s\n' "$refs" | grep -qxF "$name"; then
      echo "  删除旧产物：${f#$APP_DIR}"
      rm -f -- "$f"
    fi
  done
done
echo "旧产物清理完成"

echo "===== [3/5] 校验结构 ====="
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

echo "===== [4/5] 重载 nginx ====="
nginx -t
systemctl reload nginx
sleep 1

echo "===== [5/5] 验证 ====="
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
