# Plant Area System v2

[![Platform checks](https://github.com/linearsaf/Plant-Area-System-v2/actions/workflows/ci.yml/badge.svg)](https://github.com/linearsaf/Plant-Area-System-v2/actions/workflows/ci.yml)

Platform web untuk operasi area pabrik: Portal, layanan Auth untuk single sign-on, dan empat aplikasi kerja, yaitu pencatatan Bag Filter, stok Consumable Room R22, Drawing Control, dan Compressed Air Supply.

Dibangun dengan Node.js 26, Next.js 16, React 19, Rust 1.100 (`plant-worker` + `drawings-renderer`), PostgreSQL 18, dan Nginx, lalu dijalankan sebagai layanan terpisah lewat Docker Compose.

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

| Aplikasi              | Path              | Fungsi                                                                                                 |
| --------------------- | ----------------- | ------------------------------------------------------------------------------------------------------ |
| Beranda (Portal)      | `/`               | Pintu masuk SSO, ringkasan tiap aplikasi, dan **Kelola akses** untuk akun, role, dan scope             |
| Auth                  | `/auth`           | Login, sesi, penggantian password, dan direktori pengguna internal                                     |
| Bag Filter            | `/bag-filter`     | Peta dan riwayat penggantian bag untuk enam equipment (561, 562, 421, 422, L61, L62)                   |
| Consumable Room       | `/consumables`    | Stok R22: Consume/Return, Penerimaan Picklist, riwayat, dan bukti cetak                                |
| Drawing Control       | `/drawings`       | Drawing Library, alur Check dan approval dengan stamp, revisi, Drawing Request, dan PDF viewer in-page |
| Compressed Air Supply | `/compressed-air` | Daily Inspection kompresor, air dryer dan tekanan pressure vessel, serta event breakdown               |

Tidak ada registrasi publik. Akun dibuat admin melalui **Kelola akses**, dan migrasi tidak membuat transaksi demo.

Akun dengan tepat satu modul operasional langsung masuk ke ringkasan modul tersebut setelah login atau saat membuka `/`. Akun multi-modul dan Admin sistem tetap memakai Beranda. Akun tanpa akses modul melihat petunjuk untuk menghubungi admin sistem dan membuka Profil saya.

Antarmuka semua aplikasi memakai design system yang sama (`@plant/ui`):

- Tombol tema di topbar dan form Auth: satu klik berganti **Terang/Gelap**. Pengunjung baru mengikuti tema perangkat; pilihan tersimpan di browser untuk seluruh aplikasi. Kembali ke **Sistem** melalui Profil → Preferensi tema.
- Sidebar yang dapat diciutkan, dashboard data aktual, pencarian cepat (**Ctrl/Cmd+K**), dan notifikasi aktivitas sesuai scope.
- Form pencatatan dalam sheet.
- Peta Bag Filter dengan skala umur lime–kuning–oranye–merah dan seleksi double ring yang tidak mengubah warna umur.

Acuan visual ada di [brief UI](docs/design/UI-REFRESH.md) dan [tema UI](docs/UI-THEME.md).

## Arsitektur

- **Gateway:** Nginx menerima HTTPS dan meneruskan tiap prefix path ke aplikasinya.
- **Aplikasi:** enam layanan Next.js yang dibangun dan dijalankan sebagai container terpisah.
- **Database:** satu server PostgreSQL 18 dengan database terpisah per domain (Auth, Bag Filter, Consumable Room R22, Drawing Control, Compressed Air Supply). Akses database, autentikasi, API backend, dan migrasi SQL (`sqlx::migrate!`) dikelola oleh service Rust `plant-worker`.
- **File drawing:** object storage lewat driver `fs` (volume `drawings-files`, bawaan) atau `s3` (S3-compatible).
- **Backup:** layanan `backup` di Compose; prosedurnya ada di [panduan operasional](docs/OPERATIONS.md).

Port saat menjalankan `pnpm dev` tanpa gateway: Portal 3000, Auth 3001, Bag Filter 3002, Consumables 3003, Drawings 3004, Compressed Air 3005.

## Struktur repositori

```text
apps/        Aplikasi Next.js: portal, auth, bag-filter, consumables, drawings,
             compressed-air
packages/    Package bersama: contracts, server, ui
services/    Workspace Rust: plant-worker, drawings-renderer, dan crate domain (plant-*)
infra/       Dockerfile, konfigurasi Nginx, PostgreSQL, dan MySQL untuk migrasi lama, override deployment
scripts/     Migrasi, bootstrap, runtime development, impor, dan tes operasi
tests/       Tes unit, integrasi, dan E2E (Playwright)
docs/        PRD, kontrak API, operasi, runbook deployment, dan brief desain
```

Edit package bersama langsung di `packages/*`. Jangan mengedit `node_modules/@plant/*`; pnpm menghubungkannya ke source workspace.

Ekspor lama tersimpan di `.arsip/` hanya pada workspace asal karena memuat data internal. Folder itu tidak diterbitkan ke GitHub.

## Prasyarat

| Kebutuhan | Versi                           |
| --------- | ------------------------------- |
| Node.js   | **26.12.1**                     |
| pnpm      | **12.14.0**                     |
| Docker    | Linux containers dengan Compose |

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

### Uji kandidat PostgreSQL

Runtime Auth, Bag Filter, R22, Drawing Control, dan Compressed Air Supply membaca DSN PostgreSQL dari `AUTH_DATABASE_URL`, `BAG_DATABASE_URL`, `CONSUMABLES_DATABASE_URL`, `DRAWINGS_DATABASE_URL`, dan `COMPRESSED_AIR_DATABASE_URL` sesuai layanan. Portal meminta identitas melalui `AUTH_INTERNAL_URL`. Compose menyediakan PostgreSQL pada jaringan privat dan menunggu migrasi sebelum aplikasi dimulai. Uji transfer memakai data sintetis pada Docker Engine lokal. [Panduan Compose, backup, dan restore PostgreSQL](docs/deployment/POSTGRESQL-OPERATIONS.md)

```sh
pnpm db:postgres:test
```

Uji memindahkan fixture MySQL ke lima database PostgreSQL, lalu memeriksa sesi, grant, login bersamaan, dan Workbench Auth. Uji Bag Filter mencakup replay batch lama, pencatatan 500 posisi, batas tahun WIB, ID pemasangan 64-bit, serta pembatalan dan audit. Uji R22 mencakup nomor dokumen lanjutan, rollback saat audit gagal, konversi SAP dan saldo 6 desimal, koreksi stok, serta impor saldo awal. Uji Drawing membaca rekaman yang ditransfer, meneruskan nomor Drawing Request, dan memeriksa pencarian, benturan nomor aktif, serta replay saat permintaan dikirim bersamaan.

### Runtime PostgreSQL

Gunakan Node dan pnpm yang dipin serta Docker Engine lokal aktif. Jalankan dari root workspace dengan profil development PostgreSQL yang baru.

```sh
pnpm dev:setup
pnpm dev:up
pnpm dev:status
pnpm dev:smoke
```

Buka **https://localhost:9443**. Sertifikat localhost bersifat self-signed dan belum dipercaya browser/OS, sehingga browser dapat menampilkan peringatan sertifikat.

**Login awal.** Email `developer@example.test` dan `BOOTSTRAP_PASSWORD` dalam `.deploy/dev/stack.env`, lalu wajib mengganti password. Setelah `pnpm dev:smoke` atau verifikasi awal dijalankan pada perangkat tersebut, kredensial development terakhir tersedia secara privat dalam `.deploy/dev/login.env`; lihat juga `.deploy/dev/DEV-HANDOVER.md`. Gunakan password terbaru Anda setelah menggantinya lagi.

**Runtime `plant-v2-dev`.**

- Memakai volume PostgreSQL baru dan kredensial sendiri. Binding loopback memakai HTTPS 9443, HTTP 9080, dan PostgreSQL 14306.
- Tidak memakai akun/data VPS atau database arsip `plant-v2-test`.
- Instalasi kosong menyiapkan admin, katalog aplikasi, enam equipment, lokasi R22, dan master discipline Drawing Control.
- Seluruh rahasia, sertifikat, dan generated override berada di `.deploy/dev/`, yang diabaikan Git dan Docker.
- Script menolak Docker context remote dan tidak memasang trust certificate ke OS.

**Perintah sehari-hari.**

| Perintah          | Fungsi                                                                                                                                                                |
| ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev:up`     | Menjalankan runtime. Diperlukan lagi setelah perubahan dependency atau migrasi, untuk membangun ulang tools dan menjalankan migrator                                  |
| `pnpm dev:down`   | Menghentikan runtime tanpa menghapus volume                                                                                                                           |
| `pnpm dev:status` | Menampilkan status layanan                                                                                                                                            |
| `pnpm dev:logs`   | Menampilkan log terakhir                                                                                                                                              |
| `pnpm dev:smoke`  | Memverifikasi SSO, keenam peta Bag Filter, Consumable Room, health dan rute Drawing Control, WebSocket HMR (`/…/_next/hmr`), tema, dan mobile terhadap `plant-v2-dev` |
| `pnpm dev:setup`  | Menyiapkan runtime. Setup ulang mempertahankan kredensial dan sertifikat                                                                                              |

Source `apps/*/app` dan `packages/*/src` mendukung hot reload.

`pnpm dev` menjalankan enam layanan Next.js langsung tanpa Compose. Lingkungan itu harus memasok env tiap layanan dan gateway HTTPS yang meneruskan prefix/host dengan konfigurasi setara; Compose adalah cara menjalankan SSO lengkap yang telah diuji. Script Node tidak memuat `.env` otomatis; gunakan `node --env-file=... --import tsx ...`.

Untuk MacBook, setup dapat diserahkan kepada Claude Code memakai [prompt development MacBook](docs/deployment/CLAUDE-CODE-MACBOOK.md), termasuk environment lokal, SSO HTTPS, hot reload, dan verifikasi.

## Pemeriksaan dan pengujian

Pemeriksaan yang aman dijalankan di mana saja:

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm check:export # opsional; memeriksa arsip jika tersedia di workspace lokal
```

Suite integrasi, E2E, dan operasi memerlukan lingkungan uji terpisah di bawah. Jangan menjalankannya terhadap database development atau arsip nyata.

### Lingkungan uji lokal terpisah

> [!WARNING]
> **Khusus PC sumber migrasi:** project `plant-v2-test` lama berisi data nyata dan tetap dibekukan sesudah cutover. Jangan menjalankan blok di bawah pada Docker Engine yang masih mempunyai project tersebut, termasuk dari clone lain: nama project dan sebagian port/nama container masih tetap dalam script uji. Suite lengkap dapat berjalan pada runner CI terpisah.

Environment pengujian memakai project Compose **plant-v2-test**, volume sendiri, HTTPS 8443, dan PostgreSQL pada loopback 13306. Fixture untuk migrasi historis memakai MySQL pada loopback 13307. Gunakan Docker Engine uji disposable.

```sh
node --import tsx scripts/prepare-test.ts
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml up -d --wait postgres mysql-legacy s3
node --env-file=.test-runtime/host.env --import tsx scripts/postgres-baseline.ts --seed
node --env-file=.test-runtime/host.env --import tsx scripts/bootstrap.ts
```

Untuk sertifikat localhost, hanya pada workspace pengujian yang belum mempunyai sertifikat organisasi:

```sh
docker run --rm -v "${PWD}/infra/certs:/certs" --entrypoint openssl mysql:8.4 req -x509 -newkey rsa:2048 -nodes -keyout /certs/tls.key -out /certs/tls.crt -days 7 -subj /CN=localhost -addext subjectAltName=DNS:localhost,IP:127.0.0.1
docker compose --env-file .test-runtime/stack.env -p plant-v2-test -f compose.yaml -f .test-runtime/compose.yaml up -d --build nginx backup
```

Buka **https://localhost:8443**. Sertifikat pengujian tidak dipercaya browser secara otomatis. Kredensial bootstrap lokal ada di `.test-runtime/stack.env`; file ini diabaikan version control.

Layanan `s3` memakai SeaweedFS untuk uji driver S3 Drawing Control.

### Suite integrasi, E2E, dan operasi

```sh
docker run --rm --network host --env-file .test-runtime/host.env -v "$PWD:/repo" -w /repo/services -e CARGO_TARGET_DIR=/tmp/cargo-target rust:1.100.1-bookworm cargo test --locked -p plant-worker --test critical_integration -- --ignored --test-threads=1
pnpm exec playwright install chromium
pnpm test:e2e
node --env-file=.test-runtime/host.env --import tsx scripts/test-operations.ts
node --env-file=.test-runtime/host.env --import tsx scripts/test-gateway-recovery.ts
```

- Suite browser mengubah password akun pilot menjadi nilai khusus fixture di `tests/e2e/platform.spec.ts`.
- Tes operasi memeriksa readiness saat PostgreSQL berhenti dan pulih, perilaku gateway saat Auth berhenti, persistensi data, serta restore ke project baru. Jalankan sesudah pengujian browser selesai.
- Laporan browser ada di `playwright-report/` dan screenshot di `test-results/`; keduanya lokal dan tidak dikomit.
- Untuk mengembalikan keadaan kosong, gunakan script reset hanya pada database uji lalu jalankan bootstrap lagi. Ini menghapus akun dan transaksi uji.

**Pemilihan tes browser di CI.** Typecheck, unit test, dan integration test selalu berjalan penuh. Untuk tes browser:

- Push ke `main` dan run manual (`workflow_dispatch`) menjalankan seluruh suite browser dan tes operasi.
- Push ke branch lain dan pull request hanya menjalankan spec untuk app yang berubah. Petanya ada di `specAreas` dalam [scripts/e2e-selection.ts](scripts/e2e-selection.ts).
- Perubahan pada kode bersama (`packages/ui`, `contracts`, `server`), Auth, Portal, `plant-worker`, `services/crates/plant-*`, `infra`, konfigurasi, atau path yang belum dipetakan selalu menjalankan seluruh suite.
- Perubahan yang hanya menyentuh dokumentasi atau unit/integration test melewati tes browser.
- Spec baru wajib ditambahkan ke `specAreas`; unit test `tests/unit/e2e-selection.test.ts` gagal bila ada spec yang belum dipetakan. Sebelum dipetakan pun, spec itu tetap ikut di setiap run.
- Halaman ringkasan run CI menampilkan spec yang dipilih beserta alasannya.

Hasil pemeriksaan aktual tiap rilis dicatat di [hasil validasi](docs/VALIDATION.md).

## Deployment

### Instalasi baru

1. Salin `.env.example` menjadi `.env`. Isi `PUBLIC_ORIGIN` dengan origin HTTPS tanpa trailing slash dan tentukan akun bootstrap. Buat nilai independen untuk tiap password database dan secret layanan dengan `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
2. Pasang sertifikat organisasi `infra/certs/tls.crt` dan private key `infra/certs/tls.key`. DNS hostname harus menunjuk ke server ini. Lindungi `.env`, key, dan folder backup dari akses pengguna lain.
3. Jalankan urutan berikut dari root repositori:

   ```sh
   docker compose build
   docker compose up -d --wait postgres
   docker compose up --no-deps --exit-code-from migrate migrate
   docker compose --profile setup run --rm bootstrap
   docker compose up -d --wait nginx backup
   docker compose ps
   ```

4. Buka `PUBLIC_ORIGIN`, login dengan akun bootstrap, dan ganti password sementara. Setelah itu buat akun dan scope melalui **Kelola akses**.
5. Hapus `BOOTSTRAP_PASSWORD` dari `.env` dan simpan password baru di pengelola password organisasi.

Akun bootstrap adalah admin sistem, admin Consumable Room, admin Drawing Control, serta admin Bag Filter untuk enam equipment. Ikuti runbook PostgreSQL untuk instalasi dari dump MySQL atau pemulihan backup. [Operasional PostgreSQL](docs/deployment/POSTGRESQL-OPERATIONS.md)

> [!CAUTION]
> Jangan memakai `docker compose down -v` pada deployment berisi data.

### VPS `tq-cmms.com`

VPS ini memakai **Nginx host yang sudah ada**. Runbook memakai override khusus agar gateway Docker hanya membuka port loopback dan tidak berebut port 80/443 dengan website lain.

| Keperluan                                | Panduan                                                                                                                                                    |
| ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Instalasi di VPS                         | [Runbook VPS](docs/deployment/VPS-TQ-CMMS.md) dan [handover OpenClaw](docs/deployment/OPENCLAW-HANDOVER.md)                                                |
| Membawa data aktual dari Docker lokal    | [Migrasi/backup restore](docs/deployment/DATABASE-LOCAL-TO-VPS.md) dan [prompt OpenClaw khusus database](docs/deployment/OPENCLAW-DATABASE-HANDOVER.md)    |
| Pengembangan PC/Mac sampai pembaruan VPS | [Alur development ke VPS](docs/deployment/DEVELOPMENT-TO-VPS.md)                                                                                           |
| Operasional harian oleh agen di VPS      | Skill [`tq-cmms-ops`](.agents/skills/tq-cmms-ops/SKILL.md) untuk agent CLI apa pun dan [setup agent](.agents/skills/tq-cmms-ops/references/setup-agent.md) |

Restore mempertahankan ketiga database, akun, dan izin; jalur ini tidak memakai bootstrap atau impor master ulang.

Setelah VPS live, folder `plant-area-system` pada PC tetap menjadi workspace aktif dan Mac memakai clone GitHub sendiri. Runtime dan database development dipisahkan dari arsip sumber migrasi dan produksi. Fitur dirilis melalui GitHub dan SHA yang lolos CI; workflow CI saat ini belum mempunyai job deploy otomatis.

### Memperbarui satu aplikasi

Build terpisah per aplikasi:

```sh
pnpm --filter @plant/portal build
pnpm --filter @plant/auth build
pnpm --filter @plant/bag-filter build
pnpm --filter @plant/consumables build
pnpm --filter @plant/drawings build # menyalin aset PDF.js ke apps/drawings/public/pdfjs/ (tidak dikomit)
```

Dockerfile menerima `--build-arg APP=portal|auth|bag-filter|consumables|drawings|compressed-air`. Untuk memperbarui satu aplikasi, build image baru lalu jalankan `docker compose up -d --no-deps bag-filter` (sesuaikan nama layanan). Pada VPS gunakan fungsi `dc` dan override produksi sesuai runbook. Simpan image/tag lama untuk rollback.

### Sebelum go-live

- Hostname dan sertifikat organisasi.
- Rahasia deployment.
- Salinan backup di luar host.
- Uji orientasi oleh operator.
- Restore drill pada server tujuan.

## Panduan per aplikasi

### Bag Filter

Admin Bag Filter dalam cakupan equipment dapat [membatalkan record penggantian yang salah](docs/BAG-FILTER-CANCELLATION.md). Fitur ini memerlukan migrasi Bag Filter `0003_batch_cancellations`; baca prosedur upgrade/rollback pada [panduan operasional](docs/OPERATIONS.md).

### Consumable Room v1.1 (R22)

Satu stok R22 pada `/consumables`, tanpa pengelolaan lokasi. Rak tetap opsional.

- Consume/Return memakai HAC/SAC wajib dan keranjang multi-item persisten.
- Penerimaan Picklist mendukung konversi SAP → satuan terkecil R22 serta bukti cetak bernomor.
- Role Viewer, Client, R22 Cashier, dan Admin mengatur tindakan; semua grant melihat stok dan riwayat yang sama.

Mulai dari [PRD R22](docs/CONSUMABLE-ROOM-PRD.md), [kontrak API](docs/API.md), serta [upgrade R22 dan handover OpenClaw](docs/deployment/R22-UPGRADE.md). Migrasi aditif `0002`/`0003` mempertahankan master dan history. Preflight menolak data yang perlu digabungkan dan tidak mereset database. Produksi harus diperbarui melalui SHA teruji dan checkpoint backup/maintenance.

```sh
pnpm consumables:import-naming /private/naming.csv --dry-run
pnpm consumables:import-naming /private/naming.csv --apply
pnpm consumables:reconcile
```

Impor master tidak membawa saldo SAP. Saldo R22 dikonfirmasi melalui hitung fisik; detail format CSV dan aturan replay ada di runbook R22.

### Drawing Control v1

Aplikasi kelima pada `/drawings`:

- Drawing Library, Buat drawing, dan Unggah Legacy.
- Draft Review, Technical Check, dan Approval dengan stamp di halaman 1.
- Revisi baru tanpa mematikan Released Drawing yang berlaku.
- Drawing Request, Tugas saya, notifikasi in-app, dan ringkasan.
- PDF viewer in-page dengan tile Rust untuk revisi mobile dan PDF berat di desktop, serta PDF.js untuk PDF desktop ringan, staged upload, dan fallback.

Role Viewer, Drafter, Drafting SPV, Engineer (Checker), Approver, dan Admin diberikan lewat **Kelola akses**. Pembuat drawing tidak dapat memutus Draft Review, Technical Check, atau Approval atas drawing sendiri.

Persyaratan ada di [PRD Drawing Control](docs/DRAWING-DATABASE-PRD.md), kontrak di [API](docs/API.md#drawing-control-v1), operasi di [OPERATIONS](docs/OPERATIONS.md#drawing-database-instalasi-upgrade-dan-operasi), dan rilis di [runbook](docs/deployment/DRAWING-DATABASE-RELEASE.md).

Perintah operator:

```sh
pnpm drawings:reconcile --hash     # tabel file vs storage, read-only
pnpm drawings:storage-copy --dry-run
pnpm drawings:import-legacy --dir <folder> --dry-run --offline   # impor arsip Legacy Drawing
```

Impor arsip massal (`drawings:import-legacy`) membaca `manifest.csv`, `conversion.csv`, dan `pdf/` yang disiapkan di luar repositori, lalu membuat satu Legacy Drawing per baris lewat aturan yang sama dengan form Unggah Legacy. Langkah lengkap ada di [runbook](docs/deployment/DRAWING-DATABASE-RELEASE.md#6-impor-arsip-legacy-ready).

### Pencarian Meilisearch (`/admin?tab=search` & `Ctrl/Cmd+K`)

Portal, Consumable Room R22, dan Drawing Control memakai `meilisearch` (`v1.60.1`) sebagai indeks pencarian sekunder di jaringan privat untuk pencarian global `Ctrl/Cmd+K` serta daftar Material, Dokumen Stok, Drawing, dan Drawing Request, dengan fallback otomatis ke query PostgreSQL bila Meilisearch tidak aktif atau timeout.

- **Environment:** `MEILISEARCH_MASTER_KEY` wajib pada runtime Compose (loopback host `127.0.0.1:17700` untuk `dev:setup` dan `127.0.0.1:17701` untuk lingkungan uji).
- **Sinkronisasi & CLI:** Mutasi database menulis outbox transaksional lalu dikirim ke Meilisearch; reindex penuh zero-downtime tersedia lewat `pnpm search:reindex [--target=all|consumables|drawings]` dan pemeriksaan status lewat `pnpm search:status`.
- **Pengaturan admin:** Portal Admin dapat mengatur kebijakan typo, kamus sinonim ID↔EN, field aktif, stop words, tokenisasi, preset ranking, batas timeout, sandbox uji pencarian, dan reindex dari `/admin?tab=search`.

### Compressed Air Supply v1 (PR1)

Aplikasi keenam pada `/compressed-air`, di bawah Drawing Control pada sidebar:

- Daily Inspection per area dan tanggal: tekanan PV wajib dengan klasifikasi LOW/AT/ABOVE MIN, konteks Raw Mill dan Cooling Tower untuk RMK1/RMK2 Process, isian kompresor dan air dryer mengikuti status, draft otomatis, tinjau lalu kirim.
- Breakdown sebagai event: dibuka dari inspeksi, terbawa ke inspeksi berikutnya, progres, lalu Solved dengan tindakan dan waktu selesai.
- Master aset (10 area, 78 aset) dan audit untuk admin; koreksi inspeksi oleh admin membuat revisi baru.

Role Viewer, Inspector, dan Admin beserta pilihan area diberikan lewat **Kelola akses**. Migrasi data Google Sheets menyusul di PR3.

### Compressed Air Supply v1 (PR2: Visibility)

- **Dashboard** (`/compressed-air`): availability kompresor plant dan per area pada tanggal terpilih, breakdown aktif, cakupan inspeksi, Watchlist, kartu 10 area dengan status unit dan PV, serta panel trend.
- **Detail area** (`/compressed-air/areas/:area`) dan **detail unit** (`/compressed-air/equipment/:id`): roster, PV, temuan, konteks Raw Mill, riwayat bacaan, breakdown, Watchlist, meter event, dan aset terkait.
- **Trend** untuk running hours, Output CX, outlet air dryer, PDP, dan tekanan PV: rata-rata plant, per area, per unit, atau bandingkan semua unit, 7/30/90 hari atau rentang kustom.
- **Watchlist** (`/compressed-air/watchlist`): breakdown aktif, temuan inspeksi terhitung, dan item manual yang bisa dicatat, diperbarui, dan ditutup oleh Inspector/Admin.
- **History** (`/compressed-air/history`): bacaan terverifikasi dengan filter, dan export XLSX untuk bacaan, breakdown, Watchlist, dan trend (maks. 366 hari).
- **Master aset** untuk admin: versi threshold (hanya ditambah, tidak diedit), relasi kompresor ke air dryer, dan meter event (reset, penggantian, overhaul).

### Compressed Air Supply v1 (PR3: impor data lama dan hardening)

- **Impor data** (`/compressed-air/imports`, admin semua area): unggah CSV export Google Sheets lama, tinjau rekonsiliasi per tanggal, karantina beserta alasan, dan event breakdown, lalu pilih **Impor data** atau **Buang**. Aksi **Batalkan hasil impor** tersedia selama data operasional belum bergantung pada batch itu. Langkah go-live ada di [OPERATIONS](docs/OPERATIONS.md#impor-data-google-sheets-lama-go-live).
- Breakdown hasil impor diberi label "dari impor legacy"; waktu selesainya bertanda perkiraan.
- Mutasi yang ditolak (403/404) tercatat di Audit sebagai "Mutasi ditolak".
- `scripts/cas-load-test.ts`: uji beban 5 tahun data pada PostgreSQL sekali pakai.

Persyaratan ada di [PRD Compressed Air Supply](docs/COMPRESSED-AIR-PRD.md) dan kontrak di [API](docs/API.md#compressed-air-supply-v1-pr1). Isi `COMPRESSED_AIR_DB_PASSWORD` di `.env` sebelum menjalankan PostgreSQL. Job `migrate` membuat baseline dan seed master pada instalasi kosong. Migrasi dari MySQL mengikuti [prosedur transfer PostgreSQL](docs/deployment/POSTGRESQL-OPERATIONS.md#instalasi-dan-migrasi-skema).

## Dokumentasi

| Dokumen                                                 | Isi                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------- |
| [PRD v2](docs/PRD-v2.md)                                | Tujuan platform, akun dan akses, Bag Filter, dan arsitektur |
| [PRD Consumable Room](docs/CONSUMABLE-ROOM-PRD.md)      | Persyaratan Consumable Room R22                             |
| [PRD Drawing Control](docs/DRAWING-DATABASE-PRD.md)     | Persyaratan Drawing Control                                 |
| [PRD Compressed Air Supply](docs/COMPRESSED-AIR-PRD.md) | Persyaratan Compressed Air Supply dan asumsi PR1            |
| [Kontrak API](docs/API.md)                              | Endpoint dan bentuk data tiap aplikasi                      |
| [Tema UI](docs/UI-THEME.md)                             | Shell, komponen, peta bag, dan aturan kontras               |
| [Panduan operasional](docs/OPERATIONS.md)               | Topologi, health, backup, restore, dan prosedur upgrade     |
| [Runbook deployment](docs/deployment/)                  | VPS, migrasi database, R22, dan rilis Drawing Control       |
| [Rencana implementasi](docs/IMPLEMENTATION-PLAN.md)     | Struktur dan keputusan implementasi                         |
| [Audit](docs/AUDIT.md)                                  | Audit baseline dan penanganannya di v2                      |
| [Hasil validasi](docs/VALIDATION.md)                    | Pemeriksaan aktual per rilis                                |
| [Panduan agen](AGENTS.md)                               | Aturan kerja untuk agen AI di repositori ini                |

## Keamanan dan data

- Rahasia, sertifikat privat, dump, backup, dan data perusahaan tidak pernah masuk Git atau image. `.gitignore` dan `.dockerignore` mengatur pengecualiannya.
- CSV penamaan, katalog, PPTX, dump, serta arsip drawing perusahaan tetap privat di luar repositori.
- `.env`, `infra/certs/`, `.deploy/`, dan `.test-runtime/` hanya ada di mesin masing-masing.
- Script uji tidak boleh diarahkan ke produksi, dan suite integrasi tidak boleh dijalankan terhadap database development atau arsip nyata.
