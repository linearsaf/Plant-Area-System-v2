# Operasional PostgreSQL

Kandidat PostgreSQL menjalankan Auth, Portal, Bag Filter, Consumable Room R22, Drawing Control, Compressed Air Supply, dan renderer melalui Docker Compose. PostgreSQL 18.7 menyimpan lima database pada volume `postgres-data`. Layanan `postgres`, `backup`, dan `restore` memakai satu image yang dikunci ke digest registry di `compose.yaml`. Setiap aplikasi memakai role sendiri. Job `migrate` memakai `plant_migrate`, dan job `backup` memakai `plant_backup` dengan akses baca. PostgreSQL berada pada jaringan privat. Di VPS, gateway hanya memakai binding loopback dari `infra/deploy/compose.vps.yaml`.

## Instalasi dan migrasi skema

Buat tiga rahasia independen untuk `POSTGRES_PASSWORD`, `PLANT_POSTGRES_MIGRATION_PASSWORD`, dan `PLANT_POSTGRES_BACKUP_PASSWORD`. Siapkan lima password role aplikasi, termasuk `COMPRESSED_AIR_DB_PASSWORD`. Untuk DSN yang dibuat Compose, gunakan nilai password berupa hex acak. Simpan `AUTH_SECRET` dan `SERVICE_TOKEN` yang berlaku untuk lingkungan tersebut di file env privat.

- Instalasi kosong menjalankan `db:migrate` untuk skema dan seed referensi, lalu job `bootstrap` untuk admin pertama. Runtime menunggu job migrasi berhasil.
- Transfer dari MySQL memulai layanan `postgres` saja. Terapkan `db:postgres:baseline` dengan URL migrator, jalankan `db:postgres:transfer`, lalu cocokkan fingerprint, sekuens, dan file sebelum memulai runtime. Job transfer menjalankan ANALYZE setelah commit dan sebelum melaporkan hasil. `db:postgres:baseline` membuat skema dengan tabel aplikasi kosong. Transfer meng-commit lima database satu per satu. Jika job gagal pada tahap `commit:`, database yang sudah di-commit berisi data dan menolak transfer ulang. Gunakan project transfer baru dengan volume PostgreSQL kosong. Arahkan baseline dan transfer ke project target itu.
- Jika preflight memastikan MySQL masih memakai rilis sebelum CAS dan `plant_compressed_air` belum ada, jalankan `db:postgres:transfer --initialize-cas`. Akun snapshot baca-saja perlu hak `SHOW DATABASES` global untuk membuktikan database itu absen. Opsi menolak sumber yang sudah punya database CAS dan snapshot Auth yang sudah merekam CAS aktif atau data migration `compressed-air-v1`. Opsi menyiapkan master CAS, katalog Auth, dan akses bootstrap seperti rilis CAS awal. Hasil melaporkan `casSource=initialized`. Saat sumber punya data CAS, pakai transfer standar dan periksa `casSource=transferred`.
- Pemulihan PostgreSQL menggunakan paket backup utuh pada instance baru. Role dibuat oleh init Compose. Jalankan job `restore` sebelum job `migrate`. Katalog dalam backup dipakai saat aplikasi mulai.

## Readiness

Periksa `dc ps -a` dan pastikan `migrate` keluar dengan kode 0. PostgreSQL, Auth, Portal, Bag Filter, Consumable Room R22, Drawing Control, Compressed Air Supply, dan renderer harus sehat. Cek juga respons HTTPS `/gateway-health` (204), `/auth/login` (200), serta login dan akses aplikasi dengan akun verifikasi.

## Backup PostgreSQL

Job `backup` membuat paket saat mulai dan pada pukul 01.00 WIB. Untuk membuat satu paket tambahan dari stack yang sudah berjalan, gunakan:

```bash
dc run --rm --no-deps -e RUN_ONCE=true backup
```

