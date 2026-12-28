#!/usr/bin/env node
// Minimal HTTPS reverse proxy for Yoho Web. Uses Node built-ins only.
// Certificates are generated locally by tools/setup-https.sh; never commit private keys.
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const upstreamHost = process.env.YOHO_UPSTREAM_HOST || '127.0.0.1';
const upstreamPort = Number(process.env.YOHO_UPSTREAM_PORT || 3000);
const httpsPort = Number(process.env.YOHO_HTTPS_PORT || 443);
const httpPort = Number(process.env.YOHO_HTTP_PORT || 80);
const certPath = process.env.YOHO_TLS_CERT || '/etc/yoho-tls/yoho.crt';
const keyPath = process.env.YOHO_TLS_KEY || '/etc/yoho-tls/yoho.key';

function forward(req, res, protocol) {
  const headers = {
    ...req.headers,
    'x-forwarded-proto': protocol,
    'x-forwarded-host': req.headers.host || '',
    'x-forwarded-for': [req.headers['x-forwarded-for'], req.socket.remoteAddress].filter(Boolean).join(', '),
  };
  const upstream = http.request({
    host: upstreamHost, port: upstreamPort, path: req.url, method: req.method, headers,
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
    upstreamRes.pipe(res);
  });
  upstream.on('error', () => {
    if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Yoho upstream unavailable');
  });
  req.pipe(upstream);
}

const tls = { cert: fs.readFileSync(certPath), key: fs.readFileSync(keyPath) };
https.createServer(tls, (req, res) => forward(req, res, 'https')).listen(httpsPort, '0.0.0.0', () => {
  console.log(`Yoho HTTPS proxy listening on https://0.0.0.0:${httpsPort} -> http://${upstreamHost}:${upstreamPort}`);
});

if (httpPort > 0) {
  http.createServer((req, res) => {
    const host = String(req.headers.host || '127.0.0.1').replace(/:\d+$/, '');
    res.writeHead(301, { Location: `https://${host}${req.url || '/'}`, 'Cache-Control': 'no-store' });
    res.end();
  }).listen(httpPort, '0.0.0.0', () => console.log(`Yoho HTTP redirect listening on http://0.0.0.0:${httpPort}`));
}
