# Health check, housekeeping, sertifikat

Sumber: `docs/deployment/VPS-TQ-CMMS.md` §11 (renewal, rotasi sertifikat backend), §14 "Monitoring awal", §16.

## Health check

- Snapshot terjadwal: `/var/lib/tq-cmms/health/latest.json` (dari `tq-cmms-health-record.service`, sekali sehari tepat 07:00 WIB). Unit report menulis ringkasan snapshot ke `.deploy/ops-log/health-latest.md`. Unit `tq-cmms-health-notify.service` mengirimnya ke Telegram.
- Alert cepat: unit `tq-cmms-monitor`, `tq-cmms-offsite-monitor`, `tq-cmms-drawings-offsite`, `tq-cmms-offsite-prune` memakai drop-in `50-tq-cmms-alert.conf` → `tq-cmms-alert@<unit>.service` (`notify.py unit`). Pesan dikirim hanya saat status berganti OK↔GAGAL; state di `/var/lib/tq-cmms/alerts/`. Uji: `sudo python3 .agents/skills/tq-cmms-ops/scripts/notify.py --self-test`.
- Snapshot baru: `sudo systemctl start tq-cmms-health-record.service`, lalu baca `latest.json`. Bila unit belum terpasang: `sudo TQ_DOCKER=docker bash .agents/skills/tq-cmms-ops/scripts/health-check.sh`.
- Isi JSON: `status` (OK/WARN/CRIT), `issues`, `warnings`, release/SHA/dirty, layanan (state/health/restart/OOM), disk/inode, memori, umur backup, `offsite` (umur dan status offsite DB, status salinan file Drawing, prune 90 hari), sisa hari sertifikat, kode HTTP backend loopback, binding port yang menyimpang.
- Drawing pada `fs`: jika sidecar backup dikonfigurasi untuk dump SQL saja, health memeriksa hasil replikasi serta umur verifikasi tiap tujuan Cloudflare R2 dan OneDrive. Batas umur 26 jam. Sidecar yang masih membuat arsip lokal diperiksa lewat arsipnya.
- `/gateway-health` 204 saja tidak membuktikan Auth/database sehat. Lihat health container dan `/auth/login` 200.

Ringkasan health untuk pemilik: status, lalu setiap `issues` dengan tindakan yang diusulkan, lalu `warnings`. Sertakan angka dari JSON.

## Disk penuh / housekeeping

Lingkup default hanya resource `tq-cmms`. Host ini dipakai bersama website lain.

### Mode standar (berlingkup project `tq-cmms`, default)

0. Disk yang memuat `/var/lib/docker` ≥ 95% membuat **PostgreSQL** berisiko gagal menulis (WAL/checkpoint). Aktifkan maintenance bila pengosongan berlingkup project tidak bisa segera menurunkannya.
1. Ukur dulu: `df -h / /var/lib/docker`, `sudo docker system df`, `sudo du -sh /opt/tq-cmms/backups /var/lib/docker/volumes/tq-cmms_* 2>/dev/null`, `sudo docker image ls 'plant-*' --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}} {{.Size}}'`.
2. Tentukan set yang dipertahankan: tag aktif (`RELEASE_TAG`), tag rollback (release sebelumnya di ops-log; tetap dipertahankan sampai release aktif diterima pemilik dan satu backup harian sesudahnya sukses), dan image yang dipakai container mana pun (`sudo docker ps -a --format '{{.Image}}'`).
3. Kandidat hapus = image `plant-*` di luar set itu. Dengan mandat housekeeping (gerbang di SKILL.md), hapus dan laporkan daftarnya; tanpa mandat itu, ajukan daftarnya. Perintah: `sudo docker image rm plant-<svc>:<tag> ...` (tanpa `-f`).
4. Backup lokal dirotasi sidecar (14 hari). File backup tidak dihapus manual sebelum salinan offsite-nya terbukti.
5. Estimasi ruang yang benar-benar bebas memakai `sudo docker system df -v`, karena layer dipakai bersama antar-tag. Bila pembersihan project belum cukup dan perlu membersihkan cache build Docker lebih dari 12 jam atau image tak terpakai di host, ajukan atau jalankan **Mode housekeeping deep** di bawah sesuai mandat pemilik.
6. Selesai bila `df` sesudah tercatat di log dan memenuhi sasaran build (≥ 8 GiB kosong), atau laporan menyebut kekurangannya.

### Mode housekeeping deep (mandat eksplisit pemilik)

