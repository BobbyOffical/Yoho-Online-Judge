# Yoho OJ CI/CD 配置说明

本仓库包含三条 GitHub Actions 工作流：

| 文件 | 触发条件 | 作用 |
| --- | --- | --- |
| `.github/workflows/ci.yml` | PR 到 `main`、被 deploy 复用、手动触发 | 自动识别项目栈（Node/Python/Go/Rust）并运行 `scripts/run-tests.sh` |
| `.github/workflows/pr-bot.yml` | CI 工作流完成后 | CI 通过 → 自动合并 PR；CI 失败 → 自动关闭 PR 并留言 |
| `.github/workflows/deploy.yml` | push 到 `main`、手动触发 | 先跑 CI，通过后通过 SSH 把代码推送到 Linux 服务器并重启服务 |

## 一、必须配置的 Secrets（仓库 Settings → Secrets and variables → Actions）

| Secret | 说明 |
| --- | --- |
| `DEPLOY_HOST` | 服务器地址，例如 `123.45.67.89` 或域名 |
| `DEPLOY_USER` | 登录服务器的用户名，例如 `root` 或 `ubuntu` |
| `DEPLOY_SSH_KEY` | GitHub 用来登录服务器的 SSH **私钥**全文（含 `-----BEGIN/END-----` 行）。对应的公钥要加入服务器的 `~/.ssh/authorized_keys` |
| `DEPLOY_KNOWN_HOSTS`（可选） | 服务器主机指纹。不配置时首次部署自动抓取（TOFU）；想防止中间人攻击就配置上 |

生成部署用 SSH 密钥（在本机执行，公钥给服务器，私钥填到 Secret）：

```bash
ssh-keygen -t ed25519 -f yoho-deploy -N ""
cat yoho-deploy.pub   # 追加到服务器 ~/.ssh/authorized_keys
cat yoho-deploy       # 全文粘贴为 DEPLOY_SSH_KEY
```

## 二、可选的 Variables（Settings → Secrets and variables → Actions → Variables）

| Variable | 默认值 | 说明 |
| --- | --- | --- |
| `DEPLOY_PORT` | `22` | SSH 端口 |
| `DEPLOY_PATH` | `/opt/yoho-oj` | 服务器上的部署目录，代码会解包到这里 |
| `DEPLOY_RESTART_CMD` | 依次尝试 pm2 / docker compose / systemd | 部署完成后在部署目录里执行的重启命令，例如 `pm2 restart yoho` 或 `docker compose up -d --build` |
| `MERGE_METHOD` | `squash` | PR 自动合并方式：`squash` / `merge` / `rebase` |

## 三、自动合并 PR 的前提

1. 分支保护里如果设置了 “Require status checks to pass”，请把 **CI / 测试** 这个 check 加为必需，这样 `pr-bot` 合并时不会被拦。
2. 如果开启了 “Require a pull request before merging” 的必需审查人数，自动合并会被拒绝——纯自动流程建议不要强制人工审查。
3. `pr-bot` 只对**与最新提交对应**的那次 CI 运行做决定；PR 推了新提交后，旧的运行结果自动作废。

## 四、部署行为说明

- push 到 `main` 后，`Deploy` 工作流先复用 CI 跑测试，测试挂了就不会部署。
- 代码通过 `tar | ssh tar -x` 管道直接解包到 `DEPLOY_PATH`，服务器上只需要系统自带的 `tar` 和 `ssh`，不需要 rsync。
- `.git`、`node_modules`、`__pycache__`、`.venv` 不会被推送。
- pr-bot 自动合并的 PR 同样会触发部署：合并成功后 pr-bot 会显式派发 Deploy 工作流（GITHUB_TOKEN 产生的 push 不会触发其他工作流，靠 push 事件会漏掉）。
- 服务器目录属主要保证部署用户可写；`/opt/yoho-oj` 默认需要 root 或 sudo 权限，可把 `DEPLOY_PATH` 改成该用户家目录下的路径。

## 五、本地提交这些文件

```bash
cd 你的本地仓库目录
# 把本文件夹里的 .github/ 和 scripts/ 复制进仓库后：
git add .github scripts CI-CD.md
git commit -m "ci: 添加 PR 自动测试合并与 main 自动部署工作流"
git push origin main
```