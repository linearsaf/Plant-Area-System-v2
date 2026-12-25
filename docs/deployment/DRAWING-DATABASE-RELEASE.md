# Runbook rilis dan operasi lanjutan Drawing Control

Panduan rilis pembaruan, perpindahan storage (`fs` → `s3`), dan impor massal **Legacy Drawing** untuk modul **Drawing Control** pada `/drawings`. Persyaratan fungsional: [PRD Drawing Control](../DRAWING-DATABASE-PRD.md); operasional harian: [OPERATIONS.md](../OPERATIONS.md#drawing-control-instalasi-upgrade-dan-operasi). Pada VPS produksi `tq-cmms.com`, selalu gunakan fungsi `dc` dari `.agents/skills/tq-cmms-ops/scripts/dc.sh` sesuai [runbook VPS](VPS-TQ-CMMS.md); contoh di bawah menulis `docker compose` secara umum.

Rilis hanya dari full commit SHA di `origin/main` yang lolos CI. Jangan memakai `down -v`, script reset uji, atau menempatkan file drawing perusahaan di dalam repositori Git.

## 1. Prasyarat dan konfigurasi

Drawing Control berjalan pada arsitektur backend Rust terpadu:

- **`drawings`** (`plant-drawings:<TAG>`): stateless Next.js UI shell untuk halaman `/drawings*` dan `/drawings/verify/:token` (nol koneksi PostgreSQL, `512m` RAM di VPS).
- **`plant-worker`** (`plant-worker:<TAG>`): pemilik API `/drawings/api/*`, endpoint internal `/drawings/internal/verify/:token`, transaksi database `plant_drawings`, serta akses **baca-tulis (RW)** storage Drawing (`fs` volume `/data/drawings` UID `1000` `worker`, atau S3).
- **`drawings-renderer`** (`plant-drawings-renderer:<TAG>`): sidecar Rust (PDFium + `qpdf` + WebP) untuk kompresi/validasi PDF, optimasi gambar, QR stamp halaman 1, preview, dan tile; tanpa kredensial database dan hanya akses **baca saja (RO)** ke origin storage (`fs :ro` atau S3 `GetObject`).
- **`drawings-ops`** (profile `ops`, berbagi image `plant-worker`): CLI operator `ops drawings {reconcile, storage-copy, import-legacy}`.

Variabel environment utama di `.env`:

```dotenv
DRAWINGS_DB_PASSWORD=<random hex 64>
DRAWINGS_STORAGE_DRIVER=fs          # atau s3
DRAWINGS_MAX_PDF_MB=25
DRAWINGS_PDF_COMPRESSION=on
```

Bila memakai driver `s3`, isi `DRAWINGS_S3_ENDPOINT`, `DRAWINGS_S3_REGION`, `DRAWINGS_S3_BUCKET`, `DRAWINGS_S3_ACCESS_KEY_ID`, `DRAWINGS_S3_SECRET_ACCESS_KEY`, `DRAWINGS_S3_FORCE_PATH_STYLE`, serta (disarankan) kredensial S3 baca saja terpisah `DRAWINGS_RENDERER_S3_ACCESS_KEY_ID` dan `DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY` untuk `drawings-renderer`. Tambahkan `-f infra/deploy/compose.drawings-s3.yaml` (otomatis oleh `dc.sh` saat `DRAWINGS_STORAGE_DRIVER=s3`), yang menambahkan jaringan `egress` ke `plant-worker`, `drawings-renderer`, dan `drawings-ops`. Bucket wajib privat, versioning aktif, tanpa ACL publik.

Pastikan juga Nginx host (`infra/deploy/nginx-host.https.conf`) memiliki blok `location = /drawings/api/uploads` dengan `client_max_body_size 30m` dan `proxy_read_timeout 120s`.

## 2. Rilis pembaruan Drawing Control

Ikuti urutan rilis standar pada [runbook VPS §15](VPS-TQ-CMMS.md#15-upgrade-dan-rollback):

1. Kunci `OLD_SHA`/`OLD_TAG` dan verifikasi CI SHA target di `origin/main`.
2. Aktifkan maintenance, hentikan penulis, lalu buat dan verifikasi backup PostgreSQL (`plant-pg-*.tar`) beserta salinan offsite.
3. Checkout SHA target dan perbarui `RELEASE_TAG`. Build serial image yang terdampak — minimal `plant-worker`, `drawings-renderer`, dan `drawings` (atau ketujuh image `plant-*` bila paket bersama berubah).
4. Jalankan migrator:
   ```sh
   docker compose up --no-deps --force-recreate --exit-code-from migrate migrate
   ```
   Migrasi SQL berada di `services/migrations/drawings/` (dieksekusi `sqlx::migrate!`).
5. Start berurutan: `postgres` & `meilisearch` → `drawings-renderer` & `plant-worker` → 5 UI shell → `nginx` & `backup` (`--force-recreate nginx` bila `infra/nginx/default.conf.template` atau `drawings-headers.conf` berubah).
6. Jalankan smoke test (§3) sebelum menutup jendela maintenance.

## 3. Smoke test setelah rilis

1. `docker compose ps -a`: `plant-worker`, `drawings-renderer`, `drawings`, `postgres`, `meilisearch`, dan `nginx` berjalan dan healthy.
2. Login lewat Beranda: kartu **Drawing Control** tampil sesuai hak akses; menu sesuai role UI (**Viewer**, **Drafter**, **Drafting SPV**, **Engineer (Checker)**, **Approver**, **Admin**).
3. **Pengelolaan**: master Discipline (Mechanical, Piping, Structural, Electrical, Instrumentation, Civil) tampil dan aktif.
4. Uji alur **Buat drawing** / **Unggah Legacy** (di lingkungan uji, atau buka satu **Released Drawing** yang sudah ada di produksi): pratinjau tile viewer (`drawings-renderer`), download/print, serta halaman publik `/drawings/verify/:token` (stempel QR **Released by / Released / Status: Released · Rev X**). Pastikan konsol browser bebas pelanggaran CSP.
5. Pengguna tanpa grant: `/drawings` → `403`, `/drawings/api/drawings` → `403` JSON; tanpa login → redirect ke login / `401` JSON.
6. Verifikasi konsistensi database terhadap storage file:
   ```sh
   docker compose --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash
   ```
   `missing`, `sizeMismatch`, dan `hashMismatch` wajib kosong (exit code `0`).
7. Verifikasi modul lain (Bag Filter, Consumable Room R22, Compressed Air Supply) tetap berjalan normal.

Catat hasil, SHA, dan waktu pada log rilis.

## 4. Rollback

- **Gagal sebelum migrasi atau migrasi aditif kompatibel:** kembalikan checkout dan `RELEASE_TAG` ke SHA sebelumnya, lalu start ulang `drawings-renderer`, `plant-worker`, dan `drawings` memakai image lama dengan `--no-deps`. Jangan menjalankan down migration otomatis dan jangan menghapus database maupun volume `drawings-files`.
- **Insiden akses mendesak:** Admin sistem (sesuai kebijakan `YOLO_ADMIN_EMAILS` / `ALLOW_PORTAL_ADMIN_APP_STATUS`) dapat menonaktifkan **Drawing Control** di **Katalog aplikasi** untuk menutup akses seluruh pengguna tanpa menghapus grant atau data sementara investigasi berlangsung.
- **Skema/data tidak kompatibel:** pertahankan maintenance, ambil backup kondisi terbaru, lalu ajukan perbaikan maju atau restore terencana ke target terpisah.

## 5. Pindah penyimpanan fs ke S3

1. Siapkan bucket S3 privat dengan versioning dan retensi; batasi trafik keluar (egress) hanya ke alamat penyedia object storage melalui firewall host.
2. Isi variabel `DRAWINGS_S3_*` di `.env` (serta kredensial baca saja `DRAWINGS_RENDERER_S3_ACCESS_KEY_ID` dan `DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY` untuk `drawings-renderer`), tetapi biarkan `DRAWINGS_STORAGE_DRIVER=fs` selama penyalinan.
3. Salin seluruh objek dari volume `fs` ke bucket S3 dan verifikasi SHA-256 readback (aman diulang; objek identik dilewati):

   ```sh
   docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
     run --rm --no-deps drawings-ops ops drawings storage-copy --dry-run

   docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
     run --rm --no-deps drawings-ops ops drawings storage-copy
   ```

   (`infra/deploy/compose.drawings-s3.yaml` menambahkan jaringan `egress` ke `plant-worker`, `drawings-renderer`, dan `drawings-ops` tanpa membuka port host.)

4. Ubah `DRAWINGS_STORAGE_DRIVER=s3` di `.env`, lalu recreate **`plant-worker`** dan **`drawings-renderer`** agar keduanya beralih ke S3 (UI shell `drawings` bersifat stateless dan tidak mengakses storage langsung):

   ```sh
   docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml \
     up -d --no-deps --wait drawings-renderer plant-worker
   ```

   (Di VPS, setelah `DRAWINGS_STORAGE_DRIVER=s3` ditulis ke `.env`, fungsi `dc` dari `scripts/dc.sh` otomatis menyertakan `compose.drawings-s3.yaml`, sehingga cukup `dc up -d --no-deps --wait drawings-renderer plant-worker`.)

5. Jalankan rekonsiliasi dengan driver `s3` dan pastikan bersih (exit `0`):

   ```sh
   docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
     run --rm --no-deps drawings-ops ops drawings reconcile --hash
   ```

6. Pertahankan volume `drawings-files` sebagai cadangan sampai backup/offsite bucket (`tq-cmms-drawings-offsite`) terbukti berjalan normal.

## 6. Impor arsip Legacy Drawing

Untuk impor massal arsip **Legacy Drawing** (mis. dokumentasi lama). Jalankan setelah go-live, setelah driver `s3` aktif dan `ops drawings reconcile --hash` bersih. Folder impor disiapkan di luar repositori (mis. `/srv/legacy-import`) dan tidak pernah di-commit ke Git:

| Isi folder        | Keterangan                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `manifest.csv`    | Satu baris per drawing: `number`, `title`, `hac` (HAC utama), `hac_all` (semua HAC dipisah `\|`; selain HAC utama menjadi HAC/SAC lain), `revision_no`, `discipline`, `drawn_by`, `legacy_note`, `description`, `page_count`, `output_pdf` |
| `conversion.csv`  | Hasil konversi per drawing: `number`, `output_pdf`, `status`, `detail`, `pages`, `size`, `sha256`                                                                                                                                          |
| `pdf/<nomor>.pdf` | Satu PDF per drawing, sudah diverifikasi terhadap sumbernya dan valid (≤ `DRAWINGS_MAX_PDF_MB`, tidak terenkripsi, lolos validasi stamp)                                                                                                   |

**Izin UID 1000 (`worker`).** Container `drawings-ops` (image `plant-worker`) berjalan sebagai `USER worker` (UID `1000`, GID `1000`). Pastikan direktori `/srv/legacy-import` beserta seluruh isinya dapat dibaca oleh UID `1000`, dan bila memakai `--report <file>` (atau menulis `import-report.csv` di folder laporan terpisah), pastikan direktori tujuan laporan dapat ditulis oleh UID `1000`.

Langkah eksekusi:

1. Pastikan setiap nilai `discipline` di `manifest.csv` terdaftar dan aktif di master Discipline (**Pengelolaan**), lalu catat ID dan nama akun pengunggah (**Admin** atau **Drafting SPV**, `--uploader-role admin|leader`) dari **Kelola akses**. Pengunggah menjadi owner dan **Uploaded by**; **Drawn by** diambil dari kolom `drawn_by`.
2. Ambil dan verifikasi backup PostgreSQL sebelum impor, lalu salin folder impor ke host.
3. Jalankan `--dry-run` terlebih dahulu (tidak menulis ke database maupun storage; memeriksa aturan isian, file, hash, master Discipline, dan nomor yang sudah dipakai; tersedia juga `--offline` untuk validasi paket tanpa koneksi DB):

   ```sh
   docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
     run --rm --no-deps -v /srv/legacy-import:/import:ro \
     drawings-ops ops drawings import-legacy \
       --dir /import \
       --uploader-id <id> \
       --uploader-name "<nama>" \
       --uploader-role admin \
       --dry-run
   ```

4. Jalankan impor bertahap di luar jam kerja, mulai dari sebagian kecil (`--limit 100`, atau nomor tertentu dengan `--only a,b`), lalu seluruhnya (hapus `--dry-run`; tambahkan mount writable bila ingin menyimpan laporan dengan `--report /reports/import-report.csv`). Impor aman diulang: nomor aktif yang sudah ada dilewati sehingga proses yang terputus cukup dijalankan kembali. Secara default setiap PDF melewati kompresi lewat `drawings-renderer`; tambahkan `--no-compress` bila arsip PDF sudah dioptimalkan sebelumnya.
5. Periksa laporan hasil impor: jumlah `failed` harus `0`. Jalankan rekonsiliasi file dan reindex pencarian:

   ```sh
   docker compose -f compose.yaml -f infra/deploy/compose.drawings-s3.yaml --profile ops \
     run --rm --no-deps drawings-ops ops drawings reconcile --hash
   docker compose --profile ops run --rm --no-deps search-ops ops search reindex --target drawings
   ```

   Lalu periksa acak beberapa drawing di Library (badge **Legacy Drawing**, status **Released**, jumlah halaman, dan tile viewer).

Tabel `drawing_hacs` untuk HAC/SAC lain tercakup pada baseline SQL `services/migrations/drawings/0000_baseline.sql`. Nomor yang pernah diimpor lalu di-**Void** dapat diimpor ulang. Driver `fs` tidak dapat dipakai lewat `drawings-ops` untuk menulis file baru karena volume `drawings-files` dipasang read-only (`:ro`) pada service tersebut; file staged yang gagal dibersihkan otomatis oleh worker housekeeping setelah 24 jam.
