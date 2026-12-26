# Operasional Plant Area System v2

Dokumen ini adalah panduan operasional aktif untuk stack **PostgreSQL 18.7** + **5 stateless Next.js UI shell** + backend Rust **`plant-worker`** + sidecar PDF **`drawings-renderer`** + **`meilisearch`** + **`nginx`** + **`backup`**.

- Untuk topologi VPS bersama `tq-cmms.com` (Nginx host, TLS publik, maintenance, dan budget VPS), ikuti [runbook VPS](deployment/VPS-TQ-CMMS.md) dan gunakan fungsi `dc` dari `.agents/skills/tq-cmms-ops/scripts/dc.sh` yang otomatis menyertakan `infra/deploy/compose.vps.yaml` (serta `infra/deploy/compose.drawings-s3.yaml` bila driver S3 aktif).
- Untuk rincian backup/restore paket PostgreSQL format 2, lihat [Operasional PostgreSQL](deployment/POSTGRESQL-OPERATIONS.md).
- Untuk alur pengembangan lokal hingga pembaruan SHA di VPS, lihat [Pengembangan lokal sampai pembaruan VPS](deployment/DEVELOPMENT-TO-VPS.md).

Logout tersedia melalui **Menu akun → Keluar akun** atau halaman **Profil** di Beranda maupun aplikasi domain. Sesi bersifat absolut 8 jam; sign-out, reset password, dan pencabutan sesi ditangani `plant-worker`.

## Topologi dan rahasia

Stack berjalan dengan **11 layanan long-running** dan **5 job** (bukan layanan runtime) yang dibangun dari **7 image kustom `plant-*`**:

| Kelompok                     | Layanan Compose                                                                                                                       | Peran & catatan                                                                                                                                                |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Gateway                      | `nginx`                                                                                                                               | Jaringan `gateway` + `private`; mempublikasikan 80/443 (atau `127.0.0.1:18080/18443` di VPS); merutekan seluruh API langsung ke `plant-worker`                 |
| Backend terpadu (Rust)       | `plant-worker` (`plant-worker:<TAG>`)                                                                                                 | Autentikasi, seluruh API 5 domain + YOLO, Excel (`rust_xlsxwriter`/`calamine`), PDF bukti Typst, worker latar (outbox/warmer/housekeeping), storage Drawing RW |
| Sidecar PDF & media (Rust)   | `drawings-renderer` (`plant-drawings-renderer:<TAG>`)                                                                                 | PDFium + `qpdf` + WebP encoder; tanpa kredensial DB; akses baca saja ke storage Drawing (`fs :ro` atau S3 `GetObject`)                                         |
| 5 stateless Next.js UI shell | `portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air` (`plant-{portal,bag-filter,consumables,drawings,compressed-air}`) | Halaman UI & aset statis saja (Node 26.12.1 non-root); **nol koneksi PostgreSQL**                                                                              |
| Database & indeks            | `postgres` (PostgreSQL 18.7 Alpine), `meilisearch` (v1.60.1)                                                                          | Jaringan `private` saja; volume `postgres-data` (5 DB) dan `meili-data` (indeks turunan)                                                                       |
| Backup terjadwal             | `backup` (image PostgreSQL yang sama)                                                                                                 | Dump konsisten 5 DB (+ `drawings-files.tar.gz` bila driver `fs`) ke `./backups` tiap 01.00 WIB                                                                 |
| 5 job one-off / profile      | `migrate`, `bootstrap` (`setup`), `drawings-ops` (`ops`), `search-ops` (`ops`), `restore` (`restore`)                                 | `migrate`, `bootstrap`, `drawings-ops`, `search-ops` berbagi image `plant-worker`; `restore` memakai image PostgreSQL                                          |

**Pool koneksi PostgreSQL.** Hanya `plant-worker` yang membuka koneksi pool ke PostgreSQL (lazy pool, batas bawaan `PG_AUTH_POOL_MAX_CONNECTIONS=4` untuk `plant_auth` dan `PG_POOL_MAX_CONNECTIONS=2` untuk masing-masing 4 DB domain = maksimal **12 koneksi** dari `max_connections=80` di VPS). Kelima container Next.js tidak memiliki driver maupun koneksi database.

**Budget memori & CPU di VPS (`infra/deploy/compose.vps.yaml`).**

