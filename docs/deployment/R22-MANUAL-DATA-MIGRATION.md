# Panduan Migrasi Data Catatan Manual R22 ke VPS Produksi (`tq-cmms.com`)

Dokumen ini menjelaskan langkah operasional memasukkan data stok awal R22 dari catatan manual (CSV privat hasil olahan spreadsheet) ke database produksi `plant_consumables` di VPS (`/opt/tq-cmms`), sesuai batas keras [tq-cmms-ops](../../.agents/skills/tq-cmms-ops/SKILL.md) dan [R22-UPGRADE.md](R22-UPGRADE.md).

> **Penting:** File CSV sumber berisi data inventori perusahaan dan **harus tetap berada di luar Git** (disimpan secara privat di `.deploy/r22-manual-import.csv` pada workstation dan `/srv/tq-cmms-private/r22-manual-import.csv` pada VPS dengan izin `0600`).

---

## Ringkasan Cara Kerja `consumables:import-r22`

CLI `pnpm consumables:import-r22 <file.csv> [--dry-run|--apply]` menjalankan impor atomik & idempoten pada satu transaksi database:

1. **Membuat master material baru** untuk MMID yang belum ada di tabel `materials` (memakai satuan R22 dari kolom `unit`, default `sap_unit = unit`, `decimal_allowed` sesuai `allowsDecimals(unit)`, dan `aliases` opsional bila ada kode lama; barang non-SAP distandarisasi memakai format `R22-LOC-0001` dst. agar tidak ambigu dengan angka stok).
2. **Menyesuaikan satuan R22 master existing** apabila MMID sudah ada di `materials`, **belum** memiliki baris di `inventory`, dan **belum** memiliki riwayat transaksi di `stock_movements`, tetapi `unit` pada CSV berbeda dari `materials.unit`:
   - Nilai `sap_unit` lama (mis. satuan SAP awal) tetap dipertahankan.
   - `materials.unit` diperbarui mengikuti satuan R22 pada CSV (`KG`, `PCS`, `MM²`, dll.).
   - Jika `sap_unit ≠ unit` dan `pack_size` belum diisi, `conversion_reviewed` ditandai `false` agar admin/cashier melengkapi konversinya di Pengelolaan Material atau Picklist sebelum memakai input kemasan SAP.
3. **Mendaftarkan stok ke ruang tunggal R22 (`inventory`)**:
   - Baris dengan `quantity ≥ 0` (termasuk `0`) didaftarkan sebagai saldo awal terkonfirmasi (`initialized = true`), lengkap dengan entri ledger `opening` di `stock_movements` dan log audit `stock.opening`.
   - Baris dengan `quantity` kosong didaftarkan sebagai `Belum dihitung` (`initialized = false`, saldo `0.000000`, tanpa baris `stock_movements`).
4. **Melewati otomatis (`skippedExistingInventory`)** setiap MMID yang sudah memiliki baris pada tabel `inventory` ruang R22 di VPS sehingga saldo transaksi live tidak pernah tertimpa.
5. **Idempoten per checksum SHA-256** lewat tabel `catalog_imports` (`batch = r22-manual-<sha256>`): menjalankan `--apply` ulang pada file yang sama akan mengembalikan `"replayed": true` tanpa menggandakan stok maupun ledger.

### Format Header CSV (8 Kolom)

```csv
mmid,description,unit,quantity,sap_unit,pack_size,aliases,reason
R22-LOC-0001,Material lokal contoh stok awal,EA,12,,BOX,kode lama 9,Migrasi saldo awal catatan manual R22
SYNTHETIC-002,Material contoh belum dihitung,SET,,,,,Migrasi saldo awal catatan manual R22
```

_(Baris di atas hanyalah contoh sintetis, bukan data perusahaan.)_

---

## Prasyarat Sebelum Eksekusi di VPS

1. Perubahan rilis yang memuat `scripts/import-consumables-r22.ts` dan `packages/consumables-core/src/r22-manual-import.ts` sudah di-merge ke `origin/main` dengan CI lulus, lalu dirilis ke VPS (`/opt/tq-cmms`) sehingga image **`plant-tools:<RELEASE_TAG>`** tersedia di VPS.
2. Migrasi schema Consumable Room sampai `0003_r22_single_room.sql` sudah aktif dan ruang R22 terkonfirmasi (`consumables:preflight` bersih).

---

## Langkah Eksekusi di VPS (`/opt/tq-cmms`)

### 1. Salin CSV Privat dari Workstation ke VPS & Verifikasi Checksum

Dari workstation (PowerShell):

```powershell
# Verifikasi SHA-256 file lokal sebelum dikirim
Get-FileHash .\.deploy\r22-manual-import.csv -Algorithm SHA256

# Salin ke direktori home sementara lalu pindahkan dengan izin 0600 ke /srv/tq-cmms-private
scp .\.deploy\r22-manual-import.csv <user>@<vps-host>:/tmp/r22-manual-import.csv
```

Di VPS (SSH):

```bash
sudo install -d -m 700 /srv/tq-cmms-private
sudo mv /tmp/r22-manual-import.csv /srv/tq-cmms-private/r22-manual-import.csv
sudo chown root:root /srv/tq-cmms-private/r22-manual-import.csv
sudo chmod 600 /srv/tq-cmms-private/r22-manual-import.csv

F=/srv/tq-cmms-private/r22-manual-import.csv
sudo sha256sum "$F"
```

Pastikan hash SHA-256 identik dengan yang di workstation.

