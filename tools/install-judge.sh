#!/usr/bin/env bash
# 安装并启动 Yoho 评测服务（go-judge + judge-service），适用于 systemd 服务器。
# 用法：sudo bash tools/install-judge.sh
set -euo pipefail
REPO_DIR="${YOHO_REPO_DIR:-/opt/yoho-oj}"
JUDGE_DIR="${YOHO_JUDGE_DIR:-/opt/yoho-judge}"
GO_VERSION="${YOHO_GO_JUDGE_VERSION:-v1.14.2}"
NODE_BIN="$(command -v node || true)"
[ -x "$NODE_BIN" ] || { echo '缺少 Node.js 22+'; exit 1; }
mkdir -p "$JUDGE_DIR/bin" "$JUDGE_DIR/cache" /var/lib/yoho-judge/work
if [ ! -x "$JUDGE_DIR/bin/go-judge" ]; then
  NAME="go-judge_${GO_VERSION#v}_linux_amd64"
  URL="https://github.com/criyle/go-judge/releases/download/${GO_VERSION}/${NAME}"
  curl -fL --retry 2 --connect-timeout 10 --max-time 120 -o "$JUDGE_DIR/bin/go-judge" "$URL" \
    || curl -fL --retry 2 --connect-timeout 10 --max-time 120 -o "$JUDGE_DIR/bin/go-judge" "https://gh-proxy.com/${URL}"
  chmod +x "$JUDGE_DIR/bin/go-judge"
fi
cat > /etc/systemd/system/yoho-sandbox.service <<'EOF'
[Unit]
Description=go-judge sandbox for Yoho OJ
After=network.target
[Service]
Type=simple
WorkingDirectory=/opt/yoho-judge
ExecStart=/opt/yoho-judge/bin/go-judge -http-addr 127.0.0.1:5050 -dir /opt/yoho-judge/cache -parallelism 1 -pre-fork 1 -copy-out-limit 67108864 -release
Restart=always
RestartSec=3
LimitNOFILE=65536
[Install]
WantedBy=multi-user.target
EOF
cat > /etc/systemd/system/yoho-judge.service <<EOF
[Unit]
Description=Yoho judge adapter (go-judge HTTP)
After=network.target yoho-sandbox.service
[Service]
Type=simple
WorkingDirectory=${REPO_DIR}
Environment=YOHO_SANDBOX=http://127.0.0.1:5050
Environment=YOHO_JUDGE_HOST=127.0.0.1
Environment=YOHO_JUDGE_PORT=5051
Environment=YOHO_JUDGE_WORK=/var/lib/yoho-judge/work
ExecStart=${NODE_BIN} ${REPO_DIR}/src/judge-service.js
Restart=always
RestartSec=3
[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable yoho-sandbox.service yoho-judge.service
systemctl restart yoho-sandbox.service
sleep 2
systemctl restart yoho-judge.service
sleep 1
curl --max-time 8 -fsS http://127.0.0.1:5051/health
echo
echo '评测已启动：YOHO_JUDGE_URL=http://127.0.0.1:5051/evaluate'
