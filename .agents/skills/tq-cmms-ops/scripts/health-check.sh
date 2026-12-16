#!/usr/bin/env bash
# Snapshot kesehatan tq-cmms, READ-ONLY. Keluaran: satu objek JSON di stdout.
# Tidak membaca rahasia (.env hanya di-grep untuk RELEASE_TAG/DRAWINGS_STORAGE_DRIVER).
# Jalankan sebagai root (systemd) atau: sudo TQ_DOCKER=docker bash scripts/health-check.sh
# Override hanya untuk uji di luar VPS: TQ_ROOT, TQ_PROJECT, TQ_DOCKER, TQ_HOST, TQ_HTTPS_PORT,
# TQ_BACKEND_CERT, TQ_PUBLIC_CERT, TQ_STATE_DIR. Uji regresi: health-check.test.py.
set -euo pipefail

ROOT="${TQ_ROOT:-/opt/tq-cmms}"
PROJECT="${TQ_PROJECT:-tq-cmms}"
HOST="${TQ_HOST:-tq-cmms.com}"
HTTPS_PORT="${TQ_HTTPS_PORT:-18443}"
BACKEND_CERT="${TQ_BACKEND_CERT:-$ROOT/infra/certs/tls.crt}"
PUBLIC_CERT="${TQ_PUBLIC_CERT:-/etc/letsencrypt/live/$HOST/fullchain.pem}"
STATE_DIR="${TQ_STATE_DIR:-/var/lib/tq-cmms}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=dc.sh
. "$SCRIPT_DIR/dc.sh"
read -r -a DOCKER <<<"${TQ_DOCKER:-sudo docker}"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# Setiap probe menulis ke $work; kegagalan probe dicatat, bukan menghentikan snapshot.
probe() { local name="$1"; shift; "$@" >"$work/$name" 2>"$work/$name.err" || echo "$?" >"$work/$name.rc"; }

env_key() { grep -E "^$1=" "$ROOT/.env" 2>/dev/null | head -1 | cut -d= -f2- | tr -d "\"'" || true; }

probe git_sha git -c safe.directory="$ROOT" -C "$ROOT" rev-parse HEAD
probe git_status git -c safe.directory="$ROOT" -C "$ROOT" status --porcelain
env_key RELEASE_TAG >"$work/release_tag"
env_key DRAWINGS_STORAGE_DRIVER >"$work/storage_driver"
probe compose_ps dc ps -a --orphans=false --format json
# Metadata semua container berlabel project ini (termasuk yang tidak ada di file Compose):
# restart/OOM dan port yang dipublikasikan. Listener host/project lain di luar cakupan.
probe project_ids "${DOCKER[@]}" ps -aq --no-trunc --filter "label=com.docker.compose.project=$PROJECT"
if [ -s "$work/project_ids" ]; then
  # shellcheck disable=SC2046
  probe inspect "${DOCKER[@]}" inspect $(cat "$work/project_ids")
fi
probe df df -P / /var/lib/docker "$ROOT"
probe dfi df -Pi / /var/lib/docker "$ROOT"
probe meminfo grep -E '^(MemAvailable|MemTotal|SwapFree):' /proc/meminfo
probe backup_db sh -c "ls -1t '$ROOT'/backups/plant-pg-*.tar 2>/dev/null | head -1 | xargs -r stat -c '%Y %s %n'"
# Status offsite (offsite-run.py di .deploy) dan job skill ini; hanya field status/waktu yang dipakai.
probe offsite_last cat "$ROOT/.deploy/offsite-last-attempt.json"
probe offsite_active sh -c "cat \"\$(cat '$ROOT/.deploy/active-offsite-path')/state.json\""
probe drawings_offsite cat "$STATE_DIR/drawings-offsite.json"
probe offsite_prune cat "$STATE_DIR/offsite-prune.json"
probe cert_backend openssl x509 -noout -enddate -in "$BACKEND_CERT"
probe cert_public openssl x509 -noout -enddate -in "$PUBLIC_CERT"
for path in gateway-health auth/login; do
  probe "http_${path//\//_}" curl --cacert "$BACKEND_CERT" --resolve "$HOST:$HTTPS_PORT:127.0.0.1" \
    -sS -o /dev/null -m 10 -w '%{http_code}' "https://$HOST:$HTTPS_PORT/$path"
