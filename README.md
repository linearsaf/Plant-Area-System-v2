# Plant Area System v2

[![Platform checks](https://github.com/linearsaf/Plant-Area-System-v2/actions/workflows/ci.yml/badge.svg)](https://github.com/linearsaf/Plant-Area-System-v2/actions/workflows/ci.yml)

Platform web untuk operasi area pabrik: **Beranda** (Portal SSO) dan empat modul kerja operasional — pencatatan **Bag Filter**, stok **Consumable Room R22**, **Drawing Control**, dan **Compressed Air Supply** — ditopang oleh backend Rust terpadu (`plant-worker` + `drawings-renderer`).

Dibangun dengan Node.js 26, Next.js 16, React 19, Rust 1.100.1 (`plant-worker` + `drawings-renderer`), PostgreSQL 18.7, Meilisearch 1.60, dan Nginx, lalu dijalankan sebagai layanan terpisah lewat Docker Compose.

## Daftar isi

- [Aplikasi](#aplikasi)
- [Arsitektur](#arsitektur)
- [Struktur repositori](#struktur-repositori)
- [Prasyarat](#prasyarat)
- [Development lokal](#development-lokal)
- [Pemeriksaan dan pengujian](#pemeriksaan-dan-pengujian)
- [Deployment](#deployment)
- [Panduan per aplikasi](#panduan-per-aplikasi)
- [Dokumentasi](#dokumentasi)
- [Keamanan dan data](#keamanan-dan-data)

## Aplikasi

| Aplikasi              | Path              | Fungsi                                                                                                                        |
| --------------------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Beranda (Portal)      | `/`               | Pintu masuk SSO (termasuk `/auth/login` & `/auth/change-password`), ringkasan tiap modul, dan **Kelola akses**                |
| Bag Filter            | `/bag-filter`     | Peta dan riwayat penggantian bag untuk enam equipment (561, 562, 421, 422, L61, L62)                                          |
| Consumable Room       | `/consumables`    | Stok R22: Consume/Return, Penerimaan Picklist, riwayat, dan bukti cetak PDF                                                   |
| Drawing Control       | `/drawings`       | Drawing Library, alur **Draft Review**, **Technical Check**, dan **Approval** dengan stamp, revisi, Drawing Request, & viewer |
| Compressed Air Supply | `/compressed-air` | Daily Inspection kompresor, air dryer dan tekanan pressure vessel, event breakdown, Watchlist, trend, dan impor data lama     |

Tidak ada registrasi publik. Akun dibuat **Admin sistem** melalui **Kelola akses**, dan migrasi tidak membuat transaksi demo.

Akun dengan tepat satu modul operasional langsung masuk ke ringkasan modul tersebut setelah login atau saat membuka `/`. Akun multi-modul dan Admin sistem tetap memakai Beranda. Akun tanpa akses modul melihat petunjuk untuk menghubungi Admin sistem dan membuka Profil saya.

Antarmuka semua aplikasi memakai design system yang sama (`@plant/ui`):

- Tombol tema di topbar dan form login: satu klik berganti **Terang/Gelap**. Pengunjung baru mengikuti tema perangkat; pilihan tersimpan di browser untuk seluruh aplikasi. Kembali ke **Sistem** melalui Profil → Preferensi tema.
- Sidebar yang dapat diciutkan, dashboard data aktual, pencarian cepat (**Ctrl/Cmd+K**), dan notifikasi aktivitas sesuai scope.
- Form pencatatan dalam sheet.
- Peta Bag Filter dengan skala umur lime–kuning–oranye–merah dan seleksi double ring yang tidak mengubah warna umur.

Acuan visual ada di [brief UI](docs/design/UI-REFRESH.md) dan [tema UI](docs/UI-THEME.md).

## Arsitektur

- **Gateway:** Nginx menerima HTTPS, meneruskan halaman UI dan aset statis ke lima layanan Next.js, serta merutekan 100% API backend (`/api/*`, `/auth/api/*`, `/auth/manage/*`, dan seluruh `/<app>/api/*`) langsung ke `plant-worker`.
- **Frontend (5 stateless Next.js UI shell):** `portal`, `bag-filter`, `consumables`, `drawings`, dan `compressed-air` berjalan sebagai container terpisah tanpa koneksi PostgreSQL maupun API route lokal (`apps/auth` dan Better Auth telah dipensiunkan; lihat [ADR 0002](docs/adr/0002-native-rust-auth-replace-better-auth.md)).
- **Backend Rust (`services/`):**
  - `plant-worker`: pemilik tunggal lima pool PostgreSQL 18.7 (terbatas: `plant_auth <= 4`, 4 DB domain `<= 2`, total `<= 12/80`), autentikasi native Argon2id + sesi, seluruh API backend & YOLO Admin Workbench, migrator SQL (`sqlx::migrate!` di `services/migrations/`), background workers (Meilisearch outbox, preview warmer, housekeeping), export/parse Excel (`calamine`/`rust_xlsxwriter`), bukti PDF Typst, serta CLI operasional terpadu (`migrate`, `bootstrap`, `ops ...`).
  - `drawings-renderer`: sidecar media/PDF/tile stateless & DB-free (`pdfium-render`, `lopdf`, `qpdf`, `fast_image_resize`, `webp`) dengan akses baca-saja ke storage Drawing Control (`fs` `:ro` atau S3 `GetObject`).
- **Database & Pencarian:** satu server PostgreSQL 18.7 dengan lima database terpisah (`plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, `plant_compressed_air`) dan Meilisearch `v1.60.1` pada jaringan privat (fallback otomatis ke PostgreSQL bila Meilisearch nonaktif/timeout).
- **File drawing:** object storage lewat driver `fs` (volume `drawings-files`, bawaan) atau `s3` (S3-compatible); operasi tulis dimiliki `plant-worker`, operasi baca dimiliki `plant-worker` & `drawings-renderer`.
- **Backup:** layanan `backup` di Compose (`infra/postgres/backup.sh`); prosedurnya ada di [panduan operasional](docs/OPERATIONS.md) dan [operasional PostgreSQL](docs/deployment/POSTGRESQL-OPERATIONS.md).

Port saat menjalankan `pnpm dev` tanpa gateway: Portal 3000, Bag Filter 3002, Consumables 3003, Drawings 3004, Compressed Air 3005.

## Struktur repositori

```text
apps/        5 aplikasi Next.js (stateless UI shell): portal, bag-filter, consumables,
             drawings, compressed-air
packages/    3 package bersama TS: contracts (termasuk binding ts-rs di src/generated/),
             server, ui
services/    Workspace Rust (1.100.1, nol openssl-sys): plant-worker, drawings-renderer,
             6 crate domain (plant-common, plant-auth, plant-bag, plant-cas,
             plant-consumables, plant-drawings), dan migrasi SQL (services/migrations/)
infra/       Dockerfile, konfigurasi Nginx, PostgreSQL (init.sh & backup.sh),
             dan override deployment VPS/S3
scripts/     Runtime development, penyiapan/reset uji, dan tes operasi/gateway
tests/       Tes unit TS/UI/kontrak dan E2E (Playwright); tes integrasi DB berada di
             services/plant-worker/tests/
docs/        PRD, kontrak API, operasi, runbook deployment, ADR, dan brief desain
```

Edit package bersama langsung di `packages/*` dan logika domain backend di `services/crates/plant-*` atau `services/plant-worker/`. Jangan mengedit `node_modules/@plant/*`; pnpm menghubungkannya ke source workspace.

Ekspor lama tersimpan di `.arsip/` hanya pada workspace asal karena memuat data internal. Folder itu tidak diterbitkan ke GitHub.

## Prasyarat

| Kebutuhan | Versi                                                                 |
| --------- | --------------------------------------------------------------------- |
| Node.js   | **26.12.1**                                                           |
| pnpm      | **12.14.0**                                                           |
| Rust      | **1.100.1** (otomatis via Docker saat build/uji; opsional di host)    |
| Docker    | Linux containers dengan Compose (`>= 2.24.4` untuk override produksi) |

```sh
npm install --global pnpm@12.14.0
pnpm install --frozen-lockfile
```

<details>
<summary>Windows: aktivasi Node dan pnpm lokal workspace</summary>

Workspace Windows ini menyediakan runtime lokal `.tools/node-v26.12.1-win-x64/node.exe` (diabaikan version control). Launcher pnpm milik NVM dapat menghasilkan `error: CommandNotFound` jika pnpm belum tersedia pada versi Node yang aktif. Jalankan aktivasi pada setiap terminal PowerShell baru:

```powershell
. .\scripts\activate-dev.ps1
node --version
pnpm --version
```

Hasilnya harus Node `v26.12.1` dan pnpm `12.14.0`. Jika pnpm lokal belum terpasang, instal sekali dengan runtime lokal lalu ulangi aktivasi:

```powershell
& .\.tools\node-v26.12.1-win-x64\node.exe .\.tools\node-v26.12.1-win-x64\node_modules\npm\bin\npm-cli.js install --global --prefix .tools/pnpm pnpm@12.14.0 --allow-scripts=pnpm
. .\scripts\activate-dev.ps1
```

Aktivasi hanya mengubah PATH terminal tersebut dan mendahulukan runtime project. Instalasi Node/NVM global tetap dapat dipakai project lain.

</details>

## Development lokal

Gunakan Node dan pnpm yang dipin serta Docker Engine lokal aktif (berjalan pada Windows maupun macOS). Jalankan dari root workspace:

```sh
pnpm dev:setup
pnpm dev:up
pnpm dev:status
pnpm dev:smoke
```

Buka **https://localhost:9443**. Sertifikat localhost bersifat self-signed dan belum dipercaya browser/OS, sehingga browser dapat menampilkan peringatan sertifikat.

**Login awal.** Email `developer@example.test` dan `BOOTSTRAP_PASSWORD` dalam `.deploy/dev/stack.env`, lalu wajib mengganti password. Setelah `pnpm dev:smoke` atau verifikasi awal dijalankan pada perangkat tersebut, kredensial development terakhir tersedia secara privat dalam `.deploy/dev/login.env`; lihat juga `.deploy/dev/DEV-HANDOVER.md`. Gunakan password terbaru Anda setelah menggantinya lagi.

**Runtime `plant-v2-dev`.**

- Memakai volume PostgreSQL 18.7 baru dan kredensial sendiri. Binding loopback memakai HTTPS 9443, HTTP 9080, PostgreSQL 14306, dan Meilisearch 17700.
- Tidak memakai akun/data VPS atau database uji `plant-v2-test`.
- Instalasi kosong menyiapkan admin, katalog aplikasi, enam equipment Bag Filter, master R22, master discipline Drawing Control, serta 10 area / 78 aset Compressed Air Supply.
- Seluruh rahasia, sertifikat, dan generated override berada di `.deploy/dev/`, yang diabaikan Git dan Docker.
- Script menolak Docker context remote dan tidak memasang trust certificate ke OS.

**Perintah sehari-hari.**

| Perintah          | Fungsi                                                                                                                                                                      |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev:up`     | Menjalankan runtime. Diperlukan lagi setelah perubahan dependency, kode Rust, atau migrasi untuk membangun ulang image dev (`plant-worker`, `drawings-renderer`) & migrasi  |
| `pnpm dev:down`   | Menghentikan runtime tanpa menghapus volume                                                                                                                                 |
| `pnpm dev:status` | Menampilkan status layanan                                                                                                                                                  |
| `pnpm dev:logs`   | Menampilkan log terakhir                                                                                                                                                    |
| `pnpm dev:smoke`  | Memverifikasi SSO, keenam peta Bag Filter, Consumable Room, health dan rute Drawing Control & CAS, WebSocket HMR (`/…/_next/hmr`), tema, dan mobile terhadap `plant-v2-dev` |
| `pnpm dev:setup`  | Menyiapkan runtime. Setup ulang mempertahankan kredensial dan sertifikat                                                                                                    |

Source `apps/*/app` dan `packages/*/src` mendukung hot reload.

`pnpm dev` menjalankan lima layanan Next.js langsung tanpa Compose. Lingkungan itu harus memasok `PLANT_WORKER_URL` / `AUTH_INTERNAL_URL` serta gateway HTTPS dengan konfigurasi setara; Compose (`pnpm dev:up`) adalah cara menjalankan SSO lengkap yang telah diuji. Script Node tidak memuat `.env` otomatis; gunakan `node --env-file=... --import tsx ...`.

## Pemeriksaan dan pengujian

Pemeriksaan yang aman dijalankan di mana saja:

```sh
pnpm typecheck
pnpm test
pnpm format:check
pnpm build
pnpm check:export # opsional; memeriksa arsip jika tersedia di workspace lokal
```

Pemeriksaan Rust dan kontrak `ts-rs` (sebagaimana dijalankan di CI):

```sh
! grep -n 'openssl-sys' services/Cargo.lock
docker build --target builder -f services/drawings-renderer/Dockerfile services
docker build --target builder -f services/plant-worker/Dockerfile services
docker run --rm -v "$PWD:/repo" -w /repo/services -e CARGO_TARGET_DIR=/tmp/cargo-target -e TS_RS_EXPORT_DIR=/repo/packages/contracts/src/generated/ rust:1.100.1-bookworm \
  cargo test --locked -p plant-auth -p plant-bag -p plant-cas -p plant-consumables -p plant-drawings export_bindings_
```

Suite integrasi, E2E, dan operasi memerlukan lingkungan uji terpisah di bawah. Jangan menjalankannya terhadap database development atau arsip nyata.

### Lingkungan uji lokal terpisah

> [!WARNING]
> **Khusus PC sumber migrasi:** project `plant-v2-test` lama berisi data nyata dan tetap dibekukan sesudah cutover. Jangan menjalankan blok di bawah pada Docker Engine yang masih mempunyai project tersebut, termasuk dari clone lain: nama project dan sebagian port/nama container masih tetap dalam script uji. Suite lengkap dapat berjalan pada runner CI terpisah.

Environment pengujian memakai project Compose **plant-v2-test**, volume sendiri, HTTPS 8443, PostgreSQL pada loopback 13306, Meilisearch 17701, `drawings-renderer` 18081, `plant-worker` 18082, dan SeaweedFS S3 19000. Gunakan Docker Engine uji disposable.

```sh
node --import tsx scripts/prepare-test.ts
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml up -d --build --wait postgres s3 meilisearch drawings-renderer
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml build plant-worker
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml run --rm --no-deps migrate
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml --profile setup run --rm --no-deps bootstrap
WORKER_SEARCH_OUTBOX_ENABLED=off WORKER_PREVIEW_WARMER_ENABLED=off WORKER_HOUSEKEEPING_ENABLED=off \
  docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml up -d --no-build --no-deps --wait plant-worker
```

Untuk sertifikat localhost dan memulai gateway HTTPS (hanya pada workspace pengujian yang belum mempunyai sertifikat organisasi):

```sh
openssl req -x509 -newkey rsa:2048 -nodes -keyout infra/certs/tls.key -out infra/certs/tls.crt -days 7 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml up -d --build --wait nginx backup meilisearch
```

Buka **https://localhost:8443**. Sertifikat pengujian tidak dipercaya browser secara otomatis. Kredensial bootstrap lokal ada di `.test-runtime/stack.env`; file ini diabaikan version control.

Layanan `s3` memakai SeaweedFS untuk uji driver S3 Drawing Control.

### Suite integrasi, E2E, dan operasi

```sh
pnpm test:integration
pnpm exec playwright install chromium
pnpm test:e2e
node --env-file=.test-runtime/host.env --import tsx scripts/test-operations.ts
node --env-file=.test-runtime/host.env --import tsx scripts/test-gateway-recovery.ts
```

- Suite browser mengubah password akun pilot menjadi nilai khusus fixture di `tests/e2e/platform.spec.ts`.
- Tes operasi memeriksa readiness saat PostgreSQL berhenti dan pulih, perilaku gateway saat `plant-worker` berhenti, persistensi data, serta restore ke project baru. Jalankan sesudah pengujian browser selesai.
- Laporan browser ada di `playwright-report/` dan screenshot di `test-results/`; keduanya lokal dan tidak dikomit.
- Untuk mengembalikan keadaan kosong, gunakan `scripts/reset-test-data.ts` hanya pada database uji lalu jalankan `bootstrap` lagi. Ini menghapus akun dan transaksi uji.

**Pemilihan tes browser di CI.** Typecheck, unit test, Rust unit/contract test, dan integration test selalu berjalan penuh. Untuk tes browser:

- Push ke `main` dan run manual (`workflow_dispatch`) menjalankan seluruh suite browser dan tes operasi.
- Push ke branch lain dan pull request hanya menjalankan spec untuk app yang berubah. Petanya ada di `specAreas` dalam [scripts/e2e-selection.ts](scripts/e2e-selection.ts).
- Perubahan pada kode bersama (`packages/ui`, `contracts`, `server`), Portal, `plant-worker`, `services/crates/plant-*`, `infra`, konfigurasi, atau path yang belum dipetakan selalu menjalankan seluruh suite.
- Perubahan yang hanya menyentuh dokumentasi atau unit/integration test melewati tes browser.
- Spec baru wajib ditambahkan ke `specAreas`; unit test `tests/unit/e2e-selection.test.ts` gagal bila ada spec yang belum dipetakan. Sebelum dipetakan pun, spec itu tetap ikut di setiap run.
- Halaman ringkasan run CI menampilkan spec yang dipilih beserta alasannya.

## Deployment

### Instalasi baru

1. Salin `.env.example` menjadi `.env`. Isi `PUBLIC_ORIGIN` dengan origin HTTPS tanpa trailing slash dan tentukan akun bootstrap. Buat nilai independen untuk tiap password database dan secret layanan dengan `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
2. Pasang sertifikat organisasi `infra/certs/tls.crt` dan private key `infra/certs/tls.key`. DNS hostname harus menunjuk ke server ini. Lindungi `.env`, key, dan folder backup dari akses pengguna lain.
3. Jalankan urutan berikut dari root repositori:

   ```sh
   docker compose build
   docker compose up -d --wait postgres meilisearch
   docker compose up --no-deps --exit-code-from migrate migrate
   docker compose --profile setup run --rm bootstrap
   docker compose up -d --wait drawings-renderer plant-worker
   docker compose up -d --wait nginx backup
   docker compose ps
   ```

4. Buka `PUBLIC_ORIGIN`, login dengan akun bootstrap, dan ganti password sementara. Setelah itu buat akun dan scope melalui **Kelola akses**.
5. Hapus `BOOTSTRAP_PASSWORD` dari `.env` dan simpan password baru di pengelola password organisasi.

Akun bootstrap adalah Admin sistem, admin Consumable Room, admin Drawing Control, admin Compressed Air Supply (semua area), serta admin Bag Filter untuk enam equipment. Ikuti [Operasional PostgreSQL](docs/deployment/POSTGRESQL-OPERATIONS.md) untuk pemulihan backup dan restore drill.

> [!CAUTION]
> Jangan memakai `docker compose down -v` pada deployment berisi data.

### VPS `tq-cmms.com`

VPS ini memakai **Nginx host yang sudah ada**. Runbook memakai override khusus (`infra/deploy/compose.vps.yaml`) agar gateway Docker hanya membuka port loopback (`127.0.0.1:18080/18443`) dan tidak berebut port 80/443 dengan website lain.

| Keperluan                                | Panduan                                                                                                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instalasi & pemeliharaan di VPS          | [Runbook VPS](docs/deployment/VPS-TQ-CMMS.md)                                                                                                              |
| Backup, restore, & operasi PostgreSQL    | [Operasional PostgreSQL](docs/deployment/POSTGRESQL-OPERATIONS.md)                                                                                         |
| Pengembangan PC/Mac sampai pembaruan VPS | [Alur development ke VPS](docs/deployment/DEVELOPMENT-TO-VPS.md)                                                                                           |
| Rilis lanjutan & migrasi S3 Drawing      | [Rilis & storage Drawing Control](docs/deployment/DRAWING-DATABASE-RELEASE.md)                                                                             |
| Operasional harian oleh agen di VPS      | Skill [`tq-cmms-ops`](.agents/skills/tq-cmms-ops/SKILL.md) untuk agent CLI apa pun dan [setup agent](.agents/skills/tq-cmms-ops/references/setup-agent.md) |

Restore mempertahankan kelima database, akun, dan izin; jalur ini tidak memakai bootstrap atau impor master ulang.

Setelah VPS live, folder `plant-area-system` pada PC tetap menjadi workspace aktif dan Mac memakai clone GitHub sendiri. Runtime dan database development dipisahkan dari lingkungan uji dan produksi. Fitur dirilis melalui GitHub dan SHA di `main` yang lolos CI; workflow CI saat ini belum mempunyai job deploy otomatis.

### Memperbarui satu aplikasi atau service

Build terpisah per aplikasi Next.js:

```sh
pnpm --filter @plant/portal build
pnpm --filter @plant/bag-filter build
pnpm --filter @plant/consumables build
pnpm --filter @plant/drawings build # menyalin aset PDF.js ke apps/drawings/public/pdfjs/ (tidak dikomit)
pnpm --filter @plant/compressed-air build
```

`infra/Dockerfile` menerima `--build-arg APP=portal|bag-filter|consumables|drawings|compressed-air`. Service Rust dibangun terpisah melalui `services/plant-worker/Dockerfile` (`plant-worker`, juga dipakai `migrate`, `bootstrap`, `drawings-ops`, `search-ops`) dan `services/drawings-renderer/Dockerfile` (`drawings-renderer`). Untuk memperbarui satu layanan, build image baru lalu jalankan `docker compose up -d --no-deps <layanan>`. Pada VPS gunakan fungsi `dc` dari `.agents/skills/tq-cmms-ops/scripts/dc.sh`, build serial satu per satu, dan simpan tag image lama untuk rollback.

### Sebelum go-live

- Hostname dan sertifikat organisasi.
- Rahasia deployment.
- Salinan backup di luar host (offsite terenkripsi).
- Uji orientasi oleh operator.
- Restore drill pada target terpisah.

## Panduan per aplikasi

### Bag Filter

Admin Bag Filter dalam cakupan equipment dapat [membatalkan record penggantian yang salah](docs/BAG-FILTER-CANCELLATION.md). Prosedur backup/upgrade ada di [panduan operasional](docs/OPERATIONS.md).

### Consumable Room v1.1 (R22)

Satu stok R22 pada `/consumables`, tanpa pengelolaan lokasi. Rak tetap opsional.

- Consume/Return memakai HAC/SAC wajib dan keranjang multi-item persisten.
- Penerimaan Picklist mendukung konversi SAP → satuan terkecil R22 serta bukti cetak PDF (Typst melalui `GET /consumables/api/documents/:id/pdf`).
- Role Viewer, Client, R22 Cashier, dan Admin mengatur tindakan; semua grant melihat stok dan riwayat yang sama.

Mulai dari [PRD R22](docs/CONSUMABLE-ROOM-PRD.md), [kontrak API](docs/API.md), dan [panduan operasional](docs/OPERATIONS.md). Perintah operator melalui `plant-worker`:

```sh
docker compose run --rm --no-deps -v /srv/tq-cmms-private/catalog.json:/imports/catalog.json:ro plant-worker ops consumables import /imports/catalog.json --dry-run
docker compose run --rm --no-deps -v /srv/tq-cmms-private/catalog.json:/imports/catalog.json:ro plant-worker ops consumables import /imports/catalog.json --apply
docker compose run --rm --no-deps plant-worker ops consumables reconcile
```

Impor master tidak membawa saldo SAP. Saldo R22 dikonfirmasi melalui hitung fisik.

### Drawing Control v1

Modul pengendalian gambar teknik pada `/drawings`:

- Drawing Library, **Buat drawing**, dan **Unggah Legacy**.
- **Draft Review**, **Technical Check**, dan **Approval** dengan stamp & QR verifikasi di halaman 1.
- Revisi baru tanpa mematikan **Released Drawing** yang berlaku.
- Drawing Request, Tugas saya, notifikasi in-app, dan ringkasan.
- PDF viewer in-page dengan tile Rust (`drawings-renderer`) untuk revisi mobile dan PDF berat di desktop, serta PDF.js untuk PDF desktop ringan, staged upload, dan fallback.

Role **Viewer**, **Drafter**, **Drafting SPV**, **Engineer (Checker)**, **Approver**, dan **Admin** diberikan lewat **Kelola akses**. Pembuat drawing tidak dapat memutus Draft Review, Technical Check, atau Approval atas drawing sendiri.

Persyaratan ada di [PRD Drawing Control](docs/DRAWING-DATABASE-PRD.md), kontrak di [API](docs/API.md#drawing-control-v1), operasi di [OPERATIONS](docs/OPERATIONS.md#drawing-control-instalasi-upgrade-dan-operasi), dan rilis/storage di [runbook Drawing Control](docs/deployment/DRAWING-DATABASE-RELEASE.md).

Perintah operator (via profile `ops` pada `drawings-ops`, image `plant-worker`):

```sh
docker compose --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash
docker compose --profile ops run --rm --no-deps drawings-ops ops drawings storage-copy --dry-run
docker compose --profile ops run --rm --no-deps -v /srv/legacy-import:/imports:ro drawings-ops ops drawings import-legacy --dir /imports --dry-run --offline
```

Impor arsip massal (`ops drawings import-legacy`) membaca `manifest.csv`, `conversion.csv`, dan `pdf/` yang disiapkan di luar repositori, lalu membuat satu **Legacy Drawing** per baris lewat aturan yang sama dengan form **Unggah Legacy**. Langkah lengkap ada di [runbook Drawing Control](docs/deployment/DRAWING-DATABASE-RELEASE.md#6-impor-arsip-legacy-drawing).

### Pencarian Meilisearch (`/admin?tab=search` & `Ctrl/Cmd+K`)

Beranda, Consumable Room R22, dan Drawing Control memakai `meilisearch` (`v1.60.1`) sebagai indeks pencarian sekunder di jaringan privat untuk pencarian global `Ctrl/Cmd+K` serta daftar Material, Dokumen Stok, Drawing, dan Drawing Request, dengan fallback otomatis ke query PostgreSQL bila Meilisearch tidak aktif atau timeout.

- **Environment:** `MEILISEARCH_MASTER_KEY` wajib pada runtime Compose (loopback host `127.0.0.1:17700` untuk `dev:setup` dan `127.0.0.1:17701` untuk lingkungan uji).
- **Sinkronisasi & CLI:** Mutasi database menulis outbox transaksional lalu dikirim oleh background worker `plant-worker` ke Meilisearch; reindex penuh zero-downtime dan cek status tersedia via `search-ops` (image `plant-worker`):
  ```sh
  docker compose --profile ops run --rm --no-deps search-ops ops search status
  docker compose --profile ops run --rm --no-deps search-ops ops search reindex --target all
  ```
- **Pengaturan admin:** Admin sistem dapat mengatur kebijakan typo, kamus sinonim ID↔EN, field aktif, stop words, tokenisasi, preset ranking, batas timeout, sandbox uji pencarian, dan reindex dari `/admin?tab=search`.

### Compressed Air Supply v1

Modul pemantauan udara tekan pada `/compressed-air`, di bawah Drawing Control pada sidebar:

- **Daily Inspection** per area dan tanggal: tekanan PV wajib dengan klasifikasi LOW/AT/ABOVE MIN, konteks Raw Mill dan Cooling Tower untuk RMK1/RMK2 Process, isian kompresor dan air dryer mengikuti status, draft otomatis, tinjau lalu kirim.
- **Breakdown** sebagai event: dibuka dari inspeksi, terbawa ke inspeksi berikutnya, progres, lalu Solved dengan tindakan dan waktu selesai.
- **Dashboard, detail area, detail unit, trend, Watchlist, & History:** availability kompresor plant dan per area, breakdown aktif, cakupan inspeksi, kartu 10 area, trend running hours / Output CX / outlet air dryer / PDP / PV, Watchlist manual/otomatis, serta export XLSX (maks. 366 hari).
- **Master aset** untuk admin: 10 area, 78 aset, versi threshold (append-only), relasi kompresor ke air dryer, meter event (reset/penggantian/overhaul), koreksi inspeksi ber-revisi, dan audit log (termasuk mutasi ditolak 403/404).
- **Impor data lama (`/compressed-air/imports`, admin semua area):** unggah CSV UTF-8 atau Excel (`.xlsx`/`.xls`) export Google Sheets lama, tinjau rekonsiliasi per tanggal, karantina beserta alasan, dan event breakdown, lalu pilih **Impor data** atau **Buang** (aksi **Batalkan hasil impor** tersedia selama data operasional belum bergantung pada batch itu). Langkah go-live ada di [OPERATIONS](docs/OPERATIONS.md#impor-data-google-sheets-lama-go-live).

Role Viewer, Inspector, dan Admin beserta pilihan area diberikan lewat **Kelola akses**. Persyaratan ada di [PRD Compressed Air Supply](docs/COMPRESSED-AIR-PRD.md) dan kontrak di [API](docs/API.md#compressed-air-supply-v1-pr1). Isi `COMPRESSED_AIR_DB_PASSWORD` di `.env` sebelum menjalankan PostgreSQL; job `migrate` membuat baseline dan seed master pada instalasi kosong.

## Dokumentasi

| Dokumen                                                                | Isi                                                                                  |
| ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| [PRD v2](docs/PRD-v2.md)                                               | Tujuan platform, akun dan akses, Bag Filter, dan arsitektur                          |
| [PRD Consumable Room](docs/CONSUMABLE-ROOM-PRD.md)                     | Persyaratan Consumable Room R22                                                      |
| [PRD Drawing Control](docs/DRAWING-DATABASE-PRD.md)                    | Persyaratan Drawing Control                                                          |
| [PRD Compressed Air Supply](docs/COMPRESSED-AIR-PRD.md)                | Persyaratan Compressed Air Supply                                                    |
| [Kontrak API](docs/API.md)                                             | Endpoint dan bentuk data tiap aplikasi                                               |
| [Tema UI](docs/UI-THEME.md)                                            | Shell, komponen, peta bag, dan aturan kontras                                        |
| [Panduan operasional](docs/OPERATIONS.md)                              | Topologi, health, backup, restore, dan prosedur upgrade                              |
| [Runbook deployment](docs/deployment/)                                 | VPS `tq-cmms.com`, PostgreSQL, alur dev→VPS, dan Drawing Control                     |
| [ADR arsitektur](docs/adr/0001-two-rust-binaries-modular-workspace.md) | Keputusan arsitektur Rust workspace, auth native, sqlx, ts-rs, & ops                 |
| [Glosarium domain](GLOSSARY.md)                                        | Istilah baku lintas modul                                                            |
| [Panduan agen](AGENTS.md)                                              | Aturan kerja untuk agen AI di repositori ini                                         |
| [Arsip implementasi/audit/validasi](docs/IMPLEMENTATION-PLAN.md)       | Catatan historis baseline ([AUDIT](docs/AUDIT.md), [VALIDATION](docs/VALIDATION.md)) |

## Keamanan dan data

- Rahasia, sertifikat privat, dump, backup, dan data perusahaan tidak pernah masuk Git atau image. `.gitignore` dan `.dockerignore` mengatur pengecualiannya.
- CSV penamaan, katalog, PPTX, dump, serta arsip drawing perusahaan tetap privat di luar repositori.
- `.env`, `infra/certs/`, `.deploy/`, dan `.test-runtime/` hanya ada di mesin masing-masing.
- Script uji tidak boleh diarahkan ke produksi, dan suite integrasi tidak boleh dijalankan terhadap database development atau arsip nyata.
