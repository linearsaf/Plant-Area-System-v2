#!/usr/bin/env bash
# Dipanggil tq-cmms-health-report.service (akun deployment) setelah snapshot health.
# Menambahkan ringkasan ke .deploy/ops-log/health-YYYY-MM.md. Bila TQ_SUMMARY_CMD diisi (agent CLI
# headless apa pun, read-only, prompt sebagai argumen terakhir), snapshot diberikan di dalam prompt
# sehingga agent tidak membutuhkan tool. Kosong, atau status OK: tanpa agent. Bagian terbaru juga ditulis ke
# .deploy/ops-log/health-latest.md, yang dikirim notify.py daily ke Telegram. Uji: health-report.test.sh.
set -euo pipefail
ROOT="${TQ_ROOT:-/opt/tq-cmms}"
STATE_DIR="${TQ_STATE_DIR:-/var/lib/tq-cmms}"
read -r -a SUMMARY_CMD <<<"${TQ_SUMMARY_CMD:-}"
latest="$STATE_DIR/health/latest.json"
[ -r "$latest" ] || { echo "health-report: $latest tidak ada" >&2; exit 1; }

umask 077
mkdir -p "$ROOT/.deploy/ops-log"
log="$ROOT/.deploy/ops-log/health-$(date -u +%Y-%m).md"
section="$ROOT/.deploy/ops-log/health-latest.md"
status="$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["status"])' "$latest")"
stamp="$(TZ=Asia/Jakarta date '+%Y-%m-%d %H:%M')"

fallback() {
  python3 - "$latest" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))
for k in ("issues", "warnings"):
    for item in r.get(k, []):
        print(f"- {k[:-1].upper()}: {item}")
PY
}

{
  printf '## %s WIB — health terjadwal: %s\n' "$stamp" "$status"
  if [ "$status" = OK ]; then
    printf 'Semua pemeriksaan lulus (%s).\n' "$(readlink "$latest" || basename "$latest")"
  elif [ "${#SUMMARY_CMD[@]}" -eq 0 ]; then
    fallback
  else
    prompt="Skill tq-cmms-ops, mode terjadwal read-only. Jangan menjalankan tool atau perintah apa pun.
Berikut snapshot health JSON produksi tq-cmms. Tulis ringkasan Markdown maksimal 15 baris untuk pemilik:
baris pertama status; lalu setiap item 'issues' dengan dugaan penyebab dan tindakan yang diusulkan
(rujuk file reference skill yang relevan); lalu 'warnings' singkat. Pakai angka dari JSON, jangan mengarang.

$(cat "$latest")"
    if ! timeout 360 "${SUMMARY_CMD[@]}" "$prompt" 2>>"$ROOT/.deploy/ops-log/health-report.err"; then
      echo "(ringkasan agent gagal; daftar mentah)"
      fallback
    fi
  fi
} >"$section.tmp"
mv "$section.tmp" "$section"
{ echo; cat "$section"; } >>"$log"
