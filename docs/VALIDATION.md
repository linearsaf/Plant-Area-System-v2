# Hasil validasi implementasi v2

> [!NOTE]
> **[HISTORICAL — MYSQL PHASE VALIDATION LOG (OCT–21 NOV 2026)]** Dokumen ini adalah log validasi historis fase awal (MySQL 8.4 + Drizzle + `packages/*-core`, Oktober–21 November 2026). Pipeline validasi dan suite pengujian aktif saat ini berada di [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) serta `services/plant-worker/tests/`.

## Polish Ringkasan Bag Filter — 21 November 2026

Empat widget kelengkapan data di Ringkasan Bag Filter diganti dengan metrik umur dan WO sesuai [rencana polish](design/BAG-FILTER-DASHBOARD-POLISH.md). Respons `GET /bag-filter/api/dashboard` mendapat field aditif `perEquipment[].distribution`, `compartments`, `woCompliance`, dan `priority`. Peta equipment kini menerima `?age=<hari>` dan `?compartment=<label>`.

| Pemeriksaan aktual        | Hasil                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck                 | Root dan kelima aplikasi lulus (`pnpm typecheck`)                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| Unit                      | **111/111** lulus, termasuk tes baru `formatPercent`, `bagWarningDays`, dan `pickPriority` (kritis, fallback mendekati batas, sehat, seri)                                                                                                                                                                                                                                                                                                                                                                    |
| Format                    | `pnpm format:check` lulus                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| Build                     | `apps/bag-filter` lulus. Next.js menampilkan peringatan kerentanan keamanan untuk versi saat ini; upgrade tidak termasuk perubahan ini                                                                                                                                                                                                                                                                                                                                                                        |
| API di `plant-v2-dev`     | Field baru tersedia; jumlah `distribution` per unit sama dengan `installed` untuk keenam unit; `priority` = 421-BF1 (1.197 bag ≥1.260 hari); `woCompliance` 0/4.019 bag ber-WO (37 batch tanpa WO); kompartemen kritis teratas                                                                                                                                                                                                                                                                                |
| Browser di `plant-v2-dev` | Tema terang/gelap pada 390, 1024, dan 1440 px: tanpa overflow horizontal, tanpa persen bertitik desimal, tanpa error konsol; menu `Buka peta` memuat enam unit dengan badge jumlah kritis                                                                                                                                                                                                                                                                                                                     |
| Revisi masukan UI         | Urutan bersama `compareBagLoad` berbasis persentase (Prioritas = unit teratas Beban umur kritis; dev: 561-BF1, 45,0%); WO `-` dihitung dan ditampilkan sebagai tanpa WO (`hasWorkOrder`, SQL `REGEXP '[[:alnum:]]'`); legenda grafik `Pabrikan belum diisi`; kompartemen `136/136 kritis`; pill prioritas; tiga kompartemen teratas dengan mosaic tip-card asli di samping daftar (percobaan mosaic sebagai latar dibatalkan). Unit **113/113** lulus; browser 390/1280/1366/1440 px tanpa overflow dan error |
| **Belum dijalankan**      | Integration test baru `tests/integration/bag-dashboard-summary.test.ts` dan E2E (`bag-map.spec.ts`: deep link, kartu Equipment, ringkasan berbasis fixture) karena Docker Engine PC ini masih memuat project `plant-v2-test` berisi data nyata                                                                                                                                                                                                                                                                |

## HAC/SAC banyak per drawing — 16 November 2026

Satu drawing kini dapat mempunyai HAC utama dan sampai 60 HAC/SAC lain (tabel relasi `drawing_hacs`, migrasi aditif `0005_drawing_hacs`). Pencarian Library, discovery dan saran HAC mencocokkan semuanya. Importer arsip mengisi HAC lain dari kolom `hac_all`.

| Pemeriksaan aktual                  | Hasil                                                                                                                                                                                                |
| ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck                           | Root dan aplikasi `drawings` lulus (`tsc --noEmit`)                                                                                                                                                  |
| Unit                                | **74/74** lulus, termasuk tes baru untuk aturan HAC lain dan pemecah isian                                                                                                                           |
| Migrasi `plant-v2-dev`              | `pnpm dev:up` menerapkan `0005_drawing_hacs`; kelima aplikasi kembali sehat                                                                                                                          |
| Impor pilot ulang di `plant-v2-dev` | 61 drawing pilot lama di-void, 100 diimpor ulang: 84 berhasil dan 16 gagal karena Idempotency-Key lama; setelah key dibuat per file staged, 16 sisanya berhasil. 164 baris HAC lain untuk 27 drawing |
| Pencarian di MySQL dev              | `L91-DP` menemukan `1124270` (HAC utama `291-DP2`, 35 HAC lain); `TQ01`, `441-PH1`, `291-DP1` menemukan drawing hasil koreksi; saran `X91` dan discovery memuat HAC lain                             |
| Dry-run importer `--offline`        | 1.452/1.452 baris lolos dengan manifest baru (HAC utama + `hac_all`)                                                                                                                                 |
| **Belum dijalankan**                | Tes integrasi baru (pencarian HAC lain, koreksi admin) karena larangan `plant-v2-test` di PC ini; pemeriksaan visual form dan Library di browser; E2E                                                |

## Impor arsip Legacy Ready — 16 November 2026

Importer massal `drawings:import-legacy` ditambahkan untuk arsip Polysius D000470. Data, manifest dan PDF berada di luar repositori.

| Pemeriksaan aktual         | Hasil                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck root             | `tsc --noEmit` lulus                                                                                                                                                                                                                                                                                                                                                            |
| Unit                       | **73/73** lulus, termasuk 4 tes baru: parser CSV, aturan baris manifest, Idempotency-Key                                                                                                                                                                                                                                                                                        |
| Format                     | Prettier pada file berubah lulus                                                                                                                                                                                                                                                                                                                                                |
| Konversi arsip             | 2.829 drawing dari 3.456 file sumber (5.564 halaman, 527 MB); 5.329 halaman TIFF cocok piksel demi piksel dengan sumber (MuPDF); 122 halaman dienkode ulang secara lossless                                                                                                                                                                                                     |
| Validator aplikasi         | `validatePdf` (termasuk uji stamp) lulus untuk 2.829/2.829 PDF; terbesar 9 MB                                                                                                                                                                                                                                                                                                   |
| Dry-run `--offline`        | 2.829/2.829 baris manifest lolos aturan isian, ukuran dan SHA-256                                                                                                                                                                                                                                                                                                               |
| Dry-run dengan database    | Terhadap `plant-v2-dev`: 2.829/2.829 baris siap impor, tanpa nomor bentrok                                                                                                                                                                                                                                                                                                      |
| Pilot impor `plant-v2-dev` | 103 drawing (termasuk tiga A0 400 dpi ±248 MP, 52 halaman, PDF 9 MB, multi-HAC): 103 terimpor, 0 gagal; diulang → 100/100 dilewati; Drawn by `POL`, status Completed, sumber legacy, 1 audit `drawing.legacy_uploaded` per drawing; `drawings:reconcile --hash` 208/208 cocok                                                                                                   |
| Decoder PDF.js             | Build `pdfjs-dist` aplikasi mendekode 6 PDF pilot di Node (termasuk dua A0 400 dpi dan dua halaman hasil enkode ulang); jumlah piksel hitam sama persis dengan TIFF sumber                                                                                                                                                                                                      |
| Cakupan tanpa parts list   | Atas permintaan pengguna, parts list dan daftar material tidak diimpor (terlalu banyak dan menenggelamkan drawing di Library). Manifest akhir: 1.452 drawing, 2.077 file sumber, 2.091 halaman, 373 MB; halaman TIFF cocok piksel; `validatePdf` dan dry-run `--offline` lolos untuk seluruh 1.452. 42 parts list pilot di `plant-v2-dev` di-void, 61 drawing pilot tetap aktif |
| **Belum dijalankan**       | Tes integrasi baru (Drawn by arsip) karena PC ini masih memuat project `plant-v2-test` berisi data nyata; impor produksi; pemeriksaan visual viewer di browser (zoom, geser) untuk A0 400 dpi                                                                                                                                                                                   |

## Drawing Database v1 — 14–15 November 2026

Fase 1–6 pada branch `feat/drawing-database` diuji di PC Windows (Node.js **26.12.1**, pnpm **12.14.0**) dan runtime development `plant-v2-dev` (Docker Linux, MySQL 8.4, gateway HTTPS `https://localhost:9443`, `next dev`). Engine Docker yang sama masih memuat project `plant-v2-test` berisi data nyata, sehingga suite integrasi, E2E repo, uji operasi dan gateway recovery **tidak dijalankan** di mesin ini (README). VPS tidak diubah.

| Pemeriksaan aktual                    | Hasil                                                                                                                                                                                                                                                                                                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck                             | Root dan kelima aplikasi lulus (`tsc --noEmit`) pada setiap fase                                                                                                                                                                                                                                                                                                                                              |
| Unit                                  | **68/68** lulus, termasuk 30 tes Drawing Database: izin/navigasi, visibilitas, schema, storage `fs`, Range 200/206/416, validasi PDF (terenkripsi, rusak, bukan PDF), geometri stamp 0/90/180/270, waktu WIB, tabel transisi, nomor revisi/request, maker-checker                                                                                                                                             |
| Build                                 | `pnpm build` lima aplikasi lulus; worker PDF.js ter-emit; aset PDF.js disalin saat build                                                                                                                                                                                                                                                                                                                      |
| Format, brand                         | Prettier pada file berubah dan `generate-brand --check` lulus                                                                                                                                                                                                                                                                                                                                                 |
| Verifikasi Fase 2 (Chromium + WebKit) | Upload 24 MB 201; 26 MB 413 aplikasi; 31 MB 413 gateway; SVG 415; bukan PDF 422; 206/416; tanpa `Content-Encoding`; CSP `/drawings` termasuk `'wasm-unsafe-eval'`; zoom 800%, cari teks, rotasi; light/dark 390/1440 px; **nol pelanggaran CSP**                                                                                                                                                              |
| Verifikasi Fase 3                     | **22/22**: idempotensi, nomor ganda 409, visibilitas draft per role (404 termasuk URL file), `VERSION_CONFLICT`, legacy untuk Viewer dengan download/print teraudit, koreksi admin beralasan, alih owner, void dan nomor dipakai ulang, master nonaktif, UI                                                                                                                                                   |
| Verifikasi Fase 4                     | **14/14**: jalur tanpa/dengan Final Approval, reject di tiap level dengan siklus naik, maker-checker termasuk Admin, `NOT_ASSIGNEE`, aturan ganti approver, approver tidak aktif, dua keputusan bersamaan (200 + 409), K7 Final lama tetap tersedia lalu Obsolete, pembatalan revisi, Tugas saya; stamp diperiksa lewat ekstraksi teks dan render PNG (kiri-bawah, tegak pada rotasi 90°, WIB, tanpa catatan) |
| Verifikasi Fase 5                     | **14/14**: seluruh cabang Drawing Request, penutupan saat terbit dan void, notifikasi per penerima tanpa duplikasi, status dibaca server, dashboard per role, `portal-summary` nyata, lonceng dan Ctrl/Cmd+K, UI 390 px dark                                                                                                                                                                                  |
| Regresi                               | `pnpm dev:smoke` (diperluas untuk Drawing Database) lulus; Fase 3 dan 4 diulang setelah Fase 5 tetap lulus                                                                                                                                                                                                                                                                                                    |
| Rekonsiliasi `fs`                     | `drawings:reconcile --hash`: 158/158 file cocok, tanpa objek hilang/tak dikenal                                                                                                                                                                                                                                                                                                                               |
| Backup                                | Backup harian sekali jalan: dump memuat `plant_drawings` (40 tabel total); arsip `drawings-files` memuat 158 file                                                                                                                                                                                                                                                                                             |
| Memori                                | PDF vektor 24,2 MB/40 halaman dengan `--max-old-space-size=512`: RSS +60 MB, heap puncak 52 MB untuk validasi + stamp tiga slot                                                                                                                                                                                                                                                                               |

Ditemukan dan diperbaiki selama verifikasi: subrequest `auth_request` mewarisi batas body 128 KB sehingga upload besar menjadi 503; penolakan body terlalu besar sebelum dikuras menjadi 502 di gateway; toolbar viewer melebar di 390 px; input upload dipakai sebelum hidrasi; image `minio/minio` tidak lagi tersedia di Docker Hub (stack uji kini memakai `chrislusf/seaweedfs:4.51`). CI pertama gagal pada tes driver `s3` (`ECONNRESET`): layanan `s3` tanpa healthcheck sehingga `up --wait` tidak menunggu port S3 siap; ditambah healthcheck `/healthz` dan retry pembuatan bucket. CI kedua masih `ECONNRESET`: secara bawaan semua port `weed server` hanya listen di `127.0.0.1` (healthcheck dari dalam container lulus, port publish dari host di-reset); kini `-ip.bind=0.0.0.0` (dibuktikan dengan `netstat`). SeaweedFS 4.51 diverifikasi dalam container terisolasi (`--network none`): healthz 200 setelah ±2 dtk, anonim 403, SigV4 diterima, PUT `If-None-Match: *` kedua 412, Range GET benar.

**Belum diverifikasi:** `tests/integration/drawings-*.test.ts` dan `tests/e2e/drawings.spec.ts` (ditulis, belum dijalankan); driver `s3` dan `drawings:storage-copy` terhadap layanan S3 (SeaweedFS di stack uji belum pernah dijalankan); restore dump ke server lain; image produksi standalone di Compose; tab PDF bawaan Firefox/Edge/Safari; CI GitHub. Bukti lokal privat: `.deploy/dev/drawings-phase2/` sampai `drawings-phase5/`, `.deploy/dev/memory/`, `backups/` (tidak dikomit).

## Koreksi istilah HAC/SAC — 5 November 2026

Typo HEC dikoreksi menjadi **HAC/SAC** pada form Consume/Return, ringkasan finalisasi, dialog konfirmasi, pesan sukses/validasi, pencarian dan detail riwayat, serta bukti cetak. Label lengkap **HAC/SAC / Functional Location**. API/database tetap memakai `hec` dan endpoint saran existing; normalisasi, nilai historis, draft dan hash idempotensi tidak diubah. Dokumentasi aktif mencatat koreksi terminologi; brief awal diberi catatan historis.

Node 26.12.1: **31/31 unit**, typecheck root/empat aplikasi, build produksi Consumables, format dan whitespace lulus. Database MySQL sementara: **5/5 integrasi dokumen** lulus. Browser HTTPS terisolasi: **2/2 regresi** lulus, mencakup saldo awal, Consume/Return, draft, konfirmasi/sukses dengan label HAC/SAC, riwayat, bukti cetak, koreksi, lintas aplikasi, tema terang/gelap, halaman mobile 390 px, serta picklist 20 baris dengan Cost Center wajib dan retry.

Bukti privat: `.deploy/map-mobile/hac-sac-qa/` dan `.deploy/map-mobile/build-hac-sac.log`. Seluruh container, volume dan jaringan uji dibersihkan. Tidak memerlukan migrasi, tidak memakai database development/VPS, dan tidak membangun ulang tiga aplikasi lain.

## Cost Center wajib pada Penerimaan Picklist — 5 November 2026

Label opsional dihapus dan input Cost Center menjadi wajib. Form menolak nilai hanya spasi sebelum konfirmasi; server menolak field hilang, kosong, bukan teks, atau lebih dari 40 karakter setelah trim. Nilai tersimpan tanpa spasi tepi. Dokumen historis tetap dapat dibaca tanpa migrasi database.

Node 26.12.1: **30/30 unit**, typecheck root/empat aplikasi, serta build produksi Consumables lulus. MySQL disposable: **5/5 integrasi dokumen R22** lulus, termasuk penolakan tanpa auto-enroll/saldo, persistensi Cost Center dan replay payload setelah trim. Browser HTTPS terisolasi: **1/1 alur picklist 20 material** lulus; input kosong memfokuskan field, hanya spasi menampilkan pesan, API langsung tanpa Cost Center ditolak 400, lalu input valid dan retry tersimpan sekali. Form juga diperiksa pada 1440/390 px tanpa overflow. Format dan whitespace lulus.

Bukti privat: `.deploy/map-mobile/cost-center-qa/` dan log build `.deploy/map-mobile/build-cost-center.log`. Container, volume dan jaringan uji dibersihkan. Pengujian tidak memakai database development atau VPS; aplikasi lain tidak dibangun ulang untuk perubahan ini.

## Label legenda umur ringkas — 4 November 2026

Peta dan distribusi dashboard memakai label **0–209**, **210–419**, **420–629**, **630–839**, **840–1049**, **1050–1259**, **≥ 1260 hari**. Peta tetap mempunyai **Belum tercatat**. Nama aksesibel filter mempertahankan satuan hari pada setiap rentang. Batas kategori, warna, KPI dan data tidak berubah.

Typecheck root/empat aplikasi, format dan whitespace lulus. Preview browser development **6 kombinasi** terang/gelap × 320/390/1440 px memverifikasi label peta/distribusi, nama aksesibel, toggle filter dan tidak adanya overflow halaman; screenshot legenda ditinjau. Rentang angka tetap dalam satu baris dan kolom legenda menyesuaikan ruang mobile. Tidak membuat transaksi. Bukti privat: `.deploy/dev/compact-age-labels/`. Build produksi dan suite integrasi tidak diulang untuk perubahan label ini; hasil spektrum pada bagian berikut tetap merupakan pemeriksaan tahap sebelumnya.

## Spektrum umur 210 hari dan perhatian ≥1.260 hari — 4 November 2026

Tujuh kategori diubah menjadi **0–209, 210–419, 420–629, 630–839, 840–1049, 1050–1259, dan 1260+ hari**. Warna tetap continuous dengan tujuh stop existing; merah dijenuhkan mulai 1.260 hari. Metadata keenam equipment, legenda, filter, distribusi dashboard, KPI dan penanda sudut memakai batas baru. Sesuai pilihan pemilik, ambang perhatian ikut menjadi ≥1.260 hari. API menambah `older1260` pada ringkasan dan per-equipment; `older900` dipertahankan untuk kompatibilitas pembaca lama, bukan untuk UI saat ini.

