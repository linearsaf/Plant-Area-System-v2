# Desain: integrasi Meilisearch dan halaman pengaturan Admin

> [!NOTE]
> **[HISTORICAL — BACKEND CONSOLIDATED TO RUST `plant-worker`]** Desain indeks, kebijakan typo, kamus sinonim, dan filter keamanan RBAC tetap berlaku, namun runtime `@plant/search-core` serta route API Node telah dikonsolidasikan sepenuhnya ke Rust `plant-worker` dan subcommand `plant-worker ops search` (lihat [ADR 0001](../../adr/0001-two-rust-binaries-modular-workspace.md) & [ADR 0005](../../adr/0005-retire-ts-core-packages-and-unify-rust-ops.md)).

Tanggal: 2026-12-15 · Cakupan: Consumable Room R22, Drawing Control, Global `Ctrl/Cmd+K` Portal, dan halaman pengaturan Admin (`/admin?tab=search`).

## Maksud dan tujuan

Pencarian saat ini memakai `pg_trgm` dan `LIKE` pada PostgreSQL, yang sudah cepat untuk pencocokan substring/kode eksak tetapi tidak menangani salah ketik (_typo_), sinonim istilah lapangan (misalnya `laher` vs `bearing`, `baut` vs `bolt`), atau penggabungan pencarian global lintas aplikasi dalam satu panggilan.

Perubahan ini memiliki lima tujuan:

1. **Pencarian toleran typo & sinonim istilah pabrik** pada teks deskriptif Consumable Room R22 dan Drawing Control.
2. **Global Quick Search (`Ctrl/Cmd+K`)** yang jauh lebih responsif melalui satu endpoint `GET /api/search` di Portal memakai `multiSearch` Meilisearch.
3. **Ketepatan mutlak pada kode industri** (`mmid`, nomor drawing, `hac`, `wo`, `hec`, nomor reservasi) agar salah ketik 1 digit tidak memunculkan part atau aset yang keliru.
4. **Degradasi halus (_soft dependency_):** jika Meilisearch mati, lambat (>800 ms), atau dinonaktifkan, seluruh fitur tetap berjalan melalui fallback PostgreSQL tanpa menjatuhkan `/health/ready`.
5. **Kontrol mandiri di Admin Portal (`/admin?tab=search`):** status kesehatan indeks, tombol reindex zero-downtime, kebijakan typo, kamus sinonim, dan pengaturan esensial Meilisearch yang persisten di PostgreSQL serta tercatat di audit.

## Non-goal

- Ekstraksi teks penuh dari isi file PDF Drawing (disiapkan sebagai Fase 2 terpisah jika dibutuhkan).
- Mengindeks Bag Filter dan Compressed Air Supply ke Meilisearch (keduanya bervolume data kecil dan tetap melalui `/api/discovery`).
- Mengekspos Meilisearch langsung ke browser atau Nginx publik.
- Mem-backup volume `meili-data` pada layanan `backup` harian (indeks bersifat _derived data_ dan dibangun ulang melalui `pnpm search:reindex`).
- Mengubah tata letak tampilan halaman list/pencarian di Consumables dan Drawings (integrasi bersifat _drop-in_ pada kontrak API yang ada).
- Mengizinkan pengeditan `filterableAttributes` atau `sortableAttributes` dari UI Admin (keduanya dikunci kode demi integritas filter keamanan RBAC).

## Anti-goal (gagal walau secara teknis jalan)

- Pencarian `561-BF-01` atau MMID `10045678` ikut mengembalikan `562-BF-01` atau `10045679` karena toleransi typo angka aktif.
- Daftar stok menampilkan saldo `quantity` atau status revisi drawing yang basi dari indeks saat transaksi baru saja terjadi.
- Pengguna non-admin atau drafter dapat melihat drawing WIP orang lain, drawing `void`, atau request di luar cakupannya melalui _filter injection_ pada query.
- Meilisearch mati menyebabkan transaksi PostgreSQL gagal, kontainer app gagal readiness check (`/health/ready`), atau UI menampilkan pesan error di console.
- Container Meilisearch menyebabkan OOM pada VPS `tq-cmms.com` (total RAM ~8,7 GiB berbagi dengan layanan lain).

