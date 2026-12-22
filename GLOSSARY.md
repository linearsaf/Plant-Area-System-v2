# Plant Area System (TQ-CMMS)

Sistem CMMS operasional pabrik semen yang menyatukan pengelolaan **Beranda**, **Drawing Control**, **Bag Filter**, **Consumable Room R22**, dan **Compressed Air Supply** di bawah satu identitas pengguna. Glosarium ini menetapkan istilah baku lintas modul agar tim operasional, dokumentasi, dan pengembangan memakai bahasa domain yang sama.

## Language

### Identity & Access

**Beranda**:
Halaman utama tempat pengguna yang sudah masuk melihat ringkasan operasional, pencarian cepat, dan daftar aplikasi yang boleh diakses sesuai **Grant**.
_Avoid_: Portal home, dashboard utama

**Pengguna**:
Identitas personil pabrik yang masuk ke sistem untuk mengoperasikan modul sesuai **Grant** yang dimiliki.
_Avoid_: Akun, member

**Admin sistem**:
**Pengguna** dengan kewenangan mengelola daftar **Pengguna**, **Grant**, status aplikasi di **Beranda**, pengaturan pencarian, dan audit keamanan sistem.
_Avoid_: Superadmin, portal admin

**Grant**:
Izin akses per aplikasi yang diberikan **Admin sistem** kepada seorang **Pengguna**, mencakup peran aplikasi dan cakupan aset atau area bila aplikasi memerlukannya.
_Avoid_: Hak akses mentah, permission map

**Sesi**:
Bukti autentikasi aktif milik seorang **Pengguna** yang berlaku sejak masuk hingga keluar, kedaluwarsa, atau dicabut oleh **Admin sistem** maupun perubahan kata sandi.
_Avoid_: Login state, cookie auth

**YOLO Admin Workbench**:
Konsol pemeliharaan darurat terbatas yang hanya terbuka bagi **Admin sistem** terdaftar untuk memeriksa atau memperbaiki catatan operasional secara langsung saat terjadi anomali data.
_Avoid_: DB console, raw editor

### Drawing Control

**Drawing Control**:
Modul pengendalian dokumen gambar teknik mekanikal beserta alur peninjauan, penerbitan, revisi, dan distribusi kode verifikasi lapangan.
_Avoid_: Drawing Database, arsip gambar

**Buat drawing**:
Tindakan memulai draf baru **Drawing** dari awal sebelum masuk ke **Draft Review**.
_Avoid_: Create Drawing, tambah gambar baru

**Drawing**:
Dokumen gambar teknik terkendali yang memiliki nomor gambar, disiplin, **HAC** terkait, dan riwayat **Revisi**.
_Avoid_: Blueprint, file gambar

**Revisi**:
Versi bernomor dari sebuah **Drawing** yang bergerak dari draf hingga **Released Drawing**, atau digantikan oleh revisi lebih baru.
_Avoid_: Versi file, iterasi

**Released Drawing**:
**Revisi** gambar teknik yang telah melewati seluruh gerbang persetujuan dan resmi berlaku di lapangan dengan tanda verifikasi QR.
_Avoid_: Final Drawing, gambar jadi

**Legacy Drawing**:
**Released Drawing** hasil arsip gambar lama yang diimpor langsung sebagai referensi resmi tanpa melewati alur pembuatan draf baru.
_Avoid_: Legacy Ready, gambar lama

**Unggah Legacy**:
Tindakan memasukkan **Legacy Drawing** ke dalam **Drawing Control**.
_Avoid_: Upload Old Drawing, import gambar lama

**Status Dokumen Terbit**:
Keadaan resmi **Released Drawing** di lapangan: **Released** (berlaku aktif), **Obsolete** (tergantikan oleh **Revisi** lebih baru), atau **Void** (dibatalkan dan ditarik dari peredaran).
_Avoid_: Active/Inactive, archived

**Draft Review**:
Gerbang peninjauan tingkat pertama (Level 0) oleh **Drafting SPV** terhadap kelengkapan dan standar gambar draf dari **Drafter**.
_Avoid_: Check, review awal

**Technical Check**:
Gerbang pemeriksaan teknis tingkat kedua (Level 1) oleh **Engineer (Checker)** setelah lulus **Draft Review**.
_Avoid_: Approval L1, pemeriksaan tahap 1

**Approval**:
Gerbang persetujuan akhir tingkat ketiga (Level 2) oleh **Approver** yang menerbitkan **Revisi** menjadi **Released Drawing**.
_Avoid_: Final Approval, Approval L2

**Viewer**:
Peran di **Drawing Control** yang hanya dapat melihat dan memverifikasi **Released Drawing**.
_Avoid_: Reader, guest

