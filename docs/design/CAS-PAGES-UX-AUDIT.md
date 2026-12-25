# Audit UI/UX dan ergonomi halaman Compressed Air Supply (selain Dashboard)

> [!NOTE]
> **[HISTORICAL — IMPLEMENTED]** Dokumen audit UI/UX 9 Desember 2026 ini telah diimplementasikan, termasuk seluruh keputusan **D-01 hingga D-05** (termasuk token `--type-input-touch: 1rem` di `packages/ui/src/tokens.css`). Backend Compressed Air Supply juga telah dipindahkan ke crate Rust `services/crates/plant-cas/`.

| Item          | Isi                                                                                                                                                                                                                                                                                                |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tanggal audit | 9 Desember 2026                                                                                                                                                                                                                                                                                    |
| Sudut pandang | Inspector lapangan yang mengisi Daily Inspection di ruang kompresor, engineer dan supervisor Utilities yang menindaklanjuti temuan, admin master data                                                                                                                                              |
| Objek         | Daily Inspection (daftar dan form), detail area, detail aset, Breakdown, Watchlist, History, Master aset, Impor data, Audit. Commit `e07bcda` branch `feat/compressed-air-dev-seed`                                                                                                                |
| Bukti         | Source `apps/compressed-air/app`, `packages/contracts`, `packages/ui`; tampilan langsung `plant-v2-dev` pada 1440 px dan 375 px (emulasi sentuh) dengan dev seed; metrik otomatis (overflow, target sentuh, ukuran font input, format angka) dari script baca-saja; selector `tests/e2e`           |
| Acuan         | [UI-REFRESH.md](UI-REFRESH.md) (bahasa visual host), [CAS-DASHBOARD-MANAGER-AUDIT.md](CAS-DASHBOARD-MANAGER-AUDIT.md) (pola yang sudah dipakai Dashboard), PRD CAS v2.1                                                                                                                            |
| Batasan       | Angka contoh berasal dari **dev seed (data sintetis)**. Kondisi sinyal di ruang kompresor, urutan rute inspector, dan perangkat yang dipakai di lapangan **belum diverifikasi**; temuan yang bergantung pada hal itu ditandai dan masuk daftar keputusan. Tidak ada data yang diubah selama audit. |

## 1. Ringkasan

Fondasi halaman lain sudah kuat: draft tersimpan otomatis dengan versi dan idempotency, form inspeksi punya bar kirim yang lengket dengan hitungan kelengkapan, breakdown aktif terbawa ke inspeksi berikutnya, dan semua halaman lolos tanpa overflow horizontal di 375 px serta tanpa error konsol.

Masalah utamanya ada di dua tempat:

1. **Form Daily Inspection belum dirancang untuk tangan di lapangan.** Status dan condensate dipilih lewat dropdown (bottom sheet), jadi RMK1 dengan 16 unit butuh setidaknya 32 ketukan tambahan. Font input 14 px membuat iOS zoom otomatis setiap kali field disentuh. Tidak ada pembanding bacaan kemarin atau batas, sehingga salah ketik running hours kumulatif lolos dan baru muncul berhari-hari kemudian sebagai "delta negatif" di trend.
2. **Kesadaran threshold hanya ada di Dashboard.** Di form, halaman area, detail aset, dan History, nilai di atas batas tampil seperti nilai biasa. Contoh dev seed: Element Outlet D31-CX2 di atas 105 °C pada **5 dari 5 hari Load terakhir** (2 s.d. 9 Des), tetapi tabel bacaan di halaman asetnya tidak menandai satu pun. Halaman aset bahkan menampilkan threshold PV dan PDP untuk sebuah kompresor.

Selain itu ada ketidakkonsistenan yang membuat aplikasi terasa seperti dua produk: Dashboard menulis "7,2 bar · 9 Des 2026 · Di bawah minimum", sedangkan halaman inspeksi menulis "7.2 bar · 2026-12-09 · LOW".

Rekomendasi intinya: **perlakukan Daily Inspection sebagai alat kerja lapangan** (satu ketukan per keputusan, pembanding di samping field, lanjut ke area berikutnya), dan **bawa satu komponen "nilai vs batas" ke semua tempat nilai bacaan ditampilkan**.

## 2. Siapa memakai halaman apa