## Kondisi saat ini

- **Global `Ctrl/Cmd+K`:** [`packages/ui/src/workspace.tsx`](../../../packages/ui/src/workspace.tsx) melakukan fan-out paralel ke `/consumables/api/discovery`, `/drawings/api/discovery`, `/bag-filter/api/discovery`, dan `/compressed-air/api/discovery`.
- **Consumables:** `packages/consumables-core/postgres-migrations/0001_material_search.sql` (kini di `services/migrations/consumables/`) memakai kolom `search_text` (`plant_fold`) dengan indeks `pg_trgm`; `packages/consumables-core/src/index.ts` dan `packages/consumables-core/src/documents.ts` (kini di `services/crates/plant-consumables/`) melayani `listMaterials`, `listInventory`, `searchMaterials`, `listDocuments`, dan `discovery`.
- **Drawings:** `packages/drawings-core/src/postgres-schema.ts` memakai `search_text` dan `drawing_hacs.hac_search` dengan indeks `pg_trgm`; `packages/drawings-core/src/drawings.ts`, `packages/drawings-core/src/requests.ts`, dan `packages/drawings-core/src/summary.ts` (kini di `services/crates/plant-drawings/`) melayani `listDrawings`, `listRequests`, dan `drawingsDiscovery`.
- **Gateway & Keamanan:** [`infra/nginx/default.conf.template`](../../../infra/nginx/default.conf.template) merutekan `/api/` ke `portal_upstream` dengan `auth_request /_verify_portal` serta memblokir akses eksternal ke `/consumables/internal` dan `/drawings/internal` dengan `404`.
- **Portal Admin:** [`apps/portal/app/admin/admin-console.tsx`](../../../apps/portal/app/admin/admin-console.tsx) mengelola tab `users`, `applications`, `audit`, dan `yolo`, dengan proxy `/api/admin/*` ke Auth melalui [`apps/portal/app/api/admin/[...path]/route.ts`](../../../apps/portal/app/api/admin/%5B...path%5D/route.ts).
- **Transfer & Monitoring:** `scripts/postgres-transfer.ts` (historis, sudah dihapus saat pensiun MySQL) memeriksa kesesuaian ketat daftar tabel MySQL legacy dengan PostgreSQL; [`.agents/skills/tq-cmms-ops/scripts/health-check.sh`](../../../.agents/skills/tq-cmms-ops/scripts/health-check.sh) memeriksa daftar container dan OOM pada VPS [`infra/deploy/compose.vps.yaml`](../../../infra/deploy/compose.vps.yaml).

## Pendekatan yang dipertimbangkan

### 1. Runtime & integrasi Rust

| Opsi            | Ringkasan                                                                                                                                        | Trade-off                                                                                                                            |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------ |
| **A (dipilih)** | Container resmi `getmeili/meilisearch:v1.60.1` (engine Rust + LMDB) di jaringan `private` + package `@plant/search-core` (`meilisearch@0.64.0`). | Tidak ada kompilasi Rust tambahan di Dockerfile/VPS; mengikuti pola sidecar `drawings-renderer`; seluruh bisnis tetap di TypeScript. |
| B               | `getmeili/meilisearch` + sidecar indexer Rust baru (`services/search-indexer`) terhubung langsung ke DB.                                         | Menambah kompilasi Rust baru dan duplikasi logika domain TS↔Rust.                                                                    |
| C               | Menanamkan crate `milli` langsung ke custom service Rust.                                                                                        | Biaya perawatan tinggi terhadap API internal `milli` yang tidak stabil.                                                              |

### 2. Topologi Global `Ctrl/Cmd+K`

| Opsi            | Ringkasan                                                                                                                                                                              | Trade-off                                                                                                |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| **A (dipilih)** | Endpoint tunggal `GET /api/search` di Portal (1× `multiSearch` Meilisearch untuk Consumables + Drawings, fallback ke `/api/discovery`); Bag Filter & CAS tetap lewat `/api/discovery`. | Menjaga batas domain dan meminimalkan indeks untuk data kecil sambil mempercepat domain terbesar.        |
| B               | Indeks semua 4 domain ke Meilisearch.                                                                                                                                                  | Tambah kompleksitas sinkronisasi untuk 6 equipment Bag Filter & aset CAS yang sudah sangat ringan di PG. |
| C               | Pertahankan fan-out `/api/discovery` penuh tanpa `/api/search`.                                                                                                                        | Tetap butuh 2–4 round-trip HTTP per ketikan `Ctrl/Cmd+K`.                                                |

