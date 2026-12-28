#!/usr/bin/env bash
# Install the daily backup timer on the Linux server. Run as root after deployment.
set -euo pipefail
REPO_DIR="${YOHO_REPO_DIR:-/opt/yoho-oj}"
install -m 644 "$REPO_DIR/tools/deploy/yoho-backup.service" /etc/systemd/system/yoho-backup.service
install -m 644 "$REPO_DIR/tools/deploy/yoho-backup.timer" /etc/systemd/system/yoho-backup.timer
systemctl daemon-reload
systemctl enable --now yoho-backup.timer
systemctl start yoho-backup.service
systemctl --no-pager --full status yoho-backup.timer | head -12
ls -lh /opt/yoho-backups | tail -5
