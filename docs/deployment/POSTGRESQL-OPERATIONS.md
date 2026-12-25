# Operasional PostgreSQL

Plant Area System v2 berjalan aktif di atas **PostgreSQL 18.7** (`postgres:18.7-alpine` dengan digest terkunci di `compose.yaml`), melayani **5 stateless Next.js UI shell** (`portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`), backend Rust **`plant-worker`**, sidecar PDF **`drawings-renderer`**, **`meilisearch`**, **`nginx`**, dan **`backup`**.

PostgreSQL menyimpan lima database pada volume `postgres-data`: `plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, dan `plant_compressed_air`. Layanan `postgres`, `backup`, dan `restore` memakai satu image PostgreSQL yang sama. Hanya `plant-worker` yang memegang koneksi pool ke kelima database (maksimal 4 koneksi untuk `plant_auth` + 2 koneksi untuk tiap database domain = ≤ 12 dari `max_connections=80` di VPS); kelima container Next.js tidak terhubung langsung ke PostgreSQL. Job `migrate` memakai role `plant_migrate`, dan job `backup` memakai role baca saja `plant_backup`. PostgreSQL berada pada jaringan `private` tanpa port host (di VPS, gateway hanya membuka loopback melalui `infra/deploy/compose.vps.yaml`).

## Instalasi dan migrasi skema

Siapkan tiga rahasia independen untuk `POSTGRES_PASSWORD`, `PLANT_POSTGRES_MIGRATION_PASSWORD`, dan `PLANT_POSTGRES_BACKUP_PASSWORD`, ditambah lima password role domain (`AUTH_DB_PASSWORD`, `BAG_DB_PASSWORD`, `CONSUMABLES_DB_PASSWORD`, `DRAWINGS_DB_PASSWORD`, `COMPRESSED_AIR_DB_PASSWORD`). Seluruh password harus random hex URL-safe agar DSN yang dirakit Compose selalu valid. Simpan juga `SERVICE_TOKEN` dan `MEILISEARCH_MASTER_KEY` (minimal 32 karakter acak) di `.env` privat.

- **Instalasi baru (volume kosong):** `infra/postgres/init.sh` membuat lima database dan seluruh role runtime/migrator/backup saat inisialisasi pertama `postgres`. Setelah `postgres` healthy, jalankan job migrasi (`dc up --no-deps --force-recreate --exit-code-from migrate migrate`) yang mengeksekusi `sqlx::migrate!` (`services/migrations/{auth,bag_filter,compressed_air,consumables,drawings}/`) beserta seed referensi (6 equipment Bag Filter / 18.784 koordinat, 10 area & 78 aset Compressed Air Supply, master Discipline Drawing Control, dan katalog aplikasi). Lalu jalankan job `bootstrap` (`dc --profile setup run --rm --no-deps bootstrap`) untuk membuat akun Admin sistem pertama.
- **Upgrade rilis:** Jalankan `dc up --no-deps --force-recreate --exit-code-from migrate migrate` dengan image `plant-worker` dari SHA target. Job bersifat idempoten dan mencatat riwayat pada tabel `public._sqlx_migrations` serta checkpoint data pada `data_migrations`. Jangan mengedit kedua tabel tersebut secara manual dan jangan menggunakan `start` pada container job lama.
- **Pemulihan dari backup:** Gunakan paket backup utuh pada instance PostgreSQL kosong (role dibuat otomatis oleh `infra/postgres/init.sh`). Jalankan job `restore` sebelum job `migrate`.

## Readiness

Periksa `dc ps -a` dan pastikan `migrate` selesai dengan exit code `0`. Seluruh 11 layanan runtime (`postgres`, `meilisearch`, `drawings-renderer`, `plant-worker`, `portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`, `nginx`, `backup`) harus berjalan dan healthy. Periksa juga:

- Respons HTTPS `/gateway-health` (`204`) dan `/auth/login` (`200`).
- Healthcheck binary Rust: `dc exec -T plant-worker /usr/local/bin/plant-worker --healthcheck` dan `dc exec -T drawings-renderer /usr/local/bin/drawings-renderer --healthcheck`.
- Koneksi PostgreSQL aktif (`pg_stat_activity`) hanya berasal dari `plant-worker` (≤ 12 koneksi dari batas 80).
- Login dan akses modul menggunakan akun verifikasi.

## Backup PostgreSQL

Job `backup` (`infra/postgres/backup.sh`) membuat paket saat container mulai dan setiap hari pukul 01.00 WIB (18.00 UTC), dengan retensi lokal 14 hari. Untuk membuat paket tambahan dari stack yang sedang berjalan:

```bash
dc run --rm --no-deps -e RUN_ONCE=true backup
```

Paket siap salin bernama `backups/plant-pg-YYYYMMDDTHHMMSSZ.tar` (mode `0600`). Arsip format 2 memuat:

- `manifest` (`format=2`, `storage=fs|s3`),
- lima dump custom PostgreSQL (`plant_auth.dump`, `plant_bag_filter.dump`, `plant_consumables.dump`, `plant_drawings.dump`, `plant_compressed_air.dump`),
- `drawings-files.tar.gz` bila mode driver backup adalah `fs`, dan
- `SHA256SUMS`.

Verifikasi paket secara otomatis tanpa mengekstrak file memakai validator resmi:

```bash
python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py select backups
python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py verify backups/plant-pg-YYYYMMDDTHHMMSSZ.tar
```

`select` mengeluarkan JSON (`file`, `path`, `ageHours`) untuk paket terbaru dengan batas usia 26 jam; `verify` memvalidasi anggota TAR, lima dump, manifest, dan checksum setiap anggota. Pada driver `s3`, objek file Drawing disalin terpisah oleh job offsite (`tq-cmms-drawings-offsite`) yang dicocokkan dengan titik backup database. `pg_dump` mengambil snapshot per database secara konsisten ([Dokumentasi SQL dump PostgreSQL](https://www.postgresql.org/docs/18/backup-dump.html)).

Catat waktu, ukuran, dan SHA-256 paket yang dipublikasikan. Karena arsip memuat data produksi dan hash akun, simpan di penyimpanan privat terenkripsi (`age` ke OneDrive `onedrive:backup-vps`, retensi 90 hari dengan minimal 7 batch terakhir dipertahankan).

## Restore drill pada project terpisah

Gunakan checkout/env khusus drill, arsip `plant-pg-*.tar` yang sudah lulus `postgres-backup.py verify`, serta project Compose baru dengan volume PostgreSQL dan Drawing kosong. Hanya layanan `postgres` yang dinyalakan sampai restore dan verifikasi selesai. Isi `ARCHIVE` dengan nama file paket di direktori `backups/` milik target drill.

```bash
restore_dc=(docker compose --env-file .deploy/restore.env -p tq-cmms-pg-restore-check -f compose.yaml)
"${restore_dc[@]}" up -d --wait postgres
"${restore_dc[@]}" --profile restore run --rm --no-deps restore "$ARCHIVE"
"${restore_dc[@]}" --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash
```

Untuk driver `s3`, arahkan rekonsiliasi ke salinan objek drill memakai kredensial baca saja dan tambahkan `-f infra/deploy/compose.drawings-s3.yaml` agar `drawings-ops` memiliki akses `egress`.

Job `restore` memeriksa daftar anggota paket, checksum `SHA256SUMS`, kesesuaian `manifest`, dan memastikan kelima database tujuan (serta volume `drawings-files` untuk mode `fs`) kosong sebelum memuat dump. Satu transaksi berlaku per database (`--single-transaction --exit-on-error`). Jika pemulihan gagal di tengah jalan, ulangi pada project/volume kosong baru.

Sebelum membuka layanan pada pemulihan produksi:

1. Bandingkan jumlah baris kunci (`users`, `app_grants`, `coordinates`, `replacement_batches`, `installations`, `batch_cancellations`, `materials`, `inventory`, `stock_movements`, `stock_documents`, `drawings`, `drawing_files`, `cas_areas`, `cas_observations`, `cas_breakdowns`), cek rekonsiliasi saldo R22 (`ops consumables reconcile`), serta pastikan `ops drawings reconcile --hash` bersih (`missing`, `sizeMismatch`, `hashMismatch` kosong).
2. Cabut seluruh sesi lama pada target `plant_auth`:
   ```bash
   "${restore_dc[@]}" exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth -c "DELETE FROM public.sessions;"
   ```
3. Setelah layanan runtime (`meilisearch`, `drawings-renderer`, `plant-worker`, 5 UI shell, `nginx`, `backup`) berjalan, bangun ulang indeks Meilisearch (karena `meili-data` adalah volume turunan dan tidak masuk paket backup):
   ```bash
   "${restore_dc[@]}" --profile ops run --rm --no-deps search-ops ops search reindex
   ```
4. Catat durasi pemulihan dari inisialisasi hingga readiness dan login. Penggunaan backup untuk pemulihan produksi memerlukan persetujuan pemilik dan rekonsiliasi akun, sesi, serta transaksi sejak titik backup.

## Backup database saja pada deployment `fs` dengan replika Drawing terpisah

Jika file Drawing pada deployment `fs` sudah direplikasi terpisah (misalnya ke Cloudflare R2 dan OneDrive), paket backup database tidak perlu mengulang arsip `drawings-files.tar.gz`. Set `BACKUP_DRAWINGS_STORAGE_DRIVER=s3` di `.env`. Nilai ini hanya dibaca oleh job `backup` dan `restore`; `plant-worker` (pemilik akses baca-tulis storage Drawing), `drawings-renderer` (akses baca saja), dan `drawings-ops` tetap membaca `DRAWINGS_STORAGE_DRIVER=fs`. Jika variabel kosong atau tidak diset, `backup` dan `restore` mengikuti `DRAWINGS_STORAGE_DRIVER`.

- Paket berisi lima dump dengan manifest `storage=s3`. `postgres-backup.py verify` dan health check membaca konfigurasi container `backup` sehingga menerima paket tanpa `drawings-files.tar.gz`.
- Pilih salinan replika Drawing yang dibuat sesudah paket database. File yang ditulis setelah replika terakhir tidak akan ada di salinan tersebut dan dilaporkan `missing` saat rekonsiliasi.
- Job `restore` wajib menerima nilai `BACKUP_DRAWINGS_STORAGE_DRIVER` yang cocok dengan manifest paket; paket ditolak jika driver berbeda.

Alur restore pada project terpisah (`restore_dc`):

1. Mulai `postgres` saja, lalu jalankan job `restore` untuk paket `storage=s3`. Kelima database dipulihkan dan volume `drawings-files` tidak disentuh.
2. Salin replika Drawing dari R2 atau OneDrive ke volume `drawings-files` project drill yang masih kosong. Pertahankan struktur `files/<tahun>/<id>.<ext>` beserta thumbnail dan tetapkan kepemilikan `1000:1000` (UID `worker` milik `plant-worker`).
3. Jalankan rekonsiliasi file Drawing dan, setelah layanan runtime + `meilisearch` aktif, bangun ulang indeks pencarian:

```bash
"${restore_dc[@]}" up -d --wait postgres
"${restore_dc[@]}" --profile restore run --rm --no-deps restore "$ARCHIVE"
# salin replika Drawing ke volume drawings-files project restore (chown 1000:1000)
"${restore_dc[@]}" --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash
# setelah meilisearch & runtime aktif:
"${restore_dc[@]}" --profile ops run --rm --no-deps search-ops ops search reindex
```