| Halaman                 | Pengguna utama                | Tugas yang harus cepat                                                | Frekuensi               | Perangkat yang diasumsikan |
| ----------------------- | ----------------------------- | --------------------------------------------------------------------- | ----------------------- | -------------------------- |
| Daily Inspection daftar | Inspector                     | Tahu area mana yang belum diisi, lanjutkan draft                      | Setiap shift            | Ponsel                     |
| Daily Inspection form   | Inspector                     | Isi 3 s.d. 17 unit per area dengan benar, kirim, pindah area          | 10 area per hari        | Ponsel, satu tangan        |
| Detail area             | Engineer, supervisor          | Lihat kondisi semua unit satu area, temuan, konteks RMK               | Harian                  | Desktop dan ponsel         |
| Detail aset             | Engineer                      | Lihat pola satu unit, catat ke Watchlist, kelola meter event          | Saat ada temuan         | Desktop                    |
| Breakdown               | Supervisor, engineer          | Lihat yang aktif dan umurnya, tambah progres, tahu cara menutupnya    | Harian                  | Desktop dan ponsel         |
| Watchlist               | Engineer                      | Catat temuan yang perlu dipantau, perbarui kondisi, tutup             | Harian                  | Desktop                    |
| History                 | Engineer, Maintenance planner | Cari bacaan, bandingkan, export                                       | Mingguan                | Desktop                    |
| Master aset, threshold  | Admin                         | Tambah atau retire aset, tambah versi threshold untuk area yang benar | Jarang, berdampak besar | Desktop                    |
| Impor data, Audit       | Admin                         | Impor CSV lama dengan aman, telusuri siapa mengubah apa               | Jarang                  | Desktop                    |

## 3. Bukti terukur

Diukur di `plant-v2-dev` dengan dev seed. "Target < 44 px" = kontrol yang tingginya di bawah 44 px pada emulasi ponsel 375 px. "Font input" = input, select, atau combobox dengan font di bawah 16 px.

| Halaman                       | Tinggi 1440 px | Tinggi 375 px | Overflow 375 px | Target < 44 px (ponsel) | Font input < 16 px | Format mentah yang tampil                        |
| ----------------------------- | -------------- | ------------- | --------------- | ----------------------- | ------------------ | ------------------------------------------------ |
| Daily Inspection daftar       | 1.472          | 2.628         | 0               | 0                       | 1 dari 1           | `7.2`, `6.5`, `AT/ABOVE MIN`                     |
| Form inspeksi terkirim (RMK1) | 4.448          | 9.774         | 0               | 4                       | 123 dari 123       | `2026-12-09`, `0.7`, `AT/ABOVE MIN`              |
| Form inspeksi baru (Jetty)    | 2.198          | 2.260         | 0               | 0                       | 19 dari 19         | `2026-12-09`, `6.2 bar (2026-12-08)`             |
| Detail area RMK1              | 3.872          | 6.214         | 0               | 0                       | 7 dari 7           | `AT/ABOVE MIN`                                   |
| Detail aset D31-CX2           | 3.785          | 8.870         | 0               | 0                       | 14 dari 14         | condensate `normal`, `na`                        |
| Breakdown                     | 900            | 1.362         | 0               | 3                       | 8 dari 8           | tidak ada                                        |
| Watchlist                     | 1.588          | 2.943         | 0               | 4                       | 5 dari 5           | tidak ada                                        |
| History (30 hari, 500 baris)  | **23.041**     | **83.466**    | 0               | 0                       | 8 dari 8           | condensate mentah                                |
| Master aset RMK1              | 1.786          | 2.277         | 0               | 17                      | 4 dari 4           | `2020-01-01`                                     |
| Impor data, Audit             | 900            | 936           | 0               | 0                       | 1 dari 1           | `Choose File`, `No file chosen` (bahasa browser) |

Tidak ada error konsol di semua halaman. Font input terukur 14 px dengan tinggi 48 px; meta viewport sudah benar (`width=device-width, initial-scale=1`, zoom tidak diblokir).

## 4. Yang sudah baik dan harus dipertahankan

- **Draft aman dari tabrakan.** Autosave 1,2 detik dengan `expectedVersion`, draft tab lain dimuat, submit memakai `Idempotency-Key` sehingga kirim ulang tidak menggandakan data.
- **Bar kirim lengket** dengan `x/y lengkap` dan status draft, serta tinjauan sebelum kirim yang meringkas breakdown baru, Solved, dan carry-forward.
- **Breakdown aktif terbawa ke form** lengkap dengan alasan, PIC, rencana, dan progres terakhir; pilihan "Masih breakdown / Solved pada inspeksi ini" sudah berupa radio.
- **Koreksi sebagai revisi baru** dengan alasan, bukan menimpa.
- **Watchlist "Catat ke Watchlist"** mengisi otomatis aset, parameter, dan teks temuan dari bacaan.
- **Export XLSX** dengan sheet Info (filter, waktu export, sumber) dan batas yang dijelaskan.
- **State lengkap**: skeleton, kosong, dan error dengan "Coba lagi" ada di setiap halaman; tabel memakai `scroll-table` yang bisa difokus keyboard dan baris bertumpuk di ponsel (`cas-stack`).