### 3. Sinkronisasi PostgreSQL → Meilisearch

| Opsi            | Ringkasan                                                                                                                                                                                                            | Trade-off                                                                                    |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| **A (dipilih)** | Tabel `search_outbox` di DB `plant_consumables` & `plant_drawings` (atomik dalam transaksi) + in-process batch flusher (`FOR UPDATE SKIP LOCKED`, debounce 150 ms, sweeper 30 dtk, backoff) + `pnpm search:reindex`. | Tahan terhadap restart/gangguan Meilisearch tanpa message broker eksternal (Redis/RabbitMQ). |
| B               | Push best-effort langsung setelah commit tanpa outbox.                                                                                                                                                               | Mutasi saat Meilisearch restart/sibuk hilang sampai reindex manual.                          |
| C               | Polling berkala berbasis `updated_at`.                                                                                                                                                                               | Ada jeda visibilitas dan tidak menangkap hard delete (YOLO) tanpa tombstones.                |

### 4. Penyimpanan pengaturan Admin & reindex lintas layanan

- Konfigurasi Admin disimpan di tabel **`plant_auth.search_settings`** (dengan `version` untuk _optimistic locking_ dan pencatatan ke `auth_audit`), bukan hanya di LMDB Meilisearch. Alasannya: volume `meili-data` adalah data turunan yang dapat dihapus saat upgrade versi Meilisearch, sehingga seluruh kebijakan typo, sinonim, dan pengaturan esensial tetap bertahan dan otomatis diterapkan ulang oleh `pnpm search:reindex`.
- Portal tetap **tidak** diberi kredensial database `consumables` atau `drawings`. Untuk memicu reindex atau membaca jumlah antrean `search_outbox`, Portal memanggil endpoint internal `/consumables/internal/search/*` dan `/drawings/internal/search/*` melalui jaringan `private` dengan header `X-Plant-Service-Token`, menggunakan PostgreSQL advisory lock agar reindex tidak berjalan bersamaan.

## Arsitektur sistem

### 1. Topologi layanan & alur pencarian

```mermaid
flowchart LR
    Browser["Browser (UI Shell dan Halaman App)"]
    Nginx["Nginx Gateway (auth_request dan Identity)"]
    Portal["Portal Next.js (/api/search dan /api/admin/search)"]
    AuthSvc["Auth Service (plant_auth.search_settings dan auth_audit)"]
    Cons["Consumables Next.js (/consumables/api dan /internal/search)"]
    Draw["Drawings Next.js (/drawings/api dan /internal/search)"]
    BagCas["Bag Filter dan CAS (/api/discovery)"]
    Meili["Meilisearch v1.60.1 (Rust / LMDB, private:7700)"]
    PG["PostgreSQL 18 (Source of Truth dan pg_trgm fallback)"]

    Browser --> Nginx
    Nginx --> Portal
    Nginx --> Cons
    Nginx --> Draw
    Nginx --> BagCas

    Portal -- "multiSearch (timeout 800 ms)" --> Meili
    Portal -- "simpan/baca config dan audit" --> AuthSvc
    Portal -- "X-Plant-Service-Token (reindex/outbox)" --> Cons
    Portal -- "X-Plant-Service-Token (reindex/outbox)" --> Draw
    Portal -. "engine: fallback ke /api/discovery" .-> Browser
    Cons -- "cari ID (q terisi)" --> Meili
    Cons -- "hydrate stok live / browse / fallback" --> PG
    Draw -- "cari ID (q terisi)" --> Meili
    Draw -- "hydrate revisi live / browse / fallback" --> PG
    BagCas --> PG
```

### 2. Sinkronisasi transaksional (`search_outbox`)

