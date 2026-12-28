# Yoho OJ

Yoho Online Judge（简称 Yoho OJ）是一个自用信息学练习与比赛原型：导入 Hydro 格式题包、用知识图谱定位薄弱知识点、让 AI 助教/管理员辅助起草训练与题目，并支持 CSP / GESP / IOI / ICPC 四套赛制。**当前是 alpha 版本**，代码与部署方式见下。

## 当前已实现

- **账号与会话**：Node.js 22 内置 `node:sqlite` 存储；首次启动创建管理员；支持创建普通用户；管理员接口与 CSRF 校验。
- **Hydro 题包导入**：支持单题或合集 ZIP（例如 `ybtbas.zip` 这种一个目录一道题、内含数百道题的 Hydro 题包），也支持带目录条目的普通 ZIP。普通程序题会解析本地 `.in/.out` 测试数据；`type: remote_judge` 题（`subType` + `target`）会解析为远程题草稿。两类题都先保存为草稿，管理员检查后再发布；自定义 checker / interactive 题仍会明确拒绝，不会误用。
- **用户自建题目与题目附件**：任意已登录用户可以创建题目草稿（Markdown 题面、时间/内存限制、可选文件 IO、测试点），创建者或管理员可以替换本地测试点。题目的创建者或管理员可以上传附件（单个不超过 8 MiB、每题最多 20 个），有权查看该题的用户可以下载；草稿只对创建者和管理员可见。普通用户创建的题目需要管理员发布。
- **Hydro 远程评测**：管理台可配置 Hydro 站点 URL、域 ID、机器人账号 / 密码或登录 Cookie。`remote_judge` 题提交时由 Yoho 登录 Hydro、调用题目的提交接口并轮询记录，按 Hydro 状态码映射为 AC / WA / TLE / MLE / RE / CE；不会在 Yoho Web 进程执行远程题的代码。题包 `target` 中的题号作为默认 Hydro 题目 UID，管理员可在题目页覆盖 Hydro 域/题目 UID。需要在目标 Hydro 上已经配置对应的远程评测 provider（例如 ybtbas / luogu）和可用机器人账号。
- **在线做题 / IDE / Markdown / AI 测点**：题库中的已发布题目可直接在线提交并立即返回结果（标准 IO；CSP 赛制按题目配置使用文件 IO）；比赛提交页和题库做题页内置离线 CodeMirror 编辑器（行号、语法高亮、括号匹配、自动缩进、语言切换、Ctrl+Enter 提交）。题面由内置 Markdown 渲染器排版显示；Hydro 的 HTML 题面会经过安全白名单清洗（保留标题、段落、样例代码块等，移除脚本和事件属性）。管理员/题目创建者可以让 AI 根据题面与标程思路生成 10–20 组测试点（会替换旧测试点，必须显式确认，界面会标记“AI 生成、尚未独立验题”）。CSP 赛制仍强制文件 IO；题库练习和普通赛制允许标准 IO。
- **洛谷题目导入（本地 AI 生成测试数据）**：已登录用户可在题库页输入单个题号、多个题号或题号范围（如 `P1001-P1010`、`1001-1010`），一次最多 **99 道**；保存为本地普通程序题草稿，不使用远端评测。若已配置 AI 模型，导入时自动让 AI 根据题面生成测试数据并标记“AI 生成、尚未独立验题”；未配置 AI 或生成失败时仍保存草稿，可稍后在题目页手动触发 AI 生成。必须填写授权/许可说明并确认授权。实现不登录洛谷、不保存 Cookie、不绕过验证码/403/429；洛谷题面并非自动开放许可，请只导入允许自用或个人学习引用的内容。
- **比赛题目 UID 与可见性**：创建/编辑比赛时必须输入题目 UID（题号或内部 UID，逗号/空格/换行分隔），后端校验题目存在且已发布。比赛可选择可见性：`public`（公开，未开始仅隐藏题面）、`contestants`（结束前仅管理员和本场参赛者可见）、`after_end`（结束前所有人不可见，管理员可预览）。隐藏策略同时作用于题库、题面、附件下载、提交、榜单/提交列表接口，不只是前端遮罩。
- **知识图谱**：14 个内置知识点及先修关系；按真实评测结果区分待验证 / 薄弱 / 练习中 / 较稳定；提供每日训练计划草案（规则或 AI 起草，人工确认后生效）。
- **AI 助教**：兼容 OpenAI Chat Completions 的模型；仅发送所选题目、代码片段和问题获取提示，不直接改成绩。
- **AI 管理员**：每天按北京时间创建训练计划、原创题草稿、合法题包抓取任务；**默认进入待确认队列**，管理员批准后才执行。原创题任务在生成题面/标程思路后会继续让 AI 生成测试点（最多 30 组，标记为 AI 生成、待复核）；若测点生成失败仍保留题目草稿并在任务结果中记录错误。开启自动批准需明确手动配置。抓题只接受 HTTPS 且必须填写授权/许可证说明。
- **考试目标与自动排赛**：添加 GESP / CSP 目标日期后，距考试不足 5 天时从首次触发日算起每 2 天创建一场模拟赛**草稿**（管理员补题目并发布）。
- **四套赛制**：`src/scoring.js` 独立计算 ICPC（首 AC、罚时、封榜）、IOI（points / full）、CSP / GESP（每题最高分累加）；比赛可配置“每题最大提交次数”（留空不限），超过后拒绝提交；比赛结束后参赛者可对自己的提交提交申诉（需说明，不能与已有待处理申诉重复），管理员在比赛页接受/拒绝并记录处理说明与审计；比赛结束后由管理员触发统一评测并写入审计记录。
- **GESP 客观题（单选题）**：已登录用户可在题库页创建 A–D 选项的客观题草稿，管理员发布后用户可在题库练习直接作答并立即判分；GESP 比赛中也支持提交答案并立即计分。答案只在服务端校验，提交后显示解析；图形化编程与官方逐级大纲仍待补齐。
- **CSP 本地收卷**：本地收码器 `src/collector.js`；只有服务器时钟确认考试结束后才扫描指定根目录并上传，上传按考号、题号、文件内容哈希去重，并保留本地快照。
- **部署**：`Dockerfile` + `docker-compose.yml`；仓库现有 GitHub Actions 在 PR 上运行 `scripts/run-tests.sh`，合并到 `main` 后自动部署（见 `CI-CD.md`）。
- **评测服务**：`src/judge-service.js` 是 go-judge 的 HTTP 封装：编译/运行受控请求到 go-judge 沙箱，支持 C++17/C++14（g++）和 Python 3，默认比较器，支持 `filename` 文件 IO 与标准 IO，返回 AC / WA / 部分分 / TLE / MLE / RE / CE。

