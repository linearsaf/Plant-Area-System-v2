# Drawing Control v1 — PRD

> Catatan standarisasi: nama tampilan aplikasi adalah **Drawing Control**, halaman Portal tampil sebagai **Beranda**, dan role admin portal tampil sebagai **Admin sistem**. Standardisasi terminologi _mechanical engineering drawing_ diterapkan pada seluruh label UI, notifikasi, dokumen, dan QR stamp: 3 gerbang menjadi **Draft Review → Technical Check → Approval** (selaras _title block_ `Drawn → Ckd. by → Appr.`), label role menjadi **Viewer · Drafter · Drafting SPV · Engineer (Checker) · Approver · Admin**, status rilis menjadi **Released / Obsolete / Void** (**Released Drawing**), arsip scan menjadi **Legacy Drawing** (**Unggah Legacy**), pembuatan draft menjadi **Buat drawing**, dan QR stamp memakai **Released by / Released / Status: Released · Rev X**. Kode role internal (`leader`, `approver`, `head`), enum status (`waiting_check`, `waiting_approval_1`, `waiting_approval_2`, `completed`), route `/drawings`, endpoint (`approve-l1`, `approve-l2`), dan nama tabel/kolom database (`plant_drawings`) tetap dipertahankan demi kompatibilitas.

Disusun 14 November 2026 untuk TQ-CMMS (Plant Area System v2) dan diselaraskan dengan arsitektur backend Rust terpadu (`plant-worker` + `services/crates/plant-drawings` + sidecar `drawings-renderer` + PostgreSQL 18.7). Hasil verifikasi aktual dicatat di [VALIDATION.md](VALIDATION.md). Area dihapus atas keputusan pemilik 15 November 2026. **Drawing Control** adalah modul operasional pada `/drawings`, memakai SSO, grant, UI, dan pola operasional yang sama dengan Bag Filter, Consumable Room, dan Compressed Air Supply.

Sumber penyusunan:

- **Platform:** repositori TQ-CMMS (`apps/drawings`, `packages/`, `services/crates/plant-drawings`, `services/plant-worker`, `services/drawings-renderer`, `services/migrations/drawings/`, `infra/`, `docs/`).
- **Referensi alur kerja:** repositori eksternal terpisah (`Drawing-Management`) hanya sebagai acuan awal logika, alur kerja, dan peran. Teknologi, tampilan, autentikasi, merek, dan pengelolaan user referensi tersebut tidak dibawa.

## 1. Keputusan yang sudah dikunci

| #   | Keputusan                                                                                                                                                                                                                                                                                                            | Asal                                      |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| K1  | Login, sesi, akun, reset password dan grant tetap dikelola autentikasi terpusat (`plant-auth`) dan Beranda TQ-CMMS. Drawing Control tidak mempunyai tabel user, halaman login, Request Access atau User Management sendiri.                                                                                          | Instruksi pemilik                         |
| K2  | UI melebur dengan TQ-CMMS: `@plant/ui`, token, shell, tema dan pola halaman yang sama. Tidak ada Tailwind, palet atau merek eksternal.                                                                                                                                                                               | Instruksi pemilik                         |
| K3  | Teknologi mengikuti platform: Next.js `16.4.6` App Router + React `19.3.1` (stateless UI shell), workspace Rust `1.100.1` (`plant-worker` + crate `plant-drawings` + sidecar `drawings-renderer`, nol `openssl-sys`), PostgreSQL `18.7` (`sqlx::migrate!`), `zod` `4.6.7` / `ts-rs`, Node `26.12.1`, pnpm `12.14.0`. | Instruksi pemilik + ADR 0001–0005         |
| K4  | File disimpan di object storage eksternal S3-compatible. Implementasi memakai abstraksi storage Rust dengan driver `s3` (target produksi) dan `fs` (development / sementara).                                                                                                                                        | Jawaban pemilik, 14 Nov 2026              |
| K5  | Data mulai kosong. Tidak ada migrasi dari database lama. Arsip drawing lama masuk sebagai **Legacy Drawing** lewat **Unggah Legacy**.                                                                                                                                                                                | Jawaban pemilik                           |
| K6  | Bukti persetujuan berupa stamp QR vektor di halaman 1, dibuat satu kali saat revisi menjadi **Released** dari data persetujuan. File asli tidak diubah. Approver tidak dapat mematikan stamp.                                                                                                                        | Jawaban pemilik                           |
| K7  | **Released Drawing** tetap dapat dibuka selama revisi berikutnya diproses.                                                                                                                                                                                                                                           | Jawaban pemilik                           |
| K8  | Maker-checker: pembuat drawing tidak dapat melakukan **Draft Review**, **Technical Check**, atau **Approval** atas drawing sendiri, termasuk Admin.                                                                                                                                                                  | Jawaban pemilik                           |
| K9  | **Void** dengan alasan menggantikan hapus permanen. Data, file dan audit tidak dihapus.                                                                                                                                                                                                                              | Jawaban pemilik                           |
| K10 | Discipline berupa master yang dikelola admin, bukan teks bebas. Area tidak dipakai; lokasi cukup diwakili HAC/SAC.                                                                                                                                                                                                   | Jawaban pemilik; Area dihapus 15 Nov 2026 |
| K11 | PDF viewer dibangun in-page dengan komponen viewer PDF.js (`pdfjs-dist`) serta mode tile viewer Rust (`drawings-renderer`), bukan iframe.                                                                                                                                                                            | Instruksi pemilik + temuan §12            |

## 2. Lingkup

**Termasuk rilis v1:** Drawing Library (cari, filter, detail), Buat drawing, edit draft, Kirim ke Draft Review, Draft Review, rencana persetujuan per revisi, Technical Check, Approval, reject dengan catatan dan lampiran gambar, revisi baru dari Released Drawing, Unggah Legacy (Legacy Drawing), Drawing Request (intake → review → assignment → draft), Tugas saya, notifikasi in-app, ringkasan/dashboard, kartu Beranda, PDF viewer, print dan download Released Drawing, audit, master Discipline, void dan pembatalan revisi.

**Tidak termasuk:**

- Autentikasi, Request Access publik, reset password, account settings/avatar dan User Management. Semua sudah ditangani autentikasi terpusat dan Beranda (K1).
- Notifikasi email. Platform tidak memakai SMTP dan jaringan container tidak mempunyai akses keluar.
- Anotasi PDF, pembanding visual antar revisi, tanda tangan digital legal, integrasi SAP/DMS, aplikasi mobile native. Semuanya juga di luar lingkup referensi.
- Migrasi data dari sistem referensi lama (K5).

## 3. Peran dan izin

Grant berbentuk `{ appId: "drawings", role }`, satu role per pengguna, diatur Admin sistem melalui **Kelola akses**. Status Admin sistem dan jabatan tidak otomatis memberi hak. Tidak ada scope equipment atau lokasi.

| Label              | Role API   | Padanan referensi | Ringkasan hak                                                                     |
| ------------------ | ---------- | ----------------- | --------------------------------------------------------------------------------- |
| Viewer             | `viewer`   | CONSUMER          | Membaca, print dan download Released Drawing; membuat Drawing Request             |
| Drafter            | `drafter`  | DRAFTER           | Membuat drawing, mengedit dan kirim draft miliknya, menjawab penugasan            |
| Drafting SPV       | `leader`   | DRAFT_LEADER      | Draft Review, menentukan rencana persetujuan, meninjau request, Unggah Legacy     |
| Engineer (Checker) | `approver` | APPROVER_L1       | Technical Check (`Ckd. by`) untuk revisi yang ditugaskan; membuat Drawing Request |
| Approver           | `head`     | HEAD              | Approval (`Appr.`) untuk revisi yang ditugaskan; membuat Drawing Request          |
| Admin              | `admin`    | ADMIN             | Seluruh hak operasional, void, master, audit; tetap tunduk pada maker-checker     |

### Matriks izin