Paket siap salin bernama `backups/plant-pg-YYYYMMDDTHHMMSSZ.tar`. Arsip format 2 memuat lima dump custom PostgreSQL, manifest driver Drawing, dan `SHA256SUMS`. Paket format 1 dari rehearsal empat database dapat dipulihkan dengan kandidat `2890f82ce4f4` dalam project terpisah. Driver `fs` menyertakan `drawings-files.tar.gz` dalam paket yang sama. Driver `s3` memakai salinan offsite objek yang sesuai titik backup. Checkpoint cutover memerlukan penghentian penulis aplikasi dan job yang mengubah file sampai snapshot database dan salinan storage selesai. `pg_dump` mengambil snapshot per database. [Dokumentasi SQL dump PostgreSQL](https://www.postgresql.org/docs/18/backup-dump.html)

Catat waktu, ukuran, dan SHA-256 paket yang dipublikasikan. Arsip memuat data produksi dan hash akun. Gunakan penyimpanan privat, enkripsi offsite, dan retensi yang berlaku. Role dan rahasianya berasal dari konfigurasi terlindungi saat memulihkan cluster.

## Restore drill pada project terpisah

Gunakan checkout dan file env khusus drill, arsip milik organisasi yang sudah diverifikasi, serta project Compose baru dengan volume PostgreSQL dan Drawing kosong. Contoh ini dijalankan dari checkout drill. Hanya layanan PostgreSQL yang dimulai sampai restore dan verifikasi selesai. Isi `ARCHIVE` dengan nama file paket di direktori `backups/` pada checkout drill.

```bash
restore_dc=(docker compose --env-file .deploy/restore.env -p tq-cmms-pg-restore-check -f compose.yaml)
"${restore_dc[@]}" up -d --wait postgres
"${restore_dc[@]}" --profile restore run --rm --no-deps restore "$ARCHIVE"
"${restore_dc[@]}" --profile ops run --rm --no-deps drawings-ops drawings:reconcile --hash
```

Untuk `s3`, arahkan rekonsiliasi ke salinan objek drill menggunakan kredensial baca-saja dan tambahkan override S3 agar layanan rekonsiliasi dapat mengaksesnya. Gunakan volume PostgreSQL dan volume Drawing yang dibuat untuk project drill.

Job restore memeriksa anggota paket, checksum, dan bahwa target kosong sebelum memuat dump. Satu transaksi berlaku per database. Jika pemulihan gagal setelah sebagian database selesai, ulangi dengan target drill baru. Sebelum membuka layanan, bandingkan fingerprint tabel, jurnal migrasi, kelanjutan nomor dan identity, saldo R22 terhadap ledger, serta checksum file dan thumbnail. Ukur durasi dari inisialisasi sampai readiness dan login. Penggunaan backup untuk pemulihan produksi memerlukan persetujuan pemilik dan rekonsiliasi akun, sesi, serta transaksi sejak titik backup.

## Backup database saja pada deployment `fs` dengan replika Drawing terpisah

Jika file Drawing di deployment `fs` sudah direplikasi terpisah, misalnya ke Cloudflare R2 dan OneDrive, paket backup tidak perlu memuat `drawings-files.tar.gz`. Isi `BACKUP_DRAWINGS_STORAGE_DRIVER=s3` di `.env`. Nilai ini hanya dibaca job `backup` dan `restore`. Aplikasi `drawings` dan `drawings-ops` tetap memakai `DRAWINGS_STORAGE_DRIVER=fs`. Bila variabel kosong atau tidak ada, kedua job mengikuti `DRAWINGS_STORAGE_DRIVER`.

- Paket berisi lima dump dengan manifest `storage=s3`. `postgres-backup.py verify` menerima paket ini tanpa arsip Drawing. Health check membaca environment container `backup` dan tidak lagi menuntut arsip Drawing di paket. Bukti replika dicatat bersama rekonsiliasi file.
- Pilih salinan replika yang dibuat sesudah paket database. File untuk baris yang ditulis setelah replika terakhir tidak ada di salinan itu, dan rekonsiliasi akan melaporkannya sebagai `missing`.
- Restore memakai nilai yang sama. Job `restore` menolak paket yang manifest-nya berbeda dari driver yang ia terima.

Alur restore pada project terpisah, memakai `restore_dc` dari bagian sebelumnya:

1. Mulai `postgres` saja, lalu jalankan job `restore` untuk paket `storage=s3`. Kelima database dipulihkan, dan volume `drawings-files` tidak disentuh.
2. Salin replika Drawing dari R2 atau OneDrive ke volume `drawings-files` project itu yang masih kosong. Pertahankan struktur `files/<tahun>/<id>.<ext>` serta thumbnail, dan beri pemilik `1000:1000`. Gunakan alat salin dan kredensial baca-saja yang dipakai mirror.
3. Jalankan `drawings-ops drawings:reconcile --hash`. `missing`, `sizeMismatch`, dan `hashMismatch` harus kosong sebelum layanan dibuka.

```bash
"${restore_dc[@]}" up -d --wait postgres
"${restore_dc[@]}" --profile restore run --rm --no-deps restore "$ARCHIVE"
# salin replika Drawing ke volume drawings-files project restore
"${restore_dc[@]}" --profile ops run --rm --no-deps drawings-ops drawings:reconcile --hash
```

## Persiapan manual di VPS sebelum rehearsal

Pemeriksaan baca-saja pada 10 Desember 2026 mengonfirmasi bahwa `tq-cmms-offsite.timer` memanggil `.deploy/offsite-run.py` melalui `flock`. Runner aktif mencari `plant-*.sql.gz`, menjalankan `gzip -t`, dan memakai konfigurasi serta perintah backup MySQL. `.deploy/monitor.py` dan salinan `.deploy/health-monitoring/health-check.sh` juga memeriksa artefak dan layanan MySQL. Retensi remote memakai nama folder batch sehingga ekstensi paket database bisa berubah tanpa perubahan format folder.

Dua perintah di kandidat dapat dipakai oleh runner PostgreSQL:

```bash
python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py select /path/to/backups
python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py verify /path/to/backups/plant-pg-YYYYMMDDTHHMMSSZ.tar
```

`select` mengeluarkan JSON dengan `file`, `path`, dan `ageHours` untuk paket yang dipublikasikan paling baru menurut waktu modifikasi, dengan batas 26 jam. `verify` memeriksa format, anggota TAR, lima dump, manifest, dan checksum setiap anggota tanpa mengekstrak file. Jalankan `verify` sebelum mengenkripsi setiap paket baru. Bukti readback harus mengaitkan nama `.tar.age` dengan path remote yang sama, status `MATCH`, SHA-256 unggahan dan hasil unduh yang cocok, serta ukuran unduhan yang cocok. Salinan health check PostgreSQL memakai bukti tersebut untuk menghitung usia backup offsite.

Gunakan prompt berikut untuk menyiapkan perubahan di area staging VPS. Berikan file `postgres-backup.py` dari kandidat dan, untuk salinan monitor PostgreSQL, `health-check.sh` beserta `dc.sh` dari kandidat agar keduanya membaca Compose yang sama.

```text
Siapkan patch offsite PostgreSQL tq-cmms berdasarkan laporan preflight 10 Desember 2026. Batasi perubahan pada salinan runner dan monitor di direktori staging privat. Gunakan data sintetis, kunci age sementara, dan tujuan salin lokal untuk uji. Aktivasi runner PostgreSQL mengikuti persetujuan cutover.

1. Di salinan .deploy/offsite-run.py, pilih mode backup dari engine rilis yang ditunjuk. Untuk MySQL gunakan seleksi dan validasi gzip yang sudah berjalan. Untuk PostgreSQL gunakan postgres-backup.py select dan verify. Bandingkan waktu modifikasi antar arsip dari engine yang dipilih. Jaga batas 26 jam dan deduplikasi berdasarkan plaintextSha256. Bila paket PG baru belum mempunyai bukti readback yang cocok, paket harus lulus verify sebelum enkripsi.
2. Catat lima database dan identitas image PostgreSQL aktual dari konfigurasi stack. Catat compose.mysql-pin.yaml hanya untuk rilis MySQL yang memakainya. Dalam mode PostgreSQL, arahkan --manual-authorized-fresh ke dc run --rm --no-deps -e RUN_ONCE=true backup pada stack yang dipilih. Gunakan fixture atau stub untuk menguji cabang manual saat staging.
3. Pertahankan pola folder remote tq-cmms-<stamp>, kontrak batch state, dan status percobaan yang dipakai monitor. Pastikan objects menunjuk plaintext plant-pg-*.tar dan ciphertext plant-pg-*.tar.age. Untuk readback, catat remoteName, remotePath, result, sha256BeforeUpload, sha256ActualDownload, remoteSize, dan downloadBytes. Pisahkan keberhasilan transfer dari verifikasi pemulihan oleh pemilik.
4. Siapkan mode PostgreSQL untuk salinan .deploy/monitor.py dan pasangkan health-check.sh dengan dc.sh versi kandidat. .deploy/offsite-monitor.py harus lulus fixture state PostgreSQL. Uji prune dengan --self-test atau daftar batch sintetis yang memakai format folder yang sama.
5. Uji paket PostgreSQL segar, paket parsial, paket yang melewati 26 jam, checksum berbeda, dan kompatibilitas MySQL. Simulasikan run pertama menghasilkan OFFSITE_TRANSFER_VERIFIED_OWNER_RECOVERY_PENDING dengan readback MATCH. Run kedua pada plaintext yang sama harus menghasilkan ALREADY_COPIED_VERIFIED_READBACK tanpa unggahan ulang. Status backup PostgreSQL memerlukan bukti readback paket PostgreSQL.

Kembalikan path salinan staging, ringkasan patch, dan status tiap tes. Cantumkan blocker jika ada. Batasi keluaran pada nama file, metadata nonrahasia, dan hasil tes.
```

Uji lokal menggunakan paket Compose sintetis dengan driver `fs` dan `s3`. Paket `fs` dienkripsi dengan kunci sementara, disalin dan dibaca ulang secara lokal, didekripsi, lalu dipulihkan pada project PostgreSQL kedua. Pada kandidat empat database, isi database dan contoh file Drawing cocok. Saat rehearsal kandidat lima database, ulangi alur dengan OneDrive dan dekripsi memakai kunci milik pemilik, lalu ukur durasi pemulihan pada target privat.

## Uji staging dengan kandidat yang sama

Pada 10 Desember 2026 pukul 18.01 WIB, operator VPS melaporkan 10 tes lulus pada salinan runner dan monitor di direktori staging privat. Hasil itu mencakup readback lokal, deduplikasi, penolakan arsip rusak atau kedaluwarsa, dan jalur MySQL. Validator sementara di staging memakai `manifest.json`. Paket kandidat empat database pada tes tersebut memakai anggota `manifest` berisi `format=1` dan `storage=fs` atau `storage=s3`, disertai empat `.dump` dan `SHA256SUMS`. Mode `fs` juga memuat `drawings-files.tar.gz`.

Uji ulang salinan runner menggunakan validator dari SHA kandidat dan paket sintetis yang dibuat oleh job Compose `backup`. Catat SHA yang dipakai dalam laporan. Bukti ini diperlukan sebelum menguji readback OneDrive dan dekripsi oleh pemilik pada rehearsal.

```text
Lanjutkan pengujian di salinan staging privat pg-offsite-staging-20261210. Gunakan paket serah terima kandidat dan fixture dari job Compose backup. Ikuti START-HERE.md untuk verifikasi checksum, impor Git bundle, dan checkout SHA kandidat di direktori staging tersendiri.

1. Gunakan postgres-backup.py resmi dari checkout kandidat. Jalankan select pada direktori fixture dan verify pada paket yang dipilih. Cocokkan argumen dan field JSON yang dibaca runner dengan keluaran asli validator. Uji paket fs dan s3. Gunakan paket fs sebagai input sukses runner. Untuk tes usia segar, salin fixture sintetis ke direktori tes baru agar waktu modifikasinya mengikuti waktu salin.
2. Jalankan ulang sepuluh tes staging. Gunakan fixture hasil Compose dengan manifest format=2, storage=fs atau storage=s3, lima dump yang mencakup plant_compressed_air, dan SHA256SUMS. Buat varian rusak dari salinan fixture. Gunakan kontrak format=1 untuk mengulang hasil historis kandidat 2890f82ce4f4. Uji readback 4/4 MATCH dan run kedua ALREADY_COPIED_VERIFIED_READBACK, serta cek jumlah batch tetap satu dengan rclone backend lokal dan kunci age sementara.
3. Uji health-check.sh dan dc.sh dari SHA kandidat hanya pada fixture PostgreSQL. Jalur MySQL diuji dengan konfigurasi dan salinan skrip MySQL yang sesuai rilis sumber. Periksa resolved image dari Compose kandidat. Catat hasil kesiapan mode PostgreSQL untuk monitor privat dan pastikan receipt MySQL saja tidak memenuhi bukti readback PostgreSQL.
4. Laporkan SHA kandidat, hasil verify fs dan s3, checksum arsip yang dipakai, ringkasan sepuluh tes, dan blocker. Batasi pekerjaan pada staging dan keluaran pada metadata nonrahasia. Jalur OneDrive produksi, service aktif, dan konfigurasi live berada di luar cakupan pengujian ini.
```

Pada 10 Desember 2026 pukul 18.20–18.24 WIB, operator VPS mengonfirmasi 10/10 tes lulus pada SHA `c8c812b465aa65505c2509b1735585a20286c0cc`. Kedua fixture Compose lulus validator resmi. Simulasi rclone lokal memberi 4/4 readback `MATCH`, dekripsi cocok dengan sumber, dan satu batch tujuan setelah run ulang. Tes juga membuktikan kompatibilitas MySQL dan alarm PostgreSQL saat buktinya hanya arsip MySQL.

## Konfigurasi Drawing filesystem untuk rehearsal

Gunakan `DRAWINGS_STORAGE_DRIVER=fs` untuk aplikasi dan job backup di project rehearsal. Job `backup` memasukkan lima dump dan `drawings-files.tar.gz` ke satu paket. Health check kandidat memeriksa arsip Drawing di paket itu. Konfigurasi MySQL live memakai override yang meniadakan arsip Drawing lokal dan mengandalkan dua mirror. Untuk konfigurasi PostgreSQL dengan paket filesystem, gunakan model Compose kandidat dan periksa nilai driver yang diterima job `backup`. Bukti mirror dapat dicatat bersama rekonsiliasi file.

Preflight mencatat sekitar 373 MiB file Drawing. Jika setiap paket menyertakan 373 MiB file, komponen Drawing saja memerlukan sekitar 5,1 GiB untuk 14 paket lokal atau 32,8 GiB untuk 90 paket offsite. Angka ini adalah proyeksi dari ukuran sampel. Saat rehearsal, ukur ukuran paket sesudah kompresi dan enkripsi, ruang sementara saat backup, serta durasi kirim dan baca ulang. Gunakan ukuran dan kuota aktual sebelum menyetujui jadwal backup PostgreSQL untuk produksi.

## Checkpoint offsite OneDrive

Mulai uji transport dengan paket sintetis hasil job Compose. Gunakan folder tujuan OneDrive rehearsal yang telah disetujui pemilik, direktori state serta lock privat, dan recipient age yang ditunjuk untuk uji pemulihan. Konfirmasi model Compose dari checkout kandidat. Ketiga layanan PostgreSQL harus menunjukkan digest yang sama. Catat referensi image lengkap di metadata runner.

Verifikasi empat objek hasil pengiriman dan readback. Minta pemilik mendekripsi paket hasil readback di perangkat yang memegang kunci, bandingkan SHA-256 plaintext dengan sumber, lalu restore pada project PostgreSQL terpisah dan jalankan rekonsiliasi Drawing. Catat durasi tiap tahap. Rehearsal data representatif, hasil CI penuh pada SHA rilis, dan persetujuan pemilik menjadi checkpoint cutover berikutnya.