## 评测服务（go-judge 封装）

目标 Linux 服务器可以这样安装并启动（需要 root 与 systemd，安装脚本会下载 go-judge v1.14.2）：

```bash
sudo bash tools/install-judge.sh
# 启动后：curl http://127.0.0.1:5051/health
# 在 .env 中设置：YOHO_JUDGE_URL=http://127.0.0.1:5051/evaluate
```

评测适配器只在本机 `127.0.0.1:5051` 监听，go-judge 只在 `127.0.0.1:5050` 监听；Yoho 的 `YOHO_JUDGE_URL` 指向 `http://127.0.0.1:5051/evaluate`。Yoho 会把题包 base64、源代码和语言发给适配器，适配器在 go-judge 沙箱编译运行。两端都可以在反向代理后暴露；当前适配器默认不要求 Bearer token，生产请勿直接暴露公网端口。

`tools/e2e_remote.mjs` 是用 SSH 隧道进行真实 seen end-to-end 测试的脚本；`tools/make-fixture.mjs` 生成最小文件 IO 题包。

### Hydro OJ 远程评测（ybtbas 题库必备插件）

`ybtbas.zip` 本身只是 Hydro 题库，不包含评测程序。按包内 README，必须先部署 Hydro OJ 并安装 `hydroac-client` 插件，再导入题库：

```bash
# 在 Linux 服务器的隔离目录安装 Hydro OJ（需已有 MongoDB）
mkdir -p /opt/hydro-yoho && cd /opt/hydro-yoho
npm install hydrooj@5.1.5 @hydrooj/ui-default@4.59.2 --omit=dev
# ~/.hydro/config.json 指向 MongoDB；注册 addon
mkdir -p /opt/hydro-yoho/addons/hydroac-client
curl -fL https://hydro.ac/hydroac-client.zip -o /tmp/hydroac-client.zip
unzip -o /tmp/hydroac-client.zip -d /opt/hydro-yoho/addons/hydroac-client
./node_modules/.bin/hydrooj addon add /opt/hydro-yoho/node_modules/@hydrooj/ui-default
./node_modules/.bin/hydrooj addon add /opt/hydro-yoho/addons/hydroac-client
pm2 start /opt/hydro-yoho/node_modules/hydrooj/bin/hydrooj.js --name hydrooj-yoho
```

