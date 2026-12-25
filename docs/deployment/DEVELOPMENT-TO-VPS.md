# Pengembangan lokal sampai pembaruan VPS

> Pembaruan di VPS dijalankan oleh operator **Antigravity CLI (`agy`)** menggunakan skill [`tq-cmms-ops`](../../.agents/skills/tq-cmms-ops/SKILL.md). Prompt update pada §7 dikirim langsung ke operator.

Alur kerja produksi `tq-cmms.com`:

```text
Development lokal terisolasi → branch fitur → pengujian (TS + Rust) → push/PR
→ merge main → CI commit rilis lulus → operator deploy full SHA
→ pemeriksaan produksi → penerimaan pemilik
```

**Pembaruan membawa kode dan migrasi SQL yang telah direview. Database PostgreSQL VPS tetap menjadi sumber data produksi.**

Tooling development lokal tersedia melalui `scripts/dev.ts` dan perintah `pnpm dev:*`. Pekerjaan lokal tidak pernah menyentuh VPS. Panduan eksekusi di server mengacu pada [runbook VPS bagian 15](VPS-TQ-CMMS.md#15-upgrade-dan-rollback).

## 1. Pisahkan lingkungan lebih dahulu

| Lingkungan                                               | Tujuan                              | Aturan                                                                      |
| -------------------------------------------------------- | ----------------------------------- | --------------------------------------------------------------------------- |
| VPS `/opt/tq-cmms`, project `tq-cmms`                    | Produksi                            | Data operasional dan akun aktual; akses melalui `https://tq-cmms.com`       |
| Source di workspace PC `plant-area-system`               | Pengembangan kode                   | Workspace aktif untuk edit, validasi, dan commit                            |
| Runtime development `plant-v2-dev`                       | Pengujian fitur lokal               | Container, volume PostgreSQL, port, dan rahasia terisolasi (`.deploy/dev/`) |
| Lingkungan uji `plant-v2-test`                           | Integration, E2E, & tes operasi     | Docker Engine lokal terpisah/disposable (`127.0.0.1:8443` / `13306`)        |
| Workspace MacBook (mis. `~/Developer/plant-area-system`) | Pengembangan kode dan runtime lokal | Clone GitHub dengan dependency, konfigurasi, dan volume development sendiri |
| GitHub Actions                                           | Validasi otomatis                   | Runner dan database uji terpisah dengan fixture sintetis                    |

Pastikan Docker context menunjuk engine lokal perangkat (named pipe / unix socket), bukan engine VPS. Ikuti [Development lokal di README](../../README.md#development-lokal) untuk persiapan awal:

- Project Compose `plant-v2-dev` dengan volume PostgreSQL development sendiri (`plant-v2-dev_postgres-data`).
- Gateway HTTPS `https://localhost:9443`, HTTP loopback `9080`, PostgreSQL loopback `14306`, Meilisearch loopback `17700`.
- Seluruh binding host hanya `127.0.0.1`; `PUBLIC_ORIGIN=https://localhost:9443`.
- Rahasia, override Compose, dan sertifikat localhost tersimpan di `.deploy/dev/` (diabaikan Git/Docker).
- Mulai dengan data sintetis; jangan pernah memakai kredensial atau data produksi pada runtime development.

Jalankan `pnpm dev:setup`, lalu `pnpm dev:up` dari root workspace. `dev:up` membangun `plant-worker` dan image dev `plant-tools:dev`, menjalankan migrator `sqlx::migrate!` (`migrate --seed`), menjalankan `bootstrap` idempoten bila `users` masih kosong, lalu menyalakan `drawings-renderer`, `plant-worker`, `meilisearch`, **5 layanan Next.js stateless** (`portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`), dan gateway `nginx`.

> Layanan `apps/auth` sudah pensiun: autentikasi, API seluruh domain, migrasi, dan bootstrap kini ditangani oleh backend Rust `plant-worker`.

URL browser: **`https://localhost:9443`**. Akun awal `developer@example.test`; password sementara tersimpan privat di `.deploy/dev/stack.env` (`BOOTSTRAP_PASSWORD`) dan wajib diganti pada login pertama (lihat `.deploy/dev/DEV-HANDOVER.md`).

Perintah bantu:

- `pnpm dev:status` — status container `plant-v2-dev`.
- `pnpm dev:logs` — log 5 UI shell, `drawings-renderer`, `plant-worker`, `meilisearch`, dan `nginx`.
- `pnpm dev:smoke` — verifikasi smoke browser/API terhadap `https://localhost:9443`.
- `pnpm dev:down` — hentikan runtime tanpa menghapus volume.

`pnpm dev:up` memasang `apps/*/app` dan `packages/*/src` sebagai bind mount baca saja untuk hot reload Next.js di balik gateway HTTPS yang sama. Setelah perubahan dependency, kode Rust `services/`, atau migrasi SQL, jalankan `pnpm dev:up` ulang. Bila menjalankan Next.js langsung di host dengan `pnpm dev`, port yang dipakai adalah **`3000`** (`portal`), **`3002`** (`bag-filter`), **`3003`** (`consumables`), **`3004`** (`drawings`), dan **`3005`** (`compressed-air`), serta tetap membutuhkan `plant-worker`, `drawings-renderer`, PostgreSQL, dan gateway secara manual.

Pada PC Windows, jalankan `. .\scripts\activate-dev.ps1` pada setiap terminal PowerShell baru agar Node `26.12.1` dan pnpm `12.14.0` aktif.

### Lingkungan uji lokal (`plant-v2-test`)

Suite integrasi (`pnpm test:integration`), E2E (`pnpm test:e2e`), dan uji operasi (`scripts/test-operations.ts`, `scripts/test-gateway-recovery.ts`) memakai project `plant-v2-test` (PostgreSQL `127.0.0.1:13306`, HTTPS `8443`). Ikuti [Lingkungan uji lokal terpisah di README](../../README.md#lingkungan-uji-lokal-terpisah) sebelum menjalankannya, dan jangan pernah menghapus penanda `REAL-DATA-PRESENT.json` atau mengarahkan suite uji ke database berisi data nyata.

## 2. Kerjakan satu perubahan pada branch fitur

Mulai dari `main` terbaru dan buat branch fitur seperti `feat/consumables-export` atau `fix/bag-tooltip`. Edit source di `apps/*`, `packages/*`, dan `services/*` (crate `services/crates/plant-*`, binary `services/plant-worker/`, `services/drawings-renderer/`, serta migrasi SQL `services/migrations/`). Gunakan Node `26.12.1`, pnpm `12.14.0`, dan Rust `1.100.1` (`services/Cargo.toml`) sesuai pin repositori.

### Menyiapkan workspace MacBook pertama kali

Pasang Git, Node.js `26.12.1` sesuai arsitektur Mac, dan Docker (Linux containers + Compose):

```sh
mkdir -p "$HOME/Developer"
cd "$HOME/Developer"
git clone https://github.com/linearsaf/Plant-Area-System-v2.git plant-area-system
cd plant-area-system
npm install --global pnpm@12.14.0
pnpm install --frozen-lockfile
```

Ikuti [Development lokal di README](../../README.md#development-lokal) untuk membuat `.deploy/dev/` dan volume PostgreSQL development Mac secara terpisah. Jangan menyalin `node_modules`, `.deploy`, `.test-runtime`, `.env`, atau data privat antar perangkat.

### Berpindah PC → Mac → PC

GitHub menyinkronkan **kode yang sudah di-commit** (bukan file ignored, database lokal, atau sesi browser):

```sh
# Push branch dari perangkat aktif
git push -u origin feat/consumables-export

# Pertama kali di perangkat tujuan
git fetch origin
git switch --track origin/feat/consumables-export
git pull --ff-only
pnpm install --frozen-lockfile

# Perpindahan berikutnya
git status
git switch feat/consumables-export
git pull --ff-only
pnpm install --frozen-lockfile
```

Gunakan `--ff-only` (tanpa force push/reset bila riwayat berbeda). Jangan menyinkronkan workspace kode lewat OneDrive; OneDrive `backup-vps` dikhususkan untuk backup offsite terenkripsi.

## 3. Verifikasi sebelum rilis

Pemeriksaan TypeScript / Next.js dari root workspace:

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm format:check
pnpm build
```

Pemeriksaan Rust & kontrak bersama (wajib bila menyentuh `services/` atau `@plant/contracts`):

- Unit test Rust terkunci: `cargo test --locked` di direktori `services/` (atau melalui container `rust:1.100.1-bookworm`).
- **Nol `openssl-sys`:** pastikan tidak ada dependensi `openssl-sys` pada `services/Cargo.lock` (TLS memakai `rustls`).
- **Nol drift `ts-rs`:** pastikan hasil generate DTO TypeScript di `packages/contracts/src/generated/` sinkron dengan struct Rust tanpa diff tersisa.
- **Integrasi PostgreSQL:** jalankan `pnpm test:integration` terhadap runtime uji `plant-v2-test` (mengeksekusi `cargo test --locked -p plant-worker --test critical_integration -- --ignored --test-threads=1` melalui Docker `rust:1.100.1-bookworm`).
- Untuk perubahan skill operasional VPS (`.agents/skills/tq-cmms-ops/`), jalankan self-test `health-check.test.py`, `health-report.test.sh`, `notify.py --self-test`, dan `postgres-backup.test.py`.

Tambahkan verifikasi sesuai perubahan: UI tema terang/gelap & desktop/mobile, izin/scope & idempotensi API, serta migrasi SQL pada data existing. Setelah PR di-merge ke `main`, verifikasi CI lulus untuk **full SHA di `main`** yang akan dirilis.

Workflow `.github/workflows/ci.yml` memverifikasi typecheck, format, unit TS & Rust, integrasi PostgreSQL, build container, E2E, operasi backup/restore, dan gateway recovery. Workflow ini tidak men-deploy otomatis ke VPS; deployment dilakukan operator menggunakan full SHA yang lulus CI.

## 4. Bedakan jenis pembaruan

| Jenis perubahan                                                    | Yang dibawa ke VPS                                                                            |
| ------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| UI satu aplikasi (`apps/<app>/`) tanpa perubahan shared/Rust/infra | Image UI shell terkait; periksa kompatibilitas kontrak API                                    |
| `packages/*` (`contracts`, `server`, `ui`)                         | Build serial image UI shell yang terdampak                                                    |
| `services/plant-worker` atau `services/crates/plant-*`             | Build `plant-worker` (otomatis mencakup `migrate`, `bootstrap`, `drawings-ops`, `search-ops`) |
| `services/drawings-renderer`                                       | Build `drawings-renderer`                                                                     |
| Struktur database (`services/migrations/<domain>/`)                | File migrasi SQL baru (dieksekusi `sqlx::migrate!` oleh `migrate`); uji pada data existing    |
| Konfigurasi/environment atau Nginx/Compose                         | Perubahan variabel env eksplisit (rahasia lama dipertahankan) & recreate `nginx` bila perlu   |

Seluruh perubahan skema database wajib berupa file migrasi SQL aditif baru di `services/migrations/{auth,bag_filter,compressed_air,consumables,drawings}/` yang dieksekusi `sqlx::migrate!` melalui job `migrate`. Jangan mengubah file migrasi yang sudah pernah diterapkan di produksi dan jangan memakai schema push langsung. Perubahan destruktif wajib memakai pola tambah dahulu → pindah pemakaian → hapus pada rilis terpisah.

Lihat [panduan update release](../../.agents/skills/tq-cmms-ops/references/update-release.md) untuk cakupan build dan urutan layanan.

## 5. Operator memperbarui VPS berdasarkan full SHA

Berikan full commit SHA di `origin/main` yang CI-nya lulus, ringkasan perubahan, kebutuhan migrasi/environment, cakupan aplikasi/service, dan jendela maintenance. Langkah eksekusi di VPS:

1. Periksa release aktif (`OLD_SHA`/`OLD_TAG`), kapasitas disk/RAM, image rollback `plant-*`, kebersihan working tree VPS, dan status backup/offsite.
2. Aktifkan maintenance domain dengan `maintenance.py on <menit> "<alasan>"` dan hentikan penulis (`nginx`, 5 UI shell, `plant-worker`, `drawings-renderer`, `backup`). Database PostgreSQL, volume data, Nginx host, dan website lain tetap terjaga.
3. Buat paket backup PostgreSQL pra-perubahan (`RUN_ONCE=true backup`), verifikasi dengan `postgres-backup.py verify`, dan jalankan/verifikasi offsite terenkripsi.
4. `git fetch origin` dan `git checkout --detach <FULL_SHA>`. Perbarui hanya `RELEASE_TAG` di `.env` (dan tambahkan variabel baru bila ada dalam catatan rilis) tanpa menimpa rahasia existing.
5. Gunakan fungsi `dc` dari `.agents/skills/tq-cmms-ops/scripts/dc.sh`. Build image yang dibutuhkan secara **serial** (satu per satu; maksimal 7 service unik: `plant-worker`, `drawings-renderer`, `portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`).
6. Jalankan job migrator (`dc up --no-deps --force-recreate --exit-code-from migrate migrate`) yang mengeksekusi `sqlx::migrate!` dan memverifikasi seed/checkpoint secara idempoten. Jangan menjalankan `bootstrap` atau menimpa database.
7. Start berurutan dengan `--no-deps --wait`: `postgres` & `meilisearch` → `drawings-renderer` & `plant-worker` → 5 UI shell (`portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`) → `nginx` & `backup`. Periksa healthcheck backend loopback, `pg_stat_activity`, dan `health-check.sh` sebelum membuka maintenance.
8. Nonaktifkan maintenance (`maintenance.py off`) untuk QA publik dan penerimaan pemilik: cek HTTPS publik, login/SSO, fitur yang berubah, dan website lain di host. Catat bukti aktual dan SHA aktif di `.deploy/ops-log/`.

## 6. Jika pembaruan gagal

Jika kegagalan terjadi sebelum migrasi atau skema tetap kompatibel mundur, kembalikan checkout dan `RELEASE_TAG` ke SHA sebelumnya lalu start layanan runtime berurutan memakai image lama dengan `--no-deps`. Jangan menjalankan down migration otomatis.

Jika skema atau data tidak lagi kompatibel dengan image lama, pertahankan maintenance, simpan backup keadaan terbaru, lalu pilih perbaikan maju atau restore terencana ke target terpisah setelah keputusan pemilik. Restore backup lama menghilangkan transaksi setelah titik backup sehingga memerlukan rekonsiliasi pemilik terlebih dahulu.

## 7. Prompt update untuk operator VPS

Ganti placeholder sebelum mengirim ke operator `agy`:

```text
Perbarui deployment tq-cmms.com ke full commit SHA: <FULL_SHA_YANG_CI_NYA_LULUS>.
Ringkasan perubahan: <RINGKASAN>.
Cakupan aplikasi/service/shared package: <CAKUPAN>.
Migrasi database/checkpoint: <TIDAK_ADA_ATAU_DAFTAR>.
Perubahan environment: <TIDAK_ADA_ATAU_NAMA_VARIABEL_TANPA_SECRET>.
Waktu maintenance: <JENDELA_YANG_DISETUJUI>.

Ikuti skill tq-cmms-ops, docs/deployment/VPS-TQ-CMMS.md §15, dan
docs/deployment/DEVELOPMENT-TO-VPS.md §5–6. Verifikasi CI SHA target di
origin/main, kebersihan working tree VPS, release aktif, kapasitas disk/RAM,
serta ketujuh image rollback plant-* sebelum perubahan.

Pertahankan database PostgreSQL produksi, volume, akun, hak akses, konfigurasi
domain/TLS, rahasia, serta tujuan offsite OneDrive yang aktif.
Jalankan backup PostgreSQL pra-perubahan, verifikasi dengan postgres-backup.py,
dan verifikasi salinan offsite terenkripsi.
Jangan menjalankan bootstrap, reset, down -v, atau docker system prune.

Aktifkan maintenance dengan maintenance.py, fetch/checkout SHA target, ubah
hanya RELEASE_TAG/env yang memang diperlukan, build serial, jalankan migrator
sqlx, dan start berurutan (postgres/meilisearch -> drawings-renderer/plant-worker
-> 5 UI apps -> nginx/backup).

Verifikasi backend loopback sebelum membuka maintenance, lalu QA publik dan
serahkan penerimaan fitur ke pemilik. Jika gagal, pertahankan data terbaru dan
ikuti rollback kompatibel tanpa down migration.

Laporkan SHA sebelum/sesudah, migrasi, backup/offsite, health, downtime,
hasil QA/SSO/fitur, serta langkah rollback. Jangan mencetak rahasia.
```

## 8. Referensi

- [Runbook VPS tq-cmms.com](VPS-TQ-CMMS.md)
- [Operasional sistem](../OPERATIONS.md)
- [Operasional PostgreSQL](POSTGRESQL-OPERATIONS.md)
- [Runbook Drawing Control](DRAWING-DATABASE-RELEASE.md)
- [Docker Compose — project name dan pembaruan container](https://docs.docker.com/compose/how-tos/project-name/)
- [Git — pull fast-forward](https://git-scm.com/docs/git-pull)