```mermaid
sequenceDiagram
    participant App as App Core (consumables / drawings)
    participant PG as PostgreSQL (DB Domain)
    participant Flusher as In-Process Outbox Flusher
    participant Meili as Meilisearch (private:7700)

    App->>PG: BEGIN TX
    App->>PG: Mutasi bisnis + INSERT search_outbox (entity_type, entity_id, op)
    App->>PG: COMMIT TX
    App-->>Flusher: scheduleFlush() (non-blocking, debounce 150 ms)
    Flusher->>PG: SELECT ... FROM search_outbox FOR UPDATE SKIP LOCKED LIMIT 100
    Flusher->>PG: Hydrate dokumen terbaru per entity_id
    alt Meilisearch tersedia
        Flusher->>Meili: addDocuments / deleteDocuments (batch)
        Meili-->>Flusher: 202 Task Enqueued
        Flusher->>PG: DELETE FROM search_outbox WHERE id = ANY(processed)
    else Meilisearch gagal / timeout
        Flusher->>PG: UPDATE attempts = attempts + 1, next_attempt_at = now + backoff
        Note over Flusher: Sweeper periodik (30 dtk) mencoba ulang otomatis
    end
```

## Desain indeks Meilisearch & keamanan scope

Semua definisi indeks, pengaturan default, dan pembangun filter berada terpusat di `@plant/search-core`.

### 1. `consumables_materials` (PK: `id`)

- **Dokumen:** `id`, `mmid`, `commonName`, `aliases`, `description`, `category`, `rack`, `active`, `critical`, `inStock`, `inventoryActive`. Kolom `quantity` sengaja **tidak** diindeks agar transaksi stok tidak membanjiri indexer.
- **Default `searchableAttributes`:** `['mmid', 'commonName', 'aliases', 'description', 'category', 'rack']`.
- **`filterableAttributes` (dikunci kode):** `['active', 'critical', 'category', 'inStock', 'inventoryActive']`.
- **`sortableAttributes` (dikunci kode):** `['mmid']`.
- **Kebijakan typo:** `disableOnNumbers: true`, `disableOnAttributes: ['mmid', 'rack']`, `minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 }`.
- **Strategi query `listInventory` (`q` terisi):** Meilisearch memfilter `inStock = true` (+ `inventoryActive`, `category`, `critical`) untuk mengambil maksimal 500 `id` terurut relevansi, lalu PostgreSQL melakukan hydrate aktual beserta filter live `availability` (`available`, `empty`, `uncounted`, `critical`) sambil mempertahankan urutan relevansi via `ORDER BY array_position($ids, m.id)`.

### 2. `consumables_documents` (PK: `id`)

- **Dokumen:** `id`, `number`, `type`, `locationId`, `hec`, `wo`, `reservationNo`, `costCenter`, `requesterName`, `actorName`, `note`, `lineCount`, `createdAtMs`.
- **Default `searchableAttributes`:** `['number', 'wo', 'hec', 'reservationNo', 'costCenter', 'requesterName', 'actorName', 'note']`.
- **`filterableAttributes` (dikunci kode):** `['locationId', 'type', 'reservationNo', 'createdAtMs']`.
- **`sortableAttributes` (dikunci kode):** `['createdAtMs']`.
- **Kebijakan typo:** `disableOnNumbers: true`, `disableOnAttributes: ['number', 'wo', 'hec', 'reservationNo', 'costCenter']`.

### 3. `drawings` (PK: `id`)

