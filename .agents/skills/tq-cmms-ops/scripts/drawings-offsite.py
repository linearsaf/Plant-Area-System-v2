#!/usr/bin/env python3
"""Salin file Drawing Database dari Cloudflare R2 ke OneDrive (tq-cmms-drawings-offsite.service, root).

R2 tidak punya versioning, jadi ini satu-satunya salinan file di luar Cloudflare. `rclone copy`
(bukan sync) tidak pernah menghapus di tujuan; `--immutable` gagal keras bila file dengan nama sama
berubah, padahal key storage tidak pernah ditimpa aplikasi. Tanpa enkripsi (keputusan pemilik).
Menulis status ke $TQ_STATE_DIR/drawings-offsite.json untuk health-check. Tidak mencatat keluaran
mentah rclone (bisa memuat detail akun); hanya klasifikasi aman.

Butuh remote rclone `r2:` dengan token R2 Object Read only khusus bucket drawing, dan remote
`onedrive:` milik job offsite yang sudah ada. Override: TQ_ROOT, TQ_STATE_DIR, TQ_R2_REMOTE,
TQ_DRAWINGS_OFFSITE_DEST.
"""
import datetime as dt
import json
import os
import pathlib
import subprocess
import sys

ROOT = pathlib.Path(os.environ.get("TQ_ROOT", "/opt/tq-cmms"))
STATE = pathlib.Path(os.environ.get("TQ_STATE_DIR", "/var/lib/tq-cmms")) / "drawings-offsite.json"
R2_REMOTE = os.environ.get("TQ_R2_REMOTE", "r2")
DEST = os.environ.get("TQ_DRAWINGS_OFFSITE_DEST", "onedrive:backup-vps/drawings-files")


def env_value(key):
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith(key + "="):
            return line.split("=", 1)[1].strip().strip("\"'")
    return ""


def now():
    return dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds")


def save(state):
    STATE.parent.mkdir(parents=True, exist_ok=True)
    tmp = STATE.with_suffix(".tmp")
    tmp.write_text(json.dumps(state) + "\n")
    tmp.replace(STATE)


def rclone(*args, timeout):
    p = subprocess.run(["rclone", *args], capture_output=True, text=True, timeout=timeout)
    if p.returncode:
        msg = p.stderr.lower()
        kind = (
            "AUTH"
            if any(x in msg for x in ("invalid_grant", "token expired", "unauthorized", "accessdenied", "forbidden"))
            else "IMMUTABLE_CHANGED" if "immutable" in msg else "COMMAND_FAILED"
        )
        raise RuntimeError(f"rclone {args[0]} gagal ({kind}, exit {p.returncode})")
    return p.stdout


def size(remote):
    info = json.loads(rclone("size", remote, "--json", timeout=600))
    return info["count"], info["bytes"]


def main():
    started = now()
    driver = env_value("DRAWINGS_STORAGE_DRIVER") or "fs"
    if driver != "s3":
        save({"status": "SKIPPED_FS", "completedAt": now(), "reason": "driver fs diarsipkan sidecar backup"})
        print(json.dumps({"event": "drawings_offsite.skipped", "driver": driver}))
        return 0
    try:
        bucket = env_value("DRAWINGS_S3_BUCKET")
        if not bucket:
            raise RuntimeError("DRAWINGS_S3_BUCKET kosong di .env")
        source = f"{R2_REMOTE}:{bucket}/files"
        # --size-only: R2 (MD5) dan OneDrive (QuickXorHash) tidak berbagi hash; ukuran + nama cukup
        # karena objek tidak pernah berubah. Salinan pertama (~400 MB) memakan waktu paling lama.
        rclone("copy", source, DEST, "--immutable", "--size-only", "--retries", "3",
               "--low-level-retries", "5", "--contimeout", "15s", "--timeout", "120s", timeout=7000)
        src_count, src_bytes = size(source)
        dst_count, dst_bytes = size(DEST)
        if dst_count < src_count or dst_bytes < src_bytes:
            raise RuntimeError(f"OneDrive kurang dari R2: {dst_count}/{src_count} objek")
        state = {"status": "OK", "startedAt": started, "completedAt": now(), "dest": DEST,
                 "sourceObjects": src_count, "sourceBytes": src_bytes,
                 "destObjects": dst_count, "destBytes": dst_bytes}
        save(state)
        print(json.dumps({"event": "drawings_offsite.ok", **state}))
        return 0
    except Exception as e:  # status gagal wajib tercatat agar health-check dan alert melihatnya
        save({"status": "FAILED", "startedAt": started, "completedAt": now(), "safeFailure": str(e)[:300]})
        print(json.dumps({"event": "drawings_offsite.failed", "safeFailure": str(e)[:300]}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
