# Audit Dashboard Compressed Air Supply dari sisi Utility Area Manager

> [!NOTE]
> **[HISTORICAL — IMPLEMENTED]** Dokumen audit 9 Desember 2026 ini telah diimplementasikan. Backend Compressed Air Supply yang sebelumnya berada di `packages/compressed-air-core` kini telah dipindahkan ke crate Rust `services/crates/plant-cas/` (dilayani oleh `plant-worker`).

| Item          | Isi                                                                                                                                                                                                         |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tanggal audit | 9 Desember 2026                                                                                                                                                                                             |
| Sudut pandang | Mechanical engineer dan Utility area manager yang bertanggung jawab atas 38 kompresor, 30 air dryer dan 10 pressure vessel                                                                                  |
| Objek         | Menu Dashboard `/compressed-air` (plant), commit `4aaaba9` branch `feat/compressed-air-dev-seed`                                                                                                            |
| Bukti         | Kode `apps/compressed-air/app`, `packages/compressed-air-core`, PRD CAS v2.1, panduan visual host `docs/design/UI-REFRESH.md`, dan tampilan langsung di `plant-v2-dev` (desktop dan 375 px) dengan dev seed |
| Batasan       | Semua angka contoh berasal dari **dev seed (data sintetis)**, bukan data plant Tuban. Angka itu hanya menunjukkan pola yang harus terbaca di dashboard, bukan kondisi peralatan sebenarnya.                 |

## 1. Ringkasan

Dashboard sekarang sudah jujur soal data: status diambil dari inspeksi tanggal terpilih, null tidak jadi nol, estimasi diberi tanda, dan setiap grafik punya tabel aksesibel. Fondasinya benar.

Masalahnya ada di **apa yang dilihat manajer pertama kali**. Saat rapat pagi saya perlu menjawab "apakah suplai udara aman, unit mana yang rusak, dan di mana cadangan habis" dalam waktu kurang dari satu menit. Dashboard sekarang tidak menjawab itu di layar pertama:

1. **Availability 71% menyesatkan.** Dari 11 unit yang dihitung tidak tersedia, 6 unit sebenarnya hanya belum diinspeksi (Jetty dan Raw Silo Talavera). Kartu Jetty menampilkan **0%**, yang terbaca seperti "semua kompresor Jetty mati".
2. **Tekanan PV tidak ada di baris KPI.** FMD2 di 6,0 bar (di bawah minimum 6,5 bar) baru terlihat di kartu ke-6 dari 10. API sudah menghitung `lowPressure`, tetapi UI tidak menampilkannya.
3. **Watchlist hanya berupa angka.** PRD CAS-WL-004 meminta daftar konsolidasi di dashboard. Angka "10" juga menghitung dobel 3 temuan yang sudah dipantau.
4. **Unit yang sedang memburuk tampil hijau.** D31-CX2 berstatus "Load" hijau di kartu RMK1, padahal Output CX 103,2 °C dan Element Outlet 110 °C sudah di atas batas.
5. **Tidak ada grafik tren availability, breakdown, atau tekanan semua area sekaligus.** Grafik bawaan adalah rata-rata running hours plant, metrik yang paling kecil nilainya untuk keputusan harian.

Rekomendasi intinya: ubah dashboard menjadi **exception-first**. Masalah dan cadangan tampil di atas, grafik tren di bawah, kartu per area dipadatkan menjadi satu matriks yang bisa dibandingkan.

## 2. Pertanyaan yang harus terjawab di layar pertama

