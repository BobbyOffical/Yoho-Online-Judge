# Yoho OJ 自托管部署与验收手册

本文对应当前生产部署方式：Linux（Debian 13）+ Node.js 22 + SQLite + PM2 + go-judge + MongoDB + Hydro OJ 5.1.5。所有命令均以 `root` 执行，路径默认 `/opt/yoho-oj`、`/opt/yoho-judge`、`/opt/hydro-yoho`。

## 1. 目标架构

| 组件 | 默认地址 | 管理方式 | 说明 |
| --- | --- | --- | --- |
| Yoho Web | `0.0.0.0:3000` | PM2 `yoho-web` | 题库、比赛、知识图谱、AI 助手/管理员 |
| Yoho judge adapter | `127.0.0.1:5051` | PM2 `yoho-judge` | 本地题编译/运行/比对的 HTTP 封装 |
| go-judge | `127.0.0.1:5050` | PM2 `yoho-sandbox` | 真正的沙箱评测内核 |
| Hydro OJ | `127.0.0.1:8888` | PM2 `hydrooj-yoho` | 自托管 Hydro 底座，承载远程题包 |
| MongoDB | `127.0.0.1:27017` | systemd `mongod` | Yoho 不使用；Hydro 数据库为 `hydro_yoho` |

## 2. 基础环境

```bash
apt-get update
apt-get install -y git curl openssl python3 g++ unzip
# Node.js 22 LTS + npm + pm2（按发行版方式安装）
node -v && npm -v && pm2 -v
systemctl enable --now mongod
```

至少需要约 32 GiB 磁盘、稳定可用的外网；本项目当前在 2 vCPU / 2 GiB RAM 上运行。不要执行 Docker Compose 或 Windows 沙箱方案，评测必须在 Linux 的 go-judge 沙箱中运行。

## 3. Yoho 源码与首次启动

仓库：<https://github.com/BobbyOffical/Yoho-Online-Judge>。

```bash
git clone https://github.com/BobbyOffical/Yoho-Online-Judge.git /opt/yoho-oj
cd /opt/yoho-oj
npm test
npm run check
```

Yoho 无需 `npm install`；运行依赖 Node.js 内置模块。首次启动会要求创建管理员：

```bash
cd /opt/yoho-oj
PORT=3000 HOST=0.0.0.0 YOHO_DATA=/opt/yoho-oj/data \
YOHO_JUDGE_URL=http://127.0.0.1:5051/evaluate \
/usr/bin/node src/server.js
```

`data/` 是真实业务数据目录，必须排除在 Git 之外并单独备份。生产上不要长期用 nohup 手工进程，改用下节 PM2。

## 4. go-judge 与评测适配器

1. 将 go-judge v1.14.2 放到 `/opt/yoho-judge/bin/go-judge`（或使用 `tools/install-judge.sh`，遵循其 Linux 安装步骤；本生产服务器由 PM2 直接管理二进制）。
2. 确认运行参数：`-http-addr 127.0.0.1:5050 -dir /opt/yoho-judge/cache -copy-out-limit 67108864 -parallelism 1 -pre-fork 1 -release`。
3. 适配器由 PM2 启动，原生命令为：

```bash
YOHO_SANDBOX=http://127.0.0.1:5050 \
YOHO_JUDGE_PORT=5051 YOHO_JUDGE_HOST=127.0.0.1 \
YOHO_JUDGE_WORK=/var/lib/yoho-judge/work \
/usr/bin/node /opt/yoho-oj/src/judge-service.js
```

首次启用 PM2：

```bash
cd /opt/yoho-oj
python3 tools/setup-pm2.py
pm2 list
pm2 save
systemctl is-enabled pm2-root
```

`tools/setup-pm2.py` 只停止 Yoho 的三个手工进程，不会动 Hydro 或 MongoDB。PM2 通过 `ProcessContainerFork.js` 启动脚本，因此 `server.js` / `judge-service.js` 入口同时识别 `pm_id`，不要删掉这段判断。此后 GitHub Actions 的 Deploy 会执行 `pm2 restart all --update-env` 并自动加载新代码。

## 5. Hydro OJ、hydroac-client 与 ybtbas 题包

`ybtbas.zip` 内 README 的步骤如下，缺一不可：

1. 部署 Hydro OJ（当前 `5.1.5`）并确保 `hydrojudge` 等基础能力可用。
2. 安装插件：`hydrooj install https://hydro.ac/hydroac-client.zip`（离线方式为下载解压到 addons 目录，再 `hydrooj addon add /绝对路径`）。
3. 重启 Hydro。
4. 用【从 Hydro 导入】功能导入 `ybtbas.zip`。
5. 再次重启 Hydro，确认日志出现 `hydroac-remotejudge connection established`。

本次服务器的隔离安装方式（已验证）：

