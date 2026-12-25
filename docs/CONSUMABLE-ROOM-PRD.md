# Consumable Room v1.1 — R22

Revisi 2 November 2026. R22 memakai satu ruang stok bersama, terhubung ke Beranda dan SSO pada `/consumables`. Revisi ini menggantikan pengelolaan stok per lokasi pada v1. Rujukan proses: brief R22 dan empat slide privat `ref-client/R22 Business Process.pptx`; berkas perusahaan tidak diterbitkan.

## Peran dan akses

| Label       | Role API      | Hak                                                      |
| ----------- | ------------- | -------------------------------------------------------- |
| Viewer      | `viewer`      | Membaca seluruh stok, dokumen dan riwayat R22            |
| Client      | `operator`    | Hak Viewer + Consume/Return mandiri                      |
| R22 Cashier | `storekeeper` | Hak Client + Picklist dan input atas nama client         |
| Admin       | `admin`       | Seluruh hak, master, stok, saldo awal, koreksi dan audit |

Grant Consumables hanya `{appId:"consumables",role}`. Seluruh pemegang grant membaca ruang stok serta dokumen yang sama, termasuk dokumen pengguna lain. Admin sistem mengatur grant; status Admin sistem dan jabatan tidak otomatis memberi hak operasional. Grant Bag Filter tetap memakai equipment. Tidak ada checkbox, selector, filter, atau pengelolaan lokasi stok.

## Master, stok dan penghitungan awal

Master dipisahkan dari daftar material dikelola. Katalog hasil impor tidak otomatis menjadi inventory dan tidak membawa saldo SAP atau nilai finansial. MMID wajib, unik dan tidak dapat diganti; barang non-SAP distandarisasi memakai format `R22-LOC-0001` dst. (dengan tombol `Buat kode lokal` pada UI tambah master), sementara kode lama opsional tetap dicari lewat alias. Nama SAP dipertahankan; nama umum (diisi di form master, tampil sebagai judul di Cari material) dan maksimal 10 alias (40 karakter per alias, diisi lewat impor CSV penamaan) membantu pencarian.

Material mempunyai satuan R22 (satuan ecer untuk Consume/Return Order), satuan SAP (kemasan dari warehouse, mis. `BOX`, `DUS`, `LUSIN`, `KODI`, `GROS`, `RIM`, `BAL`), faktor konversi (`packSize`, wajib diisi bila `Satuan SAP ≠ Satuan R22` dengan preset satuan dan auto-fill pengali standar `LUSIN=12`, `KODI=20`, `GROS=144`, `RIM=500` saat satuan R22 adalah satuan hitung), aturan pecahan, status kritis, status aktif, versi, dan provenance impor (kolom legacy `category`, `commonName`, dan `mrpType` tetap dipertahankan pada skema/API demi kompatibilitas data impor lama, tetapi tidak ditampilkan pada form Tambah/Edit master dan nilainya dilestarikan saat edit). Pada form Tambah master baru, `Izinkan desimal` default tidak dicentang (opt-in) dan tidak diubah otomatis saat mengetik satuan. Satuan R22 dikunci setelah ledger pertama. Snapshot transaksi tidak berubah ketika nama atau faktor diperbarui.

Admin maupun R22 Cashier (`storekeeper`) dapat menambahkan Master Material baru (khusus `POST /materials`), sedangkan pengeditan, penonaktifan, pendaftaran stok manual, serta konfirmasi/koreksi saldo tetap menjadi wewenang Admin. Admin mendaftarkan material langsung ke stok R22 (satu baris stok per material). Pembuatan master di `/consumables/manage` dapat dirangkai opsional dengan pendaftaran ke stok R22, dan pendaftaran material dapat dirangkai opsional dengan konfirmasi saldo awal dalam dua langkah resilien. Saldo nol pertama berstatus **Belum dihitung**, bukan stok habis. Admin mengonfirmasi saldo fisik sekali, termasuk nol, dengan alasan. Sesudah itu Consume/Return dan Picklist dapat digunakan. Koreksi memasukkan jumlah fisik target, alasan dan versi saldo; versi kedaluwarsa menghasilkan 409. Tidak ada edit, pembatalan, hard delete atau saldo negatif. Penonaktifan master/inventory dengan saldo positif ditolak.

## Dokumen operasional

Terminologi kode aset: **HAC/SAC**, dengan HAC sebagai istilah lapangan Holcim Asset-Code dan SAC sebagai penamaan penggantinya. Istilah HEC pada brief awal adalah typo yang dikoreksi pengguna pada 5 November 2026. Label form dan bukti memakai **HAC/SAC / Functional Location**.

**Consume Order:** 1–50 baris stok unik, jumlah positif dalam satuan R22, HAC/SAC wajib, WO dan catatan opsional. Identitas peminta self-service berasal dari sesi; Cashier/Admin dapat mencatat atas nama client dengan nama wajib dan NIK opsional.

