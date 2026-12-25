# Migrasi database dan impor data

Sumber: `docs/OPERATIONS.md`, `docs/deployment/POSTGRESQL-OPERATIONS.md`, dan `docs/deployment/DRAWING-DATABASE-RELEASE.md` §5–6. Job migrasi (`migrate`), `bootstrap`, `drawings-ops`, dan `search-ops` memakai image `plant-worker` (subcommand `migrate`, `bootstrap`, `ops ...`); image `plant-tools` tidak lagi di-build di VPS.

Semua pekerjaan di sini butuh perintah eksplisit pemilik, backup terverifikasi sesaat sebelumnya (lihat [backup-restore.md](backup-restore.md)), dan tidak ada DDL yang berjalan bersamaan dengan backup.

## Migrasi schema/data

- Migrasi SQL berada di `services/migrations/{auth,bag_filter,compressed_air,consumables,drawings}/` (dieksekusi `sqlx::migrate!` melalui `services/crates/plant-auth/src/migrator.rs`); riwayat migrasi tercatat di `public._sqlx_migrations` dan checkpoint data di tabel `data_migrations`. Keduanya dikelola migrator; isinya tidak diedit tangan.
- Jalankan: `dc up --no-deps --force-recreate --exit-code-from migrate migrate` (atau `dc run --rm --no-deps migrate migrate --seed`). Image `plant-worker` harus dari SHA target (build dulu). Container job lama tidak di-`start`, karena bisa menjalankan seed lama.
- Lima database dan role runtime dibuat `infra/postgres/init.sh` saat volume `postgres-data` masih kosong. Tidak ada langkah provisioning per rilis; database baru pada volume lama memerlukan catatan rilis tersendiri.
- Preflight read-only bila rilis menyediakannya. Blocked = berhenti dan laporkan jumlahnya; data tidak digabung/dihapus untuk meloloskan.
- Migrasi error → maintenance tetap, simpan log + `SELECT version, description, installed_on, success FROM public._sqlx_migrations ORDER BY version` (plus `drizzle.__drizzle_migrations` jika memeriksa histori adopsi lama) per database ke evidence, berhenti. Tanpa loop ulang, tanpa menandai selesai manual. Lanjut di [incident.md](incident.md#migrasi-gagal).
- Tidak ada down migration. Perubahan destruktif butuh pola tambah → pindah pemakaian → hapus di rilis terpisah.

## Impor master Consumables (instalasi tanpa restore saja)

File privat ditaruh di `/srv/tq-cmms-private/` (direktori `0700`), checksum dicatat, isinya tidak dicetak. Karena container `plant-worker` berjalan sebagai `USER worker` (UID 1000), pastikan file JSON dapat dibaca UID 1000 (mis. `sudo chown 1000:1000 "$F" && sudo chmod 0400 "$F"` selama impor, atau jalankan `dc run --user 0:0 ...` secara sadar hanya untuk pembacaan `:ro`).

```bash
F=/srv/tq-cmms-private/catalog.json; sudo sha256sum "$F"
dc run --rm --no-deps --volume "$F":/imports/catalog.json:ro plant-worker ops consumables import /imports/catalog.json --dry-run
# apply hanya setelah dry-run valid DAN pemilik mengonfirmasi file sumber
dc run --rm --no-deps --volume "$F":/imports/catalog.json:ro plant-worker ops consumables import /imports/catalog.json --apply
dc run --rm --no-deps plant-worker ops consumables reconcile
```

Database hasil restore sudah membawa master/saldo; impor ulang tidak dilakukan.

## Drawing Control: rekonsiliasi, storage, impor legacy

- Rekonsiliasi read-only: `dc --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash`. `missing`, `sizeMismatch`, `hashMismatch` harus kosong; exit 1 = insiden data, laporkan.
- Pindah `fs` → `s3` (`DRAWING-DATABASE-RELEASE.md` §5): isi `DRAWINGS_S3_*` (plus kredensial read-only `DRAWINGS_RENDERER_S3_ACCESS_KEY_ID` & `DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY` untuk `drawings-renderer`) dengan driver masih `fs` → `ops drawings storage-copy --dry-run` → `ops drawings storage-copy` → ubah `DRAWINGS_STORAGE_DRIVER=s3` → `dc up -d --no-deps --wait plant-worker drawings-renderer` → reconcile bersih. `dc.sh` otomatis menambah `compose.drawings-s3.yaml` setelah driver `s3` (menyertakan egress untuk `plant-worker`, `drawings-renderer`, dan `drawings-ops`); untuk copy sebelum switch tambahkan `-f infra/deploy/compose.drawings-s3.yaml` sendiri. Volume `drawings-files` dipertahankan sebagai cadangan.
- Impor Legacy Drawing (`DRAWING-DATABASE-RELEASE.md` §6): hanya setelah driver target aktif dan reconcile bersih. Folder impor di `/srv/legacy-import` (di luar repo; pastikan dapat dibaca UID 1000 `worker`, dan folder tujuan `--report` dapat ditulis UID 1000). Contoh:
  ```bash
  dc --profile ops run --rm --no-deps -v /srv/legacy-import:/imports:ro drawings-ops \
    ops drawings import-legacy --dir /imports --uploader-id <id> --uploader-name "<nama>" --dry-run
  ```
  Jalankan `--dry-run` dulu → `--limit 100` → penuh di luar jam kerja; laporan `failed` harus 0, lalu jalankan `ops drawings reconcile --hash`. Uploader ID diberikan pemilik.

## Bukti untuk laporan

Exit code setiap job, nama migrasi/checkpoint yang diterapkan, jumlah baris kunci sebelum/sesudah (users, coordinates, replacement_batches, materials, stock_movements, drawings), hasil reconcile. Tanpa isi baris atau email.