| Aksi                                                  | viewer | drafter                   | leader | approver | head     | admin    |
| ----------------------------------------------------- | ------ | ------------------------- | ------ | -------- | -------- | -------- |
| Lihat, print, download Released Drawing               | Ya     | Ya                        | Ya     | Ya       | Ya       | Ya       |
| Lihat drawing yang belum dirilis                      | Tidak  | Milik sendiri             | Ya     | Ya       | Ya       | Ya       |
| Buat Drawing Request                                  | Ya     | Tidak                     | Tidak  | Ya       | Ya       | Ya       |
| Review request (assign atau reject)                   | Tidak  | Tidak                     | Ya     | Tidak    | Tidak    | Ya       |
| Terima/tolak assignment request                       | Tidak  | Ditugaskan                | Tidak  | Tidak    | Tidak    | Tidak    |
| Buat drawing, edit draft, Kirim ke Draft Review       | Tidak  | Milik sendiri             | Tidak  | Tidak    | Tidak    | Ya       |
| Buat revisi baru dari Released Drawing                | Tidak  | Owner                     | Tidak  | Tidak    | Tidak    | Ya       |
| Batalkan revisi yang belum dirilis                    | Tidak  | Owner                     | Tidak  | Tidak    | Tidak    | Ya       |
| Draft Review dan menyusun rencana persetujuan         | Tidak  | Tidak                     | Ya     | Tidak    | Tidak    | Ya       |
| Ganti Engineer (Checker) / Approver saat menunggu     | Tidak  | Tidak                     | Ya     | Tidak    | Tidak    | Ya       |
| Technical Check                                       | Tidak  | Tidak                     | Tidak  | Assignee | Tidak    | Assignee |
| Approval                                              | Tidak  | Tidak                     | Tidak  | Tidak    | Assignee | Assignee |
| Unggah Legacy                                         | Tidak  | Tidak                     | Ya     | Tidak    | Tidak    | Ya       |
| Alihkan owner drawing                                 | Tidak  | Tidak                     | Ya     | Tidak    | Tidak    | Ya       |
| Void drawing                                          | Tidak  | Draft belum pernah submit | Tidak  | Tidak    | Tidak    | Ya       |
| Koreksi metadata setelah rilis pertama, master, audit | Tidak  | Tidak                     | Tidak  | Tidak    | Tidak    | Ya       |

Aturan tambahan:

- **Assignee wajib.** Technical Check dan Approval hanya dapat diputus oleh pengguna yang ditugaskan pada revisi itu. Admin tidak dapat melewati routing; ia harus menjadi assignee.
- **Maker-checker (K8).** Untuk satu revisi, pengguna yang menjadi owner drawing, pembuat revisi, atau pengirim (submitter) pada siklus berjalan tidak dapat memutus Draft Review, Technical Check maupun Approval. Server menolak dengan 403 `MAKER_CHECKER`, dan pengguna tersebut tidak dapat dipilih sebagai Engineer (Checker) maupun Approver. Berlaku juga bagi Admin.
- **Owner.** Owner adalah "Drawn by", pemilik drawing secara bisnis. Hak edit, submit, revisi baru dan pembatalan revisi mengikuti owner, bukan pengunggah.
- **Viewer** hanya melihat Released Drawing yang sedang berlaku. Revisi obsolete dan revisi dalam proses tidak dapat dibuka Viewer, termasuk lewat URL langsung.
- Izin diperiksa di server (`plant-worker`) pada setiap request memakai sesi dari `plant-auth`. Kontrol yang disembunyikan di UI bukan batas keamanan.

## 4. Alur kerja

Alur utama mengikuti siklus _mechanical engineering drawing_ (`Drawn → Ckd. by → Appr.`):

- `Drawing Request → review Drafting SPV → Drafter menerima → Draft → Draft Review → Technical Check → (Approval) → Released Drawing`
- `Buat drawing → Kirim ke Draft Review → Draft Review → Technical Check → (Approval) → Released Drawing`
- `Unggah Legacy → Released Drawing (Legacy Drawing)`

### 4.1 Status revisi

| Status API            | Label UI                 | Dapat diedit |
| --------------------- | ------------------------ | ------------ |
| `draft`               | Draft                    | Ya           |
| `waiting_check`       | Menunggu Draft Review    | Tidak        |
| `check_rejected`      | Draft Review ditolak     | Ya           |
| `waiting_approval_1`  | Menunggu Technical Check | Tidak        |
| `approval_1_rejected` | Technical Check ditolak  | Ya           |
| `waiting_approval_2`  | Menunggu Approval        | Tidak        |
| `approval_2_rejected` | Approval ditolak         | Ya           |
| `completed`           | Released                 | Tidak        |
| `obsolete`            | Obsolete                 | Tidak        |
| `cancelled`           | Dibatalkan               | Tidak        |

| Dari                          | Aksi                               | Pelaku                      | Ke                    |
| ----------------------------- | ---------------------------------- | --------------------------- | --------------------- |
| (baru)                        | Buat drawing, Simpan draft         | drafter, admin              | `draft`               |
| `draft`, tiga status rejected | Kirim ke Draft Review              | owner, admin                | `waiting_check`       |
| `waiting_check`               | Draft Review disetujui + rencana   | leader, admin (bukan maker) | `waiting_approval_1`  |
| `waiting_check`               | Draft Review ditolak               | leader, admin (bukan maker) | `check_rejected`      |
| `waiting_approval_1`          | Approve, revisi mempunyai Approver | assignee Technical Check    | `waiting_approval_2`  |
| `waiting_approval_1`          | Approve, tanpa Approver            | assignee Technical Check    | `completed`           |
| `waiting_approval_1`          | Reject                             | assignee Technical Check    | `approval_1_rejected` |
| `waiting_approval_2`          | Approve                            | assignee Approval           | `completed`           |
| `waiting_approval_2`          | Reject                             | assignee Approval           | `approval_2_rejected` |
| `completed`                   | Revisi berikutnya menjadi Released | sistem                      | `obsolete`            |
| `draft`, tiga status rejected | Batalkan revisi (alasan wajib)     | owner, admin                | `cancelled`           |
| (baru)                        | Unggah Legacy                      | leader, admin               | `completed`           |

Transisi lain ditolak 409 `INVALID_TRANSITION`. Tabel transisi diimplementasikan sebagai fungsi murni di `@plant/contracts` dan diuji unit.

### 4.2 Draft Review dan rencana persetujuan

- Draft Review adalah level 0. Saat menyetujui Draft Review, Drafting SPV wajib memilih **Engineer (Checker)** dan boleh memilih **Approver**. Tanpa Approver, persetujuan Technical Check langsung menghasilkan Released Drawing.
- Kandidat Engineer (Checker) adalah pengguna aktif dengan role `approver` atau `admin`; kandidat Approver `head` atau `admin`. Kandidat yang terkena maker-checker tidak ditawarkan.
- Drafting SPV atau Admin dapat mengganti Engineer (Checker) / Approver selama revisi menunggu persetujuan. Engineer (Checker) tidak dapat diganti setelah Technical Check diputus; Approver tidak dapat diganti setelah Approval diputus dan tidak dapat dikosongkan ketika revisi sedang menunggu Approval.
- Bila assignee dinonaktifkan atau kehilangan role, langkah tersebut diberi tanda **Tidak aktif** bagi Drafting SPV/Admin dan masuk daftar tugas mereka sebagai **Engineer (Checker) / Approver tidak aktif** untuk diganti.
- Semua reject wajib menyertakan catatan (1–1000 karakter) dan boleh melampirkan maksimal 10 gambar. Reject selalu mengembalikan revisi ke owner.

### 4.3 Reject, perbaikan dan siklus

Setiap kirim ulang menaikkan nomor **siklus** revisi. Keputusan Draft Review, Technical Check, dan Approval dicatat per siklus bersama ID file yang ditinjau. Setelah reject, owner memperbaiki (boleh mengganti file), lalu kirim ulang ke Draft Review; proses kembali dari Draft Review. Stamp dan riwayat "keputusan berlaku" memakai siklus terakhir yang berhasil; keputusan siklus sebelumnya tetap tampil sebagai riwayat.

### 4.4 Revisi baru dan Released Drawing (K7)

- Drawing menyimpan dua penunjuk: `releasedRevisionId` (Released Drawing yang berlaku) dan `currentRevisionId` (revisi yang sedang dikerjakan).
- Membuat revisi baru dari Released Drawing menghasilkan revisi `draft` dengan nomor usulan berikutnya (angka +1, huruf berikutnya, atau sufiks `-1`). Released Drawing lama tetap berlaku dan tetap dapat dibuka, dicetak dan diunduh semua role.
- Ketika revisi baru menjadi Released, penunjuk rilis berpindah dan revisi sebelumnya menjadi `obsolete` dalam transaksi yang sama.
- Selama revisi baru diproses, halaman detail menampilkan catatan netral **Revisi berikutnya sedang diproses**. Viewer melihat catatan itu tanpa rincian.
- Hanya satu revisi yang boleh aktif dikerjakan per drawing.
- Setelah rilis pertama, metadata drawing (nomor, nama, HAC/SAC, discipline, deskripsi) hanya dapat dikoreksi Admin dengan alasan, karena metadata itu juga tampil pada Released Drawing yang berlaku. Owner mengubah data revisi: nomor revisi, change note dan file.