## 5. Temuan lintas halaman

Prioritas: **Tinggi** = bisa memicu data atau keputusan salah, kehilangan data, atau hambatan besar di lapangan. **Sedang** = informasi penting sulit ditemukan atau kerja jadi lambat. **Rendah** = kerapian dan konsistensi.

### X-01 · Tinggi · Font input 14 px membuat iOS zoom saat mengisi form

- **Bukti:** semua input di form inspeksi terukur 14 px pada 375 px. Safari iOS memperbesar halaman bila field yang difokus memakai font di bawah 16 px, lalu inspector harus mencubit untuk kembali. Ini terjadi di setiap field angka, 3 s.d. 4 kali per unit.
- **Rekomendasi:** pada `(pointer: coarse)`, input, select, dan textarea memakai 16 px di `packages/ui`. Angka 16 tidak ada di skala tipe host (40, 32, 28, 20, 18, 15, 14 ...), jadi ini **pengecualian design system** yang perlu disetujui (D-01). Jangan memakai `maximum-scale=1`; itu memblokir zoom untuk pengguna low vision.
- **Cakupan:** berlaku untuk semua aplikasi TQ-CMMS, bukan hanya CAS.

### X-02 · Tinggi · Nilai di atas batas tidak terlihat di luar Dashboard

- **Bukti:** D31-CX2 Element Outlet 110 °C (batas 105 °C) tampil tanpa penanda di form inspeksi terkirim, roster area, tabel bacaan aset, dan History. Di tabel bacaan aset, 5 dari 5 hari Load terakhir di atas batas, tetapi polanya tidak terbaca. Form inspeksi hanya memberi penanda live untuk PV (`LOW`), tidak untuk suhu atau PDP.
- **Rekomendasi:** satu komponen `ReadingValue` (nilai + satuan; bila melewati batas: teks oranye, ikon segitiga, dan "batas 105 °C" sebagai teks, bukan warna saja). Dipakai di form, ringkasan inspeksi, roster, bacaan aset, dan History. Sumber batas: `limitsAt` yang sudah ada; endpoint area, inspeksi, dan History perlu field batas secara aditif.

### X-03 · Sedang · Format angka, tanggal, dan satuan tidak konsisten

- **Bukti:** halaman inspeksi menulis `7.2 bar`, `margin +0.7 bar`, `Tanggal 2026-12-09`, `6.2 bar (2026-12-08)`; Master menulis `2020-01-01`; satuan running hours `h` di form dan `j` di tempat lain. Dashboard menulis `7,2 bar` dan `9 Des 2026`.
- **Dampak:** di locale Indonesia titik adalah pemisah ribuan. `7.2` dan `17.371 j` di halaman yang sama bisa dibaca terbalik.
- **Rekomendasi:** pakai `decimal`, `signed`, `formatDay` dari `cas-ui.tsx` di semua tampilan; satuan running hours `j`. Input tetap menerima koma dan titik (sudah, lewat `casNumber`).

### X-04 · Sedang · Kosakata status berbeda antar halaman

- **Bukti:** `AT/ABOVE MIN` dan `LOW` (huruf kapital) di daftar inspeksi, form, area, dan aset; Dashboard memakai "Di bawah minimum". Condensate tampil mentah `normal`, `abnormal`, `na` di aset dan History, padahal `condensateLabels` sudah ada.
- **Rekomendasi:** satu kosakata: "Di atas minimum" / "Di bawah minimum", label condensate dari kontrak. **Perhatikan:** e2e `compressed-air.spec.ts:131` mencari status berisi teks `LOW`; ubah bersamaan.

### X-05 · Sedang · Konteks navigasi tidak seragam

- **Bukti:** eyebrow berganti-ganti ("Utilities / Compressed Air Supply" vs "Compressed Air Supply / Dashboard"); breadcrumbs hanya ada di form inspeksi area, di atas eyebrow, jadi jalurnya tertulis dua kali. Halaman aset ber-H1 "Detail aset", sementara kode unit hanya ada di H2 di dalam panel. Dari aset, jalan kembali ke area hanya teks kecil di toolbar.
- **Rekomendasi:** pola heading yang sama untuk semua halaman detail: breadcrumbs `Dashboard / RMK1 Process / D31-CX2`, H1 = nama objek, eyebrow seragam "Utilities / Compressed Air Supply" (mengikuti halaman peta Bag Filter yang memakai breadcrumbs dan eyebrow bersamaan), dan tanggal di `heading-actions` seperti Dashboard.

