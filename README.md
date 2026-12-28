# Yoho OJ

Yoho Online Judge（简称 Yoho OJ）是一个自用信息学练习与比赛原型：导入 Hydro 格式题包、用知识图谱定位薄弱知识点、让 AI 助教/管理员辅助起草训练与题目，并支持 CSP / GESP / IOI / ICPC 四套赛制。**当前是 alpha 版本**，代码与部署方式见下。

## 当前已实现

- **账号与会话**：Node.js 22 内置 `node:sqlite` 存储；首次启动创建管理员；支持创建普通用户；管理员接口与 CSRF 校验。
- **Hydro 题包导入**：支持标准 ZIP（`problem.yaml`、`problem_*.md`、`testdata/config.yaml` 与 `.in/.out` 测试数据），解析为草稿；发布前由管理员检查题面、文件 IO 和测试数据。当前支持默认比较器的普通程序题；自定义 checker / interactive 题会明确拒绝而不是误用。
- **知识图谱**：14 个内置知识点及先修关系；按真实评测结果区分待验证 / 薄弱 / 练习中 / 较稳定；提供每日训练计划草案（规则或 AI 起草，人工确认后生效）。
- **AI 助教**：兼容 OpenAI Chat Completions 的模型；仅发送所选题目、代码片段和问题获取提示，不直接改成绩。
- **AI 管理员**：每天按北京时间创建训练计划、原创题草稿、合法题包抓取任务；**默认进入待确认队列**，管理员批准后才执行。开启自动批准需明确手动配置。抓题只接受 HTTPS 且必须填写授权/许可证说明。
- **考试目标与自动排赛**：添加 GESP / CSP 目标日期后，距考试不足 5 天时从首次触发日算起每 2 天创建一场模拟赛**草稿**（管理员补题目并发布）。
- **四套赛制**：`src/scoring.js` 独立计算 ICPC（首 AC、罚时、封榜）、IOI（points / full）、CSP / GESP（每题最高分累加）；比赛结束后由管理员触发统一评测。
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


- **网页进程不运行用户代码。** 正式评测通过独立的隔离评测服务完成：管理员在“管理台”填写评测服务 URL/令牌，或设置环境变量 `YOHO_JUDGE_URL` / `YOHO_JUDGE_TOKEN`。该服务可由仓库的 `src/judge-service.js` + go-judge 提供，也可由其他 HydroJudge / go-judge 等沙箱；Yoho 会把题目 ZIP 的 base64、源代码和语言发送给它，并期望返回 JSON：`{"verdict":"accepted|wrong_answer|partial|time_limit_exceeded|memory_limit_exceeded|runtime_error|compile_error|system_error","score":0-100,"cases":[...],"message":"..."}`。**仓库目前不包含这个评测服务本身**，部署后需另行接入；没有评测服务时比赛提交会保持“等待统一评测”。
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

仓库的 `.github/workflows/deploy.yml` 会把通过 CI 的 `main` 推送到服务器 `DEPLOY_PATH`（默认 `/opt/yoho-oj`），然后依次尝试 `pm2 restart all`、`docker compose up -d --build` 或 `systemctl restart yoho-oj`。仓库自带 `docker-compose.yml`；服务器需要 Docker Compose 插件，复制 `.env.example` 为 `.env` 填入模型/评测配置（可选）。默认端口 3000；对外提供服务时建议放在 HTTPS 反向代理之后，并设置 `YOHO_COOKIE_SECURE=1`。
