#!/bin/bash
# ============================================================
# 在 2G 服务器上安装 Node 22（官方二进制，不改系统包管理）
#
# 为什么不用 apt：Debian 12 自带 Node 18，而项目要求 Node >= 22。
# 为什么不用 nvm：要改 root 的 shell 配置，容易和现有服务冲突。
# 官方 tarball 解压到 /opt/node，加一个软链最干净。
# ============================================================
set -euo pipefail

NODE_VERSION=v22.11.0
ARCH=x64
TARBALL=node-${NODE_VERSION}-linux-${ARCH}.tar.xz
URL=https://npmmirror.com/mirrors/node/${NODE_VERSION}/${TARBALL}

echo "===== 下载 Node ${NODE_VERSION} ====="
cd /tmp
if [ -d /opt/node ]; then
  echo "已存在 /opt/node，跳过下载"
else
  curl -fSL --retry 3 --max-time 300 -o "$TARBALL" "$URL"
  echo "下载完成：$(du -h "$TARBALL" | cut -f1)"
  mkdir -p /opt/node
  tar -xJf "$TARBALL" -C /opt/node --strip-components=1
  echo "解压完成"
fi

echo "===== 建立软链（只新增，不改系统）====="
ln -sf /opt/node/bin/node /usr/local/bin/node
ln -sf /opt/node/bin/npm /usr/local/bin/npm
ln -sf /opt/node/bin/npx /usr/local/bin/npx
ln -sf /opt/node/bin/corepack /usr/local/bin/corepack

echo "===== 验证 ====="
node -v
npm -v
echo "===== 现有服务未受影响 ====="
systemctl is-active reminder nginx
echo "DONE"