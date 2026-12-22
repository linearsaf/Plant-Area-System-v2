# Runbook Soak Test, Pencatatan Log Fallback, & Penghapusan Kode/Dependency TypeScript Lama

Dokumen ini menjadi panduan standar pasca-migrasi **Strangler Fig Pattern (Phase 1.1–3.3)** untuk:
1. Memantau dan mencatat kejadian *fallback* Rust → TypeScript di VPS produksi (`/opt/tq-cmms`) selama masa *soak test*.
2. Menetapkan syarat kelulusan (*exit criteria*) sebelum kode dan dependency Node/TypeScript lama boleh dihapus.
3. Mengeksekusi penghapusan kode, dependency (`sharp`, `@cantoo/pdf-lib`, `qpdf`, `write-excel-file`), dan penurunan `mem_limit` secara bertahap per gelombang (*Cleanup Waves*) tanpa merusak produksi, CI, maupun tooling operasional.

> **Acuan terkait:** [Operasional produksi (`tq-cmms-ops`)](../../.agents/skills/tq-cmms-ops/SKILL.md), [Monitoring & Housekeeping](../../.agents/skills/tq-cmms-ops/references/housekeeping-monitoring.md), [Runbook VPS](VPS-TQ-CMMS.md), dan [Alur Development ke VPS](DEVELOPMENT-TO-VPS.md).

---

## 1. Peta Jalur Fallback & Indikator Kesehatan Rust

Selama masa *soak test*, aplikasi Next.js tetap membawa implementasi TypeScript lama sebagai jaring pengaman (*kill-switch*). Pemantauan tidak boleh hanya melihat satu grep karena ada **3 kelas sinyal** yang harus diperiksa:

### 1.1 Event Fallback Terstruktur (`console.warn` JSON di Container Next.js)

> **Catatan Phase 3.3 (Direct Nginx Cutover aktif di produksi):** Sejak `infra/nginx/default.conf.template` merutekan langsung 7 endpoint (`/api/search`, `/bag-filter/api/equipment/{code}/state`, `/bag-filter/api/dashboard`, `/bag-filter/api/portal-summary`, `/compressed-air/api/trends`, `/compressed-air/api/pressure-margins`, `/compressed-air/api/export/{kind}`) ke `plant_worker_upstream`, permintaan eksternal untuk ke-7 endpoint tersebut melewati Next.js (respons membawa header `X-Plant-Served-By: plant-worker`) dan bersifat **fail-closed (`502`/`503`)** bila `plant-worker` tidak tersedia. Event `cas.*.worker_fallback` dan `bag.*.worker_fallback` di bawah hanya akan muncul jika rute Nginx dikembalikan ke Next.js atau ada panggilan internal langsung ke service Next.js.

Seluruh event di bawah muncul ketika jalur Rust aktif (`=on`) di dalam proses Next.js, tetapi panggilan ke `drawings-renderer` atau `plant-worker` gagal/mengembalikan `503` sehingga permintaan diam-diam jatuh kembali ke jalur TypeScript:

| Container | Event Log | File Sumber | Dampak bila muncul | Kill-switch Rollback Instan |
| --- | --- | --- | --- | --- |
| `drawings` | `drawings.rust_image_fallback` | `packages/drawings-core/src/images.ts` | Konversi gambar jatuh ke `sharp` (libvips di Node) | `DRAWINGS_RUST_MEDIA=off` |
| `drawings` | `drawings.pdf_rust_fallback` | `packages/drawings-core/src/pdf-compress.ts` | Validasi/kompresi PDF jatuh ke `@cantoo/pdf-lib` + `sharp` + `qpdf` | `DRAWINGS_RUST_PDF_PIPELINE=off` |
| `drawings` | `drawings.stamp_rust_fallback` | `packages/drawings-core/src/approval.ts` | Pembuatan QR stamp Released Drawing jatuh ke `@cantoo/pdf-lib` + `qpdf` | `DRAWINGS_RUST_PDF_PIPELINE=off` |
| `compressed-air` | `cas.direct_export.worker_fallback` | `packages/compressed-air-core/src/history.ts` | Export Direct DB-to-XLSX jatuh ke jalur penyusunan baris di heap V8 | `CAS_RUST_DIRECT_EXPORT=off` |
| `compressed-air` | `cas.export.worker_fallback` | `packages/compressed-air-core/src/history.ts` | Penulisan `.xlsx` jatuh ke `write-excel-file/node` | `CAS_RUST_EXPORT=off` |
| `compressed-air` | `cas.trends.worker_fallback` | `packages/compressed-air-core/src/trends.ts` | Analitik tren Compressed Air jatuh ke komputasi TypeScript | `CAS_RUST_ANALYTICS=off` |
| `compressed-air` | `cas.pressure_margins.worker_fallback` | `packages/compressed-air-core/src/trends.ts` | Heatmap margin PV jatuh ke komputasi TypeScript | `CAS_RUST_ANALYTICS=off` |
| `bag-filter` | `bag.snapshot.worker_fallback` | `packages/bag-core/src/index.ts` | Snapshot peta equipment Bag Filter jatuh ke query/komputasi TS | `BAG_RUST_ANALYTICS=off` |
| `bag-filter` | `bag.dashboard.worker_fallback` | `packages/bag-core/src/insights.ts` | Dashboard insights Bag Filter jatuh ke komputasi TS | `BAG_RUST_ANALYTICS=off` |
| `bag-filter` | `bag.portal_summary.worker_fallback` | `packages/bag-core/src/insights.ts` | Ringkasan Beranda Bag Filter jatuh ke komputasi TS | `BAG_RUST_ANALYTICS=off` |

