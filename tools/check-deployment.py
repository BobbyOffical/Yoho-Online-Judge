#!/usr/bin/env python3
"""Server-side deployment smoke check for the self-hosted Yoho OJ stack."""
import glob
import json
import os
import subprocess
import sys
import urllib.request
import ssl

CHECKS = []


def record(name, ok, detail=""):
    CHECKS.append((name, bool(ok), detail))
    print(("PASS " if ok else "FAIL ") + name + (" — " + detail if detail else ""))


def get(url, timeout=8):
    with urllib.request.urlopen(url, timeout=timeout) as response:
        return response.status, response.read()


def main():
    for url, name in (
        ("http://127.0.0.1:3000/api/public/health", "Yoho Web health"),
        ("http://127.0.0.1:5051/health", "judge adapter health"),
        ("http://127.0.0.1:5050/version", "go-judge health"),
        ("http://127.0.0.1:8888/", "Hydro OJ home"),
    ):
        try:
            status, body = get(url)
            ok = status == 200
            if "health" in url:
                data = json.loads(body)
                ok = ok and data.get("ok") is True
                if name == "judge adapter health":
                    ok = ok and data.get("sandbox") is True
                if name == "Yoho Web health":
                    detail = str({k: data.get("features", {}).get(k) for k in ("ai", "judge", "hydro")})
                    record(name, ok, detail)
                    continue
            record(name, ok, str(status))
        except Exception as error:
            record(name, False, str(error))
    for path in ("/app.js", "/markdown.js", "/vendor/codemirror/codemirror.js"):
        try:
            status, _ = get("http://127.0.0.1:3000" + path)
            record("static " + path, status == 200, str(status))
        except Exception as error:
            record("static " + path, False, str(error))
    if os.path.isfile("/etc/yoho-tls/yoho.crt"):
        try:
            context = ssl._create_unverified_context()
            with urllib.request.urlopen("https://127.0.0.1/api/public/health", context=context, timeout=8) as response:
                body = json.loads(response.read())
                record("local HTTPS health (self-signed)", response.status == 200 and body.get("ok") is True, str(response.status))
        except Exception as error:
            record("local HTTPS health (self-signed)", False, str(error))
    try:
        data = json.loads(subprocess.check_output(["pm2", "jlist"], text=True))
        online = {item["name"]: item.get("pm2_env", {}).get("status") for item in data}
        for name in ("yoho-web", "yoho-judge", "yoho-sandbox", "hydrooj-yoho"):
            record("pm2 " + name, online.get(name) == "online", str(online.get(name)))
        if os.path.isfile("/etc/yoho-tls/yoho.crt"):
            record("pm2 yoho-https", online.get("yoho-https") == "online", str(online.get("yoho-https")))
    except Exception as error:
        record("pm2 process list", False, str(error))
    try:
        active = subprocess.check_output(["systemctl", "is-active", "yoho-backup.timer"], text=True).strip()
        record("yoho-backup.timer", active == "active", active)
    except Exception as error:
        record("yoho-backup.timer", False, str(error))
    backups = sorted(glob.glob("/opt/yoho-backups/yoho-*.tar.gz"))
    record("backup archive exists", bool(backups), backups[-1] if backups else "none")
    if backups:
        verify = os.path.join("/opt/yoho-oj/tools/verify-backup.py")
        if os.path.isfile(verify):
            result = subprocess.run([sys.executable, verify, backups[-1]], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            record("backup integrity drill", result.returncode == 0, backups[-1])
        else:
            record("backup integrity drill", False, "tools/verify-backup.py missing")
    record("hydroac-client installed", os.path.isfile("/opt/hydro-yoho/addons/hydroac-client/index.js"))
    failed = [name for name, ok, _ in CHECKS if not ok]
    print("SUMMARY:", len(CHECKS) - len(failed), "passed,", len(failed), "failed")
    if failed:
        print("FAILED:", ", ".join(failed))
        raise SystemExit(1)


if __name__ == "__main__":
    main()