done
[ -e "$STATE_DIR/maintenance" ] && echo true >"$work/maintenance" || echo false >"$work/maintenance"

python3 - "$work" "$PROJECT" <<'PY'
import json, os, re, socket, sys, tarfile, time
from datetime import datetime, timezone

work, project = sys.argv[1], sys.argv[2]
def read(name):
    try:
        return open(os.path.join(work, name)).read().strip()
    except FileNotFoundError:
        return ""
def failed(name):
    return os.path.exists(os.path.join(work, name + ".rc"))
def err(name):
    return read(name + ".err")[:200]

now = time.time()
issues, warnings = [], []
report = {"generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
          "host": socket.gethostname()}

# Git / release
dirty = [l for l in read("git_status").splitlines() if l.strip()]
report["release"] = {"git_sha": read("git_sha") or None, "release_tag": read("release_tag") or None,
                     "dirty_files": len(dirty), "storage_driver": read("storage_driver") or "fs",
                     "maintenance_on": read("maintenance") == "true"}
if dirty:
    warnings.append(f"working tree VPS punya {len(dirty)} perubahan lokal; review sebelum update")
if report["release"]["maintenance_on"]:
    warnings.append("penanda maintenance aktif; domain memberi 503")

# Metadata Docker project (docker ps --filter label + docker inspect); gagal baca tidak pernah lulus.
containers = None
if failed("project_ids"):
    issues.append("metadata Docker tidak terbaca: docker ps gagal: " + (err("project_ids") or "tanpa keluaran"))
elif not read("project_ids"):
    issues.append(f"metadata Docker: tidak ada container berlabel com.docker.compose.project={project}")
elif failed("inspect"):
    issues.append("metadata Docker tidak terbaca: docker inspect gagal: " + (err("inspect") or "tanpa keluaran"))
else:
    try:
        containers = json.loads(read("inspect"))
        assert isinstance(containers, list) and containers
    except (ValueError, AssertionError):
        containers = None
        issues.append("metadata Docker tidak terbaca: keluaran docker inspect bukan daftar JSON")

# Services
services = []
raw = read("compose_ps")
if failed("compose_ps") or not raw:
    issues.append("dc ps gagal: " + (err("compose_ps") or "tanpa keluaran"))
else:
    rows = json.loads(raw) if raw.startswith("[") else [json.loads(l) for l in raw.splitlines() if l.strip()]
    restarts = {c.get("Name", "").lstrip("/"): (c.get("RestartCount"), (c.get("State") or {}).get("OOMKilled"))
                for c in containers or []}
    jobs = {"migrate", "bootstrap", "drawings-ops", "search-ops", "restore"}
    for r in rows:
        name, svc = r.get("Name", ""), r.get("Service", "")
        state, health = r.get("State", ""), r.get("Health", "")
        rc, oom = restarts.get(name, (None, None))
        services.append({"service": svc, "state": state, "health": health or None,
                         "exit_code": r.get("ExitCode"), "restarts": rc, "oom_killed": oom})
        if svc in jobs:
            if svc == "migrate" and state == "exited" and r.get("ExitCode") not in (0, None):
                issues.append(f"job migrate terakhir keluar dengan kode {r.get('ExitCode')}")
            continue
        if state != "running":
            issues.append(f"{svc} tidak running ({state})")
        elif health and health != "healthy":
            issues.append(f"{svc} {health}")
        if oom:
            issues.append(f"{svc} pernah OOMKilled")
        if rc and rc > 3:
            warnings.append(f"{svc} restart {rc}x")
    expected = {"postgres", "auth", "portal", "bag-filter", "consumables", "drawings", "compressed-air", "drawings-renderer", "plant-worker", "meilisearch", "nginx", "backup"}
    missing = expected - {s["service"] for s in services}
    if missing:
        issues.append("container tidak ada: " + ", ".join(sorted(missing)))