**Event sekunder (hanya muncul jika jalur fallback Node sudah terpakai atau outbox gagal):**
- `drawings`: `drawings.pdf_reimg_failed`, `drawings.pdf_compress_fallback`, `drawings.pdf_qpdf_unavailable`, `drawings.pdf_qpdf_failed`.
- `drawings` / `consumables`: `search.outbox.flush_failed` (hanya muncul bila `SEARCH_OUTBOX_IN_APP=on`).

### 1.2 Indikator *Silent Fallback* & Degradasi Sidecar Rust

Beberapa jalur di Node melakukan fallback tanpa `console.warn` khusus (misalnya `tryEnsureViaOrigin` → `PUT /internal/documents/{sha256}`, `warmRendererPreview` → antrean in-memory, `validatePdf` / `suggestStampPlacementForFile` → `@cantoo/pdf-lib`). Oleh karena itu, audit **wajib** ikut memeriksa sisi sidecar Rust dan antrean PostgreSQL:

| Sumber | Pola / Query Pemeriksaan | Arti Temuan |
| --- | --- | --- |
| Log `drawings-renderer` | `origin storage read failed\|origin storage stream aborted\|request failed\|/ensure.*request rejected\|qpdf.*failed\|qpdf timed out\|cache io failed\|STORAGE_UNAVAILABLE\|DIRECT_STORAGE_DISABLED\|PDF_PIPELINE_FALLBACK\|IMAGE_MEMORY_LIMIT\|PDF_PIPELINE_BUSY` | Kegagalan direct storage `:ro` (memicu *silent fallback* `PUT` 25 MiB dari `drawings`), `lopdf` tidak kompatibel (`PDF_PIPELINE_FALLBACK`), kegagalan `qpdf`, batas memori gambar (`>160 MiB` decoded), atau antrean penuh (`503`). |
| Log `plant-worker` | `request failed\|readiness check failed\|enqueue_preview_warm failed\|SQL query failed\|typst.*not found\|failed to spawn typst\|cleanup failed\|preview warm dropped permanently\|preview warm retry scheduled\|outbox flush failed\|outbox claim_batch failed\|WORKER_BUSY` | Error SQL runtime, kegagalan Typst PDF bukti R22, kegagalan housekeeping staged files, atau kegagalan worker Meilisearch/preview warmer. |
| Log `consumables` | `PDF_DISABLED\|WORKER_UNAVAILABLE` | Fitur unduh PDF bukti R22 gagal atau dimatikan lewat `CONSUMABLES_RUST_PDF=off`. |
| PostgreSQL `plant_drawings` | Jumlah & umur baris `search_outbox` serta `preview_warm_jobs` (`attempts > 0` atau menumpuk `> 5 menit`) | Menandakan worker Meilisearch atau preview warmer macet / tertinggal. |
| PostgreSQL `plant_consumables` | Jumlah & umur baris `search_outbox` (`attempts > 0` atau menumpuk `> 5 menit`) | Menandakan sinkronisasi Meilisearch Consumables macet. |
| PostgreSQL `pg_stat_activity` | Jumlah koneksi dengan `application_name = 'plant-worker'` | Wajib `<= 2` per DB (`<= 8` total untuk 4 DB); total cluster wajib aman di bawah `max_connections=80`. |

### 1.3 Switch Background Worker (Bukan Fallback Otomatis)