### X-06 · Sedang · Filter memenuhi layar pertama di ponsel

- **Bukti:** di 375 px, Breakdown menampilkan 5 field filter (sekitar 420 px) sebelum baris pertama; History 5 field + 3 tombol export, dan data baru mulai di layar kedua. Filter "Dari/Sampai" tetap tampil saat status "Aktif", padahal tidak relevan.
- **Rekomendasi:** di bawah 640 px, filter menjadi satu tombol "Filter · 2 aktif" yang membuka sheet (pola `Overlay kind="sheet"` sudah dipakai), dengan chip filter aktif yang bisa dihapus. Field tanggal disembunyikan saat status Aktif.

### X-07 · Sedang · Target sentuh baris tabel di bawah 44 px

- **Bukti:** tombol pembuka baris (kode aset) di Master 17, Watchlist 4, dan Breakdown 3 kontrol di bawah 44 px pada 375 px.
- **Rekomendasi:** pada `(pointer: coarse)`, seluruh baris tumpuk menjadi area ketuk (pola stretched link yang dipakai matriks Dashboard), atau tombol minimal 44 px.

## 6. Temuan per halaman

### Daily Inspection: daftar area

| ID   | Prio   | Temuan                                                                                                                                                                                                          | Rekomendasi                                                                                                                                                                                                                                                          |
| ---- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| I-01 | Sedang | Halaman ini adalah daftar kerja, tetapi kartunya menonjolkan angka PV besar. Urutan tetap katalog, sehingga area yang belum diisi bercampur dengan yang sudah terkirim. Kartu "Terkirim" tidak menampilkan jam. | Ubah menjadi daftar kerja: progress `capacity-track` "8/10 terkirim", urutan Draft saya, Belum diisi, Draft orang lain, Terkirim. Setiap baris punya aksi berbahasa tugas ("Isi inspeksi", "Lanjutkan draft", "Lihat"). PV menjadi baris kecil dengan kosakata X-04. |
| I-02 | Rendah | Tanggal selain hari ini tampil ISO (`pada 2026-12-08`).                                                                                                                                                         | `formatDay`.                                                                                                                                                                                                                                                         |

### Daily Inspection: form

| ID   | Prio   | Temuan                                                                                                                                                                                                                                                                           | Rekomendasi                                                                                                                                                                                                                                                                                                                                                              |
| ---- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| F-01 | Tinggi | Status (4 pilihan) dan condensate (3 pilihan) memakai dropdown yang di ponsel menjadi bottom sheet: buka, pilih, tutup. Untuk RMK1 (8 CX + 8 AY) itu setidaknya 32 ketukan tambahan, dan sheet menutupi unit yang sedang diisi.                                                  | Segmented radio satu ketukan dengan target 44 px. Pola `.cas-choice` sudah dipakai untuk Run/Stop dan "Masih breakdown / Solved". **E2E** `choose(row, 'Status', ...)` dan `choose(row, 'Condensate', ...)` harus diganti ke `getByRole('radio')`.                                                                                                                       |
| F-02 | Tinggi | Tidak ada pembanding per field. Running hours kumulatif hanya divalidasi rentang 0 s.d. 9.999.999, jadi salah ketik (31.368 untuk 31.638) lolos dan baru muncul sebagai interval negatif di trend. Suhu dan PDP tidak diberi penanda live saat melewati batas, padahal PV sudah. | Di bawah setiap field: "Kemarin 31.615 j · 8 Des" dan "Batas 105 °C". Penanda live seperti PV (X-02). Peringatan lunak (tidak memblokir) bila running hours lebih kecil dari bacaan terakhir atau naik lebih dari jam yang berlalu, dengan tautan meter event. Butuh field aditif di konteks inspeksi: bacaan terakhir dan batas per unit. Ambang peringatan perlu D-02. |
| F-03 | Tinggi | Inspeksi terkirim ditampilkan sebagai form nonaktif: 123 input abu-abu, 4.448 px di desktop dan 9.774 px di ponsel, kotak "Catatan (opsional)" kosong di setiap unit, tanpa penanda batas. Ini tampilan yang paling sering dibuka supervisor.                                    | Ringkasan baca-saja: tabel per jenis (Unit, Status, nilai dengan `ReadingValue`, Condensate, Catatan) kira-kira satu layar desktop. "Koreksi inspeksi" tetap membuka form.                                                                                                                                                                                               |
| F-04 | Sedang | Field catatan selalu tampil untuk setiap unit (16 field kosong di RMK1) dan menambah panjang form sekitar 1.100 px di ponsel.                                                                                                                                                    | Tombol "Tambah catatan" per unit; field tetap terbuka bila sudah berisi.                                                                                                                                                                                                                                                                                                 |
| F-05 | Sedang | Bar kirim hanya menampilkan `0/7 lengkap`; inspector harus menggulir sendiri mencari unit yang belum lengkap.                                                                                                                                                                    | Hitungan menjadi tombol "Ke unit belum lengkap" yang menggulir dan memfokus unit berikutnya (logika `openReview` sudah ada).                                                                                                                                                                                                                                             |
| F-06 | Sedang | Setelah kirim, inspector harus kembali ke daftar dan mencari area berikutnya.                                                                                                                                                                                                    | Status sukses dengan tautan "Area berikutnya yang belum diisi: Raw Silo Talavera".                                                                                                                                                                                                                                                                                       |
| F-07 | Sedang | Draft hanya tersimpan di server. Bila jaringan putus, bar menampilkan pesan error kecil dan isian hanya ada di memori tab; tab tertutup berarti data hilang. Kondisi sinyal di ruang kompresor **belum diverifikasi**.                                                           | Salinan lokal (`localStorage` per area dan tanggal) saat simpan gagal, tawaran pulihkan saat halaman dibuka, dan status "Belum tersimpan · Coba lagi" yang jelas. Putuskan setelah D-03.                                                                                                                                                                                 |
| F-08 | Rendah | Header berulang (breadcrumbs, eyebrow, lalu panel "Tanggal 2026-12-09"). Kalimat "Referensi tanpa tanggal (PRD), bukan bacaan inspeksi" membingungkan pengguna lapangan.                                                                                                         | Pola heading X-05; tanggal terformat di heading. Referensi ditulis "Tekanan rancangan 7,2 bar (bukan bacaan)" atau disembunyikan dari inspector (D-04).                                                                                                                                                                                                                  |

