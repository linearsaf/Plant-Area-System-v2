# Retire TypeScript Core Packages, Node Ops, & Legacy Dependencies (Wave A–C) — Implementation Plan

> [!NOTE]
> **[COMPLETED — MERGED IN PR #68–#70 (`ea360e3`)]** Rencana implementasi Wave A–C ini telah selesai dieksekusi dan di-merge ke `main`. Seluruh `packages/*-core` dan dependency backend Node/ORM telah dipensiunkan; lihat [ADR 0005](../../adr/0005-retire-ts-core-packages-and-unify-rust-ops.md) untuk acuan arsitektur aktif.

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan wave-by-wave and task-by-task. Execute strictly as **3 sequential PRs** (PR 1: Wave A, PR 2: Wave B, PR 3: Wave C) after PR #67 merges into `main`. Every PR must leave CI 100% green on its own. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Menghapus seluruh sisa kode backend TypeScript (~22.094 baris di 6 `packages/*-core`, `packages/server/src/postgres*.ts`, 39 file SQL duplikat/MySQL, skrip mati, serta dependency `drizzle-orm`, `drizzle-kit`, `pg`, `mysql2`, `@aws-sdk/client-s3`, `meilisearch`, `sharp`, `@cantoo/pdf-lib`) dan menyatukan seluruh Ops CLI produksi serta integration test kritis ke dalam Rust `plant-worker`.

**Architecture:**

1. **Wave A (PR 1 — Zero-Risk Decoupling & Dead-Code Purge):** Memisahkan 5/5 `apps/*` dan `@plant/server` sepenuhnya dari `*-core`, `pg`, dan `drizzle-orm`; menghapus seluruh warisan MySQL (`mysql2`, `packages/*/migrations/`, `mysql-legacy` di CI, skrip transfer), skrip tak berpemakai, serta kode YOLO & worker-client fallback TS lama yang sudah digantikan Rust.
2. **Wave B (PR 2 — Unified Rust Ops CLI):** Memindahkan 6 Ops CLI produksi aktif (`drawings reconcile`, `drawings storage-copy`, `drawings import-legacy`, `search reindex`, `consumables reconcile`, `consumables import`) dan `seed-cas-dev` menjadi subcommand `plant-worker ops ...`, mengalihkan service Compose `drawings-ops` & `search-ops` ke `image: plant-worker` (menghapus image produksi `plant-tools` di VPS), dan memperbarui `.agents/skills/tq-cmms-ops`.
3. **Wave C (PR 3 — Rust Critical Integration Tests, Pure-HTTP E2E, & Full `*-core` Retirement):** Mem-porting skenario integrasi kritis (concurrency, transactional rollback, S3 driver, Meilisearch outbox/swap, Drizzle→`sqlx` bridge, auth limiter/`scrypt`→`argon2id`) ke `services/plant-worker/tests/`, mengganti helper fixture E2E & `test-gateway-recovery.ts`/`smoke-dev.ts`/`reset-test-data.ts` ke HTTP `plant-worker` + `docker exec postgres psql` + fixture biner JS ringan (tanpa `sharp`/`@cantoo/pdf-lib`), lalu menghapus total 6 `packages/*-core`, `packages/*/postgres-migrations/`, dan seluruh dependency ORM/DB/storage/media dari Node.

**Tech Stack:** Rust `1.100.1` (edition 2024), `sqlx` `0.8` (`tls-rustls`, runtime queries), `object_store` `0.11` (`aws` rustls + `LocalFileSystem`), `reqwest` (`rustls`), `csv`, `serde_json`, `sha2`, PostgreSQL `18.7`, Meilisearch `v1.60.1`, SeaweedFS S3 `4.51`, Next.js `16.4.6`, TypeScript `5.9.3`, Playwright, pnpm `12.14.0`.

**Spec & References:**

- Domain language: [GLOSSARY.md](../../../GLOSSARY.md)
- Architecture decisions:
  - [ADR 0001](../../adr/0001-two-rust-binaries-modular-workspace.md) — Two Rust binaries (`drawings-renderer` DB-free RO vs `plant-worker` modular backend)
  - [ADR 0004](../../adr/0004-ts-rs-contracts-and-storage-write-ownership.md) — `ts-rs` contract parity & storage write ownership
  - [ADR 0005](../../adr/0005-retire-ts-core-packages-and-unify-rust-ops.md) — Retire TS core packages and unify Rust ops & integration tests
- Drawing Control standardized terminology: `AGENTS.md` (_Drawing Control_, _Beranda_, _Admin sistem_, _Draft Review_, _Technical Check_, _Approval_, _Drafting SPV_, _Engineer (Checker)_, _Approver_, _Released Drawing_, _Legacy Drawing_, _Unggah Legacy_, _Buat drawing_).

## Global Constraints

1. **Zero `openssl-sys`:** `git grep -n 'openssl-sys' services/Cargo.lock` wajib selalu kosong.
2. **Sandbox boundary `drawings-renderer`:** Tidak pernah menambah `sqlx`, kredensial DB, atau write storage ke `services/drawings-renderer`.
3. **Runtime `sqlx` queries:** Semua query Rust tetap runtime (`sqlx::query` / `sqlx::query_as`) agar `docker build --target builder` deterministik tanpa DB aktif.
4. **Zero `ts-rs` drift:** Setelah setiap perubahan DTO Rust, `git diff --exit-code packages/contracts/src/generated` wajib kosong.
5. **Zero backend npm deps di target akhir Wave C:** Seluruh `package.json` (root, `apps/*`, `packages/*`) memiliki **0** referensi ke `drizzle-orm`, `drizzle-kit`, `pg`, `mysql2`, `@aws-sdk/client-s3`, `meilisearch`, `sharp`, `@cantoo/pdf-lib`, dan **0** package `packages/*-core`.
6. **Backward-compatible JSON CLI contracts:** Output JSON dari `plant-worker ops drawings reconcile` (event `drawings.reconcile`), `storage-copy` (`drawings.storage_copy`), `search reindex`/`status`, `consumables reconcile` (`stock.reconciliation`), dan `consumables import` wajib mempertahankan field & exit code yang dibaca `scripts/test-operations.ts` dan `.agents/skills/tq-cmms-ops`.
7. **Sequential PR discipline:** Wave A → PR 1 (merge), Wave B → PR 2 (merge), Wave C → PR 3 (merge). Setiap PR harus diverifikasi lokal (`cargo fmt`, `cargo clippy --workspace --all-targets -- -D warnings`, `cargo test --workspace --locked`, `pnpm typecheck`, `pnpm test`, `pnpm --filter "./apps/*" build`, Docker builds) sebelum push.
8. **Local dev runtime tetap jalan:** `scripts/dev.ts` (`pnpm dev:up` / `dev:smoke`) harus tetap berjalan mulus dengan `plant-tools:dev` sebagai runner `next dev` ringan (tanpa dependency DB/ORM) di `.deploy/dev/compose.yaml`.

## Review Focus

Lima kelas kegagalan nyata yang rawan lolos unit test jika tidak dipatok sejak awal (setiap poin dipasangkan dengan test eksplisit di task pemiliknya):

1. **Secret/credential leakage pada kegagalan Ops CLI Rust:** Ketika `DRAWINGS_DATABASE_URL`, `DRAWINGS_S3_SECRET_ACCESS_KEY`, atau `MEILISEARCH_MASTER_KEY` salah/tidak terjangkau, error stderr JSON tidak boleh pernah mencetak raw URL/password/token — hanya pesan ringkas generik + exit code `1` _(dipatok di Task B.1, B.2, B.3)_.
2. **Overwrite objek S3 saat `drawings storage-copy`:** Jika objek tujuan di S3 sudah ada tetapi ukuran atau SHA-256 berbeda dari `drawing_files`, CLI wajib menolak menimpa (`failed` + exit code `1`), bukan menimpa diam-diam; jika ukuran & SHA-256 sama, wajib `skipped` idempoten _(dipatok di Task B.1)_.
3. **Sisa data / kontaminasi antar-test E2E setelah menghapus cleanup Drizzle:** Penggantian `afterAll` E2E dari `getAuthDb().delete(...)` ke HTTP YOLO (`POST /api/admin/yolo/users/delete`, dll.) atau `psql` bisa meninggalkan user/material/drawing jika sebuah test gagal di tengah jalan — fixture helper wajib selalu mengeksekusi cleanup di `finally` dan lolos idempoten walau target belum sempat dibuat _(dipatok di Task C.2)_.
4. **Fixture biner pengganti `sharp`/`@cantoo/pdf-lib` pada `drawings.spec.ts`:** `plant-worker` dan `drawings-renderer` memvalidasi magic bytes, dimensi header, jumlah halaman PDF (`pdfium-render` + `lopdf` + `qpdf`), dan A0 tile pyramid — fixture PDF/JPEG/PNG/WebP murni JS yang terlalu sintetis bisa ditolak `pdfium` atau `qpdf`, jadi generator fixture wajib diuji langsung terhadap `drawings-renderer` nyata (`process`, `stamp`, `pages`, `tiles`, `optimize-image`) _(dipatok di Task C.3)_.
5. **Drift antara `compose.yaml`, `compose.drawings-s3.yaml`, `compose.vps.yaml`, dan `.agents/skills/tq-cmms-ops`:** Saat `drawings-ops` & `search-ops` berpindah dari entrypoint `pnpm` ke binary `plant-worker`, argumen `dc run --rm --no-deps drawings-ops ...` di `scripts/test-operations.ts`, `tests/unit/compose-backup-driver.test.ts`, dan runbook VPS akan patah bila masih mengirim `drawings:reconcile` alih-alih `ops drawings reconcile` _(dipatok di Task B.4)_.

---

## PR 1 — Wave A: Zero-Risk Decoupling & Dead-Code Purge

**Branch:** `chore/wave-a-decouple-apps-and-purge-legacy` (dari `main` setelah PR #67 merge)  
**Target:** 5/5 `apps/*` dan `@plant/server` 100% lepas dari `*-core`, `pg`, `drizzle-orm`; nol `mysql2` / MySQL migrations / `mysql-legacy` di CI; nol skrip mati; nol kode YOLO & worker-client fallback TS lama.

### Task A.1: Pindahkan Type UI CAS & Search ke `@plant/contracts` dan Lepas 2 `apps/*` Terakhir dari `*-core`

**Files:**

- Modify: `packages/contracts/src/compressed-air.ts` (atau ekspor ulang dari `packages/contracts/src/generated/` bila sudah identik; pastikan type `PlantDashboard`, `PressureMargins`, `AreaDetail`, `EquipmentDetail`, `HistoryPage`, `ThresholdList`, `TrendResult`, `WatchDetail`, `WatchlistView` tersedia dari `@plant/contracts`)
- Create: `packages/contracts/src/search.ts` (pindahkan pure types `SearchIndexName`, `SearchSettingsConfig`, `SearchSynonymGroup`, `SearchRankingWeights`, `SearchStatusResponse`, `SearchSandboxResponse`, dll. dari `packages/search-core/src/settings-schema.ts` & `packages/search-core/src/index.ts`, lalu re-export di `packages/contracts/src/index.ts` dan `packages/search-core/src/index.ts`)
- Modify: 9 file di `apps/compressed-air/app/**/*.ts(x)` (ganti `import type { ... } from '@plant/compressed-air-core'` → `'@plant/contracts'`)
- Modify: `apps/compressed-air/package.json` & `apps/compressed-air/next.config.ts` (hapus `@plant/compressed-air-core`)
- Modify: `apps/portal/app/admin/admin-helpers.ts` & `apps/portal/app/admin/search-panel.tsx` (ganti `import type { ... } from '@plant/search-core'` → `'@plant/contracts'`)
- Modify: `apps/portal/package.json` & `apps/portal/next.config.ts` (hapus `@plant/search-core`)

**Interfaces:**

- Produces: Semua type UI CAS & Search diekspor dari `@plant/contracts` (tanpa mengubah bentuk JSON atau properti apa pun).

- [ ] **Step 1: Audit kecocokan type CAS & Search terhadap `packages/contracts/src/generated/`**

Bandingkan 9 type yang diimpor `apps/compressed-air` dan type yang diimpor `apps/portal` dengan file `packages/contracts/src/generated/*.ts`. Pakai re-export dari `./generated` bila identik; hanya definisikan type TS manual untuk bentuk yang belum ada di `generated/`.

- [ ] **Step 2: Ekspor type di `@plant/contracts` dan re-export ulang dari `packages/compressed-air-core` & `packages/search-core`**

Tambahkan `export * from './search'` (dan alias CAS jika perlu) di `packages/contracts/src/index.ts`, dan buat `packages/search-core` & `packages/compressed-air-core` me-re-export dari `@plant/contracts` agar test/script Wave A tetap terkompilasi tanpa duplikasi definisi.

- [ ] **Step 3: Perbarui import & manifest `apps/compressed-air` dan `apps/portal`**

Ganti semua `import type` di 11 file UI, hapus `@plant/compressed-air-core` dan `@plant/search-core` dari `package.json` & `next.config.ts`, lalu sinkronkan `pnpm-lock.yaml` (`pnpm install --no-frozen-lockfile`).

- [ ] **Step 4: Verifikasi nol import `*-core` di seluruh `apps/`**

Run:

```powershell
git grep -n "@plant/.*-core" apps/
pnpm typecheck && pnpm test && pnpm --filter "./apps/*" build
```

Expected: `git grep` exit code `1` (0 matches), `typecheck`, `test`, dan build 5 apps PASS.

- [ ] **Step 5: Commit Task A.1**

```bash
git commit -m "refactor(contracts): decouple apps/compressed-air and apps/portal from *-core packages"
```

---

### Task A.2: Pisahkan `postgres*.ts` dari `@plant/server` agar `apps/*` & `@plant/server` Bebas `pg`/`drizzle-orm`

**Files:**

- Create: `packages/pg-legacy/package.json`, `packages/pg-legacy/src/{postgres.ts,postgres-schema.ts}` _(paket internal sementara yang akan dihapus total bersama 6 `*-core` di Wave C)_
- Delete: `packages/server/src/postgres.ts`, `packages/server/src/postgres-schema.ts`
- Modify: `packages/server/package.json` (hapus exports `./postgres`, `./postgres-schema`, hapus dependencies `drizzle-orm` dan `pg`)
- Modify: `packages/{auth,bag,compressed-air,consumables,drawings}-core/{package.json,src/*.ts}` & `tests/unit/yolo.test.ts` (alihkan import `@plant/server/postgres*` → `@plant/pg-legacy/*`)

**Interfaces:**

- Produces: `@plant/server` hanya mengekspor `.` (`./src/index.ts`) dengan dependency `@plant/contracts` + `next` saja (nol `pg`, nol `drizzle-orm`).

- [ ] **Step 1: Pindahkan `postgres.ts` & `postgres-schema.ts` ke `packages/pg-legacy`**

Salin verbatim kedua file ke `packages/pg-legacy/src/`, buat `packages/pg-legacy/package.json` (`"@plant/pg-legacy"` dengan deps `drizzle-orm` & `pg`), dan hapus keduanya dari `packages/server`.

- [ ] **Step 2: Alihkan seluruh pemanggil `@plant/server/postgres*` ke `@plant/pg-legacy/*` & bersihkan `packages/server/package.json`**

Perbarui 17 import di `packages/*-core` & `tests/unit/yolo.test.ts`, lalu jalankan `pnpm install --no-frozen-lockfile`.

- [ ] **Step 3: Verifikasi `apps/*` & `@plant/server` bebas `pg`/`drizzle-orm`**

Run:

```powershell
git grep -n "drizzle-orm\|\"pg\"" apps/ packages/server/ packages/ui/ packages/contracts/
pnpm typecheck && pnpm test
```

Expected: `git grep` exit code `1` (0 matches); `pnpm typecheck` & `pnpm test` PASS.

- [ ] **Step 4: Commit Task A.2**

```bash
git commit -m "refactor(server): extract legacy postgres helpers out of @plant/server"
```

---

### Task A.3: Hapus Warisan MySQL (`mysql2`, 23 SQL MySQL, Skrip Transfer, Container `mysql-legacy` di CI) & Skrip Mati

**Files:**

- Delete: `packages/{auth,bag,compressed-air,consumables,drawings}-core/migrations/` (23 file SQL MySQL + `_journal.json`)
- Delete: `scripts/database-backup.mjs`, `scripts/database-snapshot.ts`, `scripts/postgres-transfer.ts`, `scripts/test-postgres-transfer.ts`, `scripts/test-postgres-r22.ts`, `scripts/postgres-baseline.ts`, `scripts/bootstrap.ts`, `scripts/postgres-cas.ts`, `scripts/cas-load-test.ts`, `scripts/capture-ui-audit.ts`, `scripts/import-consumables-naming.ts`, `scripts/import-consumables-r22.ts`
- Modify: `package.json` (hapus `mysql2` dari `dependencies` dan hapus script npm untuk file yang dihapus: `db:migrate`, `bootstrap`, `db:postgres:*`, `consumables:import-naming`, `consumables:import-r22`)
- Modify: `scripts/prepare-test.ts` (hapus service `mysql-legacy`, `MYSQL_LEGACY_TEST_PASSWORD`, `MYSQL_LEGACY_TEST_URL`)
- Modify: `.github/workflows/ci.yml` (hapus `mysql-legacy` dari `up -d` dan step `Diagnose failed test stack`)
- Delete: `tests/unit/postgres-transfer.test.ts` (jika ada — cek `tests/unit/*transfer*` atau `tests/unit/search-core.test.ts` yang mereferensi `postgres-transfer`)
- Modify: `tests/unit/e2e-selection.test.ts` (ganti sample path `scripts/postgres-baseline.ts` dengan script aktif yang sepadan, mis. `scripts/prepare-test.ts`)

**Interfaces:**

- Consumes: `plant-worker migrate --seed` dan `plant-worker bootstrap` (sudah aktif di `compose.yaml` dan CI sejak Phase 4).

- [ ] **Step 1: Cek seluruh referensi ke file yang akan dihapus sebelum menghapus**

Run:

```powershell
git grep -n "mysql-legacy\|mysql2\|postgres-transfer\|postgres-baseline\|database-snapshot\|database-backup\|test-postgres-r22\|import-consumables-naming\|import-consumables-r22\|cas-load-test\|capture-ui-audit\|postgres-cas" -- .github/ scripts/ tests/ packages/ compose.yaml infra/ package.json
```

Catat setiap pemanggil test (mis. `tests/unit/e2e-selection.test.ts` atau `tests/unit/postgres-transfer.test.ts`) agar diperbarui bersama dalam task ini.

- [ ] **Step 2: Hapus 23 file migrasi MySQL, 12 skrip mati/one-time, dan `mysql2`**

Hapus folder `packages/*/migrations/` dan 12 file skrip di atas, bersihkan `package.json`, `scripts/prepare-test.ts`, `.github/workflows/ci.yml`, dan sinkronkan `pnpm-lock.yaml`.

- [ ] **Step 3: Verifikasi zero `mysql2` & tes unit lolos**

Run:

```powershell
git grep -n "mysql2\|mysql-legacy" -- package.json .github/ scripts/ packages/ apps/
pnpm typecheck && pnpm test
```

Expected: `git grep` exit code `1` (0 matches); `pnpm typecheck` & `pnpm test` PASS.

- [ ] **Step 4: Commit Task A.3**

```bash
git commit -m "chore(cleanup): remove MySQL legacy migrations, mysql2, and retired scripts"
```

---

### Task A.4: Hapus Kode YOLO & Worker-Client Fallback TS Lama yang Sudah Digantikan Penuh oleh Rust

**Files:**

- Delete: `packages/auth-core/src/yolo.ts`, `packages/bag-core/src/yolo.ts`, `packages/consumables-core/src/yolo.ts`, `packages/drawings-core/src/yolo.ts`
- Delete: `packages/bag-core/src/worker.ts`, `packages/compressed-air-core/src/worker.ts`, `packages/consumables-core/src/pdf.ts`
- Delete: `tests/unit/yolo.test.ts`, `tests/unit/bag-worker-client.test.ts`, `tests/unit/compressed-air-worker-client.test.ts`, `tests/unit/consumables-pdf-client.test.ts`
- Modify: `packages/{auth,bag,compressed-air,consumables,drawings}-core/src/index.ts` (hapus export yang menunjuk ke file terhapus)
- Modify: `packages/bag-core/src/{index.ts,insights.ts}` & `packages/compressed-air-core/src/{history.ts,trends.ts,imports.ts}` (hapus cabang panggilan `worker.ts` jika masih tersisa)
- Modify: `tests/integration/bag-cancellation.test.ts` & `tests/integration/consumables-documents.test.ts` (cek jika masih mengimpor `yoloDeleteBatches` / `yoloUncancelBatch` / `yoloDeleteDocuments` — jika ya, hapus sub-test YOLO TS tersebut karena sudah diverifikasi penuh oleh Rust unit test + Live PG 18.7 suite `plant-bag` / `plant-consumables`)
- Modify: `tests/integration/consumables-naming.test.ts` & `tests/integration/consumables-r22-import.test.ts` + `packages/consumables-core/src/{naming.ts,r22-manual-import.ts}` + `tests/unit/consumables-{naming,r22-import}.test.ts` (hapus bersama pensiunnya skrip one-time `import-consumables-naming` & `import-consumables-r22` sesuai keputusan A1)

**Interfaces:**

- Consumes: `services/crates/plant-common/src/yolo.rs`, `services/crates/plant-{auth,bag,consumables,drawings}/src/yolo.rs` (sudah aktif di produksi & CI).

- [ ] **Step 1: Grep semua referensi ke simbol YOLO TS, worker client, dan naming/r22 one-time import**

Run:

```powershell
git grep -n "yoloDelete\|yoloUncancel\|yoloUpdate\|yoloBrowse\|yoloForce\|yoloOverride\|yoloPurge\|bag-worker\|compressed-air-worker\|consumables-pdf\|r22-manual-import\|importNaming" -- packages/ scripts/ tests/
```

- [ ] **Step 2: Hapus file mati di `packages/*-core` & test yang khusus menguji wrapper TS lama**

Hapus file di daftar `Files` di atas, bersihkan barrel `src/index.ts` dan `packages/consumables-core/package.json` (`./r22-manual-import`).

- [ ] **Step 3: Verifikasi penuh Wave A (PR 1 gate)**

Run:

```powershell
pnpm typecheck && pnpm test && pnpm --filter "./apps/*" build
```

Expected: `typecheck`, `test`, dan 5 Next.js production builds PASS. Buka PR 1 (`chore/wave-a-decouple-apps-and-purge-legacy`) dan tunggu CI hijau + merge ke `main`.

---

## PR 2 — Wave B: Unified Rust Ops CLI (`plant-worker ops ...`) & Retire Production `plant-tools`

**Branch:** `feat/wave-b-rust-ops-cli` (dari `main` setelah PR 1 merge)  
**Target:** Memindahkan 6 Ops CLI produksi aktif + `seed-cas-dev` ke subcommand binary `plant-worker`, mengalihkan `drawings-ops` & `search-ops` di `compose.yaml` / `compose.vps.yaml` ke `image: plant-worker`, dan memperbarui `scripts/test-operations.ts` + `.agents/skills/tq-cmms-ops`.

### CLI Subcommand Tree di `services/plant-worker/src/ops/`

```text
plant-worker
├── (tanpa arg)                          # HTTP server + background workers (eksisting)
├── --healthcheck                        # Internal health probe (eksisting)
├── migrate [--seed]                     # sqlx::migrate! + Drizzle bridge (eksisting)
├── bootstrap                            # First admin bootstrap (eksisting)
└── ops
    ├── drawings
    │   ├── reconcile [--hash]
    │   ├── storage-copy [--dry-run]
    │   └── import-legacy --dir <dir> --uploader-id <id> --uploader-name <name>
    │                     [--uploader-role admin|leader] [--dry-run] [--offline]
    │                     [--no-compress] [--limit N] [--only a,b] [--report <file>]
    ├── search
    │   ├── reindex [--target all|consumables|drawings]
    │   └── status  [--target all|consumables|drawings]
    ├── consumables
    │   ├── reconcile
    │   └── import <json-file> [--dry-run|--apply]
    └── dev
        └── seed-cas [--reset] [--days N]    # Guard keras: tolak bila URL bukan 127.0.0.1:14306 / localhost dev
```

---

### Task B.1: Subcommand `plant-worker ops drawings {reconcile, storage-copy, import-legacy}`

**Files:**

- Create: `services/crates/plant-drawings/src/ops.rs`
- Modify: `services/crates/plant-drawings/src/storage.rs` (tambahkan helper `list_all_keys() -> Result<Vec<String>, AppError>` memakai `object_store::ObjectStore::list(None)` dan `head_size(key)` agar mendukung baik `fs` maupun `s3` secara seragam)
- Modify: `services/crates/plant-drawings/src/lib.rs` (export `pub mod ops;`)
- Create: `services/plant-worker/src/ops/mod.rs`, `services/plant-worker/src/ops/drawings.rs`
- Modify: `services/plant-worker/src/main.rs` (routing arg `ops ...` ke `ops::run(args)`)

**Interfaces:**

- Produces:
  - `pub async fn reconcile(pool: &PgPool, storage: &DrawingsStorage, with_hash: bool) -> Result<ReconcileReport, AppError>` — JSON persis `{ event: "drawings.reconcile", driver, hashChecked, rows, ok, missing, sizeMismatch, hashMismatch, orphanedObjectsRemaining, unknownObjects }`, exit `1` jika `missing`/`sizeMismatch`/`hashMismatch` tidak kosong.
  - `pub async fn storage_copy(pool: &PgPool, src: &DrawingsStorage, dst: &DrawingsStorage, dry_run: bool) -> Result<StorageCopyReport, AppError>` — JSON `{ event: "drawings.storage_copy", dryRun, total, copied, skipped, failed }`, readback SHA-256 wajib setelah `put`, tolak menimpa objek target berbeda (Review Focus #2).
  - `pub async fn import_legacy(pool: Option<&PgPool>, storage: Option<&DrawingsStorage>, renderer: Option<&RendererClient>, opts: LegacyImportOpts) -> Result<LegacyImportSummary, AppError>` — membaca `manifest.csv` & `conversion.csv`, memanggil `stage_upload` + `create_legacy_drawing` (memakai `plant-drawings` eksisting), skip nomor drawing yang sudah ada (non-void), tulis report JSON di samping manifest.

- [ ] **Step 1: Tulis unit test di `services/crates/plant-drawings/src/ops.rs`**

Test wajib:

1. `reconcile_detects_missing_size_hash_mismatch_orphan_and_unknown` (memakai `TempDir` + `DrawingsStorage::Fs` — memverifikasi `missing`, `sizeMismatch`, `hashMismatch`, `orphanedObjectsRemaining`, `unknownObjects`, dan label `<id>:thumb`).
2. `storage_copy_skips_matching_refuses_overwrite_on_mismatch_and_copies_with_readback` (**Review Focus #2**: target sudah ada & hash cocok → `skipped`; target sudah ada & isi berbeda → masuk `failed`, file target TIDAK berubah; objek baru → tersalin + hash terverifikasi).
3. `legacy_import_parser_validates_manifest_and_rejects_duplicate_numbers` (termasuk `--offline --dry-run` tanpa koneksi DB).
4. `ops_error_formatter_never_leaks_db_or_s3_secrets` (**Review Focus #1**: error koneksi yang mengandung `postgresql://user:secret@host` atau secret key disanitasi menjadi pesan generik).

- [ ] **Step 2: Jalankan test untuk memastikan fail sebelum implementasi**

Run: `cargo test -p plant-drawings ops::tests` (dalam container `rust:1.100.1-bookworm`).
Expected: FAIL (modul belum ada).

- [ ] **Step 3: Implementasikan `plant-drawings/src/ops.rs` dan `plant-worker/src/ops/drawings.rs`**

Gunakan `DrawingsStorage` (`object_store` `fs` & `s3`, nol `openssl-sys`), streaming `Sha256` per chunk (jangan baca PDF 25 MiB ke `Vec<u8>` penuh saat `reconcile --hash` atau `storage-copy`).

- [ ] **Step 4: Jalankan `cargo fmt`, `cargo clippy`, dan `cargo test`**

Run: `cargo fmt --all -- --check && cargo clippy --workspace --all-targets -- -D warnings && cargo test --workspace --locked`
Expected: PASS.

- [ ] **Step 5: Commit Task B.1**

```bash
git commit -m "feat(rust): add plant-worker ops drawings reconcile, storage-copy, and import-legacy"
```

---

### Task B.2: Subcommand `plant-worker ops search {reindex, status}`

**Files:**

- Create: `services/plant-worker/src/ops/search.rs`
- Modify: `services/plant-worker/src/ops/mod.rs`

**Interfaces:**

- Consumes: `plant_auth::search_settings::get_search_settings`, `crate::services::search_reindex::{reindex_consumables, reindex_drawings}` (re-use langsung fungsi reindex/status yang sudah dibangun di Phase 5 pada `plant-worker/src/handlers/search.rs`!).
- Produces:
  - `ops search status [--target all|consumables|drawings]` — output JSON `{ enabled, url, healthy, settingsVersion, settingsUpdatedAt, databaseSize, usedDatabaseSize, indexes, outbox: { consumables, drawings } }`, exit `1` jika `!healthy`.
  - `ops search reindex [--target all|consumables|drawings]` — output JSON `{ ok: true, target, durationMs, results }`, exit `1` dengan error sanitasi jika Meilisearch tidak sehat atau URL/key kosong.

- [ ] **Step 1: Tulis unit test parser argumen & sanitasi error di `services/plant-worker/src/ops/search.rs`**

Test:

1. `parses_search_ops_args_defaults_and_targets` (`status`, `reindex --target=drawings`, `--target consumables`, reject target/flag tak dikenal).
2. `status_without_meili_url_reports_disabled_and_exits_zero`.
3. `error_output_omits_meilisearch_master_key` (**Review Focus #1**).

- [ ] **Step 2: Implementasikan `ops/search.rs` dengan memanggil modul search & outbox stats `plant-worker` eksisting**

- [ ] **Step 3: Verifikasi `cargo fmt`, `cargo clippy`, `cargo test`**

Expected: PASS.

- [ ] **Step 4: Commit Task B.2**

```bash
git commit -m "feat(rust): add plant-worker ops search reindex and status subcommands"
```

---

### Task B.3: Subcommand `plant-worker ops consumables {reconcile, import}` & `ops dev seed-cas`

**Files:**

- Create: `services/crates/plant-consumables/src/ops.rs`
- Modify: `services/crates/plant-consumables/src/lib.rs` (export `pub mod ops;`)
- Create: `services/plant-worker/src/ops/consumables.rs`
- Create: `services/plant-worker/src/ops/dev_seed_cas.rs` (porting deterministik `scripts/seed-compressed-air-dev.ts` dengan guard keras: tolak kecuali `COMPRESSED_AIR_DATABASE_URL` mengandung `127.0.0.1:14306` atau `PLANT_ALLOW_DEV_SEED=1`)
- Modify: `services/plant-worker/src/ops/mod.rs`

**Interfaces:**

- Produces:
  - `ops consumables reconcile` — menghitung selisih `inventory.quantity` vs `SUM(stock_movements.quantity)` per `inventory_id` (memakai query identik `yolo.rs` `reconcile-check`), cetak `{ event: "stock.reconciliation", differences: [...] }`, exit `1` jika `differences` tidak kosong.
  - `ops consumables import <json-file> [--dry-run|--apply]` — mem-parse berkas JSON katalog (kontrak identik `packages/consumables-core/src/import.ts`: validasi duplikat MMID, mode `--dry-run` tanpa commit, `--apply` transaksi atomik idempoten + audit + enqueue outbox), cetak JSON hasil, exit `1` dengan error tersanitasi pada kegagalan.
  - `ops dev seed-cas [--reset] [--days N]` — menggantikan `scripts/seed-compressed-air-dev.ts` dan `scripts/cas-fixture-insert.ts`.

- [ ] **Step 1: Inspeksi `packages/consumables-core/src/import.ts` untuk menyamakan 100% aturan validasi & skema JSON input**

- [ ] **Step 2: Tulis unit test di `services/crates/plant-consumables/src/ops.rs` dan `services/plant-worker/src/ops/dev_seed_cas.rs`**

Test wajib:

1. `catalog_import_validates_schema_duplicates_and_normalizes_fields`.
2. `consumables_ops_errors_hide_connection_credentials` (**Review Focus #1**).
3. `dev_seed_cas_refuses_non_dev_database_url` (pastikan URL produksi `postgres:5432` ditolak keras tanpa `PLANT_ALLOW_DEV_SEED=1`).

- [ ] **Step 3: Implementasikan `plant-consumables/src/ops.rs`, `ops/consumables.rs`, dan `ops/dev_seed_cas.rs`**

- [ ] **Step 4: Verifikasi `cargo fmt`, `cargo clippy`, `cargo test`**

Expected: PASS.

- [ ] **Step 5: Commit Task B.3**

```bash
git commit -m "feat(rust): add plant-worker ops consumables reconcile/import and dev seed-cas"
```

---

### Task B.4: Alihkan Compose `drawings-ops`/`search-ops` ke `plant-worker`, Update `test-operations.ts`, `dev.ts`, & Skill `tq-cmms-ops`

**Files:**

- Modify: `compose.yaml` (`drawings-ops` & `search-ops` ganti `build`/`image` ke `plant-worker:${RELEASE_TAG:-local}`, tanpa `build: { dockerfile: infra/Dockerfile, target: tools }`)
- Modify: `infra/deploy/compose.vps.yaml` & `infra/deploy/compose.drawings-s3.yaml` (pastikan `drawings-ops` & `search-ops` memakai budget memori ringan `256m` dan kompatibel dengan `plant-worker`)
- Modify: `scripts/test-operations.ts` (ubah pemanggilan `reconcile` dari `drawings:reconcile --hash` → `ops drawings reconcile --hash`)
- Modify: `scripts/dev.ts` (pindahkan build `plant-tools:dev` khusus runner `next dev` lokal ke `.deploy/dev/compose.yaml`, tidak lagi mem-build `drawings-ops` dari `infra/Dockerfile`)
- Modify: `tests/unit/compose-backup-driver.test.ts` (tambahkan assertion bahwa `drawings-ops` dan `search-ops` memakai `image: plant-worker:...`, **Review Focus #5**)
- Modify: `package.json` (perbarui atau alihkan script `drawings:reconcile`, `drawings:storage-copy`, `drawings:import-legacy`, `search:reindex`, `search:status`, `consumables:reconcile`, `consumables:import`, `compressed-air:seed-dev` agar mengarahkan ke `docker compose ... plant-worker ops ...` atau hapus wrapper TS yang digantikan)
- Delete: `scripts/drawings-reconcile.ts`, `scripts/drawings-storage-copy.ts`, `scripts/drawings-import-legacy.ts`, `scripts/search-reindex.ts`, `scripts/reconcile-consumables.ts`, `scripts/import-consumables.ts`, `scripts/seed-compressed-air-dev.ts`, `scripts/cas-fixture-insert.ts`, `tests/unit/search-reindex-cli.test.ts`
- Modify: `.agents/skills/tq-cmms-ops/references/{migration-import.md,update-release.md,backup-restore.md}` (perbarui seluruh contoh `dc run --rm --no-deps drawings-ops ...` & `search-ops ...` ke `plant-worker ops ...`, catat bahwa image `plant-tools` tidak lagi di-build di VPS)

**Interfaces:**

- Consumes: `plant-worker ops ...` dari Task B.1–B.3.

- [ ] **Step 1: Perbarui `compose.yaml`, `compose.vps.yaml`, `compose.drawings-s3.yaml`, `scripts/test-operations.ts`, dan `tests/unit/compose-backup-driver.test.ts`**

- [ ] **Step 2: Hapus 8 skrip ops Node & perbarui `scripts/dev.ts`, `package.json`, dan `.agents/skills/tq-cmms-ops/`**

- [ ] **Step 3: Verifikasi lokal Wave B (PR 2 gate)**

Run:

```powershell
# 1. Rust checks & Docker build plant-worker (zero openssl-sys)
git grep -n 'openssl-sys' services/Cargo.lock
docker build -f services/plant-worker/Dockerfile -t plant-worker:wave-b-test services
# 2. Smoke CLI help/reconcile/status di container plant-worker
docker run --rm plant-worker:wave-b-test ops --help
# 3. Node typecheck + unit tests + compose config check
pnpm typecheck && pnpm test
docker compose config --quiet
# 4. Health/ops skill self-tests
python3 .agents/skills/tq-cmms-ops/scripts/health-check.test.py
bash .agents/skills/tq-cmms-ops/scripts/health-report.test.sh
```

Expected: semua PASS; `plant-worker:wave-b-test` dibersihkan setelah uji. Buka PR 2 (`feat/wave-b-rust-ops-cli`), pastikan CI hijau (termasuk `test-operations.ts` memanggil `drawings-ops ops drawings reconcile --hash`), lalu merge ke `main`.

---

## PR 3 — Wave C: Rust Critical Integration Tests, Pure-HTTP E2E, & Full Retirement of `packages/*-core`

**Branch:** `chore/wave-c-retire-ts-core-packages` (dari `main` setelah PR 2 merge)  
**Target:** Memindahkan skenario integrasi kritis ke `services/plant-worker/tests/`, memigrasi 14 file E2E + `test-gateway-recovery.ts` + `smoke-dev.ts` + `reset-test-data.ts` ke HTTP `plant-worker` + `psql` + fixture biner murni JS, dan menghapus total 6 `packages/*-core`, `packages/pg-legacy`, `packages/*/postgres-migrations/`, serta `drizzle-orm`, `drizzle-kit`, `pg`, `@aws-sdk/client-s3`, `meilisearch`, `sharp`, `@cantoo/pdf-lib`.

### Task C.1: Porting Skenario Integrasi Kritis ke Rust (`services/plant-worker/tests/`)

Hanya mem-porting skenario backend kritis yang **tidak** tercover penuh oleh 58 Playwright E2E, dijalankan langsung terhadap stack PostgreSQL 18.7 + Meilisearch + SeaweedFS S3 + `drawings-renderer` nyata di CI (menguji binary Rust produksi sungguhan!).

**Files:**

- Create: `services/plant-worker/tests/critical_integration.rs` (atau sub-file `services/plant-worker/tests/{auth_migrate.rs,bag_concurrency.rs,consumables_ledger.rs,drawings_storage_workflow.rs,cas_concurrency.rs,search_outbox_swap.rs}`, di-gate dengan `#[ignore]` untuk `cargo test` offline dan dijalankan eksplisit di CI via `cargo test --locked -p plant-worker --test '*' -- --ignored --test-threads=1`)
- Modify: `.github/workflows/ci.yml` (ganti step `Database integration tests` dari `tests/integration/*.test.ts` ke eksekusi Rust integration tests terhadap stack `plant-v2-test`)

**Daftar Skenario Kritis yang Wajib Di-porting (6 modul):**

1. **`auth_migrate.rs`:**
   - Drizzle→`sqlx` adoption bridge (`drizzle.__drizzle_migrations` → `public._sqlx_migrations` idempoten, verifikasi event JSON & 0 re-adoption pada run kedua).
   - Legacy Better Auth `scrypt` hash verification + transparent lazy upgrade ke `argon2id` + 11th failure `429` DB rate limiter + concurrent password reset revokes active session `0 ms`.
2. **`bag_concurrency.rs`:**
   - Concurrent 500-position batch replacement & idempotency replay (tepat 1 batch dibuat, tidak ada deadlock/duplikat).
   - Competing concurrent cancellations (tepat 1 `200`, lainnya `409`).
   - Transactional rollback saat constraint `bag_audit` gagal (`ALTER TABLE ... ADD CONSTRAINT ... NOT VALID` → rollback batch + installations).
3. **`consumables_ledger.rs`:**
   - Concurrent multi-item consume orders dengan urutan line terbalik (`[A, B]` vs `[B, A]`) — deterministik lock order, tidak pernah deadlock atau overdraw stok.
   - Transactional rollback saat constraint `stock_audit` gagal (dokumen, balance, idempotency, sequence tetap utuh).
   - `plant-worker ops consumables reconcile` & `ops consumables import --dry-run/--apply` idempoten.
4. **`drawings_storage_workflow.rs`:**
   - `DrawingsStorage::S3` terhadap SeaweedFS S3 nyata: `put`, `head`, `get` range, conditional `If-None-Match` no-overwrite, `delete`, dan `ops drawings storage-copy` + `reconcile --hash`.
   - Concurrent approval decisions (tepat 1 sukses, maker-checker termasuk Admin, idempotent replay) + failure stamp leaves Approval pending & retryable.
   - Staged file cleanup > 24 jam + online orphan purge sparing in-flight uploads.
5. **`cas_concurrency.rs`:**
   - Concurrent `POST /compressed-air/api/inspections/.../submit` dengan idempotency key sama (atomik, 0 duplikasi session/meter event).
   - Area-scoped advisory/row locking saat commit/rollback import tidak memblokir area lain.
   - Rollback import & Watchlist FK guard (tidak meninggalkan dangling reading reference).
6. **`search_outbox_swap.rs`:**
   - Transactional `search_outbox` enqueue + drain worker ke Meilisearch nyata + discipline rename fan-out.
   - Zero-downtime `ops search reindex` (`swapIndexes`) + `search_settings` optimistic locking (`409` on stale version) + graceful PostgreSQL fallback saat `MEILISEARCH_URL` kosong.

- [ ] **Step 1: Buat `services/plant-worker/tests/` dengan helper koneksi env (`TEST_DATABASE=1`, URL DB/Meili/S3/renderer dari `.test-runtime/host.env`)**

- [ ] **Step 2: Implementasikan ke-6 file test integrasi kritis di atas**

- [ ] **Step 3: Jalankan seluruh Rust critical integration tests melawan stack Docker nyata lokal**

Run: `cargo test --locked -p plant-worker --test '*' -- --ignored --test-threads=1` (dengan stack `postgres:18.7` + `meilisearch` + `seaweedfs` + `drawings-renderer` aktif).
Expected: 100% PASS, 0 `ERROR`/panic, koneksi pool terukur.

- [ ] **Step 4: Commit Task C.1**

```bash
git commit -m "test(rust): port critical DB, concurrency, S3, Meilisearch, and migration integration tests to plant-worker"
```

---

### Task C.2: Migrasi Helper E2E (`14 spec`), `test-gateway-recovery.ts`, `smoke-dev.ts`, & `reset-test-data.ts` ke HTTP + `psql` (Nol `*-core`, Nol `pg`)

**Files:**

- Create: `tests/e2e/helpers/fixture-client.ts` (helper ringan murni `fetch`/`@playwright/test` `APIRequestContext` + helper opsional `psqlExec(db, sql)` via `docker exec -T postgres psql`):
  - `signInAsBootstrapAdmin(baseURL)` → login memakai `BOOTSTRAP_EMAIL` + `BOOTSTRAP_PASSWORD` (atau ubah password sekali jika `mustChangePassword`) dan mengembalikan admin `APIRequestContext`.
  - `createTestUser(adminCtx, opts)` → `POST /api/admin/users` + `POST /api/admin/users/{id}/access` + `POST /api/admin/users/{id}/grants/{app}` + login & `POST /auth/manage/password` via HTTP `plant-worker` (100% Argon2id native!).
  - `cleanupTestUsers(adminCtx, ids)` → `POST /api/admin/yolo/users/delete` (atau `psqlExec('plant_auth', ...)` dalam `finally` — **Review Focus #3**, idempoten walau sebagian user belum terbuat).
  - `cleanupSql(db, sql)` → wrapper `execFileSync('docker', ['compose', ..., 'exec', '-T', 'postgres', 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', db, '-c', sql])`.
- Modify: 14 file di `tests/e2e/*.spec.ts` (ganti seluruh import `@plant/*-core` & `drizzle-orm` dengan `tests/e2e/helpers/fixture-client.ts`)
- Modify: `scripts/test-gateway-recovery.ts` (ganti `@plant/auth-core` & `drizzle-orm` dengan `fixture-client.ts`)
- Modify: `scripts/smoke-dev.ts` & `scripts/reset-test-data.ts` (ganti `pg` dengan `docker exec -T postgres psql` + HTTP `plant-worker`)
- Delete: `scripts/test-drawings-workflow-dev.ts` (sesuai keputusan A5)
- Modify: `.test-runtime/stack.env` di `scripts/prepare-test.ts` (tambahkan `YOLO_ADMIN_EMAILS=${BOOTSTRAP_EMAIL}` di test stack agar cleanup YOLO via HTTP bekerja mulus di CI)

**Interfaces:**

- Produces: `tests/e2e/helpers/fixture-client.ts` dengan nol import `pg`, `drizzle-orm`, atau `@plant/*-core`.

- [ ] **Step 1: Implementasikan `tests/e2e/helpers/fixture-client.ts` + unit test idempotency/guard-nya**

Pastikan `cleanupTestUsers` aman dipanggil dengan array kosong atau ID yang sudah terhapus (**Review Focus #3**).

- [ ] **Step 2: Migrasikan 14 file `tests/e2e/*.spec.ts` dan `scripts/test-gateway-recovery.ts`**

- [ ] **Step 3: Konversi `scripts/reset-test-data.ts` & `scripts/smoke-dev.ts` ke `psql` + HTTP, dan hapus `scripts/test-drawings-workflow-dev.ts`**

- [ ] **Step 4: Verifikasi zero `@plant/*-core` & `pg` di `tests/e2e/` dan `scripts/`**

Run:

```powershell
git grep -n "@plant/.*-core\|drizzle-orm\|from 'pg'" tests/e2e/ scripts/
pnpm typecheck
```

Expected: `git grep` exit code `1` (0 matches); `pnpm typecheck` PASS.

- [ ] **Step 5: Commit Task C.2**

```bash
git commit -m "refactor(e2e): migrate E2E fixtures and dev/ops scripts to HTTP plant-worker and psql"
```

---

### Task C.3: Ganti `sharp` & `@cantoo/pdf-lib` di E2E Drawings dengan Fixture Biner Minimal Murni JS

**Files:**

- Create: `tests/e2e/helpers/media-fixtures.ts` (< 80 baris murni Node `Buffer`/`zlib`:
  - `makeMinimalPdf(pages?: number, widthPt?: number, heightPt?: number): Buffer` — membangun PDF 1.4 valid dengan `xref` & `startxref` presisi (mendukung ukuran A4 & A0 untuk uji tile pyramid, diterima bersih oleh `lopdf`, `qpdf`, dan `pdfium-render`!).
  - `makeMinimalPng(width?: number, height?: number): Buffer` — PNG RGBA valid memakai `node:zlib` `deflateSync` + CRC32.
  - `makeMinimalJpeg(): Buffer` / `makeMinimalWebp(): Buffer` — fixture valid kecil untuk upload foto & passthrough WebP.)
- Create: `tests/unit/media-fixtures.test.ts` (memverifikasi magic bytes, ukuran, header PDF `%%EOF` + `xref` offset akurat, dan CRC PNG valid)
- Modify: `tests/e2e/drawings.spec.ts` (ganti `sharp` & `@cantoo/pdf-lib` dengan `tests/e2e/helpers/media-fixtures.ts`)
- Modify: `package.json` (hapus `sharp` & `@cantoo/pdf-lib` dari `devDependencies`)

**Interfaces:**

- Produces: `makeMinimalPdf`, `makeMinimalPng`, `makeMinimalJpeg`, `makeMinimalWebp` tanpa dependency native apa pun.

- [ ] **Step 1: Tulis `tests/e2e/helpers/media-fixtures.ts` dan `tests/unit/media-fixtures.test.ts`**

- [ ] **Step 2: Uji fixture langsung terhadap `drawings-renderer` nyata (**Review Focus #4**)**

Kirim hasil `makeMinimalPdf(1)`, `makeMinimalPdf(2, 2384, 3370)` (A0), `makeMinimalPng()`, `makeMinimalJpeg()`, dan `makeMinimalWebp()` ke `drawings-renderer` (`POST /internal/pdf/process`, `POST /internal/pdf/stamp`, `POST /internal/images/optimize`, dan `GET .../pages/1/tiles/...`) di container Docker untuk memastikan `pdfium-render`, `lopdf`, `qpdf`, `image`, dan `webp` menerimanya dengan status `200`.

- [ ] **Step 3: Perbarui `tests/e2e/drawings.spec.ts` dan hapus `sharp` & `@cantoo/pdf-lib` dari `package.json`**

- [ ] **Step 4: Verifikasi `pnpm test` & zero `sharp`/`@cantoo/pdf-lib`**

Run:

```powershell
git grep -n "'sharp'\|\"sharp\"\|@cantoo/pdf-lib" -- package.json apps/ packages/ scripts/ tests/
pnpm typecheck && pnpm test
```

Expected: `git grep` exit code `1` (0 matches); `pnpm typecheck` & `pnpm test` PASS.

- [ ] **Step 5: Commit Task C.3**

```bash
git commit -m "chore(test): replace sharp and @cantoo/pdf-lib E2E fixtures with zero-dep generators"
```

---

### Task C.4: Pensiun Total 6 `packages/*-core`, `packages/pg-legacy`, `tests/integration/*.test.ts`, & Dependency ORM/DB Node

**Files:**

- Delete: `packages/auth-core/`, `packages/bag-core/`, `packages/compressed-air-core/`, `packages/consumables-core/`, `packages/drawings-core/`, `packages/search-core/`, `packages/pg-legacy/` (menghapus ~22.000 baris TS + 16 file SQL `postgres-migrations` duplikat + 5 `drizzle.config.ts`)
- Delete: `tests/integration/*.test.ts` (19 file yang seluruh skenario kritisnya telah di-porting di Task C.1 dan alur UI/API-nya dicover 58 Playwright E2E)
- Delete: unit test TS yang semata-mata menguji fungsi internal `packages/*-core` yang sudah dihapus (pertahankan 100% unit test untuk `packages/ui`, `packages/contracts`, `packages/server`, `apps/*`, `scripts/e2e-selection.ts`, `scripts/dev-nginx.ts`, `compose.yaml`, dan `media-fixtures.test.ts`)
- Modify: `package.json` (hapus seluruh `@plant/*-core`, `drizzle-orm`, `drizzle-kit`, `pg`, `@types/pg`, `@aws-sdk/client-s3`, `meilisearch`; hapus script `db:generate:*` & `test:integration` TS, ganti `test:integration` menunjuk ke suite Rust)
- Modify: `scripts/e2e-selection.ts` & `tests/unit/e2e-selection.test.ts` (hapus pemetaan path `packages/*-core/` yang sudah tiada, pastikan `services/crates/plant-*` tetap memetakan area dengan akurat)
- Modify: `.github/workflows/ci.yml` (ganti step `Database integration tests` ke eksekusi `cargo test --locked -p plant-worker --test '*' -- --ignored --test-threads=1` dengan env `.test-runtime/host.env`)
- Modify: `infra/Dockerfile` (hapus stage `tools` bila tidak lagi direferensi Compose produksi, atau biarkan tipis hanya untuk `dev.ts` lokal)
- Modify: `README.md` & `AGENTS.md` (perbarui bagian struktur repo: hanya tersisa `packages/{contracts,server,ui}` + `services/` Rust; `services/migrations/` adalah satu-satunya sumber DDL; hapus panduan Drizzle/MySQL lama)

**Interfaces:**

- Consumes: Task C.1, C.2, C.3.

- [ ] **Step 1: Audit daftar akhir unit test yang masih mengimpor `*-core` dan pisahkan mana yang murni menguji helper UI/contracts vs backend TS lama**

Run:

```powershell
git grep -l "@plant/.*-core\|drizzle-orm\|from 'pg'" tests/unit/
```

Untuk test yang menguji logika kontrak/UI (mis. `contracts.test.ts`, `compressed-air-dashboard.test.ts`, `drawings-model.test.ts`), pindahkan importnya ke `@plant/contracts` / `apps/*`; hapus hanya test yang menguji implementasi backend TS yang sudah pensiun.

- [ ] **Step 2: Hapus 7 folder package legacy, `tests/integration/*.test.ts`, dan bersihkan `package.json` + `pnpm-lock.yaml`**

Jalankan `pnpm install --no-frozen-lockfile`.

- [ ] **Step 3: Perbarui `.github/workflows/ci.yml`, `scripts/e2e-selection.ts`, `README.md`, dan `AGENTS.md`**

- [ ] **Step 4: Verifikasi Akhir Menyeluruh Wave C (PR 3 Gate)**

Run:

```powershell
# 1. Zero forbidden backend deps anywhere in Node workspace
git grep -n "drizzle-orm\|drizzle-kit\|\"pg\"\|mysql2\|@aws-sdk/client-s3\|\"meilisearch\"\|\"sharp\"\|@cantoo/pdf-lib\|@plant/.*-core" -- package.json apps/ packages/ scripts/ tests/
# 2. Zero openssl-sys in Rust
git grep -n "openssl-sys" services/Cargo.lock
# 3. Rust fmt, clippy, unit tests, ts-rs drift check
# (di container rust:1.100.1-bookworm)
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace --locked
git diff --exit-code packages/contracts/src/generated
# 4. Docker builds (plant-worker + drawings-renderer)
docker build -f services/plant-worker/Dockerfile services
docker build --target builder -f services/drawings-renderer/Dockerfile services
# 5. Node typecheck, unit tests, and 5 Next.js production builds
pnpm typecheck && pnpm test && pnpm --filter "./apps/*" build
# 6. Ops skill regression tests
python3 .agents/skills/tq-cmms-ops/scripts/health-check.test.py
bash .agents/skills/tq-cmms-ops/scripts/health-report.test.sh
```

Expected:

- Grep #1 & #2 keduanya exit code `1` (0 matches).
- Seluruh test Rust, Node, Next.js build, Docker build, dan ops skill PASS.
- `packages/` hanya berisi 3 package bersih: `contracts`, `server`, `ui`.

- [ ] **Step 5: Commit & Buka PR 3 (`chore/wave-c-retire-ts-core-packages`)**

```bash
git commit -m "chore(cleanup): Wave C retire all TS *-core packages, Drizzle/PG/media deps, and switch CI to Rust integration suite"
```

---

## Ringkasan Dampak Akhir (Setelah Wave A + B + C Selesai)

| Metrik                                                                                       | Sebelum Wave A                                                      | Sesudah Wave C                                        |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- | ----------------------------------------------------- |
| Workspace packages di `packages/`                                                            | 9 (`contracts`, `server`, `ui` + 6 `*-core`)                        | **3 (`contracts`, `server`, `ui`)**                   |
| Baris TS di `packages/`                                                                      | ~36.446 baris                                                       | **~14.200 baris (-61% / -22.200+ baris)**             |
| File SQL migrasi                                                                             | 55 (23 MySQL + 16 Drizzle PG + 16 `sqlx`)                           | **16 (`services/migrations/` sumber tunggal)**        |
| Dependency berat Node (`pg`, `drizzle-*`, `mysql2`, `s3`, `meilisearch`, `sharp`, `pdf-lib`) | 9 dependency                                                        | **0**                                                 |
| Docker image di VPS produksi                                                                 | 8 (`plant-worker`, `drawings-renderer`, 5 Next.js, + `plant-tools`) | **7 (`plant-tools` pensiun dari VPS)**                |
| Container uji di CI                                                                          | Butuh `mysql:8.4` + `postgres:18.7`                                 | **Tanpa `mysql:8.4` (lebih cepat & ringan)**          |
| Target integration test CI                                                                   | Menguji kode TS warisan (`packages/*-core`)                         | **Menguji binary Rust `plant-worker` produksi nyata** |
