#!/usr/bin/env python3
"""Create a consistent Yoho data snapshot (SQLite + packages/attachments/CSP) and optional Hydro dump.

Usage: python3 tools/backup-data.py
Environment: YOHO_DATA (default /opt/yoho-oj/data), YOHO_BACKUP_DIR
(default /opt/yoho-backups), YOHO_BACKUP_KEEP (default 14).
"""
import glob
import os
import shutil
import sqlite3
import subprocess
import tarfile
import tempfile
import time


def main():
    data_dir = os.environ.get("YOHO_DATA", "/opt/yoho-oj/data")
    backup_dir = os.environ.get("YOHO_BACKUP_DIR", "/opt/yoho-backups")
    keep = max(1, int(os.environ.get("YOHO_BACKUP_KEEP", "14")))
    db_path = os.path.join(data_dir, "yoho.sqlite")
    if not os.path.isfile(db_path):
        raise SystemExit("Yoho database not found: " + db_path)
    os.makedirs(backup_dir, mode=0o700, exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    output = os.path.join(backup_dir, "yoho-%s.tar.gz" % stamp)
    with tempfile.TemporaryDirectory(prefix="yoho-backup-") as tmp:
        snapshot = os.path.join(tmp, "yoho.sqlite")
        source = sqlite3.connect("file:" + db_path + "?mode=ro", uri=True)
        target = sqlite3.connect(snapshot)
        try:
            source.backup(target)
        finally:
            target.close()
            source.close()
        members = [("yoho.sqlite", snapshot)]
        hydro_dump = None
        mongodump = shutil.which("mongodump")
        if mongodump:
            hydro_dump = os.path.join(tmp, "hydro_yoho.archive.gz")
            result = subprocess.run(
                [mongodump, "--quiet", "--uri", "mongodb://127.0.0.1:27017",
                 "--db", "hydro_yoho", "--archive=" + hydro_dump, "--gzip"],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            )
            if result.returncode == 0 and os.path.getsize(hydro_dump) > 0:
                members.append(("hydro_yoho.archive.gz", hydro_dump))
            else:
                print("warning: mongodump failed:", (result.stderr or result.stdout)[-300:])
        with tarfile.open(output, "w:gz") as archive:
            for name, path in members:
                archive.add(path, arcname=name)
            for directory in ("packages", "attachments", "csp", "drafts"):
                path = os.path.join(data_dir, directory)
                if os.path.isdir(path):
                    archive.add(path, arcname=directory)
    os.chmod(output, 0o600)
    with tarfile.open(output, "r:gz") as archive:
        names = archive.getnames()
        if "yoho.sqlite" not in names:
            raise SystemExit("backup verification failed: yoho.sqlite missing")
    for old in sorted(glob.glob(os.path.join(backup_dir, "yoho-*.tar.gz")))[:-keep]:
        if old != output:
            os.remove(old)
    print("backup created:", output, "bytes:", os.path.getsize(output), "members:", len(names))


if __name__ == "__main__":
    main()
