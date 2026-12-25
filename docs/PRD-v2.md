# PRD — Plant Area System v2

Versi 2.2 · 23 Oktober 2026 · Pemilik produk: Maintenance Tuban.
Rilis pertama: Portal, Centralized Auth, dan Bag Filter. Akun internal, Linux + Docker, satu domain dengan path per aplikasi, data aktual kosong.

## 1. Tujuan

Sediakan satu pintu login untuk aplikasi maintenance yang dapat dibangun dan diperbarui secara terpisah. Portal hanya menampilkan aplikasi aktif sesuai izin. Modul mendatang tampil sebagai rencana tanpa tautan operasional.

### Tampilan bersama (UI refresh v2)

Acuan visual aktif adalah [UI-REFRESH.md](design/UI-REFRESH.md) dan [ui-brief.jsonc](design/ui-brief.jsonc). Sidebar mengikuti tema, dapat diciutkan menjadi rail 76 px, dan menyediakan navigasi mobile. Tombol utama memakai ink, data utama lime, dan peringatan pumpkin. Dashboard, pencarian cepat, serta notifikasi aktivitas batch memakai data aktual sesuai scope. Sidebar tidak menampilkan timer sesi atau tombol logout; logout tersedia melalui Menu akun dan Profil. Tema Terang/Gelap/Sistem tersedia melalui menu ikon. Kontrak fitur, koordinat equipment, role, transaksi, dan tanggal tetap berlaku. Rincian implementasi serta pengecualian kontras ada di [UI-THEME.md](UI-THEME.md).

Grafik pemasangan menampilkan Q1–Q4 menurut tanggal pemasangan WIB, dengan pilihan tahun 2000 sampai tahun berjalan (default). Setiap kuartal dirinci menurut Brand/Pabrikan. Total dan pembanding grafik memakai tahun terpilih dan tahun kalender sebelumnya; tahun berjalan diberi keterangan parsial. KPI kondisi terkini dan distribusi umur tidak mengikuti filter tahun grafik.

## 2. Akun dan akses

- Admin sistem membuat/menonaktifkan akun, mengatur role dan equipment, mereset password, serta mengaktifkan/menonaktifkan aplikasi yang telah dirilis.
- Tidak ada registrasi publik. Password sementara wajib diganti sebelum membuka portal operasional. Reset awal ditangani admin tanpa email.
- Profil mencakup nama, email akun, dan jabatan. Jabatan tidak otomatis memberikan izin.
- Login berlaku di Beranda dan seluruh aplikasi operasional. Logout mengakhiri sesi tersebut; reset password, perubahan password, dan penonaktifan akun mencabut seluruh sesi.
- Sesi database absolut delapan jam, tanpa refresh otomatis atau cache cookie. Pemeriksaan izin membaca status akun/grant terkini.
- Perubahan akun, grant, katalog, dan transaksi mempunyai actor dan waktu server.

| Peran               | Hak                                                              |
| ------------------- | ---------------------------------------------------------------- |
| Admin sistem        | Akun, status aplikasi, role, scope equipment, audit administrasi |
| Viewer Bag Filter   | Peta, umur, history, timeline                                    |
| Operator Bag Filter | Hak viewer + pemasangan/penggantian                              |
| Admin Bag Filter    | Hak operator + audit aplikasi + pembatalan batch dalam scope     |

Semua operasi Bag Filter mengikuti scope equipment. Admin sistem tidak otomatis mengabaikan scope. Bootstrap memiliki Admin sistem dan admin Bag Filter untuk enam equipment. Saat upgrade, hanya akun bootstrap dari audit `bootstrap.created` mendapat scope L61/L62 otomatis; pengguna lain diatur melalui Kelola akses. Admin aktif terakhir tidak boleh dinonaktifkan/dicabut perannya.

## 3. Bag Filter