| #   | Pertanyaan manajer                                                         | Alasan teknis                                                                                                                                                                   | Dijawab sekarang?                                                      |
| --- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Q1  | Apakah tekanan di semua area di atas minimum?                              | Tekanan PV adalah hasil akhir suplai. Di bawah minimum, pengguna udara (pulse-jet bag filter, aktuator katup, aerasi silo) mulai terganggu walau kompresor terlihat "tersedia". | Sebagian. Harus membuka 10 kartu satu per satu.                        |
| Q2  | Berapa kompresor siap pakai dan area mana yang **tidak punya cadangan**?   | Risiko terbesar bukan satu unit rusak, tetapi area yang semua unitnya sudah Load. Satu trip berikutnya langsung menurunkan tekanan.                                             | Tidak. Cadangan per area tidak dihitung.                               |
| Q3  | Apa yang rusak, sudah berapa hari, siapa PIC?                              | Umur breakdown menentukan eskalasi ke vendor atau pengadaan suku cadang.                                                                                                        | Tidak di dashboard. Hanya jumlah "3"; daftar ada di halaman Watchlist. |
| Q4  | Unit mana yang memburuk sebelum rusak?                                     | Kenaikan Element Outlet, Output CX dan PDP adalah tanda awal masalah cooler, oli, katup termostatik, atau beban dryer. Ini yang mencegah breakdown berikutnya.                  | Tidak. Temuan hanya angka; chip unit tetap hijau.                      |
| Q5  | Apakah data hari ini lengkap dan segar?                                    | Keputusan dari data yang belum masuk sama dengan menebak.                                                                                                                       | Ya (8/10 area), tetapi nama area yang belum diinspeksi tidak disebut.  |
| Q6  | Bulanan: availability naik atau turun? Unit mana yang paling sering rusak? | Bahan laporan ke Maintenance Head dan dasar prioritas overhaul.                                                                                                                 | Tidak. Belum ada grafik availability dan breakdown historis.           |

## 3. Yang sudah baik dan harus dipertahankan

- **Tanggal as-of dan Unknown.** Status hanya dari inspeksi terkirim pada tanggal terpilih; bacaan lama diberi label "Bacaan terakhir 8 Des 2026 (bukan 9 Des 2026)" (CAS-DS-003).
- **Integritas grafik.** `LineChart` memutus garis pada data kosong, menandai titik estimasi berongga, menampilkan cakupan `32/38 unit`, dan membawa tabel `sr-only` serta slider keyboard (`packages/ui/src/line-chart.tsx`).
- **Running hours dihitung benar.** Laju per hari dari selisih hour meter, estimasi interval multi-hari, dan delta negatif tanpa meter event diberi peringatan, tidak di-clamp (CAS-TR-001, CAS-CX-003).
- **PV dibandingkan dengan minimumnya sendiri** dan tidak dirata-rata lintas area (asumsi A-11).
- **Export XLSX** tersedia di setiap grafik.
- **Tampilan 375 px** tidak overflow horizontal (diukur: `scrollWidth` tidak melebihi lebar layar).

## 4. Temuan

Prioritas: **Tinggi** = manajer bisa mengambil keputusan salah. **Sedang** = informasi penting tidak ada atau sulit ditemukan. **Rendah** = kerapian dan konsistensi.

### F-01 · Tinggi · Availability mencampur "tidak tersedia" dengan "belum diinspeksi"

- **Bukti:** KPI 71,05% = 27/38. Sisanya 3 Unload, 2 Breakdown, dan **6 Unknown** (Jetty 4, Raw Silo Talavera 2) karena area itu belum mengirim inspeksi. Kartu Jetty menampilkan angka besar **0%** (`apps/compressed-air/app/dashboard-view.tsx:120-125`).
- **Dampak:** Manajer membaca "29% kompresor plant tidak bisa dipakai" dan "Jetty mati total", padahal itu soal kelengkapan data.
- **Rekomendasi:** Rumus PRD (§9.2) tetap dipakai sebagai angka resmi, tetapi selalu ditampilkan bersama **distribusi status** (Load / Standby / Unload / Breakdown / Unknown) dalam satu `distribution-bar`. Area tanpa inspeksi tidak menampilkan "0%" besar, melainkan "Belum diinspeksi · 0/4 terkonfirmasi" dengan warna netral.

### F-02 · Tinggi · Definisi Unload perlu ditinjau engineering

- **Bukti:** PRD §9.2 menghitung Unload sebagai tidak tersedia.
- **Pandangan teknis:** Pada kompresor screw dengan kontrol load/unload, status Unload berarti motor tetap berputar dan katup isap tertutup. Unit siap kembali Load seketika tanpa start motor, jadi secara kapasitas ia adalah cadangan panas (hot standby). Unload yang tinggi memang masalah, tetapi masalah **energi** (motor tetap menarik daya tanpa menghasilkan udara), bukan masalah ketersediaan.
- **Ilustrasi dev seed:** jika Unload dihitung tersedia, availability menjadi 30/38 = 78,9%, bukan 71,05%. RMK2 Process punya 2 Unload + 2 Standby, artinya cadangan 4 unit, padahal kartu menampilkan 75%.
- **Rekomendasi:** Ini keputusan pemilik, bukan perubahan kode diam-diam. Ajukan ke Utilities responsible engineer (tabel sign-off PRD). Apa pun keputusannya, distribusi status dari F-01 membuat definisi ini tidak lagi menyembunyikan informasi.