Dua switch berikut dikendalikan lewat env di Compose produksi (`off` secara default karena sudah diambil alih `plant-worker`):
- `SEARCH_OUTBOX_IN_APP=off` (`drawings`, `consumables`) — nyalakan `on` hanya bila `plant-worker` dimatikan sementara.
- `DRAWINGS_IN_APP_CLEANUP=off` (`drawings`) — nyalakan `on` hanya bila housekeeping terjadwal `plant-worker` dimatikan sementara.
- `DRAWINGS_RUST_DIRECT_STORAGE=on` (`drawings`) — ubah ke `off` untuk memaksa `PUT /internal/documents/{sha256}` bila volume `:ro` atau kredensial S3 read-only bermasalah.
- `DRAWINGS_RUST_WARMER=on` (`drawings`) — ubah ke `off` untuk kembali ke antrean preview in-memory (maks 20).
- `CONSUMABLES_RUST_PDF=on` (`consumables`) — ubah ke `off` bila Typst bermasalah; pengguna diarahkan memakai tombol **Cetak** browser (`window.print()`).

---

## 2. Prosedur Pencatatan Log Fallback di VPS (Masa Soak Test)

Semua aktivitas pencatatan di VPS bersifat **read-only terhadap layanan/database** dan hanya menulis catatan operasional privat di `.deploy/ops-log/` (sudah diabaikan Git/Docker):

1. **Jadwal audit:**
   - **Hari ke-1 s.d. ke-3 setelah deploy:** 1× per hari (sore hari WIB setelah jam kerja operasional).
   - **Hari ke-4 s.d. ke-14:** minimal setiap 2–3 hari sekali, plus 1× audit penutupan pada akhir hari ke-14.
2. **File pencatatan privat di VPS:**
   - Ringkasan terstruktur di `.deploy/ops-log/YYYY-MM.md` (format standar skill `tq-cmms-ops`).
   - Tabel pelacak kumulatif khusus soak test di `.deploy/ops-log/rust-soak-tracker.md` (`umask 077`), berisi tanggal/jam WIB, SHA/tag aktif, jumlah temuan per event fallback, status antrean `search_outbox` & `preview_warm_jobs`, RSS `drawings-renderer` / `plant-worker` / `drawings`, jumlah koneksi PG `plant-worker`, serta status `PASS / INVESTIGATE`.
3. **Aturan privasi log (batas keras):**
   - **Jangan pernah** menyalin isi payload dokumen, email pengguna, token, cookie, nama file sensitif, atau isi `.env` ke ops-log maupun chat. Catat hanya: nama event, kode error (`code`), timestamp WIB, frekuensi kejadian, `requestId` (jika ada), dan angka agregat/RSS.
4. **Eskalasi saat fallback > 0:**
   - Ambil ±20 baris konteks log `drawings-renderer` / `plant-worker` pada `requestId` / menit kejadian untuk mengetahui akar masalah (`IMAGE_MEMORY_LIMIT`, `PDF_PIPELINE_BUSY`, `STORAGE_UNAVAILABLE`, error SQL, timeout `qpdf`/`typst`, atau restart container).
   - **Jangan langsung mematikan kill-switch** untuk 1 kasus terisolasi (mis. satu gambar beresolusi ekstrem memicu `IMAGE_MEMORY_LIMIT`) tanpa persetujuan pemilik; laporkan akar masalahnya agar diperbaiki di kode atau disesuaikan batas env-nya.
   - Jika terjadi fallback berulang / memengaruhi banyak pengguna, ajukan aktivasi kill-switch modul terkait (`=off`) kepada pemilik.

---

## 3. Gerbang Kelulusan (*Exit Criteria*) Sebelum Penghapusan

Kode dan dependency TS lama pada suatu gelombang **hanya boleh dihapus** jika seluruh syarat di bawah terpenuhi dan tercatat di `.deploy/ops-log/rust-soak-tracker.md`:

| # | Syarat Kelulusan | Ambang Batas Wajib |
| --- | --- | --- |
| 1 | **Durasi soak test** | Minimal **14 hari kalender** di produksi sejak rilis aktif (mencakup ≥ **10 hari kerja** operasional nyata). Jika ada perbaikan bug pada suatu modul di tengah masa soak, hitung ulang minimal **7 hari bersih** khusus modul tersebut. |
| 2 | **Nol fallback tak terselesaikan** | **0 kejadian** event fallback terkait Wave yang akan dihapus (maupun *silent fallback* `origin storage read failed` / `SQL query failed` / `enqueue_preview_warm failed`) selama jendela bersih. |
| 3 | **Traffic coverage nyata** | Jalur yang hendak dibersihkan **benar-benar sudah terpakai** oleh pengguna produksi — bukan 0 fallback karena fitur tidak pernah disentuh. Buktikan secara read-only: mis. ada upload PDF & gambar baru + approval Released Drawing (untuk Wave 1), ada export XLSX & buka grafik Trends/PV + buka peta/dashboard Bag Filter (untuk Wave 2), ada pembaruan indeks Meilisearch & preview warmer tanpa backlog (untuk Wave 3). |
| 4 | **Kestabilan memori & restart** | Selama jendela soak: `OOMKilled = false`, `RestartCount = 0` untuk `drawings-renderer` dan `plant-worker`; puncak RSS `drawings-renderer` `< 320 MiB` (limit `384m`) dan `plant-worker` `< 200 MiB` (limit `256m`). |
| 5 | **Kesehatan PostgreSQL** | Koneksi `plant-worker` konsisten `<= 2` per DB (`<= 8` total); total koneksi cluster aman `< 65 / 80`; tidak ada lonjakan `statement_timeout` di log PostgreSQL. |
| 6 | **Backup & rollback siap** | Backup harian + offsite terakhir berstatus `OK` (`< 26 jam`), dan tag image pra-cleanup (`$OLD_TAG`) direncanakan tetap dipertahankan di VPS minimal 1 siklus backup harian pasca-deploy cleanup. |

---

## 4. Prasyarat Wajib Sebelum Wave 1 (**Wave 0 — CI & Tooling Parity**)

> [!IMPORTANT]
> Audit codebase menemukan **2 titik kritis** yang saat ini masih bergantung diam-diam pada jalur fallback TypeScript ketika sidecar Rust tidak dijalankan:
> 1. **CI `Database integration tests`** (`.github/workflows/ci.yml` step `Prepare isolated PostgreSQL...` + `tests/integration/*.test.ts`) saat ini hanya menyalakan `postgres`, `mysql-legacy`, `s3`, dan `meilisearch` — **`drawings-renderer` dan `plant-worker` belum dinyalakan sebelum integration test berjalan.**
> 2. **Service CLI `drawings-ops`** di `compose.yaml` (dipakai untuk `pnpm drawings:import-legacy` → `scripts/drawings-import-legacy.ts` → `stageUpload` → `processPdf`) saat ini **belum memiliki env `DRAWINGS_RENDERER_URL`, `PLANT_WORKER_URL`, dan `SERVICE_TOKEN`.**

Sebelum memulai PR Wave 1, selesaikan **Wave 0** (boleh 1 PR tersendiri yang bersifat aditif dan nol risiko ke produksi):

1. **Perbarui `scripts/prepare-test.ts` & `.github/workflows/ci.yml`:**
   - Tambahkan definisi port loopback lokal di `.test-runtime/compose.yaml` untuk `drawings-renderer` (mis. `127.0.0.1:18081:8080`) dan `plant-worker` (mis. `127.0.0.1:18082:8080`).
   - Ekspor `DRAWINGS_RENDERER_URL=http://127.0.0.1:18081`, `PLANT_WORKER_URL=http://127.0.0.1:18082`, dan `SERVICE_TOKEN` ke `.test-runtime/host.env`.
   - Nyalakan `drawings-renderer` dan `plant-worker` pada step persiapan sebelum `tests/integration/*.test.ts` berjalan di `.github/workflows/ci.yml`.
   - Manfaat tambahan: seluruh integration test di CI langsung memverifikasi jalur Rust sungguhan sejak sebelum kode fallback dihapus.
2. **Perbarui `drawings-ops` di `compose.yaml`:**
   - Tambahkan `DRAWINGS_RENDERER_URL: http://drawings-renderer:8080`, `PLANT_WORKER_URL: http://plant-worker:8080`, dan `SERVICE_TOKEN: ${SERVICE_TOKEN:?Set SERVICE_TOKEN}` pada service `drawings-ops`.
   - Pastikan dokumentasi `pnpm drawings:import-legacy` mencatat bahwa `drawings-renderer` harus aktif saat menjalankan impor (kecuali mode `--dry-run --offline`).

---

## 5. Aturan Penghapusan Bertahap (*Cleanup Waves*)