Pemeriksaan aktual: **29/29 unit test**, typecheck root/empat aplikasi, **44/44 integrasi MySQL**, build standalone Bag Filter/Portal, serta **2/2 browser test terfokus melalui HTTPS** lulus. Unit menguji semua batas kategori dan satu jam sebelum batas, stop warna, saturasi, keenam metadata equipment dan kontras teks ≥4,5:1 pada setiap jam skala 0–1.260 hari. Integrasi memverifikasi 14 pemasangan pada kedua ujung tujuh kategori, distribusi tepat, serta jumlah perhatian ≥1.260 hari. Regresi pencatatan/pembatalan dan autentikasi termasuk dalam suite integrasi.

Browser memeriksa filter setiap kategori, opacity 14 sel, warna stop, notch sebelum/pada 1.260 hari, legenda/distribusi, serta KPI umur aktual pada desktop/mobile dan kedua tema. Empat screenshot legenda 390/1440 px ditinjau. Bukti privat: `.deploy/map-mobile/age-210-qa/` dan log build `build-age-210-final-*.log`. Seluruh container/volume/jaringan QA dibersihkan.

Preview development lokal juga lulus: enam konfigurasi equipment memakai 1.260 hari, tujuh kategori tampil dan KPI dashboard memakai ≥1.260 hari; tidak membuat transaksi. Penyesuaian spektrum tidak menambah migrasi atau mengubah riwayat. Migrasi pembatalan `0003` dari pekerjaan sebelumnya tetap bagian rilis terpisah yang harus diterapkan saat deployment. Belum ada commit/push atau pembaruan VPS untuk perubahan ini.

## Pembatalan record Bag Filter — 4 November 2026

Fitur pembatalan seluruh batch khusus admin Bag Filter dalam scope telah diimplementasikan lokal. Migrasi aditif `0003_batch_cancellations` mempertahankan seluruh batch/pemasangan/hash asli. Pembatalan dan audit atomik; pembatalan dikeluarkan sebelum ranking snapshot dan penghitungan masa pakai. History/deep link tetap menampilkan status/alasan/pembatal/waktu; KPI, grafik, aktivitas dan discovery hanya menghitung record sah.

Pemeriksaan aktual:

- Typecheck root dan keempat aplikasi lulus; **29/29 unit test** lulus pada Node 26.12.1.
- Keempat aplikasi berhasil dibangun sebagai image standalone. Bag Filter dibangun ulang pada keadaan akhir setelah perbaikan replay agar tidak memakai koneksi pool bertingkat.
- **43/43 pengujian integrasi MySQL** lulus pada instance/volume baru tanpa port host: termasuk kasus salah equipment 3 bag, pemulihan brand/tanggal sebelumnya, pembatalan pertama/tengah/terbaru/waktu sama, batch 500 posisi, pagination, izin, replay/konflik, dua admin bersamaan, rollback audit, migrasi ulang, serta 24 retry bersamaan melebihi ukuran pool.
- **10 regresi browser existing Bag Filter** lulus: pemilihan 450, batas 500/501, Undo, enam peta, orientasi/stiffener, geometri, sidebar/resize, dropdown dan tooltip sentuh/mouse/keyboard.
- **2/2 browser test pembatalan** lulus melalui gateway HTTPS dan image produksi pada lingkungan baru. Dialog ditinjau pada 320/390/1440 px dalam dua tema; Escape/fokus, alasan wajib, respons hilang setelah commit, replay key yang sama, refresh gagal, draft/pilihan tetap tersimpan, timeline/audit, API langsung, origin/identitas palsu, role/scope dan pencabutan grant diuji.
- **Backup/restore tiga database lulus** pada MySQL terpisah dengan fixture batch yang benar-benar dibatalkan. Fingerprint seluruh tabel, schema, PK, jumlah dan SHA data persis sama; `batch_cancellations` ikut diverifikasi dengan isi, bukan hanya tabel kosong. Container, volume dan jaringan QA dibersihkan.
- Migrasi pada `plant-v2-dev` lokal di loopback 14306 lulus setelah backup privat. Fingerprint seluruh tabel lama identik kecuali penambahan entry journal migrasi; tabel baru kosong. Tidak ada batch lokal yang dibatalkan otomatis.
- Preview development setelah migrasi: login/SSO, Portal, Bag Filter, Consumables, detail equipment dan API snapshot/history memberi 200. Tidak membuat/membatalkan transaksi; hanya sesi login pengujian yang dibuat lalu diakhiri.

Bukti privat: `.deploy/map-mobile/cancellation-qa/` untuk regresi existing dan `.deploy/map-mobile/cancellation-final-qa/` untuk 43 integrasi, dua browser pembatalan, enam screenshot dialog dan fingerprint restore. Run awal browser menemukan selector tes yang juga mencocokkan announcer aksesibilitas Next.js; selector diperbaiki, lalu kedua tes pembatalan lulus pada run akhir. Unit test awal diblokir `spawn EPERM` oleh sandbox dan lulus setelah dijalankan dengan izin proses yang sesuai. Pengaman tes lama localhost:13306 dipenuhi memakai proxy loopback di container QA, tanpa membuka port atau mengubah guard.

VPS dan database arsip beku tidak disentuh. Pembaruan produksi, commit dan push belum dilakukan untuk perubahan ini. Runbook melarang rollback ke pembaca lama setelah pembatalan pertama karena pembaca tersebut belum mengecualikan record batal.

## Penyesuaian akhir sebelum commit — 4 November 2026

Penyesuaian lokal pengguna dipertahankan: delay tooltip **400 ms per koordinat**, tanpa percepatan antar-sel; suffix WIB pada tooltip tanggal pembaruan dihapus; scroll daftar pekerjaan dapat diteruskan ke halaman. Dokumentasi tema memakai nilai 400 ms. Catatan 500 ms di bawah merupakan hasil tahap sebelumnya.

Typecheck root, format dan whitespace lulus. Verifikasi browser lokal **4 kombinasi** terang/gelap × 390/1440 px lulus kembali untuk jeda hover, perpindahan sel, klik beruntun, keyboard dan sentuhan tanpa tooltip. Delapan pengukuran event-ke-tampilan tercatat sekitar **441–756 ms**, termasuk render development. Harness memblokir API tulis Bag Filter; tidak membuat transaksi. Bukti privat: `.deploy/dev/tooltip-delay-400/result.json`. Build produksi dan suite lengkap tidak diulang untuk penyesuaian akhir ini.

## Jeda tooltip saat pemilihan beruntun — 4 November 2026

Delay tooltip diatur **500 ms per koordinat**. Percepatan antar-tooltip dihapus; berpindah sel memulai timer baru. Pointer down, pemilihan lewat klik/keyboard, meninggalkan sel, gulir dan Escape menutup tooltip serta membatalkan timer. Tidak ada tooltip yang dibuka ulang otomatis setelah klik beruntun. Sentuhan tetap tanpa tooltip, dan informasi detail tetap pada Riwayat koordinat.

Typecheck root dan Bag Filter, format serta whitespace lulus. Verifikasi browser development lokal **4 kombinasi** terang/gelap × 390/1440 px lulus: jeda awal dan perpindahan sel, klik beruntun, penutupan setelah klik, keyboard, serta tap sentuh pada 390 px. Delapan pengukuran event ke tampilan tooltip tercatat sekitar **548–850 ms**, termasuk waktu render browser development; tidak ada jalur tampil instan. Harness memblokir API tulis Bag Filter dan hanya mengubah pilihan di memori. Bukti privat: `.deploy/dev/tooltip-delay/result.json`. Waktu tunggu regresi tap pada tes existing diselaraskan ke 600 ms agar melewati delay baru. Build produksi dan suite terisolasi lengkap tidak diulang untuk penyetelan timer ini; tidak mengubah database atau VPS.

## Penyederhanaan info sentuh ke Riwayat koordinat — 4 November 2026

Sesuai evaluasi pengguna, bar ringkasan, tombol **Lihat info**, sheet informasi dan CSS/state pendukungnya dihapus. Panel **Riwayat koordinat** existing menjadi satu tempat informasi detail. Tap tetap memilih/membatalkan bag tanpa tooltip dan memperbarui koordinat/riwayat tanpa scroll otomatis. Hover mouse, fokus keyboard dan pembatalan timer tooltip sentuh dipertahankan; perubahan `touch-action: manipulation` dari workspace tetap utuh.

Typecheck root dan Bag Filter, build produksi Bag Filter, format serta whitespace lulus. **2/2 tes browser terfokus lulus** pada build baru dan MySQL disposable: tap/select/batal, tidak ada tombol/sheet info tambahan, panel riwayat mengikuti posisi dengan umur/pabrikan, mouse pada viewport 390 px, sentuhan pada 1440 px, keyboard, swipe horizontal/vertikal tanpa memilih bag, serta viewer. Kedua tema dan enam equipment termasuk lebar 320 px diperiksa tanpa overflow. Screenshot grid mobile terang dan Riwayat koordinat mobile gelap ditinjau. Tes integrasi KPI existing pada harness yang sama juga lulus. Bukti privat: `.deploy/map-mobile/build-touch-history-bag-filter.log` dan `touch-history-qa/`. Resource QA dibersihkan. Tidak mengubah API/data perusahaan/VPS; suite lengkap tidak diulang untuk penghapusan UI duplikat ini. Catatan sheet pada bagian sebelumnya merupakan hasil tahap terdahulu dan digantikan penyederhanaan ini.

## Tooltip mouse dan informasi bag pada layar sentuh — 4 November 2026

Tap pada peta overview/detail tidak lagi membuka tooltip. Input sentuh/pen membatalkan timer hover sebelum fokus sel; tooltip hanya dibuka oleh hover mouse atau fokus keyboard. Ringkasan koordinat/umur dan tombol **Lihat info** tersedia pada perangkat sentuh, dengan ruang disiapkan sebelum tap pertama agar grid tidak bergeser. Tombol membuka sheet berisi umur aktif, pemasangan WIB, pabrikan dan riwayat. Riwayat memakai komponen bersama dengan panel existing, tanpa merender dua timeline bersamaan. Bilah pencatatan tersembunyi selama sheet info terbuka; penutupan mengembalikan fokus dan mempertahankan pilihan. Perubahan `touch-action: manipulation` yang sudah ada di workspace dipertahankan.

Pemeriksaan aktual yang lulus:

- Typecheck root dan Bag Filter, build standalone Bag Filter pada Node.js 26.12.1, format serta whitespace.
- **5/5 tes browser HTTPS** pada build baru dan MySQL disposable. Tes baru memakai event sentuh native Chromium melalui CDP, menguji tap pilih/batal tanpa tooltip tertunda, ringkasan tanpa pergeseran grid, sheet info, fokus setelah Escape/tombol tutup, serta pilihan tetap utuh. Hover mouse tetap bekerja pada viewport 390 px dan sentuhan tetap bekerja pada 1440 px; fokus keyboard/Space/Escape juga diperiksa. Kedua tema dan enam equipment diuji, termasuk target 320 px tanpa overflow, serta akses viewer tanpa kontrol pencatatan.
- Swipe horizontal pada grid detail dan scroll vertikal halaman tidak memilih bag. Regresi overview/keyboard, KPI/layout, pemilihan campuran 450 bag, respons save terputus/retry, Undo, batas 500/501 dan scope API tetap lulus.
- Tes integrasi MySQL KPI existing **1/1 lulus** pada harness yang sama. Screenshot sheet mobile terang, ringkasan mobile gelap dan sheet desktop gelap ditinjau visual.

Putaran awal menemukan selector tes mencocokkan fragmen streaming tersembunyi dan hover dijalankan sebelum pemuatan riwayat/scroll awal selesai. Harness diperbaiki dengan role region yang terlihat dan menunggu antarmuka siap sebelum hover; kelima tes lulus bersama pada putaran final. Bukti privat: `.deploy/map-mobile/build-touch-info-bag-filter.log`, `touch-info-qa/` (diagnosis awal) dan `touch-info-final-qa/` (hasil final, laporan, screenshot `touch-bag-*`). Resource QA sementara dibersihkan. Pengujian memakai Chromium dengan emulasi sentuh, bukan perangkat fisik iPhone/Android atau stylus. Tidak mengubah API, database perusahaan atau VPS. Unit test domain, suite browser lengkap dan build aplikasi lain tidak diulang untuk perubahan interaksi ini.

## Tanggal pembaruan ringkas pada header equipment — 4 November 2026

Badge cakupan diganti menjadi **Diperbarui 4 Nov 2026**, berdasarkan waktu pencatatan batch terakhir pada equipment. Waktu simpan disediakan sebagai `updatedAt` (ISO UTC atau `null`) pada snapshot, terpisah dari tanggal pemasangan dan waktu halaman dimuat. Tanggal tampil dalam WIB; jam lengkap hanya pada tooltip. Tanpa batch tampil **Belum ada pembaruan**. Mobile tetap satu baris di bawah deskripsi, desktop di kanan; catatan KPI yang sebelumnya dihapus tetap tidak ditampilkan.

Typecheck root dan Bag Filter, build produksi Bag Filter, format serta whitespace lulus. Tes integrasi MySQL **1/1 lulus**, termasuk kondisi kosong, pencatatan terbaru bertanggal pemasangan lama di luar tahun KPI, serta pencatatan lebih baru pada equipment lain yang tidak mengubah timestamp equipment ini. Tes browser HTTPS terfokus **1/1 lulus** pada build baru dan database disposable: kondisi kosong/terisi, tanggal WIB, atribut `datetime`, header dan kartu pada 320/390/1280/1440/1920 px dalam kedua tema, serta regresi pemilihan/riwayat/CTA existing. Screenshot mobile gelap dan desktop terang ditinjau. Bukti privat: `.deploy/map-mobile/build-updated-at-bag-filter.log` dan `equipment-updated-at-qa/`. Resource QA dibersihkan. Tidak ada migrasi, perubahan data perusahaan atau pembaruan VPS; suite browser lengkap dan build tiga aplikasi lain tidak diulang untuk perubahan ini.

## Badge cakupan dan peringkasan KPI equipment — 4 November 2026

Label header equipment **Data aktual** diganti menjadi **{tercatat} / {total} bag tercatat**, memakai jumlah posisi dengan catatan pemasangan aktif pada snapshot. Angka ini berbeda dari jumlah kejadian penggantian tahunan. Catatan rincian sisi dan **Tanggal pemasangan · WIB** dihapus dari KPI; aturan perhitungan dan pembanding tahun sebelumnya tetap berlaku. Badge berada di kanan pada desktop dan di bawah deskripsi pada mobile agar judul tidak terhimpit. CSS catatan KPI yang tidak lagi digunakan ikut dihapus.

Typecheck root dan Bag Filter, format serta whitespace lulus. Verifikasi browser read-only lokal **18 kombinasi** (561/422/L62 × terang/gelap × lebar 320/390/1440 px) memeriksa kecocokan badge dengan snapshot, hilangnya catatan, kapasitas per kompartemen, tinggi kartu desktop sejajar, header mobile vertikal dan tidak ada overflow halaman. Screenshot desktop terang serta mobile terang/gelap ditinjau. Bukti privat: `.deploy/dev/equipment-header/`. Tidak membuat transaksi atau mengubah API/database/VPS. Build produksi dan suite browser lengkap tidak diulang untuk perubahan teks/CSS ini.

## Kapasitas dan penggantian tahunan pada KPI equipment — 4 November 2026

Kartu **Kompartemen** mempertahankan jumlah kompartemen sebagai angka utama dan menambahkan total bag, bag per kompartemen serta rincian sisi. Kartu **Posisi tercatat** diganti menjadi **Penggantian bag {tahun berjalan}**, dengan total tahun sebelumnya berlabel **Jan–Des**. Angka berasal dari seluruh pencatatan pemasangan/penggantian equipment menurut `installedAt` dalam WIB, termasuk pemasangan awal dan penggantian berulang pada posisi yang sama; bukan jumlah batch atau posisi aktif. Tahun berjalan mengikuti waktu server dengan toleransi input 60 detik. Respons snapshot mendapat field aditif `yearlyReplacements`; `recorded` tetap tersedia. Tidak ada migrasi database atau perubahan payload tulis.

Pemeriksaan aktual yang lulus:

- **29/29 unit test**, typecheck root dan keempat aplikasi, serta build standalone **Auth, Portal, Bag Filter dan Consumables** pada Node.js 26.12.1 dengan dependency yang dipin.
- Tes integrasi MySQL baru memverifikasi jumlah per bag, penggantian berulang, pembatasan equipment, batas tahun WIB, toleransi 60 detik, replay idempoten dan kesesuaian total dengan grafik dashboard. Fixture memakai database disposable dan dibersihkan berdasarkan actor pengujian.
- **29/29 tes browser HTTPS** pada build produksi dan MySQL terisolasi. Kapasitas enam equipment, total tahunan dan pembanding diperiksa bersama regresi peta, seleksi 450/500/501, Undo, retry, SSO, izin, R22, tema serta dropdown.
- Tinjauan visual menemukan aturan mobile lama yang menimpa `display: flex` metadata sehingga teks kapasitas terlalu rapat. Prioritas selector diperbaiki. Sesudah perubahan CSS tersebut, keempat image dibangun ulang dan tes browser terfokus **1/1 lulus** pada build final: kartu diperiksa pada lebar 320/390/1280/1440/1920 px dalam kedua tema, termasuk jarak metadata, keselarasan desktop dan tidak adanya overflow. Tes integrasi MySQL juga lulus pada putaran final. Suite lengkap 29 tes tidak diulang setelah perbaikan CSS kecil ini.
- Verifikasi visual read-only development **18 kombinasi**: tiga konfigurasi peta (561, 422, L61) × terang/gelap × 320/390/1440 px. Metadata membungkus dengan jarak konsisten; screenshot mobile gelap dan desktop terang ditinjau.

