# Rust Backend Consolidation (Phase 4–6) — Implementation Plan

> [!NOTE]
> **[COMPLETED — MERGED IN PR #67 (`7d47542`)]** Rencana implementasi Phase 4–6 ini telah selesai dieksekusi dan di-merge ke `main`. Dipertahankan sebagai catatan historis keputusan dan arsitektur; lihat [ADR 0001](../../adr/0001-two-rust-binaries-modular-workspace.md)–[0005](../../adr/0005-retire-ts-core-packages-and-unify-rust-ops.md) untuk acuan arsitektur aktif.

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan phase-by-phase and task-by-task. Each Phase (4, 5, 6A, 6B, 6C, 6D) ships as an independent, deployable, soak-testable PR. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Memindahkan 100% logika backend (autentikasi, migrasi skema, read/write API seluruh domain, pencarian Meilisearch, manajemen storage berkas, dan YOLO Admin Workbench) dari TypeScript/Next.js ke Rust (`plant-worker` modular Cargo workspace + `drawings-renderer` sandbox) melalui PR inkremental yang aman di produksi, sehingga seluruh aplikasi Next.js tersisa menjadi UI shell tipis tanpa dependensi PostgreSQL/Drizzle/S3 dan siap menuju transisi SPA (Phase 7).

**Architecture:** Tetap menggunakan **2 binary/container Rust** ([ADR 0001](../../adr/0001-two-rust-binaries-modular-workspace.md)):

1. `drawings-renderer` (`384m`): media/PDF sandbox stateless, **nol kredensial PostgreSQL**, akses origin storage hanya baca (`:ro` / S3 `GetObject`).
2. `plant-worker` (`384m / 1.25 CPU` mulai Phase 4, mempertahankan nama service/container Docker `plant-worker`): monolit modular berbasis Cargo workspace crate per domain (`services/crates/plant-{common,auth,bag,cas,consumables,drawings}`), menjadi pemilik tunggal seluruh koneksi PostgreSQL, `sqlx::migrate!`, background worker, API publik (melalui Nginx gateway), dan kontrak DTO via `ts-rs`.

**References:**

- Domain language: [GLOSSARY.md](../../../GLOSSARY.md)
- Architecture decisions:
  - [ADR 0001 — Two Rust Binaries in One Modular Cargo Workspace](../../adr/0001-two-rust-binaries-modular-workspace.md)
  - [ADR 0002 — Native Rust Auth Replacing Better Auth & Retiring `apps/auth`](../../adr/0002-native-rust-auth-replace-better-auth.md)
  - [ADR 0003 — Switching Schema Migrations to `sqlx::migrate!` with Drizzle Adoption Bridge](../../adr/0003-sqlx-migrate-with-drizzle-adoption-bridge.md)
  - [ADR 0004 — Generated TypeScript Contracts (`ts-rs`) and Storage Write Ownership](../../adr/0004-ts-rs-contracts-and-storage-write-ownership.md)
- Istilah baku **Drawing Control**: wajib mematuhi `AGENTS.md` (_Drawing Control_, _Beranda_, _Admin sistem_, _Draft Review_, _Technical Check_, _Approval_, _Drafting SPV_, _Engineer (Checker)_, _Approver_, _Released Drawing_, _Legacy Drawing_, _Unggah Legacy_, _Buat drawing_).

**Tech Stack:** Rust `1.100.1` (edition 2024), Axum `0.8`, Tokio `1` + `tokio-util` (`rt`, `io`), `sqlx` `0.8` (`postgres`, `runtime-tokio`, `tls-rustls`, `migrate`, `chrono`, `rust_decimal`), `scrypt`, `argon2`, `password-hash`, `unicode-normalization`, `sha2`, `hex`, `subtle`, `rand`, `ts-rs` (`chrono-impl`, `serde-json-impl`, `uuid-impl`), `object_store` `0.11` (`aws` via `rustls` + `LocalFileSystem`), `calamine`, `csv`, `rust_xlsxwriter`, Meilisearch via `reqwest` (`rustls`), PostgreSQL `18.7`, Nginx `1.30.7`, Next.js `16.4.6`, React `19.3.1`, TypeScript `5.9.3`, pnpm `12.14.0`.

---

## Global Constraints & Guardrails

1. **Zero `openssl-sys`:** Setiap perubahan `Cargo.toml`/`Cargo.lock` wajib memakai `tls-rustls` dan lolos pengecekan `Select-String -Path services/Cargo.lock -Pattern 'openssl-sys'` (atau `grep -n 'openssl-sys' services/Cargo.lock`) **kosong**.
2. **Runtime `sqlx` queries:** Semua query memakai `sqlx::query` / `sqlx::query_as` runtime agar `docker build --target builder` deterministik tanpa PostgreSQL aktif saat build. Validasi SQL wajib diuji terhadap PostgreSQL 18.7 nyata di suite integrasi CI.
3. **Non-blocking async runtime:** Seluruh kerja CPU-bound (`scrypt`, `argon2`, PDF/image, Excel/CSV parse, Typst) wajib diisolasi via `tokio::task::spawn_blocking` + semaphore terukur agar tidak memblokir Tokio worker.
4. **PostgreSQL session guardrails:** Setiap pool `sqlx` wajib menerapkan `SET TIME ZONE 'UTC'`, `statement_timeout = 30000`, `idle_in_transaction_session_timeout = 60000`, dan `application_name = 'plant-worker'`. ID dipetakan ke `String` (`varchar(36) COLLATE "C"`), angka stok/pengukuran ke `rust_decimal::Decimal`.
5. **Session verification security:** Verifikasi **Sesi** berjalan dengan **`0 ms` TTL (tanpa cache)** langsung ke index `sessions.token` hash (SHA-256 lowercase hex — aman di bawah kolasi `public.plant_ci` yang case-insensitive) di PostgreSQL demi _instant revocation_ saat logout, reset kata sandi, deaktivasi pengguna, atau pencabutan **Grant**. Kebijakan kedaluwarsa sesi tetap **8 jam absolut (`disableSessionRefresh: true`)**, bukan sliding refresh.
6. **Sandbox boundary `drawings-renderer`:** Dilarang keras menambah `sqlx`, kredensial DB, atau izin write storage ke `services/drawings-renderer`.
7. **Contract parity via `ts-rs`:** Konfigurasikan `services/.cargo/config.toml` dengan `[env] TS_RS_EXPORT_DIR = { value = "../packages/contracts/src/generated/", relative = true }` (wajib berakhiran `/`). Aktifkan fitur `ts-rs` (`chrono-impl`, `serde-json-impl`, `uuid-impl`); karena `ts-rs` **tidak memiliki** fitur bawaan untuk `rust_decimal::Decimal`, setiap field `Decimal` wajib memakai anotasi eksplisit `#[ts(type = "number")]` atau `#[ts(type = "string")]` (atau wrapper newtype di `plant-common`) yang selaras dengan serializer `serde` field tersebut. Gate CI wajib menjalankan `git diff --exit-code packages/contracts/src/generated`.
8. **Axum 0.8 body limits & CSRF origin:** Pada route ber-payload > 2 MiB (`/compressed-air/api/imports` 8 MiB, `/drawings/api/uploads` 30 MiB), wajib memasang `.layer(DefaultBodyLimit::disable())` **sebelum** `.layer(RequestBodyLimitLayer::new(...))`. Seluruh mutasi browser (`POST`/`PATCH`/`PUT`/`DELETE` pada `/auth/api/*`, `/auth/manage/*`, dan `/<app>/api/*`) wajib memvalidasi `Origin` terhadap `PUBLIC_ORIGIN` (setara `verifyOrigin` di `@plant/server`).
9. **Line-ending invariant untuk `sqlx::migrate!`:** Pertahankan `.gitattributes` (`* text=auto eol=lf`) agar checksum SHA-384 file SQL identik antara Windows dev dan Docker Linux build.
10. **Nginx & observability:** Setiap route yang di-cutover ke `plant-worker` melalui Nginx harus menyertakan header `X-Plant-Served-By: plant-worker` dan tetap dilindungi `auth_request /_verify_*` serta batas `client_max_body_size` yang tepat.
11. **VPS Production Safety (`tq-cmms-ops`):** Host VPS memiliki `5 vCPU / 8.7 GB RAM`, PostgreSQL `max_connections=80`. Setiap fase wajib menyediakan backup pra-deploy, migrasi aman, build sequential 1 image sekali jalan, smoke test, dan prosedur rollback tanpa `down -v`.

---

## Target Cargo Workspace & Repository Layout

```text
services/
├── Cargo.toml                           # Workspace root (edition 2024, rust-version 1.100.1)
├── Cargo.lock                           # Zero openssl-sys invariant
├── migrations/                          # Dipindahkan di Phase 4 (16 file SQL eksisting + baru)
│   ├── auth/                            # 0000_baseline.sql, 0001_perf_audit.sql, 0002_search_settings.sql
│   ├── bag_filter/                      # 0000_baseline.sql, 0001_perf_audit.sql
│   ├── compressed_air/                  # 0000_baseline.sql, 0001_perf_audit.sql
│   ├── consumables/                     # 0000_baseline.sql .. 0003_search_outbox.sql
│   └── drawings/                        # 0000_baseline.sql .. 0004_preview_warm_jobs.sql
├── crates/
│   ├── plant-common/                    # AppError, request_id, service_token, pg pool helper, ts-rs helpers, yolo allowlist core
│   ├── plant-auth/                      # Phase 4: Auth, scrypt/argon2id, sessions, users/grants/apps/audit, search_settings, migrate CLI
│   ├── plant-bag/                       # Phase 5 & 6D: Bag Filter read/write, replacement batches, cancellations, YOLO tables
│   ├── plant-cas/                       # Phase 5 & 6C: Compressed Air read/write, trends, export, direct CSV/XLSX import
│   ├── plant-consumables/               # Phase 5 & 6A: Consumable Room R22 read/write, decimal ledger, Typst receipt, YOLO tables
│   └── plant-drawings/                  # Phase 5 & 6B: Drawing Control read/write, approval state machine, object_store rw, uploads/Range, YOLO tables
├── drawings-renderer/                   # Binary 1: PDFium, image optimize, lopdf+qpdf stamp/compress, object_store :ro (NO DB)
└── plant-worker/                        # Binary 2: Axum HTTP router + subcommand `migrate [--seed]` + background workers + Meilisearch sync
```

---

## Resource & PostgreSQL Connection Budget Evolution (VPS)

| Milestone                  | Runtime Containers | `plant-worker` Budget | `drawings` Next.js Budget | `apps/auth` |      Total PG Steady-State Conns (vs 80)       |                                     Net RAM Change vs Baseline                                     |
| -------------------------- | :----------------: | --------------------- | ------------------------- | :---------: | :--------------------------------------------: | :------------------------------------------------------------------------------------------------: |
| **Baseline (Post-Wave 3)** |         12         | `256m / 0.75 CPU`     | `1536m / 1.5 CPU`         |   `512m`    |        `~58 / 80` (`plant-worker` ≤ 8)         |                                                `0`                                                 |
| **End of Phase 4**         |       **11**       | **`384m / 1.25 CPU`** | `1536m / 1.5 CPU`         | **Retired** | `~50 / 80` (`plant-worker` ≤ 12: auth 4 + 4×2) | **`-384m`** (reclaim `auth` `512m`, +`128m` worker; `migrate` job juga turun dari `768m` → `256m`) |
| **End of Phase 5**         |         11         | `384m / 1.25 CPU`     | `1536m / 1.5 CPU`         |   Retired   |        `~44 / 80` (`plant-worker` ≤ 14)        |                                              `-384m`                                               |
| **End of Phase 6B**        |         11         | `384m / 1.25 CPU`     | **`512m / 0.75 CPU`**     |   Retired   |        `~34 / 80` (`plant-worker` ≤ 16)        |                      **`-1,408m`** (`drawings` bebas storage & DB heavy heap)                      |
| **End of Phase 6D**        |         11         | `384m / 1.25 CPU`     | `512m / 0.75 CPU`         |   Retired   |  **`~16–20 / 80`** (semua Node app 0 PG pool)  |                  **`-1,408m+`** (siap konsolidasi SPA di Phase 7 → ~6 container)                   |

---

## Phase 4: Native Rust Auth (`plant-auth`), `sqlx::migrate!`, & Retire `apps/auth`

**Objective:** Mengganti `better-auth` dan menonaktifkan container `apps/auth` sepenuhnya, memindahkan `/auth/login` + `/auth/change-password` ke `apps/portal`, mengambil alih migrasi PostgreSQL via `plant-worker migrate [--seed]` dengan Drizzle adoption bridge, serta menaikkan budget `plant-worker` ke `384m / 1.25 CPU`.

**Prerequisites:** Merge PR #66 (`feat/rust-cleanup-wave-0-1`) atau rebase bersih dari `main`.

### Task 4.1: Refactor `plant-common` & Scaffold `services/crates/plant-auth`

**Files:**

- Modify: `services/Cargo.toml` (tambah member `crates/plant-auth`, workspace deps `sqlx` dengan fitur `migrate`, `scrypt`, `argon2`, `password-hash`, `unicode-normalization`, `sha2`, `hex`, `rand`, `ts-rs`, `base64`)
- Create: `services/.cargo/config.toml` (`TS_RS_EXPORT_DIR = { value = "../packages/contracts/src/generated/", relative = true }`)
- Modify: `services/crates/plant-common/src/lib.rs` (ekstrak helper pool builder `build_pg_pool(url, max_conns)` dengan session guardrails `timezone=UTC`, `statement_timeout=30000`, `idle_in_transaction_session_timeout=60000`, `application_name='plant-worker'`, serta middleware `verify_origin` terhadap `PUBLIC_ORIGIN`)
- Create: `services/crates/plant-auth/Cargo.toml`
- Create: `services/crates/plant-auth/src/{lib.rs,password.rs,session.rs,models.rs,db.rs,routes.rs,yolo.rs,search_settings.rs}`

**Checklist:**

- [ ] Ekstrak helper `build_pg_pool` dan `verify_origin` ke `plant-common` lalu pakai ulang di `services/plant-worker/src/db/mod.rs`.
- [ ] Implementasikan `plant-auth/src/password.rs`:
  - Verifikasi format hash `better-auth` eksisting (`<32-char-hex-salt>:<128-char-hex-key>`): lakukan normalisasi Unicode **`NFKC`** pada password (`unicode_normalization::UnicodeNormalization::nfkc`), lalu kirim **`salt.as_bytes()` (UTF-8 hex string 32 byte, BUKAN raw 16 byte hasil hex-decode!)** ke `scrypt::scrypt` dengan `Params::new(14, 16, 1, 64)` (`N=16384, r=16, p=1, dkLen=64`) dan bandingkan constant-time (`subtle::ConstantTimeEq`).
  - Hash baru & auto-upgrade memakai `argon2id` (`Argon2::default()` PHC string `$argon2id$v=19$...`, 19 MiB OWASP default) di dalam `tokio::task::spawn_blocking` dengan dedicated `AUTH_HASH_CONCURRENCY` semaphore default **`2`** (mengingat tiap panggilan `scrypt` mengalokasikan 32 MiB sehingga 2 paralel = puncak 64 MiB aman di dalam container `384m`).
  - Unit test: verifikasi sampel hash asli keluaran `better-auth/crypto` (`hashPassword`), termasuk password dengan karakter Unicode non-ASCII (NFKC), password benar → `Ok(VerifyOutcome::ValidNeedsUpgrade)`, password salah → `Ok(VerifyOutcome::Invalid)`, hash `argon2id` → `Ok(VerifyOutcome::ValidCurrent)`.
- [ ] Implementasikan `plant-auth/src/session.rs`:
  - Generasi token 32-byte `OsRng` di-encode base64url (tanpa padding) sebagai cookie `HttpOnly; SameSite=Lax; Path=/` (`Secure` wajib kecuali `ALLOW_INSECURE_LOCAL_HTTP=true` di non-prod localhost) dengan **`Max-Age=28800` (fixed 8 jam absolut, tanpa sliding refresh)** sesuai `packages/auth-core/src/auth.ts`.
  - Simpan hanya lowercase hex `SHA-256(token)` (64 karakter) pada `sessions.token`; lookup langsung `0 ms` TTL (tanpa cache) memeriksa `expires_at > now()` dan `users.active = true`.
- [ ] Implementasikan transaksi login atomik di `plant-auth/src/db.rs`:
  - Kunci baris `login_attempts` (per email / IP) → cek lockout → verifikasi password (`spawn_blocking`) → pastikan `users.active = true` → (opsional) upgrade hash `accounts.password` ke `argon2id` → insert `sessions` → reset `login_attempts` → insert `auth_audit` — **semua dalam satu transaksi PostgreSQL** (menutup race condition Better Auth).
- [ ] Implementasikan seluruh endpoint publik & internal eksisting dengan kontrak persis `apps/auth`:
  - `POST /auth/api/sign-in/email` (`verifyOrigin`, body limit 4 KiB, respons `{ ok: true }` + `Set-Cookie`), `POST /auth/api/sign-out` (`verifyOrigin`, hapus row `sessions` + clear cookie, respons `{ ok: true }`).
  - `GET /auth/internal/verify` (header `X-Plant-Service-Token`, `X-Plant-App`, `X-Original-URI`, mengeluarkan **`204 No Content`** + `Cache-Control: no-store` saat valid, `401` + `X-Auth-Redirect` saat belum login / `PASSWORD_CHANGE_REQUIRED`, atau `403` tepat seperti `apps/auth/app/internal/verify/route.ts`).
  - `GET /auth/internal/session`, `GET /auth/internal/directory`, `GET/PUT /auth/internal/search-settings`.
  - `/auth/manage/*` (tepat mengikuti `apps/auth/app/manage/[...segments]/route.ts`): `GET /auth/manage/me` (`allowMustChangePassword=true`), `POST /auth/manage/password` (`allowMustChangePassword=true`, mencabut seluruh sesi user & reset `must_change_password=false`, respons `{ ok: true }`), `POST /auth/manage/profile`, `GET/POST /auth/manage/admin/{users,applications,audit,...}`, dan `/auth/manage/admin/yolo/*` (wajib `X-Plant-Yolo: 1` pada mutasi).
- [ ] Tambahkan anotasi `#[derive(TS)]` (`ts-rs`) untuk DTO `Identity`, `Grant`, `AppCatalogItem`, `AuthUserSummary`, `SearchSettingsConfig` dan ekspor ke `packages/contracts/src/generated/auth/`.

### Task 4.2: `sqlx::migrate!` Runner & Automatic Drizzle Adoption Bridge

**Files:**

- Move/Copy 16 SQL migrations:
  - `packages/auth-core/postgres-migrations/*.sql` → `services/migrations/auth/`
  - `packages/bag-core/postgres-migrations/*.sql` → `services/migrations/bag_filter/`
  - `packages/compressed-air-core/postgres-migrations/*.sql` → `services/migrations/compressed_air/`
  - `packages/consumables-core/postgres-migrations/*.sql` → `services/migrations/consumables/`
  - `packages/drawings-core/postgres-migrations/*.sql` → `services/migrations/drawings/`
- Create: `services/crates/plant-auth/src/migrator.rs` (atau modul `services/plant-worker/src/migrate.rs`)
- Modify: `services/plant-worker/src/main.rs` (tambah subcommand CLI `plant-worker migrate [--seed]` selain `--healthcheck` dan server mode)
- Modify: `services/plant-worker/Dockerfile` (pastikan direktori `services/migrations/` masuk build context untuk makro `sqlx::migrate!`)
- Modify: `compose.yaml` & `infra/deploy/compose.vps.yaml` (service `migrate` memakai image `plant-worker` dengan command `["/usr/local/bin/plant-worker", "migrate", "--seed"]` dan `mem_limit: 256m`)

**Checklist:**

- [ ] Implementasikan advisory lock (`pg_advisory_lock`) setara `takeCutoverLock` di `scripts/postgres-baseline.ts`.
- [ ] Implementasikan **Drizzle Adoption Bridge** (idempoten):
  - Untuk setiap database, cek apakah tabel `drizzle.__drizzle_migrations` ada & berisi baris (`SELECT id, hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id`), sementara `public._sqlx_migrations` belum ada atau kosong.
  - Jika ya: buat tabel `public._sqlx_migrations` memakai DDL persis `sqlx-postgres` (`version BIGINT PRIMARY KEY, description TEXT NOT NULL, installed_on TIMESTAMPTZ NOT NULL DEFAULT now(), success BOOLEAN NOT NULL, checksum BYTEA NOT NULL, execution_time BIGINT NOT NULL`).
  - Cocokkan tiap baris `drizzle.__drizzle_migrations.hash` dengan `hex(SHA-256(migration.sql.as_bytes()))` dari daftar migrasi embedded `sqlx::migrate!` (fail-fast jika ada mismatch tak terduga agar tidak pernah salah tandai versi), lalu `INSERT INTO public._sqlx_migrations (version, description, installed_on, success, checksum, execution_time)` menggunakan `migration.version` (`0`, `1`, ...) dan `migration.checksum.as_ref()` (raw SHA-384 `BYTEA`). **Jangan hapus/ubah `drizzle.__drizzle_migrations`**.
  - Jalankan `migrator.run(&pool)` secara normal untuk migrasi baru setelahnya (catatan: `sqlx::migrate!` mendukung versi `0000` sebagai `0_i64` dan mengabaikan komentar `--> statement-breakpoint`).
- [ ] Port logika `--seed` dari `scripts/postgres-baseline.ts` & `scripts/postgres-cas.ts`:
  - Idempotent seed `applications`, `equipment` + `coordinates` (Bag Filter + verifikasi katalog), lokasi `R22` (Consumables), 6 disiplin standar (Drawing Control), dan master data Compressed Air (`packages/compressed-air-core/postgres-seed.sql`).
- [ ] **CI Dual-Path Migration Test wajib:**
  - Path A: PostgreSQL 18.7 kosong → `plant-worker migrate --seed` → jalankan ulang `plant-worker migrate --seed` (idempoten).
  - Path B: PostgreSQL 18.7 diinisialisasi via skrip Drizzle lama (`scripts/postgres-baseline.ts` snapshot) → jalankan `plant-worker migrate --seed` → verifikasi `_sqlx_migrations` terisi tepat tanpa re-eksekusi DDL lama → jalankan ulang (0 error) → tambah dummy migration uji dan pastikan hanya migrasi baru yang dieksekusi.

### Task 4.3: Pindahkan Login & Change-Password UI ke `apps/portal`, Cutover Nginx, & Retire `apps/auth`

**Files:**

- Move/Integrate: `apps/auth/app/forms.tsx`, `apps/auth/app/login/page.tsx`, `apps/auth/app/change-password/page.tsx` → `apps/portal/app/auth/{login,change-password}/page.tsx` + komponen bersama (`apps/portal` tidak memiliki `basePath`, sehingga rute `/auth/login`, `/auth/change-password`, dan aset `/_next/` langsung cocok tanpa konfigurasi `basePath` tambahan; bersihkan `'@plant/auth-core'` dari `apps/portal/next.config.ts` `transpilePackages`)
- Modify: `infra/nginx/default.conf.template` & `scripts/dev-nginx.ts`:
  - Hapus `upstream auth_upstream`.
  - Arahkan seluruh `location = /_verify_*` ke `http://plant_worker_upstream/auth/internal/verify`.
  - Arahkan `location = /auth/login`, `location = /auth/change-password`, dan aset `/_next/` terkait ke `http://portal_upstream`.
  - Arahkan `location ^~ /auth/api/` dan `location ^~ /auth/manage/` ke `http://plant_worker_upstream`.
- Modify: `compose.yaml` & `infra/deploy/compose.vps.yaml`:
  - Hapus service `auth`; hapus dependency `auth` dari `portal`, `bag-filter`, `consumables`, `drawings`, `compressed-air`, `nginx`.
  - Arahkan `AUTH_INTERNAL_URL=http://plant-worker:8080` untuk semua service yang masih memerlukannya.
  - Tambahkan `AUTH_DATABASE_URL` ke `plant-worker`, set `PG_AUTH_POOL_MAX_CONNECTIONS=4`, dan naikkan budget VPS `plant-worker` ke `mem_limit: 384m`, `cpus: 1.25`.
- Delete (setelah seluruh E2E hijau): `apps/auth/`, `packages/auth-core/` (kecuali jika masih ada helper TS kecil yang diperlukan sementara — targetkan 0 sisa `better-auth` di `package.json`/`pnpm-lock.yaml`).
- Modify: `.agents/skills/tq-cmms-ops/` & `infra/ops/health-check.py` (update daftar service runtime dari 12 → 11 tanpa `auth`).

**Phase 4 Verification & VPS Maintenance Rollout:**

- [ ] `grep -n 'openssl-sys' services/Cargo.lock` kosong; `cargo fmt --all -- --check`; `cargo clippy --workspace --all-targets -- -D warnings`; `cargo test --workspace --locked`.
- [ ] `git diff --exit-code packages/contracts/src/generated` bersih.
- [ ] `pnpm typecheck`, `pnpm test`, serta E2E auth (login, lockout 5× gagal, auto-upgrade scrypt→argon2id, ganti password, revoke session instan, RBAC seluruh 5 aplikasi, Auth YOLO).
- [ ] **VPS Rollout (Maintenance Window ~5 menit):** Backup penuh → `maintenance on` → build `plant-worker`, `portal`, `nginx` sequential → jalankan `plant-worker migrate --seed` (verifikasi adopsi `_sqlx_migrations`) → `TRUNCATE plant_auth.sessions;` (1× reset sesi bersih) → `up -d` + stop/remove `tq-cmms-auth-1` → verifikasi login pengguna eksisting dengan password lama berhasil & hash ter-upgrade ke `argon2id` → `maintenance off`.
- [ ] **Rollback Phase 4:** Jika gagal sebelum hapus container lama, `git checkout <prev-sha>`, jalankan image tag sebelumnya (termasuk `auth`), `drizzle.__drizzle_migrations` tetap utuh, dan pengguna login ulang.

---

## Phase 5: All Read-Heavy APIs & Search Core Consolidation

**Objective:** Memindahkan seluruh endpoint `GET` (daftar, detail, filter, summary, dashboard) untuk 4 domain + Portal ke `plant-worker`, mengkonsolidasikan `packages/search-core` (Meilisearch query, circuit breaker, filter builder, admin settings, reindex) sepenuhnya ke Rust, serta memutus ketergantungan DB pada halaman SSR read-only.

### Task 5.1: Consolidate Meilisearch Query, Admin, & Reindex (`plant-worker`)

**Files:**

- Create: `services/crates/plant-common/src/search.rs` (filter quoting `quote_meili_string`, circuit breaker 3 failures / 15s open, index settings builder dengan locked `filterableAttributes` & `sortableAttributes`, synonym compiler)
- Modify: `services/plant-worker/src/workers/search_outbox.rs` & `services/plant-worker/src/handlers/search.rs`
- Add CLI/Endpoint: `POST /api/admin/search/reindex` (atau `POST /internal/search/reindex` dengan PostgreSQL advisory lock) menggantikan container `search-ops` Node jika memungkinkan
- Delete: `packages/search-core/` (setelah seluruh pemanggil di `portal`, `consumables`, `drawings` berpindah ke Rust)

**Checklist:**

- [ ] Parity test ketat terhadap semua kasus di `tests/unit/search-core.test.ts`:
  - Quote escaping melawan filter injection (`" OR voided = true`).
  - `typoTolerance.disableOnNumbers = true` dan `disableOnAttributes` untuk kode pabrik (`mmid`, `rack`, `number`, `wo`, `hec`, `reservationNo`, `costCenter`, `hac`, `otherHacs`).
  - Circuit breaker & fallback otomatis ke PostgreSQL (`pg_trgm`/`ILIKE`) dalam <1 detik saat Meilisearch berhenti.
  - RBAC scope enforcement lintas semua peran **Drawing Control** & **Consumable Room R22**.

### Task 5.2: Read APIs per Domain Crate

**Files:**

- `services/crates/plant-consumables/src/reads.rs`: `GET /consumables/api/{materials,inventory,documents,documents/:id,movements,categories,summary,dashboard}` (termasuk live stock hydration pasca-Meilisearch & sanitasi `location*`).
- `services/crates/plant-drawings/src/reads.rs`: `GET /drawings/api/{drawings,drawings/:id,revisions/:id,requests,requests/:id,disciplines,hacs,notifications,actionable,verify/:token}` (publik `/drawings/verify/:token` tetap `no-referrer` + `Cache-Control: no-store`, tanpa kebocoran WIP/void).
- `services/crates/plant-cas/src/reads.rs`: `GET /compressed-air/api/{dashboard,areas,assets,sessions,sessions/:id,observations,breakdowns,watchlist,meter-events,history,imports}` (menghormati area scope **Grant**).
- `services/crates/plant-bag/src/reads.rs`: `GET /bag-filter/api/{equipment,equipment/:code/batches,batches,batches/:id,audit,brands}` (melengkapi `state`, `dashboard`, `portal-summary` yang sudah di Rust).
- `services/plant-worker/src/handlers/portal.rs`: `GET /api/portal/summary` & `/api/bootstrap` (agregasi paralel lintas 4 domain langsung di memori Rust tanpa HTTP fan-out antar container Node).

**Checklist:**

- [ ] Tambahkan `#[derive(TS)]` untuk seluruh response DTO read dan ekspor ke `packages/contracts/src/generated/{consumables,drawings,cas,bag,portal}/`.
- [ ] Tambah gate CI di `.github/workflows/ci.yml`:
  - Jalankan `cargo test --workspace --locked` (termasuk export `ts-rs`) → verifikasi `git diff --exit-code packages/contracts/src/generated`.
- [ ] Update `infra/nginx/default.conf.template` dan `scripts/dev-nginx.ts` untuk merutekan endpoint read ke `plant_worker_upstream` (untuk path yang melayani `GET` dan `POST` sekaligus selama transisi Phase 5, gunakan `map $request_method $<domain>_api_upstream { GET plant_worker_upstream; HEAD plant_worker_upstream; default <domain>_upstream; }` + `proxy_pass http://$<domain>_api_upstream;` yang bekerja deterministik dengan `resolver 127.0.0.11` tanpa hack `if` atau keterbatasan `limit_except`). Pertahankan mutasi ke container domain Next.js hingga Phase 6A–6D.
- [ ] Bersihkan `'@plant/search-core'` dari `transpilePackages` di `apps/{portal,consumables,drawings}/next.config.ts` setelah `packages/search-core/` dihapus.
- [ ] Mulai migrasi SSR read pages yang sederhana ke internal `fetch('http://plant-worker:8080/...')` sambil meneruskan header `Cookie` & `X-Request-Id`.

**Phase 5 Verification:**

- [ ] Golden JSON parity test (Rust vs Node) untuk seluruh endpoint read sebelum memindahkan rute Nginx.
- [ ] `cargo fmt`/`clippy`/`test`, zero `openssl-sys`, `ts-rs` drift check, `pnpm typecheck`, `pnpm test`, Playwright E2E lintas modul.
- [ ] Soak test 3–5 hari di VPS; pantau `X-Plant-Served-By: plant-worker` & 0 error 5xx.

---

## Phase 6A: Consumable Room R22 Writes (`plant-consumables`)

**Objective:** Memindahkan seluruh operasi tulis **Consumable Room R22** ke `services/crates/plant-consumables` dan menghapus akses PostgreSQL dari `apps/consumables`.

**Files:**

- Create: `services/crates/plant-consumables/src/{writes.rs,ledger.rs,models.rs}`
- Modify: `services/plant-worker/src/routes/consumables.rs`
- Modify: `apps/consumables/app/documents/[id]/page.tsx` (ganti import `@plant/consumables-core` dengan SSR `fetch()` ke `plant-worker`)
- Modify: `infra/nginx/default.conf.template` (`location ^~ /consumables/api/` → `plant_worker_upstream` seluruh method)
- Delete: `apps/consumables/app/api/`, `packages/consumables-core/` (kecuali jika masih ada konstanta UI yang dipindah ke `@plant/contracts`)

**Checklist:**

- [ ] Port aturan bisnis presisi tinggi dari `packages/consumables-core/src/`:
  - Transaksi `Consume`, `Return`, `Picklist`, dan penyesuaian stok memakai `rust_decimal::Decimal` + `SELECT ... FOR UPDATE` pada baris stok **Material** agar tidak pernah terjadi negative stock race.
  - Idempotency key handling, konversi satuan kemasan SAP ↔ R22 (`pack_size`), penomoran dokumen atomik, dan penulisan `search_outbox` dalam transaksi yang sama.
  - CRUD **Material** & impor katalog material (validasi MMID unik, ambang kritis, aktivasi/deaktivasi).
  - Sanitasi field `location*` pada seluruh respons sesuai kebijakan R22 single-room.
- [ ] Pastikan `apps/consumables` tidak lagi memerlukan `CONSUMABLES_DATABASE_URL`, `pg`, atau `drizzle-orm` di `compose.yaml` & `package.json`.
- [ ] Verifikasi: Rust concurrency test (paralel `Consume` pada stok terbatas tidak pernah minus), parity test, E2E Consumables penuh (`documents`, `inventory`, `materials`, PDF Typst download).

---

## Phase 6B: Drawing Control Uploads, Storage Write Ownership, & Approval Workflow (`plant-drawings`)

**Objective:** Memindahkan seluruh operasi tulis **Drawing Control**, alur persetujuan 3 gerbang (`Draft Review` → `Technical Check` → `Approval`), upload/streaming berkas, dan kepemilikan write `object_store` (`fs` ↔ `s3`) ke `plant-worker`, sambil menurunkan container `drawings` dari `1536m` ke `512m` tanpa mount volume maupun kredensial S3.

**Files:**

- Create: `services/crates/plant-drawings/src/{storage.rs,uploads.rs,streaming.rs,approval.rs,requests.rs,writes.rs}`
- Modify: `services/plant-worker/src/workers/housekeeping.rs` (hapus HTTP callback `/drawings/internal/housekeeping/staged-files`; bersihkan staged files langsung lewat `plant_drawings` DB + `object_store::ObjectStore::delete`)
- Modify: 7 SSR `page.tsx` di `apps/drawings/app/` (`[section]`, `library/[id]`, `library/[id]/edit`, `library/[id]/review`, `requests/[id]`, `verify/[token]`, `view/[revisionId]`) agar memakai SSR `fetch()` ke `plant-worker` (dengan forward `Cookie` dan public fetch untuk `verify/[token]`)
- Modify: `infra/nginx/default.conf.template`:
  - `location = /drawings/api/uploads` (`client_max_body_size 30m`, `proxy_request_buffering off`, timeout `120s`) → `plant_worker_upstream`
  - `location ^~ /drawings/api/` → `plant_worker_upstream`
- Modify: `compose.yaml` & `infra/deploy/compose.vps.yaml`:
  - Pindahkan volume mount `drawings-data` (`rw`) dan/atau env S3 write (`DRAWINGS_STORAGE_DRIVER`, `DRAWINGS_S3_*`) ke `plant-worker`.
  - Pertahankan `drawings-renderer` tetap `:ro` / S3 read-only (`GetObject`).
  - Hapus volume mount, kredensial S3, dan `DRAWINGS_DATABASE_URL` dari `drawings` Next.js; turunkan `drawings` budget dari `1536m / 1.5 CPU` → **`512m / 0.75 CPU`**, `NODE_OPTIONS=--max-old-space-size=320`.
- Delete: `apps/drawings/app/api/`, `apps/drawings/app/internal/`, `packages/drawings-core/`, dan dependency `@aws-sdk/client-s3` dari `package.json`.

**Checklist:**

- [ ] Implementasikan `plant-drawings/src/storage.rs` menggunakan `object_store` (`LocalFileSystem` & `AmazonS3` dengan `rustls`, nol `openssl-sys`) + validasi logical storage key ketat (tolak leading `/`, `..`, `\`, karakter kontrol).
- [ ] Implementasikan streaming upload (`POST /drawings/api/uploads`):
  - Sesuai `apps/drawings/app/api/[...path]/route.ts`, endpoint menerima **raw binary body** + header metadata (tidak perlu fitur `axum/multipart`). Pasang `.layer(DefaultBodyLimit::disable())` sebelum `.layer(RequestBodyLimitLayer::new(30 * 1024 * 1024))` dan stream `Body::into_data_stream()` via `tokio_util::io::StreamReader` (fitur `tokio-util/io`) ke file sementara sambil menghitung SHA-256 dan menegakkan batas `DRAWINGS_MAX_PDF_MB` (25 MiB) agar heap `plant-worker` tetap rendah.
  - Teruskan ke `drawings-renderer` (`/internal/pdf/process` atau `/internal/images/optimize`), tulis objek final secara streaming (`put_multipart` untuk file besar) ke `object_store`, catat row `files` / `staged_files` di `plant_drawings`.
- [ ] Implementasikan serving file (`GET /drawings/api/files/:id/...`) dengan dukungan strong deterministic `ETag` berbasis `files.sha256` (`"<sha256>"` — konsisten lintas driver `fs` dan `s3`, tanpa bergantung pada synthetic inode ETag milik `LocalFileSystem`), `If-None-Match` (`304`), HTTP `Range` (`206 Partial Content` via `object_store::GetOptions::new().with_range(...)`), dan `Content-Disposition` aman.
- [ ] Implementasikan **Approval State Machine** sebagai enum Rust exhaustive:
  - Transisi **Buat drawing** → **Draft Review** (`Drafting SPV`) → **Technical Check** (`Engineer (Checker)`) → **Approval** (`Approver`) → **Released Drawing** (memanggil `drawings-renderer` `/internal/pdf/stamp` + tulis hasil ber-stamp ke `object_store` + mark revisi lama `Obsolete` + enqueue `preview_warm_jobs` & `search_outbox` atomik).
  - **Unggah Legacy** (`Admin`), pembatalan **Void**, pengelolaan **HAC** & disiplin, serta **Drawing Request** + notifikasi in-app.
  - Seluruh pesan galat/notifikasi memakai istilah baku `AGENTS.md` & `GLOSSARY.md`.
- [ ] Verifikasi izin filesystem pada volume VPS lama (`files/` & `files/<YYYY>/` tetap readable `0644`/`0755` bagi user `drawings-renderer` `:ro` saat `plant-worker` menulis file baru).
- [ ] Verifikasi: Rust unit/integration test state machine, streaming 25 MiB + Range 206, E2E Drawing Control penuh (termasuk verifikasi QR publik `/drawings/verify/:token`, legacy upload, direct housekeeping tanpa HTTP callback).

---

## Phase 6C: Compressed Air Supply Writes & Unified Direct Import (`plant-cas`)

**Objective:** Memindahkan seluruh operasi tulis **Compressed Air Supply** dan jalur impor CSV/XLSX langsung ke `services/crates/plant-cas` serta menghapus akses PostgreSQL dari `apps/compressed-air`.

**Files:**

- Create: `services/crates/plant-cas/src/{writes.rs,imports.rs,models.rs}`
- Modify: `services/plant-worker/src/routes/compressed_air.rs`
- Modify: `infra/nginx/default.conf.template`:
  - `location = /compressed-air/api/imports` (`client_max_body_size 8m`) → `plant_worker_upstream`
  - `location ^~ /compressed-air/api/` → `plant_worker_upstream`
- Delete: `apps/compressed-air/app/api/`, `packages/compressed-air-core/`

**Checklist:**

- [ ] Port seluruh endpoint tulis dengan validasi **Area** scope **Grant** ketat:
  - **Inspection Session** (create, edit, revision history, validasi pembacaan & anomali hour-meter).
  - **Meter Event**, **Breakdown**, **Watchlist**, dan CRUD master **Area** / **Asset** + pengaturan visibilitas.
- [ ] Implementasikan **Unified Direct CSV/XLSX Import** (`POST /compressed-air/api/imports`):
  - Parse CSV (`csv` crate) atau `.xlsx`/`.xls` (`calamine` crate di `spawn_blocking`) langsung menjadi struct tervalidasi dan insert transaksional ke `plant_compressed_air` — menghapus double round-trip HTTP & serialisasi JSON base64 intermediate.
  - Pertahankan batas ukuran `5 MB` dan batas baris aman + laporan error per baris yang identik dengan UI eksisting.
- [ ] Hapus `COMPRESSED_AIR_DATABASE_URL`, `pg`, dan `drizzle-orm` dari `apps/compressed-air`.
- [ ] Verifikasi: Parity test import CSV & XLSX (termasuk tanggal serial Excel & UAT-44), validasi area scope, E2E Compressed Air penuh.

---

## Phase 6D: Bag Filter Writes, Unified YOLO Admin Workbench, & Final Node Backend Cleanup

**Objective:** Memindahkan operasi tulis **Bag Filter** dan mengkonsolidasikan seluruh **YOLO Admin Workbench** (`3,289` LOC lintas 4 file TS) menjadi 1 modul Rust terpadu, lalu menghapus seluruh sisa `pg`, `drizzle-orm`, dan `packages/*-core` backend dari monorepo Node.js sehingga seluruh UI app menjadi thin shell siap Phase 7 (SPA).

**Files:**

- Create: `services/crates/plant-bag/src/writes.rs`
- Create: `services/crates/plant-common/src/yolo.rs` + registrasi descriptor tabel per domain di `plant-{auth,bag,consumables,drawings}`
- Modify: `apps/bag-filter/app/equipment/[code]/page.tsx` (ganti import `@plant/bag-core` dengan SSR `fetch()` ke `plant-worker`)
- Modify: `infra/nginx/default.conf.template` (`location ^~ /bag-filter/api/` dan `location ^~ /api/` → `plant_worker_upstream`)
- Delete: `apps/bag-filter/app/api/`, `apps/portal/app/api/`, `packages/bag-core/`, `packages/server/` (bila sudah 0 pemanggil), seluruh `drizzle.config.*`, `scripts/postgres-baseline.ts`, dan hapus `pg` / `drizzle-orm` / `drizzle-kit` / `better-auth` dari `package.json` & `pnpm-lock.yaml`.

**Checklist:**

- [ ] Port tulis **Bag Filter**:
  - **Replacement Batch** (validasi koordinat **Position** milik **Equipment**, validasi Work Order, merek bag, pembaruan umur posisi atomik).
  - **Batch Cancellation** (restore riwayat posisi sebelumnya tanpa menghapus jejak audit).
- [ ] Implementasikan **Unified Rust YOLO Admin Workbench**:
  - Satu engine bersama di `plant-common/src/yolo.rs` memakai **typed table allowlist** (`enum YoloTable` + daftar kolom statis yang diizinkan per tabel, **nol interpolasi nama tabel/kolom bebas dari input user**).
  - Seluruh nilai filter/update terikat via parameterized SQL (`sqlx::QueryBuilder::push_bind`).
  - Fail-closed gate `YOLO_ADMIN_EMAILS` + wajib `Admin sistem` + audit trail lengkap ke tabel audit masing-masing DB.
- [ ] Audit pembersihan akhir Node.js:
  - Pastikan `rg "drizzle-orm|from 'pg'|@aws-sdk/client-s3|better-auth" apps/ packages/` mengembalikan **0 hasil**.
  - Pastikan tidak ada lagi container Next.js yang menerima `*_DATABASE_URL` di `compose.yaml` maupun `infra/deploy/compose.vps.yaml`.
  - Verifikasi `apps/portal`, `apps/bag-filter`, `apps/consumables`, `apps/drawings`, `apps/compressed-air` hanya berkomunikasi lewat HTTP API ke `plant-worker` (stateless UI shells).

---

## Cross-Cutting Verification Matrix (Mandatory on Every Phase PR)

| Gate                               | Command / Check                                                                                                                    | Pass Criteria                                                                         |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| **Zero OpenSSL**                   | `grep -n 'openssl-sys' services/Cargo.lock`                                                                                        | Exit 1 / 0 matches                                                                    |
| **Rust Format & Lint**             | `cargo fmt --all -- --check` & `cargo clippy --workspace --all-targets -- -D warnings` (di `rust:1.100.1-bookworm`)                | 0 warnings, 0 errors                                                                  |
| **Rust Tests & `ts-rs`**           | `cargo test --workspace --locked` + `git diff --exit-code packages/contracts/src/generated`                                        | 100% pass, 0 DTO drift                                                                |
| **Docker Multi-Image Build**       | `docker build --target builder -f services/drawings-renderer/Dockerfile services` & `-f services/plant-worker/Dockerfile services` | Build clean & deterministik tanpa DB                                                  |
| **Migration Dual-Path (Phase 4+)** | Fresh PG 18.7 (`migrate --seed` × 2) + Drizzle-seeded PG 18.7 → adoption bridge → second run                                       | 0 error, `_sqlx_migrations` valid, `drizzle.__drizzle_migrations` utuh                |
| **Node Typecheck & Unit**          | `pnpm typecheck` & `pnpm test`                                                                                                     | 100% pass                                                                             |
| **Live Integration & Parity**      | Stack Docker `plant-v2-test` (PG 18.7 + Meilisearch + Rust + Next.js + Playwright E2E)                                             | 100% pass, 0 SQL decode error, 0 silent fallback                                      |
| **PG Pool & RSS Audit**            | `pg_stat_activity` (`application_name='plant-worker'`) & `docker stats --no-stream`                                                | `plant-worker` ≤ 16 conns, total cluster jauh di bawah 80, RSS nyaman di bawah `384m` |

---

## Phase 7 Readiness Checklist (Post-Phase 6D Hand-off)

Saat Phase 6D selesai dan stabil di produksi, repositori memenuhi seluruh prasyarat untuk transisi SPA (Vite/React) di Phase 7 secara independen tanpa menyentuh backend lagi:

- [ ] **100% endpoint `/api/*` & `/<app>/api/*` dilayani Rust** (`X-Plant-Served-By: plant-worker`) dengan JSON kontrak stabil yang digenerasi oleh `ts-rs` di `packages/contracts/src/generated/`.
- [ ] **0 aplikasi Next.js** yang menyentuh PostgreSQL, Drizzle, Meilisearch, maupun storage `fs`/`s3`.
- [ ] **0 ketergantungan pada Server Actions atau Next.js API Routes**; seluruh 9 bekas halaman SSR sudah menggunakan HTTP API publik/internal yang sama.
- [ ] **Login & session cookie** sepenuhnya independen dari framework frontend (dikelola `plant-auth` + Nginx `auth_request`).
