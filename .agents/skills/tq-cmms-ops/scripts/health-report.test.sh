#!/usr/bin/env bash
# Render synthetic snapshots without production files, services, or Telegram.
set -euo pipefail
script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/health-report.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export TQ_ROOT="$tmp/root" TQ_STATE_DIR="$tmp/state"
mkdir -p "$TQ_STATE_DIR/health"
python3 - "$script" <<'PY'
import json
import os
from pathlib import Path
import subprocess
import sys

latest = Path(os.environ["TQ_STATE_DIR"]) / "health/latest.json"
log = Path(os.environ["TQ_ROOT"]) / ".deploy/ops-log"
healthy = {"status": "OK", "age_hours": 5.0}
snapshot = {
    "generated_at": "2026-12-31T20:00:00+00:00",
    "status": "OK", "issues": [], "warnings": [],
    "release": {"storage_driver": "fs", "release_tag": "test", "maintenance_on": False},
    "backup": {"database": {"age_hours": 6.0}},
    "offsite": {
        "database_age_hours": 5.6,
        "drawings_files": {"mode": "fs", "sourceObjects": 1452,
                           "destinations": {"r2": healthy, "onedrive": dict(healthy)}},
    },
    "certificates": {"public": {"days_left": 45.7}, "backend": {"days_left": 320.7}},
    "services": [{"service": "plant-worker", "state": "running", "health": "healthy"}],
    "backend_http": {"/gateway-health": "204", "/auth/login": "200"},
    "listeners_flagged": [], "disk_used_pct": {"/": 34}, "memory_mib": {"MemAvailable": 6621},
}

def render():
    latest.write_text(json.dumps(snapshot))
    subprocess.run(["bash", sys.argv[1]], check=True)
    return (log / "health-latest.md").read_text()

summary = render()
assert summary.startswith("OK · 01-01-2027 03:00 WIB")
assert (log / "health-2027-01.md").read_text().strip() == summary.strip()
assert "Filesystem VPS · 1.452 file" in summary
assert "Cloudflare R2 · OK · 5,0 jam lalu" in summary
assert "OneDrive · OK · 5,0 jam lalu" in summary
assert "Gateway 204 · Login 200" in summary
assert "Masalah" not in summary and "Peringatan" not in summary

snapshot.update(status="CRIT", issues=["replikasi Drawing gagal"], warnings=["disk / 81%"])
snapshot["offsite"]["drawings_files"]["destinations"]["onedrive"] = {"status": "PENDING", "age_hours": None}
summary = render()
assert summary.startswith("CRIT ·")
assert summary.index("Masalah") < summary.index("Peringatan") < summary.index("Backup & penyimpanan")
assert "OneDrive · belum terverifikasi" in summary

snapshot.update(status="WARN", issues=[], warnings=["retensi belum berjalan"])
snapshot["release"]["storage_driver"] = "s3"
snapshot["offsite"]["drawings_files"] = {"status": "OK", "age_hours": 5.0}
summary = render()
assert summary.startswith("WARN ·")
assert "Peringatan\n• retensi belum berjalan" in summary and "Masalah" not in summary
assert "Cloudflare R2 → OneDrive · OK · 5,0 jam lalu" in summary

snapshot["release"]["storage_driver"] = "fs"
snapshot["offsite"].pop("drawings_files")
snapshot["backup"]["drawings_files"] = {"age_hours": 4.2}
summary = render()
assert "Drawing · Arsip lokal · 4,2 jam lalu" in summary
print("health-report.test OK")
PY