### Detail area

| ID   | Prio   | Temuan                                                                                                                  | Rekomendasi                                                                                                                                                                  |
| ---- | ------ | ----------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A-01 | Sedang | KPI memakai kartu `stats` lama; roster hanya badge status dan teks nilai; unit dengan temuan tidak ditandai.            | Pakai ulang komponen Dashboard: `StatusBar`, sel unit dengan takik temuan, dan `ReadingValue` di kolom nilai.                                                                |
| A-02 | Sedang | Konteks Raw Mill / Cooling Tower berupa tabel 30 baris (sekitar 1.400 px) untuk data on/off dan satu angka flow.        | Strip 30 hari dengan komponen `Heatmap` yang sudah ada (baris Raw Mill dan Cooling Tower, sel Run/Stop; flow di readout), sekitar 150 px; tabel tetap ada sebagai `sr-only`. |
| A-03 | Rendah | Tidak ada cara pindah area tanpa kembali ke Dashboard. Tautan "Dashboard · Inspeksi tanggal ini" berupa teks abu kecil. | Breadcrumbs (X-05), pemilih area di `heading-actions`, dan tombol "Buka inspeksi".                                                                                           |

### Detail aset

| ID   | Prio   | Temuan                                                                                                                                                                                                                   | Rekomendasi                                                                                                                                    |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| E-01 | Tinggi | "Threshold berlaku" untuk kompresor D31-CX2 menampilkan minimum tekanan PV, maksimum outlet air dryer, dan maksimum PDP. API `limits` mengembalikan semua parameter area, dan UI menampilkannya tanpa filter jenis aset. | Tampilkan hanya parameter dengan `casThresholdParameters[p].kind === unit.kind` (lebih baik juga difilter di `equipmentDetail`).               |
| E-02 | Sedang | Tabel bacaan 30 hari tanpa penanda batas (lihat X-02); kolom Catatan selalu "–"; condensate mentah.                                                                                                                      | `ReadingValue`, ringkasan pola di atas tabel ("Element Outlet di atas batas 5 dari 5 hari Load terakhir"), kolom kosong disembunyikan.         |
| E-03 | Sedang | API mengembalikan `canWatch`, tetapi halaman aset tidak punya aksi "Catat ke Watchlist". Engineer harus pindah ke Watchlist dan memilih aset lagi dari daftar 78 unit.                                                   | Tombol di heading yang membuka sheet Watchlist yang sama, terisi aset ini. Pindahkan `CreateSheet` dari `watchlist-view.tsx` ke modul bersama. |
| E-04 | Sedang | Form admin selalu terbuka di dasar halaman (meter event dengan 5 field kosong, relasi air dryer). Tombol "Akhiri hari ini" mengakhiri relasi tanpa konfirmasi.                                                           | Tombol "Catat meter event" dan "Hubungkan air dryer" yang membuka sheet; `useConfirmation` (sudah ada di host) untuk mengakhiri relasi.        |