**Return Order:** alur keranjang yang sama, menambah stok R22. HAC/SAC wajib; nomor Consume Order asal opsional. Tidak membutuhkan approval atau pencocokan otomatis dengan dokumen asal.

**Penerimaan Picklist:** 1–100 material unik dari katalog; **Nomor WO** dan **Cost Center** wajib. Bila barang belum ada di katalog master, `storekeeper` (R22 Cashier) atau `admin` dapat menambahkan master material baru langsung dari sheet di halaman Picklist tanpa berpindah halaman. **Cost Center** dipilih melalui dropdown pencarian (`43` daftar Cost Center TQ/Tuban, menyimpan kode 1–40 karakter setelah spasi tepi dibuang; nilai kosong atau hanya spasi ditolak). Input `Nomor reservasi` dan `Nomor equipment` telah dihapus dari form UI (kolom database dan field opsional API tetap dipertahankan untuk dokumen historis). Deskripsi WO, Functional Location SAP dan Required Date opsional. Setiap baris dapat memakai jumlah SAP dengan konversi master terkunci (`materialVersion`), konversi kemasan SAP per-baris (`sapUnit` + `packSize`, snapshot khusus dokumen tanpa mengubah master material, sekaligus menjadi mode awal bila konversi master belum diatur/ditinjau — dan khusus material yang belum pernah bertransaksi, R22 Cashier/Admin juga dapat menetapkan `r22Unit` sekaligus saat penerimaan Picklist pertama), atau jumlah R22 langsung. Server menghitung konversi tepat dan menolak konfigurasi kedaluwarsa. Reservasi berulang (bila diisi melalui API lama) tetap mengembalikan peringatan, bukan penolakan: penerimaan parsial diperbolehkan.

K3: material yang belum terdaftar otomatis didaftarkan ke ruang stok R22 dengan ledger opening nol terkonfirmasi lalu receipt, dalam transaksi Picklist yang sama. Inventory existing yang belum dihitung/nonaktif ditolak; sistem tidak menebak saldo aktual.

HAC/SAC tujuan pekerjaan **berbeda dari lokasi stok yang telah dihapus**. Consume/Return tetap mewajibkan format `XXX-XXX`, misalnya `452-BU1`; trim, kapitalisasi dan penghapusan prefiks `TQ.` dilakukan konsisten. Saran berasal dari dokumen sebelumnya, maksimal 8 hasil. Functional Location SAP pada Picklist tetap teks opsional.

## Presisi, atomisitas dan idempotensi

Kuantitas memakai `DECIMAL(18,6)` dan string JSON. Aritmetika fixed-point bigint; input berlebih presisi/kapasitas ditolak tanpa pembulatan. UI menerima koma desimal. Material dengan `decimalAllowed: false` menolak jumlah pecahan (termasuk pada konfirmasi saldo awal dan koreksi saldo, baik di UI maupun server) kecuali diaktifkan secara eksplisit oleh admin.

Setiap dokumen mengunci ruang internal, master menurut ID, inventory, idempotensi dan sekuens; menyimpan header, seluruh ledger, saldo, nomor dokumen, audit dan hasil retry secara atomik. Actor dan waktu berasal dari server. Timestamp UTC ditampilkan WIB. Nomor `R22-CO/RO/PL-YYYY-NNNNNN` menggunakan tahun WIB dan sekuens per jenis/tahun.

Header `Idempotency-Key` wajib (8–128 karakter `[A-Za-z0-9._:-]`). Key unik per actor. Payload kanonis sama mengembalikan hasil lama; payload berbeda 409. Izin diperiksa sebelum replay. Retry bersamaan tidak menduplikasi ledger. Timeout mempertahankan key; sukses POST langsung menjadi bukti tersimpan tanpa bergantung pada refresh dashboard.

## UI

Menu: Ringkasan, Cari material, Consume Order, Return Order, Penerimaan Picklist, Riwayat, Pengelolaan, Audit. **Cari material** (`/consumables/stock`) difokuskan murni untuk konsumen melihat **Stok R22** (tanpa tab **Katalog master** dan tanpa metadata teknis **Konversi SAP** / **Tipe MRP** pada detail material), sedangkan **Pengelolaan** (`/consumables/manage`, tab default **Stok & saldo awal** dan tab **Master material**) melayani admin mengelola master dan saldo. Keduanya memakai pola daftar-utama (_list-first_) dengan chip filter cepat kondisi stok, sinkronisasi URL (`?tab=` khusus `/manage`, `?availability=`, `?material=`), tabel stok 2 kolom (`Material`, `Saldo`), tabel katalog master 4 kolom dengan indikator **Status R22** pada `/manage`, serta sheet kanan `560 px`. Di **Cari material**, non-admin melihat 3 chip inti (`Semua`, `Tersedia`, `Stok nol`, plus chip aktif dinamis bila masuk dari tautan Ringkasan) sedangkan admin melihat 5 chip penuh; opsi `Sertakan nonaktif` hanya tampil untuk admin dan storekeeper; Detail Material Sheet memprioritaskan kartu **Stok R22** (saldo, status stok, jumlah di keranjang) dan aksi **Tambah ke Consume/Return Order** (dengan alasan eksplisit bila tombol nonaktif) di bagian paling atas. Detail material berisi satu `stock` nullable. Tidak ada input atau kolom lokasi stok maupun rak pada layar maupun cetak.