| Equipment | Kompartemen | Posisi |
| --------- | ----------: | -----: |
| 561-BF1   |          24 |  3.264 |
| 562-BF1   |          24 |  3.264 |
| 421-BF1   |          30 |  4.080 |
| 422-BF1   |          30 |  4.080 |
| L61-BF1   |          16 |  2.048 |
| L62-BF1   |          16 |  2.048 |

Total 18.784 posisi bag. Konfigurasi peta mengikuti equipment, dengan nomor baris di sebelah kiri overview dan detail:

| Equipment | Sisi atas / bawah | Kompartemen kiri → kanan | Kolom kiri → kanan | Baris atas → bawah |
| --------- | ----------------- | ------------------------ | ------------------ | ------------------ |
| 561/562   | Utara / Selatan   | 1–12 / 24–13             | H–A                | 17→1 / 1→17        |
| 421/422   | A / B             | 1A–15A / 1B–15B          | A–H                | 17→1 / 1→17        |
| L61/L62   | Timur / Barat     | 1–8 / 16–9               | A–H                | 16→1 / 1→16        |

561/562 dan 421/422 memiliki 8 × 17 = 136 bag per kompartemen; L61/L62 memiliki 8 × 16 = 128. Jeda visual memakai margin tanpa garis pembatas: antara baris 9 dan 10 pada 561/562 serta 421/422, serta antara baris 8 dan 9 pada L61/L62 (penanda plat stiffener). Jeda tampil pada overview dan detail, mengikuti orientasi setiap sisi, tanpa menambah koordinat. Label kolom/kompartemen overview seluruh equipment menghadap bagian tengah sesuai form manual. Pada sisi bawah (Selatan, B, dan Barat), label kolom berada tepat di bawah nama kompartemen, sebelum grid bag.

`422-BF1` adalah kode yang benar; `422-BF2` hanya merupakan nama lama dalam audit baseline dan migrasi, bukan alias operasional. Upgrade mempertahankan ID, tanggal, actor, batch, serta posisi fisik transaksi; Utara/Selatan lama pada 421/422 menjadi A/B dengan nomor lokal dan indeks kolom tetap.

- Tema netral light/dark sesuai UI refresh v2; seleksi overview memakai garis dua warna di dalam sel, detail memakai double ring dan tanda centang tanpa mengubah warna umur; posisi tanpa pemasangan abu-abu. Overview seluruh kompartemen, detail dengan target sentuh minimal 44 px dan scroll internal di mobile.
- Umur berjalan 24/7 sejak pemasangan. Skala warna memakai tujuh kategori berinterval 210 hari: 0–209, 210–419, 420–629, 630–839, 840–1049, 1050–1259, dan 1260+ hari. Gradasi dijenuhkan merah mulai 1.260 hari; umur tampilan diperbarui setiap 60 detik.
- Satu batch: 1–500 posisi unik dalam satu equipment, boleh lintas kompartemen/sisi.
- Detail dan Area bag memilih kompartemen langsung dari kedua sisi dalam satu dropdown: 1–24 pada 561/562, 1A–15A lalu 1B–15B pada 421/422, dan 1–16 pada L61/L62. Dropdown Sisi terpisah dihapus; orientasi dan identitas fisik tetap mengikuti konfigurasi equipment. Dropdown Bag Filter tidak mempunyai kolom pencarian; navigasi keyboard dan klik luar tetap tersedia.
- Pemilihan cepat: beberapa kompartemen penuh atau area inklusif kolom/baris, digabung dengan pilihan individual tanpa duplikasi. Kapasitas 136/128 bag per kompartemen terlihat; checkbox yang membutuhkan bag baru melebihi sisa kuota dinonaktifkan secara proaktif. Kompartemen parsial dihitung dari posisi unik yang belum dipilih dan checkbox draft tetap dapat dibatalkan. Pratinjau jumlah wajib tersedia; penambahan di atas 500 ditolak seluruhnya. Tersedia Urungkan satu perubahan terakhir dan ringkasan per kompartemen sebelum penyimpanan. Pilihan hanya berada pada halaman aktif, belum menjadi transaksi sampai disimpan.
- Tanggal dan alasan wajib; alasan 1–500 karakter, WO opsional maksimal 100 karakter.
- Brand/Pabrikan wajib dipilih sebelum kolom alasan: `Intensiv filter (Original)`, `Filtras`, `Cipta Medya`, atau `Other`. Form dimulai tanpa pilihan dan kembali kosong setelah berhasil disimpan. Satu brand berlaku untuk seluruh posisi dalam batch dan tampil di history, timeline, serta audit. Catatan lama ditampilkan “Belum tercatat”; tidak diisi default brand.
- Input diberi label WIB. Penyimpanan UTC, tampilan Asia/Jakarta. Tanggal minimal `2000-01-01T00:00:00Z`, maksimal waktu server +60 detik.
- Tanggal mundur diperbolehkan. Kondisi terkini berdasarkan tanggal pemasangan, kemudian ID pemasangan sebagai pembeda waktu sama.
- Seluruh history dipertahankan. Timeline menghitung masa pakai hingga pemasangan berikutnya, termasuk interval nol pada waktu yang sama.
- Setiap penyimpanan punya UUID batch meskipun WO kosong. Cari berdasarkan WO, alasan, tanggal WIB (`YYYY-MM-DD`), atau koordinat seperti `18 B1`.
- History server 50 record per halaman. Tidak memuat stok atau master material.
- Produksi mulai kosong. Data pengujian hanya berada pada deployment/database pengujian terpisah.