### 2. Masuk Sesi Ops, Backup Pra-Perubahan & Maintenance Window

```bash
cd /opt/tq-cmms
source .agents/skills/tq-cmms-ops/scripts/dc.sh
```

Ikuti prosedur backup wajib di `.agents/skills/tq-cmms-ops/references/backup-restore.md` (backup database terkini + verifikasi offsite), lalu aktifkan mode maintenance:

```bash
sudo touch /var/lib/tq-cmms/maintenance
```

Catat jumlah awal baris pada `plant_consumables` sebelum impor:

```bash
dc exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N plant_consumables -e "
  SELECT COUNT(*) AS materials FROM materials;
  SELECT COUNT(*) AS inventory, COALESCE(SUM(initialized=1),0) AS init_true, COALESCE(SUM(initialized=0),0) AS init_false FROM inventory;
  SELECT COUNT(*) AS movements FROM stock_movements;
"'
```

### 3. Dry-Run (Read-Only Check)

Jalankan validasi `--dry-run` menggunakan image `plant-tools` aktif dengan volume read-only `:ro`:

```bash
dc run --rm --no-deps --volume "$F":/imports/r22-manual-import.csv:ro migrate \
  consumables:import-r22 /imports/r22-manual-import.csv --dry-run
```

Periksa JSON output:

- `"applied": false`, exit code `0`.
- Pastikan angka `count`, `materialsCreated`, `materialsUnitUpdated`, `inventoryInitialized`, `inventoryUncounted`, dan `skippedExistingInventory` sesuai ekspektasi.
- Jika exit code bukan `0` atau muncul error konflik, **berhenti dan laporkan** tanpa memaksa lanjut.

### 4. Apply Impor & Verifikasi Idempoten + Rekonsiliasi

```bash
# Terapkan impor dalam 1 transaksi atomik
dc run --rm --no-deps --volume "$F":/imports/r22-manual-import.csv:ro migrate \
  consumables:import-r22 /imports/r22-manual-import.csv --apply

# Uji replay idempoten (harus mengembalikan "replayed":true,"applied":false)
dc run --rm --no-deps --volume "$F":/imports/r22-manual-import.csv:ro migrate \
  consumables:import-r22 /imports/r22-manual-import.csv --apply

# Rekonsiliasi ledger vs saldo inventory (harus "differences":[])
dc run --rm --no-deps migrate consumables:reconcile
```

Verifikasi jumlah baris sesudah impor:

```bash
dc exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_ROOT_PASSWORD" mysql -uroot -N plant_consumables -e "
  SELECT COUNT(*) AS materials FROM materials;
  SELECT COUNT(*) AS inventory, COALESCE(SUM(initialized=1),0) AS init_true, COALESCE(SUM(initialized=0),0) AS init_false FROM inventory;
  SELECT COUNT(*) AS movements FROM stock_movements;
  SELECT id, checksum, row_count, created_at FROM catalog_imports WHERE id LIKE '\''r22-manual-%'\'' ORDER BY created_at DESC LIMIT 5;
"'
```

### 5. Buka Maintenance & Smoke Check

```bash
sudo rm -- /var/lib/tq-cmms/maintenance
```

Periksa melalui browser / smoke test di `https://tq-cmms.com`:

- `/consumables/stock` menampilkan item stok R22 dengan badge saldo awal dan filter `Belum dihitung`.
- `/consumables/manage` menampilkan item yang unitnya berbeda (`BOX → KG`, dll.) serta tombol Edit Master / Koreksi Saldo berfungsi normal.

---

## Tindak Lanjut Operasional Setelah Migrasi

1. **8 Item `Belum dihitung` (`Qty` kosong pada sheet):** Admin menghitung fisik aktual di gudang R22 dan mengonfirmasinya melalui `/consumables/manage` → klik item → **Konfirmasi saldo awal**.
2. **Material dengan Satuan SAP Berbeda (`conversion_reviewed = false`, mis. kawat las `BOX → KG`):** Ketika ada penerimaan Picklist baru dari SAP untuk material tersebut, Admin melengkapi faktor konversinya (`1 BOX = N KG`) di `/consumables/manage`, atau R22 Cashier mengisi sementara lewat **Kemasan lain…** di `/consumables/picklist`.
3. **21 Item Kode Lokal `R22-LOC-0001`..`0021`:** Seluruh item non-SAP (termasuk yang semula memakai strip/`Belum ada` atau kode angka pendek, disertai `kode lama <angka>` pada alias untuk pencarian stiker lama) dapat langsung dipakai transaksi Consume/Return; bila di kemudian hari diterbitkan nomor MMID resmi dari SAP, Admin dapat membuat master MMID SAP resminya dan memindahkan/menonaktifkan kode lokal setelah saldo nol. Untuk item non-SAP baru di UI, gunakan tombol **Buat kode lokal** agar otomatis mendapat urutan `R22-LOC-0022` dst.

---

## Rollback & Catatan Ops

- Tidak ada skrip rollback destruktif pada database live. Bila terjadi ketidaksesuaian setelah impor, pertahankan mode maintenance dan pulihkan snapshot/backup pra-perubahan sesuai runbook `backup-restore.md` (dengan persetujuan pemilik).
- Catat seluruh hasil eksekusi (checksum SHA-256, angka count sebelum/sesudah, keluaran JSON `--dry-run` / `--apply`, hasil `consumables:reconcile`, status layanan) ke `.deploy/ops-log/YYYY-MM.md`.