- **Dokumen:** `id`, `number`, `title`, `hac`, `otherHacs`, `description`, `disciplineId`, `disciplineName`, `ownerId`, `ownerName`, `source`, `workStatus`, `currentRevisionNo`, `releasedRevisionNo`, `hasReleased`, `hasWip`, `voided`, `releasedAtMs`, `updatedAtMs`.
- **Default `searchableAttributes`:** `['number', 'hac', 'otherHacs', 'title', 'description', 'disciplineName', 'ownerName']`.
- **`filterableAttributes` (dikunci kode):** `['voided', 'hasReleased', 'hasWip', 'ownerId', 'ownerName', 'disciplineId', 'workStatus', 'currentRevisionNo', 'releasedRevisionNo', 'releasedAtMs', 'updatedAtMs']`.
- **`sortableAttributes` (dikunci kode):** `['releasedAtMs', 'updatedAtMs']`.
- **Kebijakan typo:** `disableOnNumbers: true`, `disableOnAttributes: ['number', 'hac', 'otherHacs']`.
- **Filter otorisasi (`Identity`):**
  - `wipScope === 'all'` → `voided = false`
  - `wipScope === 'own'` → `voided = false AND (hasReleased = true OR ownerId = "<actor.id>")`
  - `wipScope === 'none'` → `voided = false AND hasReleased = true`
  - Tab `void` pada `listDrawings` hanya dapat diakses bila `drawingsRole(actor) === 'admin'`.

### 4. `drawings_requests` (PK: `id`)

- **Dokumen:** `id`, `number`, `hac`, `description`, `purpose`, `status`, `requesterId`, `requesterName`, `drafterId`, `drafterName`, `updatedAtMs`.
- **Default `searchableAttributes`:** `['number', 'hac', 'description', 'purpose', 'requesterName', 'drafterName']`.
- **`filterableAttributes` (dikunci kode):** `['status', 'requesterId', 'drafterId', 'updatedAtMs']`.
- **`sortableAttributes` (dikunci kode):** `['updatedAtMs']`.
- **Kebijakan typo:** `disableOnNumbers: true`, `disableOnAttributes: ['number', 'hac']`.
- **Filter otorisasi:** mengikuti `requestScopes(actor)` (`all` / `requesterId = actor.id OR drafterId = actor.id` / `requesterId = actor.id`).

Semua nilai string pada filter Meilisearch wajib melalui helper `quoteMeiliString()` untuk mencegah _filter injection_.

### 5. Kamus sinonim bawaan (ID ↔ EN)

Dikelola terpisah untuk `consumables_materials` dan `drawings`, misalnya: `bearing` ↔ `laher, laker`, `bolt` ↔ `baut`, `nut` ↔ `mur`, `washer` ↔ `ring`, `gasket` ↔ `packing, paking`, `seal` ↔ `sil`, `hose` ↔ `selang`, `valve` ↔ `katup, kran`, `belt` ↔ `fanbelt, vbelt`, `compressor` ↔ `kompresor`, `bagfilter` ↔ `bag filter, dust collector`.

## Halaman pengaturan Admin (`/admin?tab=search`)

Tab **`Pencarian`** hanya tersedia bagi `identity.portalAdmin === true` dan memakai komponen `@plant/ui` yang ada:

1. **Status Kesehatan, Statistik Indeks & Aksi Reindex:** menampilkan status Meilisearch (`Sehat` / `Fallback PostgreSQL` / `Nonaktif`), versi engine, ukuran LMDB (`databaseSize`), task berjalan/gagal, dan antrean `search_outbox` di Consumables serta Drawings; tabel 4 indeks beserta tombol **Reindex indeks ini**, **Reindex semua indeks** (konfirmasi dialog), dan **Flush outbox sekarang**.
2. **Kebijakan Typo Tolerance:** toggle `enabled`, toggle `disableOnNumbers` (default aktif, ditandai rekomendasi), batas `minWordSizeForTypos` (`oneTypo`: default `4` rentang `3–10`; `twoTypos`: default `8` rentang `6–20`, `twoTypos >= oneTypo`), checklist `disableOnAttributes` dari whitelist field indeks, dan daftar `disableOnWords` (mis. `r22`, `hac`, `sac`, `cas`, `bf`).
3. **Kamus Sinonim (CRUD + Reset Default):** entri dua arah maupun satu arah untuk cakupan **Consumables (Material)** dan **Drawings**, pencarian daftar sinonim, validasi duplikat & batas maksimal **250 grup** per indeks, serta tombol **Pulihkan kamus bawaan**.
4. **Pengaturan Esensial Rekomendasi:**
   - Urutan prioritas `searchableAttributes` (dalam whitelist field indeks).
   - `stopWords` (default `dan, di, ke, dari, yang, untuk, pada, the, of, for, and, in`).
   - `separatorTokens` (default `-, /, ., _`) dan `nonSeparatorTokens` (opsional, mis. `+, #`).
   - `dictionary` istilah gabungan (default `o-ring, v-belt, u-bolt, bag-filter`).
   - `proximityPrecision` (`byWord` / `byAttribute`), `prefixSearch` (`indexingTime` / `disabled`).
   - Preset `rankingRules` (**Standar CMMS** vs **Prioritas Exactness**).
   - `searchCutoffMs` (default `250 ms`, rentang `50–2000 ms`), `queryTimeoutMs` (default `800 ms`, rentang `200–3000 ms`), dan `pagination.maxTotalHits` (default `1000`, rentang `100–5000`).
   - `filterableAttributes` dan `sortableAttributes` ditampilkan **read-only**.
