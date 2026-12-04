#!/usr/bin/env bash
# Uji regresi health-report.sh: OK, tanpa TQ_SUMMARY_CMD, agent berhasil, agent gagal. Tanpa VPS/agent asli.
#   bash .agents/skills/tq-cmms-ops/scripts/health-report.test.sh
set -euo pipefail
script="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/health-report.sh"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
printf '#!/bin/sh\nfor a; do last=$a; done\necho "RINGKASAN $1 $2"; printf %%s "$last" | grep -q "disk / 91%%"\n' >"$tmp/ok-agent"
printf '#!/bin/sh\nexit 3\n' >"$tmp/bad-agent"
chmod +x "$tmp/ok-agent" "$tmp/bad-agent"

case_() { # nama status summary_cmd harus-ada... ; harus-tidak-ada diawali '!'
  local name="$1" status="$2" cmd="$3"; shift 3
  local d="$tmp/$name"
  mkdir -p "$d/root" "$d/state/health"
  printf '{"status":"%s","issues":["disk / 91%%"],"warnings":["w1"]}' "$status" >"$d/state/health/latest.json"
  TQ_ROOT="$d/root" TQ_STATE_DIR="$d/state" TQ_SUMMARY_CMD="$cmd" bash "$script"
  local out="$d/root/.deploy/ops-log/health-latest.md"
  for want in "$@"; do
    if [ "${want#!}" != "$want" ]; then
      ! grep -qF -- "${want#!}" "$out" || { echo "FAIL $name: tidak boleh ada '${want#!}'"; cat "$out"; exit 1; }
    else
      grep -qF -- "$want" "$out" || { echo "FAIL $name: tidak ada '$want'"; cat "$out"; exit 1; }
    fi
  done
  grep -qF "health terjadwal: $status" "$d/root/.deploy/ops-log/health-"*.md || { echo "FAIL $name: log bulanan"; exit 1; }
}

case_ ok OK "$tmp/ok-agent -p" "Semua pemeriksaan lulus" "!RINGKASAN"
case_ raw CRIT "" "- ISSUE: disk / 91%" "- WARNING: w1" "!gagal"
case_ raw-spaces CRIT "   " "- ISSUE: disk / 91%" "!gagal"
case_ agent CRIT "$tmp/ok-agent --mode plan -p" "RINGKASAN --mode plan" "!ISSUE"
case_ agent-fail CRIT "$tmp/bad-agent -p" "(ringkasan agent gagal; daftar mentah)" "- ISSUE: disk / 91%"
echo "health-report.test OK"