### 4.5 Unggah Legacy (Legacy Drawing)

Drafting SPV atau Admin mengisi nomor, nama, HAC/SAC, discipline, nomor revisi, **Drawn by**, **Catatan Legacy Drawing** (wajib) dan file PDF. Drawn by harus pengguna aktif ber-role `drafter`, atau pengunggah sendiri. Drawing langsung `completed` dengan sumber `legacy`, tanpa persetujuan digital, rencana persetujuan maupun stamp, dan diberi badge **Legacy Drawing**. Pengunggah tercatat sebagai **Uploaded by**. Revisi berikutnya masuk alur normal.

**Impor arsip massal.** Arsip lama dalam jumlah besar diimpor operator lewat `plant-worker ops drawings import-legacy --dir <folder> ...` dari manifest di luar repositori. Setiap baris melewati aturan yang sama dengan form Unggah Legacy (validasi isian dan PDF, storage, audit, badge Legacy Drawing). Karena pembuat aslinya bukan pengguna sistem, **Drawn by** dicatat sebagai nama dari manifest dan pengunggah tetap menjadi owner; pengecualian ini hanya tersedia bagi CLI impor, tidak lewat API. Langkah operasinya ada di [runbook rilis](deployment/DRAWING-DATABASE-RELEASE.md) dan [OPERATIONS.md](OPERATIONS.md).

### 4.6 Drawing Request

| Status                       | Arti                                                           |
| ---------------------------- | -------------------------------------------------------------- |
| `pending_review`             | Menunggu review Drafting SPV                                   |
| `review_rejected`            | Ditolak Drafting SPV, selesai                                  |
| `waiting_drafter_acceptance` | Ditugaskan, menunggu jawaban Drafter                           |
| `drafter_rejected`           | Ditolak Drafter, kembali ke antrean Drafting SPV               |
| `in_progress`                | Diterima; draft drawing sudah dibuat dan sedang dikerjakan     |
| `closed`                     | Selesai: drawing terbit, dibatalkan pemohon, atau drawing void |

1. Viewer, Engineer (Checker), Approver, atau Admin mengisi HAC/SAC, Description, Keperluan, dan maksimal 10 gambar referensi. Nomor `DRQ-YYYY-NNNNNN` dibuat server (tahun WIB, sekuens per tahun).
2. Drafting SPV (atau Admin) menolak dengan alasan wajib, atau menyetujui dan menugaskan ke satu Drafter aktif.
3. Drafter yang ditugaskan menerima, atau menolak dengan alasan wajib. Penolakan mengembalikan request ke Drafting SPV untuk ditugaskan ulang atau ditolak.
4. Saat diterima, sistem membuat drawing `draft` milik Drafter tersebut dengan HAC/SAC dan deskripsi dari request. Nomor drawing, nama, discipline dan file masih kosong dan wajib dilengkapi sebelum kirim ke Draft Review. Request menjadi `in_progress`.
5. Request menjadi `closed` ketika revisi pertama drawing itu Released. Pemohon mendapat notifikasi dengan tautan Released Drawing. Bila drawing di-void, request ditutup dengan alasannya.
6. Pemohon dapat membatalkan request miliknya selama masih `pending_review`.

Pemohon melihat request miliknya; Drafter melihat request yang ditugaskan kepadanya; Drafting SPV dan Admin melihat semuanya.

### 4.7 Void dan pembatalan revisi (K9)

- **Void drawing:** Admin, alasan 1–500 karakter. Owner boleh membuang drawing miliknya yang belum pernah di-submit. Drawing void hilang dari Library dan pencarian, kecuali filter **Batal** milik Admin. Seluruh revisi, file, keputusan dan audit tetap tersimpan. Nomor drawing dapat dipakai lagi. Tidak ada pengaktifan kembali.
- **Batalkan revisi:** untuk revisi lanjutan berstatus draft/rejected pada drawing yang sudah punya Released Drawing. Revisi menjadi `cancelled`; drawing kembali hanya menunjuk Released Drawing yang berlaku.
- Tidak ada endpoint hapus untuk drawing, revisi, keputusan atau audit.

### 4.8 Tugas dan notifikasi

- **Tugas saya** dihitung dari keadaan data saat dibuka dan dimuat ulang ketika bel memperbarui tindak lanjut. Daftar mencakup **Engineer (Checker) / Approver tidak aktif** bagi Drafting SPV/Admin, revisi ditolak milik Drafter (`Approval ditolak`, `Technical Check ditolak`, `Draft Review ditolak`), antrean Approval bagi Approver, Technical Check bagi Engineer (Checker), Draft Review dan review request bagi Drafting SPV, assignment request Drafter, serta draft milik Drafter/Admin.
- **Notifikasi** adalah catatan kejadian per penerima: revisi ditolak (ke owner), Released Drawing terbit (ke owner), Technical Check atau Approval siap diputus (ke penerima penugasan), request ditugaskan (ke Drafter), dan request ditolak/diterima/selesai (ke pemohon). Setiap kejadian memiliki `source_key` unik agar retry tidak menggandakan. Status dibaca disimpan di server. Panel **Perlu tindakan** menautkan pekerjaan yang tidak memiliki notifikasi pribadi ke **Tugas saya**.
- Lonceng aktivitas pada shell memuat `/drawings/api/activity`, sama seperti aplikasi lain. Sidebar menampilkan jumlah tugas pada menu **Tugas saya**.

## 5. Data dan aturan bisnis

| Field           | Aturan                                                                                                                                                                    |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Drawing Number  | 1–100 karakter, unik di antara drawing yang tidak void. Boleh kosong hanya pada draft hasil request.                                                                      |
| Drawing Name    | 1–255 karakter                                                                                                                                                            |
| HAC/SAC         | Wajib, 1–40 karakter, di-trim, kapital, prefiks `TQ.` dibuang (`normalizeHec`). Saran dari nilai yang sudah ada.                                                          |
| HAC/SAC lain    | Opsional, maksimal 60 nilai dengan aturan yang sama, untuk drawing yang dipakai di lebih dari satu equipment. Duplikat dan HAC utama dibuang. Ikut dicari dan disarankan. |
| Discipline      | Wajib saat Submit, dari master Discipline                                                                                                                                 |
| Description     | Opsional, maksimal 2000 karakter                                                                                                                                          |
| Revision Number | 1–20 karakter `[A-Za-z0-9.-]`, default `0`, unik per drawing di antara revisi yang tidak cancelled                                                                        |
| Change Note     | Opsional, maksimal 1000 karakter                                                                                                                                          |
| File            | Satu PDF per revisi. Wajib saat Kirim ke Draft Review dan Unggah Legacy.                                                                                                  |

Aturan yang dikunci:

1. Revisi baru selalu baris baru; revisi Released (`completed`) tidak pernah diubah.
2. Rencana persetujuan disusun per revisi: Engineer (Checker) wajib, Approver opsional.
3. Reject wajib bercatatan dan selalu kembali ke owner.
4. Unggah Legacy tidak membuat keputusan persetujuan maupun rencana persetujuan.
5. Master yang dinonaktifkan tetap tampil pada drawing lama, tetapi tidak dapat dipilih untuk data baru. Discipline diberi nilai awal Mechanical, Piping, Structural, Electrical, Instrumentation, Civil.
6. Actor dan waktu ditentukan server. Waktu disimpan UTC dan ditampilkan WIB. Nama actor disimpan sebagai snapshot; tidak ada foreign key lintas database.
7. Setiap perubahan dicatat pada audit dalam transaksi yang sama.

**Konkurensi dan idempotensi.** Drawing adalah akar agregat dengan kolom `version`. Setiap mutasi mengunci baris drawing, memeriksa `expectedVersion`, lalu menaikkan versi; versi usang menghasilkan 409 `VERSION_CONFLICT`. Request mempunyai versi sendiri. POST yang membuat data atau memindahkan status wajib membawa `Idempotency-Key` (8–128 karakter `[A-Za-z0-9._:-]`), unik per actor: payload sama mengembalikan hasil semula, payload berbeda 409. Izin diperiksa sebelum replay.

## 6. File, storage dan stamp

### 6.1 Upload dua tahap

Body JSON platform dibatasi 128 KB, sehingga file tidak dikirim bersama data.

