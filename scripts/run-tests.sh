#!/usr/bin/env bash
# Yoho OJ CI 测试入口：自动识别项目栈并运行可用的检查。
# 任何一步失败都会使整个测试失败（PR 将不会被合并）。
set -euo pipefail

RAN=0

note() { echo "::notice::$1"; }

# ---------- Node.js ----------
if [ -f package.json ]; then
  echo ">> 检测到 Node.js 项目 (package.json)"
  RAN=1
  if [ -f package-lock.json ]; then
    npm ci --no-audit --no-fund
  elif [ -f pnpm-lock.yaml ]; then
    corepack enable && pnpm install --frozen-lockfile
  elif [ -f yarn.lock ]; then
    corepack enable && yarn install --frozen-lockfile
  else
    npm install --no-audit --no-fund
  fi
  # 有 test 脚本就跑，没有就跳过（--if-present 不会报错）
  npm test --if-present
  # lint / build 作为附加检查：失败只警告，不阻塞合并
  npm run lint --if-present || echo "::warning::npm run lint 失败（不阻塞合并）"
  npm run build --if-present || echo "::warning::npm run build 失败（不阻塞合并）"
fi

# ---------- Python ----------
if [ -f requirements.txt ] || [ -f pyproject.toml ] || [ -f setup.py ]; then
  echo ">> 检测到 Python 项目"
  RAN=1
  python -m pip install --upgrade pip
  if [ -f requirements.txt ]; then
    python -m pip install -r requirements.txt
  fi
  if [ -d tests ] || [ -d test ]; then
    python -m pip install pytest
    python -m pytest -q
  else
    # 没有测试目录时至少做全量语法编译检查
    note "未找到 tests/ 目录，改用 compileall 做语法检查"
    python -m compileall -q .
  fi
fi

# ---------- Go ----------
if [ -f go.mod ]; then
  echo ">> 检测到 Go 项目"
  RAN=1
  go vet ./...
  go test ./...
fi

# ---------- Rust ----------
if [ -f Cargo.toml ]; then
  echo ">> 检测到 Rust 项目"
  RAN=1
  cargo check --all-targets
  cargo test
fi

# ---------- 兜底 ----------
if [ "$RAN" -eq 0 ]; then
  echo ">> 未识别到 Node/Python/Go/Rust 项目"
  # 仓库里至少要有可执行的内容才视为“可跑”
  if find . -path ./.git -prune -o -type f -print | grep -q .; then
    note "未找到标准项目栈文件，无测试可运行，视为通过"
  else
    echo "::error::仓库为空，没有任何文件"
    exit 1
  fi
fi

echo ">> 测试完成"