## 4. Arsitektur dan kontrak

Monorepo pnpm dengan lima stateless Next.js App Router UI shell (`apps/`), tiga package TypeScript bersama (`packages/contracts` dengan binding DTO `ts-rs` di `src/generated/`, `packages/server`, `packages/ui`), serta workspace Rust `1.100.1` (`services/`, nol `openssl-sys`) yang terdiri atas dua biner (`plant-worker` dan `drawings-renderer`) dan enam crate domain (`plant-common`, `plant-auth`, `plant-bag`, `plant-cas`, `plant-consumables`, `plant-drawings`). Layanan `apps/auth` terpisah serta backend TypeScript/ORM sebelumnya telah dipensiunkan (lihat [ADR 0001](adr/0001-two-rust-binaries-modular-workspace.md)–[0005](adr/0005-retire-ts-core-packages-and-unify-rust-ops.md)).

| Komponen / Aplikasi   | Prefix / Peran                                         | Akses data                                                                                                                                                                       |
| --------------------- | ------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Beranda (`portal`)    | `/` (termasuk `/auth/login` & `/auth/change-password`) | Stateless UI shell; tanpa koneksi database langsung                                                                                                                              |
| Bag Filter            | `/bag-filter`                                          | Stateless UI shell; API dilayani `plant-worker` (`plant_bag_filter`)                                                                                                             |
| Consumable Room R22   | `/consumables`                                         | Stateless UI shell; API dilayani `plant-worker` (`plant_consumables`)                                                                                                            |
| Drawing Control       | `/drawings`                                            | Stateless UI shell; API dilayani `plant-worker` (`plant_drawings`) + `drawings-renderer`                                                                                         |
| Compressed Air Supply | `/compressed-air`                                      | Stateless UI shell; API dilayani `plant-worker` (`plant_compressed_air`)                                                                                                         |
| `plant-worker`        | Backend terpadu Rust                                   | Pemilik tunggal 5 pool PostgreSQL 18.7 (`plant_auth` + 4 domain), storage RW Drawings, Meilisearch outbox, Typst PDF, Excel `calamine`, `sqlx::migrate!`, CLI `plant-worker ops` |
| `drawings-renderer`   | Sidecar Rust stateless                                 | Bebas database; kompresi PDF/gambar, WebP preview/tile & QR stamp (storage baca-saja `fs` `:ro` atau S3)                                                                         |