1. `POST /drawings/api/uploads?kind=pdf|image` dengan body biner, `Content-Type` sesuai file, `Content-Length`, dan `X-File-Name` (percent-encoded). `plant-worker` (`services/crates/plant-drawings`) mengalirkan body sambil menghitung ukuran dan SHA-256, memvalidasi serta mengoptimasi berkas melalui sidecar Rust `drawings-renderer`, menyimpan ke storage sebagai pemilik tunggal penulisan, lalu mengembalikan `{ fileId, name, size, sha256, pageCount }` dengan status `staged`.
2. Mutasi JSON (buat/edit drawing, request, keputusan reject) merujuk `fileId`. `plant-worker` memastikan file masih `staged`, milik actor, dan jenisnya sesuai, lalu menandainya `attached`.

Validasi PDF: tipe dan magic bytes `%PDF-`, ukuran maksimal `DRAWINGS_MAX_PDF_MB` (default 25), dapat di-parse, minimal 1 halaman, tidak terenkripsi atau berpassword, dan lolos **uji stamp** (stamp dicoba di memori oleh `drawings-renderer` lalu dibuang) supaya kegagalan stamp tidak baru muncul saat **Approval**. Gambar: JPEG, PNG atau WebP berdasarkan magic bytes, maksimal 25 MB per file mentah dan 120 MP, maksimal 10 per request atau keputusan. SVG ditolak.

Kompresi PDF hybrid (diaktifkan default lewat `DRAWINGS_PDF_COMPRESSION=on`, dapat dimatikan sementara dengan `off`): dijalankan oleh sidecar Rust `drawings-renderer` sebelum berkas disimpan ke storage oleh `plant-worker`. PDF melewati (1) re-kompresi raster selektif untuk Image XObject RGB/Gray 8-bit berukuran besar/tak terkompresi (tanpa `SMask`, `Mask`, `ImageMask`, custom `Decode`, atau `Predictor > 1`; resolusi target ~220 DPI proporsional terhadap ukuran halaman dalam rentang 2560–7000 px, baseline JPEG kualitas 82, `4:4:4` untuk RGB) sehingga vektor, teks, font, layer OCG, dan gambar 1-bit monochrome tetap utuh; serta (2) optimasi struktural lossless dan linearisasi memakai `qpdf` (`--recompress-flate --compression-level=9 --object-streams=generate --linearize`). Hasil hanya dipakai bila lebih kecil minimal 2% dan ≥ 1 KB, `pageCount` tetap sama, dan tetap lolos uji stamp; bila tidak, file asli disimpan (_never-worse_). File `issued` hasil stamping QR juga melewati optimasi `qpdf`.

Kompresi gambar (desain awal [2026-11-21](superpowers/specs/2026-11-21-drawings-image-compression-design.md), dieksekusi di Rust pada `drawings-renderer`): browser mengecilkan foto ke WebP (kualitas 0,82; JPEG 0,85 bila browser tidak bisa meng-encode WebP) dengan sisi terpanjang ≤ 2560 px sebelum upload. Server menyimpan WebP apa adanya hanya bila statis, tanpa EXIF/XMP/IPTC/orientasi, ≤ 2560 px dan ≤ 1,5 MB; selainnya dikonversi oleh `drawings-renderer` (orientasi diterapkan, metadata termasuk GPS dibuang, WebP kualitas 80) beserta thumbnail WebP ≤ 480 px. Konkurensi media berat dibatasi (`HEAVY_MEDIA_CONCURRENCY=1` di VPS 384 MB) agar pemakaian memori tetap stabil; antrean melampaui batas waktu menjawab 503 `IMAGE_BUSY`. Gambar historis sebelum perubahan ini tetap JPEG/PNG tanpa thumbnail.

File `staged` yang tidak dipakai dalam 24 jam dan file draft yang diganti sebelum pernah di-submit dibersihkan oleh housekeeping `plant-worker`. File yang pernah di-submit disimpan permanen.

### 6.2 Storage (K4)

Satu antarmuka storage Rust (`put`, `get` dengan rentang byte, `head`, `delete`) di `plant-worker` (read-write) dengan akses baca-saja pada `drawings-renderer` (`fs` `:ro` atau kredensial baca-saja `DRAWINGS_RENDERER_S3_*`). Dua driver tersedia:

- **`s3`** — target produksi. Klien Rust S3-compatible (tanpa `openssl-sys`) dengan `endpoint`, `region`, `forcePathStyle`, bucket privat, tanpa ACL publik, dan tanpa presigned URL ke browser.
- **`fs`** — development, CI, dan sementara sampai bucket siap. Volume Docker `drawings-files` di `/data/drawings`, di luar folder publik; `plant-worker` memasang volume read-write sedangkan `drawings-renderer` memasangnya `:ro`.

Key dibuat server (`files/<tahun>/<fileId>.pdf`, gambar `files/<tahun>/<fileId>.webp` dan thumbnail `files/<tahun>/<fileId>.thumb.webp`), tidak pernah ditimpa, dan tidak memuat input pengguna. Database menyimpan key, nama asli, MIME, ukuran, SHA-256 dan jumlah halaman, serta key, ukuran dan SHA-256 thumbnail.

Konsekuensi yang harus disiapkan:

- Jaringan `private` pada Compose bersifat `internal`, tanpa akses keluar. Driver `s3` membutuhkan jaringan tambahan `egress` yang hanya dipasang pada `plant-worker` dan `drawings-renderer` (melalui `infra/deploy/compose.drawings-s3.yaml`), bukan pada UI shell `apps/drawings`, tanpa port terbuka. Akses keluar container sebaiknya dibatasi firewall host ke alamat penyedia.
- Perpindahan `fs → s3` memakai `plant-worker ops drawings storage-copy [--dry-run]` yang menyalin setiap objek, memverifikasi SHA-256, dan dapat diulang. Setelah lolos, ubah environment dan restart.
- `plant-worker ops drawings reconcile [--hash]` membandingkan tabel file dengan isi storage (keberadaan, ukuran, opsional hash) secara read-only.

### 6.3 Penyajian file

`GET /drawings/api/revisions/:id/file` (dilayani `plant-worker`) memeriksa izin, memilih file (issued untuk Released/Obsolete, file kerja untuk status lain), lalu mengalirkannya dari storage tanpa memuat seluruh file ke memori.

- Mendukung `Range: bytes=a-b` → 206 dengan `Content-Range`; rentang tidak valid 416. Header: `Accept-Ranges: bytes`, `Content-Length`, `ETag` dari SHA-256, `Cache-Control: private, no-cache, no-transform`, `X-Content-Type-Options: nosniff`, tanpa `Content-Encoding`.
- `disposition=inline|attachment` dan `intent=view|print|download`. Nama unduhan `<DrawingNumber>_Rev-<n>.pdf`.
- Download dan print hanya untuk revisi **Released** (`completed`). Setiap klik dicatat pada audit (`file.downloaded`, `file.printed`). Permintaan rentang dari viewer (`intent=view`) tidak dicatat.
- Baik PDF maupun gambar lampiran memakai `Cache-Control: private, no-cache, no-transform` dan ETag SHA-256: izin tetap diperiksa setiap permintaan (dan audit download/print tetap dicatat), lalu permintaan penuh non-range dengan `If-None-Match` yang cocok dijawab `304` tanpa membaca storage. Gambar lampiran disajikan lewat `GET /drawings/api/attachments/:id` (`?variant=thumb` untuk thumbnail) dengan pemeriksaan izin terhadap induknya.

### 6.4 Stamp approval (K6)

Saat revisi lolos persetujuan digital, sistem menerbitkan salinan PDF **issued** dengan satu badge QR vektor di halaman 1. Badge putih solid berasio 2,75:1 menampilkan **Released by / Released / Status: Released · Rev X** (nama **Approver** bila ada, atau **Engineer (Checker)**), waktu persetujuan WIB, dan status beserta nomor revisi. Badge berukuran 176 × 64 pt pada A3 dengan preset Sedang dan dapat disesuaikan untuk A4–A0. Sistem mengukur teks WinAnsi dan mengikuti CropBox serta rotasi asli halaman.

- Drafter dapat memilih Kecil, Sedang, atau Besar dan menggeser badge di pratinjau draft. Saat PDF diganti, sistem menghapus posisi lama kecuali Drafter menyertakan posisi baru.
- Drafting SPV dapat menyesuaikan posisi saat menyetujui Draft Review. Posisi tersimpan di revisi dan terkunci selama Technical Check dan Approval.
- Sidecar Rust memakai Pdfium untuk merender halaman 1 dan integral image untuk mencari bagian paling kosong. Jika saran gagal atau halaman terlalu padat, sistem menawarkan sudut kiri-bawah.
- Saat rilis, sidecar mengodekan URL verifikasi dengan `qrcode-generator`. Jika renderer gagal, persetujuan akhir menjawab 503 `RENDERER_UNAVAILABLE` dan revisi tetap menunggu persetujuan.
- Sistem membuat file issued sebelum transaksi. Transaksi memeriksa ulang status dan versi, menyimpan persetujuan, token dan posisi akhir, mengganti penunjuk rilis, menandai revisi lama Obsolete, lalu mencatat audit dan notifikasi. File issued dibersihkan bila transaksi gagal.
- Arsip Legacy Drawing dan rilis historis tidak distempel ulang. Revisi baru yang melewati persetujuan digital memperoleh token dan badge.

