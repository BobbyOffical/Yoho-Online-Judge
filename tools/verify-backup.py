#!/usr/bin/env python3
"""Verify a Yoho backup archive without touching the live data directory.

Usage: python3 tools/verify-backup.py /opt/yoho-backups/yoho-YYYYMMDD-HHMMSS.tar.gz
"""
import os
import sqlite3
import sys
import tarfile
import tempfile


def main():
    if len(sys.argv) != 2:
        raise SystemExit("usage: verify-backup.py <backup.tar.gz>")
    archive_path = sys.argv[1]
    if not os.path.isfile(archive_path):
        raise SystemExit("backup not found: " + archive_path)
    with tempfile.TemporaryDirectory(prefix="yoho-restore-drill-") as tmp:
        with tarfile.open(archive_path, "r:gz") as archive:
            names = archive.getnames()
            for required in ("yoho.sqlite",):
                if required not in names:
                    raise SystemExit("missing member: " + required)
            base = os.path.abspath(tmp)
            for member in archive.getmembers():
                target = os.path.abspath(os.path.join(base, member.name))
                if target != base and not target.startswith(base + os.sep):
                    raise SystemExit("unsafe archive member: " + member.name)
                archive.extract(member, tmp)
        db_path = os.path.join(tmp, "yoho.sqlite")
        connection = sqlite3.connect(db_path)
        try:
            integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
            if integrity != "ok":
                raise SystemExit("SQLite integrity_check failed: " + str(integrity))
            counts = {}
            for table in ("users", "problems", "contests", "submissions", "settings"):
                counts[table] = connection.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
        finally:
            connection.close()
        has_packages = any(name == "packages" or name.startswith("packages/") for name in names)
        has_attachments = any(name == "attachments" or name.startswith("attachments/") for name in names)
        has_hydro = "hydro_yoho.archive.gz" in names
        print("archive:", archive_path)
        print("members:", len(names), "sqlite_integrity:", integrity)
        print("counts:", counts)
        print("has_packages:", has_packages, "has_attachments:", has_attachments, "has_hydro_dump:", has_hydro)
        if not has_packages:
            raise SystemExit("backup has no packages directory")


if __name__ == "__main__":
    main()