**Aturan umum eksekusi:**
- **1 Wave = 1 PR terpisah** di branch baru dari `main`. Jangan menggabungkan penghapusan lintas domain dalam satu PR.
- **Perilaku *fail-closed* wajib terjaga:** setelah fallback dihapus, kegagalan komunikasi dengan sidecar Rust **wajib** melempar `AppError.technical(503, ...)` yang terstruktur (HTTP `503` + pesan ramah pengguna), bukan HTTP `500` mentah atau crash proses.
- **Jangan hapus kontrak error/validasi awal di Node:** validasi RBAC, validasi magic bytes awal (`detectImage`), validasi `isCleanWebp`, batas ukuran upload, dan audit trail tetap tinggal di Node.
- **Update test & Graphify di PR yang sama:** ubah unit test fallback lama menjadi test *fail-closed* (`503` + validasi payload), dan perbarui artefak Graphify sesuai `AGENTS.md`.

### Wave 1 — Drawings Media & PDF Pipeline *(Prioritas #1 — Penghematan RAM & Ukuran Image Terbesar)*

**Syarat:** Wave 0 sudah di-merge + Exit Criteria terpenuhi untuk `drawings` (upload gambar, upload PDF, dan approval Released Drawing sudah teruji nyata di produksi).

| Target | Perubahan Rapi | Catatan Penting |
| --- | --- | --- |
| `packages/drawings-core/src/images.ts` | Hapus import `sharp`, `processImage`, `withImageSlot`, `readImageFacts`, dan cabang fallback `drawings.rust_image_fallback`. Jadikan `optimizeImageViaRenderer` jalur tunggal. | **Pertahankan** `isCleanWebp` dan `webpName` untuk verifikasi integritas output WebP dari sidecar. |
| `packages/drawings-core/src/pdf-compress.ts` | Hapus import `sharp` & `@cantoo/pdf-lib`, `recompressPdfImages`, `optimizePdfWithQpdf`, dan cabang `drawings.pdf_rust_fallback`. Jadikan `processPdfViaRenderer` jalur tunggal. | Pertahankan batas `pdfCompressionEnabled(env)` (`DRAWINGS_PDF_COMPRESSION`) yang diteruskan ke Rust. |
| `packages/drawings-core/src/pdf.ts` | Hapus import `@cantoo/pdf-lib`, `stampPdf`, `qrStampPage`, `parsePdfDocument`, `assertStampable`, `getPage1VisualSize`, `winAnsiSafe`, `stampPlacementToPdf`, `formatStampTime`, `serialPdfJob`, dan cabang fallback `validatePdf`. | **Pertahankan** `detectImage` (masih dipakai `files.ts`). Jika `validatePdf` tidak dipakai di luar test, hapus atau arahkan murni ke `processPdfViaRenderer(..., { compress: false })`. |
| `packages/drawings-core/src/stamp.ts` | Hapus fallback `getPage1VisualSize(await readStampSource(file))`. Gunakan `fetchPage1VisualSizeViaRenderer(file)` dan lempar `503 RENDERER_UNAVAILABLE` bila gagal. | Cek apakah `readStampSource` masih dibutuhkan di tempat lain; jika tidak, hapus. |
| `packages/drawings-core/src/approval.ts` | Hapus cabang fallback `@cantoo/pdf-lib` + `qpdf` + `drawings.stamp_rust_fallback` + helper `issueQr` di `prepareIssued`. Gunakan `stampPdfViaRenderer` secara eksklusif. | Cek `requestQrMatrix` di `renderer.ts` & `index.ts` — hapus bila tidak lagi dipakai di mana pun selain test lama. |
| `packages/drawings-core/src/files.ts` | Hapus cleanup file temporer `.qpdf.pdf` dan `.reimg.pdf` yang sudah tidak pernah dihasilkan container Node. | Pertahankan cleanup `.rust.pdf`, `.webp`, `.thumb.webp`. |
| `packages/drawings-core/src/config.ts`, `compose.yaml`, `.env.example` | Hapus helper & env `DRAWINGS_RUST_MEDIA` serta `DRAWINGS_RUST_PDF_PIPELINE`. | Pastikan `compose.yaml` dan dokumentasi env bersih dari variabel pensiun. |
| `packages/drawings-core/package.json` & root `package.json` | **Hapus** `sharp` dan `@cantoo/pdf-lib` dari `dependencies` di `packages/drawings-core/package.json`. **Pindahkan** keduanya ke `devDependencies` di root `package.json`. | **Alasan:** `sharp` dan `@cantoo/pdf-lib` masih dipakai sebagai pembuat fixture & assertion di `tests/e2e/drawings.spec.ts`, `tests/integration/drawings-*.test.ts`, `tests/integration/search.test.ts`, `tests/unit/drawings-*.test.ts`, dan `scripts/test-drawings-workflow-dev.ts`. Dengan memindahkannya ke root `devDependencies`, image produksi `apps/drawings` 100% bebas `sharp`/`libvips`/`@cantoo/pdf-lib` tanpa perlu menulis ulang generator fixture test. |
| `infra/Dockerfile` | Hapus `apt-get install ... qpdf` dari stage `runtime` (`if [ "$APP" = drawings ] ...`) **tetap pertahankan** `mkdir -p /data/drawings && chown node:node /data/drawings && chmod 755 /data/drawings`. Hapus juga `qpdf` dari stage `tools` setelah memastikan tidak ada script CLI lain yang memanggil `qpdf`. | Biner `qpdf` tetap ada di `services/drawings-renderer/Dockerfile`! |
| `infra/deploy/compose.vps.yaml` *(PR terpisah 3–7 hari setelah Wave 1 stabil)* | Turunkan `drawings` dari `mem_limit: 1536m`, `cpus: 1.5`, `NODE_OPTIONS=--max-old-space-size=512` → standar `*app-budget` (`mem_limit: 512m`, `cpus: 0.75`, `NODE_OPTIONS=--max-old-space-size=320`) atau tahap antara `768m` dulu. | **Jangan turunkan `mem_limit` di PR yang sama dengan penghapusan kode** bila ingin memisahkan risiko; pantau RSS `drawings` 3–7 hari pasca-Wave 1 dulu (target RSS puncak `< 250 MiB`). |