**Drafter**:
Peran di **Drawing Control** yang membuat draf lewat **Buat drawing**, mengunggah berkas revisi, dan mengajukan **Draft Review**.
_Avoid_: Designer, editor gambar

**Drafting SPV**:
Peran di **Drawing Control** yang melakukan **Draft Review** dan mengelola antrean kerja tim drafter.
_Avoid_: Draft Leader, SPV gambar

**Engineer (Checker)**:
Peran di **Drawing Control** yang melakukan **Technical Check** sebelum dokumen diteruskan ke **Approver**.
_Avoid_: Approver L1, Pemeriksa

**Approver**:
Peran di **Drawing Control** yang memberi **Approval** akhir untuk menerbitkan **Released Drawing**.
_Avoid_: Approver L2, Head

**Admin**:
Peran pengelola modul **Drawing Control** yang berwenang atas **Unggah Legacy**, pembatalan (**Void**), dan pengelolaan disiplin.
_Avoid_: Drawing superuser

**HAC**:
Kode hierarki aset pabrik yang mengaitkan sebuah **Drawing** dengan peralatan fisik di lapangan.
_Avoid_: Tag bebas, equipment code lokal

**Drawing Request**:
Permintaan resmi dari tim lapangan atau engineer kepada tim drafting untuk membuat **Drawing** baru atau merevisi **Released Drawing**.
_Avoid_: Tiket gambar, request revisi

### Bag Filter

**Equipment**:
Unit dust collector atau bag filter pabrik yang memetakan susunan fisik **Position** bag di dalamnya.
_Avoid_: Mesin, unit filter

**Position**:
Koordinat tunggal pemasangan filter bag di dalam sebuah **Equipment** beserta status umur pakainya.
_Avoid_: Slot, titik bag

**Replacement Batch**:
Catatan transaksi penggantian sejumlah **Position** filter bag dalam satu pekerjaan pemeliharaan beserta nomor Work Order dan merek bag.
_Avoid_: Log ganti bag, sesi penggantian

**Batch Cancellation**:
Pembatalan resmi sebuah **Replacement Batch** yang mengembalikan riwayat umur **Position** terdampak tanpa menghapus jejak audit.
_Avoid_: Delete batch, undo ganti bag

### Consumable Room R22

**Material**:
Barang habis pakai pemeliharaan yang dikelola di ruang R22, teridentifikasi oleh kode MMID, kategori, satuan kemasan, dan ambang stok kritis.
_Avoid_: Item gudang, spare part umum

**Inventory**:
Saldo ketersediaan nyata setiap **Material** di ruang R22 yang mencerminkan hasil seluruh **Stock Movement**.
_Avoid_: Daftar stok kasar, jumlah katalog

**Stock Document**:
Dokumen transaksi resmi di **Consumable Room R22** berupa pengambilan (**Consume**), pengembalian (**Return**), atau daftar petik (**Picklist**) yang dapat dicetak sebagai bukti lapangan.
_Avoid_: Slip gudang, bon barang

**Stock Movement**:
Catatan mutasi penambahan atau pengurangan jumlah **Material** yang dihasilkan secara atomik oleh **Stock Document** maupun penyesuaian stok resmi.
_Avoid_: Mutasi bebas, log angka

### Compressed Air Supply

**Area**:
Zona distribusi atau instalasi udara tekan pabrik yang membatasi ruang lingkup **Grant** dan pengelompokan **Asset**.
_Avoid_: Plant zone, sektor

**Asset**:
Peralatan sistem udara tekan (seperti kompresor, dryer, receiver, atau titik ukur tekanan) yang berada dalam suatu **Area**.
_Avoid_: Mesin kompresor saja, unit CAS

**Inspection Session**:
Sesi pencatatan berkala parameter operasi **Asset** (tekanan, temperatur, status operasi, dan pembacaan hour-meter) beserta revisi koreksinya.
_Avoid_: Log harian, form patroli

**Meter Event**:
Kejadian khusus pada pembacaan hour-meter **Asset** (seperti reset atau penggantian meter) yang memengaruhi perhitungan jam operasi dan utilisasi.
_Avoid_: Anomali jam, koreksi angka

**Breakdown**:
Catatan gangguan atau kegagalan **Asset** beserta waktu henti, akar masalah, dan tindak lanjut perbaikannya.
_Avoid_: Downtime log, laporan rusak

**Watchlist**:
Daftar pemantauan khusus untuk **Asset** yang memerlukan perhatian teknis berkelanjutan sebelum berkembang menjadi **Breakdown**.
_Avoid_: Daftar merah, alert list