### F-03 · Tinggi · Tekanan PV tidak ada di KPI

- **Bukti:** `plantDashboard` sudah mengembalikan `totals.lowPressure` (`packages/compressed-air-core/src/dashboard.ts:264`), tetapi `dashboard-view.tsx` tidak merendernya. FMD2 Process 6,0 bar (margin −0,5 bar) baru muncul di kartu ke-6.
- **Dampak:** Indikator hasil suplai yang paling penting tidak ada di baris atas.
- **Rekomendasi:** KPI "PV di bawah minimum: 1 dari 10 area" yang tertaut ke area tersebut, plus heatmap margin PV (G6).

### F-04 · Tinggi · LOW dari bacaan lama tampil sama dengan LOW terkini

- **Bukti:** Jetty Proses menampilkan badge oranye **LOW** dan angka besar 6,2 bar dari bacaan 8 Des, padahal tanggal terpilih 9 Des. `PressureSummary` merender badge setiap kali `r.low !== null` tanpa memeriksa `r.current` (`apps/compressed-air/app/cas-ui.tsx:97-101`).
- **Aturan yang dilanggar:** PRD §11, "Missing or stale readings must not be presented as current confirmed abnormalities", dan CAS-WL-004.
- **Rekomendasi:** Untuk bacaan lama, badge netral "Terakhir LOW · 8 Des" dan angka tekanan dengan bobot muted. Angka KPI `lowPressure` sudah benar karena hanya menghitung bacaan terkini.

### F-05 · Tinggi · Watchlist konsolidasi tidak ada di dashboard, dan angkanya dobel

- **Bukti:** Dashboard hanya menampilkan angka "10 = 4 item terbuka · 6 temuan inspeksi". Di halaman Watchlist, 3 dari 6 temuan berstatus "Sudah dipantau" (D37-PV1, D31-CX2 Output CX, D35-AY1 PDP), jadi masalah yang berbeda sebenarnya 7. Breakdown tertua (D33-AY04, 12 hari) tidak terlihat dari dashboard.
- **Aturan:** CAS-WL-004 meminta dashboard menampilkan breakdown aktif dengan umur hari, temuan abnormal, PV rendah, condensate abnormal dan item manual.
- **Rekomendasi:** Panel "Perlu tindakan" di dashboard (G4) dan KPI yang menghitung masalah unik (unit + parameter), bukan jumlah dua sumber.

### F-06 · Sedang · Unit dengan temuan abnormal tetap tampil hijau

- **Bukti:** Chip `D31-CX2 Load` hijau di kartu RMK1. Pada tanggal yang sama unit itu punya Output CX 103,2 °C (batas 100) dan Element Outlet 110 °C (batas 105). Hal serupa terjadi pada D35-CX5 (condensate abnormal).
- **Rekomendasi:** Chip memuat status operasi **dan** penanda temuan dalam teks, misalnya "Load · 2 temuan", dengan nada oranye pada bagian temuan. Status tetap ditulis sebagai teks, tidak hanya warna (CAS-NF-004).

### F-07 · Sedang · Tidak ada tren availability

- **Bukti:** Metrik trend hanya running hours, Output CX, outlet dryer, PDP dan tekanan PV (`packages/contracts/src/compressed-air-analytics.ts:143-149`).
- **Dampak:** Availability adalah KPI bulanan utama untuk laporan ke Maintenance Head, tetapi hanya bisa dilihat satu tanggal per kali.
- **Rekomendasi:** Endpoint baru yang menghitung distribusi status per hari dari sesi terkirim dan breakdown as-of (logika yang sama dengan `plantDashboard`). Grafik G5.

### F-08 · Sedang · Garis batas suhu dan PDP tidak digambar

