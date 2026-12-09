#!/bin/bash
set -euo pipefail
umask 077
mkdir -p /backups
while true; do
  # A failed earlier run leaves its .tmp behind; the age guard spares a concurrent RUN_ONCE run.
  find /backups -maxdepth 1 -type f -name '.*.tmp' -mmin +720 -delete
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  temporary="/backups/.plant-${stamp}.sql.gz.tmp"
  target="/backups/plant-${stamp}.sql.gz"
  databases="plant_auth plant_bag_filter plant_consumables"
  # plant_drawings exists only after Drawing Database provisioning; include it when present.
  if mysql -h "${MYSQL_HOST:-mysql}" -uroot -N -e 'USE plant_drawings' >/dev/null 2>&1; then
    databases="$databases plant_drawings"
  fi
  if mysql -h "${MYSQL_HOST:-mysql}" -uroot -N -e 'USE plant_compressed_air' >/dev/null 2>&1; then
    databases="$databases plant_compressed_air"
  fi
  # shellcheck disable=SC2086
  mysqldump -h "${MYSQL_HOST:-mysql}" -uroot --single-transaction --no-tablespaces --set-gtid-purged=OFF --databases $databases | gzip > "$temporary"
  gzip -t "$temporary"
  mv "$temporary" "$target"
  find /backups -maxdepth 1 -type f -name 'plant-*.sql.gz' -mtime +13 -delete
  printf '{"event":"backup.complete","file":"%s","databases":"%s"}\n' "$(basename "$target")" "$databases"
  # Drawing Database files, driver fs only: daily archive of the append-only volume, 14-day retention.
  # Driver s3 (Cloudflare R2, no versioning): files are copied to OneDrive by the host job
  # tq-cmms-drawings-offsite (.agents/skills/tq-cmms-ops), so no archive is made here.
  if [[ "${DRAWINGS_STORAGE_DRIVER:-fs}" != s3 ]] && [[ -d /drawings-files ]] && [[ -n "$(ls -A /drawings-files 2>/dev/null)" ]]; then
    files_temporary="/backups/.drawings-files-${stamp}.tar.gz.tmp"
    files_target="/backups/drawings-files-${stamp}.tar.gz"
    tar -C /drawings-files -czf "$files_temporary" .
    gzip -t "$files_temporary"
    mv "$files_temporary" "$files_target"
    printf '{"event":"backup.files_complete","file":"%s"}\n' "$(basename "$files_target")"
  fi
  # Also expires archives left from the fs period after a switch to s3.
  find /backups -maxdepth 1 -type f -name 'drawings-files-*.tar.gz' -mtime +13 -delete
  [[ "${RUN_ONCE:-false}" == true ]] && break
  # Next run at 01:00 WIB (18:00 UTC, no DST), so the 07:00 WIB health check sees last night's dump.
  now="$(date -u +%s)"
  next="$(date -u -d 'today 18:00' +%s)"
  (( next > now )) || next=$((next + 86400))
  sleep $((next - now))
done