```bash
mkdir -p /opt/hydro-yoho && cd /opt/hydro-yoho
npm init -y
npm install hydrooj@5.1.5 @hydrooj/ui-default@4.59.2 --omit=dev
npm install fancy-progress --omit=dev
mkdir -p /root/.hydro /data/file
cat > /root/.hydro/config.json <<'EOF'
{"url":"mongodb://127.0.0.1:27017/hydro_yoho"}
EOF
chmod 600 /root/.hydro/config.json
mkdir -p /opt/hydro-yoho/addons/hydroac-client
curl -fL https://hydro.ac/hydroac-client.zip -o /tmp/hydroac-client.zip
unzip -o /tmp/hydroac-client.zip -d /opt/hydro-yoho/addons/hydroac-client
./node_modules/.bin/hydrooj addon add /opt/hydro-yoho/node_modules/@hydrooj/ui-default
./node_modules/.bin/hydrooj addon add /opt/hydro-yoho/addons/hydroac-client
pm2 start /opt/hydro-yoho/node_modules/hydrooj/bin/hydrooj.js --name hydrooj-yoho --cwd /opt/hydro-yoho
```

用 `hydrooj cli` 创建管理员和 Yoho 机器人账号并设置权限。Hydro 域名/端口在 system 设置中设为 `127.0.0.1:8888`（无反向代理时不要暴露 8888）。

**导入题包**：Hydro 插件自带的“快速导入”会从 `cn.hydrooj.com` 下载 ZIP；本次网络下载超时，因此使用 Hydro 内置导入接口上传本地 ZIP：

```text
POST /d/system/problem/import/hydro  (multipart 表单，字段名 file)
```

等待后台导入完成（`problem`/`document` 集合会出现题目；当前 Hydro 5 把题目文档存在 `document` 集合）。管理员在 Yoho 管理台或数据库设置中配置：

- `hydro.url = http://127.0.0.1:8888`
- `hydro.domain = system`
- `hydro.username = 机器人用户名`
- `hydro.password = 机器人密码`（或设置 `hydro.cookie`）

验证真实评测：用机器人向 Hydro 的 `P1` 提交 C++ 代码，再在 Yoho 中用远程题包 target 正确映射；`hydroac-client` 应返回 Accepted。P1 首次真实提交返回了 Accepted/100。

注意：Hydro 题包的 `target: ybtbas/P1` 是评测 provider/target，不是 Yoho 本地域名；Yoho 本地 Hydro 域默认 `system`，题目 UID 默认取 target 的 `/` 后部分，必要时在题目页覆盖远程映射。

## 6. 洛谷题包与 AI 数据

- 管理员或普通登录用户可在题库页“导入洛谷题目”，输入 `P1001`、`P1001-P1010` 或 `1001-1010`，一次最多 99 道。
- 导入保存为本地普通程序题，不再走 remote_judge；若 AI 模型已配置，会自动生成测试数据并标记待复核。
- 导入要求确认授权/许可说明；不会登录洛谷、保存 Cookie 或绕过验证码/403/429。
- AI 管理员“原创题草稿”任务也会在题面生成后自动生成测试数据。AI 数据可能出错，发布或比赛前必须用参考程序/人工核验。

## 7. 备份与恢复演练

```bash
sudo bash /opt/yoho-oj/tools/install-backup.sh
systemctl list-timers yoho-backup.timer
python3 /opt/yoho-oj/tools/verify-backup.py /opt/yoho-backups/yoho-YYYYMMDD-HHMMSS.tar.gz
```

备份包含 SQLite 一致快照、`packages/`、`attachments/`、`csp/`、`drafts/`，有 `mongodump` 时还包含 `hydro_yoho.archive.gz`；保留最近 14 份。恢复前先 `pm2 stop yoho-web` 并另存当前数据，再将归档恢复至 `YOHO_DATA` 后启动。

## 8. 部署验收

```bash
python3 /opt/yoho-oj/tools/check-deployment.py
```

该脚本检查：Web / adapter / go-judge / Hydro 健康接口，静态 IDE 与 Markdown 资源，四个 PM2 进程在线，备份定时器、最新备份归档和 SQLite 完整性，以及 hydroac-client 已安装。

## 9. 已知限制与待办

- HTTPS：服务器内置了轻量反向代理 `tools/https-proxy.mjs`。在签发 IP SAN 自签证书并注册 PM2 后可本机验证：

```bash
PUBLIC_IP=你的公网IP bash /opt/yoho-oj/tools/setup-https.sh
curl -k https://127.0.0.1/api/public/health
```

代理会设置 `X-Forwarded-Proto: https`，Yoho 的会话 Cookie 会自动带 `Secure`。自签 IP 证书浏览器会提示不受信任；公网用户正式使用前应在云安全组放行 80/443，并优先把自签证书替换为域名证书（例如 Caddy/Nginx + Let's Encrypt）。当前生产服务器已启用自签 IP HTTPS 并实测公网 `https://150.158.18.245/api/public/health` 返回 200、HTTP 80 返回 301 跳转 HTTPS；自签证书仍需用户手动信任，正式长期使用建议配置域名证书。
- GESP 目前支持单选题；图形化编程与官方逐级大纲尚未实现。
- CSP 本地收卷已有文件 IO 强制校验和收码器；官方 NOI Linux 2.0 编译器版本、CHECKER 等仍需逐项核对。
- 比赛支持 IOI points/full、ICPC 罚时/封榜、CSP/GESP 计分和每题提交次数上限；申诉流程与管理员重测 UI 审计尚待完善。
- AI 管理员每日任务、目标前 5 天每两天模拟赛草稿已在代码和测试中覆盖；生产目标（GESP 2 级，2027-03-27）当前距离较远，尚未到生成模拟赛草稿的时间窗口。