- **Bukti:** Garis referensi hanya dibuat untuk vessel (`packages/compressed-air-core/src/trends.ts:270`). Pada grafik "Bandingkan semua unit" Suhu Output CX RMK1, D31-CX2 di 103,2 °C tidak punya garis 100 °C sebagai pembanding.
- **Rekomendasi:** Gambar threshold yang disetujui sebagai garis bertangga, sama seperti minimum PV. Tanpa threshold yang disetujui, tidak ada garis (CAS-WL-003).

### F-09 · Sedang · Element Outlet tidak bisa ditrendkan

- **Bukti:** Element Outlet diinput (CAS-CX-002), punya threshold `element_outlet_c_max`, dan menghasilkan temuan, tetapi tidak ada di daftar metrik trend.
- **Pandangan teknis:** Untuk kompresor screw injeksi oli, suhu keluar elemen (airend) adalah indikator utama kondisi termal: kotornya oil cooler, katup termostatik, level dan umur oli. Output CX lebih menggambarkan kinerja aftercooler dan beban uap air ke dryer. Keduanya perlu, dan PRD sudah melarang saling menggantikan (CAS-TR-002).
- **Rekomendasi:** Tambah metrik `element_outlet_c`. Ini menambah cakupan PRD §10.1 (lima keluarga metrik), jadi perlu persetujuan pemilik.

### F-10 · Sedang · Grafik bawaan bernilai rendah untuk keputusan harian

- **Bukti:** Panel Trend dibuka dengan "Running hours · Rata-rata semua area" (16,31 j/hari).
- **Dampak:** Rata-rata running hours plant tidak menunjukkan unit mana yang terlalu berat bebannya atau area mana yang bermasalah.
- **Rekomendasi:** Running hours lebih berguna **per unit** (pemerataan beban, rotasi lead/lag, perencanaan PM). Pindahkan ke G9 dan halaman area. Panel trend bebas tetap ada di bawah sebagai alat analisis.

### F-11 · Sedang · Tekanan PV hanya bisa dilihat satu area per kali

- **Bukti:** Metrik Tekanan PV memaksa memilih satu area (cakupan plant dinonaktifkan sesuai A-11).
- **Rekomendasi:** Tampilkan **margin** (tekanan aktual dikurangi minimum vessel itu sendiri) untuk 10 area sekaligus. Margin menghormati A-11 karena setiap vessel tetap dibandingkan dengan minimumnya sendiri, tetapi semua area bisa berbagi sumbu dengan garis nol sebagai batas. Grafik G6.

### F-12 · Sedang · Perbandingan semua unit menjadi spaghetti

- **Bukti:** 8 garis abu-abu tipis pada Suhu Output CX RMK1; unit yang melewati batas tidak menonjol kecuali dipilih manual dari legend.
- **Rekomendasi:** Untuk dashboard, ganti dengan peringkat "jarak ke batas" per unit (G7). Grafik garis dipakai setelah unit dipilih.

### F-13 · Sedang · Urutan layout tidak mendahulukan masalah

- **Bukti:** 10 kartu area berstruktur identik dengan urutan tetap, lalu panel trend. Di 375 px halaman setinggi 4.779 px dan panel trend mulai di 3.777 px (sekitar 4,6 layar ke bawah). Masalah pertama (FMD2 LOW) ada di kartu ke-6.
- **Rekomendasi:** Urutan exception-first (bagian 6.2) dan matriks area yang diurutkan berdasarkan tingkat masalah.

### F-14 · Rendah · Pola dashboard host belum dipakai

- **Bukti:** Host sudah punya `hero-chart-card` dengan `chart-panel` + `kpi-rail`, `metric-block`, `trend-row`, `distribution-bar`, dan `dashboard-rail` dengan `priority-widget` (`packages/ui/src/dashboard.css`, dipakai Bag Filter). Dashboard CAS memakai `stats` biasa dan grid kartu.
- **Rekomendasi:** Pakai ulang komponen tersebut (PRD CAS-UX-001: host design system sebagai satu-satunya acuan).

### F-15 · Rendah · KPI tanpa pembanding dan presisi berlebih