5. **Sandbox Uji Pencarian Langsung:** pilih indeks (`consumables_materials` / `drawings`), ketik kueri uji, dan tampilkan 5 hit teratas beserta `processingTimeMs` langsung dari Meilisearch.

## Infrastruktur, batas VPS, dan operasional

- **Compose utama (`compose.yaml`):** service `meilisearch` (image `getmeili/meilisearch:v1.60.1` dipin ke SHA256 digest saat eksekusi) pada jaringan `private`, volume `meili-data:/meili_data`, `MEILI_ENV=production`, `MEILI_NO_ANALYTICS=true`, healthcheck `wget --no-verbose --tries=1 --spider http://127.0.0.1:7700/health || exit 1` (image Alpine tidak menyertakan `curl`). Tambahkan service job `search-ops` (`profiles: [ops]`) serta teruskan `MEILISEARCH_URL`, `MEILISEARCH_MASTER_KEY` ke `portal`, `consumables`, `drawings`, dan `CONSUMABLES_INTERNAL_URL` / `DRAWINGS_INTERNAL_URL` ke `portal`.
- **Anggaran VPS (`infra/deploy/compose.vps.yaml`):** `meilisearch` dibatasi `mem_limit: 512m`, `cpus: 0.5`, `MEILI_MAX_INDEXING_MEMORY: 192Mb`, `MEILI_MAX_INDEXING_THREADS: 1`; `search-ops` dibatasi `mem_limit: 512m`, `cpus: 0.5`.
- **Circuit breaker & readiness:** endpoint `/health/ready` seluruh aplikasi tetap mengabaikan status Meilisearch. Client `@plant/search-core` membuka circuit selama 15 detik setelah 3 kegagalan beruntun agar pengguna tidak menunggu timeout 800 ms berulang.
- **Kompatibilitas transfer & monitoring:** `search_settings` dan `search_outbox` dikecualikan sebagai tabel PostgreSQL-only di `scripts/postgres-transfer.ts`; `.agents/skills/tq-cmms-ops/scripts/health-check.sh` dan `health-check.test.py` diperbarui untuk memantau `meilisearch` dan `search-ops`.

## Pengujian

- **Unit (`pnpm test`):** validasi konfigurasi, skema Zod `SearchSettingsConfig`, kompilasi sinonim 1-arah & 2-arah, penguncian `filterableAttributes`/`sortableAttributes`, escape `quoteMeiliString`, seluruh kombinasi filter scope 6 role Drawings + Consumables, circuit breaker, dan search cursor.
- **Integrasi (`plant-v2-test`):** sinkronisasi outbox (create/update/void/discipline rename/YOLO delete), akurasi kode ketat vs typo/sinonim, live stock hydration pasca `consume`, isolasi scope antar role di `GET /api/search` & `listDrawings`, fallback saat Meilisearch mati, penyimpanan & re-apply setting Admin + audit trail + proteksi endpoint `/internal/search/*`, serta `pnpm search:reindex` idempotent.
- **Transfer & Regresi Ops:** `pnpm db:postgres:test`, `health-check.test.py`, `health-report.test.sh`, `pnpm typecheck`, dan `pnpm build`.
- **E2E (`tests/e2e/search.spec.ts`):** `Ctrl/Cmd+K` mencari typo & kode eksak, serta alur Admin `/admin?tab=search` (status, tambah sinonim, uji sandbox, reindex, pulihkan default).
