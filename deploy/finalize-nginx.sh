#!/bin/bash
# 清理 nginx 配置冲突，并验收
set -euo pipefail

echo "===== [1/3] 禁用默认站（保留文件，可随时恢复）====="
if [ -L /etc/nginx/sites-enabled/default ] || [ -f /etc/nginx/sites-enabled/default ]; then
  mv /etc/nginx/sites-enabled/default /etc/nginx/sites-available/default.disabled
  echo "已移出 sites-enabled（文件在 sites-available/default.disabled）"
else
  echo "默认站已不在 sites-enabled"
fi

echo "===== [2/3] 允许 404.html 直接访问 ====="
# 原配置把 404.html 标 internal，导致直接访问它返回 404（自指矛盾）
sed -i 's|location = /404.html {\n        internal;\n    }||' /etc/nginx/sites-available/software-collection.conf || true
# 用 perl 做跨行替换更可靠
perl -0pi -e 's/\n\s*location = \/404\.html \{\n\s*internal;\n\s*\}\n//g' \
  /etc/nginx/sites-available/software-collection.conf

echo "===== [3/3] 校验并重载 ====="
nginx -t 2>&1
systemctl reload nginx
sleep 1

echo ""
echo "===== 验收 ====="
fail=0
check() {
  local path="$1" want="$2"
  local code
  code=$(curl -sS -o /dev/null -w "%{http_code}" "http://127.0.0.1$path" || echo "ERR")
  if [ "$code" = "$want" ]; then
    echo "  OK   $path -> $code"
  else
    echo "  FAIL $path -> $code (期望 $want)"
    fail=1
  fi
}

check "/" 200
check "/healthz" 200
check "/404.html" 200
check "/tools/ddl-board/" 200
check "/tools/hello-tool/" 200
check "/tools/ddl-board/index.html" 200

echo ""
echo "--- 缓存头检查 ---"
for p in / /index.html; do
  echo -n "  $p : "
  curl -sSI "http://127.0.0.1$p" | grep -i "cache-control" | tr -d '\r' || echo "(无)"
done

echo ""
echo "--- 现有服务是否完好 ---"
systemctl is-active reminder asset_alarm 2>/dev/null | tr '\n' ' ' || true
echo ""
curl -sS -o /dev/null -w "  reminder 8100 -> %{http_code}\n" --max-time 5 http://127.0.0.1:8100/ || echo "  reminder 8100 无响应"

echo ""
if [ $fail -eq 0 ]; then echo "ALL_OK"; else echo "HAS_FAILURES"; exit 1; fi