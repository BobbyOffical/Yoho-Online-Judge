const fs = require('fs');
const repo = process.env.YOHO_REPO_DIR || '/opt/yoho-oj';
const judgeDir = process.env.YOHO_JUDGE_DIR || '/opt/yoho-judge';

const apps = [
    {
      name: 'yoho-web',
      script: repo + '/src/server.js',
      cwd: repo,
      interpreter: '/usr/bin/node',
      autorestart: true,
      max_restarts: 20,
      restart_delay: 2000,
      time: true,
      env: {
        NODE_ENV: 'production',
        HOST: '0.0.0.0',
        PORT: '3000',
        YOHO_DATA: repo + '/data',
        YOHO_JUDGE_URL: 'http://127.0.0.1:5051/evaluate',
      },
    },
    {
      name: 'yoho-judge',
      script: repo + '/src/judge-service.js',
      cwd: repo,
      interpreter: '/usr/bin/node',
      autorestart: true,
      max_restarts: 20,
      restart_delay: 2000,
      time: true,
      env: {
        NODE_ENV: 'production',
        YOHO_SANDBOX: 'http://127.0.0.1:5050',
        YOHO_JUDGE_HOST: '127.0.0.1',
        YOHO_JUDGE_PORT: '5051',
        YOHO_JUDGE_WORK: '/var/lib/yoho-judge/work',
      },
    },
    {
      name: 'yoho-sandbox',
      script: judgeDir + '/bin/go-judge',
      args: '-http-addr 127.0.0.1:5050 -dir ' + judgeDir + '/cache -copy-out-limit 67108864 -parallelism 1 -pre-fork 1 -release',
      cwd: judgeDir,
      interpreter: 'none',
      autorestart: true,
      max_restarts: 20,
      restart_delay: 2000,
      time: true,
    },
];

if (process.env.YOHO_ENABLE_HTTPS === '1'
  || (fs.existsSync('/etc/yoho-tls/yoho.crt') && fs.existsSync('/etc/yoho-tls/yoho.key'))) {
  apps.push({
    name: 'yoho-https',
    script: repo + '/tools/https-proxy.mjs',
    cwd: repo,
    interpreter: '/usr/bin/node',
    autorestart: true,
    max_restarts: 20,
    restart_delay: 2000,
    time: true,
    env: {
      NODE_ENV: 'production',
      YOHO_HTTPS_PORT: '443',
      YOHO_HTTP_PORT: '80',
      YOHO_UPSTREAM_HOST: '127.0.0.1',
      YOHO_UPSTREAM_PORT: '3000',
      YOHO_TLS_CERT: '/etc/yoho-tls/yoho.crt',
      YOHO_TLS_KEY: '/etc/yoho-tls/yoho.key',
    },
  });
}

module.exports = { apps };
