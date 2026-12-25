# Audit performa skema PostgreSQL

> [!NOTE]
> **[HISTORICAL — IMPLEMENTED (11 DES 2026)]** Dokumen ini adalah arsip audit performa PostgreSQL 11 Desember 2026; seluruh temuan (H1–L7) telah diimplementasikan. Sejak konsolidasi backend Rust, migrasi skema kini berada di `services/migrations/` via `sqlx::migrate!` dan implementasi backend berada di `services/plant-worker/` serta `services/crates/plant-*` (lihat [ADR 0003](adr/0003-sqlx-migrate-with-drizzle-adoption-bridge.md) & [ADR 0005](adr/0005-retire-ts-core-packages-and-unify-rust-ops.md)).

Tanggal: 11 Desember 2026. Cakupan: lima database PostgreSQL 18.7 (`plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, `plant_compressed_air`), baseline `packages/*/postgres-migrations/0000_baseline.sql`, schema Drizzle `packages/*/src/postgres-schema.ts`, dan query di `packages/*-core/src`.

Semua angka diukur dengan `EXPLAIN ANALYZE` pada data `plant-v2-dev` (Docker Desktop, Windows). Angka produksi akan berbeda; yang penting adalah rasionya. Setiap skrip di bawah sudah dijalankan pada salinan database dev (`pg_dump` ke database scratch yang kemudian dihapus), bukan pada database dev itu sendiri.

## Ringkasan

Volume data kecil. Tabel terbesar adalah `installations` (25.293 baris, 9 MB, data 2021–2026); berikutnya `materials` (15.614 baris, 7 MB). Seluruh data muat di `shared_buffers` bawaan (128 MB). Bottleneck yang terukur karena itu bukan I/O, tetapi biaya CPU per baris. Sumber terbesarnya satu MySQL-isme: collation `plant_ci`.

`plant_ci` adalah collation ICU nondeterministik (`und-u-ks-level1`, tidak membedakan huruf besar/kecil dan aksen) yang meniru `utf8mb4_*_ci` MySQL. Collation ini dipasang pada **setiap** kolom `varchar`/`text` di empat database, termasuk ID UUID, kunci idempotensi, hash, token sesi, dan storage key. Database `plant_compressed_air` tidak memakainya.

| ID  | Temuan                                                                                                    | Dampak              | Risiko migrasi                                       | Terukur (dev)                               |
| --- | --------------------------------------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------- | ------------------------------------------- |
| H1  | Pencarian material R22: `LIKE '%x%'` × 5 kolom di bawah ICU, tanpa index (**sudah dikerjakan**)           | **High**            | Lock singkat (~0,4 dtk, migrasi Drizzle)             | 283 ms → **0,19 ms**                        |
| H2  | Kolom ID/kunci/hash/token memakai `plant_ci`                                                              | **High**            | Butuh downtime singkat (≤ 0,2 dtk per DB)            | join 4,7 → 1,0 ms; index −35 s.d. −39%      |
| M1  | Drawing Library: pencarian tanpa index, `DESC NULLS LAST` tidak cocok dengan index, cursor berbentuk `OR` | Medium              | Lock singkat + `CONCURRENTLY` + kode                 | cari 18,3 → 1,3 ms; halaman 1 4,7 → 0,12 ms |
| M2  | Peta Bag Filter: `ROW_NUMBER()` mengurutkan ulang seluruh riwayat per equipment                           | Medium              | `CONCURRENTLY`, tanpa ubah kode                      | 18,3 → 7,6 ms (3,6 ms bersama H2)           |
| M3  | `plant_drawings` dan `plant_compressed_air` tidak punya satu pun FK                                       | Medium (integritas) | Aman (`NOT VALID` + `VALIDATE`), perlu uji integrasi | –                                           |
| L1  | Kolom FK tanpa index                                                                                      | Low                 | `CONCURRENTLY`                                       | –                                           |
| L2  | Index yang tidak bisa dipakai query mana pun                                                              | Low                 | `DROP INDEX CONCURRENTLY`                            | –                                           |
| L3  | Kolom status/enum tanpa `CHECK`                                                                           | Low (integritas)    | Aman (`NOT VALID` + `VALIDATE`)                      | –                                           |
| L4  | Runtime role tanpa `statement_timeout` / `idle_in_transaction_session_timeout`                            | Low                 | Aman                                                 | –                                           |
| L5  | Pencarian riwayat Bag Filter membandingkan label dengan ICU                                               | Low                 | Kode saja                                            | 9,0 → 3,7 ms                                |
| L6  | Loop `SELECT … FOR UPDATE` per baris saat membuat dokumen stok                                            | Low                 | Kode saja                                            | –                                           |
| L7  | Tanpa `pg_stat_statements`; tak ada data query produksi                                                   | Low                 | Restart PostgreSQL                                   | –                                           |

## Status implementasi

Semua temuan H1–L7 sudah diimplementasikan di branch `perf/material-search-trgm`. Bagian-bagian di bawahnya tetap memuat analisis asli. Implementasinya berbeda dari skrip asli dalam hal berikut:

- **Satu migrasi Drizzle per database**, tanpa `CONCURRENTLY` dan tanpa langkah `psql` terpisah:
  - `plant_auth`, `plant_bag_filter`, `plant_drawings`, `plant_compressed_air`: `0001_perf_audit.sql`;
  - `plant_consumables`: `0001_material_search.sql` dan `0002_perf_audit.sql`.

  Tabel cukup kecil sehingga lock paling lama bertahan sekitar 0,4 detik (consumables). Di salinan dev, waktu migrasinya: auth 44 ms, bag 204 ms, consumables 443 ms, drawings 170 ms, CAS 21 ms. Migrasi memasang `lock_timeout = '10s'`. Karena perubahan collation H2 memegang `ACCESS EXCLUSIVE`, tetap jalankan saat deploy.

- **H2** memakai skrip lepas/pasang FK yang sama, dalam bentuk blok `DO`. Di schema Drizzle, kolomnya memakai tipe `key` dari `packages/server/src/postgres-schema.ts`.
- **M1:** `drawings_released_list_idx` berurutan `released_at DESC, id DESC` (bukan `NULLS LAST`), sedangkan query tab Released dan `recentReleases` mensyaratkan `released_at IS NOT NULL`. Dengan begitu plan berupa Index Only Scan tanpa Sort. Cursor row-value juga dipakai di `drawingTimeline`, `auditList`, notifikasi, dan daftar permintaan.
- **M3/L3** memakai `ADD CONSTRAINT` biasa, bukan `NOT VALID` + `VALIDATE`. Di dalam satu transaksi, pemisahan itu tidak mengurangi lock. Data yatim atau nilai status di luar daftar akan menggagalkan migrasi dan membatalkan seluruh transaksinya.
- **L4** dipasang di pool aplikasi (`statement_timeout=30s`, `idle_in_transaction_session_timeout=60s` di `packages/server/src/postgres.ts`), bukan dengan `ALTER ROLE`. Cara ini tidak butuh superuser. Migrasi tidak terkena karena memakai client sendiri, tetapi skrip impor yang memakai pool aplikasi ikut terkena.
- **L7:** `shared_preload_libraries=pg_stat_statements` ditambahkan di `compose.yaml` dan `infra/deploy/compose.vps.yaml`, lalu `CREATE EXTENSION pg_stat_statements` di `infra/postgres/init.sh`. Cluster yang sudah berjalan perlu restart PostgreSQL dan satu kali `CREATE EXTENSION pg_stat_statements;` sebagai `postgres` di database `postgres`.

Verifikasi pada salinan kelima database dev:

- Migrasi berjalan bersih, dan menjalankannya lagi tidak mengubah apa pun.
- Semua FK lama terpasang kembali.
- Pencarian Drawing yang lama dan yang baru menghasilkan himpunan baris identik untuk 35 kata uji.
- Paging Library mengembalikan urutan yang sama persis dengan urutan lama (1.452 baris, 30 halaman).
- Pembuatan dokumen stok berjalan benar, termasuk replay dan dua dokumen paralel dengan urutan baris terbalik (tanpa deadlock).
- Peta dan pencarian riwayat Bag Filter berjalan.

Urutan rollout yang disarankan ada di bagian [Rollout](#rollout). Bagian [Yang tidak disarankan](#yang-tidak-disarankan) menjawab butir checklist yang tidak perlu dikerjakan sekarang.

## Batasan penting: semua skrip `CONCURRENTLY` berjalan di luar Drizzle

`migrate()` dari `drizzle-orm/node-postgres/migrator` (versi terpasang 0.45.4) membungkus semua migrasi dalam satu transaksi (`pg-core/dialect.js`), sedangkan `CREATE/DROP INDEX CONCURRENTLY` ditolak di dalam transaksi. Pola yang aman:

1. Jalankan skrip `CONCURRENTLY` di produksi dengan `psql` sebagai `plant_migrate`, tanpa `BEGIN`.
2. Cerminkan perubahan di `postgres-schema.ts`, lalu buat migrasi Drizzle berisi `CREATE INDEX IF NOT EXISTS …` (tanpa `CONCURRENTLY`). Di produksi migrasi ini tidak melakukan apa-apa; pada database baru (test, dev) index dibangun biasa.
3. Pastikan `pnpm db:generate:<core>` berikutnya tidak menghasilkan diff.

Index `CONCURRENTLY` yang gagal meninggalkan index `INVALID`. Cek dengan `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`, hapus dengan `DROP INDEX CONCURRENTLY`, lalu ulangi.

## H1. Pencarian material R22 — High

**Masalah.** `searchMaterials` (`packages/consumables-core/src/documents.ts:573`) memakai `search()` (`support.ts:73`), yang membuat `kolom LIKE '%kata%'` untuk lima kolom per kata. Query ini dipanggil saat pengguna mengetik di picklist dan halaman stok. Wildcard di depan tidak bisa memakai B-tree, sehingga terjadi seq scan 15.614 baris. Biaya terbesarnya ada pada `LIKE` di bawah collation nondeterministik (didukung sejak PG 18): PostgreSQL harus membandingkan per substring lewat ICU, bukan `memcmp`. Query yang sama dengan pembanding deterministik selesai dalam 23 ms; dengan ICU 283 ms.

**Jebakan.** `CREATE INDEX … USING gin (common_name gin_trgm_ops)` langsung pada kolom `plant_ci` **memberi hasil salah**. Planner tetap memakai index itu, tetapi pg_trgm hanya melipat huruf besar/kecil, tidak melipat aksen. Pada uji dev, `common_name LIKE '%kuhlung%'` menemukan 1 baris (`Kühlung`) lewat seq scan dan 0 baris lewat index. Jangan pasang index trigram pada kolom `plant_ci`.

**Perbaikan.** Lipat huruf dan aksen sendiri secara deterministik ke kolom generated bercollation `"C"`, lalu pasang index trigram di sana. Kolom generated meniru pola `number_active`/`revision_active` yang sudah ada. Pada 10 kata uji (`bearing`, `KABEL`, `ø`, `v-belt`, `6205`, `sic15`, dll.) jumlah hasilnya sama dengan semantik `plant_ci`. Satu-satunya selisih: karakter superskrip (`m²`), yang disamakan ICU dengan `m2` tetapi tidak oleh `unaccent`.

**Status: sudah diimplementasikan** (11 Desember 2026, belum di-commit).

- Migrasi `packages/consumables-core/postgres-migrations/0001_material_search.sql`: `pg_trgm`, `unaccent`, fungsi `plant_fold`, kolom generated `materials.search_text`, dan index GIN `materials_search_trgm_idx`. Index ini tidak parsial karena `listMaterials` juga mencari material nonaktif.
- Kode: helper `materialSearch()` di `support.ts` dipakai `searchMaterials`, `listMaterials`, dan `listInventory`. Tipe `textC` ditambahkan di `packages/server/src/postgres-schema.ts`.
- `scripts/postgres-transfer.ts` kini menerima kolom generated khusus PostgreSQL yang tidak ada di sumber MySQL.

Migrasi berjalan di dalam transaksi Drizzle. Pada salinan dev, seluruhnya selesai dalam ~0,4 detik: `ADD COLUMN` 98 ms di bawah `ACCESS EXCLUSIVE`, dan build index 269 ms di bawah lock `SHARE` (menahan tulis ke `materials`). Untuk tabel sebesar ini, membangun index tanpa `CONCURRENTLY` masih dapat diterima.

Verifikasi pada salinan dev lewat fungsi aplikasi asli: hasil lama dan baru identik untuk 10 kata uji, termasuk `CAFE 100%_` yang mencocokkan `Café 100%_`. `searchMaterials` untuk dua kata selesai dalam 2,1 ms, dan plan memakai `Bitmap Index Scan on materials_search_trgm_idx`.

**Mengapa lebih cepat.** Index GIN trigram memecah teks menjadi trigram dan menjawab `LIKE '%x%'` dengan bitmap index scan. Pada uji dev hanya 6 baris yang dibaca, ditambah recheck deterministik `memcmp`.

**Rollback.** `DROP INDEX CONCURRENTLY materials_search_trgm_idx; ALTER TABLE materials DROP COLUMN search_text;`

## H2. Collation `plant_ci` pada kolom ID, kunci, hash, dan token — High

**Masalah.** Setiap perbandingan, hash, dan sort pada kolom `plant_ci` melewati ICU. Join hash, misalnya, harus membuat sort key ICU untuk setiap baris. Dokumentasi PostgreSQL 18 (§23.2.2.4) menyebut collation nondeterministik membawa penalti performa dan mematikan deduplikasi B-tree. Akibat yang terukur di dev:

- `drawings ⋈ drawing_revisions` pada ID (1.452 baris): 4,7 ms → 1,0 ms setelah `"C"`.
- Peta Bag Filter `562-BF1`: 18,3 ms → 7,5 ms hanya dengan mengganti collation.
- `GROUP BY equipment_code` atas 25 ribu baris: 11,8 ms, padahal seq scan-nya 0,75 ms.
- Deduplikasi B-tree aktif lagi: `batch_position_unique` 3,2 → 2,0 MB, `installation_position_time_idx` 2,5 → 1,6 MB.
- Kolom `plant_ci` tidak bisa dipakai untuk regex (`nondeterministic collations are not supported for regular expressions`).

Membandingkan ID tanpa membedakan huruf tidak berguna. UUID dibuat dalam huruf kecil (`randomUUID`, termasuk ID pengguna Better Auth), hash hex juga huruf kecil, dan kunci login di-hash dari email yang sudah di-`toLowerCase()` (`auth-core/src/index.ts:479`). Semua ID material di dev berbentuk UUID huruf kecil. Token sesi kini dicocokkan tanpa membedakan huruf. Itu bukan celah yang nyata, tetapi juga bukan perilaku yang diinginkan.

**Perbaikan.** Ubah kolom ID/kunci/hash/token ke `"C"`. Pertahankan `plant_ci` untuk teks yang diketik atau dicari manusia dan untuk keunikan yang memang case-insensitive: `users.email`, nama, `materials.mmid`, `locations.name`, `drawings.number`/`number_active`, `hac`, `wo`, `reason`, dan sejenisnya. Kolom status/enum juga dibiarkan untuk tahap ini. Manfaatnya kecil, dan `drawing_revisions.status` dipakai oleh kolom generated `revision_active`, yang memblokir `ALTER TYPE`.

PG 18 menolak FK yang satu sisinya bercollation nondeterministik dan sisi lainnya berbeda (`If either collation is nondeterministic, then both collations have to be the same`). Karena itu skrip berikut melepas FK terkait, mengubah semua kolom satu tabel dalam satu `ALTER TABLE` (index dibangun ulang sekali, tanpa rewrite tabel), lalu memasang FK kembali. Kalau daftar kolom hanya memuat satu sisi FK, pemasangan ulang gagal dan seluruh transaksi batal. Itu jaring pengaman yang disengaja.

Waktu di dev: auth 33 ms, bag 133 ms, consumables 82 ms, drawings 75 ms. Skrip memegang `ACCESS EXCLUSIVE` selama transaksi, jadi jalankan di jendela deploy. Rollback memakai file yang sama dengan `-v target=public.plant_ci`. Konversi maju dan mundur sudah diuji; jumlah FK tetap.

```sql
-- psql -X -v ON_ERROR_STOP=1 -d plant_<db> -f set-collation.sql                          (ke "C")
-- psql -X -v ON_ERROR_STOP=1 -v target=public.plant_ci -d plant_<db> -f set-collation.sql (rollback)
\if :{?target} \else \set target '"C"' \endif
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION pg_temp.set_collation(cols text[], target regcollation) RETURNS void LANGUAGE plpgsql AS $f$
DECLARE
  fk record;
  stmt text;
  restore text[] := '{}';
  missing text;
BEGIN
  IF cols IS NULL THEN RAISE EXCEPTION 'Database % tidak dikenal.', current_database(); END IF;
  SELECT string_agg(c, ', ') INTO missing FROM unnest(cols) c
  WHERE NOT EXISTS (SELECT 1 FROM pg_attribute a
                    WHERE a.attrelid = to_regclass(split_part(c, '.', 1))
                      AND a.attname = split_part(c, '.', 2) AND NOT a.attisdropped);
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'Kolom tidak ditemukan: %', missing; END IF;

  -- 1. Lepas FK yang menyentuh kolom ini (PG 18 menolak FK lintas collation bila salah satunya nondeterministik).
  FOR fk IN
    SELECT k.conrelid::regclass AS tbl, k.conname, pg_get_constraintdef(k.oid) AS def
    FROM pg_constraint k
    WHERE k.contype = 'f' AND k.connamespace = 'public'::regnamespace
      AND EXISTS (
        SELECT 1 FROM unnest(k.conkey || k.confkey) WITH ORDINALITY AS u(attnum, n)
        JOIN pg_attribute a
          ON a.attrelid = CASE WHEN u.n <= cardinality(k.conkey) THEN k.conrelid ELSE k.confrelid END
         AND a.attnum = u.attnum
        WHERE a.attrelid::regclass::text || '.' || a.attname = ANY (cols))
  LOOP
    restore := restore || format('ALTER TABLE %s ADD CONSTRAINT %I %s', fk.tbl, fk.conname, fk.def);
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', fk.tbl, fk.conname);
  END LOOP;

  -- 2. Satu ALTER TABLE per tabel: index tiap tabel dibangun ulang sekali, tabel tidak ditulis ulang.
  FOR stmt IN
    SELECT format('ALTER TABLE %I %s', split_part(c, '.', 1),
                  string_agg(format('ALTER COLUMN %I TYPE %s COLLATE %s', a.attname,
                                    format_type(a.atttypid, a.atttypmod), target), ', '))
    FROM unnest(cols) c
    JOIN pg_attribute a ON a.attrelid = split_part(c, '.', 1)::regclass AND a.attname = split_part(c, '.', 2)
    GROUP BY split_part(c, '.', 1)
  LOOP
    EXECUTE stmt;
  END LOOP;

  -- 3. Pasang lagi FK; gagal (transaksi batal) bila hanya satu sisi FK yang diubah.
  FOREACH stmt IN ARRAY restore LOOP EXECUTE stmt; END LOOP;
END $f$;

SELECT pg_temp.set_collation(CASE current_database()
  WHEN 'plant_auth' THEN ARRAY[
    'accounts.id', 'accounts.account_id', 'accounts.provider_id', 'accounts.user_id',
    'app_grants.user_id', 'app_grants.app_id', 'applications.id',
    'auth_audit.id', 'auth_audit.actor_id', 'auth_audit.target_id', 'data_migrations.id',
    'login_attempts.attempt_key', 'sessions.id', 'sessions.token', 'sessions.user_id',
    'users.id', 'verifications.id']
  WHEN 'plant_bag_filter' THEN ARRAY[
    'equipment.code', 'coordinates.equipment_code', 'coordinates.side',
    'replacement_batches.id', 'replacement_batches.equipment_code', 'replacement_batches.actor_id',
    'replacement_batches.idempotency_key', 'replacement_batches.request_hash',
    'installations.batch_id', 'installations.equipment_code', 'installations.side',
    'batch_cancellations.batch_id', 'batch_cancellations.actor_id',
    'batch_cancellations.idempotency_key', 'batch_cancellations.request_hash',
    'bag_audit.id', 'bag_audit.batch_id', 'bag_audit.equipment_code', 'bag_audit.actor_id',
    'data_migrations.id']
  WHEN 'plant_consumables' THEN ARRAY[
    'catalog_imports.checksum', 'locations.id', 'materials.id',
    'inventory.id', 'inventory.material_id', 'inventory.location_id',
    'stock_documents.id', 'stock_documents.location_id', 'stock_documents.actor_id',
    'stock_movements.id', 'stock_movements.document_id', 'stock_movements.inventory_id',
    'stock_movements.material_id', 'stock_movements.location_id', 'stock_movements.actor_id',
    'stock_idempotency.id', 'stock_idempotency.actor_id', 'stock_idempotency.request_key',
    'stock_idempotency.payload_hash', 'stock_idempotency.movement_id', 'stock_idempotency.document_id',
    'consumables_audit.id', 'consumables_audit.actor_id', 'consumables_audit.target_id']
  WHEN 'plant_drawings' THEN ARRAY[
    'drawings.id', 'drawings.discipline_id', 'drawings.owner_id', 'drawings.uploader_id',
    'drawings.current_revision_id', 'drawings.released_revision_id', 'drawings.request_id',
    'drawings.voided_by_id', 'disciplines.id', 'drawing_hacs.drawing_id',
    'drawing_revisions.id', 'drawing_revisions.drawing_id', 'drawing_revisions.working_file_id',
    'drawing_revisions.issued_file_id', 'drawing_revisions.created_by_id',
    'drawing_revisions.submitted_by_id', 'drawing_revisions.cancelled_by_id',
    'drawing_files.id', 'drawing_files.storage_key', 'drawing_files.thumb_storage_key',
    'drawing_files.owner_id', 'drawing_files.parent_id',
    'approval_actions.id', 'approval_actions.revision_id', 'approval_actions.drawing_id',
    'approval_actions.actor_id', 'approval_actions.reviewed_file_id',
    'revision_approval_steps.id', 'revision_approval_steps.revision_id',
    'revision_approval_steps.assignee_id', 'revision_approval_steps.assigned_by_id',
    'drawing_requests.id', 'drawing_requests.requester_id', 'drawing_requests.reviewer_id',
    'drawing_requests.drafter_id', 'drawing_requests.drawing_id',
    'drawing_notifications.id', 'drawing_notifications.recipient_id', 'drawing_notifications.source_key',
    'drawing_idempotency.id', 'drawing_idempotency.actor_id', 'drawing_idempotency.request_key',
    'drawing_idempotency.target_id',
    'drawing_audit.id', 'drawing_audit.actor_id', 'drawing_audit.target_id', 'drawing_audit.drawing_id']
END, :'target');

COMMIT;
```

**Perubahan kode dan Drizzle.**

1. Di `packages/server/src/postgres-schema.ts`, tambahkan tipe kunci seperti `varchar` yang sudah ada, tetapi menghasilkan `varchar(n) COLLATE "C"`. Pakai tipe ini untuk kolom-kolom di atas di setiap `postgres-schema.ts`.
2. `drizzle-kit generate` biasa akan membuat `ALTER COLUMN … SET DATA TYPE` tanpa melepas FK, dan PG 18 menolaknya. Ubah schema dulu, lalu buat migrasi dengan `drizzle-kit generate --custom --config packages/<core>/drizzle.config.ts`. Isi migrasi itu dengan skrip di atas untuk daftar kolom database tersebut. Pastikan `generate` berikutnya kosong.
3. Risiko perilaku: perbandingan ID kini peka huruf. ID yang dikirim dalam huruf besar tidak akan cocok lagi. Validasi `^[0-9a-f-]{36}$` di Drawing sudah memaksa huruf kecil. `recordId` di consumables menerima huruf besar, tetapi data dev tidak punya ID seperti itu. Perbandingan antara kolom yang sudah diubah dan kolom yang belum (misalnya `x.id = y.nama`) akan gagal dengan _collation mismatch_. Pencarian di kode tidak menemukan pola itu, tetapi suite integrasi harus dijalankan sebelum rilis (lihat [Batasan audit](#batasan-audit)).

`plant_compressed_air` memakai collation default libc `en_US.utf8`. Collation ini deterministik, jadi deduplikasi dan hashing normal. Mengubahnya ke `"C"` hanya memberi untung kecil; lewati.

## M1. Drawing Library — Medium

Tiga masalah pada `listDrawings`/`libraryWhere` (`packages/drawings-core/src/drawings.ts:476–567`):

1. **Pencarian** `number|title|hac LIKE '%q%' OR EXISTS(drawing_hacs …)` memakai seq scan di bawah ICU: 18,3 ms untuk 1.452 drawing. Dengan kolom terlipat dan trigram (pola H1), waktunya menjadi 1,3 ms.
2. **Urutan.** `ORDER BY <sortTime> DESC NULLS LAST, id DESC` tidak cocok dengan index `(released_at, id)` atau `(updated_at, id)`. Pemindaian mundur index ASC menghasilkan `DESC NULLS FIRST`, sehingga setiap halaman di-sort penuh. Untuk `updated_at` (NOT NULL), cukup ganti kode ke `DESC` biasa; plan di dev langsung berubah menjadi `Index Only Scan Backward`. Untuk tab Released, index parsial di bawah menurunkan halaman pertama dari 4,7 ms ke 0,12 ms.
3. **Cursor** `sort < x OR (sort = x AND id < y)` tidak menjadi batas index. Planner memindai dari awal dan membuang baris; di dev ada `Rows Removed by Filter: 1411` pada halaman dalam, sama seperti `OFFSET`. Bentuk row-value `(sort, id) < (x, y)` menjadi `Index Cond` dan langsung melompat ke posisinya. Bentuk ini hanya benar bila kolom sort tidak NULL, jadi tambahkan `released_at IS NOT NULL` ke syarat tab Released.

```sql
-- Bagian A: lock singkat (dev: 24 ms + 5 ms). Memakai plant_fold dari H1; jalankan blok extension/fungsi H1 dulu.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE drawings ADD COLUMN IF NOT EXISTS search_text text COLLATE "C"
  GENERATED ALWAYS AS (public.plant_fold(coalesce(number, '') || ' ' || coalesce(title, '') || ' ' || hac)) STORED;
ALTER TABLE drawing_hacs ADD COLUMN IF NOT EXISTS hac_search text COLLATE "C"
  GENERATED ALWAYS AS (public.plant_fold(hac)) STORED;
COMMIT;

-- Bagian B: aman, autocommit.
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawings_search_trgm_idx ON drawings USING gin (search_text gin_trgm_ops);
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawing_hacs_search_trgm_idx ON drawing_hacs USING gin (hac_search gin_trgm_ops);
-- Saran HAC berawalan (drawings.ts:789/802): B-tree collation "C" melayani LIKE 'x%' sebagai range scan.
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawings_hac_search_idx ON drawings ((public.plant_fold(hac) COLLATE "C"));
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawing_hacs_hac_search_idx ON drawing_hacs (hac_search);
-- Tab Released: urutan dan predikat sama persis dengan query.
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawings_released_list_idx ON drawings (released_at DESC NULLS LAST, id DESC)
  WHERE voided_at IS NULL AND released_revision_id IS NOT NULL;
DROP INDEX CONCURRENTLY IF EXISTS drawings_released_idx;  -- digantikan index di atas
ANALYZE drawings; ANALYZE drawing_hacs;
```

Perubahan kode di `drawings.ts`:

```ts
// libraryWhere: pencarian
sql`(${drawings.searchText} LIKE plant_fold(${like}) OR EXISTS (SELECT 1 FROM drawing_hacs dh
     WHERE dh.drawing_id = ${drawings.id} AND dh.hac_search LIKE plant_fold(${like})))`
// tab released: tambahkan isNotNull(drawings.releasedAt)
// listDrawings: cursor row-value dan urutan yang cocok dengan index
where.push(sql`(${sortTime}, ${drawings.id}) < (${cursor.at}, ${cursor.id})`);
.orderBy(tab === 'released' ? sql`${sortTime} DESC NULLS LAST` : desc(sortTime), desc(drawings.id))
// saran HAC: plant_fold(hac) COLLATE "C" LIKE plant_fold(${prefix + '%'}) ORDER BY ekspresi yang sama
```

Pola yang sama berlaku untuk pencarian cepat di `summary.ts:275` dan cursor `drawingTimeline`/`auditList`/notifikasi. Cursor di tiga tempat terakhir aman diubah karena `created_at` NOT NULL.

## M2. Peta Bag Filter — Medium

Peta (`bag-core/src/index.ts:174`) dan insight (`insights.ts:103,244`) memilih pemasangan terakhir per posisi dengan `ROW_NUMBER() OVER (PARTITION BY side, compartment, col, row_no ORDER BY installed_at DESC, id DESC)`. Index `installation_position_time_idx` berurutan ASC, jadi seluruh riwayat equipment (5.652 baris untuk `562-BF1`) di-sort ulang di setiap request. Tabel ini tumbuh setiap kali bag diganti.

Index dengan urutan yang sama ditambah `INCLUDE (batch_id)` memberi _Index Only Scan_ (`Heap Fetches: 0`). WindowAgg memakai _run condition_ tanpa Sort. Waktunya 18,3 → 7,6 ms tanpa mengubah SQL, dan 3,6 ms bersama H2. Index baru juga menutup prefix FK komposit `installation_coordinate_fk` dan query riwayat per posisi (`index.ts:333`), jadi index lama bisa dihapus.

```sql
CREATE INDEX CONCURRENTLY IF NOT EXISTS installation_latest_idx ON installations
  (equipment_code, side, compartment, col, row_no, installed_at DESC, id DESC) INCLUDE (batch_id);
DROP INDEX CONCURRENTLY IF EXISTS installation_position_time_idx;
VACUUM (ANALYZE) installations;  -- visibility map untuk index-only scan
```

## M3. FK hilang di `plant_drawings` dan `plant_compressed_air` — Medium (integritas)

Migrasi MySQL Drawing dan Compressed Air tidak pernah membuat FK; baseline PostgreSQL mewarisinya. Integritas relasi drawing ↔ revisi ↔ file kini hanya dijaga kode aplikasi dan YOLO Workbench. FK di PostgreSQL tidak otomatis membuat index di sisi pereferensi. Kolom pereferensi di bawah sudah punya index, kecuali dua kolom revisi di `drawings`, yang ditambahkan di sini.

Drawing disisipkan sebelum revisinya (`drawings.ts:130→148`), dan YOLO menghapus revisi sebelum drawing (`yolo.ts:263→273`). Karena itu FK `drawings → drawing_revisions` harus `DEFERRABLE INITIALLY DEFERRED` (dicek saat commit). `NOT VALID` hanya mengambil lock sesaat. `VALIDATE` memakai `SHARE UPDATE EXCLUSIVE` dan tidak memblokir tulis. Semua cek yatim di dev bernilai 0, dan seluruh DDL di bawah lolos di salinan dev.

```sql
-- 1. Cek yatim di produksi; semua harus 0 sebelum VALIDATE.
SELECT 'revisions→drawings' AS rel, count(*) FROM drawing_revisions r WHERE NOT EXISTS (SELECT 1 FROM drawings d WHERE d.id = r.drawing_id)
UNION ALL SELECT 'drawings.current→revisions', count(*) FROM drawings d WHERE d.current_revision_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM drawing_revisions r WHERE r.id = d.current_revision_id)
UNION ALL SELECT 'drawings.released→revisions', count(*) FROM drawings d WHERE d.released_revision_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM drawing_revisions r WHERE r.id = d.released_revision_id)
UNION ALL SELECT 'drawings→disciplines', count(*) FROM drawings d WHERE d.discipline_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM disciplines x WHERE x.id = d.discipline_id)
UNION ALL SELECT 'hacs→drawings', count(*) FROM drawing_hacs h WHERE NOT EXISTS (SELECT 1 FROM drawings d WHERE d.id = h.drawing_id)
UNION ALL SELECT 'actions→revisions', count(*) FROM approval_actions a WHERE NOT EXISTS (SELECT 1 FROM drawing_revisions r WHERE r.id = a.revision_id)
UNION ALL SELECT 'steps→revisions', count(*) FROM revision_approval_steps s WHERE NOT EXISTS (SELECT 1 FROM drawing_revisions r WHERE r.id = s.revision_id);

-- 2. Index untuk sisi pereferensi yang belum ada (autocommit).
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawings_current_revision_idx ON drawings (current_revision_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawings_released_revision_idx ON drawings (released_revision_id)
  WHERE released_revision_id IS NOT NULL;

-- 3. FK tanpa memindai tabel, lalu validasi tanpa memblokir tulis.
ALTER TABLE drawing_revisions ADD CONSTRAINT drawing_revisions_drawing_fk
  FOREIGN KEY (drawing_id) REFERENCES drawings(id) NOT VALID;
ALTER TABLE drawings ADD CONSTRAINT drawings_current_revision_fk
  FOREIGN KEY (current_revision_id) REFERENCES drawing_revisions(id) DEFERRABLE INITIALLY DEFERRED NOT VALID;
ALTER TABLE drawings ADD CONSTRAINT drawings_released_revision_fk
  FOREIGN KEY (released_revision_id) REFERENCES drawing_revisions(id) DEFERRABLE INITIALLY DEFERRED NOT VALID;
ALTER TABLE drawings ADD CONSTRAINT drawings_discipline_fk
  FOREIGN KEY (discipline_id) REFERENCES disciplines(id) NOT VALID;
ALTER TABLE drawing_hacs ADD CONSTRAINT drawing_hacs_drawing_fk
  FOREIGN KEY (drawing_id) REFERENCES drawings(id) NOT VALID;
ALTER TABLE approval_actions ADD CONSTRAINT approval_actions_revision_fk
  FOREIGN KEY (revision_id) REFERENCES drawing_revisions(id) NOT VALID;
ALTER TABLE revision_approval_steps ADD CONSTRAINT revision_approval_steps_revision_fk
  FOREIGN KEY (revision_id) REFERENCES drawing_revisions(id) NOT VALID;

ALTER TABLE drawing_revisions VALIDATE CONSTRAINT drawing_revisions_drawing_fk;
ALTER TABLE drawings VALIDATE CONSTRAINT drawings_current_revision_fk;
ALTER TABLE drawings VALIDATE CONSTRAINT drawings_released_revision_fk;
ALTER TABLE drawings VALIDATE CONSTRAINT drawings_discipline_fk;
ALTER TABLE drawing_hacs VALIDATE CONSTRAINT drawing_hacs_drawing_fk;
ALTER TABLE approval_actions VALIDATE CONSTRAINT approval_actions_revision_fk;
ALTER TABLE revision_approval_steps VALIDATE CONSTRAINT revision_approval_steps_revision_fk;
```

Semua FK di atas memakai `ON DELETE NO ACTION`, sama dengan perilaku aplikasi sekarang yang menghapus anak secara eksplisit. `CASCADE` tidak disarankan pada data dokumen terkendali. Urutan terhadap H2 bebas: kedua sisi setiap FK ini ada di daftar kolom H2, jadi skrip H2 melepas dan memasangnya kembali. Compressed Air memakai pola yang sama: `cas_readings.session_id → cas_sessions`, `cas_readings.equipment_id → cas_equipment`, `cas_equipment.area_id → cas_areas`, `cas_breakdowns.equipment_id → cas_equipment`, `cas_watchlist_updates.watchlist_id → cas_watchlist`, `cas_import_rows.batch_id → cas_import_batches`. Mulai dengan cek yatim dan baca dulu urutan hapus di `imports.ts:499` dan `inspection.ts:525`.

## L1. Kolom FK tanpa index — Low

MySQL InnoDB membuat index pada kolom FK secara otomatis; PostgreSQL tidak. Tanpa index, setiap `DELETE`/`UPDATE` pada baris induk memindai seluruh tabel anak. Contohnya penghapusan batch melalui `ON DELETE SET NULL` di `bag_audit`, atau YOLO yang menghapus `stock_idempotency` per `movement_id`/`document_id` (`consumables-core/src/yolo.ts:257–593`). Tabelnya masih kecil, jadi dampaknya rendah, tetapi tabel audit dan idempotensi terus tumbuh.

```sql
-- plant_bag_filter
CREATE INDEX CONCURRENTLY IF NOT EXISTS bag_audit_batch_idx ON bag_audit (batch_id) WHERE batch_id IS NOT NULL;
-- plant_consumables
CREATE INDEX CONCURRENTLY IF NOT EXISTS stock_movements_inventory_idx ON stock_movements (inventory_id);
CREATE INDEX CONCURRENTLY IF NOT EXISTS stock_idempotency_movement_idx ON stock_idempotency (movement_id)
  WHERE movement_id IS NOT NULL;
CREATE INDEX CONCURRENTLY IF NOT EXISTS stock_idempotency_document_idx ON stock_idempotency (document_id)
  WHERE document_id IS NOT NULL;
-- plant_auth
CREATE INDEX CONCURRENTLY IF NOT EXISTS app_grants_app_idx ON app_grants (app_id);
-- plant_drawings: notifikasi belum dibaca (notifications.ts:62,78)
CREATE INDEX CONCURRENTLY IF NOT EXISTS drawing_notifications_unread_idx
  ON drawing_notifications (recipient_id, created_at DESC, id DESC) WHERE read_at IS NULL;
```

Index parsial `WHERE … IS NOT NULL` tetap melayani pemeriksaan FK (`= nilai` menyiratkan bukan NULL) dan lebih kecil dari index penuh.

## L2. Index yang tidak bisa dipakai — Low

B-tree dengan collation nondeterministik tidak bisa melayani `LIKE 'x%'`. Akibatnya beberapa index hanya menambah biaya tulis:

| Index                                                     | Satu-satunya pemakaian di kode                        | Tindakan                                               |
| --------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------ |
| `document_hec_idx`                                        | `hec LIKE 'x%'` (`documents.ts:609`) dan `LIKE '%x%'` | Hapus                                                  |
| `document_wo_idx`                                         | `wo LIKE '%x%'` (`documents.ts:550`)                  | Hapus                                                  |
| `drawings_hac_idx`, `drawing_hacs_hac_idx`                | `hac LIKE 'x%'` (`drawings.ts:789,802`)               | Hapus setelah kode M1 memakai index `*_hac_search_idx` |
| `drawings_released_idx`, `installation_position_time_idx` | –                                                     | Digantikan index M1/M2                                 |

```sql
DROP INDEX CONCURRENTLY IF EXISTS document_hec_idx;
DROP INDEX CONCURRENTLY IF EXISTS document_wo_idx;
-- setelah kode M1 rilis:
DROP INDEX CONCURRENTLY IF EXISTS drawings_hac_idx;
DROP INDEX CONCURRENTLY IF EXISTS drawing_hacs_hac_idx;
```

Statistik dev terlalu sedikit untuk menilai index lain (server baru berjalan satu hari). Sebelum menghapus apa pun, periksa di produksi setelah beberapa minggu:

```sql
SELECT s.relname, s.indexrelname, s.idx_scan, pg_size_pretty(pg_relation_size(s.indexrelid)) AS size,
       (SELECT stats_reset FROM pg_stat_database WHERE datname = current_database()) AS since
FROM pg_stat_user_indexes s JOIN pg_index i ON i.indexrelid = s.indexrelid
WHERE NOT i.indisunique AND NOT i.indisprimary
ORDER BY s.idx_scan, pg_relation_size(s.indexrelid) DESC;
```

Catatan: pada tabel berisi ratusan baris, planner memang memilih seq scan, jadi `idx_scan = 0` di tabel kecil belum berarti index itu tidak berguna nanti.

## L3. `CHECK` pada kolom status/enum — Low (integritas)

Tidak ada `CHECK` pada `work_status`, `status`, `type`, `channel`, `kind`, dan kolom sejenis; nilainya hanya dijaga Zod. `CHECK` lebih tepat daripada enum native PostgreSQL karena nilai mudah ditambah atau dihapus tanpa `ALTER TYPE`, dan tidak ada cast di Drizzle. Contoh dengan nilai dari `contracts`; dua blok ini lolos di salinan dev.

```sql
-- plant_drawings (revisionStatuses, contracts/src/drawings-model.ts:10; work_status memakai himpunan yang sama)
ALTER TABLE drawings ADD CONSTRAINT drawings_work_status_ck CHECK (work_status IN
  ('draft','waiting_check','check_rejected','waiting_approval_1','approval_1_rejected',
   'waiting_approval_2','approval_2_rejected','completed','obsolete','cancelled')) NOT VALID;
ALTER TABLE drawings VALIDATE CONSTRAINT drawings_work_status_ck;
ALTER TABLE drawing_revisions ADD CONSTRAINT drawing_revisions_status_ck CHECK (status IN
  ('draft','waiting_check','check_rejected','waiting_approval_1','approval_1_rejected',
   'waiting_approval_2','approval_2_rejected','completed','obsolete','cancelled')) NOT VALID;
ALTER TABLE drawing_revisions VALIDATE CONSTRAINT drawing_revisions_status_ck;
-- plant_consumables (contracts/src/consumables.ts:81, 301)
ALTER TABLE stock_movements ADD CONSTRAINT stock_movements_type_ck
  CHECK (type IN ('opening','receipt','issue','return','adjustment')) NOT VALID;
ALTER TABLE stock_movements VALIDATE CONSTRAINT stock_movements_type_ck;
ALTER TABLE stock_documents ADD CONSTRAINT stock_documents_channel_ck CHECK (channel IN ('self','cashier')) NOT VALID;
ALTER TABLE stock_documents VALIDATE CONSTRAINT stock_documents_channel_ck;
```

Lanjutkan dengan pola yang sama untuk kolom status lain. Daftar nilai harus diambil dari konstanta di `packages/contracts`, bukan dari data, supaya nilai yang sah tetapi belum pernah muncul tidak tertolak.

## L4. Timeout untuk runtime role — Low

Pool (`packages/server/src/postgres.ts:11`) tidak memasang `statement_timeout` maupun `idle_in_transaction_session_timeout`. Transaksi yang tertinggal terbuka (misalnya karena bug atau request yang macet) menahan lock baris `FOR UPDATE` dan menghambat VACUUM membersihkan dead tuple di seluruh cluster. I/O storage Drawing sudah berada di luar transaksi (`files.ts:153–166`), jadi nilai berikut aman. Nilai berlaku untuk koneksi baru; pool `pg` menutup koneksi menganggur setelah 10 detik secara default.

```sql
-- Sebagai superuser postgres. Jangan pasang pada plant_migrate dan plant_backup (pg_dump bisa lama).
ALTER ROLE plant_auth           SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE plant_bag            SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE plant_consumables    SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE plant_drawings       SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE plant_compressed_air SET idle_in_transaction_session_timeout = '60s';
ALTER ROLE plant_auth           SET statement_timeout = '30s';
ALTER ROLE plant_bag            SET statement_timeout = '30s';
ALTER ROLE plant_consumables    SET statement_timeout = '30s';
ALTER ROLE plant_drawings       SET statement_timeout = '30s';
ALTER ROLE plant_compressed_air SET statement_timeout = '30s';
```

Periksa dulu skrip impor (`consumables:import*`, impor CAS) yang memakai URL runtime: setiap statement harus selesai dalam 30 detik, dan tidak boleh ada jeda lebih dari 60 detik di dalam transaksi.

## L5–L7. Perbaikan kecil

- **L5. Pencarian riwayat Bag Filter** (`bag-core/src/index.ts:257–260`, `insights.ts:35`). `EXISTS` membangun label posisi untuk setiap pemasangan lalu mencocokkannya dengan `COLLATE plant_ci LIKE`. Mengganti pembandingnya menjadi `lower(<label>) COLLATE "C" LIKE lower($q)` menurunkan waktu dari 9,0 ke 3,7 ms per equipment. Label berasal dari konfigurasi ASCII, jadi pelipatan aksen tidak diperlukan.
- **L6. Lock per baris saat membuat dokumen stok** (`consumables-core/src/documents.ts:203,217`). Material dan inventory dikunci satu per satu dalam urutan yang konsisten (aman dari deadlock), tetapi itu berarti N+M round trip di dalam transaksi. `SELECT … WHERE id = ANY($1) ORDER BY id FOR UPDATE` mengunci dalam urutan yang sama (LockRows berada di atas Sort) dengan satu round trip per tabel.
- **L7. Observabilitas.** Tanpa `pg_stat_statements`, audit ini hanya bisa memakai data dev. Aktifkan dengan menambahkan `-c shared_preload_libraries=pg_stat_statements` ke `command` service `postgres` di `compose.yaml` (butuh restart PostgreSQL), lalu jalankan `CREATE EXTENSION pg_stat_statements;` sebagai `postgres`. Tuning memori (`shared_buffers`, `work_mem`) tidak berpengaruh selama total data di bawah 100 MB.

## Yang tidak disarankan

| Butir checklist                 | Temuan                                                                                                                                                                                                                                                                                         | Keputusan                                                                                                                                                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `VARCHAR(n)` → `TEXT`           | Di PostgreSQL keduanya memakai penyimpanan varlena yang sama; tidak ada beda performa. Memperbesar `n` hanya mengubah metadata, tanpa rewrite.                                                                                                                                                 | Biarkan. `n` berfungsi sebagai validasi terakhir di database.                                                                                                                                              |
| `TIMESTAMP` → `TIMESTAMPTZ`     | Semua kolom waktu sudah `timestamp(3) with time zone`, dan session memakai `timezone=UTC`. Tanggal bisnis sudah `date`.                                                                                                                                                                        | Tidak ada pekerjaan. Satu pengecualian kecil: `materials.source_date varchar(10)` menyimpan tanggal sebagai teks; ubah ke `date` bila suatu saat difilter.                                                 |
| `VARCHAR(36)` → `uuid` / UUIDv7 | `uuid` menghemat 21 byte per kunci dan membandingkan 16 byte biner. PG 18 menyediakan `uuidv7()` bawaan. Fragmentasi index akibat UUIDv4 acak tidak terukur pada tabel 25 ribu baris yang seluruhnya di memori. Konversi menyentuh setiap pasangan PK/FK, tipe Drizzle, regex Zod, dan cursor. | Kerjakan H2 dulu (mendapat sebagian besar keuntungan perbandingan). Pertimbangkan `uuid DEFAULT uuidv7()` untuk tabel baru, dan konversi tabel lama bila ada yang mendekati jutaan baris.                  |
| `TINYINT(1)` → `BOOLEAN`        | Semua flag sudah `boolean`.                                                                                                                                                                                                                                                                    | Tidak ada pekerjaan. `installations_id_nonnegative CHECK (id >= 0)` adalah tiruan `UNSIGNED`; tidak berbahaya.                                                                                             |
| `JSON` → `JSONB` + GIN          | Tidak ada kolom JSON. `details`, `response`, `summary`, `draft`, `issues` disimpan sebagai `text` dan tidak pernah dibaca dengan operator JSON di SQL (tidak ada `->>`, `::jsonb`). `text` lebih murah ditulis karena tidak di-parse.                                                          | Biarkan. Ubah ke `jsonb` (dengan `jsonb_path_ops` GIN) hanya bila ada query ke isinya.                                                                                                                     |
| `ENUM`                          | Tidak ada enum native; status disimpan sebagai `varchar`.                                                                                                                                                                                                                                      | Pakai `CHECK` (L3), bukan enum native.                                                                                                                                                                     |
| Partitioning / BRIN             | Tabel terbesar 25 ribu baris (5,6 tahun data bag) dan tumbuh sekitar 4–5 ribu baris per tahun. Partitioning menambah biaya planning dan mewajibkan kunci partisi di setiap constraint unik.                                                                                                    | Jangan sekarang. Pertimbangkan ketika tabel audit atau log mencapai puluhan juta baris atau membutuhkan retensi berbasis waktu (`DROP PARTITION`). BRIN baru berguna untuk tabel append-only berukuran GB. |
| Autovacuum / fillfactor         | Tabel yang sering di-update (`inventory`, `login_attempts`, `sessions`, `cas_sessions`) hanya berisi puluhan sampai ratusan baris. `n_dead_tup` di dev nol.                                                                                                                                    | Default sudah cukup. Bila `inventory` membesar, `fillfactor = 90` membantu HOT update karena kolom yang diubah (`quantity`, `version`) tidak di-index.                                                     |
| `OFFSET` pagination             | Tidak ditemukan; semua daftar sudah memakai cursor keyset.                                                                                                                                                                                                                                     | Hanya bentuk cursornya yang perlu diperbaiki (M1).                                                                                                                                                         |
| `ILIKE` tanpa `pg_trgm`         | `ILIKE` tidak dipakai; `LIKE` di bawah `plant_ci` yang berperan sebagai pencarian case-insensitive.                                                                                                                                                                                            | Ditangani di H1/M1.                                                                                                                                                                                        |
| Transaksi panjang               | Upload storage berada di luar transaksi; transaksi berisi lock baris dan tulis singkat.                                                                                                                                                                                                        | Tambahkan pagar pengaman (L4).                                                                                                                                                                             |

Satu hal di luar checklist untuk dicatat: tabel idempotensi tidak punya retensi. `drawing_idempotency` menyimpan seluruh body respons, dan `stock_idempotency` bahkan tidak punya `created_at`, sehingga tidak bisa dibersihkan berdasarkan umur. Belum mendesak (1.452 baris). Kebijakan retensinya perlu diputuskan sebelum ada pembersihan otomatis.

## Rollout

1. **Kapan saja, tanpa deploy kode:** index `CONCURRENTLY` di M2 dan L1, `DROP INDEX` pertama di L2, `ALTER ROLE` di L4. Lalu cerminkan perubahan di schema Drizzle dengan migrasi `IF NOT EXISTS`.
2. **Deploy pencarian:** jalankan bagian A H1/M1 (lock < 0,1 detik), bagian B (`CONCURRENTLY`), lalu deploy perubahan kode H1/M1. Kolom baru tidak mengganggu kode lama. Bagian A bersifat transaksional, jadi boleh menjadi migrasi Drizzle custom. Bagian B harus lewat `psql`.
3. **Jendela deploy:** H2 per database, bersamaan dengan rilis yang membawa tipe kolom baru di schema Drizzle. Jalankan suite integrasi lebih dulu.
4. **Setelah H2:** cek yatim lalu FK di M3, `CHECK` di L3, dan `DROP INDEX` HAC lama di L2.

Setiap langkah bisa dibalik: `DROP INDEX CONCURRENTLY`, `DROP COLUMN search_text`, `set-collation.sql -v target=public.plant_ci`, `DROP CONSTRAINT`.

## Batasan audit

- Angka berasal dari dev (Docker Desktop) dengan data yang setara produksi (1.452 drawing legacy, 15.614 material, 25.293 pemasangan bag). Produksi belum diukur; aktifkan L7 untuk itu.
- Suite integrasi dan E2E tidak dijalankan. README melarang menjalankannya di mesin ini selama project `plant-v2-test` masih ada. Implementasinya (lihat [Status implementasi](#status-implementasi)) diuji dengan memanggil fungsi aplikasi pada salinan database dev, bukan dengan suite integrasi.
- Daftar kolom H2 disusun dari nama dan pemakaian kolom. Perbandingan lintas kolom yang collation-nya berbeda hanya akan ketahuan saat runtime, jadi jalankan suite integrasi pada database yang sudah dikonversi sebelum rilis.
- Compressed Air belum berisi data di dev (0 pembacaan), sehingga query tren dan riwayatnya tidak diukur.