report["services"] = services

# Disk / inode / memory
def parse_df(name, label):
    out = {}
    for line in read(name).splitlines()[1:]:
        cols = line.split()
        # Mount = kolom terakhir, persen = kolom sebelumnya (tahan nama device berspasi).
        if len(cols) >= 6:
            pct = cols[-2].rstrip("%")
            out[cols[-1]] = int(pct) if pct.isdigit() else None
    for mount, pct in out.items():
        if pct is not None and pct >= 90:
            issues.append(f"{label} {mount} {pct}%")
        elif pct is not None and pct >= 80:
            warnings.append(f"{label} {mount} {pct}%")
    return out
report["disk_used_pct"] = parse_df("df", "disk")
report["inode_used_pct"] = parse_df("dfi", "inode")
mem = {k: int(v) // 1024 for k, v in re.findall(r"^(\w+):\s+(\d+) kB", read("meminfo"), re.M)}
report["memory_mib"] = mem
if mem.get("MemAvailable", 10**9) < 768:
    issues.append(f"MemAvailable {mem.get('MemAvailable')} MiB < 768")
elif mem.get("MemAvailable", 10**9) < 1536:
    warnings.append(f"MemAvailable {mem.get('MemAvailable')} MiB")

# Backups
def backup(name, label, required):
    line = read(name)
    if not line:
        (issues if required else warnings).append(f"tidak ada backup {label}")
        return None
    mtime, size, path = line.split(" ", 2)
    age_h = round((now - int(mtime)) / 3600, 1)
    if age_h > 26:
        (issues if required else warnings).append(f"backup {label} terbaru berumur {age_h} jam (> 26)")
    return {"file": os.path.basename(path), "age_hours": age_h, "size_bytes": int(size)}
report["backup"] = {"database": backup("backup_db", "database", True)}
driver = report["release"]["storage_driver"]
# An fs deployment can use verified replicas in place of a local Drawing archive.
backup_container = next((c for c in containers or []
                         if ((c.get("Config") or {}).get("Labels") or {}).get("com.docker.compose.service") == "backup"), {})
backup_env = (backup_container.get("Config") or {}).get("Env") or []
replicated_fs = driver == "fs" and "DRAWINGS_STORAGE_DRIVER=s3" in backup_env
if driver == "fs" and not replicated_fs:
    database_backup = report["backup"]["database"]
    report["backup"]["drawings_files"] = None
    if database_backup:
        _, _, path = read("backup_db").split(" ", 2)
        try:
            with tarfile.open(path, "r:") as archive:
                files = archive.getmember("drawings-files.tar.gz")
                if not files.isfile() or files.size == 0:
                    raise ValueError()
            report["backup"]["drawings_files"] = {**database_backup, "size_bytes": files.size}
        except (OSError, tarfile.TarError, KeyError, ValueError):
            issues.append("paket backup PostgreSQL tidak memuat arsip drawings-files yang valid")

def status_file(name):
    try:
        content = read(name)
        value = json.loads(content) if content else None
        return value if isinstance(value, dict) else None
    except ValueError:
        return None
def age_hours(value, *, rounded=True):
    try:
        hours = (now - datetime.fromisoformat(value).timestamp()) / 3600
        return round(hours, 1) if rounded else hours
    except (TypeError, ValueError):
        return None

def verified_postgres_backup(state):
    objects = state.get("objects")
    evidence = state.get("transferEvidence")
    if not isinstance(objects, list) or not isinstance(evidence, list):
        return None
    for obj in objects:
        if not isinstance(obj, dict):
            continue
        plaintext = obj.get("plaintextPath")
        if not isinstance(plaintext, str):
            continue
        bundle = os.path.basename(plaintext)
        if not re.fullmatch(r"plant-pg-[0-9]{8}T[0-9]{6}Z\.tar", bundle):
            continue
        cipher = obj.get("ciphertextPath")
        remote = obj.get("remotePath")
        name = bundle + ".age"
        if not isinstance(cipher, str) or os.path.basename(cipher) != name:
            continue
        if not isinstance(remote, str) or os.path.basename(remote) != name:
            continue
        for proof in evidence:
            if not isinstance(proof, dict) or proof.get("result") != "MATCH":
                continue
            if proof.get("remoteName") != name or proof.get("remotePath") != remote:
                continue
            sha256 = proof.get("sha256BeforeUpload")
            size = str(proof.get("remoteSize"))
            if (isinstance(sha256, str) and re.fullmatch(r"[a-fA-F0-9]{64}", sha256)
                    and sha256 == proof.get("sha256ActualDownload")
                    and re.fullmatch(r"[1-9][0-9]*", size) and size == str(proof.get("downloadBytes"))):
                return bundle
    return None

# Offsite OneDrive: dump DB terenkripsi (offsite-run.py), file drawing R2 (drawings-offsite.py), retensi.
active, last = status_file("offsite_active"), status_file("offsite_last")
offsite_file = verified_postgres_backup(active or {})
offsite_age = age_hours(active.get("completedAt"), rounded=False) if offsite_file else None
report["offsite"] = {"database_file": offsite_file,
                     "database_age_hours": round(offsite_age, 1) if offsite_age is not None else None,
                     "last_attempt": (last or {}).get("status")}
if not offsite_file or offsite_age is None:
    issues.append("bukti readback offsite PostgreSQL di OneDrive belum lengkap")
elif offsite_age > 26:
    issues.append(f"offsite DB OneDrive terakhir terverifikasi {offsite_age:.2f} jam lalu (> 26)")
if (last or {}).get("status") == "FAILED":
    issues.append("percobaan offsite DB terakhir gagal: " + str(last.get("safeFailure", ""))[:120])
if replicated_fs:
    files = status_file("drawings_offsite") or {}
    destinations = files.get("destinations")
    if not isinstance(destinations, dict):
        destinations = {}
    drawing = {"mode": "fs", "status": files.get("status"), "sourceObjects": files.get("sourceObjects"),
               "sourceBytes": files.get("sourceBytes"), "destinations": {}}
    report["offsite"]["drawings_files"] = drawing
    if not files:
        issues.append("status replikasi Drawing dari filesystem tidak tersedia")
    elif files.get("status") != "OK":
        reason = str(files.get("safeFailure") or files.get("status") or "status tidak tersedia")[:120]
        issues.append(f"replikasi Drawing dari filesystem gagal ({reason})")
    for key, label in (("r2", "Cloudflare R2"), ("onedrive", "OneDrive")):
        target = destinations.get(key)
        if not isinstance(target, dict):
            target = {}
        age = age_hours(target.get("lastSuccessAt"), rounded=False)
        drawing["destinations"][key] = {
            "status": target.get("status"), "age_hours": age,
            "objects": target.get("objects"), "bytes": target.get("bytes"),
        }
        if target.get("status") != "OK" or age is None:
            issues.append(f"salinan Drawing ke {label} belum terverifikasi pada sinkronisasi terakhir")
        elif age > 26:
            issues.append(f"salinan Drawing ke {label} terakhir terverifikasi {age:.1f} jam lalu (> 26)")

if driver == "s3":
    files = status_file("drawings_offsite")
    files_age = age_hours((files or {}).get("completedAt"))
    report["offsite"]["drawings_files"] = files and {k: files.get(k) for k in ("status", "sourceObjects", "destObjects", "destBytes")} | {"age_hours": files_age}
    if not files:
        issues.append("salinan file drawing R2 -> OneDrive belum pernah berjalan")
    elif files.get("status") != "OK":
        issues.append("salinan file drawing R2 -> OneDrive gagal: " + str(files.get("safeFailure", ""))[:120])
    elif files_age is None or files_age > 26:
        issues.append(f"salinan file drawing R2 -> OneDrive berumur {files_age} jam (> 26)")
prune = status_file("offsite_prune")
report["offsite"]["prune"] = prune and {"status": prune.get("status"), "age_hours": age_hours(prune.get("completedAt"))}
if not prune:
    warnings.append("retensi 90 hari OneDrive belum pernah berjalan")
elif prune.get("status") != "OK":
    warnings.append("retensi 90 hari OneDrive gagal: " + str(prune.get("safeFailure", ""))[:120])

# Certificates
def cert(name, label):
    if failed(name):
        warnings.append(f"sertifikat {label} tidak terbaca: {err(name).splitlines()[0] if err(name) else ''}")
        return None
    end = read(name).split("=", 1)[-1]
    try:
        expiry = datetime.strptime(end, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
    except ValueError:
        warnings.append(f"format tanggal sertifikat {label} tidak dikenal")
        return {"not_after": end}
    days = round((expiry.timestamp() - now) / 86400, 1)
    if days < 7:
        issues.append(f"sertifikat {label} kedaluwarsa dalam {days} hari")
    elif days < 30:
        warnings.append(f"sertifikat {label} kedaluwarsa dalam {days} hari")
    return {"not_after": expiry.isoformat(), "days_left": days}
report["certificates"] = {"backend": cert("cert_backend", "backend"), "public": cert("cert_public", "publik")}

# Backend HTTPS via loopback, TLS terverifikasi
http = {}
for key, path, want in (("http_gateway-health", "/gateway-health", "204"), ("http_auth_login", "/auth/login", "200")):
    code = read(key) or None
    http[path] = code
    if code != want:
        issues.append(f"backend {path} memberi {code or 'gagal'} (harus {want}) {err(key)}".strip())
report["backend_http"] = http

# Port yang dipublikasikan container project. Acuan: ports nginx di infra/deploy/compose.vps.yaml;
# health-check.test.py menurunkan fixture lulusnya dari file itu. Port expose internal (tanpa host) diabaikan.
EXPECTED_PORTS = {"nginx": {"127.0.0.1:18080->80/tcp", "127.0.0.1:18443->443/tcp"}}
def published(c):
    # Berjalan: port aktual. Berhenti: binding yang akan dipakai saat start. HostIp kosong = semua interface.
    running = (c.get("State") or {}).get("Running")
    ports = ((c.get("NetworkSettings") or {}).get("Ports") if running else (c.get("HostConfig") or {}).get("PortBindings")) or {}
    out = set()
    for target, binds in ports.items():
        for b in binds or []:
            ip = b.get("HostIp") or "0.0.0.0"
            out.add(f"{'[' + ip + ']' if ':' in ip else ip}:{b.get('HostPort') or '?'}->{target}")
    return out
bad = None
if containers is not None:
    bad, seen = [], set()
    for c in containers:
        svc = ((c.get("Config") or {}).get("Labels") or {}).get("com.docker.compose.service") or c.get("Name", "?").lstrip("/")
        want, have = EXPECTED_PORTS.get(svc, set()), published(c)
        seen.add(svc)
        bad += [f"{svc} {b} (tidak diharapkan)" for b in sorted(have - want)]
        bad += [f"{svc} {b} (hilang)" for b in sorted(want - have)]
    bad += [f"{svc} {b} (hilang)" for svc in sorted(set(EXPECTED_PORTS) - seen) for b in sorted(EXPECTED_PORTS[svc])]
    if bad:
        issues.append("port publikasi tq-cmms tidak sesuai compose.vps.yaml: " + ", ".join(bad))
report["listeners_flagged"] = bad

report["issues"], report["warnings"] = issues, warnings
report["status"] = "CRIT" if issues else ("WARN" if warnings else "OK")
print(json.dumps(report, indent=2, ensure_ascii=False))
PY