- **Bukti:** "71,05%" dan "66,67%" tanpa perbandingan ke kemarin. Dengan 38 unit, satu unit = 2,6 poin, jadi dua desimal memberi kesan presisi palsu. Tekanan diformat sampai 3 desimal.
- **Rekomendasi:** Availability bulat + pecahan ("71% · 27/38"), `trend-row` "vs kemarin", tekanan 1 desimal sesuai data inspeksi, suhu 1 desimal.

## 5. Grafik yang perlu ditampilkan

Urutan di tabel adalah urutan prioritas. "Data ada" berarti sumbernya sudah tersimpan di tabel CAS; sebagian tetap butuh endpoint baru.

| ID  | Grafik                                  | Pertanyaan           | Bentuk                                                                                                                        | Data ada?                                                  | Acuan PRD              | Letak          |
| --- | --------------------------------------- | -------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------- | -------------- |
| G1  | KPI rail                                | Q1-Q5                | 5 `metric-block`: Availability, PV di bawah minimum, Breakdown aktif + umur tertua, Masalah terbuka, Cakupan inspeksi         | Ya, API `plantDashboard`                                   | CAS-DS-001             | Layar 1        |
| G2  | Distribusi status kompresor             | Q2                   | `distribution-bar` 38 unit: Load, Standby, Unload, Breakdown, Unknown, dengan angka di legend                                 | Ya                                                         | CAS-DS-001/002         | Layar 1        |
| G3  | Matriks area hari ini                   | Q1, Q2               | Tabel 10 baris, diurutkan dari yang paling bermasalah                                                                         | Ya, kecuali kolom cadangan (dihitung dari status yang ada) | CAS-DS-002, CAS-PV-003 | Layar 1        |
| G4  | Perlu tindakan                          | Q3, Q4               | Daftar (bukan grafik) di `dashboard-rail`                                                                                     | Ya, data halaman Watchlist                                 | CAS-WL-004             | Layar 1 (rail) |
| G5  | Tren availability 30/90 hari            | Q6                   | Kolom bertumpuk status per hari (plant) atau garis % per area terpilih                                                        | Data ada, endpoint baru                                    | Turunan CAS-DS-001     | Layar 2        |
| G6  | Heatmap margin PV                       | Q1, Q6               | 10 baris area × 30 hari, sel = margin bar; oranye di bawah nol, abu-abu bila tidak ada data                                   | Data ada, endpoint baru atau 10 panggilan trend            | CAS-PV-004, A-11       | Layar 2        |
| G7  | Jarak ke batas                          | Q4                   | Batang horizontal per unit, diurutkan: nilai terakhir dibanding threshold Output CX, Element Outlet, outlet AY, PDP           | Ya (bacaan terakhir + `limitsAt`)                          | CAS-WL-004, CAS-WL-003 | Layar 2        |
| G8  | Breakdown per bulan dan unit bermasalah | Q6                   | Kolom per bulan (jumlah event dan hari breakdown, CX vs AY) + tabel 90 hari: unit, jumlah event, total hari, rata-rata durasi | Ya, tabel breakdown                                        | Turunan CAS-BD-006     | Layar 3        |
| G9  | Running hours per unit                  | Pemerataan beban, PM | Batang horizontal j/hari rata-rata periode per unit, dikelompokkan per area                                                   | Ya, trend scope `units`                                    | CAS-TR-001             | Layar 3 / area |
| G10 | Panel trend bebas (yang sekarang)       | Analisis             | `LineChart` yang ada + garis threshold (F-08) + Element Outlet (F-09)                                                         | Ya                                                         | CAS-TR-005/007         | Paling bawah   |

### Detail per grafik

**G1 KPI rail.** Setiap blok punya label kecil, angka besar, dan satu baris konteks:

| Blok                   | Angka         | Baris konteks                                         | Tautan                       |
| ---------------------- | ------------- | ----------------------------------------------------- | ---------------------------- |
| Availability kompresor | `71%`         | `27/38 · 6 belum diinspeksi` + `trend-row` vs kemarin | Bagian G2                    |
| PV di bawah minimum    | `1 / 10 area` | Nama area: "FMD2 Process −0,5 bar"                    | Detail area                  |
| Breakdown aktif        | `3`           | "Tertua 12 hari · D33-AY04"                           | Breakdown Records `active`   |
| Masalah terbuka        | `7`           | "3 belum dicatat ke Watchlist"                        | Watchlist                    |
| Inspeksi terkirim      | `8 / 10`      | "Belum: Jetty, Raw Silo Talavera"                     | Daily Inspection tanggal itu |