### Wave 2 — Compressed Air & Bag Filter *(Penghapusan `write-excel-file` & Duplikasi Logika Bisnis)*

#### Wave 2A — Compressed Air Export (`write-excel-file`)

**Syarat:** Wave 0 sudah di-merge + Exit Criteria terpenuhi untuk export XLSX Compressed Air (semua `kind`: `inspections`, `breakdowns`, `watchlist`, `trends`).

| Target | Perubahan Rapi | Catatan Penting |
| --- | --- | --- |
| `packages/compressed-air-core/package.json` | **Hapus total** dependency `write-excel-file` (tidak dipakai di test/script lain selain 1 unit test fallback). | Jalankan `pnpm install` agar `pnpm-lock.yaml` bersih. |
| `packages/compressed-air-core/src/history.ts` | Hapus `import writeXlsxFile`, fungsi `buildWorkbookBuffer` jalur legacy (`write-excel-file` & payload `POST /internal/excel/compressed-air/export`), `cas.export.worker_fallback`, `cas.direct_export.worker_fallback`, serta penyusunan baris 50rb row in-memory di Node. Jadikan Direct DB-to-XLSX (`exportCompressedAirDirectViaWorker`) jalur tunggal. | **Pertahankan** validasi RBAC, validasi filter `parseHistoryFilter`, `writeAudit`, dan perilaku `413` bila melebihi `MAX_ROWS`. |
| `packages/compressed-air-core/src/worker.ts`, `compose.yaml`, `.env.example` | Pensiunkan `CAS_RUST_EXPORT` dan `CAS_RUST_DIRECT_EXPORT`. | — |
| `services/plant-worker` *(opsional 1 rilis setelah Wave 2A live)* | Hapus endpoint lama `POST /internal/excel/compressed-air/export` setelah tidak ada container `compressed-air` versi lama yang memanggilnya. | Pertahankan `POST /internal/excel/parse` (`calamine`) karena dipakai impor `.xlsx`! |

#### Wave 2B — Analitik Compressed Air (`trends.ts`) & Bag Filter (`bag-core`)

**Syarat:** Exit Criteria terpenuhi untuk `trends`, `pressure-margins`, peta equipment Bag Filter, dashboard Bag Filter, dan kartu Beranda Bag Filter.

- **Keputusan arsitektur (pilih salah satu sebelum eksekusi):**
  - **Opsi A (Direkomendasikan — Single Source of Truth di Rust):** Hapus implementasi kalkulasi duplikat di `packages/compressed-air-core/src/trends.ts` (`cas.trends.worker_fallback`, `cas.pressure_margins.worker_fallback`) dan `packages/bag-core/src/{index.ts,insights.ts}` (`bag.*.worker_fallback`), lalu pensiunkan `CAS_RUST_ANALYTICS` dan `BAG_RUST_ANALYTICS`. Mencegah *logic drift* (rumus berubah di Rust tapi lupa diubah di TS).
  - **Opsi B (Konservatif khusus `bag-core`):** Jika pemilik ingin halaman peta Bag Filter tetap bisa dibuka saat `plant-worker` sedang restart, tunda pemangkasan `bag-core` hingga `plant-worker` membuktikan uptime ≥ 30 hari tanpa insiden (karena `bag-core` tidak membawa dependency eksternal berat apa pun).