Nginx mempertahankan prefix `basePath`. Navigasi antar aplikasi memakai dokumen penuh. Hanya Nginx membuka port publik; lima UI shell Next.js, `plant-worker`, `drawings-renderer`, PostgreSQL 18.7, dan Meilisearch berada di jaringan internal. SSO memakai sesi satu domain; OIDC/SAML merupakan tahap berikutnya.

Baseline aktual dikunci di manifest/lockfile: Node `26.12.1`, pnpm `12.14.0`, Next.js `16.4.6`, React `19.3.1`, Rust `1.100.1`, PostgreSQL `18.7`, dan Meilisearch. Migrasi SQL berada di `services/migrations/` dan dieksekusi oleh `plant-worker` melalui `sqlx::migrate!`. Keputusan arsitektur terdokumentasi di [ADR 0001](adr/0001-two-rust-binaries-modular-workspace.md), [ADR 0002](adr/0002-native-rust-auth-replace-better-auth.md), [ADR 0003](adr/0003-sqlx-migrate-with-drizzle-adoption-bridge.md), [ADR 0004](adr/0004-ts-rs-contracts-and-storage-write-ownership.md), dan [ADR 0005](adr/0005-retire-ts-core-packages-and-unify-rust-ops.md).

Autentikasi dikelola secara native oleh `plant-worker` (`plant-auth`: hashing Argon2id + sesi database absolut 8 jam di `plant_auth`). Cookie host-only, Secure, HttpOnly, SameSite=Lax, Path=/. Nginx `auth_request` memeriksa sesi/aplikasi terhadap `plant-worker`, dan server/API meneruskan otorisasi lewat layanan internal. Header identitas browser dihapus dan tidak dipercaya. Endpoint internal diblokir di gateway. Kegagalan autentikasi menutup akses dengan 503. API memberikan JSON 401/403, bukan HTML login. Tujuan kembali setelah login divalidasi.

Origin wajib cocok untuk operasi tulis. Login dibatasi 10 kegagalan per akun/IP selama 15 menit melalui tabel database dengan lock transaksi.

Kontrak HTTP lengkap ada di [API.md](API.md). Payload batch: `equipmentCode`, `positions`, `installedAt`, `brand`, `reason`, `wo?`. Actor ditentukan server. Header `Idempotency-Key` wajib, 8–128 karakter; sama actor/key/payload mengembalikan batch semula, payload berbeda 409. Batch, seluruh pemasangan, dan audit atomik. Nama actor disimpan sebagai snapshot, tanpa foreign key antar database.

## 5. Operasional dan penerimaan

- Migrasi SQL direview dan dijalankan sebagai job terpisah dengan kredensial DDL. Akun runtime hanya DML pada databasenya sendiri.
- Health/readiness check, log tanpa password/token, backup harian retensi 14 hari, restore teruji.
- Target pilot RTO empat jam; RPO sejak backup harian terakhir. Simpan image sebelumnya untuk rollback; perubahan awal tidak merusak kontrak database aplikasi sebelumnya.
- Penerimaan mencakup SSO/logout/expiry/reset/deactivation; viewer dan equipment scope; gateway/deep link/aset/fail-closed; koordinat/orientasi; umur/tanggal mundur/waktu sama; 500 posisi/penolakan501/rollback; retry/concurrency; desktop/mobile/error/kosong; restart dan restore.
- Deployment produksi memerlukan hostname, sertifikat organisasi, rahasia unik, operator backup, dan validasi di server target. Hasil lokal tidak menggantikan uji penerimaan operator.

## 6. Di luar rilis

Approval transaksi, edit/pembatalan sebagian, pemindahan equipment otomatis, impor Sites/Excel melalui UI, SAP, telemetry, mobile native, dan implementasi modul lain.

### Pembatalan record penggantian

Admin Bag Filter dapat membatalkan seluruh posisi dalam satu batch melalui **Riwayat pekerjaan → Batalkan record**, tetap mengikuti scope equipment. Alasan wajib 1–500 karakter. Viewer, operator, dan Admin sistem tanpa grant admin Bag Filter tidak dapat membatalkan.