### Breakdown

| ID   | Prio   | Temuan                                                                                                                                                                     | Rekomendasi                                                                                                        |
| ---- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| B-01 | Sedang | Sheet breakdown aktif tidak menjelaskan cara menutupnya. Penutupan hanya lewat Daily Inspection ("Solved pada inspeksi ini"), jadi pengguna mencari tombol yang tidak ada. | Kalimat "Breakdown ditutup saat inspeksi {area} menandai Solved" dengan tautan ke inspeksi area itu pada hari ini. |
| B-02 | Rendah | Umur hanya teks "12 hari 5 jam" berbobot sama dengan kolom lain; Watchlist dan Dashboard sudah memakai badge umur.                                                         | Badge umur yang sama ("12 hari") dan baris terlama di atas untuk status Aktif. Filter: X-06; target sentuh: X-07.  |

### Watchlist

| ID   | Prio   | Temuan                                                                                                                                                 | Rekomendasi                                                                                                                                       |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| W-01 | Sedang | Daftar item tidak menampilkan umur pemantauan atau kapan terakhir diperbarui, jadi item yang terlantar tidak terlihat. D35-CX6 sudah dipantau 19 hari. | Kolom "Dipantau 19 hari · update terakhir 3 hari lalu", urutan default dari update terlama. Butuh field aditif `lastUpdateAt` di `watchlistView`. |
| W-02 | Rendah | "Sudah dipantau" berupa tombol ghost yang terbaca seperti teks tebal biasa, tanpa tanda bisa diklik.                                                   | Badge "Dipantau" dan tautan "Lihat item".                                                                                                         |

### History

| ID   | Prio   | Temuan                                                                                                                                                  | Rekomendasi                                                                                     |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| H-01 | Sedang | Hingga 500 baris dirender sekaligus: 23.041 px di desktop, 83.466 px di ponsel, 513 kontrol.                                                            | 50 baris dan "Muat lebih banyak" (pola Breakdown dan Audit), lalu cursor di API bila perlu.     |
| H-02 | Sedang | Satu kolom teks "Nilai" yang mencampur jenis aset (`Output 103,2 °C · Element 110 °C · RH 31.638 j`), sehingga nilai tidak bisa dibandingkan per kolom. | Saat jenis dipilih, kolom angka per parameter dengan `ReadingValue`; jenis default "Kompresor". |
| H-03 | Rendah | Tiga tombol export dan teks bantuan memakan satu blok penuh.                                                                                            | Satu tombol "Export" yang membuka menu (pola menu "Buka peta" Bag Filter).                      |

### Master aset dan threshold

| ID   | Prio   | Temuan                                                                                                                                                       | Rekomendasi                                                        |
| ---- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------ |
| M-01 | Sedang | Dua pemilih area terpisah (daftar aset dan panel threshold) untuk konteks yang sama. Admin bisa melihat aset RMK1 sambil menambah threshold untuk area lain. | Satu pemilih area di `heading-actions` yang mengatur kedua bagian. |
| M-02 | Rendah | Tanggal `2020-01-01` mentah; kolom Model kosong di semua baris; target sentuh (X-07).                                                                        | `formatDay`; sembunyikan kolom yang kosong seluruhnya.             |

### Impor data dan Audit

| ID    | Prio   | Temuan                                                                                                                                     | Rekomendasi                                                                                   |
| ----- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- |
| IM-01 | Rendah | Input file native menampilkan teks bahasa browser ("Choose File", "No file chosen") di UI berbahasa Indonesia; tidak bisa drag and drop.   | Pakai pola `FileDrop` Drawing Control (pindahkan ke `packages/ui` bila dipakai dua aplikasi). |
| AU-01 | Sedang | Audit hanya bisa digulir dengan "Muat lebih banyak"; tidak ada filter area, aksi, pengguna, atau tanggal; tabel tidak bertumpuk di ponsel. | Filter bar (pola X-06), parameter filter di API audit, kelas `cas-stack`.                     |

## 7. Pola bersama yang dibangun sekali

