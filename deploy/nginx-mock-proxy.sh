#!/bin/bash
# ============================================================
# 给 api-mock-studio 加 nginx 反代
#
# 注意：配置里有 `location ~* \.(js|css|...)$` 这个正则块，
# nginx 的匹配顺序是「正则优先于普通前缀」——但 `^~` 可以阻止正则抢占。
# 这里用 `^~` 前缀，保证 /api/ 和 /mock/ 先命中反代而不是被正则拦走。
#
# 同时提供两个 mock 前缀：
#   /tools/api-mock-studio/mock/*  页面实际展示、前端试调使用
#   /mock/*                        兼容旧示例里的根路径，避免 404
# ============================================================
set -euo pipefail

CONF=/etc/nginx/sites-available/software-collection.conf

echo "===== 备份当前配置 ====="
cp "$CONF" "${CONF}.bak-$(date +%Y%m%d-%H%M%S)"

echo "===== 注入反代配置 ====="
python3 - <<'PY'
import pathlib

p = pathlib.Path('/etc/nginx/sites-available/software-collection.conf')
s = p.read_text(encoding='utf-8')

changed = False

# 插入锚点：工具子路径 SPA fallback 之前；找不到就插到最后一个 } 前
anchor = '    # ---------- 工具子路径（SPA fallback）----------'


def insert_block(block: str) -> None:
    global s
    if anchor in s:
        s = s.replace(anchor, block + anchor, 1)
    else:
        idx = s.rfind('}')
        s = s[:idx] + block + s[idx:]


if 'location ^~ /tools/api-mock-studio/api/' not in s:
    insert_block('''
    # ---------- api-mock-studio 后端反代 ----------
    # 注意：静态资源正则块会抢 `location` 匹配，但下面用 `^~` 前缀可阻止正则接管。
    # `^~` 只对「普通前缀」生效；为此把 API 路径写得比 /tools/ 更具体。
    location = /tools/api-mock-studio/health {
        proxy_pass http://127.0.0.1:8114/health;
        access_log off;
    }

    location ^~ /tools/api-mock-studio/api/ {
        proxy_pass http://127.0.0.1:8114/api/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 5s;
    }

    location ^~ /tools/api-mock-studio/mock/ {
        proxy_pass http://127.0.0.1:8114/mock/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 5s;
    }

''')
    changed = True

if 'location ^~ /mock/' not in s:
    insert_block('''
    # ---------- /mock/ 根路径兼容别名 ----------
    # 旧文档/示例里写过 http://<host>/mock/users/42；这里保留兼容。
    # 前端页面自身使用 /tools/api-mock-studio/mock，不依赖这个别名。
    location ^~ /mock/ {
        proxy_pass http://127.0.0.1:8114/mock/;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_read_timeout 60s;
        proxy_connect_timeout 5s;
    }

''')
    changed = True

if changed:
    p.write_text(s, encoding='utf-8')
    print('已注入/补齐反代配置')
else:
    print('反代配置已存在，跳过')
PY

echo "===== 校验并重载 ====="
nginx -t
systemctl reload nginx
sleep 1

echo "===== 验证 ====="
for u in \
  "http://127.0.0.1/tools/api-mock-studio/" \
  "http://127.0.0.1/tools/api-mock-studio/health" \
  "http://127.0.0.1/tools/api-mock-studio/api/routes" \
  "http://127.0.0.1/mock/does-not-exist" \
  "http://127.0.0.1/tools/api-mock-studio/mock/does-not-exist"
do
  code=$(curl -sS -o /dev/null -w "%{http_code}" "$u" || echo ERR)
  echo "  $code  $u"
done
echo "DONE"