**G2 Distribusi status.** Satu batang untuk 38 unit. Ini menjelaskan kenapa availability tidak 100% tanpa membuka kartu. Pada dev seed: Load 20, Standby 7, Unload 3, Breakdown 2, Unknown 6.

**G3 Matriks area.** Pengganti 10 kartu sebagai ringkasan. Membandingkan 10 area adalah pekerjaan tabel: mata bisa membaca satu kolom dari atas ke bawah.

| Kolom     | Isi                                                                                                         |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| Area      | Label + status inspeksi ("Terkirim 08.34" / "Belum diinspeksi")                                             |
| Kompresor | Batang kapasitas kecil x/y + teks "3 Load"                                                                  |
| Cadangan  | Jumlah Standby (dan Unload, bila F-02 disetujui). **0 diberi nada oranye.**                                 |
| PV        | Tekanan aktual + margin dalam batang kecil yang menyimpang dari garis nol; bacaan lama diberi label tanggal |
| Breakdown | Jumlah CX / AY aktif                                                                                        |
| Temuan    | Jumlah temuan abnormal tanggal itu                                                                          |

Urutan bawaan: PV di bawah minimum dan cadangan 0 paling atas, lalu breakdown, lalu temuan, lalu belum diinspeksi. Baris membuka detail area.

Contoh pola yang harus langsung terlihat (dev seed): **FMD2 Process** punya 3/3 kompresor Load, cadangan 0, dan PV 6,0 bar di bawah minimum. Availability-nya 100%, jadi kartu sekarang terlihat sehat. Secara teknis ini kondisi paling berisiko di plant: semua unit sudah bekerja dan tekanan tetap kurang, artinya kebutuhan melebihi kapasitas atau ada kebocoran atau pressure drop, dan satu trip berikutnya tidak punya pengganti.

**G4 Perlu tindakan.** Satu daftar, diurutkan:

1. PV di bawah minimum (bacaan terkini saja)
2. Breakdown aktif, diurutkan umur hari, dengan alasan dan PIC
3. Temuan abnormal: nilai dibanding batas, misalnya "Element Outlet 110 °C · batas 105 °C"
4. Area belum diinspeksi

Setiap baris membuka aset, event, atau item Watchlist. Temuan yang sudah dipantau digabung dengan itemnya, tidak muncul dua kali. Tombol "Catat ke Watchlist" tetap mengikuti izin role.

**G5 Tren availability.** Kolom bertumpuk per hari memakai lima status yang sama dengan G2, jadi hari dengan banyak Unknown (inspeksi tidak lengkap) terbedakan dari hari dengan banyak Breakdown. Pilihan area mengubah cakupan. Tidak ada garis target sampai pemilik menetapkan target yang disetujui.

**G6 Heatmap margin PV.** Untuk 10 vessel × 30 hari, heatmap lebih padat dan lebih mudah dibaca daripada 10 grafik garis. Area yang kronis rendah terlihat sebagai baris oranye; hari tanpa inspeksi terlihat sebagai sel abu-abu. Sel bisa dipilih dengan keyboard dan punya tabel `sr-only`, mengikuti pola `LineChart`. Minimum D32/D36 (8,5 bar) dan area lain (6,5 bar) tetap terpisah karena yang diplot adalah margin terhadap minimum masing-masing.

**G7 Jarak ke batas.** Batang per unit = nilai terakhir dibanding threshold yang disetujui (misalnya persen terhadap batas atau selisih °C), diurutkan dari yang paling dekat atau sudah lewat. Ini menjawab "unit mana yang memburuk" lebih cepat daripada membaca 38 garis. Unit tanpa threshold disetujui tidak ditampilkan di sini (CAS-WL-003).

**G8 Breakdown.** Dengan inspeksi harian, MTBF berbasis jam operasi tidak bisa dihitung dengan jujur. Yang bisa dan cukup untuk keputusan: jumlah event, total hari breakdown, dan rata-rata durasi event yang sudah Solved (pendekatan MTTR dalam hari). Tabel "unit bermasalah" 90 hari adalah dasar usulan overhaul atau penggantian.

