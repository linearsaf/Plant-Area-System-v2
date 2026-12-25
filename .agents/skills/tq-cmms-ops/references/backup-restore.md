# Backup, offsite, restore

Ikuti [Operasional PostgreSQL](../../../../docs/deployment/POSTGRESQL-OPERATIONS.md) untuk paket backup, restore pada project privat, dan timer offsite.

Sumber: `docs/deployment/VPS-TQ-CMMS.md` §14, `docs/OPERATIONS.md` ("Backup harian", "Restore", dan "Drawing Control"). Target pilot: RPO harian, RTO 4 jam.

## Yang dibuat sidecar `backup`

`infra/postgres/backup.sh` membuat bundel TAR PostgreSQL (`backups/plant-pg-<UTC>.tar`) berisi manifest, dump 5 database (`plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, `plant_compressed_air`), `SHA256SUMS`, serta `drawings-files.tar.gz` bila `DRAWINGS_STORAGE_DRIVER=fs` (tidak ada tar lokal bila `s3`; file drawing disalin job `tq-cmms-drawings-offsite`, lihat Offsite). Retensi lokal 14 hari. Dump dibuat saat container start, lalu setiap hari 01:00 WIB. File berisi hash password dan sesi, jadi bersifat rahasia (root, 0600).

## Backup sesuai permintaan

```bash
dc run --rm --no-deps -e RUN_ONCE=true backup
F=$(sudo python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py select backups | python3 -c 'import json,sys;print(json.load(sys.stdin)["path"])')
sudo python3 .agents/skills/tq-cmms-ops/scripts/postgres-backup.py verify "$F" && sudo sha256sum "$F" && sudo stat -c '%s %y' "$F"
```

Backup selesai bila paket terbaru lulus `postgres-backup.py verify` dan checksum/ukuran tercatat di log.

## Offsite

Tujuan yang disepakati: OneDrive `backup-vps`, terenkripsi (`age` dengan recipient publik pemilik; private key **tidak** ada di VPS). Mekanisme konkretnya (timer, script, remote, fingerprint recipient) tercatat di `.deploy/HANDOVER-RESULT.md`, atau temukan dengan `systemctl list-timers --all | grep -i tq-cmms`. Pakai mekanisme itu apa adanya.

- Verifikasi: salinan remote terbaru cocok dengan nama/ukuran/checksum ciphertext lokal, dan umurnya ≤ 26 jam. Bila `HANDOVER-RESULT.md` tidak memuat perintah verifikasi remote, status offsite PENDING; minta pemilik melengkapinya.
- Mekanisme tidak ditemukan atau gagal → status `BACKUP_OFFSITE_PENDING`. Laporkan ke pemilik dan jangan klaim "backup lengkap". Membuat mekanisme baru butuh tujuan, credential, dan recipient dari pemilik.
- Jadwal harian (WIB): 01:00 dump sidecar → ±01:30 offsite DB terenkripsi → 02:00 `tq-cmms-drawings-offsite` → 02:30 `tq-cmms-offsite-prune` → 07:00 health + Telegram. Pemasangan: [setup-monitoring.md](setup-monitoring.md) §2.
- File drawing (driver `s3`): `drawings-offsite.py` menjalankan `rclone copy --immutable --size-only` dari `r2:<bucket>/files` (token R2 Object Read only) ke `onedrive:backup-vps/drawings-files`, tanpa enkripsi (keputusan pemilik), tidak pernah menghapus. Status: `/var/lib/tq-cmms/drawings-offsite.json`. `IMMUTABLE_CHANGED` berarti objek dengan key sama berubah: selidiki, jangan timpa.
- Retensi: `offsite-prune.py` menghapus hanya folder `tq-cmms-<stamp>Z` lebih tua dari 90 hari dan selalu menyisakan 7 batch terbaru; `drawings-files/` dan folder lain tidak disentuh. Cek dulu dengan `--dry-run`. Status: `/var/lib/tq-cmms/offsite-prune.json`.
- Arsip konfigurasi terenkripsi (`.env`, `infra/certs/`, `.deploy/`) ikut offsite setelah perubahan rahasia/sertifikat.

## Restore drill (target terpisah)

Ikuti `VPS-TQ-CMMS.md` §14 "Restore drill" persis: container `tq-cmms-restore-check` pada network `--internal` sendiri, `--memory 1280m`, tanpa port. Ada nama yang sudah dipakai → tinjau sisa drill lama, jangan timpa.

- RAM tersedia < ~1,5 GiB → jalankan saat maintenance dengan aplikasi project berhenti, atau minta host lain.
- Bandingkan jumlah: `users`, `app_grants`, `coordinates`, `replacement_batches`, `installations`, `batch_cancellations`, `materials`, `inventory`, `stock_movements`, `stock_documents`, `drawings`, `drawing_files`, serta `cas_areas`, `cas_observations`, `cas_breakdowns` (`plant_compressed_air`). Query `differences` (saldo vs ledger) harus 0.
- Bersihkan hanya resource drill: `sudo docker stop tq-cmms-restore-check; sudo docker network rm tq-cmms-restore-check; rm .deploy/restore.env`.
- Catat: file backup + checksum, durasi, jumlah per tabel, hasil `differences`.

## Pemulihan sebenarnya

Keputusan pemilik. Urutan (`OPERATIONS.md` "Restore" langkah 1–7):

1. Maintenance aktif.
2. Backup keadaan sekarang dulu bila PostgreSQL masih hidup.
3. Restore ke instance PostgreSQL kosong atau terpisah (ikuti `POSTGRESQL-OPERATIONS.md`).
4. Verifikasi jumlah dan rekonsiliasi.
5. Cabut sesi lama pada target `plant_auth`: `dc exec -T postgres psql -X -v ON_ERROR_STOP=1 -U postgres -d plant_auth -c "DELETE FROM public.sessions;"` (atau pada container PostgreSQL target).
6. Role runtime PostgreSQL sudah dibuat `infra/postgres/init.sh` pada volume baru; tidak ada langkah provisioning.
7. File drawing: driver `fs` → ekstrak `drawings-files.tar.gz` dengan `chown 1000:1000`; driver `s3` → bila bucket kehilangan objek, `rclone copy onedrive:backup-vps/drawings-files <remote token Read & Write sementara>:<bucket>/files --immutable --size-only`, cabut token itu, lalu `dc --profile ops run --rm --no-deps drawings-ops ops drawings reconcile --hash` (`OPERATIONS.md` "Drawing Control").
8. Migrasi bila image memerlukannya (`dc up --no-deps --force-recreate --exit-code-from migrate migrate`).
9. Start `postgres` & `meilisearch` → `drawings-renderer` & `plant-worker` → 5 aplikasi UI (`portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`) → `nginx` & `backup`, lalu bangun ulang indeks Meilisearch (`dc --profile ops run --rm --no-deps search-ops ops search reindex`).
10. Smoke test.

Database live yang berisi transaksi lebih baru dari backup tidak ditimpa. Transaksi sesudah titik backup harus direkonsiliasi pemilik.