QR membuka `/drawings/verify/<token>` tanpa sesi. Halaman menampilkan identitas dokumen dan keputusan yang disetujui pada siklus terakhir, dengan status Berlaku, Obsolete (beserta rilis pengganti), atau Void. Catatan, lampiran, alasan void, dan tautan PDF tetap privat. Tautan ke Library tetap memerlukan SSO.

## 7. PDF viewer (K11)

Dibangun sebagai Client Component in-page dari komponen resmi `pdfjs-dist/web/pdf_viewer` (`PDFViewer`, `EventBus`, `PDFLinkService`), mengikuti contoh `simpleviewer` PDF.js. `react-pdf` tidak dipakai karena hanya menyediakan render halaman dan skala; pan dan virtualisasi harus dibuat sendiri. Pencarian teks di dalam PDF tidak disediakan (keputusan pengguna, 15 Nov 2026); teks tetap dapat dipilih dan disalin melalui text layer.

| Aspek         | Ketentuan                                                                                                                                                                                          |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pemuatan      | `getDocument({ url })` ke endpoint file same-origin dengan range request; progres ditampilkan. `cMapUrl`, `standardFontDataUrl`, `wasmUrl` menunjuk aset lokal. `enableXfa` mati, tanpa scripting. |
| Render        | Hanya halaman terlihat yang dirender (antrean render bawaan). Text layer aktif. Zoom tinggi memakai mekanisme detail view bawaan, bukan memperbesar kanvas penuh.                                  |
| Zoom          | 10%–800%, preset Auto, Width (fit lebar), Page (fit halaman), 100%. Ctrl/Cmd+scroll dan pinch berpusat di kursor. Tombol `+`, `-`, `0`.                                                            |
| Navigasi      | Indikator dan lompat halaman, sebelumnya/berikutnya, PgUp/PgDn, Home/End. Geser dengan drag saat diperbesar.                                                                                       |
| Fitur         | Putar 90°, layar penuh, buka di tab baru, download dan print sesuai izin.                                                                                                                          |
| Watermark     | Overlay CSS non-interaktif untuk revisi belum Released, Obsolete dan Dibatalkan. File tidak diubah.                                                                                                |
| Print         | Membuka file Released di tab baru (`disposition=inline&intent=print`) agar pencetakan memakai PDF asli berbasis vektor.                                                                            |
| State         | Skeleton saat memuat, pesan khusus untuk 403/404/413/503 dan PDF rusak, tombol coba lagi, state kosong bila revisi belum berfile.                                                                  |
| Tema          | Toolbar dan latar mengikuti token terang/gelap. Kertas tetap putih.                                                                                                                                |
| Aksesibilitas | Toolbar dapat dioperasikan keyboard, setiap tombol berlabel, fokus terlihat, target sentuh ≥ 44 px, menghormati reduced motion. Tidak menimpa Ctrl/Cmd+K dan Ctrl/Cmd+B milik shell.               |
| Siklus hidup  | `loadingTask` dan dokumen di-destroy saat unmount atau ganti revisi. Tidak ada render di server.                                                                                                   |

Teknis:

- Dimuat dengan `next/dynamic` `{ ssr: false }` dari Client Component. Worker: `new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url)` (build platform memakai webpack).
- Aset `cmaps`, `standard_fonts`, `wasm` dan `iccs` disalin dari `node_modules/pdfjs-dist` ke `apps/drawings/public/pdfjs/` oleh skrip yang dijalankan di awal `dev` dan `build`. Folder hasil salinan tidak di-commit.
- CSP gateway saat ini belum mengizinkan WebAssembly. Lokasi `/drawings` memerlukan CSP sendiri (§8.4). Tanpa itu dekoder WebAssembly PDF.js (JPEG 2000, JBIG2, manajemen warna) tidak dapat dijalankan; sebagian hanya mempunyai jalur cadangan JavaScript yang lebih lambat.
- Pin versi `pdfjs-dist` persis di `apps/drawings/package.json` (saat ini `6.4.299`; folder `cmaps`, `iccs`, `standard_fonts`, `wasm` serta opsi `enableDetailCanvas`, `maxCanvasPixels` dan `maxCanvasDim` tersedia).

### 7.1 Tile viewer (sidecar `drawings-renderer`)

Revisi berfile memakai tile di perangkat mobile/touch. Di desktop, tile dipakai ketika PDF mempunyai minimal 20 halaman, berukuran minimal 8 MiB, atau memuat lembar dengan sisi minimal 2.300 pt (termasuk A1/A0). PDF desktop ringan dan staged upload memakai PDF.js, dengan text layer yang dapat dipilih. Pada mode tile, **Buka di tab baru** membuka PDF asli. [PRD MVP tile viewer](DRAWING-RUST-TILE-VIEWER-PRD.md)

- Sidecar Rust `drawings-renderer` (`axum` + `pdfium-render`, `services/drawings-renderer/`) bersifat stateless bebas-database di jaringan `private`, dengan akses baca-saja ke origin storage (`fs` volume `:ro` atau S3 `GetObject` lewat `DRAWINGS_RENDERER_S3_*`). Setelah `plant-worker` memverifikasi otorisasi dan metadata revisi, `plant-worker` meneruskan permintaan metadata halaman, preview WebP (≤ 1280 px), dan tile WebP 512 px (z 0–3 hingga 350 DPI) ke `drawings-renderer` (disertai preview warmer latar belakang lewat `preview_warm_jobs`).
- Scroll tetap kontinu dengan maksimal delapan elemen halaman dan 32 tile yang terpasang bersamaan. Jika level yang tajam melampaui anggaran viewport, viewer memakai level lebih rendah atau preview. Rotasi 90° memakai CSS. Mobile mendukung pinch 1–6× dan double-tap 2,75×. Desktop mendukung drag, Ctrl/Cmd+scroll, tombol keyboard dan zoom 0,5–8× terhadap lebar pas.
- Renderer yang tidak tersedia atau gagal membaca PDF memicu fallback. PDF.js desktop membatasi kanvas per halaman, melepas halaman yang jauh dari viewport, dan menonaktifkan prefetch ketika byte range dapat dinegosiasikan. Healthcheck `/drawings/health/ready` tidak bergantung pada sidecar.
- Toolbar bersama kedua viewer: **Buka di tab baru** dan **Print** (Released Drawing) tampil langsung di baris utama; menu `...` dihapus. Pada toolbar ≤440 px (ponsel) Print disembunyikan. Di viewer lebar dengan mouse, toolbar mengambang berupa kaca buram bersudut squircle dan memudar setelah 2,5 detik tanpa aktivitas; gerak mouse, scroll, atau fokus keyboard memunculkannya lagi, dan toolbar tidak pernah hilang saat di-hover atau berisi fokus keyboard. Di ponsel, toolbar tetap satu baris di atas gambar; saat layar penuh toolbar mengambang di bawah gambar dan satu ketukan pada gambar menyembunyikan atau memunculkannya (setelah jendela double-tap 320 ms, sehingga double-tap tetap zoom).

## 8. Arsitektur dan integrasi platform

### 8.1 Komponen arsitektur aktual