| Pola                            | Dipakai di                                      | Dasar yang sudah ada                                         |
| ------------------------------- | ----------------------------------------------- | ------------------------------------------------------------ |
| `ReadingValue` (nilai vs batas) | Form, ringkasan inspeksi, roster, aset, History | `casHeadroom`, `MarginBar`, warna `warning-text`             |
| Heading detail + breadcrumbs    | Area, aset, form inspeksi                       | `nav.breadcrumbs` form inspeksi, `heading-actions` Dashboard |
| Segmented choice                | Status, condensate, Run/Stop                    | `.cas-choice`                                                |
| Filter sheet ponsel             | Breakdown, History, Watchlist, Audit            | `Overlay kind="sheet"`                                       |
| Sheet Watchlist bersama         | Watchlist, aset, form inspeksi (opsional)       | `CreateSheet` di `watchlist-view.tsx`                        |
| Strip harian                    | Konteks RMK di area                             | `Heatmap` di `packages/ui`                                   |

## 8. Keputusan yang perlu disetujui

| #    | Keputusan                                                                                                          | Pemilik                        | Terkait |
| ---- | ------------------------------------------------------------------------------------------------------------------ | ------------------------------ | ------- |
| D-01 | Pengecualian skala tipe: input 16 px pada perangkat sentuh di semua aplikasi                                       | Pemilik design system TQ-CMMS  | X-01    |
| D-02 | Aturan peringatan running hours: lebih kecil dari bacaan terakhir, dan kenaikan maksimum terhadap jam yang berlalu | Utilities responsible engineer | F-02    |
| D-03 | Apakah sinyal di ruang kompresor bisa putus saat inspeksi (menentukan perlu atau tidaknya salinan draft lokal)     | Supervisor inspector lapangan  | F-07    |
| D-04 | Apakah inspector perlu melihat tekanan referensi PRD di form                                                       | Product owner                  | F-08    |
| D-05 | Urutan unit di form: kompresor lalu air dryer (sekarang), atau mengikuti rute jalan dan pasangan CX-AY             | Supervisor inspector lapangan  | F-01    |

## 9. Rencana perbaikan

Urutan mendahulukan yang memperbaiki informasi salah dan kerja lapangan harian, lalu pola bersama, lalu yang menunggu keputusan.

| Tahap | Isi                                                                                                               | API                                                                                                             | Verifikasi                                                                                                                     |
| ----- | ----------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| 1     | **Koreksi cepat:** E-01, X-03, X-04, X-05, I-02, F-08 (teks), E-04, W-02, B-01, M-01, M-02, H-01, H-03, IM-01     | Tidak, kecuali filter jenis di `equipmentDetail` (opsional)                                                     | Typecheck, unit test, e2e (ubah selector teks `LOW`), screenshot 1440/375 terang dan gelap                                     |
| 2     | **Ergonomi inspeksi lapangan:** F-01, F-03, F-04, F-05, F-06, I-01, X-07                                          | Tidak                                                                                                           | E2E alur inspeksi dengan radio, uji jumlah ketukan per unit, uji keyboard pada segmented choice, screenshot 375                |
| 3     | **Sadar threshold:** X-02 (`ReadingValue`), F-02 penanda live dan pembanding, A-01, E-02, E-03, H-02, W-01        | Aditif: bacaan terakhir + batas di konteks inspeksi, batas di detail area dan History, `lastUpdateAt` Watchlist | Unit test helper (nilai vs batas, peringatan running hours), integration test endpoint di `plant-v2-test`, e2e penanda di form |
| 4     | **Pola mobile dan admin:** X-06 filter sheet, A-02 strip RMK, AU-01 filter audit                                  | Aditif: parameter filter audit                                                                                  | Screenshot 375, uji keyboard sheet (Escape, fokus kembali)                                                                     |
| 5     | **Menunggu keputusan:** X-01 (D-01), peringatan running hours (D-02), F-07 draft lokal (D-03), urutan unit (D-05) | Tidak                                                                                                           | Uji di perangkat iOS dan Android nyata; untuk F-07 uji mode pesawat di tengah pengisian                                        |

Status: **Tahap 1 selesai** (9 Desember 2026). Hasil terukur di `plant-v2-dev`: tidak ada lagi tanggal ISO, desimal bertitik, atau label kapital di halaman inspeksi; History 2.847 px (desktop) dan 9.208 px (ponsel), sebelumnya 23.041 dan 83.466; threshold aset hanya untuk jenisnya; `FileDrop` kini di `packages/ui` dan dipakai bersama Drawing Control. Target sentuh di bawah 44 px (X-07) tetap untuk Tahap 2.