Pencarian adaptif MMID/nama/alias/SAP (`MaterialSearch`), modal jumlah, keranjang persisten per pengguna dan jenis order, lalu dialog konfirmasi finalisasi terstruktur yang menampilkan detail dokumen beserta daftar seluruh item, jumlah, dan proyeksi stok. Pada **Consume Order**, item berstatus `Stok nol` atau `Belum dihitung` tetap tampil dengan badge status namun dinonaktifkan dari klik dan auto-select (pada **Return Order**, item `Stok nol` terkonfirmasi tetap dapat dipilih). Validasi dilakukan secara inline pada field dokumen (`HAC/SAC`, `Nama peminta`) maupun setiap baris keranjang (termasuk batas stok tersedia, aturan bilangan bulat, desimal koma, pratinjau sisa stok, serta pemulihan scroll & fokus otomatis ke field bermasalah pertama tanpa membuka dialog konfirmasi). Draft per lokasi versi lama diabaikan; tidak digabung otomatis. Logout membersihkan draft. Tema, keyboard, klik luar, focus dan desain mengikuti `@plant/ui` serta Bag Filter. Mobile memakai form satu kolom dan kartu stok.

KPI **Material dikelola** menghitung inventory, bukan seluruh katalog. Stok nol dibedakan dari belum dihitung. Grafik Q1–Q4 menghitung dokumen per jenis serta opening/koreksi mandiri, dengan tahun WIB. Ledger receipt/issue lama tidak dihitung kembali sebagai dokumen. Riwayat mempunyai tab Dokumen dan Pergerakan stok, pagination server default 50. Bukti bernomor dapat dicetak A4 tanpa shell aplikasi dan tersedia sebagai dokumen PDF Typst yang dirender sisi server melalui `GET /consumables/api/documents/:id/pdf`.

## Database dan upgrade

Database `plant_consumables` berjalan di PostgreSQL 18.7 dan dikelola penuh oleh `plant-worker` (`services/crates/plant-consumables`) melalui `sqlx::migrate!` dari `services/migrations/consumables/` (`0000_baseline.sql`, `0001_material_search.sql`, `0002_perf_audit.sql`, `0003_search_outbox.sql`). Tabel inti mencakup `materials`, `locations` (internal), `inventory` (unik per `(material_id, location_id)`), `stock_movements`, `stock_documents`, `stock_document_sequences`, `stock_idempotency`, `consumables_audit`, `catalog_imports`, dan `search_outbox`. Tidak ada FK lintas database. Satu ruang internal `R22` ber-ID tetap dibuat oleh migrasi baseline; pengguna tidak mengelolanya.

Pencarian material cepat dan penemuan global di Beranda disinkronkan secara asinkron ke Meilisearch melalui `search_outbox` oleh worker latar belakang `plant-worker` (dengan fallback kueri PostgreSQL apabila layanan pencarian tidak tersedia). Bukti cetak dokumen bernomor (`R22-CO/RO/PL-YYYY-NNNNNN`) dirender sisi server oleh `plant-worker` memakai Typst melalui `GET /consumables/api/documents/:id/pdf`.

CLI operasional Consumables (`plant-worker ops consumables reconcile`, `plant-worker ops consumables import <json-file> [--dry-run|--apply]`, serta `plant-worker ops search status|reindex --target consumables`), panduan rilis, backup PostgreSQL, dan rollback merujuk ke [OPERATIONS.md](OPERATIONS.md). Pengujian aktual: [VALIDATION.md](VALIDATION.md). Audit ekspor v1 tetap catatan historis.

## Batas rilis dan asumsi

Belum mencakup approval, reservasi stok, transfer manual, stock opname bersesi, barcode/QR (opsional fase 6), pengadaan, valuasi, integrasi SAP otomatis atau pengurangan stok dari Bag Filter. Asumsi brief A1–A5 dipertahankan: self-service tanpa approval/jam terbatas, nama peminta untuk kanal cashier, dan dokumen langsung final. Format HAC/SAC, kewajiban WO Picklist, nomor dokumen dan `COUNT_UNITS` masih dapat disesuaikan lewat revisi kebutuhan; implementasi saat ini mengikuti aturan di atas.