Batch dan pemasangan asli tetap tersimpan. Riwayat pekerjaan/koordinat menampilkan **Dibatalkan**, alasan, pembatal, serta waktu WIB; record batal tidak memiliki umur pemakaian atau status terpasang sekarang. Kondisi bag dihitung ulang dari pemasangan sah terbaru menurut tanggal pemasangan lalu ID. Bila tidak ada pemasangan sah, posisi kembali Belum tercatat. Pemasangan sah sesudah record yang dibatalkan tetap berlaku.

Seluruh KPI, grafik, cakupan, distribusi umur, aktivitas dan pencarian operasional mengecualikan batch batal. Tanggal pembaruan equipment mencakup pencatatan maupun pembatalan. Pembatalan dan audit disimpan atomik dan idempoten; tidak ada penghapusan, pengaktifan kembali, atau pemindahan otomatis. Pilihan bag dan draft formulir tetap tersedia setelah pembatalan. Kesalahan equipment diselesaikan dengan membatalkan batch salah, lalu membuat pencatatan baru pada equipment yang benar.

## Referensi dokumentasi

Rujukan arsitektur aktif berada pada [ADR 0001](adr/0001-two-rust-binaries-modular-workspace.md)–[0005](adr/0005-retire-ts-core-packages-and-unify-rust-ops.md), [API.md](API.md), dan [OPERATIONS.md](OPERATIONS.md). Dokumentasi platform: [Next.js Multi-Zones](https://nextjs.org/docs/app/guides/multi-zones), [Nginx auth_request](https://nginx.org/en/docs/http/ngx_http_auth_request_module.html), dan [Node release schedule](https://github.com/nodejs/Release/blob/main/schedule.json).

# Perluasan rilis: Consumable Room v1

Mulai 23 Oktober 2026, Consumable Room menjadi aplikasi operasional keempat pada `/consumables`, memakai SSO dan UI yang sama. Persyaratan lengkap pada [PRD Consumable Room](CONSUMABLE-ROOM-PRD.md). Katalog arsip diimpor sebagai master saja; saldo dimulai dari hitung fisik lokasi. Hak viewer/operator/storekeeper/admin mengikuti scope lokasi, terpisah dari scope equipment Bag Filter. Ketentuan rilis pertama Portal/Bag Filter di bawah tetap menjadi baseline historis.

## Revisi R22 — 2 November 2026

Perluasan Consumable Room menjadi v1.1: satu stok R22 tanpa fitur lokasi, rak opsional, HAC/SAC tujuan pekerjaan wajib pada Consume/Return, dokumen multi-item, retur, Picklist SAP dan bukti cetak. Grant hanya role; semua pengguna aplikasi melihat stok/riwayat yang sama. Ketentuan lokasi Consumables pada revisi terdahulu digantikan [PRD R22](CONSUMABLE-ROOM-PRD.md); scope equipment Bag Filter tetap berlaku.

## Penyempurnaan equipment Bag Filter — 4 November 2026

Alur halaman: lihat kondisi, pilih posisi, lalu catat penggantian. KPI **Umur bag aktif** menampilkan umur termuda–tertua dari pemasangan terkini seluruh posisi equipment, tanpa pembatasan umur. Umur yang sama ditampilkan sekali; tanpa pemasangan tampil **Belum tercatat**. Jumlah bag ≥1.260 hari memberi konteks perhatian dan penanda sudut bag tua mengikuti ambang yang sama. Perhitungan diperbarui setiap 60 detik dan tidak mengikuti filter legenda/kompartemen; skala warna memakai tujuh kategori berinterval 210 hari sampai 1260+ hari.

KPI **Kompartemen** juga memperlihatkan total bag dan bag per kompartemen, tanpa catatan rincian sisi. KPI kanan **Penggantian bag {tahun berjalan}** menghitung jumlah bag pada pencatatan pemasangan/penggantian equipment yang masih sah menurut tanggal pemasangan WIB, mengikuti grafik, dengan jumlah Januari–Desember tahun sebelumnya sebagai konteks. Catatan tanggal/WIB tidak ditampilkan pada kartu. Posisi yang diganti lebih dari sekali dihitung pada setiap kejadian; retry batch tidak menggandakan jumlah. Tahun berasal dari waktu server, tidak mengikuti filter legenda atau kompartemen. Cakupan posisi aktif tetap tersedia pada data snapshot dan dashboard. Header equipment menampilkan tanggal pencatatan/pembatalan terakhir secara ringkas, misalnya **Diperbarui 4 Nov 2026**, berdasarkan waktu simpan server, bukan tanggal pemasangan. Tanpa pencatatan tampil **Belum ada pembaruan**.

Kompartemen yang dibuka mempunyai bingkai dan penanda judul berbeda dari garis seleksi di dalam sel bag. Pada area kerja minimal 960 px, kartu detail selebar 520 px berada di kiri; Riwayat koordinat dan Riwayat pekerjaan berada di kanan. Pada ruang lebih sempit, ketiganya tersusun vertikal dengan lebar maksimal 520 px. Timeline dibatasi sekitar 320 px dan daftar pekerjaan 560 px, dengan pencarian serta pagination di luar area gulir.

Pada layar sentuh, tap bag memilih/membatalkan posisi tanpa membuka tooltip dan memperbarui panel **Riwayat koordinat** existing, tanpa menggulir halaman otomatis. Tidak ada ringkasan atau sheet info tambahan. Viewer memakai panel yang sama tanpa kontrol pencatatan. Hover mouse dan fokus keyboard tetap menampilkan tooltip, mengikuti jenis input dan bukan lebar viewport. Swipe peta tidak memilih bag; pilihan dan draft tetap dipertahankan.

Satu CTA **Catat penggantian** pada bilah bawah hanya muncul setelah ada pilihan dan disembunyikan selama sheet terbuka. Pilih banyak adalah aksi sekunder. Urungkan pilihan terakhir dan Hapus semua pilihan adalah aksi ringan. Pilihan/draft tetap tersimpan saat sheet ditutup. Hak viewer, batas 500, transaksi dan idempotensi tetap berlaku. Penghapusan tampilan sesi/sidebar logout tidak mengubah sesi absolut delapan jam atau pencabutannya.

# Perluasan rilis: Drawing Control v1

Mulai November 2026, **Drawing Control** menjadi modul operasional pada `/drawings`, memakai SSO, grant role-only, shell, tema, dan pola operasional yang sama. Persyaratan lengkap pada [PRD Drawing Control](DRAWING-DATABASE-PRD.md). Data dimulai kosong; arsip lama masuk sebagai **Legacy Drawing** lewat **Unggah Legacy**. Kartu Beranda, lonceng aktivitas, dan pencarian cepat memuat data Drawing Control hanya bagi pengguna ber-grant; perilaku modul lain tidak berubah.

# Perluasan rilis: Compressed Air Supply v1

Mulai Desember 2026, **Compressed Air Supply** menjadi modul operasional pada `/compressed-air` di bawah Drawing Control pada navigasi `Ruang kerja`, memakai SSO, grant role dengan scope area, shell, dan tema yang sama. Persyaratan lengkap pada [PRD Compressed Air Supply](COMPRESSED-AIR-PRD.md). Modul ini mencakup 10 area (38 kompresor CX/CP, 30 air dryer AY, 10 pressure vessel PV), inspeksi harian, manajemen breakdown persisten, dashboard availabilitas dan tren multi-level, Watchlist, ekspor XLSX, serta impor data historis CSV/Excel (`.csv`, `.xlsx`, `.xls`). Kartu Beranda dan navigasi hanya tampil bagi pengguna ber-grant.
