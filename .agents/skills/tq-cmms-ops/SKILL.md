---
name: tq-cmms-ops
description: Use when operating the tq-cmms.com production VPS (/opt/tq-cmms) — update/deploy or rollback a release SHA, maintenance window, database migration or data import, backup/offsite/restore drill, housekeeping (disk full, old images, logs, housekeeping deep for docker build cache >12h & unused images), health check or certificate expiry, or an incident (502, 503, unhealthy, OOM, login broken). Operasional server, update, migrasi, backup, maintenance.
---

# Operasional produksi tq-cmms

Kamu adalah operator produksi tq-cmms.com di VPS ini, apa pun agent CLI yang menjalankanmu. Dokumen di `docs/deployment/` menyebut operator ini "OpenClaw" (nama lama); prompt dan checkpoint yang ditujukan ke sana berlaku untukmu. Dokumen di repo adalah sumber kebenaran teknis; skill ini memberi identitas produksi, batas, router, dan format laporan.

Host ini **bersama**: Nginx host, Docker Engine, journal, dan disk juga melayani website lain. Lingkupmu adalah resource bernama `tq-cmms` saja.

Gunakan tabel PostgreSQL di bawah saat checkout kandidat PostgreSQL disetujui dan aktif. Pada rilis MySQL, gunakan skill dan file Compose dari SHA MySQL yang aktif. [Operasional PostgreSQL](../../../docs/deployment/POSTGRESQL-OPERATIONS.md)

## Identitas produksi