- **Yang tetap tinggal di Node pada Wave 2B:** autentikasi/RBAC (`requireCas`, `hasPermission`, `casAreaScope`), validasi parameter input (`year`, `from`/`to`, `code`), serta seluruh operasi tulis/mutasi (`observations`, `breakdowns`, `installations`, `batch_cancellations`).

### Wave 3 — Background Workers & Direct Storage Cleanup

**Syarat:** Exit Criteria terpenuhi minimal 14–30 hari untuk `search_outbox` (`plant_drawings` & `plant_consumables`), `preview_warm_jobs`, housekeeping staged files, dan viewer direct storage.

| Target | Perubahan Rapi | Peringatan Kritis |
| --- | --- | --- |
| `packages/drawings-core/src/search.ts` & `packages/consumables-core/src/search.ts` | Hapus in-app `createOutboxFlusher` / timer `setInterval(30s)` dan env `SEARCH_OUTBOX_IN_APP`. | **DILARANG menghapus** definisi tabel `search_outbox` (`searchOutboxColumns`) maupun fungsi *enqueue* yang menulis baris baru ke `search_outbox` saat transaksi di Next.js! |
| `packages/drawings-core/src/files.ts` & `config.ts` | Hapus pemanggilan oportunistik `void cleanupStagedFiles()` di dalam alur upload serta env `DRAWINGS_IN_APP_CLEANUP`. | **DILARANG menghapus** fungsi `cleanupStagedFiles()` maupun route `apps/drawings/app/internal/housekeeping/staged-files/route.ts` — keduanya dipanggil secara terjadwal oleh `plant-worker`! |
| `packages/drawings-core/src/renderer.ts` | Hapus antrean in-memory `WARM_QUEUE_MAX = 20` (`warming`, `warmQueued`) dan env `DRAWINGS_RUST_WARMER`; jadikan `POST /internal/jobs/preview-warm` jalur tunggal yang tetap *best-effort* (`try/catch` tidak menggagalkan upload). | Pertahankan timeout ketat (`5_000 ms`). |
| `DRAWINGS_RUST_DIRECT_STORAGE` & `PUT /internal/documents/{sha256}` | **Rekomendasi: pertahankan `PUT /internal/documents/{sha256}` sebagai jalur darurat** setidaknya sampai keputusan final storage `fs` vs `s3` selesai di produksi. | Biaya pemeliharaannya hampir nol (tidak menambah dependency), namun sangat berguna saat transisi `fs` → `s3` atau lingkungan uji tanpa volume `:ro`. |

### Daftar Pengecualian — DILARANG DIHAPUS

Item berikut **bukan** kode warisan yang boleh dihapus dalam runbook ini:
1. **Tombol cetak browser (`window.print()`)** di `apps/consumables/app/documents/[id]/page.tsx` — tetap menjadi alternatif resmi bila `CONSUMABLES_RUST_PDF=off` atau pengguna butuh print langsung dari browser.
2. **Jalur impor `.csv`** di `packages/compressed-air-core/src/imports.ts` — tetap menjadi format impor resmi bersama `.xlsx` (Rust `calamine`).
3. **Global Search di Next.js Portal** (`apps/portal/app/api/search/route.ts` & fallback PG) — tetap dipertahankan sebagai cadangan cepat (jika sewaktu-waktu blok `location = /api/search` di Nginx perlu dikembalikan ke `portal_upstream`) hingga Phase 3.3 lulus soak test 14 hari penuh.
4. **Kontrak internal Drawing Control** sesuai `AGENTS.md`: kode role (`leader`, `approver`, `head`), enum status (`waiting_approval_1`, `waiting_approval_2`, `completed`), nama tabel/kolom DB, dan endpoint internal tidak diubah.

---

## 6. Checklist Validasi Sebelum Merge & Deploy Cleanup

Setiap PR Wave cleanup **wajib** lulus seluruh pemeriksaan berikut sebelum merge ke `main`:

1. **Verifikasi kode & test lokal/CI:**
   - `pnpm typecheck` dan `pnpm test` lulus 100%.
   - Bila menyentuh `services/`: `cargo fmt --all -- --check`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace --locked`, dan pastikan `grep -n 'openssl-sys' services/Cargo.lock` tetap kosong.
   - Seluruh job CI di GitHub Actions (termasuk Database integration tests & Playwright E2E) **hijau** untuk SHA commit di `main`.
2. **Audit kebersihan image produksi (khusus Wave 1 & Wave 2A):**
   - Bangun image target secara lokal/CI, lalu verifikasi dependency lama benar-benar hilang dari runtime image:
     ```sh
     # Wave 1: pastikan sharp, @cantoo/pdf-lib, dan qpdf tidak ada di image runtime drawings
     docker build --target runtime --build-arg APP=drawings -t plant-drawings:cleanup-check -f infra/Dockerfile .
     docker run --rm plant-drawings:cleanup-check sh -c '! which qpdf && ! find /workspace/node_modules -maxdepth 3 \( -name "sharp" -o -name "pdf-lib" \) | grep -q .'

     # Wave 2A: pastikan write-excel-file tidak ada di image runtime compressed-air
     docker build --target runtime --build-arg APP=compressed-air -t plant-compressed-air:cleanup-check -f infra/Dockerfile .
     docker run --rm plant-compressed-air:cleanup-check sh -c '! find /workspace/node_modules -maxdepth 3 -name "write-excel-file" | grep -q .'
     ```
3. **Uji *fail-closed*:**
   - Pada stack dev/uji terisolasi (`plant-v2-dev`), hentikan sementara `drawings-renderer` / `plant-worker` → pastikan UI menampilkan pesan galat `503` yang sopan (bukan HTTP `500` atau layar putih), lalu nyalakan kembali dan pastikan layanan pulih otomatis.
4. **Sinkronisasi dokumentasi & Graphify:**
   - Perbarui `compose.yaml`, `infra/deploy/compose.vps.yaml`, `.env.example`, `.agents/skills/tq-cmms-ops/references/housekeeping-monitoring.md`, dan jalankan pembaruan Graphify (`graphify-out/`) sesuai `AGENTS.md`.
5. **Pengamanan rollback saat deploy ke VPS:**
   - Ikuti runbook rilis standar `tq-cmms-ops` (backup pra-rilis, maintenance window, build image **satu per satu**).
   - **Wajib pertahankan tag image `$OLD_TAG` (yang masih membawa fallback TS)** minimal sampai Wave cleanup lulus smoke test operasi nyata + 1 siklus backup harian sukses. Jangan menjalankan `housekeeping deep` penuh sebelum periode konfirmasi tersebut selesai.
   - Jika terjadi regresi pasca-cleanup (mis. format PDF CAD tak terduga gagal di `lopdf`), rollback dilakukan dengan mengembalikan image layanan terdampak ke `$OLD_TAG` (kompatibel skema karena Wave cleanup tidak mengubah skema database).

---

## 7. Status Eksekusi & Tindak Lanjut Pasca-Deploy

- **Wave 0, Wave 1, Wave 2 (2A + 2B), dan Wave 3:** selesai dieksekusi di cabang `feat/rust-cleanup-wave-0-1`.
  - Seluruh jalur fallback TS lama (`sharp`, `@cantoo/pdf-lib`, `qpdf`, `write-excel-file`, duplikasi `trends.ts` & `bag-core`, in-app outbox sweeper `setInterval`, cleanup oportunistik upload, dan antrean warmer in-memory 20 item) telah dihapus dan digantikan perilaku *fail-closed* `503`.
  - Yang sengaja **dipertahankan**: `PUT /internal/documents/{sha256}` + `DRAWINGS_RUST_DIRECT_STORAGE` (hingga transisi `fs` → `s3` final), `cleanupStagedFiles` + `/drawings/internal/housekeeping/staged-files` (dipanggil `plant-worker`), `enqueue*Search` + on-demand `flush*SearchOutbox`, `CONSUMABLES_RUST_PDF` + `window.print()`, impor `.csv` Compressed Air, dan jalur Portal `/api/search` cadangan.
- **Tindak lanjut terpisah setelah rilis cleanup stabil 3–7 hari di VPS:**
  1. Turunkan `mem_limit` container `drawings` di `infra/deploy/compose.vps.yaml` dari `1536m` / `cpus: 1.5` / `NODE_OPTIONS=--max-old-space-size=512` → `*app-budget` (`512m` / `0.75` / `320`) setelah observasi RSS pasca-Wave 1.
  2. Hapus endpoint legacy `POST /internal/excel/compressed-air/export` dari `services/plant-worker` pada rilis berikutnya setelah seluruh container `compressed-air` hanya memanggil Direct DB-to-XLSX.