然后用 Hydro 管理员账号在 `/d/system/problem/import/hydro` 上传 `ybtbas.zip`（或从 Hydro 的“Import From Hydro”导入），等待导入完成后确认 `hydroac-remotejudge connection established`。Yoho 管理台的“Hydro 远程评测”填写该 Hydro 的 URL（本机用 `http://127.0.0.1:8888`）、域 `system` 和一个有提交权限的机器人账号/Cookie；`hydroac-client` 通过 `ws.hydrooj.com` 远端评测，不能用 `target` 的 `ybtbas` 前缀当本地域。当前服务器上的 Hydro 数据目录是独立 MongoDB 数据库（`hydro_yoho`），凭据保存在服务器 `/root/.hydro/yoho-credentials.txt`，不会纳入 Git。


- **网页进程不运行用户代码。** 本地题正式评测通过独立的隔离评测服务完成：管理员在“管理台”填写评测服务 URL/令牌，或设置环境变量 `YOHO_JUDGE_URL` / `YOHO_JUDGE_TOKEN`。该服务可由仓库的 `src/judge-service.js` + go-judge 提供，也可由其他 HydroJudge / go-judge 等沙箱；Yoho 会把题目 ZIP 的 base64、源代码和语言发送给它，并期望返回 JSON：`{"verdict":"accepted|wrong_answer|partial|time_limit_exceeded|memory_limit_exceeded|runtime_error|compile_error|system_error","score":0-100,"cases":[...],"message":"..."}`。没有本地评测服务时本地题提交会记录评测错误；远程题使用管理台配置的 Hydro 远程评测。
- AI 任务同样需要管理员配置兼容的模型服务；没有模型时规则训练计划仍可使用，但原创题与 AI 提示不可用。
- GESP 仅支持代码题的 GESP 风格计分；图形化、客观题、官方评测机环境与官方规则逐年细节尚未完整实现。
- CSP 收码器的目录约定是 `<根目录>/<考号>/<题目英文名>/<题目英文名>.cpp`（也支持 `.cc`、`.c`）。若服务器需要从考场 U 盘/本地文件夹自动收取，可在考场机运行该 Node 脚本；它不会在服务器时间确认结束前读取/上传源文件。
- 目前没有正式的高并发、多评测机集群调度；SQLite 单实例适合自用。

## 本地运行

要求 **Node.js ≥ 22.5**（推荐 22 LTS，因为使用内置 `node:sqlite`，无需 `npm install`）。

```bash
npm test           # 计分单元测试 + 端到端接口测试
npm start          # 默认 http://0.0.0.0:3000，数据在 ./data
```

首次访问会自动出现“创建管理员”页面。数据目录可用 `YOHO_DATA` 修改；不要让 `data/` 进入 Git。

### 环境变量

| 变量 | 说明 |
| --- | --- |
| `HOST` / `PORT` | 监听地址和端口，默认 `0.0.0.0:3000` |
| `YOHO_DATA` | SQLite 数据库、题包与收卷文件目录，默认 `./data` |
| `YOHO_MODEL_ENDPOINT` / `YOHO_MODEL_NAME` / `YOHO_MODEL_KEY` | 模型服务（OpenAI Chat Completions 兼容）；也可在管理台配置 |
| `YOHO_JUDGE_URL` / `YOHO_JUDGE_TOKEN` | 独立隔离评测服务 |
| `YOHO_HYDRO_URL` / `YOHO_HYDRO_DOMAIN` / `YOHO_HYDRO_USERNAME` / `YOHO_HYDRO_PASSWORD` / `YOHO_HYDRO_COOKIE` | Hydro 远程评测站点、域和机器人凭据；也可在管理台配置。Cookie/密码只保存在服务器，不回显 |
| `YOHO_AGENT_ENABLED=1` | 开启每日 AI 管理员任务（默认关闭） |
| `YOHO_AGENT_AUTO_APPROVE=1` | 自动批准 AI 管理员任务（默认关闭，建议保持人工批准） |
| `YOHO_COOKIE_SECURE=1` | HTTPS 反向代理后为会话 Cookie 加 `Secure` |

更多变量见 `.env.example`。

### 题目文件 IO 约定