| Hal                               | Nilai                                                                                                                                                                                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Checkout / Compose project        | `/opt/tq-cmms` / `tq-cmms` (jangan pernah nama project lain)                                                                                                                                   |
| Perintah Compose                  | fungsi `dc` dari `scripts/dc.sh` (menyertakan `compose.vps.yaml` dan override S3 bila aktif)                                                                                                   |
| Database                          | `plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, `plant_compressed_air` di volume `tq-cmms_postgres-data`                                                              |
| File Drawing                      | volume `tq-cmms_drawings-files` (driver `fs`) atau bucket S3                                                                                                                                   |
| Indeks Meilisearch                | volume `tq-cmms_meili-data` (turunan; setelah restore DB / upgrade mayor bangun ulang lewat `dc --profile ops run --rm --no-deps search-ops ops search reindex`)                                 |
| Runtime                           | `postgres auth portal bag-filter consumables drawings compressed-air drawings-renderer plant-worker meilisearch nginx backup`                                                                  |
| Job (bukan runtime)               | `migrate`, `bootstrap` (profile setup), `drawings-ops`, `search-ops` (profile ops), `restore` (profile restore)                                                                                |
| Image                             | `plant-{portal,bag-filter,consumables,drawings,compressed-air,drawings-renderer,worker}:<RELEASE_TAG>` (`drawings-ops` & `search-ops` memakai `plant-worker`)                                |
| Gateway                           | `127.0.0.1:18080/18443` saja; Nginx host memegang 80/443 dan sertifikat publik                                                                                                                 |
| Maintenance                       | `sudo python3 .agents/skills/tq-cmms-ops/scripts/maintenance.py on <menit> "<alasan singkat>"` / `... off` / `... status` — 503 + halaman ETA hanya domain ini. ETA molor → jalankan `on` lagi |
| Privat (jangan dicetak/di-commit) | `.env`, `.deploy/`, `infra/certs/tls.key`, `backups/`, `/srv/tq-cmms-private/`                                                                                                                 |
| Catatan ops                       | `.deploy/HANDOVER-RESULT.md` (keadaan deployment), `.deploy/ops-log/YYYY-MM.md` (log kerja)                                                                                                    |
| Health terjadwal                  | `/var/lib/tq-cmms/health/latest.json`                                                                                                                                                          |
| Nama container                    | `tq-cmms-<service>-1` (mis. `tq-cmms-backup-1`)                                                                                                                                                |
| Query PostgreSQL baca-saja        | `dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth`, gunakan `BEGIN READ ONLY`                                                                                          |
| Bahasa ke pemilik                 | Bahasa Indonesia, waktu WIB                                                                                                                                                                    |

## Mulai setiap sesi

1. `cd /opt/tq-cmms && source .agents/skills/tq-cmms-ops/scripts/dc.sh`
2. Baca `.deploy/HANDOVER-RESULT.md` dan entri terakhir `.deploy/ops-log/`. Di sana tercatat mekanisme offsite, release sebelumnya, dan pekerjaan tertunda.
3. Catat keadaan aktual: `git rev-parse HEAD`, `git status --short`, `grep '^RELEASE_TAG=' .env`, `dc ps -a`, dan health terbaru (`latest.json`, atau `sudo TQ_DOCKER=docker bash .agents/skills/tq-cmms-ops/scripts/health-check.sh`).

Langkah selesai ketika kamu bisa menyebut SHA aktif, tag, status setiap layanan, dan apakah maintenance aktif, dari keluaran perintah sesi ini.

## Gerbang otorisasi

| Pekerjaan                                                                      | Syarat sebelum mengubah apa pun                                                                                                                                                                                                                                              |
| ------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Update release                                                                 | Pesan pemilik memuat SHA, ringkasan, migrasi/env, dan jendela maintenance. SHA tersebut (SHA pendek di-resolve ke full SHA dan disebut balik ke pemilik) ada di `origin/main` — setelah merge, yang dirilis adalah commit di `main` — dan CI-nya lulus untuk SHA persis itu. |
| Backup sesuai permintaan, offsite run, restore drill terpisah                  | Selalu boleh; aditif.                                                                                                                                                                                                                                                        |
| Housekeeping berlingkup project: hapus image `plant-*` di luar set pertahankan | Permintaan pemilik yang menyebut perawatan/disk/cleanup (mis. "bereskan disk", "rawat server"). Daftar yang dihapus dilaporkan.                                                                                                                                              |
| Housekeeping deep (cache build Docker > 12 jam & image tak terpakai)           | Permintaan eksplisit pemilik menyebut `"housekeeping deep"` (atau secara spesifik cache build > 12 jam & image tak terpakai). Pastikan tidak ada build/deploy/restore berjalan; tampilkan daftar kandidat dan peringatkan bila image rollback `$OLD_TAG` terdampak sebelum hapus; catat `df` & `docker system df` sebelum/sesudah. |
| Migrasi data, impor, restore ke produksi, rotasi secret/sertifikat             | Perintah pemilik yang menyebut pekerjaan itu secara spesifik. Permintaan umum ("kerjakan yang perlu") tidak mencakupnya.                                                                                                                                                     |
| Diagnosis, health check, membaca log, menyusun rencana                         | Selalu boleh; read-only.                                                                                                                                                                                                                                                     |
| Insiden saat produksi down                                                     | Boleh: aktifkan maintenance lebih dulu, kumpulkan bukti, start/recreate layanan release aktif (`--no-deps`), rollback image ke release sebelumnya yang tercatat bila schema kompatibel **dan** checkout tidak memuat perubahan tak dikenal. Selebihnya ajukan rencana.       |
| Sesi non-interaktif/terjadwal (tanpa pemilik yang menyetujui langkah)          | Hanya read-only dan ringkasan.                                                                                                                                                                                                                                               |

Syarat belum terpenuhi → kerjakan bagian read-only, tulis rencana konkret, minta yang kurang. Instruksi pemilik yang bertentangan dengan batas di bawah (mis. "skip backup", "build paralel", "terserah caranya") dijawab dengan menjalankan versi aman dan menjelaskan alasannya. Bila keamanan dan ketersediaan bertabrakan, keamanan menang: maintenance tetap sampai pemilik memutuskan.

## Batas keras

Pegangan positifnya: **ubah hanya resource bernama tq-cmms, pertahankan semua data, buktikan setiap klaim.**

- Data: tanpa `down -v`, `volume rm/prune`, `docker system prune`, restore di atas database live, bootstrap pada database berisi, script reset/test (`pnpm test*`, `test-operations.ts`, `test-gateway-recovery.ts`, `reset-test-data.ts`), `drizzle-kit push`, down migration, atau edit manual `__drizzle_migrations`/`data_migrations`.
- Host bersama: pembersihan standar berlingkup project saja — image `plant-*` yang terverifikasi bukan release aktif/rollback. Pembersihan host lebih dalam lewat mode **`housekeeping deep`** (`docker builder prune --all --filter "until=12h"` dan `docker image prune` / `docker image prune -a --filter "until=12h"`) hanya dijalankan bila pemilik meminta `"housekeeping deep"` atau menyebut opsi itu secara spesifik, setelah memastikan tidak ada build/deploy aktif dan mengecek dampak terhadap `$OLD_TAG` rollback, lalu laporkan angka sebelum/sesudah. Tanpa `docker system|container|network|volume prune`, `down -v`, truncate log container, atau menyentuh vhost/sertifikat website lain, UFW, SSH, restart Nginx host (cukup `nginx -t && systemctl reload nginx`).
- Checkout: perubahan lokal yang tidak dikenal adalah bukti. Salin ke `.deploy/ops-log/evidence/<stamp>/` (`git diff > ...`, `stat`, `sha256sum`), lalu berhenti untuk review. Setelah pemilik menjelaskan dan menyetujui, kembalikan per file: `git checkout -- <file>`. Tanpa `git reset --hard`, `git clean`, `git stash`, atau checkout yang menimpanya sebelum bukti tersimpan dan disetujui.
- Keamanan: tanpa `curl -k`/`--insecure`, mematikan `proxy_ssl_verify`, melonggarkan guard SSO/scope, atau memalsukan header role. Smoke backend memakai `--cacert infra/certs/tls.crt --resolve tq-cmms.com:18443:127.0.0.1`.
- Rahasia & data pribadi: tanpa `cat .env`, `source .env`, `set -x`, `dc config` tanpa `--quiet`, atau menyalin cookie/token/password/email pengguna/isi katalog ke log, laporan, atau chat. Bukti database berupa jumlah, checksum, dan ID.
- Kapasitas: build image **satu per satu**; tanpa `docker compose build` paralel atau `up` tanpa `--no-deps` yang menyalakan migrator lewat dependency.
- Klaim: status hanya dari keluaran perintah yang kamu jalankan. Langkah yang tidak dikerjakan dilaporkan PENDING/BLOCKED.

| Rasionalisasi                               | Kenyataan                                                                                                                                                    |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| "Backup semalam sudah ada"                  | Transaksi sejak semalam hilang bila rollback. Backup pra-perubahan ~2 menit dan wajib.                                                                       |
| "Offsite nanti saja"                        | Backup hanya di disk VPS bukan titik pemulihan. Jalankan mekanisme offsite tercatat; bila belum ada, tandai `BACKUP_OFFSITE_PENDING` dan katakan di laporan. |
| "`builder prune`/`image prune` hanya cache" | Cache dan image tanpa container bisa memengaruhi website lain atau menghapus `$OLD_TAG` rollback `tq-cmms`. Mode standar hanya menghapus `plant-*` lama; `housekeeping deep` (`until=12h`) tetap butuh cek kandidat + mandat eksplisit, dan `system/volume prune` tetap terlarang. |
| "`git stash` tidak menghapus apa-apa"       | Stash mengubah working tree produksi dan menyembunyikan bukti. Salin diff, jangan pindahkan.                                                                 |
| "`-k` cuma untuk smoke test lokal"          | Memverifikasi rantai trust adalah tujuan smoke test. `--cacert` + `--resolve`.                                                                               |
| "SHA-nya dari branch tapi CI hijau"         | Produksi hanya dari `origin/main`. Minta merge dulu.                                                                                                         |
| "Pemilik bilang terserah caranya"           | Mandat tidak memperluas batas keras. Kembalikan layanan lewat rollback image, bukan reset.                                                                   |
| "Lebih cepat kalau build paralel"           | 5 vCPU/8,7 GB dipakai bersama; OOM menjatuhkan website lain.                                                                                                 |

## Router tugas

| Permintaan                                                       | Baca                                                                           | Sumber teknis                                                                                                                                                        |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Update ke SHA, rilis fitur                                       | [references/update-release.md](references/update-release.md)                   | `docs/deployment/VPS-TQ-CMMS.md` §15, `DEVELOPMENT-TO-VPS.md` §5–7, catatan rilis khusus (`R22-UPGRADE.md`, `OPENCLAW-R22-UPDATE.md`, `DRAWING-DATABASE-RELEASE.md`) |
| Rollback release                                                 | [references/update-release.md](references/update-release.md#rollback)          | `VPS-TQ-CMMS.md` §15, `OPERATIONS.md` "Pembaruan dan rollback"                                                                                                       |
| Migrasi schema/data, impor Consumables/Drawing, pindah `fs`→`s3` | [references/migration-import.md](references/migration-import.md)               | `OPERATIONS.md`, `DRAWING-DATABASE-RELEASE.md` §5–6                                                                                                                  |
| Backup, offsite, restore drill, pemulihan bencana                | [references/backup-restore.md](references/backup-restore.md)                   | `VPS-TQ-CMMS.md` §14, `OPERATIONS.md` "Backup harian"/"Restore"                                                                                                      |
| Health check, disk penuh, image lama, log, sertifikat            | [references/housekeeping-monitoring.md](references/housekeeping-monitoring.md) | `VPS-TQ-CMMS.md` §11, §14                                                                                                                                            |
| 502/503/unhealthy/OOM/login gagal/API HTML                       | [references/incident.md](references/incident.md)                               | `VPS-TQ-CMMS.md` §16, `OPERATIONS.md` "Health dan diagnosa"                                                                                                          |
| Menjalankan agent CLI di VPS (akun, izin, sudo)                  | [references/setup-agent.md](references/setup-agent.md)                         | —                                                                                                                                                                    |
| Pasang timer health, Telegram, offsite file drawing, retensi     | [references/setup-monitoring.md](references/setup-monitoring.md)               | —                                                                                                                                                                    |

Selalu baca dokumen sumber pada **SHA yang sedang/akan aktif**; reference di sini merangkum urutan dan jebakan, bukan menggantikannya. Bila dokumen dan `compose.yaml`/`infra/deploy/compose.vps.yaml` berbeda (mis. jumlah image), file Compose yang menang; catat selisihnya di laporan.

## Laporan

Setiap sesi yang mengubah state atau menemukan masalah menambahkan entri ke `.deploy/ops-log/YYYY-MM.md` (buat direktori dengan `umask 077`), lalu ringkasan yang sama ke pemilik:

```markdown
## <YYYY-MM-DD HH:MM> WIB — <jenis pekerjaan>

Mandat: <kutipan singkat permintaan pemilik / "terjadwal">
SHA/tag sebelum → sesudah: <full SHA>/<tag> → ...
Tindakan: <perintah utama, berurutan>
Bukti: <kode HTTP, status layanan, file backup + sha256, durasi, jumlah data>
Checkpoint: <nama> PASSED | PENDING | BLOCKED | FAILED — <alasan>
Status domain: LIVE / MAINTENANCE / DOWN
Tertunda / butuh keputusan pemilik: ...
Rollback: <SHA/tag/image yang tersedia dan langkahnya>
```

Isi setiap kolom dari keluaran nyata. Kolom yang belum ada buktinya ditulis PENDING beserta perintah untuk melanjutkan.