Bukti privat: `.deploy/map-mobile/build-kpi-*.log`, `equipment-kpi-qa/` (29 tes), `equipment-kpi-focused-qa/` (integrasi dan browser final), serta `.deploy/dev/equipment-kpi/` (hasil geometri dan screenshot). Seluruh container, volume dan network QA sementara telah dibersihkan. Pengujian memakai Chromium dengan emulasi viewport. Tidak mengubah data perusahaan, database arsip sumber atau deployment VPS; perubahan masih lokal.

## Header sidebar mobile — 4 November 2026

Judul visual “Navigasi” dan baris latar overlay terpisah dihapus dari drawer. Logo TQ-CMMS dan tombol X berada pada satu baris teratas dengan latar sidebar yang sama; logo 160 px dan tombol 44 × 44 px. Nama aksesibel dialog tetap Navigasi. Sidebar mengisi tinggi drawer, sementara daftar menu tetap dapat digulir.

Typecheck root, format dan whitespace lulus. Verifikasi browser read-only pada development lokal mencakup **18 kombinasi**: Portal/Bag Filter/Consumables × terang/gelap × lebar 320/390/767 px. Posisi tengah logo/tombol sejajar (<1 px), logo berada sekitar 21 px dari atas drawer, tidak ada overflow halaman, serta tombol X/Escape/backdrop menutup drawer dan mengembalikan fokus. Sidebar desktop 1440 px diperiksa pada expanded/collapsed. Screenshot mobile terang/gelap ditinjau; hasil dan gambar privat berada di `.deploy/dev/sidebar-header/`. Tidak membuat transaksi, mengubah API/schema atau memperbarui VPS. Build produksi dan suite browser lengkap tidak diulang untuk perubahan struktur/CSS kecil ini.

## Pemulihan pnpm Windows dan koneksi development — 4 November 2026

Perintah `pnpm -v` pada terminal pengguna menghasilkan `error: CommandNotFound` dari proxy NVM; PATH juga memilih Node 25.7.0. pnpm 12.14.0 dipasang privat pada `.tools/pnpm` dan script `scripts/activate-dev.ps1` mendahulukan Node 26.12.1/pnpm lokal untuk terminal aktif. Aktivasi dan `pnpm dev:status` berhasil; pengaturan NVM/Node global tidak diubah. README memuat aktivasi untuk setiap terminal PowerShell baru serta instalasi pnpm lokal sekali jalan.

Kesalahan 503 terpisah berasal dari MySQL development yang mencapai batas 151 koneksi aplikasi: 113 idle Auth, 29 Bag Filter dan 9 Consumables. Variabel pool hanya berada di module scope, sehingga kompilasi ulang development dapat membuat pool baru tanpa melepas socket pool lama. Empat aplikasi development dihentikan sementara untuk melepas koneksi, lalu dinyalakan kembali dengan perbaikan cache pool pada `globalThis` khusus development. Wrapper Drizzle tetap dibuat dari schema module saat ini; Auth management dan adapter login memakai pool terpisah. Pool development membatasi idle pada dua koneksi; batas sepuluh koneksi per pool dipertahankan. Jalur produksi tidak memakai cache development ini.

Pemeriksaan aktual:

- `pnpm --version` menghasilkan **12.14.0**, `node --version` menghasilkan **v26.12.1**, dan parser PowerShell menerima script aktivasi.
- **29/29 unit test**, typecheck root dan keempat aplikasi lulus.
- Tes integrasi baru pada MySQL disposable **lulus**: setiap module database diimpor ulang 12 kali, wrapper Drizzle berbeda pada setiap reload, dan masing-masing getter tetap memakai satu koneksi yang sama. Koneksi Auth adapter berbeda dari koneksi management. Penutupan pool menghapus cache sehingga impor baru membuka koneksi baru. Pengujian hanya menjalankan SELECT; resource Docker sementara dibersihkan. Bukti privat: `.deploy/dev/pool-regression/result.log`.
- **`pnpm dev:smoke` lulus** pada project `plant-v2-dev`, origin `https://localhost:9443`: login existing/SSO, enam equipment/18.784 koordinat, alur Consumables, logout, tema/mobile serta HMR. Password existing tidak diganti. Screenshot dan hasil verifikasi berada pada `.deploy/dev/verification`.
- Keempat aplikasi dan MySQL development kembali **healthy**. Setelah smoke test, koneksi aplikasi idle tercatat Auth satu, Bag Filter satu, dan Consumables satu; root diagnostik/event scheduler tidak dihitung sebagai koneksi aplikasi.

Tidak mereset database, mengubah batas koneksi server, menjalankan migrasi atau mengubah VPS/database arsip sumber. Build produksi dan suite browser QA lengkap dari perubahan dropdown tercatat di bagian berikut; pada perbaikan khusus development ini dilakukan typecheck, unit, integrasi reload pool dan smoke runtime lokal.

## Dropdown kompartemen gabungan dan tanpa pencarian — 4 November 2026

Dropdown **Sisi** dihapus dari detail equipment dan **Pilih banyak → Area bag**. Satu kontrol Kompartemen selebar form mencakup kedua sisi: 1–24 pada 561/562, 1A–15A lalu 1B–15B pada 421/422, dan 1–16 pada L61/L62. Nama lapangan tetap terikat ke sisi/nomor lokal fisik, termasuk Selatan yang terbalik pada 561/562 dan Barat pada L61/L62. Pemilihan kompartemen memperbarui orientasi/penanda aktif tanpa menghapus pilihan bag sebelumnya.

`Select` bersama mendapat opsi `searchable` dengan default aktif. Dropdown Bag Filter (kompartemen, kolom/baris area, Brand/Pabrikan dan tahun grafik, termasuk ringkasan Bag Filter di Portal) menonaktifkannya. Opsi terpilih menerima fokus dan digulir ke area terlihat saat dibuka; highlight mengikuti fokus keyboard. Pencarian dropdown aplikasi lain tetap tersedia.

Pemeriksaan aktual yang lulus:

- **29/29 unit test**, termasuk kelengkapan/keunikan opsi seluruh equipment, urutan nomor lapangan serta pemetaan Comp. 13 → Selatan lokal 12 dan Comp. 9 → Barat lokal 8. Regresi geometri/koordinat, presisi, akses dan pemilihan 450/500/501 tetap lulus.
- **Typecheck root dan empat aplikasi**, build standalone Auth/Portal/Bag Filter/Consumables, format dan pemeriksaan whitespace, memakai Node.js 26.12.1 serta versi dependency yang dipin.
- **29/29 tes browser HTTPS dalam satu putaran** pada empat image baru dengan MySQL QA terisolasi. Tes baru memeriksa enam equipment × dua tema × desktop 1440/mobile 390 px: dropdown mencakup 24/30/16 kompartemen, Sisi/search tidak ada, End/Enter mencapai sisi kedua, opsi aktif menerima fokus saat dibuka kembali, orientasi dan `aria-current` tepat, serta pilihan bag lintas sisi tetap tersimpan. Area bag juga dapat beralih sisi dari satu kontrol, mempertahankan deduplikasi dan menampilkan opsi kolom/baris tanpa pencarian.
- Regresi meliputi penyimpanan 450 bag dan retry, batas 500/501, Undo/draft, peta/resize/touch/keyboard, SSO/logout/scope, R22, kedua tema serta hover/dropdown. Klik luar/Escape menutup dropdown dan mengembalikan fokus tanpa mengubah nilai. Pencarian pada dropdown Consumables tetap bekerja.

Bukti privat: `.deploy/map-mobile/build-dropdown-*.log` dan `dropdown-qa/` (hasil, browser log, laporan HTML, screenshot `compartment-select-*` serta peta/workspace). Screenshot Area bag mobile terang dan desktop gelap ditinjau visual. QA memakai network internal tanpa port host; container, volume dan network sementara dibersihkan. Pengujian memakai Chromium dengan emulasi viewport. Tidak ada perubahan API/schema atau deployment VPS; validasi persistence memakai database QA, tanpa mengulang suite integrasi backend terpisah.

## Halaman equipment Bag Filter dan sidebar bersama — 4 November 2026

Halaman memakai satu CTA **Catat penggantian** pada bilah pilihan; kartu pencatatan duplikat dihapus. Bilah tersembunyi saat sheet pemilihan/pencatatan terbuka, dengan fokus dikembalikan ke pemicu dan pilihan/draft dipertahankan. Pilih banyak memakai tombol sekunder; Undo/Clear memakai aksi ringan. Pada kontainer kerja minimal 960 px, kartu grid selebar 520 px berada di kiri dan kedua riwayat di kanan; di bawahnya susunan vertikal maksimal 520 px. Timeline/daftar pekerjaan dibatasi 320/560 px, dapat difokuskan dengan keyboard, dan pesan kosong diringkas.

KPI **Umur bag aktif** berasal dari pemasangan terkini seluruh posisi, mengecualikan posisi kosong, tanpa pembatasan 900 hari dan disertai jumlah bag ≥900 hari. Seleksi overview memakai dua garis inset, kompartemen aktif mempunyai bingkai kontras dan `aria-current`, serta notch tua maksimal sepertiga sel/3 px. Pengujian menemukan aturan dasar dark mode menimpa indikator seleksi; selector diperbaiki dan regresinya lulus. Tampilan sesi/countdown/ikon/popup dan logout sidebar dihapus dari shell bersama; logout Menu akun/Profil dan kebijakan sesi server tetap berlaku.

Pemeriksaan aktual yang lulus:

- **28/28 unit test** pada Node.js 26.12.1. Kasus umur meliputi kosong/null, satu umur, umur sama, rentang 7–1.678 hari, ambang 900, pemasangan terbaru menggantikan umur lama dan pembaruan waktu. Pengujian pemilihan mencakup enam equipment, area terbalik, duplikasi, 450 bag, batas 500/501 serta Undo.
- **Typecheck root dan keempat aplikasi**; build standalone **Auth, Portal, Bag Filter dan Consumables** dengan versi yang dipin; pemeriksaan format dan whitespace.
- **28/28 tes browser HTTPS dalam satu putaran akhir**, menggunakan empat image final dan MySQL QA baru. Fixture KPI memasukkan pemasangan 1.678 hari, mengganti salah satu posisi dengan pemasangan lebih baru, memeriksa rentang 7–1.678 dan jumlah tua, lalu memajukan jam browser 60 detik hingga rentang 8–1.678. Filter legenda tidak mengubah KPI. Selector pengujian dibatasi ke main yang terlihat agar fragmen streaming tersembunyi tidak dihitung sebagai kartu kedua.
- Layout/CTA/fokus diuji pada **320, 390, 1280, 1440 dan 1920 px** dalam kedua tema: kartu kiri 520 px ketika area ≥960, riwayat kanan sejajar, susunan vertikal pada area sempit, satu CTA, bilah tersembunyi selama kedua sheet terbuka, serta fokus/pilihan kembali setelah Escape. Navigasi koordinat history mengubah kompartemen aktif. Sel terpilih mempertahankan dimensi, memakai shadow inset dan tidak membesar saat hover.
- Geometri seluruh **enam equipment**, orientasi, label dan stiffener diuji pada **320, 390, 768, 1024, 1440, 1920 dan 2552 px** dalam kedua tema. Sel/gap seragam, kedua sisi sejajar, kompartemen terakhir terjangkau, target detail mobile minimal 44 px, resize/sidebar dan scroll sentuh/keyboard bekerja tanpa overflow halaman.
- Regresi mencakup penyimpanan **450 bag**, respons penyimpanan terputus dan retry tanpa duplikasi, kuota/Undo/draft, viewer/scope, SSO, R22, hover/dropdown dan tema. Logout lewat Menu akun pada **Portal, Bag Filter dan Consumables** diikuti penolakan API Bag Filter/Consumables dengan **401**. Drawer mobile tetap menyediakan semua menu setelah area sesi dihapus.

Bukti privat di `.deploy/map-mobile/`: `unit-equipment.log`, `typecheck-equipment.log`, `build-equipment-*.log`, serta `equipment-final-qa/` berisi hasil, browser log, laporan HTML dan screenshot. Acuan visual sebelum perubahan yang sudah tersedia (`geometry-before-*`/`geometry-after-*`) dipertahankan; hasil akhir tersedia pada `equipment-preview-*` dan `equipment-workspace-*`. Screenshot desktop/mobile kedua tema ditinjau visual.

QA memakai network internal unik tanpa port host dan database/volume sementara yang telah dibersihkan. Tidak mengubah schema, kontrak HTTP, data perusahaan, arsip database nyata atau VPS. Suite integrasi backend terpisah tidak diulang pada perubahan UI ini; browser menjalankan alur persistence pada MySQL QA. Pengujian Chromium memakai emulasi viewport, bukan perangkat fisik Safari/iPhone/Android. Validasi dilakukan lokal; deployment VPS merupakan langkah rilis terpisah.

## Penyempurnaan kuota dan tata letak Pilih banyak — 4 November 2026

Evaluasi pengguna diterapkan pada panel pemilihan: kapasitas 136/128 bag per kompartemen terlihat, checkbox yang tidak muat dinonaktifkan sebelum dipilih, dan checkbox draft yang dicentang tetap dapat dibatalkan. Perhitungan memakai tambahan posisi unik: kompartemen parsial yang kekurangan 36 bag tetap dapat dipilih bila sisa kuota mencukupi, tanpa membebankan kapasitas penuh. Area yang berlebih memakai total merah dan pesan singkat, dengan validasi final 500 posisi tetap berlaku.

Header/footer dipisahkan dari region gulir, dengan garis batas serta fade dinamis. Footer tidak memakai blok putih terpisah; angka **Sudah ada / Tambahan / Total** sejajar dan tombol memenuhi lebar dengan rasio 1:2 di desktop/mobile. Mode memakai garis aktif; kartu menampilkan nama ringkas tanpa mengulang “Comp.”, tetapi nama aksesibel dipertahankan. Microcopy/status berulang dihapus. Handle geser disembunyikan khusus panel ini; X dan Batal tetap tersedia, bersama Escape/backdrop. Overlay mendapat prop opsional `className` dan `showHandle` dengan perilaku default existing dipertahankan.

Pemeriksaan aktual yang lulus:

- **24/24 unit test**, termasuk kuota proaktif enam equipment, pembatalan checkbox draft pada kuota kecil dan perhitungan tambahan kompartemen parsial/koordinat duplikat.
- **26/26 tes browser HTTPS dalam satu run** pada empat image aplikasi baru dan database QA terisolasi. Semua alur pemilihan, 450 bag, retry setelah respons terputus, batas 500/501, role/scope, SSO, R22, peta, hover dan dropdown tetap lulus.
- Tes geometri panel pada delapan kombinasi dua tema × 320×568, 390×640, 390×844 dan 1440×1000 memverifikasi angka sejajar (<1 px), tombol memenuhi footer dengan rasio 1:2, tidak ada overflow root dialog, serta area gulir terpisah dari footer. Area daftar tetap >200 px pada layar terkecil, >240 px pada 390×640 dan >400 px pada layar lebih tinggi. Pesan error menambah tinggi footer maksimal 17 px; angka 544 berbeda dari warna teks standar dan tombol apply ditolak. Kompartemen terakhir dapat dijangkau dan indikator batas scroll memperbarui statusnya.
- Kapasitas 136/128 dan label sisi diperiksa pada seluruh enam equipment, kedua tema dan mobile. Checkbox keempat setelah 408/384 bag menjadi nonaktif; melepas salah satu checkbox kembali membuka kuota. Screenshot panel normal, kuota penuh/berlebih dan ringkasan diperiksa visual pada mobile serta desktop.
- Build standalone **keempat aplikasi**, typecheck root dan Bag Filter, pemeriksaan format serta whitespace lulus pada Node.js 26.12.1 / Next.js 16.4.2. Tidak ada perubahan schema atau kontrak HTTP.

Bukti privat: `.deploy/map-mobile/build-bulk-polish-*.log` dan `bulk-polish-qa/` (hasil, browser log, laporan dan screenshot `bulk-polish-*`). Container, database/volume dan network QA unik telah dibersihkan; tidak membuka port host. Tidak mengubah data perusahaan, arsip database nyata atau deployment VPS. Pengujian menggunakan Chromium dengan emulasi viewport; tidak menyatakan pengujian perangkat fisik Safari/iPhone/Android.

## Pemilihan banyak bag dan Urungkan — 3 November 2026

Ditambahkan sheet **Pilih banyak** pada detail kompartemen untuk operator/admin: beberapa kompartemen penuh atau area inklusif kolom/baris. Titik rentang terbalik dinormalisasi dan posisi tumpang tindih tidak digandakan. Pratinjau jumlah serta pesan kelebihan batas tetap terlihat di footer saat daftar digulir. Penambahan yang melewati 500 ditolak seluruhnya. **Undo** memulihkan satu perubahan seleksi, termasuk clear dan satu gestur drag; pembatalan/overflow drag mengembalikan basis pilihannya. Form pencatatan memakai kelompok kompartemen tertutup dengan koordinat yang dapat dibuka/dikeluarkan individual.

Pemeriksaan aktual yang lulus:

- **22/22 unit test**, termasuk enam tes baru untuk kedua sisi enam equipment, orientasi label, rentang terbalik/baris/kolom/stiffener, 408 + 42 = 450, deduplikasi, batas 500/501, pengecualian individual, clear/undo/reset dan atomisitas seleksi drag. Reducer murni tidak menjalankan side effect dalam updater React.
- **3/3 tes browser fitur baru pada run final** melalui HTTPS dan build produksi terisolasi. Contoh 450 bag diperiksa sampai seluruh koordinat payload dan riwayat persis sesuai tiga kompartemen penuh ditambah area A–G/baris 1–6 kompartemen keempat. Respons save pertama sengaja diputus setelah server menyimpan; retry mempertahankan key/payload, menghasilkan satu batch dengan 450 pemasangan. Form tetap membawa draft dan kontrol terkunci selama save.
- Dua belas kombinasi enam equipment × terang/gelap pada 390 px lulus untuk pilihan lintas sisi, label lapangan, area terbalik, Batal/Escape, draft baru ketika dibuka ulang dan ringkasan tertutup. Tes desktop memeriksa preview 544 ditolak, 500 diterima, 501 ditolak tanpa mengubah pilihan/undo, pengurangan individual dan pembatasan viewer/scope equipment melalui API langsung.
- **22 tes regresi existing lulus** dalam run lengkap yang sama dengan dua tes baru awal; mencakup 84 kombinasi geometri peta, swipe, SSO, R22, tema, menu, hover, dropdown dan pencatatan Bag Filter. Satu tes baru sempat gagal akibat selector harness mencocokkan alert tersembunyi/announcer Next; selector dibatasi ke area aktif dan ketiga tes baru dijalankan ulang sampai lulus. Selector tombol saat busy juga memakai `aria-busy` karena label visual disembunyikan oleh komponen Button existing. Tidak menyatakan satu run penuh 25/25; bukti run regresi dan run final fitur disimpan terpisah.
- Typecheck root dan Bag Filter, build standalone Bag Filter Node.js 26.12.1/Next.js 16.4.2, format dan whitespace lulus. Screenshot sheet, area dan ringkasan desktop/mobile terang/gelap ditinjau visual. Pratinjau angka dipindahkan ke footer sticky setelah tinjauan mobile agar tetap terlihat saat memilih kompartemen.

Bukti privat: `.deploy/map-mobile/build-bulk.log`, `bulk-mobile.png`, `bulk-summary-mobile.png`, folder `bulk-qa/` (regresi lengkap) dan `bulk-final-qa/` (3/3 fitur final). Database, volume, network dan container QA bernama unik telah dibersihkan; tidak membuka port host. Transaksi dan retry diuji dengan MySQL fixture melalui API; suite integrasi server terpisah tidak diulang. Aplikasi lain memakai image baseline UI sebelumnya. Tidak mengubah schema/API, data perusahaan, arsip sumber, atau VPS; seleksi tetap di memori halaman sampai Simpan.

## Keseragaman grid kompartemen desktop — 3 November 2026

Bug direproduksi melalui pengukuran DOM: track nomor baris `0.8fr` masih mempunyai minimum intrinsik yang mengikuti isi setiap baris. Pada overview 422-BF1 di 1440 px, nomor dua digit mengambil lebar 9,34 px sedangkan satu digit 4,67 px; kotak bag menjadi sekitar 4,86 px dan 5,44 px dengan awal kolom bergeser 4,67 px. Header A–H juga belum memakai jarak horizontal yang sama dengan baris bag.

Track nomor diganti gutter bersama pada seluruh baris dan header, dengan ukuran desktop `clamp(12px, 0.75vw, 16px)` dan mode scroll tetap 16 px. Angka tabular serta line-height eksplisit menjaga tinggi baris. Hasil di 1440 px: kedua kelompok memakai kotak sekitar 4,53 × 4,53 px dengan awal kolom yang sama; di 2552 px keduanya sekitar 8,58 × 8,58 px. Jeda stiffener tetap terpisah dari jarak antarbaris normal. Ukuran mobile 140 px serta penyesuaian existing identitas kolom 9 px/judul 40 px dipertahankan; assertion dan dokumentasi aktif diselaraskan dengan konfigurasi tersebut.

Pemeriksaan aktual:

- **3/3 tes browser peta HTTPS lulus** pada build produksi terisolasi, mencakup **84 kombinasi** enam equipment × viewport 320/390/768/1024/1440/1920/2552 px × dua tema. Semua kompartemen diperiksa: dimensi sel persegi, lebar/tinggi dan posisi kolom yang sama antarbaris, jarak vertikal konsisten di luar margin stiffener, serta pusat label A–H/H–A tepat di tengah sel (toleransi subpixel 0,05 px).
- Orientasi, seluruh koordinat, stiffener, tidak ada overflow halaman, scroll mobile, pilihan bag, keyboard, perubahan tema/filter, serta resize/sidebar tetap lulus.
- Typecheck root, build standalone Bag Filter pada Node.js 26.12.1/Next.js 16.4.2, format dan whitespace lulus. Screenshot sebelum/sesudah development serta screenshot produksi perwakilan desktop dan mobile ditinjau visual.

Bukti privat: `.deploy/map-mobile/geometry-before.json`, `geometry-after.json`, screenshot `geometry-*.png`, `build-geometry.log` dan subfolder `geometry-qa/`. Container, network dan database fixture QA dibersihkan. Tidak ada migrasi, perubahan API, pengujian ke database nyata atau pembaruan VPS. Suite unit dan regresi lengkap tidak diulang untuk koreksi CSS ini.

## Penyempurnaan ukuran peta mobile — 3 November 2026

Menindaklanjuti tinjauan pengguna, kompartemen pada mode scroll diperkecil dari 176 menjadi **140 px** (sekitar 20%), dengan jarak 10 px dan gutter nomor baris 16 px. Font nomor baris **10 px**, identitas kolom **8 px**, serta judul kompartemen **10 px**. Tombol navigasi dan judul kompartemen tetap memiliki tinggi target sentuh 44 px; detail bag serta susunan desktop pada kontainer luas tidak diubah. Langkah tombol/keyboard mengikuti ukuran aktual menjadi 150 px per kolom.

Pemeriksaan sesudah tuning:

- **3/3 tes browser peta melalui HTTPS lulus** pada build produksi terisolasi, meliputi 60 kombinasi enam equipment × lima viewport × dua tema, keterjangkauan kompartemen terakhir, orientasi, kesejajaran kedua sisi, font baru dan tidak ada overflow halaman.
- Swipe horizontal/vertikal, pencegahan pilihan tidak disengaja, keyboard, pilihan lintas kompartemen, pergantian tema/filter serta perubahan sidebar/orientasi tetap lulus. Target detail mobile tetap minimal 44 px.
- Build standalone Bag Filter pada Node.js 26.12.1 / Next.js 16.4.2, termasuk pemeriksaan TypeScript bawaan build, pemeriksaan format dan whitespace lulus. Screenshot development dan produksi terang/gelap 390 px ditinjau secara visual. Desktop 1440 px tetap mengikuti ukuran sebelumnya.

Bukti privat baru berada pada `.deploy/map-mobile/compact-*.png`, `compact.json`, `build-compact.log` dan subfolder `compact-qa/` (hasil, log, screenshot serta laporan browser). Fixture/container/network QA telah dibersihkan. Tidak mengulang 22 tes regresi lengkap atau unit test untuk tuning ukuran CSS ini; hasil sebelumnya tercatat di bawah. Tidak ada perubahan database, API atau deployment VPS.

## Perbaikan peta kompartemen mobile — 3 November 2026

Bug direproduksi pada development lokal: overview 422-BF1 di viewport 390 px merapatkan setiap kompartemen menjadi sekitar 17,7 px dan nomor baris 6 px. Kedua sisi kini memakai satu kanvas scroll horizontal pada kontainer di bawah 960 px, dengan lebar kompartemen 176 px, jarak 12 px, dan nomor baris 12 px. Judul serta legenda tetap di luar scroll. Tombol navigasi, indikator tepi, keyboard, reduced motion dan pencegahan pilihan saat pan ditambahkan. Statistik equipment ditumpuk pada mobile. Koordinat, orientasi, warna umur dan jeda stiffener dipertahankan.

Pemeriksaan aktual:

- **22/22 tes browser Chromium melalui HTTPS lulus** pada deployment produksi terisolasi, termasuk tiga tes peta baru dan seluruh 19 tes regresi existing: SSO, izin, pencatatan Bag Filter/R22, tema, drawer, hover dan dropdown.
- **60 kombinasi** enam equipment × viewport 320/390/768/1024/1440 px × terang/gelap lulus: jumlah posisi, penomoran dan orientasi kedua sisi, stiffener, ukuran label, keterjangkauan kompartemen terakhir, kesejajaran atas–bawah dan tidak ada overflow horizontal halaman. Target detail mobile tetap minimal 44 px; kartu statistik tersusun vertikal pada 320/390 px.
- Gesture sentuh native diuji melalui Chromium CDP: swipe horizontal menggeser kanvas, swipe vertikal menggulir halaman, keduanya tidak memilih bag. Tombol menggeser 188 px per kolom; Home/End dan panah bekerja. Aktivasi judul melalui keyboard setelah pan tetap bekerja. Pilihan lintas kompartemen serta posisi scroll bertahan saat tema/filter berubah; membuka equipment berbeda kembali ke kiri. Resize, rotasi viewport dan sidebar diperluas/diciutkan memperbarui mode serta status tombol.
- Typecheck root dan aplikasi Bag Filter, **16/16 unit test**, build standalone Bag Filter pada Node.js **26.12.1** / Next.js **16.4.2**, pemeriksaan format file perubahan dan whitespace lulus. Aplikasi lain pada pengujian browser memakai image baseline UI sebelumnya; tidak dibangun ulang untuk perubahan peta ini.
- Screenshot sebelum/sesudah development 1440/390 px dan 24 screenshot overview enam equipment × dua tema × desktop/mobile disimpan. Tampilan perwakilan ketiga jenis peta pada terang/gelap ditinjau secara visual. Run pertama tes baru menemukan assertion yang keliru menganggap abu-abu bag kosong tetap sama setelah berganti tema; assertion diperbaiki agar memeriksa pilihan dan definisi warna data tetap utuh. Hasil di atas adalah run final sesudah koreksi.

Bukti privat: `.deploy/map-mobile/before.json`, `before-*.png`, `after-*.png`, `build.log`, `browser.log`, `result.json`, serta screenshot/laporan di subfolder `browser` dan `report`. Database MySQL fixture, network dan container QA bernama unik telah dibersihkan; tidak membuka port host. Tidak ada migrasi atau perubahan API; arsip database nyata, VPS dan data perusahaan tidak disentuh. Pengujian ini tidak menyatakan verifikasi fisik Safari/iPhone/Android atau deployment VPS.

## Penyempurnaan garis submenu sidebar — 2 November 2026

Struktur submenu Consumables dan Bag Filter diganti menjadi `NavigationTree` dengan `ul/li` bersarang. Garis kontainer dan pseudo-element tautan yang bertumpuk diganti segmen per item: batang/cabang 1 px, sudut 6 px, indentasi seragam dan titik cabang di tengah baris. Item terakhir mengakhiri batang pada cabangnya; subgrup Equipment tidak menimbulkan celah pada batang induk. Penanda aktif, hover dan focus mengikuti token tema. Tinggi baris tetap 36 px desktop dan 44 px mobile.

Pemeriksaan aktual yang lulus:

- **68 pemeriksaan geometri cabang** pada delapan kombinasi Consumables/Bag Filter × light/dark × desktop 1440/mobile 390: titik cabang sejajar tengah baris, segmen antarsaudara tanpa celah, dan ujung batang terakhir tidak memanjang melewati cabang. Screenshot termasuk submenu equipment bertingkat dan item terakhir saat scroll diperiksa secara visual.
- **19/19 tes browser HTTPS** pada build produksi terisolasi, mencakup menu mobile, disclosure, navigasi, keyboard, role, hover, tema dan alur operasional yang sudah ada.
- Build standalone empat aplikasi, typecheck root dan pemeriksaan format lulus. Tidak ada perubahan schema/API atau pengujian pada VPS/arsip database nyata.

Bukti privat: `.deploy/sidebar-tree/geometry.json`, screenshot dan `build-*.log`; suite browser pada `.deploy/tree-qa-444ea66d/`. Container QA sementara telah ditutup. Detail aturan komponen tercantum di [UI-THEME](UI-THEME.md).

## Perbaikan drawer navigasi mobile — 2 November 2026

Bug direproduksi pada development lokal: aturan legacy `flex-wrap: wrap` tetap aktif setelah arah navigasi mobile berubah menjadi kolom. Grup aplikasi dengan submenu panjang pindah ke kolom di sebelah kanan, lalu terpotong oleh `overflow-x: hidden`. Pada viewport 390 px, area navigasi hanya 246 px tetapi isi melebar menjadi 617 px di Bag Filter dan 476 px di Consumables. Portal tidak menunjukkan masalah karena menunya lebih pendek. Pemeriksaan DOM `toBeVisible` terdahulu belum mendeteksi clipping ini.

Navigasi utama sekarang memakai satu kolom tanpa wrapping; setiap grup mempertahankan tinggi kontennya dan submenu panjang digulir vertikal. Kontrol akun dan sesi tetap dapat dijangkau. Pesan aktivitas kosong Consumables juga diperbarui menjadi “Belum ada dokumen di stok R22.”

Pemeriksaan aktual:

- **19/19 tes browser HTTPS** lulus pada production build terisolasi, termasuk dua regresi baru yang memeriksa lebar scroll, posisi grup di dalam drawer, dan intersection viewport setiap tautan setelah scroll. Tes mencakup Portal, Bag Filter dan Consumables pada 390×844, 390×640 dan 767×900 dalam tema terang/gelap, preferensi sidebar ciut, buka/tutup submenu, perpindahan aplikasi, fokus Escape, serta keterjangkauan profil/admin/logout.
- Regresi desktop, tema, hover, dropdown, SSO, pencatatan R22 dan enam peta Bag Filter tetap lulus dalam suite yang sama.
- Build standalone keempat aplikasi, typecheck root dan pemeriksaan format seluruh workspace lulus. Perubahan ini tidak memerlukan migrasi database.
- Probe browser lokal sesudah perbaikan menunjukkan `scrollWidth === clientWidth === 246` pada ketiga konteks; halaman panjang mempunyai scroll vertikal. Screenshot produksi terang/gelap dan screenshot development diperiksa secara visual.

Bukti privat: `.deploy/nav-qa-83307754/result.json`, `browser.log` dan `browser/mobile-nav-*.png`; build dan perbandingan layout sebelum/sesudah berada di `.deploy/mobile-navigation/`. Container QA sementara sudah ditutup. Development tetap berjalan pada `https://localhost:9443`; arsip data nyata dan VPS tidak disentuh.

## Consumable Room v1.1 — R22 satu stok, 2 November 2026

Fase 1–5 dan penyederhanaan tanpa fitur Lokasi diuji pada Windows dengan Node.js **26.12.1**, dependency terkunci, serta Docker Linux **MySQL 8.4**. Uji integrasi/HTTPS/restore memakai container dan network bernama unik, tanpa port host. Database arsip nyata `plant-v2-test` tetap beku dan tidak dipakai pengujian ini. VPS tidak diubah.

| Pemeriksaan aktual                | Hasil                                                                                                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Format seluruh workspace          | Prettier check lulus; beberapa file baseline dinormalisasi formatnya                                                                                                                                          |
| Typecheck                         | Root dan empat aplikasi lulus                                                                                                                                                                                 |
| Unit                              | **16/16** lulus: presisi, HEC, alias, konversi, role, parser CSV, regresi equipment/umur/idempotensi                                                                                                          |
| Integrasi MySQL                   | **33/33** lulus: transaksi multi-item, seluruh kekurangan baris, concurrency, replay, rollback audit, K3, snapshot SAP, pagination >300, naming, grant, Auth dan Bag Filter                                   |
| Migrasi                           | v1 → 0002 mempertahankan ledger/ID/pack/idempotensi; 0003 menolak fixture noncanonical tanpa perubahan; instalasi kosong, master-only, konflik tujuan dan rerun lulus                                         |
| Build                             | Standalone Docker keempat aplikasi lulus, termasuk route dokumen dan penghapusan metadata lokasi                                                                                                              |
| Browser HTTPS produksi terisolasi | **17/17** lulus: alur stok tunggal, 20-line Picklist, cetak A4, empat role, field lokasi 400, endpoint lokasi 410/metadata 404, pencabutan grant, SSO, tema, hover, klik luar, keyboard dan regresi enam peta |
| Pemeriksaan ulang UI akhir        | **3/3** alur R22 lulus sesudah perbaikan duplikasi rak dan susunan switch cashier; screenshot diambil dengan reduced motion agar tidak menangkap animasi tema                                                 |
| Backup/restore terisolasi         | Dump ketiga database dipulihkan ke MySQL lain; fingerprint isi **27 tabel** identik, termasuk dokumen, sekuens dan idempotensi                                                                                |
| Development lokal                 | `dev:up` lulus; preflight CLI ready dengan nol inventory/ledger/dokumen, ruang R22 tepat satu; smoke browser `https://localhost:9443` lulus, akun/password existing dipertahankan                             |

Bukti lokal privat: `.deploy/ci-check-6dcc64682c/result.json`, `.deploy/r22-qa-912a1301/` (17 tes dan restore), `.deploy/r22-qa-b3e122e5/browser-recheck.log` (pemeriksaan UI akhir), `.deploy/r22-final/build-*.log`, dan `.deploy/dev/verification/`. Screenshot Consume, modal jumlah, Picklist desktop/mobile, stok light/dark serta bukti print ada pada subfolder `browser/` bukti pemeriksaan ulang. Data fixture sintetis dan dump tidak dikomit. Screenshot utama diperiksa secara visual; viewport 1440 px dan 390 px tidak mempunyai overflow horizontal pada alur yang diuji.

Script smoke disesuaikan dengan nama menu/grant R22, kredensial development `PASSWORD` maupun `DEV_PASSWORD`, dan selector heading mobile yang tidak memilih label sidebar tersembunyi. Pengujian browser awal yang masih mengharapkan tiga tab Pengelolaan diperbarui menjadi dua; hasil pada tabel adalah run sesudah koreksi, bukan hasil gagal awal.