| Bagian                                                     | Peran                                                                                                                                                                                                                                                                                                                    |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `apps/drawings`                                            | Stateless Next.js `16.4.6` / React `19.3.1` UI shell (`basePath: '/drawings'`, port dev 3004), tanpa koneksi database maupun SDK storage; seluruh panggilan API diteruskan ke `plant-worker`.                                                                                                                            |
| `services/crates/plant-drawings` & `services/plant-worker` | Domain backend Rust, handler API `/drawings/api/*`, pemilik tunggal pool PostgreSQL `plant_drawings` dan storage read-write (`fs`/`s3`), `sqlx::migrate!` (`services/migrations/drawings/`), `search_outbox` (Meilisearch), preview warmer (`preview_warm_jobs`), housekeeping, dan CLI `plant-worker ops drawings ...`. |
| `services/drawings-renderer`                               | Sidecar Rust stateless bebas-DB untuk validasi & kompresi PDF/gambar, WebP preview & tile, saran posisi QR, dan stamping PDF `issued` (akses baca-saja ke storage `fs` `:ro` atau S3).                                                                                                                                   |
| `services/crates/plant-auth`                               | Autentikasi native Argon2id + sesi di `plant-worker`, otorisasi grant `drawings`, dan direktori pengguna per aplikasi/role.                                                                                                                                                                                              |
| `packages/contracts`                                       | `drawings.ts` + binding DTO hasil `ts-rs` di `packages/contracts/src/generated/`: role, label baku, status, tabel transisi, `canDraw`, `nextRevisionNo`, schema zod, `DrawingsGrant`, dan `appCatalog`.                                                                                                                  |
| `packages/server`                                          | Helper otorisasi halaman/API stateless dan forwarding ke `plant-worker`.                                                                                                                                                                                                                                                 |
| `packages/ui`                                              | `Workspace`: `active` menerima `drawings`, grup navigasi, sumber activity/discovery. Komponen khusus drawing (viewer, status badge, panel keputusan) ditempatkan di `apps/drawings` kecuali dipakai ulang.                                                                                                               |
| `apps/portal`                                              | Halaman `/auth/login` & `/auth/change-password`, form **Akses Drawing Control** pada Kelola akses, serta kartu Beranda aktif.                                                                                                                                                                                            |
| `compose.yaml`, `infra/`                                   | Layanan `drawings`, `plant-worker`, `drawings-renderer`, database PostgreSQL `plant_drawings`, volume `drawings-files`, overlay S3 `compose.drawings-s3.yaml`, route & CSP Nginx, dan backup `infra/postgres/backup.sh`.                                                                                                 |
| `scripts/`, `.github/workflows/ci.yml`                     | Skrip dev/uji (`scripts/dev.ts`, `scripts/copy-pdfjs-assets.mjs`), CI `cargo test --locked`, `pnpm typecheck`, `pnpm test`, serta stack uji PostgreSQL + S3-compatible (SeaweedFS).                                                                                                                                      |

### 8.2 Database `plant_drawings`

Berjalan di **PostgreSQL 18.7** dan dikelola penuh oleh `plant-worker` melalui `sqlx::migrate!` dari `services/migrations/drawings/` (`0000_baseline.sql`, `0001_perf_audit.sql`, `0002_qr_stamp.sql`, `0003_search_outbox.sql`, `0004_preview_warm_jobs.sql`). Next.js UI shell tidak terhubung langsung ke database.

| Tabel                     | Isi utama                                                                                                                                                         |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `disciplines`             | Nama unik, aktif, urutan, versi                                                                                                                                   |
| `drawings`                | Nomor, nama, HAC/SAC, discipline, deskripsi, owner, uploader, sumber, legacy note, penunjuk revisi kerja dan rilis, status kerja, request asal, data void, versi  |
| `drawing_revisions`       | Drawing, nomor revisi, status, siklus, file kerja, file issued, change note, submitter, waktu submit/completed/obsolete, data pembatalan, token & posisi QR stamp |
| `revision_approval_steps` | Revisi, level (1/2), assignee, penugas, waktu; unik per revisi+level                                                                                              |
| `approval_actions`        | Revisi, siklus, level (0/1/2), keputusan, catatan, actor, role actor, file yang ditinjau; unik per revisi+siklus+level                                            |
| `drawing_hacs`            | HAC/SAC lain per drawing (relasi banyak) beserta urutannya; HAC utama tetap di `drawings`                                                                         |
| `drawing_files`           | Jenis, tujuan, key storage, nama asli, MIME, ukuran, SHA-256, jumlah halaman, status (`staged`/`attached`/`orphaned`), pemilik, rujukan induk                     |
| `drawing_requests`        | Nomor, pemohon, HAC/SAC, deskripsi, keperluan, status, reviewer, drafter, catatan, drawing hasil, alasan tutup, versi                                             |
| `drawing_sequences`       | Sekuens nomor request per tahun                                                                                                                                   |
| `drawing_notifications`   | Penerima, jenis, judul, isi, tautan, `source_key` unik, waktu dibaca                                                                                              |
| `drawing_audit`           | Actor, aksi, target, drawing terkait, detail JSON, waktu                                                                                                          |
| `drawing_idempotency`     | Actor, key, hash payload, respons tersimpan; unik per actor+key                                                                                                   |
| `search_outbox`           | Antrean sinkronisasi asinkron katalog drawing ke Meilisearch                                                                                                      |
| `preview_warm_jobs`       | Antrean pemanasan awal preview WebP halaman PDF pada `drawings-renderer`                                                                                          |

Keunikan nomor drawing di antara yang tidak void dan nomor revisi di antara yang tidak cancelled ditegakkan memakai partial unique index PostgreSQL. Indeks lain mengikuti kueri daftar: status+waktu, owner, HAC/SAC, assignee+level, penerima+waktu.

### 8.3 API

Base `/drawings/api`. Mengikuti kontrak platform: identitas dari cookie sesi, `Origin` sama dengan `PUBLIC_ORIGIN` untuk operasi tulis, respons `no-store`, galat `{ error, code }`, tanggal ISO UTC, daftar berpaginasi cursor 50.

| Method     | Path                                                                                                  | Keterangan                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| GET        | `/portal-summary`, `/dashboard?year=`, `/activity`, `/discovery?q=`                                   | Kartu Beranda, ringkasan, lonceng, command palette           |
| GET        | `/tasks`, `/tasks/count`                                                                              | Tugas saya                                                   |
| GET        | `/drawings?tab=&q=&status=&disciplineId=&ownerId=&revision=&from=&to=&cursor=`                        | Library; `tab` = `released`, `wip`, `void`                   |
| GET        | `/drawings/:id`, `/drawings/:id/timeline?cursor=`                                                     | Detail, revisi, approval plan, riwayat, izin actor; audit    |
| GET        | `/uploads/:fileId/stamp-slot?scale=md`, `/revisions/:id/stamp-slot?scale=md`                          | Saran posisi QR pada halaman 1 untuk file yang boleh dibuka. |
| GET        | `/revisions/:id/file`, `/attachments/:id`                                                             | Biner; lihat §6.3                                            |
| GET        | `/requests?scope=&status=&cursor=`, `/requests/:id`                                                   | Drawing Request                                              |
| GET        | `/people?for=`, `/masters`, `/hac-suggestions?q=`, `/notifications?filter=&cursor=`, `/audit?cursor=` | Kandidat, master, saran, notifikasi, audit admin             |
| POST       | `/uploads?kind=`                                                                                      | Upload biner                                                 |
| POST       | `/drawings`, `/drawings/legacy`                                                                       | Buat drawing (opsi `submit`), Unggah Legacy                  |
| PATCH      | `/drawings/:id`                                                                                       | Edit draft atau koreksi admin                                |
| POST       | `/drawings/:id/revisions`, `/drawings/:id/void`, `/drawings/:id/owner`                                | Revisi baru, void, alih owner                                |
| POST       | `/revisions/:id/submit`, `/check`, `/approve-l1`, `/approve-l2`, `/cancel`                            | Transisi alur                                                |
| PATCH      | `/revisions/:id/approval-plan`                                                                        | Ganti approver                                               |
| POST       | `/requests`, `/requests/:id/review`, `/requests/:id/drafter-decision`, `/requests/:id/cancel`         | Alur request                                                 |
| POST       | `/notifications/read`                                                                                 | Tandai dibaca                                                |
| POST/PATCH | `/masters/disciplines[/:id]`                                                                          | Master                                                       |

Kode galat khusus: `VERSION_CONFLICT`, `INVALID_TRANSITION`, `NOT_ASSIGNEE`, `MAKER_CHECKER`, `FILE_REQUIRED`, `FILE_INVALID`, `STORAGE_UNAVAILABLE`. Kontrak rinci ditambahkan ke `docs/API.md` saat implementasi.

Rute publik `GET /drawings/verify/:token` berada di luar API. Token acak yang tidak dikenali menghasilkan 404. Respons verifikasi tidak disimpan di cache atau diindeks.

### 8.4 Gateway