| Layanan                                                              |     `mem_limit` |    `cpus` | Catatan                                                           |
| -------------------------------------------------------------------- | --------------: | --------: | ----------------------------------------------------------------- |
| `postgres`                                                           |         `1280m` |     `1.0` | `shared_buffers=256MB`, `max_connections=80`                      |
| `portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`  |          `512m` |    `0.75` | Masing-masing `NODE_OPTIONS=--max-old-space-size=320`, stateless  |
| `plant-worker`                                                       |          `384m` |    `1.25` | Pemilik 5 pool PG, API, Excel, Typst, worker latar                |
| `drawings-renderer`                                                  |          `384m` |     `1.0` | 1 worker PDFium, `HEAVY_MEDIA_CONCURRENCY=1`, cache disk volume   |
| `meilisearch`                                                        |          `512m` |     `0.5` | `MEILI_MAX_INDEXING_MEMORY=192Mb`, `MEILI_MAX_INDEXING_THREADS=1` |
| `nginx` / `backup`                                                   | `128m` / `256m` |     `0.5` | Log driver `local` maks. 3 × 10 MB                                |
| Job `migrate`, `bootstrap`, `drawings-ops`, `search-ops` / `restore` | `256m` / `512m` | `0.5–1.0` | Job sementara, tidak berjalan sebagai daemon                      |