在 `testdata/config.yaml` 中写 `filename: add` 表示本题要求程序读写 `add.in` / `add.out`（而不是标准输入输出）。创建 CSP 收卷比赛时必须选择已配置 `filename` 的题；比赛内每道题的文件前缀不能重复。

### CSP 本地收码器

在管理员比赛详情中可看到该场的收码令牌与命令（令牌只保存在服务器，不要在公共仓库/日志中泄露）：

```bash
node src/collector.js \
  --server https://your-yoho-host \
  --token <collectorToken> \
  --root "D:\exam-root"
```

`--root` 下按考号建目录，每题一个英文名子目录，里面放同名 `.cpp`。收码器每 5 秒询问服务器时钟；客户端时间不可信。快照会写到 `.yoho-collector/<contestId>/<timestamp>/`，服务器拒收时不会删除本地快照。

### 部署

仓库的 `.github/workflows/deploy.yml` 会把通过 CI 的 `main` 推送到服务器 `DEPLOY_PATH`（默认 `/opt/yoho-oj`），然后依次尝试 `pm2 restart all`、`docker compose up -d --build` 或 `systemctl restart yoho-oj`。仓库自带 `docker-compose.yml`；服务器需要 Docker Compose 插件，复制 `.env.example` 为 `.env` 填入模型/评测配置（可选）。默认端口 3000；对外提供服务时建议放在 HTTPS 反向代理之后，并设置 `YOHO_COOKIE_SECURE=1`。仓库提供 `tools/https-proxy.mjs` + `tools/setup-https.sh`（自签 IP 证书、HTTP→HTTPS 跳转、设置 X-Forwarded-Proto）；有域名时建议换用受信任证书。

Linux 目标服务器使用 PM2 常驻 Yoho Web、评测适配器和 go-judge（`tools/ecosystem.config.cjs`）；首次启用执行一次：

```bash
sudo python3 /opt/yoho-oj/tools/setup-pm2.py
pm2 list
pm2 save
```

脚本只停止这三个 Yoho 进程，不会动 Hydro 或 MongoDB；随后由 PM2 启动并注册 systemd 开机恢复。`pm2 restart all --update-env` 会同时重启 Hydro、Yoho Web、judge-service 和 go-judge，因此 GitHub Actions 自动部署会加载新代码。Hydro OJ（`hydrooj-yoho`）单独由 PM2 管理；服务器部署后应确认 `http://127.0.0.1:3000/api/public/health`、`http://127.0.0.1:5051/health` 和 `http://127.0.0.1:8888/`。

### Cloudflare Tunnel 绑定域名

Yoho 管理台有“Cloudflare Tunnel 公网入口”卡片：填写你绑定到 Cloudflare 的域名（如 `oj.example.com`，只填域名）和 Cloudflare Zero Trust → Networks → Tunnels 里的 Tunnel Token，点“保存并启动 Tunnel”。Yoho 会在服务器运行 `cloudflared --no-autoupdate tunnel --token=<token> run`，Cloudflare 控制台的 Public Hostname 需把该域名指向 `http://localhost:3000`（或 `http://127.0.0.1:3000`）。Token 只保存在服务器 SQLite，不会在前端回显；卡片可显示运行状态和日志，并可启动/停止/清除 Token。服务器需先安装 `/usr/local/bin/cloudflared`（可从 Cloudflare 官方 deferred 下载）；保留现有 HTTPS 反向代理也不影响 Tunnel。

### 备份与恢复

安装每日 03:30（北京时间，systemd `Persistent=true`）备份定时器：

```bash
sudo bash /opt/yoho-oj/tools/install-backup.sh
systemctl list-timers yoho-backup.timer
```

`tools/backup-data.py` 使用 SQLite backup API 生成一致快照，并把 `packages/`、`attachments/`、`csp/`、`drafts/` 一起打包为 `/opt/yoho-backups/yoho-YYYYMMDD-HHMMSS.tar.gz`（保留最近 14 份；若服务器有 `mongodump`，同时备份 `hydro_yoho` MongoDB 数据库）。恢复时先停止 `pm2 stop yoho-web`，将归档内 `yoho.sqlite` 及数据目录恢复到 `YOHO_DATA`，再 `pm2 start yoho-web`；恢复前请先另存当前数据。

可以先用只读恢复演练脚本检查任意备份归档、SQLite 完整性和各表行数（不会碰线上数据）：

```bash
python3 /opt/yoho-oj/tools/verify-backup.py /opt/yoho-backups/yoho-YYYYMMDD-HHMMSS.tar.gz
```