- Route mengikuti pola Consumables: upstream, `/_verify_drawings`, `/drawings/_next/`, `/drawings/favicon.svg`, `/drawings/api/`, halaman, serta blokir `/drawings/internal` dan `/drawings/health`.
- **Batas body.** Gateway dan Nginx host VPS (`infra/deploy/nginx-host.https.conf`) sama-sama memakai `client_max_body_size 128k`. Tambahkan lokasi persis `/drawings/api/uploads` dengan batas 30 MB dan timeout baca lebih panjang pada keduanya. Batas tepat tetap ditegakkan aplikasi.
- **CSP.** Lokasi `/drawings` memakai kebijakan global ditambah `'wasm-unsafe-eval'` pada `script-src`, `worker-src 'self' blob:`, `img-src 'self' data: blob:` dan `font-src 'self' data:`. Kebijakan ini juga dipasang pada `/drawings/_next/`, karena worker memakai CSP dari respons skrip worker. `add_header` pada sebuah lokasi membatalkan pewarisan, jadi seluruh header keamanan dideklarasikan ulang di sana (pakai satu file `include`). Pertahankan teks `connect-src 'self'` karena `scripts/dev.ts` menggantinya untuk HMR.
- `X-Frame-Options: DENY` dan `frame-ancestors 'none'` tetap berlaku. Viewer tidak memakai iframe.

## 9. UI

Semua halaman memakai `Shell`, `Heading`, `Select`, `Input`, `Textarea`, `Overlay`, `Toast`, `useConfirmation`, skeleton dan token yang ada. Istilah UI mengikuti standardisasi _mechanical engineering drawing_ pada catatan atas dokumen ini (**Drawing Control**, **Draft Review → Technical Check → Approval**, **Drafting SPV / Engineer (Checker) / Approver**, **Released Drawing**, **Legacy Drawing**, **Unggah Legacy**, **Buat drawing**); kalimat penjelas berbahasa Indonesia.

| Menu sidebar    | Path                 | Tampil untuk        |
| --------------- | -------------------- | ------------------- |
| Ringkasan       | `/drawings`          | Semua               |
| Drawing Library | `/drawings/library`  | Semua               |
| Tugas saya      | `/drawings/tasks`    | Semua selain viewer |
| Drawing Request | `/drawings/requests` | Semua               |
| Buat drawing    | `/drawings/new`      | drafter, admin      |
| Unggah Legacy   | `/drawings/legacy`   | leader, admin       |
| Pengelolaan     | `/drawings/manage`   | admin               |
| Audit           | `/drawings/audit`    | admin               |

Halaman lain: detail `/drawings/library/[id]`, edit `/drawings/library/[id]/edit`, ruang tinjau Draft Review / Technical Check / Approval `/drawings/library/[id]/review`, viewer penuh `/drawings/view/[revisionId]`, `/drawings/requests/new`, `/drawings/requests/[id]`.

- **Ringkasan** memakai `.dashboard-grid`: hero grafik Released Drawing terbit per kuartal (tahun WIB, pilihan tahun), KPI (Released Drawing, dalam proses, menunggu tindakan, ditolak), antrean tugas, dan aktivitas terbaru. Viewer hanya melihat angka Released Drawing.
- **Drawing Library**: tab Released / Proses (dan Void/Batal untuk admin), pencarian nomor/nama/HAC/SAC (termasuk HAC/SAC lain), filter status, discipline, owner, revisi dan rentang tanggal WIB. Daftar ringkas sebagai bawaan, tampilan kartu sebagai pilihan yang diingat browser.
- **Detail**: metadata, Current Revision, panel viewer, riwayat revisi, riwayat persetujuan (dengan thumbnail lampiran), jejak aktivitas, dan tombol aksi sesuai izin. Form memakai sheet kanan/bawah; keputusan dan aksi destruktif memakai dialog konfirmasi; hasil memakai toast.
- **Ruang tinjau**: viewer besar berdampingan dengan panel keputusan (ringkasan, pemilihan Engineer (Checker) / Approver saat Draft Review, catatan, lampiran reject). Di bawah 960 px tersusun vertikal.
- **Status** tidak menambah palet: Draft netral; Waiting netral dengan ikon jam; Rejected memakai warna perhatian (pumpkin); Released lime; Obsolete dan Void/Dibatalkan teredam. Arti selalu dibawa label teks, bukan warna saja.
- Terang/gelap, desktop/mobile 390 px, keyboard, focus dan reduced motion mengikuti `docs/UI-THEME.md`.

## 10. Operasional

- **Environment:** `DRAWINGS_DATABASE_URL`, `DRAWINGS_STORAGE_DRIVER`, `DRAWINGS_STORAGE_PATH`, `DRAWINGS_S3_ENDPOINT`, `DRAWINGS_S3_REGION`, `DRAWINGS_S3_BUCKET`, `DRAWINGS_S3_ACCESS_KEY_ID`, `DRAWINGS_S3_SECRET_ACCESS_KEY`, `DRAWINGS_S3_FORCE_PATH_STYLE`, `DRAWINGS_RENDERER_S3_*` (baca-saja untuk sidecar saat driver `s3`), `DRAWINGS_MAX_PDF_MB`, `DRAWINGS_PDF_COMPRESSION`.
- **Anggaran VPS (`infra/deploy/compose.vps.yaml`):**
  - `drawings` (stateless Next.js UI shell): `mem_limit: 512m`, `cpus: 0.75`, `NODE_OPTIONS=--max-old-space-size=320` (bebas proses berat PDF/gambar/DB).
  - `plant-worker` (pemilik 5 pool PostgreSQL, seluruh API backend, storage RW Drawings, Meilisearch outbox, preview warmer): `mem_limit: 384m`, `cpus: 1.25`.
  - `drawings-renderer` (sidecar PDFium + kompresi PDF/gambar + tile WebP + QR stamp, `HEAVY_MEDIA_CONCURRENCY=1`): `mem_limit: 384m`, `cpus: 1.0`.
- **Backup:** `plant_drawings` tercakup di `infra/postgres/backup.sh` dan uji restore PostgreSQL. File: versioning dan retensi bucket pada driver `s3`; arsip harian volume `drawings-files` dengan retensi 14 hari pada driver `fs`. File bersifat append-only, sehingga restore database ke waktu T tetap konsisten dengan storage yang lebih baru.
- **Health:** `/drawings/health/live` dan `/drawings/health/ready` (UI shell + backend `plant-worker` / PostgreSQL). Kegagalan storage tidak menjatuhkan readiness; operasi file menjawab 503 `STORAGE_UNAVAILABLE`. Kegagalan `drawings-renderer` memicu fallback ke PDF.js pada viewer atau menjawab 503 `RENDERER_UNAVAILABLE` pada operasi stamp/render.
- **CLI operasional:** `plant-worker ops drawings reconcile [--hash]`, `plant-worker ops drawings storage-copy [--dry-run]`, `plant-worker ops drawings import-legacy --dir <folder> ...`, dan `plant-worker ops search status|reindex --target drawings`.
- **Rilis:** runbook [DRAWING-DATABASE-RELEASE.md](deployment/DRAWING-DATABASE-RELEASE.md) dan [OPERATIONS.md](OPERATIONS.md) mencakup backup, migrasi `sqlx::migrate!`, konfigurasi Nginx gateway dan host, smoke test, dan rollback. Produksi diperbarui lewat SHA yang lolos CI.

## 11. Kriteria penerimaan

**Akses**

- SSO, logout, sesi kedaluwarsa dan akun nonaktif berlaku di `/drawings`. Tanpa grant → 403 pada halaman dan API. Header identitas palsu diabaikan.
- Setiap sel matriks izin §3 terbukti lewat uji, termasuk akses URL langsung ke file dan lampiran.

**Alur**

- Jalur lengkap tanpa Approver dan dengan Approver mencapai Released. Reject pada tiap level kembali ke owner dan dapat dikirim ulang ke Draft Review; siklus bertambah.
- Maker-checker menolak owner, pembuat revisi dan submitter pada ketiga level (Draft Review, Technical Check, Approval), termasuk Admin.
- Bukan assignee ditolak. Aturan ganti Engineer (Checker) / Approver sesuai §4.2.
- Revisi baru: Released Drawing lama tetap dapat dibuka, dicetak dan diunduh Viewer sampai revisi baru Released; setelah itu menjadi Obsolete dan tidak dapat dibuka Viewer.
- Legacy Drawing langsung Released tanpa stamp dan tanpa keputusan persetujuan.
- Request melewati semua cabang; `in_progress` tertutup saat drawing terbit.
- Void dan pembatalan revisi mempertahankan data, file dan audit; nomor drawing dapat dipakai lagi.

**Integritas**

- Dua keputusan bersamaan pada revisi yang sama: satu berhasil, satu 409. Retry dengan key sama tidak menggandakan; payload berbeda 409.
- Kegagalan di tengah transaksi tidak meninggalkan perubahan sebagian.

**File dan viewer**