**G9 Running hours per unit.** Unit dalam satu area dengan j/hari yang jauh berbeda menandakan rotasi lead/lag tidak berjalan. Ini juga dasar perencanaan servis berbasis jam. Utilisasi meter tetap diberi catatan bahwa itu bukan loading rate (sudah ada di UI sekarang).

### Yang sengaja tidak diusulkan

Energi (kWh, specific power), flow per kompresor, jam load/unload, dan tingkat kebocoran tidak diusulkan karena datanya tidak ada dan PRD §2 menempatkannya di luar cakupan (butuh integrasi TIS/ABB). Menampilkan perkiraan untuk metrik itu sama dengan mengarang angka.

## 6. Rancangan UI/UX

### 6.1 Design Read

Membaca ini sebagai: dashboard operasi harian untuk Utility area manager dan engineer kompresor, dalam bahasa visual host TQ-CMMS (`docs/design/UI-REFRESH.md`: tenang, data-first, lime untuk data aktif, oranye untuk kontras dan peringatan, abu-abu untuk yang tidak aktif), dial **ENERGY 1 / RHYTHM 2 / MOTION 1**.

| Keputusan        | Alasan satu baris                                                                                                           |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| ENERGY 1         | Layar kerja yang dibuka setiap pagi; yang harus menonjol adalah masalah, bukan dekorasi.                                    |
| RHYTHM 2         | Ikuti grid host (hero, baris dua kartu, baris tiga kartu) dengan satu jeda: matriks area melebar penuh karena isinya tabel. |
| MOTION 1         | Tidak ada animasi baru; ikuti gerak bawaan host dan `prefers-reduced-motion`.                                               |
| Satu titik fokus | Panel "Perlu tindakan". Kalau kosong, panel menyatakan "Tidak ada masalah terbuka pada 9 Des 2026".                         |
| Satu aksen       | Oranye hanya untuk kondisi di bawah minimum, breakdown, atau melewati batas. Lime untuk data aktif dan bacaan terkini.      |
| Motif identitas  | Garis nol "batas" yang sama di semua grafik (margin PV, jarak ke batas): kiri atau bawah nol = masalah.                     |

### 6.2 Susunan desktop (1280 px ke atas)

```text
+-------------------------------------------------------------+------------------------+
| Tanggal (WIB) [09/12/2026]   Data: 8/10 area · terakhir 08.58 |                        |
+-------------------------------------------------------------+  PERLU TINDAKAN (G4)   |
| HERO: chart-panel                          | kpi-rail (G1)  |  priority-widget       |
|  Distribusi status 38 unit (G2)            | Availability   |  1. FMD2 PV 6,0 bar    |
|  Matriks area (G3), 10 baris, urut masalah | PV < minimum   |  2. D33-AY04 12 hari   |
|                                            | Breakdown      |  3. D31-CX2 110 °C     |
|                                            | Masalah        |  ... (scroll di dalam) |
|                                            | Inspeksi       |                        |
+--------------------------------------------+----------------+                        |
| Tren availability (G5)      | Heatmap margin PV (G6)          |                        |
+-----------------------------+---------------------------------+                        |
| Jarak ke batas (G7) | Breakdown per bulan (G8) | RH per unit (G9) |                  |
+-------------------------------------------------------------+------------------------+
| Analisis trend (G10, panel yang sekarang)                                             |
+---------------------------------------------------------------------------------------+
```

Pada 1024 s.d. 1279 px, rail "Perlu tindakan" pindah ke bawah hero (sesuai aturan host: rail kanan baru muncul dari 1280 px).

### 6.3 Susunan ponsel (di bawah 640 px)

1. Tanggal dan status data dalam satu baris.
2. KPI sebagai chip yang bisa digeser (aturan host di bawah 640 px).
3. **Perlu tindakan**, 5 baris teratas + "Lihat semua (7)".
4. Matriks area sebagai daftar ringkas: satu area dua baris ("FMD2 Process · 3/3 · cadangan 0" / "PV 6,0 bar · −0,5").
5. Grafik G5, G6, lalu sisanya.

Target: masalah pertama terlihat di layar pertama. Sekarang masalah pertama ada di kartu ke-6.

### 6.4 Aturan visual

