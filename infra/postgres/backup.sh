#!/bin/bash
set -euo pipefail
umask 077
export LC_ALL=C

databases=(plant_auth plant_bag_filter plant_consumables plant_drawings plant_compressed_air)
storage_driver="${DRAWINGS_STORAGE_DRIVER:-fs}"
case "$storage_driver" in
  fs|s3) ;;
  *) echo 'Driver storage Drawing tidak valid.' >&2; exit 2 ;;
esac
members=(manifest plant_auth.dump plant_bag_filter.dump plant_consumables.dump plant_drawings.dump plant_compressed_air.dump)
if [[ "$storage_driver" == fs ]]; then
  members+=(drawings-files.tar.gz)
fi

manifest() {
  printf 'format=2\nstorage=%s\n' "$storage_driver"
}

backup_once() (
  work="$(mktemp -d /backups/.plant-pg.XXXXXXXX)"
  trap 'rm -rf -- "$work"' EXIT
  cd "$work"
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
  for db in "${databases[@]}"; do
    pg_dump --format=custom --no-tablespaces --lock-wait-timeout=30s --dbname="$db" --file="$db.dump"
    pg_restore --list "$db.dump" >/dev/null
  done
  if [[ "$storage_driver" == fs ]]; then
    tar --exclude='*.tmp' -C /drawings-files -czf drawings-files.tar.gz .
    tar -tzf drawings-files.tar.gz >/dev/null
  fi
  manifest > manifest
  sha256sum "${members[@]}" > SHA256SUMS
  tar -cf bundle.tar "${members[@]}" SHA256SUMS
  target="plant-pg-$stamp.tar"
  # Publish a complete archive in one operation and preserve any earlier archive with the same name.
  ln bundle.tar "/backups/$target"
  printf '{"event":"backup.complete","file":"%s","databases":5,"storage":"%s"}\n' "$target" "$storage_driver"
  find /backups -maxdepth 1 -type f -name 'plant-pg-*.tar' -mtime +13 -delete
)

restore_once() (
  name="${1:-}"
  if ! [[ "$name" =~ ^plant-pg-[0-9]{8}T[0-9]{6}Z\.tar$ ]] || [[ ! -f "/backups/$name" ]]; then
    echo 'Pilih satu arsip plant-pg-YYYYMMDDTHHMMSSZ.tar di direktori backups.' >&2
    exit 2
  fi
  work="$(mktemp -d)"
  trap 'rm -rf -- "$work"' EXIT
  cd "$work"
  archive="/backups/$name"
  tar -tf "$archive" | sort > listed
  printf '%s\n' "${members[@]}" SHA256SUMS | sort > expected
  cmp -s listed expected || { echo 'Isi paket backup tidak sesuai.' >&2; exit 1; }
  # Write only the known members into a private directory.
  for member in "${members[@]}" SHA256SUMS; do
    tar -xOf "$archive" "$member" > "$member"
  done
  sha256sum "${members[@]}" > observed
  cmp -s SHA256SUMS observed || { echo 'Checksum paket backup berbeda.' >&2; exit 1; }
  manifest | cmp -s - manifest || { echo 'Format atau driver Drawing tidak sesuai.' >&2; exit 1; }

  if [[ "$storage_driver" == fs ]]; then
    if [[ -n "$(find /drawings-files -mindepth 1 -maxdepth 1 -print)" ]]; then
      echo 'Volume file Drawing tujuan harus kosong.' >&2
      exit 1
    fi
    # The application writes only directories and regular files under files/<year>.
    tar -tzf drawings-files.tar.gz > drawing-members
    tar -tvzf drawings-files.tar.gz > drawing-types
    if grep -Eqv '^\./(files(/([0-9]{4}(/([0-9a-f-]{36}\.(pdf|jpg|png|webp|thumb\.webp))?)?)?)?)?$' drawing-members ||
       grep -Eq '^[^-d]' drawing-types; then
      echo 'Arsip file Drawing memiliki path atau tipe entri yang tidak sesuai.' >&2
      exit 1
    fi
  fi

  for db in "${databases[@]}"; do
    pg_restore --list "$db.dump" > toc
    grep -Eq "^;[[:space:]]+dbname:[[:space:]]+$db$" toc || {
      echo "Database pada arsip $db.dump tidak sesuai." >&2
      exit 1
    }
    empty="$(psql -X -v ON_ERROR_STOP=1 -At -d "$db" <<'SQL'
SELECT NOT EXISTS (
  SELECT FROM pg_namespace
  WHERE nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema', 'public')
)
AND NOT EXISTS (SELECT FROM pg_class WHERE relnamespace = 'public'::regnamespace)
AND NOT EXISTS (SELECT FROM pg_proc WHERE pronamespace = 'public'::regnamespace);
SQL
)"
    if [[ "$empty" != t ]]; then
      echo "Database $db tujuan harus kosong." >&2
      exit 1
    fi
  done

  for db in "${databases[@]}"; do
    pg_restore --exit-on-error --single-transaction --no-owner --no-tablespaces --dbname="$db" "$db.dump"
    printf '{"event":"restore.database_complete","database":"%s"}\n' "$db"
  done
  if [[ "$storage_driver" == fs ]]; then
    tar -xzf drawings-files.tar.gz -C /drawings-files
    chown 1000:1000 /drawings-files
    chmod 0700 /drawings-files
  fi
  printf '{"event":"restore.complete","file":"%s","databases":5,"storage":"%s"}\n' "$name" "$storage_driver"
)

case "${1:-}" in
  backup)
    while true; do
      backup_once
      [[ "${RUN_ONCE:-false}" == true ]] && break
      # Next 18:00 UTC, 01:00 WIB.
      now="$(date -u +%s)"
      sleep "$(( (64800 - now % 86400 + 86399) % 86400 + 1 ))"
    done
    ;;
  restore) restore_once "${2:-}" ;;
  *) exit 2 ;;
esac
