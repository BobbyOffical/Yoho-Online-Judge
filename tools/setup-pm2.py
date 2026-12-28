#!/usr/bin/env python3
"""Migrate Yoho's manually started Linux services to supervised PM2 processes.

Run on the Linux server as root after reviewing paths:
    python3 tools/setup-pm2.py

This stops only the three Yoho service processes (not Hydro or MongoDB), then
starts them from tools/ecosystem.config.cjs and enables PM2 boot persistence.
"""
import os
import signal
import subprocess
import time
import urllib.request

REPO = os.environ.get("YOHO_REPO_DIR", "/opt/yoho-oj")
JUDGE = os.environ.get("YOHO_JUDGE_DIR", "/opt/yoho-judge")
MARKERS = (REPO + "/src/server.js", REPO + "/src/judge-service.js", JUDGE + "/bin/go-judge")


def pids_for(marker):
    out = subprocess.check_output(["ps", "-eo", "pid,args"], text=True)
    result = []
    for line in out.splitlines():
        fields = line.strip().split(None, 1)
        if len(fields) != 2:
            continue
        if marker in fields[1] and "python3" not in fields[1] and "bash" not in fields[1]:
            try:
                result.append(int(fields[0]))
            except ValueError:
                pass
    return result


def stop_manual():
    for marker in MARKERS:
        for pid in pids_for(marker):
            try:
                os.kill(pid, signal.SIGTERM)
                print("stopped", pid, marker)
            except ProcessLookupError:
                pass
    time.sleep(2)
    for marker in MARKERS:
        for pid in pids_for(marker):
            try:
                os.kill(pid, signal.SIGKILL)
                print("killed", pid, marker)
            except ProcessLookupError:
                pass


def pm2(*args):
    subprocess.run(["pm2", *args], check=True)


def main():
    stop_manual()
    for name in ("yoho-web", "yoho-judge", "yoho-sandbox"):
        subprocess.run(["pm2", "delete", name], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    env = dict(os.environ, YOHO_REPO_DIR=REPO, YOHO_JUDGE_DIR=JUDGE)
    subprocess.run(["pm2", "start", REPO + "/tools/ecosystem.config.cjs"], check=True, env=env)
    time.sleep(5)
    pm2("save")
    subprocess.run(["pm2", "startup", "systemd", "-u", "root", "--hp", "/root"], check=False)
    for url in (
        "http://127.0.0.1:5050/version",
        "http://127.0.0.1:5051/health",
        "http://127.0.0.1:3000/api/public/health",
    ):
        with urllib.request.urlopen(url, timeout=8) as response:
            print(url, response.status, response.read(200).decode("utf-8", "replace"))


if __name__ == "__main__":
    main()
