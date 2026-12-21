#!/bin/bash
# ============================================================
# 安装 site-pulse 探测器（在服务器上执行）
#
# 组成：probe/（一次性脚本）+ systemd timer（60s 周期）
# 零常驻进程：timer + oneshot，见 tools/site-pulse/specs/spec.md 否决 1
# ============================================================
set -euo pipefail

SRC=/opt/software-collection/site-pulse
APP_DIR=/var/www/software-collection/tools/site-pulse
STATE=/var/lib/site-pulse

echo "===== [1/5] 目录与脚本 ====="
mkdir -p "$SRC/probe" "$STATE" "$APP_DIR/data" /etc/site-pulse
# 约定：先把 probe.mjs / lib.mjs / 两个 unit 文件上传到 /tmp/site-pulse-probe-stage/ 再跑本脚本
cp -f /tmp/site-pulse-probe-stage/probe.mjs /tmp/site-pulse-probe-stage/lib.mjs "$SRC/probe/"
echo "脚本就位：$(ls "$SRC/probe")"

echo "===== [2/5] 告警配置（可选） ====="
if [ ! -f /etc/site-pulse/config.json ]; then
  cat > /etc/site-pulse/config.json <<'JSON'
{ "webhook": null }
JSON
  echo "（占位：未配 webhook。配 ntfy/Bark/ServerChan 时改这个文件，chmod 600）"
fi
chmod 600 /etc/site-pulse/config.json

echo "===== [3/5] systemd 单元 ====="
cp -f /tmp/site-pulse-probe-stage/site-pulse.service /etc/systemd/system/
cp -f /tmp/site-pulse-probe-stage/site-pulse.timer /etc/systemd/system/
mkdir -p /var/log/site-pulse
systemctl daemon-reload
systemctl enable --now site-pulse.timer

echo "===== [4/5] 首轮探测 ====="
systemctl start site-pulse.service
sleep 2
journalctl -u site-pulse.service --no-pager -n 3 | tail -2

echo "===== [5/5] 验证 ====="
systemctl list-timers site-pulse.timer --no-pager | head -3
test -f "$APP_DIR/data/status.json" && echo "status.json OK ($(wc -c < "$APP_DIR/data/status.json") bytes)" || { echo "缺 status.json"; exit 1; }
curl -sS -o /dev/null -w "页面 %{http_code}\n" http://127.0.0.1/tools/site-pulse/
curl -sS -o /dev/null -w "数据 %{http_code}\n" http://127.0.0.1/tools/site-pulse/data/status.json
echo "PULSE_INSTALLED"
