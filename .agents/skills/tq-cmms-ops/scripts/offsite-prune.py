#!/usr/bin/env python3
"""Retensi 90 hari untuk batch backup terenkripsi di OneDrive (tq-cmms-offsite-prune.service, root).

offsite-run.py membuat satu folder `tq-cmms-<UTC stamp>` per batch dan tidak pernah menghapus remote.
Script ini hanya menghapus folder bernama persis seperti itu yang lebih tua dari RETENTION_DAYS,
berdasarkan stamp di nama (bukan modtime), dan selalu menyisakan KEEP_MIN batch terbaru, sehingga
offsite yang macet lama tidak berujung pada OneDrive kosong. Folder lain (termasuk drawings-files/)
tidak pernah tersentuh.

  offsite-prune.py             jalankan
  offsite-prune.py --dry-run   hanya tampilkan folder yang akan dihapus
  offsite-prune.py --self-test uji logika pemilihan
Override: TQ_STATE_DIR, TQ_OFFSITE_REMOTE (bawaan onedrive:backup-vps).
"""
import datetime as dt
import json
import os
import pathlib
import re
import subprocess
import sys

REMOTE = os.environ.get("TQ_OFFSITE_REMOTE", "onedrive:backup-vps")
STATE = pathlib.Path(os.environ.get("TQ_STATE_DIR", "/var/lib/tq-cmms")) / "offsite-prune.json"
RETENTION_DAYS = 90
KEEP_MIN = 7
BATCH = re.compile(r"^tq-cmms-(\d{8}T\d{6})\d*Z/?$")


def select(names, now, retention_days=RETENTION_DAYS, keep_min=KEEP_MIN):
    """Folder batch yang boleh dihapus: di luar KEEP_MIN terbaru dan lebih tua dari retensi."""
    batches = []
    for name in names:
        m = BATCH.match(name)
        if m:
            at = dt.datetime.strptime(m.group(1), "%Y%m%dT%H%M%S").replace(tzinfo=dt.timezone.utc)
            batches.append((at, name.rstrip("/")))
    batches.sort(reverse=True)
    cutoff = now - dt.timedelta(days=retention_days)
    return [name for at, name in batches[keep_min:] if at < cutoff]


def self_test():
    now = dt.datetime(2026, 12, 5, tzinfo=dt.timezone.utc)
    old = [f"tq-cmms-2026{m:02d}01T000000123456Z/" for m in range(1, 9)]  # Jan..Agu: > 90 hari
    fresh = [f"tq-cmms-202612{d:02d}T010000Z/" for d in range(1, 5)]
    other = ["drawings-files/", "tq-cmms-config/", "notes.txt", "tq-cmms-2025XX01T000000Z/"]
    got = select(old + fresh + other, now)
    # 4 fresh + 3 tertua-baru dari old tersimpan (KEEP_MIN=7); sisa old dihapus.
    assert got == [n.rstrip("/") for n in old[:5]][::-1], got
    assert not any(n.startswith(("drawings-files", "tq-cmms-config")) for n in got)
    # Offsite macet: semua batch tua, tetap sisakan 7 terbaru.
    assert select(old, now) == ["tq-cmms-20260101T000000123456Z"], select(old, now)
    assert select(fresh, now) == []
    print("self-test OK")


def rclone(*args):
    p = subprocess.run(["rclone", *args, "--retries", "2", "--contimeout", "15s", "--timeout", "60s"],
                       capture_output=True, text=True, timeout=600)
    if p.returncode:
        raise RuntimeError(f"rclone {args[0]} gagal (exit {p.returncode})")
    return p.stdout


def save(state):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state) + "\n")
    tmp.replace(STATE)


def main(dry_run):
    now = dt.datetime.now(dt.timezone.utc)
    try:
        doomed = select(rclone("lsf", REMOTE, "--dirs-only").splitlines(), now)
        for name in doomed:
            print(json.dumps({"event": "offsite_prune.delete", "folder": name, "dryRun": dry_run}))
            if not dry_run:
                rclone("purge", f"{REMOTE}/{name}")
        if not dry_run:
            save({"status": "OK", "completedAt": now.isoformat(timespec="seconds"), "deleted": doomed})
        return 0
    except Exception as e:
        if not dry_run:
            save({"status": "FAILED", "completedAt": now.isoformat(timespec="seconds"), "safeFailure": str(e)[:300]})
        print(json.dumps({"event": "offsite_prune.failed", "safeFailure": str(e)[:300]}))
        return 1


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        self_test()
        sys.exit(0)
    sys.exit(main("--dry-run" in sys.argv))