Perintah typecheck/unit/Prettier host dijalankan lewat binary Node yang dipin (ekuivalen script pnpm); build memakai pnpm terkunci di Docker. Tidak dilakukan uji semua file perusahaan atau pemulihan VPS pada fase ini. CI GitHub dan penerimaan pemilik pada produksi menunggu rilis/push dan checkpoint upgrade R22 (`docs/deployment/R22-UPGRADE.md`, sudah diarsipkan/dihapus); hasil lokal tidak menyatakan produksi telah diperbarui.

## Runtime development terisolasi MacBook Apple Silicon — 2 November 2026

Workspace v2 disiapkan di `/Users/SAF/Developer/plant-area-system-v2` pada macOS `arm64` (direktori `/Users/SAF/Developer/plant-area-system` yang berisi repositori v1 SQLite beserta perubahan lokal dipertahankan utuh sesuai konfirmasi pemilik). Runtime memakai Node.js `26.12.1` (`darwin-arm64` melalui `fnm` tanpa mengubah Node global sistem), `pnpm 12.14.0` dengan frozen lockfile, serta Docker Desktop Linux Engine (`aarch64`, context lokal `desktop-linux`).

Temuan spesifik macOS yang diperbaiki:

- Pada mount VirtioFS Docker Desktop macOS, pengujian `[ -x /docker-entrypoint-initdb.d/01-plant.sh ]` di `docker-entrypoint.sh` image `mysql:8.4` mengembalikan benar meskipun file host bermode `0644`, tetapi kernel Linux menolak `execve()` dengan `/bin/bash: bad interpreter: Permission denied`. Mode eksekusi `0755` ditambahkan pada `infra/mysql/init.sh` dan `infra/mysql/backup.sh` di indeks Git serta dipastikan oleh `scripts/dev.ts` saat `dev:setup`.
- Ditambahkan `scripts/smoke-dev.ts` (`pnpm dev:smoke`) yang menguji khusus runtime `plant-v2-dev` (`https://localhost:9443` dan MySQL `127.0.0.1:14306` dengan `TEST_DATABASE=0`) tanpa menyentuh `plant-v2-test` atau produksi, termasuk pemeriksaan upgrade WebSocket HMR Next.js 16.4.2 (`/_next/hmr`, `/auth/_next/hmr`, `/bag-filter/_next/hmr`, `/consumables/_next/hmr`).

Pemeriksaan aktual yang lulus pada MacBook ini:

- `node scripts/generate-brand.mjs --check`, `pnpm typecheck` (root + keempat aplikasi), `pnpm test` (12 unit test), dan `pnpm build` (standalone production build keempat aplikasi) lulus pada Node.js `26.12.1`.
- `pnpm dev:setup` dan `pnpm dev:up` membangun `plant-tools:dev`, menjalankan migrasi serta bootstrap pada volume baru `plant-v2-dev_mysql-data`, dan menyalakan keenam container (`mysql`, `auth`, `portal`, `bag-filter`, `consumables`, `nginx`) dengan binding hanya pada `127.0.0.1` (`9443`, `9080`, `14306`).
- `pnpm dev:smoke` melalui Chromium memverifikasi redirect HTTP 308, keempat favicon publik, penutupan endpoint internal (`404`), penolakan header identitas palsu (`401`) dan origin asing (`403`), wajib ganti password awal `developer@example.test`, penyimpanan kredensial baru ke `.deploy/dev/login.env` (`0600`), cookie sesi `Secure`/`HttpOnly`/`Lax`/`Path=/`, pemuatan CSS/JS keempat zona, pergantian tema Terang/Gelap, pembaruan profil, halaman Kelola akses, keenam peta Bag Filter (`18.784` koordinat) beserta sheet Brand/Pabrikan, siklus hidup lokasi/material/saldo awal sintetis Consumable Room (dibersihkan kembali), viewport mobile `390x844` tanpa horizontal overflow, dan pencabutan akses API sesudah logout.
- Uji hot reload langsung pada `apps/auth/app/forms.tsx` dan `packages/ui/src/tokens.css` terbukti memperbarui DOM dan computed style di browser terbuka tanpa rebuild container, lalu dikembalikan ke kondisi semula.
- Restart keenam container mempertahankan seluruh state database (`1` admin, `must_change_password=0`, `2` grant aplikasi, `5` katalog aplikasi, `6` equipment, `18.784` koordinat); pengulangan `pnpm dev:setup` dan `pnpm dev:up` mempertahankan hash SHA-256 seluruh file `.env` dan sertifikat tanpa merotasi rahasia atau menduplikasi data.

Sertifikat localhost di `.deploy/dev/certs/tls.crt` masih self-signed dan belum dipasang ke macOS Keychain. Handover lengkap dan lokasi kredensial privat tersimpan di `.deploy/dev/DEV-HANDOVER.md`.

## Perbaikan tes waktu sesi pada CI — 25 Oktober 2026