**Rahasia dan izin.** Lima database (`plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, `plant_compressed_air`) memakai role DML terpisah (`plant_auth`, `plant_bag`, `plant_consumables`, `plant_drawings`, `plant_compressed_air`). Superuser `postgres`, migrator `plant_migrate`, dan backup baca saja `plant_backup` memakai password independen (`POSTGRES_PASSWORD`, `PLANT_POSTGRES_MIGRATION_PASSWORD`, `PLANT_POSTGRES_BACKUP_PASSWORD`). Seluruh password database harus random hex URL-safe 24–128 karakter. `SERVICE_TOKEN` dan `MEILISEARCH_MASTER_KEY` independen minimal 32 karakter acak. URL database internal dirakit oleh `compose.yaml`. Jangan mencetak `.env`, cookie, header token, atau output `docker compose config` tanpa `--quiet` ke log.

Rotasi `SERVICE_TOKEN` harus dilakukan serempak pada `plant-worker`, `drawings-renderer`, kelima UI shell, dan `nginx`. Session cookie tidak menggunakan `Domain` atau cookie cache.

**Izin UID 1000 (`worker`) untuk bind mount CLI.** Image `plant-worker` berjalan sebagai `USER worker` (UID `1000`, GID `1000`), selaras dengan kepemilikan volume `drawings-files`. Saat memasang file/folder host ke job `plant-worker` atau `drawings-ops` (mis. impor JSON Consumables atau folder impor Legacy Drawing), pastikan file/folder sumber dapat dibaca UID `1000` dan folder keluaran `--report` dapat ditulis UID `1000`.

## Health dan diagnosa

`/gateway-health` publik memberi `204`. Endpoint health internal diblokir oleh gateway dan hanya dapat diakses dari jaringan `private`:

- `plant-worker`: `/health/live`, `/health/ready`, `/auth/health/ready` (dan binary `/usr/local/bin/plant-worker --healthcheck`).
- `drawings-renderer`: `/health/live`, `/health/ready` (dan `/usr/local/bin/drawings-renderer --healthcheck`).
- 5 UI shell: `/health/ready` (`portal`), `/bag-filter/health/ready`, `/consumables/health/ready`, `/drawings/health/ready`, `/compressed-air/health/ready`.
- `meilisearch`: `GET /health` pada port internal `7700`.

```sh
docker compose ps -a
docker compose logs --tail=100 plant-worker drawings-renderer portal bag-filter consumables drawings compressed-air meilisearch nginx backup
docker compose exec -T nginx nginx -t
```

API failure tak terduga mengembalikan `requestId` dan log JSON error tanpa payload/SQL. Audit bisnis tersimpan di database masing-masing domain dengan actor dan waktu server. Log Nginx tidak mencatat cookie atau body, namun tetap dibatasi aksesnya karena URI/pencarian dapat memuat informasi pekerjaan.

Jika `plant-worker` atau PostgreSQL tidak tersedia, gateway menjawab `503` (fail-closed). Jangan menonaktifkan guard SSO untuk memulihkan akses; pulihkan database/`plant-worker`, verifikasi readiness, lalu uji login.

Gateway memakai resolver DNS Docker `127.0.0.11` (`valid=5s`), upstream `zone`, dan `server ... resolve` pada keenam upstream (`plant-worker` dan 5 UI shell; memerlukan Nginx OSS ≥ 1.27.3). Perubahan IP container setelah restart/recreate diikuti otomatis tanpa restart gateway. Recreate `nginx` tetap diperlukan bila template, sertifikat, atau environment gateway berubah.

Jika dashboard menampilkan kesalahan JSON berawalan `<!DOCTYPE` atau halaman memuat aset aplikasi lain, periksa routing gateway terlebih dahulu: seluruh `/api/*`, `/auth/api/*`, `/auth/manage/*`, dan `/<app>/api/*` harus menuju `plant-worker` (`application/json`), sedangkan halaman/aset mengikuti prefix UI shell-nya.

## Backup harian

Sidecar `backup` (`infra/postgres/backup.sh`) membuat bundel TAR PostgreSQL format 2 (`backups/plant-pg-YYYYMMDDTHHMMSSZ.tar`) yang memuat `manifest`, lima dump custom (`plant_auth.dump`, `plant_bag_filter.dump`, `plant_consumables.dump`, `plant_drawings.dump`, `plant_compressed_air.dump`), `SHA256SUMS`, serta `drawings-files.tar.gz` bila mode driver backup adalah `fs` (`BACKUP_DRAWINGS_STORAGE_DRIVER` atau `DRAWINGS_STORAGE_DRIVER`). Retensi lokal 14 hari. File bersifat rahasia (mode `0600`) karena memuat hash akun dan sesi.

```sh
docker compose run --rm --no-deps -e RUN_ONCE=true backup
docker compose logs --tail=20 backup
```

Container membuat paket saat mulai, lalu setiap hari pukul 01.00 WIB (18.00 UTC). Pantau event `backup.complete` dan usia file terbaru (alarm bila > 26 jam). Di VPS produksi, verifikasi paket dilakukan lewat `postgres-backup.py select` dan `postgres-backup.py verify`, lalu job offsite host mengenkripsi paket dengan `age` dan mengunggahnya ke OneDrive (`onedrive:backup-vps`) dengan retensi 90 hari (selalu menyisakan 7 batch terbaru). Lihat [Operasional PostgreSQL](deployment/POSTGRESQL-OPERATIONS.md) dan skill `tq-cmms-ops`.

## Restore

Target pilot: RTO maksimal 4 jam, RPO maksimal sejak backup harian terakhir. Ukur durasi dengan volume data aktual.

1. Pilih arsip `backups/plant-pg-YYYYMMDDTHHMMSSZ.tar` yang lulus `postgres-backup.py verify`, catat checksum SHA-256 dan waktunya. Untuk pemulihan produksi, aktifkan maintenance dan hentikan seluruh penulis (`nginx`, 5 UI shell, `plant-worker`, `drawings-renderer`, `backup`).
2. Pulihkan ke instance PostgreSQL 18.7 kosong/terpisah terlebih dahulu memakai job `restore` (`infra/postgres/backup.sh restore`). Role runtime dibuat otomatis oleh `infra/postgres/init.sh` saat volume kosong; tidak ada langkah provisioning terpisah.
3. Untuk driver `fs` dengan paket `storage=fs`, job `restore` mengekstrak `drawings-files.tar.gz` dan menetapkan pemilik `1000:1000`. Untuk driver `s3` (atau paket `storage=s3` pada deployment `fs` dengan replika terpisah), pulihkan objek Drawing dari salinan offsite sesuai titik backup.
4. Verifikasi jumlah baris kunci (`users`, `app_grants`, `coordinates`, `replacement_batches`, `installations`, `batch_cancellations`, `materials`, `inventory`, `stock_movements`, `stock_documents`, `drawings`, `drawing_files`, `cas_areas`, `cas_observations`, `cas_breakdowns`), cek rekonsiliasi saldo R22 (`plant-worker ops consumables reconcile`) dan rekonsiliasi file Drawing (`drawings-ops ops drawings reconcile --hash`).
5. Cabut sesi hasil restore sebelum membuka akses:
   ```sh
   docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth -c "DELETE FROM public.sessions;"
   ```
   Akun, grant, dan transaksi setelah titik backup harus direkonsiliasi pemilik.
6. Jalankan migrator hanya jika image tujuan memerlukannya (`docker compose up --no-deps --force-recreate --exit-code-from migrate migrate`). Mulai layanan secara berurutan: `postgres` & `meilisearch` → `drawings-renderer` & `plant-worker` → 5 UI shell → `nginx` & `backup`.
7. Bangun ulang indeks Meilisearch (volume `meili-data` adalah indeks turunan dan tidak masuk paket backup):
   ```sh
   docker compose --profile ops run --rm --no-deps search-ops ops search reindex
   ```
8. Simpan bukti durasi pemulihan, file backup + checksum, hasil rekonsiliasi, image/tag, dan hasil smoke test.

Untuk pengujian otomatis di lingkungan uji terpisah (`plant-v2-test`), jalankan `scripts/test-operations.ts` lalu `scripts/test-gateway-recovery.ts` sesuai panduan [README](../README.md#lingkungan-uji-lokal-terpisah). Jangan pernah menjalankan script uji pada runtime produksi.

## Pembaruan dan rollback

Sebelum rilis, pastikan CI commit `main` lulus (typecheck, unit, `cargo test --locked`, nol `openssl-sys`, nol drift `ts-rs`, integrasi PostgreSQL, build container, E2E, operasi backup/restore, gateway recovery). Migrasi SQL berada di `services/migrations/{auth,bag_filter,compressed_air,consumables,drawings}/` dan dieksekusi `sqlx::migrate!` melalui `plant-worker migrate --seed` (tercatat di `public._sqlx_migrations` dan `data_migrations`).

Catat SHA, `RELEASE_TAG`, dan image ID ketujuh image `plant-*` sebelum perubahan.

```sh
# 1. Backup pra-perubahan (saat penulis berhenti)
docker compose stop nginx portal bag-filter consumables drawings compressed-air plant-worker drawings-renderer backup
docker compose run --rm --no-deps -e RUN_ONCE=true backup

# 2. Build serial 7 image unik (migrate, bootstrap, drawings-ops, search-ops berbagi image plant-worker)
for svc in plant-worker drawings-renderer portal bag-filter consumables drawings compressed-air; do
  docker compose build "$svc" || exit 1
done

# 3. Jalankan migrator (idempoten; jangan start container job lama)
docker compose up --no-deps --force-recreate --exit-code-from migrate migrate

# 4. Start berurutan
docker compose up -d --no-deps --wait postgres meilisearch
docker compose up -d --no-deps --wait drawings-renderer plant-worker
docker compose up -d --no-deps --wait portal bag-filter consumables drawings compressed-air
docker compose up -d --no-deps --wait nginx backup
docker compose exec -T nginx nginx -t
```

Gunakan `--force-recreate nginx` bila template, include, atau environment gateway berubah. Untuk pembaruan satu UI shell saja (tanpa perubahan `packages/`, `services/`, `infra/`, atau lockfile), cukup build dan `up -d --no-deps --wait <app>`.

**Rollback aplikasi:** kembalikan checkout dan `RELEASE_TAG` ke SHA sebelumnya, jalankan start berurutan memakai image lama dengan `--no-deps`, lalu verifikasi smoke test. Jangan menjalankan down migration otomatis atau mengedit manual `public._sqlx_migrations` maupun `data_migrations`. Perubahan destruktif wajib memakai pola tambah dahulu → pindah pemakaian → hapus pada rilis terpisah. Restore database hanya dipilih jika rollback image tidak kompatibel dengan skema/data baru dan setelah kehilangan transaksi pasca-backup ditinjau pemilik.

## Consumable Room R22: impor master dan rekonsiliasi

Katalog master privat tidak pernah di-commit ke Git atau dimasukkan ke image. Pada instalasi baru (bukan hasil restore), impor master dilakukan lewat CLI `plant-worker ops consumables`:

```sh
# Pastikan file JSON privat dapat dibaca UID 1000 (worker)
docker compose run --rm --no-deps --volume /absolute/private/catalog.json:/imports/catalog.json:ro \
  plant-worker ops consumables import /imports/catalog.json --dry-run
docker compose run --rm --no-deps --volume /absolute/private/catalog.json:/imports/catalog.json:ro \
  plant-worker ops consumables import /imports/catalog.json --apply
docker compose run --rm --no-deps plant-worker ops consumables reconcile
```

- `--dry-run` memvalidasi format, duplikasi, checksum, dan konflik master tanpa menulis ke database.
- `--apply` berjalan atomik, mengabaikan saldo/nilai finansial sumber, dan tidak membuat inventory otomatis. Pengulangan checksum sama bersifat no-op; konflik master menghentikan impor.
- `ops consumables reconcile` membandingkan saldo `inventory` terhadap jumlah ledger `stock_movements` (exit `1` bila ditemukan selisih).
- Bukti dokumen transaksi PDF dirender on-demand lewat `GET /consumables/api/documents/:id/pdf` menggunakan Typst CLI di dalam `plant-worker`.

Setelah impor, Admin mendaftarkan material ke stok R22 dan mengonfirmasi saldo awal hasil hitung fisik (termasuk nol). Panduan pembatalan Bag Filter tetap mengacu pada [Pembatalan Bag Filter](BAG-FILTER-CANCELLATION.md).

## Drawing Control: instalasi, upgrade, dan operasi

Drawing Control berjalan dengan UI shell `drawings` (stateless, port internal `3000`, dev `3004`), backend API + storage RW di `plant-worker`, pemrosesan/rendering PDF & gambar di sidecar Rust `drawings-renderer`, database `plant_drawings`, volume `drawings-files` (`/data/drawings`, pemilik UID `1000` `worker`), serta job `drawings-ops` (profile `ops`, image `plant-worker`). Panduan rilis dan operasi lanjutan: [Runbook Drawing Control](deployment/DRAWING-DATABASE-RELEASE.md).

**Environment.** `DRAWINGS_DB_PASSWORD` (wajib), `DRAWINGS_STORAGE_DRIVER` (`fs` bawaan atau `s3`), `DRAWINGS_S3_ENDPOINT`, `DRAWINGS_S3_REGION`, `DRAWINGS_S3_BUCKET`, `DRAWINGS_S3_ACCESS_KEY_ID`, `DRAWINGS_S3_SECRET_ACCESS_KEY`, `DRAWINGS_S3_FORCE_PATH_STYLE`, `DRAWINGS_MAX_PDF_MB` (bawaan `25`), `DRAWINGS_PDF_COMPRESSION` (bawaan `on`), `DRAWINGS_RUST_DIRECT_STORAGE` (bawaan `on`), serta kredensial S3 baca saja opsional `DRAWINGS_RENDERER_S3_ACCESS_KEY_ID` / `DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY` untuk `drawings-renderer`. Konfigurasi storage yang tidak valid tidak menjatuhkan readiness; operasi file menjawab `503 STORAGE_UNAVAILABLE`.

**Gateway.** Lokasi `/drawings` memakai header keamanan dari `infra/nginx/drawings-headers.conf` (termasuk `/drawings/_next/`). `= /drawings/api/uploads` menerima body hingga 30 MB pada gateway dan Nginx host (streaming langsung ke `plant-worker`, `proxy_request_buffering off`, timeout 120 detik); subrequest `/_verify_drawings` memakai batas 30 MB yang sama. `/drawings/internal` dan `/drawings/health` diblokir gateway. Halaman publik `/drawings/verify/:token` diteruskan ke UI shell `drawings` yang memanggil `GET /drawings/internal/verify/:token` pada `plant-worker`.

**Memori & pemrosesan PDF.** Container `drawings` kini adalah Next.js UI shell stateless (`512m`, `--max-old-space-size=320`). Pemrosesan PDF/gambar (validasi, kompresi raster selektif + `qpdf`, optimasi WebP, stamping QR, preview 1280 px, dan tile 512×512) dijalankan oleh `drawings-renderer` (`384m`, 1 worker PDFium, `HEAVY_MEDIA_CONCURRENCY=1`, cache disk di volume `drawings-renderer-cache`, bukan `tmpfs`), sementara `plant-worker` (`384m`) menangani streaming upload/download dan transaksi database.

**Backup Drawing.** Paket PostgreSQL menyertakan `plant_drawings.dump`. Pada driver `fs` (tanpa override `BACKUP_DRAWINGS_STORAGE_DRIVER=s3`), paket juga menyertakan `drawings-files.tar.gz`. Pada driver `s3`, job host `tq-cmms-drawings-offsite` (02.00 WIB) menyalin `r2:<bucket>/files` ke `onedrive:backup-vps/drawings-files` memakai `rclone copy --immutable --size-only` dengan token R2 baca saja.

**Rekonsiliasi, penyalinan storage, dan impor Legacy Drawing.** Seluruh operasi CLI dijalankan melalui `plant-worker ops drawings` pada service `drawings-ops` (tambahkan `-f infra/deploy/compose.drawings-s3.yaml` bila membutuhkan akses keluar ke S3):

```sh
# Rekonsiliasi read-only (exit 1 bila ada missing, sizeMismatch, atau hashMismatch)
docker compose --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash

# Salin fs -> s3 (aman diulang, verifikasi SHA-256 readback)
docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
  run --rm --no-deps drawings-ops ops drawings storage-copy --dry-run
docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
  run --rm --no-deps drawings-ops ops drawings storage-copy
```

Untuk pemulihan objek S3 dari OneDrive: salin balik memakai remote rclone bertoken R2 Read & Write sementara (`rclone copy onedrive:backup-vps/drawings-files r2-restore:<bucket>/files --immutable --size-only`), cabut token sementara tersebut, lalu verifikasi dengan `ops drawings reconcile --hash`. Untuk impor massal **Legacy Drawing**, ikuti [Impor arsip Legacy Drawing](deployment/DRAWING-DATABASE-RELEASE.md#6-impor-arsip-legacy-drawing) (`ops drawings import-legacy`).

**Pembersihan otomatis.** Worker housekeeping di `plant-worker` membersihkan file `staged` lebih dari 24 jam dan file draft yang tergantikan sebelum submit (status `orphaned`, objek dihapus). **Void** dan pembatalan revisi mempertahankan data untuk riwayat. Untuk penghapusan permanen darurat, tersedia YOLO-MODE (`POST /drawings/api/yolo/files/purge` dan Workbench).

Housekeeping autentikasi menghapus paling banyak 500 sesi kedaluwarsa dan 500 penghitung login yang jendelanya sudah berakhir per siklus. Worker mengikuti `WORKER_HOUSEKEEPING_ENABLED` dan `HOUSEKEEPING_INTERVAL_SECS` dengan interval bawaan satu jam, serta berjalan selama database autentikasi dikonfigurasi.

Kolom status file Drawing Control bersifat hanya-baca di Workbench. Untuk menggunakan kembali isi file yang sudah masuk antrean pembersihan, unggah salinan baru sebagai file baru.

**Akses.** Grant memilih satu dari enam role UI (**Viewer**, **Drafter**, **Drafting SPV**, **Engineer (Checker)**, **Approver**, **Admin**; kode API `viewer`, `drafter`, `leader`, `approver`, `head`, `admin`) melalui **Kelola akses**. Menonaktifkan aplikasi di Katalog aplikasi menutup akses semua pengguna tanpa menghapus grant. **Engineer (Checker)** atau **Approver** yang dinonaktifkan atau kehilangan role muncul sebagai peringatan pada Tugas saya **Drafting SPV**/**Admin**.

## Compressed Air Supply: instalasi dan upgrade

Compressed Air Supply berjalan dengan UI shell `compressed-air` (stateless, port internal `3000`, dev `3005`), backend API + analitik + ekspor/impor Excel di `plant-worker`, serta database `plant_compressed_air` (role DML `plant_compressed_air`). Tidak ada volume file khusus.

- **Environment:** `COMPRESSED_AIR_DB_PASSWORD` wajib diisi random hex.
- **Migrasi:** `services/migrations/compressed_air/` bersama seed 10 area, 78 aset, dan minimum PV (`compressed_air_seed.sql`) dieksekusi oleh job `migrate`.
- **Gateway:** `/_verify_compressed-air` mengirim `X-Plant-App compressed-air`; `/compressed-air/internal` dan `/compressed-air/health` diblokir. `= /compressed-air/api/imports` menerima body hingga 8 MB (file `.csv` atau `.xlsx`/`.xls` hingga 5 MB dalam base64) pada gateway maupun Nginx host, dengan batas yang sama pada `/_verify_compressed-air`.
- **Akses:** Grant role (`viewer`, `inspector`, `admin`) dengan scope area (`"all"` atau daftar area) tersimpan di `app_grants.scope`.

## Impor data Google Sheets lama (go-live)

Aturan baca, karantina, dan breakdown terdapat pada [PRD Compressed Air Supply](COMPRESSED-AIR-PRD.md); kontrak endpoint pada [API](API.md#compressed-air-supply-v1-pr3-impor-data-lama-dan-hardening). File export adalah data perusahaan: unggah langsung dari komputer Admin, jangan disimpan di repo atau server.

1. Sebelum inspeksi live dimulai, konfigurasikan relasi kompresor → air dryer di **Master aset**. Data dryer di export tidak bertag dan hanya masuk lewat tepat satu relasi aktif; tanpa relasi, bagian dryer dikarantina.
2. Siapkan file sumber dalam format **`.csv` (UTF-8)** atau **Excel (`.xlsx`/`.xls`)** — `plant-worker` mendukung keduanya secara langsung (spreadsheet di-parse melalui Rust `calamine`).
3. Pada **Impor data**, pilih file dan tekan **Unggah untuk ditinjau**. Periksa ringkasan, rekonsiliasi per tanggal, baris karantina, event breakdown, dan catatan per baris. Jika baris penutup breakdown masuk karantina, perbaiki sumber lalu **Buang** batch dan unggah ulang (atau tutup breakdown lewat inspeksi).
4. Pilih **Impor data** dan konfirmasi. Sistem menghitung ulang rencana impor dalam transaksi dan melewati area/tanggal yang sudah memiliki sesi operasional.
5. Jika hasil impor perlu dibatalkan, gunakan **Batalkan hasil impor** dengan alasan selama belum ada sesi koreksi, tindak lanjut breakdown live, atau Watchlist yang bergantung pada batch tersebut.

## YOLO-MODE (`YOLO_ADMIN_EMAILS`)

- **Allowlist (`YOLO_ADMIN_EMAILS`):** Dipakai oleh `plant-worker` dan kelima UI shell. Bersifat **fail-closed** (kosong = seluruh fitur YOLO-MODE nonaktif; wildcard `*` atau `all` ditolak).
- **Toggle status aplikasi (`ALLOW_PORTAL_ADMIN_APP_STATUS=yes|no`):** Default `no` (hanya akun `YOLO_ADMIN_EMAILS` yang dapat mengubah status aktif/nonaktif aplikasi di Katalog aplikasi). Bila `yes`, seluruh **Admin sistem** aktif dapat menggunakan toggle tersebut tanpa memperoleh akses YOLO-MODE atau Workbench.

## Meilisearch (pencarian sekunder & outbox)

- **Topologi & soft dependency:** Service `meilisearch` berjalan di jaringan `private` dengan volume `meili-data` (`/meili_data`). Worker outbox di `plant-worker` menyinkronkan perubahan Consumables dan Drawing Control secara asinkron. `/health/ready` tetap `200` bila Meilisearch berhenti: pencarian otomatis fallback ke PostgreSQL (circuit breaker 15 detik setelah 3 kegagalan / timeout 800 ms).
- **Volume turunan:** `meili-data` tidak ikut arsip backup database. Jangan menyalin file LMDB mentah lintas versi atau saat service menulis.
- **Operasi CLI (`plant-worker ops search`):** Setelah restore database atau upgrade mayor Meilisearch, bangun ulang indeks secara zero-downtime (`swapIndexes`) dan periksa statusnya:

```sh
docker compose --profile ops run --rm --no-deps search-ops ops search status
docker compose --profile ops run --rm --no-deps search-ops ops search reindex
# Opsional per domain: --target consumables | --target drawings
```

- **Environment produksi:** Wajib mengisi `MEILISEARCH_MASTER_KEY` (minimal 32 karakter acak). Di VPS, `meilisearch` dibatasi `512m` RAM, `0.5` CPU, `MEILI_MAX_INDEXING_MEMORY=192Mb`, dan `MEILI_MAX_INDEXING_THREADS=1`.
