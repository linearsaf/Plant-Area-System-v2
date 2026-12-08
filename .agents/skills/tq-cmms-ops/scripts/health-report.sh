#!/usr/bin/env bash
# Write a deterministic Indonesian summary for the operations log and Telegram.
set -euo pipefail
root="${TQ_ROOT:-/opt/tq-cmms}"
state="${TQ_STATE_DIR:-/var/lib/tq-cmms}"
log_dir="$root/.deploy/ops-log"
umask 077
mkdir -p "$log_dir"
section=$(mktemp "$log_dir/.health-latest.XXXXXX")
trap 'rm -f -- "$section"' EXIT
month=$(python3 - "$state/health/latest.json" "$section" <<'PY'
import json
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

snapshot, section = map(Path, sys.argv[1:])
r = json.loads(snapshot.read_text())
stamp = datetime.fromisoformat(r["generated_at"]).astimezone(timezone(timedelta(hours=7)))
release = r["release"]
driver = release["storage_driver"]
backup, offsite = r["backup"], r["offsite"]
backup_db = backup.get("database") or {}
drawing = offsite.get("drawings_files") or {}
certs = r["certificates"]
http = r["backend_http"]

def number(value):
    return f"{value:,}".replace(",", ".") if value is not None else "—"

def hours(value):
    return f"{value:.1f}".replace(".", ",") + " jam" if value is not None else "—"

def days(cert):
    value = (certs.get(cert) or {}).get("days_left")
    return f"{value:.1f}".replace(".", ",") + " hari" if value is not None else "—"

lines = [f"{r['status']} · {stamp:%d-%m-%Y %H:%M} WIB",
         f"Rilis {release['release_tag'] or '—'} · Maintenance {'aktif' if release['maintenance_on'] else 'nonaktif'}"]

for field, label in (("issues", "Masalah"), ("warnings", "Peringatan")):
    if r[field]:
        lines.extend(["", label])
        lines.extend(f"• {item}" for item in r[field])

lines.extend(["", "Backup & penyimpanan"])
db_local = f"VPS {hours(backup_db['age_hours'])} lalu" if backup_db else "VPS belum tersedia"
db_offsite_age = offsite.get("database_age_hours")
db_offsite = f"OneDrive terverifikasi {hours(db_offsite_age)} lalu" if db_offsite_age is not None else "OneDrive belum terverifikasi"
lines.append(f"• Database · {db_local} · {db_offsite}")
if drawing.get("mode") == "fs":
    lines.append(f"• Drawing · Filesystem VPS · {number(drawing.get('sourceObjects'))} file")
    for key, label in (("r2", "Cloudflare R2"), ("onedrive", "OneDrive")):
        target = drawing["destinations"][key]
        state = "OK" if target["status"] == "OK" else "belum terverifikasi"
        age = target["age_hours"]
        if state == "OK":
            if age is None:
                state = "waktu verifikasi tidak tersedia"
            elif age > 26:
                state = "melewati batas 26 jam"
        age_text = f" · {hours(age)} lalu" if age is not None else ""
        lines.append(f"  ↳ {label} · {state}{age_text}")
elif driver == "s3":
    status = drawing.get("status") or "belum tersedia"
    age = drawing.get("age_hours")
    age_text = f" · {hours(age)} lalu" if age is not None else ""
    lines.append(f"• Drawing · Cloudflare R2 → OneDrive · {status}{age_text}")
else:
    archive = backup.get("drawings_files")
    status = f"{hours(archive['age_hours'])} lalu" if archive else "belum tersedia"
    lines.append(f"• Drawing · Arsip lokal · {status}")

running = [s for s in r["services"] if s["state"] == "running"]
healthy = sum(s["health"] == "healthy" for s in running)
flagged = r["listeners_flagged"]
ports = f"{len(flagged)} temuan port" if flagged is not None else "port belum diperiksa"
disk = r["disk_used_pct"].get("/")
disk_text = f"{disk}%" if disk is not None else "—"
ram = r["memory_mib"].get("MemAvailable")
ram_text = f"{number(ram)} MiB tersedia" if ram is not None else "—"
lines.extend(["", "Layanan & VPS",
              f"• {len(running)} layanan berjalan · {healthy} lulus health check · {ports}",
              f"• HTTP · Gateway {http.get('/gateway-health') or '—'} · Login {http.get('/auth/login') or '—'}",
              f"• Disk {disk_text} · RAM {ram_text}",
              f"• Sertifikat · Publik {days('public')} · Backend {days('backend')}"])
section.write_text("\n".join(lines) + "\n")
print(stamp.strftime("%Y-%m"))
PY
)
mv "$section" "$log_dir/health-latest.md"
{ echo; cat "$log_dir/health-latest.md"; } >> "$log_dir/health-$month.md"