[Run 40201041233](https://github.com/linearsaf/Plant-Area-System-v2/actions/runs/40201041233) gagal pada assertion `expiresAt - createdAt === 28.800.000`: hasil aktual 28.799.999 ms. Source Better Auth 1.7.12 membaca waktu secara terpisah saat mengisi kedua field, sehingga perbedaan satu milidetik sah. Assertion yang gagal juga menghentikan langkah reset password dan menyebabkan kegagalan lanjutan pada subtest limiter.

Tes kini mencatat awal/akhir login dan memeriksa bahwa waktu pembuatan berada dalam rentang itu serta kedaluwarsa berada pada rentang yang sama ditambah tepat delapan jam. Pemeriksaan expiry tidak diperpanjang setelah pembacaan sesi tetap dipertahankan. Subtest limiter menyiapkan password fixture secara eksplisit. Tidak mengubah konfigurasi sesi, kontrol keamanan, dependency atau schema produksi.

Root `tsc --noEmit`, format file yang diubah dan seluruh 24 pemeriksaan integrasi pada empat file lulus dengan Node.js 26.12.1/MySQL 8.4 dalam container sementara. MySQL memakai network namespace tersendiri tanpa host port; tidak memakai database development, arsip sumber, atau VPS. Container/volume/network sementara dibersihkan setelah pengujian. Bukti privat: `.deploy/ci-check-c5a51c0fd9/result.json`. Hasil runner lokal ini belum merupakan bukti seluruh tahapan GitHub Actions lulus.

## Integrasi identitas TQ-CMMS — 25 Oktober 2026

Kedua SVG sumber dipertahankan di `brand/`. Generator mengekspor geometri ke komponen UI bersama dan favicon empat aplikasi; XML DTD/metadata editor/ID tidak dibawa ke output. Pemeriksaan generator `--check` dan root TypeScript lulus; typecheck keempat aplikasi juga lulus pada container development Node.js 26.12.1. Konfigurasi Nginx development diuji dan gateway direstart dengan jalur publik favicon yang baru.

Chromium melalui HTTPS9443 memeriksa logo form login pada tema light/dark, warna ink/aksen, logo sidebar expanded/collapsed, serta logo halaman ganti password. Login dan navigasi Portal–Bag Filter–Consumables berhasil. Metadata favicon mengikuti prefix tiap aplikasi; keempat URL favicon merespons 200 dengan `image/svg+xml` tanpa sesi dan tanpa redirect login. Drawer navigasi kedua tema serta login mobile 390 px diperiksa; tidak ada overflow halaman atau page error. Screenshot desktop 1440 px dan mobile ditinjau. Bukti privat berada di `.deploy/brand-verification/`.

Tidak menjalankan build produksi keempat aplikasi atau suite bisnis/database untuk perubahan artwork ini. Pengujian memakai akun/database development; tidak mengubah VPS, data arsip sumber, scope, transaksi atau schema. Favicon SVG mengikuti preferensi warna browser/OS, sedangkan logo UI mengikuti tema aplikasi termasuk override manual.

## Runtime development terisolasi PC — 25 Oktober 2026

Runtime `plant-v2-dev` telah disiapkan dan dijalankan pada Docker Desktop Linux Engine di Windows melalui `scripts/dev.ts`, memakai Node.js 26.12.1. Gateway development HTTPS9443/HTTP9080 serta MySQL14306 hanya terikat loopback. Empat aplikasi memakai Next.js development server dan dependency Linux pada image tools. Runtime mempunyai volume dan rahasia baru; tidak memakai data VPS atau membuka kembali database arsip sumber migrasi.

Pemeriksaan yang benar-benar dijalankan:

- Build image tools dengan frozen lockfile, migrasi/bootstrap database development, empat healthcheck aplikasi, serta `nginx -t` lulus.
- Root `tsc --noEmit` dan 12 unit test lulus. Link lokal panduan diperiksa: 34 tautan tersedia. Ini bukan build produksi keempat aplikasi atau suite integrasi bisnis lengkap.
- Chromium memverifikasi login akun development, SSO Portal–Bag Filter–Consumables, logout dan penolakan API sesudah logout, respons JSON 401 anonim, serta penutupan endpoint internal. Pergantian password awal tersimpan dan password baru diverifikasi; kredensial hanya disimpan pada file privat development.
- Perubahan sementara source Auth dan CSS package UI terdeteksi melalui hot reload; perubahan uji dihapus kembali. Dashboard kedua aplikasi merespons JSON 200 dan tampilan lengkap Portal/Consumables ditinjau pada desktop 1440 px. Landing Bag Filter diperiksa pada mobile 390 px tanpa overflow. Tidak ada page error pada smoke browser yang lulus.
- Database development berisi satu admin, enam equipment dan 18.784 koordinat; nol pemasangan bag dan nol master material. Setup ulang mempertahankan hash credential/certificate. Perbandingan fingerprint sebelum/sesudah restart MySQL pada pengujian persistensi terakhir cocok persis.
- Fingerprint seluruh database arsip `plant-v2-test` sebelum/sesudah pekerjaan cocok persis. MySQL sumber tetap baca saja; enam container aplikasi/gateway/backup lama tetap berhenti. Tidak ada operasi VPS, impor data perusahaan, reset database nyata, maupun pengaktifan penulis sumber lama.

Bukti runtime, snapshot dan screenshot berada secara privat pada `.deploy/dev-verification/`; kredensial development terakhir pada `.deploy/dev/login.env`. Semua diabaikan Git/Docker. Sertifikat localhost masih self-signed dan belum dipercaya OS/browser. Runtime Mac belum diuji. Suite integration/E2E/operations lama tetap mengasumsikan project uji `plant-v2-test` sehingga tidak dijalankan pada PC sumber yang berisi arsip nyata.

## Sidebar dan dashboard Consumable Room — 23 Oktober 2026

Implementasi mengikuti [UI Polish](design/CONSUMABLE-ROOM-UI-POLISH.md). Preview HTTPS lokal telah diperbarui dengan empat image aplikasi. Tidak ada migrasi, perubahan query stok, atau perubahan izin untuk penyempurnaan ini.

- Sidebar mempunyai satu hierarki aplikasi, submenu sesuai aplikasi aktif, penanda halaman, flyout rail, area navigasi yang dapat scroll, serta akun/sesi ringkas di bawah. Halaman Audit Bag Filter sekarang menandai submenu Audit dengan benar.
- Dashboard Consumables mempunyai satu judul, hero chart dengan tiga KPI, kesiapan saldo awal, perhatian, serta rail aksi/aktivitas. Portal memakai varian ringkas. Chart mempunyai sumbu count integer, panel kuartal, keyboard/tap, dan mempertahankan angka distribusi ekstrem tanpa memperbesar bar kecil atau membuat bar nol.
- Delapan aktivitas dibatasi scroll internal, dengan deskripsi dua baris, metadata, jumlah, satuan, dan jenis. Nilai koreksi adalah selisih ledger. Skeleton mengikuti susunan halaman; error/retry mempertahankan tahun dan data terakhir. Link perhatian meneruskan filter ketersediaan ke Cek stok.

| Pemeriksaan          | Hasil aktual                                                                                                                                                                                    |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck/format     | Root TypeScript, pemeriksaan TypeScript melalui build empat Next.js, Prettier pada file terkait, dan `git diff --check` lulus                                                                   |
| Unit                 | 12 tes lulus, termasuk skala sumbu bilangan bulat/baseline nol; seluruh tes domain/warna lama tetap lulus                                                                                       |
| Build                | Auth, Portal, Bag Filter, Consumables berhasil dibangun sebagai container Node 26.12.1 dengan lockfile frozen                                                                                   |
| Browser HTTPS        | 9 skenario Chromium lulus dalam satu run: tiga UI polish, dua transaksi/akses Consumables, empat tema/peta/shell; pengujian visual diperiksa kembali setelah menambah screenshot 1920 px        |
| Sidebar              | Portal, Consumables, Bag Filter, Audit, Profil/Admin; expanded/rail/drawer, focus return, Ctrl+B, empat peran stok, serta batas viewport tinggi 768/900 px lulus                                |
| Chart                | Loading, semua nol, satu jenis, semua jenis, seimbang, 2/2/2/1.179, rincian keyboard, pergantian tahun, respons HTML gagal, dan retry lulus                                                     |
| Stok/SSO             | Saldo awal, penerimaan pack, pemakaian pecahan, history, peran/scope/API langsung, pergantian aplikasi, detail sesi WIB, serta logout yang mencabut akses kedua API lulus                       |
| Responsif/tema       | 1920, 1440, 1024, 768, 390 px; terang/gelap, tanpa overflow horizontal; mobile menyembunyikan sidebar desktop sebelum drawer terpasang agar tidak menambah tinggi halaman saat hydration/resize |
| Keterbacaan          | Pasangan token/warna dan focus diuji oleh suite tema; teks induk aplikasi baru juga diperiksa langsung minimal 4,5:1 dalam kedua tema. Keyboard/dialog/table chart memakai semantik native      |
| Referensi Bag Filter | PNG area `.dashboard-grid` pada 1440 px sebelum/sesudah identik: SHA-256 `800fdc126f3d4d3057d2100d39df065af3b189a9d39e3d1afb69d9828b24624e`; sidebar memang berubah sesuai rencana              |
| Gateway              | Uji pergantian IP dua aplikasi dengan sentinel HTML lulus tanpa restart Nginx; browser juga lulus setelah recreate empat aplikasi                                                               |

Screenshot terang/gelap 1440/1920/390 px diperiksa visual pada `.test-runtime/stock-polish-*.png`; perbandingan Bag Filter pada `.test-runtime/bag-gold-before.png` dan `.test-runtime/bag-gold-polish.png`. Screenshot sintetis memakai interception respons pada browser pengujian; angka tersebut tidak menjadi data produksi. Fixture baru dan suite transaksi browser membersihkan akun/lokasi/material/movement miliknya berdasarkan ID. Fixture historis preview tidak dihapus dan pemisahan preview pilot menjadi pekerjaan lingkungan tersendiri.

Saat pengerjaan, aturan CSS legacy pada link bersarang sempat membuat label induk terlalu pucat; specificity diperbaiki. Selector error awal juga sempat mencakup live region Next.js; pengujian kemudian dibatasi ke alert ringkasan dan seluruh run akhir lulus. Perubahan viewport sempat menambah ruang sidebar desktop sebelum hydration; CSS mobile dan penantian layout pada screenshot diperbaiki.

Batas: belum menjalankan NVDA/VoiceOver atau Firefox/Safari. Integrasi MySQL penuh dan backup/restore tidak diulang karena schema/query tidak berubah; alur transaksi dan guard tetap diuji terhadap MySQL lewat browser. Tidak menjalankan ulang suite platform yang mengubah password akun pilot; SSO/logout diuji dengan akun sementara milik suite ini. Context7 tidak tersedia; lifecycle fetch/cleanup mengacu pada tipe terpasang dan [dokumentasi React useEffect](https://react.dev/reference/react/useEffect).

Tanggal: 22 Oktober 2026. Lingkungan: host Windows dengan Node26.12.1, container Linux Node26.12.1, MySQL8.4.13, Nginx1.30.6, dan Chromium156 melalui Playwright1.64.1. HTTPS localhost8443 memakai sertifikat pengujian. Project Compose: `plant-v2-test`; database dan volume terpisah dari deployment produksi.

## Grafik kuartal dan jeda 561/562 — 23 Oktober 2026

Grafik Portal dan Bag Filter kini menampilkan Q1–Q4 dengan pilihan tahun, default tahun berjalan WIB. Agregasi tetap per pabrikan dan scope pengguna. Pembanding grafik adalah total tahun kalender sebelumnya, sedangkan KPI/distribusi tetap kondisi terkini. Peta 561/562 mempunyai jeda margin 9–10 pada overview dan detail, tanpa mengubah koordinat atau data pemasangan.

Typecheck, build ketiga aplikasi, delapan tes unit, 15 hasil integrasi MySQL, dan lima tes browser Chromium lulus. Fixture integrasi memeriksa seluruh batas kuartal WIB, pergantian tahun, agregasi brand, cakupan equipment, serta penolakan tahun di luar batas. Browser memeriksa pilihan tahun dan empat label Q1–Q4, 24 jeda overview per equipment 561/562, urutan baris sebelum/sesudah jeda pada kedua sisi, serta margin detail 8 px dalam tema terang/gelap. Smoke test SSO/pencatatan dan pemeriksaan responsif tetap lulus.

Screenshot grafik serta peta 561 ditinjau visual; peta 561/562 tersedia lokal di `test-results/quarter-gap-*.png`. Preview HTTPS lokal telah diperbarui. Tidak ada migrasi database; hasil ini validasi lokal perubahan kuartal/jeda, bukan hasil CI baru.

## Perbaikan startup MySQL pada CI Linux — 23 Oktober 2026

[Run pertama commit UI refresh](https://github.com/linearsaf/Plant-Area-System-v2/actions/runs/39908376470) lulus typecheck dan unit test, lalu gagal pada persiapan MySQL sebelum migrasi. Reproduksi memakai image MySQL 8.4.13 dan initializer berizin Linux `0644` menghasilkan `MYSQL_ONETIME_PASSWORD: unbound variable`: entrypoint men-source script, sehingga `set -u` bocor ke shell entrypoint. Script pada mount Windows dapat dieksekusi sebagai proses terpisah, sehingga pengujian dengan volume lama tidak mengungkap masalah ini.

Initializer kini mengisolasi opsi shell dalam subshell. Uji startup dengan database baru dan izin `0644` berhasil mencapai `healthy`; syntax Bash juga lulus. Healthcheck memakai koneksi TCP dan memeriksa kedua database agar server sementara saat inisialisasi tidak dianggap siap. Workflow memakai Ubuntu 24.04 yang dipin, action checkout/setup-node versi Node 24, serta log diagnostik sebelum cleanup jika gagal. Runtime aplikasi tetap Node 26.12.1. Pengujian ini memakai container dan penyimpanan sementara terpisah, tanpa menghapus data preview.

## UI refresh v2 — 23 Oktober 2026

Acuan tampilan aktif adalah brief di `docs/design/` dan [UI-THEME.md](UI-THEME.md). Bagian tema di bawah merupakan catatan historis yang telah digantikan refresh ini.

- Typecheck root dan build/typecheck ketiga aplikasi lulus pada Node 26.12.1. Image standalone diterapkan pada preview HTTPS lokal; Auth, Portal, Bag Filter, dan MySQL berstatus sehat. Tidak ada dependency UI baru atau migrasi database.
- Delapan tes unit lulus. Skala umur tujuh stop diuji pada seluruh 21.601 langkah jam sampai 900 hari dan nilai di atas batas; pemilihan teks sel berdasarkan luminansi menjaga rasio minimal 4,5:1. Koordinat enam equipment tetap 18.784 posisi unik.
- Lima belas hasil integrasi MySQL lulus, termasuk migrasi historis, transaksi/retry, pagination, autentikasi, serta agregasi dashboard dan aktivitas sesuai scope. Fixture memverifikasi pemasangan terkini, brand, tujuh bucket, periode 7/30 hari, scope kosong, serta tanggal pemasangan dekat pergantian hari WIB. Toleransi waktu ke depan tidak masuk keliru ke periode pembanding.
- Lima tes browser Chromium lulus: SSO/password awal/logout, isolasi gateway, peran/scope/API langsung, pencatatan Brand/Pabrikan lintas sisi, history/timeline, dan keenam peta. Pencarian cepat, notifikasi, grafik 7/30 hari, sidebar tersimpan/flyout, serta pembatalan konfirmasi reset password diuji.
- Pengujian tema mencakup Sistem/perubahan perangkat, override, reload, perpindahan aplikasi, antar-tab, event sessionStorage yang diabaikan, pemulihan lifecycle, storage diblokir, dan tema sebelum hydration dengan bundle framework diblokir. Tidak ditemukan page error atau hydration warning pada halaman yang diperiksa.
- Seleksi klik/Shift-click, marquee, keyboard/Shift+arrows, filter legenda, warna umur yang tidak berubah saat dipilih, draft sheet, kalender WIB beserta pilihan jam/menit, dan pergantian tema diuji. Detail mobile mempunyai sel minimal 44 px; label kolom tetap sejajar saat scroll internal. Nomor baris tetap di kiri.
- Pemeriksaan 28 pasangan token per tema lulus batas teks 4,5:1. Audit computed style pada sembilan halaman dalam kedua tema tidak menemukan teks di bawah batas pada keadaan yang diperiksa. Teks link equipment aktif diuji pada DOM sebenarnya untuk mencegah benturan CSS lama. Area gradien diperiksa melalui pasangan token batas warnanya; audit ini bukan sertifikasi aksesibilitas menyeluruh.
- Viewport 390, 640, 768, 1024, 1280, dan 1536 px diperiksa pada Portal, profil, admin, penggantian password, katalog, audit, dan keenam equipment tanpa scroll horizontal halaman. Smoke test platform juga memakai desktop 1440 px. Screenshot terang/gelap Portal, Auth, dan peta desktop/mobile ditinjau visual; berkas lokal berada di `test-results/refresh-*.png`.
- Temuan yang diperbaiki: Escape dropdown menutup parent sheet, timer toast ter-reset oleh rerender, konfirmasi reset password salah tempat, kontras link equipment aktif tertimpa CSS lama, header kolom detail ikut melekat saat scroll horizontal, serta label rentang umur yang salah karakter. Harness mengikuti kontrol custom dan mengabaikan subtree tersembunyi saat streaming Next.js.

Preferensi tampilan dan status aktivitas dibaca tersimpan pada browser, bukan pada akun. Notifikasi hanya menampilkan batch sesuai grant saat permintaan berlangsung; tidak membuat aktivitas dummy. Timer memakai kedaluwarsa sesi Auth tanpa memperpanjangnya. Semua fixture tetap di database uji terpisah. Validasi ini belum mencakup Safari/Firefox, gesture pada perangkat sentuh fisik, atau load test produksi. Context7 tidak tersedia pada tool sesi ini; primitive browser/React dirujuk ke dokumentasi resmi yang ditautkan pada panduan tema.

## Audit dark mode dan kontrol ikon — 23 Oktober 2026

- Dropdown topbar/Auth diganti tombol ikon 36 px (40 px mobile). Satu klik mengganti Terang/Gelap; pilihan Sistem dipindahkan ke Profil → Tampilan. Ikon, tooltip, dan `aria-pressed` mengikuti tema aktual, termasuk perubahan perangkat ketika mode Sistem aktif. Space/Enter juga diuji.
- Audit computed style pada tujuh halaman dark mode menemukan 52 label koordinat history dengan rasio hanya 1,11:1 pada preview sebelum perbaikan. Penyebabnya adalah warna hijau brand langsung pada latar gelap. Tombol kini memakai token informasi; kondisi normal, hover, dan focus lulus batas teks 4,5:1.
- Teks pendukung dark mode menjadi `#B5BEC6`; metadata history/timeline serta label koordinat diperbesar menjadi 12 px. Legenda diberi batas netral untuk membedakan warna umur tertua tanpa mengubah skala data.
- Audit ulang computed style pada Portal, profil, admin, penggantian password, katalog, peta 561, dan audit aplikasi tidak menemukan label teks tampil di bawah batas pada keadaan halaman yang diperiksa. Ini pemeriksaan keterbacaan lokal, bukan klaim sertifikasi aksesibilitas menyeluruh.
- Provider membaca ulang preferensi saat `pageshow` dari cache Back/Forward dan mengabaikan event sessionStorage. Pengujian lifecycle memakai event cache yang disimulasikan; belum mengklaim pengujian cache native di semua browser.
- Typecheck, build ketiga aplikasi, delapan unit test, dan lima tes browser Chromium lulus. Pengujian mencakup kedua tema, enam equipment, desktop/mobile, profile/System, preferensi antar-tab, storage diblokir, initial theme, draft, SSO, dan pencatatan. Screenshot Portal, Auth mobile, dan history setelah perbaikan ditinjau visual. Preview lokal telah diperbarui.

## Tema clean modern industrial — 23 Oktober 2026

- Typecheck root serta typecheck dalam build ketiga aplikasi lulus; image Next.js standalone Portal, Auth, dan Bag Filter berhasil dibangun pada Node 26.12.1 dan diterapkan pada preview lokal.
- Delapan tes unit lulus. Pengujian warna mempertahankan nilai umur lama dan memeriksa kontras teks pada seluruh 21.601 langkah jam sampai 900 hari, nilai kosong, dan umur di atas batas; minimum 4,5:1.
- Smoke test browser platform lulus: SSO, password awal, gateway, pencatatan Brand/Pabrikan, mobile, izin, dan logout. Tiga tes browser tema juga lulus, mencakup default/perubahan Sistem, override, reload, sinkronisasi antar-tab, nilai invalid, dan storage diblokir.
- Dengan bundle framework diblokir, tema tersimpan tetap sudah benar sebelum hydration. Tidak ditemukan page error atau hydration warning pada navigasi Portal, profil, admin, Auth, katalog, audit, dan keenam peta dalam kedua tema.
- Pemeriksaan 22 pasangan token per tema di Chromium lulus: teks minimal 4,5:1; border kontrol/focus yang diperiksa minimal 3:1. Pilihan bag, merek, dan alasan tetap utuh saat berganti tema; hover menu aktif serta focus keyboard diperiksa.
- Desktop 1440 px dan mobile 390 px pada halaman yang diuji tidak memiliki scroll horizontal. Screenshot Portal terang/gelap, peta desktop, detail mobile, serta form Auth tersedia lokal di `test-results/theme-*.png` dan ditinjau visual.
- Pengujian tambahan sempat gagal karena focus dipicu secara programatik setelah interaksi mouse dan cleanup fixture mengabaikan foreign key. Harness diperbaiki menggunakan Tab/Shift+Tab serta penghapusan child row dalam transaksi. Ketiga tes tema lulus saat dijalankan ulang; akun fixture gagal sebelumnya juga sudah dibersihkan.

Tidak ada migrasi database atau perubahan API untuk tema. Validasi browser ini menggunakan Chromium; belum mengklaim hasil Safari/Firefox atau browser lama tanpa dukungan CSS `light-dark()`. Rincian kontrak tema dan warna ada di [UI-THEME.md](UI-THEME.md).

## Posisi label kolom overview — 23 Oktober 2026

Label kolom sisi B pada 421/422 dan Selatan pada 561/562 dipindahkan tepat di bawah nama kompartemen, mengikuti L61/L62. Typecheck root dan build Bag Filter lulus. Pemeriksaan Chromium pada seluruh kompartemen sisi bawah keenam equipment memastikan urutan nama kompartemen → label kolom → grid, urutan huruf tetap benar, serta desktop tanpa scroll horizontal. Screenshot 421 ditinjau visual; preview lokal sudah diperbarui.

## Brand/Pabrikan — 23 Oktober 2026

- Typecheck root dan aplikasi Bag Filter, tujuh tes unit, 14 hasil integrasi MySQL, serta build container Bag Filter dan migrasi lulus.
- Empat pilihan merek diuji pada penyimpanan, history, timeline, audit, dan retry. Merek wajib untuk transaksi baru; perubahan merek dengan idempotency key yang sama ditolak. Retry transaksi lama tanpa merek tetap didukung.
- Migrasi `0002_batch_brand.sql` berhasil pada preview lokal setelah backup. Seluruh 67 batch lama mempertahankan ID dan hash; mereknya tetap NULL, ditampilkan sebagai **Belum tercatat**.
- Alur E2E Chromium lulus, termasuk pemilihan merek, penyimpanan, history/timeline, dan pengosongan pilihan setelah berhasil. Pemeriksaan browser tambahan pada keenam equipment memastikan empat pilihan wajib berada sebelum alasan.
- Screenshot form desktop/mobile tersedia lokal di `test-results/brand-form-*.png`; form mobile ditinjau visual dan tidak mempunyai scroll horizontal.

## Pembaruan equipment v2.1 — 23 Oktober 2026

Katalog enam equipment memiliki **18.784 koordinat**: 561/562 masing-masing 3.264, 421/422 masing-masing 4.080, dan L61/L62 masing-masing 2.048. Pengujian memakai Node 26.12.1 dan MySQL 8.4 pada lingkungan uji terpisah yang sama.

- Typecheck root dan ketiga aplikasi lulus; ketiga aplikasi berhasil dibangun menjadi container Next.js standalone.
- Tujuh tes unit lulus: identitas/label koordinat dapat dikonversi bolak-balik, batas per equipment, orientasi, umur, validasi batch, izin, dan redirect.
- Suite integrasi lulus: 14 hasil termasuk parent test, terdiri dari tiga tes migrasi dan sepuluh sub-skenario operasional/auth. Fixture migrasi memakai database sementara sendiri yang dihapus setelah selesai.
- Fixture 421 dan 422 membuktikan ID, posisi fisik, actor, waktu, dan history tetap; hash baru mendukung retry dengan batch semula. Kegagalan hash di tengah proses membatalkan seluruh perubahan. Konflik target, pengulangan migrasi, serta koordinat yang muncul kembali dari seed lama diuji. Scope baru hanya diberikan kepada bootstrap dan tidak ditambahkan kembali setelah pencabutan manual.
- Browser Chromium lulus: keenam kode tersedia, 422-BF2 ditolak, sudut peta A/B dan Timur/Barat benar, nomor baris kiri, stiffener ada, penyimpanan dua sisi satu batch, reload/persistence, label history, penolakan koordinat invalid, dan scope pengguna. Desktop 1440 dan mobile 390 tidak mempunyai scroll horizontal.
- Screenshot 421/422 serta L61/L62 tersedia lokal di `test-results/`; tampilan L61 desktop/mobile dan 421 desktop telah ditinjau visual.
- Uji operasi lulus: persistence setelah restart, fail-closed saat Auth berhenti, guard layanan langsung, serta backup/restore dengan perbandingan enam kelompok data.

Saat validasi ditemukan bahwa `docker compose start` dapat menjalankan container migrasi lama dan men-seed ulang koordinat lama. Referensi tambahan pada database uji diverifikasi tidak mempunyai transaksi lalu dibersihkan; container migrasi diganti. Runbook kini memakai `up --force-recreate` untuk migrasi dan migrasi memverifikasi katalog meskipun checkpoint sudah selesai. Tidak ada migrasi awal yang diubah, reset database, atau penonaktifan foreign key.

Hasil ini adalah validasi lokal pembaruan equipment. Bukti GitHub Actions di bagian baseline di bawah berlaku untuk commit awal, bukan perubahan v2.1 yang belum dipush. Orientasi tetap perlu penerimaan operator lapangan sebelum go-live.

## Pemeriksaan baseline 22 Oktober 2026 yang lulus

| Area                 | Bukti                                                                                                                        |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| Integritas referensi | Seluruh359 file ekspor lulus checksum; source dan PRD lama tidak diubah                                                      |
| TypeScript           | Root packages/scripts/tests serta ketiga aplikasi lulus typecheck                                                            |
| Build                | Portal, Auth, Bag Filter berhasil build Next.js standalone di Node26; image Linux masing-masing berhasil dibuat dan berjalan |
| Database             | Migrasi kedua database berhasil, dapat dijalankan ulang; seed14.688 koordinat tanpa transaksi produksi                       |
| Unit domain          | 6 tes: koordinat/balik Selatan, umur/warna, WIB/batas tanggal, validasi/canonical payload, izin, redirect aman               |
| Integrasi MySQL      | 10 sub-skenario, seluruhnya lulus (11 hasil termasuk parent test)                                                            |
| Browser gateway      | Alur terpadu SSO/akun/Bag Filter/admin lulus; tidak ada JavaScript page error                                                |
| Persistence          | Jumlah akun, sesi, batch, pemasangan, audit, koordinat sama setelah restart MySQL/Bag Filter                                 |
| Auth tidak tersedia  | Portal, Bag Filter, serta API keduanya memberi503 saat Auth dihentikan                                                       |
| Guard internal       | Pemanggilan langsung API Bag Filter dengan header identitas palsu ditolak401; internal Auth tanpa token ditolak403           |
| Backup/restore       | Dump harian dipulihkan ke container MySQL baru; jumlah enam kelompok data sama                                               |

## Cakupan pengujian

Integrasi menguji batch500, penolakan501/duplikat/koordinat salah, lima retry bersamaan menjadi satu batch, konflik payload409, kegagalan audit yang membatalkan seluruh transaksi, tanggal mundur, waktu sama, 55 batch bersamaan pada satu koordinat, kondisi terkini deterministik, grouping WO kosong, pencarian koordinat, dan pagination50 tanpa kehilangan record.

Autentikasi menguji password sementara wajib diganti, cookie Secure/HttpOnly/Lax/Path=/ tanpa Domain, sesi absolut delapan jam tanpa refresh, perubahan grant berlaku langsung, expiry, logout, deaktivasi, reset, pembatasan10kegagalan per akun/IP, reset bersamaan dengan login, serta12login paralel melebihi ukuran pool pengelolaan.

Browser memeriksa tujuan kembali dengan query lengkap, deep link/reload/aset, endpoint internal termasuk path terenkode, penolakan signup publik dan origin asing, halaman akun sementara, portal ke Bag Filter tanpa login ulang, kondisi equipment30kompartemen kosong, simulasi error history dan tombol retry, pemilihan lintas Utara/Selatan menjadi satu batch tanpa WO, pencarian history, viewport desktop1440 dan mobile390 tanpa scroll horizontal, izin viewer/operator/scope, penonaktifan aplikasi/akun, serta logout pada dua aplikasi. Screenshot login, portal, map desktop dan detail mobile ditinjau secara visual.

## Perbaikan yang ditemukan melalui tes

- Konversi raw DATETIME Drizzle harus eksplisit UTC; parsing sebagai waktu host WIB menggeser timeline/cursor tujuh jam.
- Redirect Nginx relatif harus mempertahankan port HTTPS pengujian. `absolute_redirect off` dan tujuan kembali terenkode mempertahankan deep link/query.
- Transaksi login tidak boleh mengunci user selama adapter Better Auth membuat sesi dalam transaksi berbeda. Pemeriksaan hash/status dilakukan kembali setelah login native, dengan lock yang mengurutkan reset/deaktivasi.
- Pool adapter Better Auth dipisahkan dari pool transaksi pengelolaan agar login paralel tidak menghabiskan koneksi untuk transaksi bersarang.
- Syntax JSX dan pengetikan filter katalog diperbaiki saat typecheck awal.

## Batas hasil

Ini validasi implementasi lokal, bukan persetujuan go-live di server organisasi. Workflow `.github/workflows/ci.yml` juga [lulus di GitHub Actions](https://github.com/linearsaf/Plant-Area-System-v2/actions/runs/39795844806) untuk commit awal `c3b704a` pada branch `main` (22 Oktober 2026, durasi 7 menit 54 detik).

Belum dilakukan load test skala produksi, browser selain Chromium, integrasi sertifikat/hostname organisasi, atau uji operator di lapangan. Target pemulihan empat jam perlu diukur ulang menggunakan volume data produksi. Backup lokal sudah diuji; penyalinan terenkripsi ke storage organisasi di luar host tetap merupakan tugas deployment.

Setelah validasi baseline 22 Oktober, preview lokal dikembalikan ke kondisi awal melalui script khusus database uji: satu admin bootstrap, seluruh grant bootstrap, dan tanpa transaksi pemasangan. Screenshot/laporan pengujian menggambarkan data fixture saat tes berjalan, bukan data operasional.

## Reproduksi

Ikuti README untuk menyiapkan database/bootstrap/gateway, kemudian:

```sh
pnpm typecheck
pnpm test
node --env-file=.test-runtime/host.env --import tsx --test --test-concurrency=1 tests/integration/*.test.ts
pnpm test:e2e
node --env-file=.test-runtime/host.env --import tsx scripts/test-operations.ts
node --env-file=.test-runtime/host.env --import tsx scripts/test-gateway-recovery.ts
pnpm check:export # opsional bila arsip tersedia di workspace lokal
```

Jangan menjalankan tes browser dan operasi secara bersamaan karena tes operasi sengaja menghentikan dependency.

## Consumable Room v1 — 23 Oktober 2026

Implementasi diuji pada Node.js 26.12.1, MySQL 8.4 di Linux containers Docker Desktop, dan gateway HTTPS lokal. Tidak menjalankan pengujian terhadap deployment produksi.

| Pemeriksaan                       | Hasil aktual                                                                                                                                                                                                    |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typecheck root dan empat aplikasi | Lulus; build Next.js juga memeriksa TypeScript setiap aplikasi                                                                                                                                                  |
| Unit test                         | 11 pemeriksaan lulus, mencakup fixed-point, locale, batas presisi, role/scope, dan mapping katalog                                                                                                              |
| Integrasi MySQL lengkap           | 24 pemeriksaan lulus; tujuh pemeriksaan stok dijalankan lagi setelah perubahan filter dan tetap lulus                                                                                                           |
| Build container                   | Auth, Portal, Bag Filter, Consumables, dan image tools berhasil dibangun dengan lockfile frozen                                                                                                                 |
| Browser HTTPS                     | 7 skenario lulus: alur Consumables + role/scope/gateway, dan seluruh regresi platform/tema/peta sebelumnya                                                                                                      |
| Visual                            | Screenshot desktop 1440 px dan mobile 390 px diperiksa pada kedua tema; audit mobile memakai kartu, stock memakai baris/kartu responsif, tidak ada overflow halaman pada seluruh halaman Consumables yang diuji |
| Draft dan tema                    | Jumlah/pekerjaan pemakaian tetap utuh sesudah perubahan tema                                                                                                                                                    |
| Impor katalog privat penuh        | Dry-run, apply, replay pada database sementara: 17.744 master, 43 satuan, 13 kategori; nol inventory, nol movement, nol isi pack yang diasumsikan; database sementara dihapus setelah verifikasi                |
| Migrasi                           | Upgrade volume lokal lama tanpa reset berhasil; fixture memastikan hanya bootstrap aktif diberi grant sekali, pencabutan/disabled dipertahankan, grant Bag Filter tetap ada                                     |
| Rekonsiliasi                      | Tidak ditemukan selisih antara saldo dan penjumlahan ledger                                                                                                                                                     |
| Restart dan fail closed           | Data tetap setelah restart MySQL/Bag Filter/Consumables; Auth berhenti menghasilkan 503 pada kedua aplikasi/API; header identitas palsu tidak melewati guard                                                    |
| Backup dan restore                | Dump tiga database berhasil dipulihkan ke MySQL terpisah, termasuk initializer aplikasi pada instance kosong; dibandingkan 14 tabel, total saldo/ledger, serta checksum ledger                                  |
| Integritas arsip                  | 359 file dan checksum ekspor tetap sesuai; katalog internal tidak masuk Git atau image                                                                                                                          |

Kasus stok yang dibuktikan: saldo awal nol/sekali; jumlah 0,1 + 0,2 presisi; konversi pack dan snapshot lama; master/pack stale; unit terkunci; koreksi versi stale; dua pengambilan bersamaan tanpa minus; retry concurrent satu ledger; key berbeda payload ditolak; kegagalan audit rollback seluruh transaksi; scope baca/tulis; pagination lebih dari 300 pergerakan dan material sama pada dua lokasi; batas kuartal/tanggal WIB.

Perbaikan dari pengujian: timestamp mentah driver MySQL dinormalisasi ke ISO UTC sebelum membentuk cursor; cursor inventory memakai ID pasangan material–lokasi; proxy admin mengenali grant aplikasi/lokasi baru; request pencarian lama dibatalkan; notifikasi tidak menghilangkan hasil sumber lain ketika salah satu gagal. Selector browser menggunakan role yang terlihat karena halaman sebelumnya dapat dipertahankan tersembunyi oleh router.

Artefak lokal: `.test-runtime/consumables-desktop-light.png`, `.test-runtime/consumables-desktop-dark.png`, `.test-runtime/consumables-mobile-dark.png`; laporan Playwright pada `playwright-report/`. Semuanya diabaikan Git. Backup terakhir uji restore `plant-20261023T111422Z.sql.gz` berada pada folder backup privat.

Batas validasi: RTO/kapasitas produksi belum diukur dengan beban aktual. Tidak ada migrasi stok atau transaksi operasional dari arsip. Impor produksi tetap tindakan eksplisit melalui CLI; lokasi, rak, isi pack dan saldo fisik aktual belum ditentukan oleh pengujian ini. Context7 tidak tersedia pada sesi ini; desain mengacu pada API versi terpin, tipe library terpasang, serta dokumentasi resmi MySQL/Drizzle/Next.js yang diperiksa saat perencanaan.

## Perbaikan routing gateway setelah restart — 23 Oktober 2026

Laporan dashboard gagal memuat JSON dan Consumable Room 404 berhasil direproduksi pada preview HTTPS. Akun yang dilaporkan aktif dan mempunyai role admin di kedua aplikasi. Nginx memakai alamat upstream yang di-resolve saat startup; setelah restart container, alamat Bag Filter dan Consumables tertukar. Kedua API dashboard mengembalikan HTML 404 dari aplikasi lain, sedangkan `/consumables` memakai aset Bag Filter. Healthcheck internal tetap sehat, sehingga pemeriksaan restart sebelumnya belum membuktikan akses terautentikasi melalui gateway.

Konfigurasi keempat upstream kini memakai shared zone dan resolusi DNS Docker dinamis (cache 5 detik). Template telah diterapkan pada Nginx lokal dan `nginx -t` lulus. Kedua API dashboard kembali 200 `application/json`; halaman Portal, Bag Filter, Consumable Room, dan Cek Stok kembali 200 dengan prefix aset masing-masing. Tidak ada perubahan role akun, password pengguna, atau migrasi data untuk perbaikan ini.

Pemeriksaan aktual:

- Typecheck root dan 11 unit test lulus.
- `scripts/test-gateway-recovery.ts` lulus: dua alamat lama ditempati layanan HTML sentinel, kedua aplikasi dipaksa memperoleh IP berbeda, lalu dashboard terautentikasi, halaman SSO, serta CSS/JS kembali benar tanpa restart Nginx. Akun verifikasi dan sentinel dibersihkan. Script ditambahkan ke CI setelah tes operasi; belum mengklaim hasil run GitHub baru.
- Satu skenario browser Chromium lulus: kedua ringkasan Portal dan ringkasan Consumables tampil, diikuti saldo awal, penerimaan pack, pemakaian, history, pergantian tema, mobile, serta perpindahan kembali ke Bag Filter/Portal tanpa login ulang. Tidak ada page error. Screenshot halaman yang pulih diperiksa di `.test-runtime/gateway-portal-recovered.png` dan `.test-runtime/gateway-consumables-recovered.png`.
- Percobaan browser awal gagal pada selector pengujian baru yang mencari `img`; grafik menggunakan role `figure`. Selector diperbaiki dan skenario dijalankan ulang hingga lulus.

Tidak menjalankan ulang build empat aplikasi, seluruh integrasi MySQL, atau backup/restore pada perbaikan routing ini; tidak ada perubahan source aplikasi maupun schema. Hasil sebelumnya tetap tercatat pada bagian Consumable Room v1, dengan batasan pemeriksaan restart yang dijelaskan di atas.

## Audit hover dan dropdown — 23 Oktober 2026

Perbaikan shared UI diverifikasi pada build produksi HTTPS lokal. Typecheck root, 12 unit test, build empat aplikasi, dan format file perbaikan lulus. Empat container aplikasi sehat setelah pembaruan. Sebanyak 14 skenario browser lulus dalam satu run, ditambah satu skenario pointer Tema di Portal yang lulus pada run terpisah: total 15 skenario unik.

TestSprite benar-benar dijalankan dengan akun sementara. Run akhir mencatat 0 passed, 2 failed, dan 1 blocked: pemeriksaan desktop parsial berhasil, tetapi aksi hover/resize tidak tersedia pada kontrol browser alat; temuan Tema tidak direproduksi pada tes pointer lokal. Status tersebut tidak digabung dengan hasil Playwright. Akun/sesi pengujian dicabut dan adapter/tunnel dihentikan. Detail temuan, batas pemeriksaan, serta pembersihan ada di [laporan interaksi UI](testing/UI-INTERACTION-RESULTS.md).

Tidak ada migrasi atau perubahan transaksi. Seluruh integrasi MySQL dan backup/restore tidak diulang pada audit interaksi ini.

## Perbaikan jaringan CI — 24 Oktober 2026

Run GitHub Actions [39988644093](https://github.com/linearsaf/Plant-Area-System-v2/actions/runs/39988644093) pada commit `384ec1e` gagal hanya di langkah **Gateway recovery after application IP changes**. Log runner menunjukkan Docker menolak `docker run --ip` karena jaringan menggunakan subnet otomatis, bukan subnet yang dikonfigurasi pengguna. Pada run yang sama, instalasi, typecheck/unit, integrasi MySQL, build, seluruh **16 tes browser**, restart/fail-closed, serta backup/restore sudah lulus.

Override pengujian yang dibuat `scripts/prepare-test.ts` sekarang mendeklarasikan IPAM subnet eksplisit. `scripts/test-gateway-recovery.ts` memeriksa konfigurasi dan jaringan aktif sebelum mengganti container; kedua container aplikasi stateless dihapus agar reservasi IP dilepas secara konsisten, kemudian dibuat ulang. Konfigurasi jaringan deployment produksi tidak berubah.

Verifikasi lokal aktual: typecheck root dan format file perubahan lulus; prepare mempertahankan kredensial yang ada; jaringan uji dibuat ulang tanpa menghapus volume MySQL. Jumlah akun/grant, batch/pemasangan Bag Filter, master/pergerakan material, serta total saldo stok sama sebelum dan sesudah proses. Tes recovery berhasil menempatkan dua sentinel pada IP lama, memberi IP baru kepada kedua aplikasi, dan memverifikasi dashboard JSON, halaman SSO, serta CSS/JS tanpa restart gateway. Akun fixture dan sentinel dibersihkan otomatis. Hasil lokal ini tidak menyatakan run CI perbaikan sudah lulus.

## Runbook VPS dan handover OpenClaw — 24 Oktober 2026

[Runbook tq-cmms.com](deployment/VPS-TQ-CMMS.md) dan handover OpenClaw (`docs/deployment/OPENCLAW-HANDOVER.md`, sudah diarsipkan/dihapus) disiapkan untuk Nginx existing di host. Override VPS divalidasi dengan Compose: hanya 127.0.0.1:18080/18443 dipublikasikan, aplikasi/MySQL tetap tanpa host port, private network tetap internal, serta environment/resource/logging merge benar. Dua puluh empat blok Bash diperiksa dengan `bash -n`; dua blok Python dikompilasi dan generator environment dijalankan pada fixture tanpa mencetak rahasia.

Fixture Nginx lokal memverifikasi kedua template, HTTP ACME webroot, redirect HTTPS, preservasi path/query/Host, overwrite forwarded/identity headers, maintenance khusus domain, dan TLS upstream dengan verifikasi aktif. Certificate backend yang tidak dipercaya menghasilkan502; trust valid kembali menghasilkan200. Alamat upstream fixture disesuaikan ke backend container terpisah. Container/network fixture dibersihkan. Dokumentasi sumber Docker/Nginx/Certbot diperiksa melalui Context7 dan sumber primer.

Tidak melakukan SSH, instalasi Docker pada VPS pengguna, perubahan DNS, issuance Let's Encrypt, impor katalog, atau deploy publik. Tidak menjalankan ulang build aplikasi/tes bisnis pada perubahan dokumentasi dan konfigurasi opsional ini. Hasil ini tidak menjamin kapasitas VPS pada beban operasional; OpenClaw harus memverifikasi checkpoint di server tujuan.

## Penggantian master Consumables dari workbook perusahaan — 24 Oktober 2026

Workbook sumber diperiksa tanpa diubah. Seluruh 17.744 master unik divalidasi dan dry-run importer lulus. Sesuai keputusan pengguna, stok SAP dan nilai finansial diabaikan; lokasi, rak, serta isi pack tidak diasumsikan. Sebanyak 99 MRP Type kosong dipertahankan kosong. Tidak ada saldo atau transaksi sumber yang diimpor.

Setelah backup database Consumables diverifikasi, aplikasi tersebut dihentikan sementara dan data contoh diganti dalam satu transaksi MySQL tanpa reset schema atau menonaktifkan foreign key. Hasil akhir: 17.744 master, nol lokasi/inventory/pergerakan/idempotensi, satu catatan impor, dan satu audit provenance. Seluruh field master dicocokkan terhadap sumber; replay importer tidak menambah record. Jumlah record Auth dan Bag Filter tetap sama. Aplikasi Consumables berhasil dimulai kembali.

Verifikasi baca melalui HTTPS gateway mengambil seluruh katalog dalam 355 halaman API, memeriksa pencarian/detail tiga sampel, 13 kategori, dashboard kosong, serta ketiadaan stok dan transaksi. Chromium memverifikasi katalog dan pencarian pada desktop 1440 px dan mobile 390 px: tidak ada page error atau overflow horizontal. Akun verifikasi sementara dibersihkan. Tidak mencatat transaksi stok untuk pengujian ini.

Preview ditandai berisi data nyata dan mode pengujian dinonaktifkan. Prepare serta konfigurasi browser test terbukti menolak penanda tersebut, termasuk ketika flag pengujian dipaksakan; file environment tetap utuh. Prepare pada fixture direktori kosong tetap berhasil dan pengulangannya mempertahankan kredensial. Typecheck root, format file perubahan, serta pemeriksaan whitespace lulus. Pengujian bisnis berikutnya memerlukan deployment terpisah. Workbook, adapter, backup, dan bukti rinci tetap lokal serta diabaikan Git/Docker. Tidak menjalankan ulang suite integrasi/E2E bisnis atau backup/restore ke database aktif yang kini berisi master perusahaan.

## Impor riwayat Bag Filter 561/562 — 24 Oktober 2026

Workbook manual dua sheet ditelaah melalui nilai, format tanggal/warna, merge, serta render sumber tanpa mengubah file. Terdapat 192 baris riwayat. Sesuai konfirmasi pengguna, tabel riwayat diutamakan jika berbeda dari peta, hanya koordinat terverifikasi yang diimpor, dan rentang OH 12–17 Maret 2026 memakai 17 Maret pukul 00.00 WIB. Tanggal lain tanpa jam juga memakai 00.00 WIB; konvensi ini dicatat dalam provenance. Brand/Pabrikan dan WO yang tidak tercantum tidak diasumsikan.

Setelah aplikasi Bag Filter dihentikan sementara dan backup diperiksa gzip/schema/checksum, 498 batch/4.503 pemasangan uji 561 diganti dalam satu transaksi MySQL. Sebelumnya 562 kosong. Hasil: 561 mempunyai 42 batch/3.295 pemasangan dan 2.600 posisi dengan riwayat; 562 mempunyai 56 batch/5.109 pemasangan dan 3.213 posisi dengan riwayat. Seluruh equipment lain, katalog, serta koordinat dipertahankan dengan pemeriksaan checksum. Tidak mengubah data bisnis Auth atau Consumables.

Enam baris duplikat antar-tabel tidak dihitung sebagai transaksi tambahan; 88 baris belum terverifikasi ditahan dalam laporan privat dengan referensi sel sumber. Masalah mencakup koordinat parsial yang tertimpa pada peta, tanggal kosong, perbedaan peta/tabel, dan QTY yang tersimpan sebagai serial tanggal Excel. Peta aplikasi menunjukkan pemasangan terakhir yang berhasil diverifikasi; riwayat manual belum lengkap, sehingga umur berdasarkan catatan dapat berbeda dari kondisi fisik yang belum diklarifikasi.

Verifikasi baca melalui HTTPS gateway mencocokkan seluruh 98 batch dan 8.404 koordinat riwayat terhadap manifest, termasuk pagination, pencarian tanggal, tanggal OH, penggantian Oktober, timeline beberapa kali penggantian, serta grafik kuartal. Chromium memeriksa peta/riwayat pada desktop 1440 px dan mobile 390 px tanpa page error atau overflow halaman; screenshot ditinjau. Akun verifikasi sementara dibersihkan. Replay kontrak idempotensi dan pengulangan job ber-checkpoint tidak menggandakan data. Aplikasi kembali sehat setelah pembaruan.

Workbook, manifest, backup, dan laporan rinci tetap lokal serta diabaikan Git/Docker. Tidak menjalankan tes bisnis yang menulis ke data nyata, restore, migrasi schema, atau build ulang aplikasi pada pekerjaan data ini.

## Impor riwayat Bag Filter 421/422 dan L61/L62 — 24 Oktober 2026

Workbook empat sheet ditelaah melalui nilai, format, label koordinat, komentar, dan render sumber tanpa mengubah file. Seluruh 12.256 posisi sumber dipetakan dari format mendatar ke identitas koordinat aplikasi: 421/422 memakai A/B dan L61/L62 memakai Timur/Barat. Penanda beberapa nomor kejadian serta pemetaan CMF ke Cipta Medya dikonfirmasi pengguna. Sesuai keputusan pengguna, rincian kompartemen terverifikasi tetap diimpor ketika QTY total sumber berbeda; nilai asli dan selisih dipertahankan dalam audit/laporan privat. Tanggal memakai kolom DATE pukul 00.00 WIB, disimpan UTC. Brand yang tidak tercantum dan WO dibiarkan kosong.

Setelah backup Bag Filter diperiksa gzip/schema/checksum dan aplikasi dihentikan sementara, 76 batch/110 pemasangan uji L61/L62 diganti dalam satu transaksi MySQL; 421/422 sebelumnya kosong. Hasil impor: 421 mempunyai 13 batch/2.852 pemasangan dan 2.732 posisi ber-riwayat; 422 mempunyai 42 batch/3.151 pemasangan dan 2.830 posisi ber-riwayat; L61 mempunyai 5 batch/1.603 pemasangan dan 1.600 posisi ber-riwayat; L62 mempunyai 6 batch/965 pemasangan dan 963 posisi ber-riwayat. Kejadian besar dipecah maksimal 500 posisi, dan merek berbeda dipisahkan per batch. Tidak ada perubahan schema atau penonaktifan foreign key.

Dari 63 kejadian sumber, 53 mempunyai sedikitnya satu kompartemen terverifikasi. Sebanyak 78 entri pasangan kejadian–kompartemen ditahan untuk klarifikasi; enam entri jumlah nol tidak dibuat menjadi penggantian. Peta menunjukkan pemasangan terakhir yang terverifikasi, sehingga riwayat dan kondisi fisik belum dijamin lengkap. Laporan privat mencatat empat perbedaan total jumlah, koordinat parsial yang tidak cocok, keterangan sisi yang ambigu, serta marker peta di luar rincian tabel.

Verifikasi baca melalui HTTPS mencocokkan seluruh 66 batch dan 8.571 koordinat, waktu, brand, batas batch, snapshot, pencarian, timeline, pagination audit, serta total dan distribusi brand grafik Q1–Q4 tahun 2024/2025. Chromium memeriksa empat peta/riwayat pada desktop 1440 px dan mobile 390 px tanpa page error atau overflow halaman; screenshot ditinjau. Regresi API memastikan snapshot, ID batch, dan waktu pemasangan 561/562 tetap sama. Checksum data 561/562, katalog, serta koordinat tetap sama; tidak mengubah data bisnis Auth/Consumables. Akun verifikasi sementara dibersihkan. Aplikasi kembali sehat setelah pembaruan.

Workbook, manifest, backup, serta laporan rinci tetap lokal dan diabaikan Git/Docker. Tidak menjalankan suite bisnis yang menulis ke data nyata, restore, migrasi schema, atau build ulang aplikasi pada pekerjaan data ini.

## Impor tambahan riwayat Bag Filter 2026 — 24 Oktober 2026

Workbook empat sheet diperiksa tanpa diubah melalui nilai, format, merge, formula, label koordinat, dan render sumber. Tujuh kejadian ditemukan pada 421, 422, serta L62; sheet L61 hanya mempunyai header dan peta kosong. Seluruh 12.256 posisi sumber dipetakan ke konfigurasi aplikasi. Penempatan judul kompartemen merged pada sheet 422 berbeda dari baris header angka; pemetaan memakai urutan angka dan label A–H yang diverifikasi, bukan mengasumsikan baris judul sebagai header. Formula QTY L62 `128*4` cocok dengan empat kompartemen penuh. Kolom Budget/OPEX pada 422 tidak dibaca sebagai kejadian.

Sesuai keputusan pengguna sebelumnya, tanggal dan rincian kompartemen tabel diutamakan; rincian terverifikasi tetap diimpor meskipun total QTY berbeda. Penggantian parsial memerlukan jumlah koordinat peta yang cocok tepat; penggantian penuh memakai kapasitas eksplisit. Nomor kejadian dibedakan berdasarkan workbook/tahun. Tanggal tanpa jam memakai 00.00 WIB, disimpan UTC; brand yang tidak tercantum tetap null dan WO kosong. Tiga perbedaan QTY total dan lima rincian kompartemen yang belum terverifikasi dicatat dalam laporan privat; marker di luar rincian tabel tidak ditambahkan berdasarkan asumsi.

Preflight tidak menemukan benturan tanggal/koordinat dengan data berjalan. Setelah Bag Filter dihentikan sementara dan backup diperiksa gzip/schema/checksum, satu transaksi MySQL hanya menambahkan sembilan batch, 1.889 pemasangan, sembilan audit, serta checkpoint. Tidak ada penghapusan, pembaruan transaksi lama, perubahan schema, maupun penonaktifan foreign key. Tambahan: 421 satu batch/14 pemasangan; 422 enam batch/1.363 pemasangan; L62 dua batch/512 pemasangan; L61 tidak berubah. Seluruh 164 batch/16.975 pemasangan lama beserta audit, checkpoint, katalog, dan koordinat tetap sama berdasarkan checksum sebelum/sesudah.

Hasil akhir lokal: 421 mempunyai 14 batch/2.866 pemasangan dan 2.738 posisi ber-riwayat; 422 mempunyai 48 batch/4.514 pemasangan dan 3.813 posisi ber-riwayat; L61 tetap 5 batch/1.603 pemasangan dan 1.600 posisi ber-riwayat; L62 mempunyai 8 batch/1.477 pemasangan dan 1.219 posisi ber-riwayat. Riwayat 561/562 tidak berubah. Total enam equipment menjadi 173 batch/18.864 catatan pemasangan; pemasangan berulang pada posisi yang sama bukan posisi tambahan.

Verifikasi aktual melalui HTTPS gateway mencocokkan seluruh sembilan batch baru dan 1.889 koordinat, 164 batch lama, snapshot keenam equipment, pencarian riwayat 2026, timeline sebelum/sesudah, pagination audit, serta jumlah dan distribusi brand grafik kuartal 2024/2025/2026. Chromium memeriksa empat peta/riwayat pada desktop 1440 px dan mobile 390 px tanpa page error atau overflow halaman; screenshot ditinjau. Request tulis Bag Filter diblokir selama pemeriksaan browser; akun verifikasi sementara dibersihkan. Replay kontrak seluruh batch baru dan pengulangan job ber-checkpoint tidak menambah data. Bag Filter kembali sehat setelah impor.

Workbook, manifest, backup, dan laporan `tmp/BAG-2026-IMPORT-REVIEW.md` tetap lokal dan diabaikan Git/Docker. Riwayat yang tertahan belum tercakup sehingga data manual belum dinyatakan lengkap. Tidak menjalankan reset, suite bisnis, restore, migrasi schema, atau build ulang aplikasi pada pekerjaan data ini. Tidak melakukan deployment atau pemindahan database ke VPS.

## Konfirmasi penggantian total 422-BF1 Comp. 3A — 24 Oktober 2026

Permintaan langsung pengguna mengonfirmasi penggantian total 136 bag Comp. 3A pada 22 Juli 2024. Preflight tidak menemukan riwayat pada kompartemen tersebut ataupun benturan tanggal/koordinat. Posisi A1–H17 divalidasi terhadap konfigurasi equipment. Tanggal tanpa jam memakai 00.00 WIB, disimpan sebagai `2024-07-21T17:00:00.000Z`; Brand/Pabrikan tidak diasumsikan dan WO kosong. Provenance mencatat sumber konfirmasi pengguna, bukan workbook.

Setelah backup Bag Filter diperiksa gzip/schema/checksum dan aplikasi dihentikan sementara, satu transaksi MySQL menambahkan satu batch, 136 pemasangan, satu audit, serta checkpoint. Seluruh riwayat/audit lama, checkpoint lama, katalog, dan koordinat tetap sama berdasarkan checksum. API HTTPS memverifikasi batch, pencarian, snapshot, dan timeline seluruh 136 posisi; retry kontrak batch tidak menambah data. Akun verifikasi sementara dibersihkan dan Bag Filter kembali sehat. Tidak mengubah data bisnis Auth/Consumables atau menjalankan reset, build, restore, maupun suite tes bisnis.

Hasil lokal: 422-BF1 menjadi 49 batch/4.650 pemasangan dengan 3.949 posisi ber-riwayat; total enam equipment 174 batch/19.000 pemasangan. Konfirmasi tanggal 2024 ini tidak menyelesaikan marker kejadian 2026 yang belum terverifikasi. Laporan `tmp/BAG-422-3A-20240722-REVIEW.md` serta backup/bukti tetap privat dan lokal.

## Konfirmasi penggantian total 422-BF1 Comp. 10B — 24 Oktober 2026

Konfirmasi langsung pengguna menambahkan penggantian penuh 136 bag Comp. 10B pada 16 Oktober 2023. Preflight memastikan tidak ada duplikasi tanggal/koordinat; posisi A1–H17 divalidasi. Tanggal tanpa jam memakai 00.00 WIB (`2023-10-15T17:00:00.000Z`), brand belum tercatat dan WO kosong. Provenance menyimpan sumber konfirmasi pengguna.

Setelah backup diperiksa gzip/schema/checksum dan Bag Filter dihentikan sementara, satu batch, 136 pemasangan, satu audit, dan checkpoint ditambahkan dalam satu transaksi. Seluruh riwayat/audit lama, checkpoint lama, katalog, serta koordinat tetap sama berdasarkan checksum. API HTTPS memverifikasi batch, pencarian tanggal, snapshot, timeline seluruh 136 posisi, dan grafik Q4 2023. Lima pemasangan parsial yang lebih baru pada 2024–2026 tetap menjadi kondisi terkini; 131 posisi lainnya memakai pemasangan 2023. Retry kontrak dan pengulangan job ber-checkpoint tidak menambah data. Akun verifikasi sementara dibersihkan dan aplikasi kembali sehat.

Hasil lokal: 422-BF1 menjadi 50 batch/4.786 pemasangan dengan 4.080 posisi ber-riwayat; total enam equipment 175 batch/19.136 pemasangan. Cakupan seluruh posisi bukan bukti kelengkapan seluruh kejadian historis; entri tertahan tetap belum terselesaikan. Laporan `tmp/BAG-422-10B-20231016-REVIEW.md`, manifest, serta backup/bukti tetap privat. Tidak mengubah data bisnis Auth/Consumables atau menjalankan reset, build, restore, maupun suite tes bisnis.

## Impor tambahan riwayat Bag Filter 2023 — 24 Oktober 2026

Workbook empat sheet dibaca tanpa diubah, melalui nilai, format, merge, formula, tabel riwayat, label koordinat, dan render sumber. Seluruh 12.256 posisi sumber dipetakan ke konfigurasi aplikasi; 20 kejadian operasional ditemukan. Baris 422 No. 3 hanya berisi nomor dan tidak dianggap kejadian. Formula QTY 421 `49+28` cocok dengan cached value dan perhitungan independen 77; tidak ditemukan sel error Excel. Nomor kejadian dipisahkan berdasarkan workbook/tahun.

Pengguna mengonfirmasi tanggal selesai untuk rentang pekerjaan, serta dua koreksi label sumber: L61 No. 2 `19(67)` menjadi Comp. 10(67); 421 No. 4 `8A(1)` yang kedua menjadi 8B(1). Label dan rentang asli tetap dalam provenance. Tanggal tanpa jam memakai 00.00 WIB, disimpan UTC. Brand Filtras hanya diterapkan pada 65 pemasangan terverifikasi yang dirujuk catatan Filtras; OEM Intensive pada sepuluh kompartemen penuh 421 menjadi 1.360 pemasangan Intensiv filter (Original). Sebanyak 1.831 pemasangan lain tidak diasumsikan brand-nya; WO tetap kosong.

Setelah backup diperiksa gzip/schema/checksum dan Bag Filter dihentikan sementara, transaksi awal menambahkan 25 batch/3.175 pemasangan/25 audit impor, satu audit tautan sumber, serta checkpoint. Penggantian penuh 136 bag 422 Comp. 10B tanggal 16 Oktober 2023 sudah ada dari konfirmasi pengguna sebelumnya: batch/ID/actor/alasan/pemasangan lama tetap utuh, hanya mendapat audit tautan ke sumber Excel. Setelah jawaban koreksi diterima, backup terpisah dan transaksi lanjutan menambahkan dua batch/81 pemasangan/dua audit serta checkpoint lain. Tidak ada reset, penghapusan, perubahan schema, atau penonaktifan foreign key.

Verifikasi retry pertama menemukan empat kunci idempotensi bermerek Original mengandung karakter yang tidak diterima kontrak. Catatan telah committed; hanya empat kunci milik impor baru dinormalisasi dalam transaksi perbaikan, tanpa mengubah ID, request hash, tanggal, brand, atau koordinat. Manifest dan generator diperbaiki. Retry seluruh batch dan pengulangan job kemudian lulus tanpa duplikasi. Seluruh 175 batch/19.136 pemasangan lama, audit lama, checkpoint lama, katalog, serta koordinat tetap sama berdasarkan checksum sebelum/sesudah; transaksi awal juga dipertahankan saat penambahan koreksi.

Tambahan akhir: 421 sebanyak 15 batch/1.970 pemasangan; 422 dua batch/131 pemasangan; L61 delapan batch/727 pemasangan; L62 dua batch/428 pemasangan. Total tambahan 27 batch/3.256 pemasangan; database enam equipment menjadi 202 batch/22.392 pemasangan. Snapshot akhir: 421 memiliki 3.944 posisi ber-riwayat; 422 sebanyak 4.080; L61 sebanyak 1.986; L62 sebanyak 1.254. Snapshot 561/562 dan semua pemasangan yang lebih baru tetap sesuai tanggal pemasangannya. Tujuh belas rincian berjumlah 112 bag menurut sumber belum terverifikasi, dan enam perbedaan QTY total dicatat dalam laporan privat; riwayat belum dinyatakan lengkap.

Pemeriksaan HTTPS API mencocokkan seluruh 27 batch baru/3.256 koordinat dan brand, 175 batch lama, snapshot keenam equipment, pencarian, pagination history/audit, timeline penggantian berulang, serta grafik kuartal dan distribusi brand tahun 2023/2024/2025/2026. Seluruh 81 timeline posisi dari dua koreksi pengguna diperiksa termasuk tanggal berakhirnya pemasangan. Grafik tidak menghitung ulang 136 pemasangan duplikat 10B. Chromium memeriksa empat peta/riwayat pada desktop 1440 px dan mobile 390 px tanpa page error atau overflow halaman; screenshot ditinjau. Request tulis Bag Filter diblokir saat pemeriksaan browser; akun verifikasi sementara dibersihkan. Bag Filter kembali sehat.

Workbook, manifest, dua backup, bukti perbaikan kunci, dan laporan `tmp/BAG-2023-IMPORT-REVIEW.md` tetap lokal dan diabaikan Git/Docker. Tidak mengubah data bisnis Auth/Consumables atau menjalankan reset, suite tes bisnis, build ulang aplikasi, migrasi schema, restore, maupun deployment VPS pada pekerjaan data ini.

## Penyiapan migrasi database lokal ke VPS — 24–25 Oktober 2026

Pemilik mengonfirmasi project belum dipasang di VPS. Panduan baru memakai target kosong, logical dump tiga database, release/MySQL image yang dipin, pembekuan penulis sumber, transfer privat, perbandingan fingerprint sebelum migrator, rekonsiliasi, pencabutan sesi hanya pada target, serta satu database penulis setelah cutover. Runbook VPS dan handover instalasi kosong diberi cabang restore tanpa bootstrap/impor ulang.

Snapshot read-only database lokal pukul 23.40 WIB pada MySQL 8.4.13 mencatat 46 akun/48 grant; enam equipment/18.784 koordinat; 205 batch/22.529 pemasangan/206 audit Bag Filter; serta 17.744 master/3 lokasi/1 inventory/2 pergerakan/7 audit/2 idempotensi Consumables. Ini baseline pemeriksaan, bukan paket final cutover; snapshot sumber final harus dibuat kembali setelah penulis dihentikan. File baseline privat berada di `.test-runtime/database-transfer-baseline.json`.

Pemeriksaan yang dijalankan:

- Root TypeScript `tsc --noEmit` memakai Node.js 26.12.1 lulus untuk alat snapshot dan source project.
- Alat `database-backup.mjs` dan `database-snapshot.ts` diuji dengan dua instance MySQL 8.4 terpisah, memakai fixture sintetis dan kredensial target berbeda. Dump gzip dipulihkan; fingerprint seluruh tabel/schema cocok. BIGINT di atas batas integer JavaScript, DECIMAL enam angka, UTC milidetik, dan Unicode dipertahankan. Kredensial runtime baru target tetap berfungsi.
- Output backup existing ditolak. Capture menolak orphan foreign key yang sengaja dibuat hanya pada fixture. Perbandingan biasa menolak pengosongan sesi; mode `--after-session-revoke` hanya menerima tiga tabel Auth sementara menjadi kosong dan tetap menolak perubahan fingerprint akun. Container fixture dibersihkan. Bukti privat: `.test-runtime/database-transfer-validation/5e223fd2/result.json`.
- Sebanyak 32 blok Bash diperiksa dengan `bash -n` pada container tanpa jaringan/database, empat blok PowerShell diperiksa parser tanpa dieksekusi, tiga blok Python dikompilasi tanpa dieksekusi, dan 13 tautan lokal dokumentasi deployment ditemukan. Bukti privat: `.test-runtime/database-doc-validation-result.json`.

Tidak menjalankan freeze sumber final, dump data perusahaan untuk cutover, transfer SSH, restore ke database nyata, migrasi schema, suite bisnis/E2E, build ulang aplikasi, perubahan DNS atau deployment VPS pada pekerjaan ini. Keberhasilan fixture bukan bukti restore seluruh data perusahaan di VPS. Status publikasi, penerimaan login, backup offsite, dan RTO/RPO VPS tetap harus dibuktikan saat eksekusi OpenClaw/pemilik.
