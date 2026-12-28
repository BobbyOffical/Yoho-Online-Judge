#!/usr/bin/env bash
# Enable the PM2-managed HTTPS reverse proxy with a self-signed IP certificate.
# Usage: PUBLIC_IP=203.0.113.10 bash tools/setup-https.sh
set -euo pipefail
REPO_DIR="${YOHO_REPO_DIR:-/opt/yoho-oj}"
CERT_DIR="${YOHO_TLS_DIR:-/etc/yoho-tls}"
PUBLIC_IP="${1:-${YOHO_PUBLIC_IP:-${PUBLIC_IP:-}}}"
if [ -z "$PUBLIC_IP" ]; then
  echo "usage: PUBLIC_IP=<public-ip> bash tools/setup-https.sh" >&2
  exit 1
fi
mkdir -p "$CERT_DIR"
chmod 700 "$CERT_DIR"
if [ ! -s "$CERT_DIR/yoho.key" ] || [ ! -s "$CERT_DIR/yoho.crt" ]; then
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout "$CERT_DIR/yoho.key" -out "$CERT_DIR/yoho.crt" \
    -subj "/CN=$PUBLIC_IP" -addext "subjectAltName=IP:$PUBLIC_IP"
  chmod 600 "$CERT_DIR/yoho.key"
  chmod 644 "$CERT_DIR/yoho.crt"
fi
pm2 delete yoho-https >/dev/null 2>&1 || true
pm2 start "$REPO_DIR/tools/ecosystem.config.cjs" --only yoho-https
sleep 2
pm2 save
echo "Checking local HTTPS..."
curl -kfsS --max-time 8 "https://127.0.0.1/api/public/health"
echo
echo "HTTPS enabled with a self-signed certificate for $PUBLIC_IP."
echo "Open TCP 443 in the cloud security group and tell users to trust the certificate or replace it with a domain certificate."