Status: **Tahap 2 selesai** (9 Desember 2026). Status dan condensate menjadi chip radio 44 px (berlaku juga untuk Run/Stop dan Solved); catatan unit dilipat; tombol "Ke yang belum lengkap" di bar kirim; inspeksi terkirim tampil sebagai tabel baca-saja (RMK1: 1.728 px desktop dan 3.972 px ponsel, sebelumnya 4.464 dan 9.758); setelah kirim muncul tautan ke area berikutnya yang belum diisi; daftar Daily Inspection menjadi daftar kerja dengan progres; target sentuh di bawah 44 px pada ponsel tinggal 0 di Breakdown, Watchlist, Master dan ringkasan inspeksi. Tambahan di luar daftar: kegagalan jaringan kini tampil "Tidak terhubung ke server" alih-alih "Failed to fetch" (berkaitan dengan F-07).

Status: **Tahap 3 selesai** (9 Desember 2026). Nilai di atas batas ditandai (teks oranye + "batas …") di roster area, ringkasan dan tabel bacaan aset, History dan ringkasan inspeksi terkirim, memakai threshold yang berlaku pada tanggal bacaan masing-masing. Halaman aset menampilkan pola ("Element Outlet melewati batas pada 5 dari 25 bacaan terakhir") dan tombol "Catat ke Watchlist". Form inspeksi menampilkan bacaan sebelumnya dan batas per field, penanda live, serta peringatan lunak running hours: lebih kecil dari bacaan sebelumnya, atau naik lebih dari jam yang berlalu dengan toleransi 1 jam (asumsi resolusi meter; konfirmasi lewat D-02). History yang difilter satu jenis memakai kolom angka per parameter. Item Watchlist menampilkan umur pemantauan dan update terakhir, diurutkan dari update terlama. Tidak dikerjakan: `StatusBar` di halaman area (A-01), karena roster di halaman yang sama sudah menampilkan status setiap unit.

Status: **Tahap 4 selesai** (9 Desember 2026). Di bawah 640 px, filter Breakdown, History, Watchlist dan Audit menjadi satu tombol "Filter · N aktif" dengan ringkasan, isi filter di sheet, plus "Atur ulang"; baris pertama Breakdown di ponsel mulai di 312 px. Rentang tanggal Breakdown disembunyikan saat status Aktif. Audit punya filter kelompok aksi, area dan tanggal (parameter aditif di API, diuji integration), label untuk semua aksi, baris bertumpuk di ponsel, dan pesan kosong khusus filter. Konteks Raw Mill / Cooling Tower di halaman area menjadi strip 30 hari dengan komponen `Heatmap` (flow di readout); halaman RMK1 3.838 menjadi 2.606 px. Sisa rencana: Tahap 5 menunggu keputusan D-01 s.d. D-05.

Status: **Tahap 5 selesai** (9 Desember 2026), sesuai keputusan pemilik:

| #    | Keputusan                                       | Hasil                                                                                                                                                                                                        |
| ---- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| D-01 | Input 16 px di perangkat sentuh, semua aplikasi | Token `--type-input-touch` di `packages/ui`; terukur 16 px di Bag Filter, Consumables, Drawings dan CAS pada emulasi sentuh, desktop tetap 14 px                                                             |
| D-02 | Toleransi running hours 1 jam                   | Tetap seperti Tahap 3 (`meterPlausibility`)                                                                                                                                                                  |
| D-03 | Sinyal bisa putus: simpan salinan lokal         | Salinan per pengguna, area dan tanggal di penyimpanan browser; dihapus saat server menyimpan, mengirim atau membuang; tawaran "Pulihkan isian / Buang salinan" saat dibuka lagi; dibersihkan setelah 14 hari |
| D-04 | Tidak ditanyakan                                | Teks "Tekanan rancangan … (bukan bacaan)" dari Tahap 1 dipertahankan                                                                                                                                         |
| D-05 | Urutan unit tetap kompresor lalu air dryer      | Tidak ada perubahan                                                                                                                                                                                          |

Catatan pelaksanaan:

- Setiap tahap menjaga satu link per area di Dashboard dan selector e2e yang ada; perubahan yang mengubah selector (F-01, X-04) memperbarui `tests/e2e/compressed-air.spec.ts` dalam perubahan yang sama.
- Tidak ada palet, font, atau komponen di luar token host; pengecualian satu-satunya adalah D-01 dan harus diputuskan pemilik design system.
- Tahap 2 sebaiknya dicoba bersama satu inspector di lapangan sebelum dianggap selesai, karena jumlah ketukan dan keterbacaan di bawah cahaya ruang kompresor tidak bisa dibuktikan dari emulasi.