Hanya dijalankan bila pemilik meminta **`housekeeping deep`** (atau secara eksplisit meminta hapus cache build Docker > 12 jam dan image tak terpakai). Setiap perintah `docker` mutatif tetap melewati persetujuan interaktif.

1. **Pra-cek keamanan:** pastikan tidak ada `docker build`, `dc up`, migrasi, atau `restore` yang sedang berjalan (`ps aux | grep -E 'docker|compose'`, `dc ps -a`).
2. **Baseline sebelum pembersihan:**
   ```bash
   df -h / /var/lib/docker
   sudo docker system df
   sudo docker system df -v
   ```
3. **Inspeksi kandidat (read-only) & cek image rollback:**
   ```bash
   sudo docker images -f dangling=true
   sudo docker ps -a --format '{{.Image}}' | sort -u
   sudo docker image ls --format '{{.Repository}}:{{.Tag}} {{.ID}} {{.CreatedSince}} {{.Size}}'
   ```
   Periksa tag rollback (`$OLD_TAG`) pada `.deploy/HANDOVER-RESULT.md` / entri terakhir `.deploy/ops-log/`. **Peringatkan pemilik secara eksplisit** bila `$OLD_TAG` sedang tidak dipakai container aktif dan akan ikut terhapus oleh `image prune -a`.
4. **Eksekusi bertahap (`until=12h`):**
   - Hapus BuildKit build cache yang lebih tua dari 12 jam:
     ```bash
     sudo docker builder prune --all --filter "until=12h" -f
     ```
   - Hapus image tak terpakai sesuai level mandat:
     - **Deep aman** (pertahankan `$OLD_TAG` rollback & image project lain):
       ```bash
       sudo docker image prune -f
       # lalu hapus tag plant-* lama di luar RELEASE_TAG dan OLD_TAG secara eksplisit:
       sudo docker image rm plant-<svc>:<tag> ...
       ```
     - **Deep penuh** (hapus seluruh image tak terpakai oleh container mana pun yang berumur > 12 jam di host — hanya setelah pemilik menyetujui daftar kandidat & dampak rollback `$OLD_TAG`):
       ```bash
       sudo docker image prune -a --filter "until=12h" -f
       ```
5. **Batas keras:** **DILARANG** menjalankan `docker system prune`, `docker volume prune`, `docker container prune`, `docker network prune`, atau `down -v`. Journal hanya dipangkas bila pemilik menyebutnya secara spesifik (`sudo journalctl --vacuum-time=14d`).
6. **Pasca-cek & catat ops-log:** jalankan `df -h / /var/lib/docker`, `sudo docker system df`, dan `dc ps -a`; laporkan ruang yang terbebaskan dan daftar image yang dihapus.

Log container memakai driver `local` dengan batas 3 × 10 MB (`compose.vps.yaml`), jadi log container jarang menjadi penyebab disk penuh. Periksa juga WAL PostgreSQL (`pg_wal`) serta volume `tq-cmms_postgres-data`, `tq-cmms_drawings-files`, `tq-cmms_drawings-renderer-cache`, dan `tq-cmms_meili-data`.

## Sertifikat