- **Warna status.** Load dan Standby memakai nada sukses yang sudah ada; Breakdown, LOW dan melewati batas memakai oranye; Unload dan Unknown netral. Status selalu ditulis sebagai teks (CAS-NF-004).
- **Data lama.** Bacaan dari tanggal lain ditampilkan muted dengan tanggalnya; tidak pernah memakai badge oranye penuh (F-04).
- **Presisi.** Availability bulat + pecahan, tekanan 1 desimal, suhu 1 desimal, umur breakdown dalam hari.
- **Pembanding.** Setiap KPI punya satu baris konteks: pecahan, vs kemarin, atau nama yang terdampak.
- **Hatch.** Hanya untuk isian aktif lime atau oranye sesuai aturan host; tidak dipakai untuk Unknown atau sel tanpa data.

### 6.5 State per kartu

Setiap kartu memuat sendiri dan gagal sendiri, supaya satu endpoint lambat tidak mengosongkan seluruh dashboard:

| State   | Tampilan                                                                                                   |
| ------- | ---------------------------------------------------------------------------------------------------------- |
| Loading | Placeholder abu-abu dengan bentuk yang sama (aturan host 6)                                                |
| Kosong  | Kalimat spesifik, misalnya "Belum ada inspeksi terkirim pada rentang ini" atau "Tidak ada masalah terbuka" |
| Error   | Pesan server + tombol "Coba lagi" (pola `ErrorNotice` yang sudah ada)                                      |

### 6.6 Komponen yang dipakai ulang

| Kebutuhan         | Komponen host                                                |
| ----------------- | ------------------------------------------------------------ |
| Hero + KPI        | `hero-chart-card`, `chart-panel`, `kpi-rail`, `metric-block` |
| Delta vs kemarin  | `trend-row`                                                  |
| Distribusi status | `distribution-bar`, `distribution-legend`                    |
| Panel kanan       | `dashboard-rail`, `priority-widget`                          |
| Grafik garis      | `LineChart` (tambah garis threshold)                         |
| Status unit       | `StateBadge`                                                 |

Yang belum ada di host dan perlu dibuat lewat `packages/ui`: heatmap margin (G6) dan batang "jarak ke batas" (G7). Keduanya harus membawa tabel `sr-only` dan navigasi keyboard seperti `LineChart`.

## 7. Keputusan yang perlu disetujui

| #   | Keputusan                                                                                               | Pemilik                         | Terkait        |
| --- | ------------------------------------------------------------------------------------------------------- | ------------------------------- | -------------- |
| D1  | Apakah Unload dihitung tersedia (cadangan panas)?                                                       | Utilities responsible engineer  | F-01, F-02     |
| D2  | Tambah metrik trend Element Outlet ke PRD §10.1                                                         | Product owner                   | F-09           |
| D3  | Tren availability dan statistik breakdown sebagai requirement baru                                      | Product owner, Maintenance Head | F-07, G8       |
| D4  | Nilai threshold suhu dan PDP yang disetujui untuk produksi (nilai di dev seed hanya untuk pengembangan) | Utilities responsible engineer  | F-08, G7, A-10 |
| D5  | Target availability, bila ingin ada garis target di G5                                                  | Maintenance Head                | G5             |

## 8. Urutan pengerjaan yang disarankan

| Tahap | Isi                                                                                                                   | Butuh API baru?                               |
| ----- | --------------------------------------------------------------------------------------------------------------------- | --------------------------------------------- |
| 1     | F-04 (LOW basi), F-03 (KPI PV), F-06 (penanda temuan di chip), F-15 (presisi), F-01 (distribusi + "Belum diinspeksi") | Tidak; data sudah ada di `plantDashboard`     |
| 2     | G4 Perlu tindakan dan KPI masalah unik (F-05), layout exception-first (F-13, F-14)                                    | Ringan: gabungkan data Watchlist ke dashboard |
| 3     | G7 jarak ke batas, garis threshold di `LineChart` (F-08), G6 heatmap margin PV                                        | Ya                                            |
| 4     | G5 tren availability, G8 breakdown                                                                                    | Ya, setelah D3                                |
| 5     | Element Outlet (F-09), definisi Unload (F-02)                                                                         | Setelah D1 dan D2                             |