- Upload 25 MB berhasil melalui gateway; lebih besar ditolak dengan pesan jelas; bukan PDF, PDF terenkripsi dan SVG ditolak.
- Range request menghasilkan 206 yang benar pada driver `fs` dan `s3`.
- Stamp benar pada halaman berotasi 0/90/180/270 dan waktu tertulis WIB; SHA-256 file asli tidak berubah.
- Viewer: PDF multi-halaman dan lembar A1/A0 dapat di-zoom sampai 800% tanpa membekukan tab; rotasi, layar penuh dan keyboard berfungsi; tidak ada pelanggaran CSP pada konsol; berjalan di Chromium dan WebKit, terang/gelap, 390 px dan 1440 px.
- Print dan download hanya untuk **Released** (`completed`) dan tercatat di audit. Membuka file di tab baru berfungsi di Chrome, Edge, Firefox dan Safari dengan header keamanan gateway.

**Operasi**

- Upgrade dari deployment berisi data Bag Filter, Consumables, dan Compressed Air Supply tanpa mengubah datanya. Backup/restore PostgreSQL (`infra/postgres/backup.sh`) mencakup `plant_drawings`. Restart layanan tidak menghilangkan file.
- `pnpm typecheck`, `pnpm test`, `cargo test --locked` (termasuk uji integrasi PostgreSQL pada `plant-worker`), nol `openssl-sys` di `services/Cargo.lock`, nol drift `ts-rs` di `packages/contracts/src/generated/`, E2E, uji operasi, dan `pnpm format:check` lulus. Hasil aktual dicatat di [VALIDATION.md](VALIDATION.md).

## 12. Perbedaan terhadap referensi awal

| Perilaku referensi (terverifikasi di source awal)                                                                                                          | Di TQ-CMMS                                                                     | Alasan                                         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------- |
| Visibilitas Consumer/Drafter memakai `currentStatus`; begitu revisi baru dibuat status menjadi DRAFT dan drawing hilang dari Consumer.                     | Penunjuk rilis terpisah dari revisi kerja.                                     | K7                                             |
| `deleteDrawing` menghapus drawing, file, dan audit log terkait.                                                                                            | Void tanpa penghapusan.                                                        | K9                                             |
| Discipline teks bebas.                                                                                                                                     | Master.                                                                        | K10                                            |
| Tidak ada pemeriksaan pembuat ≠ pemutus. Admin dapat membuat drawing lalu melakukan review maupun persetujuan bila menjadi assignee.                       | Maker-checker.                                                                 | K8                                             |
| Stamp ditulis ke salinan file pada setiap persetujuan, di dalam transaksi database; approver dapat mematikannya.                                           | Stamp sekali saat Released, di luar transaksi, selalu aktif, tanpa catatan.    | K6                                             |
| File berada di `public/uploads` dan route `/uploads/[...path]` menyajikannya tanpa pemeriksaan sesi.                                                       | Storage privat, semua akses lewat API berizin.                                 | Keamanan dokumen                               |
| Lampiran reject menerima SVG; gambar referensi menerima semua `image/*`.                                                                                   | JPEG/PNG/WebP dengan pemeriksaan magic bytes.                                  | SVG dapat membawa skrip                        |
| Viewer berupa `pdfjs-viewer.html` di dalam iframe: mengunduh seluruh file, merender semua halaman setiap ganti zoom, zoom 60–200%, tanpa cari/navigasi.    | Viewer in-page §7 (PDF.js + tile viewer Rust `drawings-renderer`).             | K11; iframe diblokir `X-Frame-Options: DENY`   |
| Print memakai iframe tersembunyi berisi blob.                                                                                                              | Tab baru dengan PDF asli.                                                      | Kebijakan frame gateway; kualitas vektor       |
| Daftar drawing dan request dipaginasi di memori setelah seluruh baris dimuat.                                                                              | Filter dan pagination cursor di server.                                        | Pola platform                                  |
| Saat Drafter menerima request: dibuat PDF placeholder, nomor `REQ-…`, discipline "Pending", dan request langsung CLOSED. Status IN_PROGRESS tidak dipakai. | Draft tanpa file dan tanpa nomor; request `in_progress` sampai drawing terbit. | Menghindari data palsu; pemohon dapat memantau |
| Revisi baru dan edit memeriksa `createdBy` (pengunggah), sehingga Drafter pemilik drawing legacy tidak dapat merevisi.                                     | Hak mengikuti owner (Drawn by); owner dapat dialihkan.                         | Sesuai maksud "Drawn by"                       |
| Hanya `DRAFT_LEADER` yang dapat mereview request.                                                                                                          | Admin juga dapat, sebagai cadangan.                                            | Konsisten dengan peran Admin                   |
| Keputusan hanya dijaga `expectedStatus`; tanpa idempotensi.                                                                                                | `expectedVersion` + `Idempotency-Key`.                                         | Pola platform                                  |
| `download_logs` terpisah dari audit.                                                                                                                       | Satu tabel audit (`file.downloaded`, `file.printed`).                          | Penyederhanaan                                 |
| Notifikasi antrean disebar ke semua `DRAFT_LEADER`.                                                                                                        | Antrean dihitung dari state; notifikasi hanya untuk penerima perorangan.       | Tidak ada tabel user lokal                     |
| Login, Request Access, reset password, account settings, User Management, email.                                                                           | Tidak dibuat.                                                                  | K1                                             |

## 13. Saran lanjutan (belum masuk lingkup)

1. Metadata per revisi (nama, discipline ikut versi), bila judul sering berubah antar revisi.
2. Satu orang hanya boleh memutus satu tahap pada revisi yang sama (lebih ketat dari K8).
3. Field WO opsional pada request dan drawing, seperti Bag Filter dan Consumables.
4. Ukuran kertas, skala dan jenis drawing sebagai metadata dan filter.
5. Batas waktu approval dengan pengingat, dan delegasi approver saat cuti.
6. Notifikasi email setelah kebijakan egress dan SMTP diputuskan.
7. Lembar approval terpisah sebagai alternatif bila stamp menutupi title block.
8. Tautan dari HAC/SAC ke equipment Bag Filter atau dokumen Consumables.

## 14. Hal yang masih perlu keputusan

Nilai bawaan di bawah dipakai sampai ada keputusan lain.

| #   | Pertanyaan                                                                                                         | Bawaan dokumen ini                                                                           |
| --- | ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------- |
| Q1  | Penyedia object storage, region, kredensial dan kebijakan egress. Bolehkah go-live sementara dengan driver `fs`?   | Development dengan `fs`; produksi menunggu keputusan                                         |
| Q2  | Apakah HAC/SAC wajib berformat `XXX-XXX` seperti Consumables? Drawing umum/area mungkin tidak punya kode tersebut. | Format bebas ternormalisasi, 1–40 karakter                                                   |
| Q3  | Batas ukuran PDF dan anggaran memori VPS.                                                                          | 25 MB; anggaran VPS aktual: `drawings` 512m + `plant-worker` 384m + `drawings-renderer` 384m |
| Q4  | (Dihapus 15 Nov 2026: Area tidak dipakai.)                                                                         | –                                                                                            |
| Q5  | Penyesuaian §12 yang bukan K7–K10 (alur request, owner, admin review).                                             | Diterapkan seperti tertulis                                                                  |

## 15. Referensi aktif

- **Arsitektur & ADR:** [ADR 0001](adr/0001-two-rust-binaries-modular-workspace.md) (dua biner Rust), [ADR 0002](adr/0002-native-rust-auth-replace-better-auth.md) (autentikasi native Rust), [ADR 0003](adr/0003-sqlx-migrate-with-drizzle-adoption-bridge.md) (`sqlx::migrate!`), [ADR 0004](adr/0004-ts-rs-contracts-and-storage-write-ownership.md) (kontrak `ts-rs` & kepemilikan penulisan storage), [ADR 0005](adr/0005-retire-ts-core-packages-and-unify-rust-ops.md) (unifikasi CLI `plant-worker ops`).
- **Dokumen produk & platform:** [PRD-v2.md](PRD-v2.md), [API.md](API.md), [UI-THEME.md](UI-THEME.md), [DRAWING-RUST-TILE-VIEWER-PRD.md](DRAWING-RUST-TILE-VIEWER-PRD.md), [OPERATIONS.md](OPERATIONS.md), [DRAWING-DATABASE-RELEASE.md](deployment/DRAWING-DATABASE-RELEASE.md), dan [VALIDATION.md](VALIDATION.md).
- **Implementasi aktif:** UI shell di `apps/drawings/`, kontrak bersama dan binding `ts-rs` di `packages/contracts/` (`src/drawings.ts` & `src/generated/`), domain backend Rust di `services/crates/plant-drawings/` dan `services/plant-worker/`, sidecar render/kompresi/stamp di `services/drawings-renderer/`, serta migrasi PostgreSQL di `services/migrations/drawings/`.