- Publik (Let's Encrypt, Nginx host): renewal oleh timer certbot existing dan hook `/etc/letsencrypt/renewal-hooks/deploy/50-tq-cmms-nginx`. Sisa < 30 hari berarti renewal macet. Periksa `sudo systemctl list-timers | grep -i certbot`, `sudo certbot renew --cert-name tq-cmms.com --dry-run`, dan probe ACME (runbook §10–11). Certificate website lain tidak disentuh.
- Backend self-signed (`infra/certs/tls.crt`, 365 hari, **tidak** diperbarui certbot): rotasi saat maintenance mengikuti runbook §11 paragraf terakhir. Simpan pasangan lama privat, buat pasangan baru, `sudo install` cert ke `/etc/nginx/tq-cmms/backend.crt`, `dc up -d --no-deps --force-recreate nginx`, uji backend `--cacert`, lalu `sudo nginx -t && sudo systemctl reload nginx`. Gagal berarti kembalikan keduanya. Rotasi butuh perintah pemilik. Usulkan rotasi saat sisa < 30 hari.

## Rutin lain yang layak dicek

- `dc logs --since 24h nginx | grep -c ' 5[0-9][0-9] '` sebagai tren 5xx.
- `sudo tail -n 80 /var/log/nginx/tq-cmms.error.log`.
- `/etc/logrotate.d/nginx` existing mencakup log domain ini.
- Working tree VPS bersih (`dirty_files` = 0).

## Pemantauan Soak Test & Pencatatan Log Fallback Rust

Sumber aturan lengkap & kriteria penghapusan kode TS lama: `docs/deployment/RUST-LEGACY-CLEANUP-RUNBOOK.md`.
Semua perintah berikut bersifat **read-only** terhadap layanan & database; hasil audit dicatat di `.deploy/ops-log/YYYY-MM.md` dan tabel pelacak privat `.deploy/ops-log/rust-soak-tracker.md` (`umask 077`, tanpa menyalin payload/token/email/nama file sensitif).

1. **Cek 10 event fallback eksplisit + event sekunder di container Next.js** (ganti `--since 24h` sesuai rentang sejak audit terakhir):
   ```bash
   dc logs --since 24h --no-color drawings compressed-air bag-filter consumables \
     | grep -E 'drawings\.(rust_image_fallback|pdf_rust_fallback|stamp_rust_fallback|pdf_reimg_failed|pdf_compress_fallback|pdf_qpdf_unavailable|pdf_qpdf_failed)|cas\.(direct_export|export|trends|pressure_margins)\.worker_fallback|bag\.(snapshot|dashboard|portal_summary)\.worker_fallback|search\.outbox\.flush_failed|PDF_DISABLED' \
     || echo "ZERO_EXPLICIT_FALLBACK"
   ```
2. **Cek *silent fallback* & error sidecar Rust (`drawings-renderer` & `plant-worker`):**
   ```bash
   dc logs --since 24h --no-color drawings-renderer \
     | grep -E 'origin storage read failed|origin storage stream aborted|request failed|/ensure.*request rejected|qpdf.*failed|qpdf timed out|cache io failed|STORAGE_UNAVAILABLE|DIRECT_STORAGE_DISABLED|PDF_PIPELINE_FALLBACK|IMAGE_MEMORY_LIMIT|PDF_PIPELINE_BUSY' \
     || echo "RENDERER_CLEAN"

   dc logs --since 24h --no-color plant-worker \
     | grep -E 'request failed|readiness check failed|enqueue_preview_warm failed|SQL query failed|typst.*not found|failed to spawn typst|cleanup failed|preview warm dropped permanently|preview warm retry scheduled|outbox flush failed|outbox claim_batch failed|WORKER_BUSY' \
     || echo "WORKER_CLEAN"
   ```
3. **Cek antrean PostgreSQL & anggaran koneksi `plant-worker` (read-only):**
   ```bash
   dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth -c "BEGIN READ ONLY; SELECT datname, state, count(*) FROM pg_stat_activity WHERE application_name = 'plant-worker' GROUP BY datname, state ORDER BY datname, state; SELECT count(*) AS total_cluster_conns FROM pg_stat_activity; COMMIT;"
   dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_drawings -c "BEGIN READ ONLY; SELECT 'search_outbox' AS q, count(*) AS pending, count(*) FILTER (WHERE attempts > 0) AS retrying, min(created_at) AS oldest FROM search_outbox UNION ALL SELECT 'preview_warm_jobs', count(*), count(*) FILTER (WHERE attempts > 0), min(created_at) FROM preview_warm_jobs; COMMIT;"
   dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_consumables -c "BEGIN READ ONLY; SELECT 'search_outbox' AS q, count(*) AS pending, count(*) FILTER (WHERE attempts > 0) AS retrying, min(created_at) AS oldest FROM search_outbox; COMMIT;"
   ```
4. **Cek RSS, restart, dan OOM sidecar (`drawings-renderer` limit `384m`, `plant-worker` limit `256m`, `drawings` limit `1536m`):**
   ```bash
   sudo docker stats --no-stream tq-cmms-drawings-renderer-1 tq-cmms-plant-worker-1 tq-cmms-drawings-1
   sudo docker inspect --format '{{.Name}} restarts={{.RestartCount}} oom={{.State.OOMKilled}} status={{.State.Health.Status}}' \
     tq-cmms-drawings-renderer-1 tq-cmms-plant-worker-1 tq-cmms-drawings-1 tq-cmms-compressed-air-1 tq-cmms-bag-filter-1 tq-cmms-consumables-1
   ```
5. **Bila ditemukan fallback > 0:** ambil konteks log `drawings-renderer` / `plant-worker` pada menit/`requestId` kejadian, catat kode error & akar masalah di `.deploy/ops-log/`, dan **tunggu keputusan pemilik** sebelum mematikan *kill-switch* env (`=off`) kecuali terjadi degradasi luas.
