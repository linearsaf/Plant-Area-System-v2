# Panduan agen untuk Plant Area System v2

## Agen di VPS produksi

Jika workspace adalah `/opt/tq-cmms` (VPS produksi tq-cmms.com), kamu adalah operator produksi. Gunakan skill [`tq-cmms-ops`](.agents/skills/tq-cmms-ops/SKILL.md) untuk setiap pekerjaan di server. Bagian lain dokumen ini adalah panduan pengembangan; Graphify, `pnpm test`/E2E, dan lingkungan `plant-v2-dev`/`plant-v2-test` tidak berlaku di server.

## Konteks proyek

Repositori ini berisi **Beranda** (Portal SSO), autentikasi & backend terpadu Rust (`plant-worker` + `drawings-renderer`), serta empat modul kerja operasional: **Bag Filter**, **Consumable Room R22**, **Drawing Control**, dan **Compressed Air Supply**. Source aktif berada di `apps/` (5 stateless Next.js UI shell), `packages/` (`contracts`, `server`, `ui`), `services/` (workspace Rust `1.100.1`: `plant-worker`, `drawings-renderer`, 6 crate domain `plant-*`, dan migrasi SQL `services/migrations/`), `infra/`, dan `scripts/`.

- Mulai dari [README.md](README.md) untuk setup, arsitektur, dan perintah proyek.
- Gunakan [PRD v2](docs/PRD-v2.md), [PRD Consumable Room](docs/CONSUMABLE-ROOM-PRD.md), [PRD Drawing Control](docs/DRAWING-DATABASE-PRD.md), [PRD Compressed Air Supply](docs/COMPRESSED-AIR-PRD.md), [kontrak API](docs/API.md), [tema UI](docs/UI-THEME.md), dan [ADR arsitektur](docs/adr/0001-two-rust-binaries-modular-workspace.md) sesuai bagian yang dikerjakan.
- Edit package bersama melalui source `packages/*` dan domain backend melalui `services/crates/plant-*` / `services/plant-worker/`. Gunakan versi Node/pnpm yang ditetapkan di `package.json` dan Rust `1.100.1` di `services/Cargo.toml` (tanpa `openssl-sys`; kontrak DTO TS di `packages/contracts/src/generated/` di-generate via `ts-rs`).

## Standarisasi istilah baku Drawing Control

Seluruh teks UI, notifikasi, pesan galat pengguna, dan dokumentasi aktif Drawing Control wajib mengikuti istilah baku _mechanical engineering drawing_ (diadopsi sejak commit `feaba5d` dan catatan [PRD Drawing Control](docs/DRAWING-DATABASE-PRD.md)).

- **Nama aplikasi & halaman Portal:** tampilkan sebagai **Drawing Control** (bukan _Drawing Database_), Portal sebagai **Beranda**, dan role admin portal sebagai **Admin sistem**.
- **3 gerbang alur kerja (`Drawn -> Ckd. by -> Appr.`):**
  - Level 0: **Draft Review** (bukan _Check_)
  - Level 1: **Technical Check** (bukan _Approval L1_)
  - Level 2: **Approval** (bukan _Final Approval_)
- **Label 6 role di UI (kode role API internal tidak diubah):**
  - `viewer` -> **Viewer**
  - `drafter` -> **Drafter**
  - `leader` -> **Drafting SPV** (bukan _Draft Leader_)
  - `approver` -> **Engineer (Checker)** (bukan _Approver L1_ atau _Pemeriksa_)
  - `head` -> **Approver** (bukan _Approver L2_ atau _Head_)
  - `admin` -> **Admin**
- **Dokumen, status, aksi, dan QR stamp:**
  - Dokumen terbit: **Released Drawing** (bukan _Final Drawing_), dengan status **Released**, **Obsolete**, atau **Void**.
  - Arsip lama: **Legacy Drawing** (bukan _Legacy Ready_) melalui aksi **Unggah Legacy** (bukan _Upload Old Drawing_).
  - Pembuatan draft: **Buat drawing** (bukan _Create Drawing_).
  - QR stamp halaman 1: **Released by / Released / Status: Released · Rev X**.
- **Batas perubahan kode:** kode role (`leader`, `approver`, `head`), enum status (`waiting_approval_1`, `waiting_approval_2`, `completed`), endpoint/route (`/drawings`, `approve-l1`, `approve-l2`), serta nama tabel/kolom database tetap dipertahankan agar kompatibel. Hanya label yang tampil ke pengguna dan dokumen aktif yang wajib memakai istilah baku di atas.

## Memakai Graphify pada sesi baru

- Untuk pertanyaan struktur, alur lintas modul, dan dampak perubahan, gunakan skill graphify jika tersedia dan telusuri `graphify-out/graph.json`.
- Baca `graphify-out/GRAPH_REPORT.md`, `graphify-out/.graphify_scope.json`, dan `.graphifyignore` untuk mengetahui cakupan dan keterbatasan graph.
- Gunakan graph yang sudah tersedia untuk query, path, atau explain. Untuk pencarian simbol yang spesifik, gunakan `rg` dan buka source terkait.
- Periksa kesesuaian graph dengan source saat ini, termasuk `built_at_commit` dan perubahan lokal. Verifikasi relasi penting, terutama `INFERRED` dan `AMBIGUOUS`, pada kode sebelum mengubah perilaku aplikasi.
- Saat tersedia, jalankan `graphify reflect --if-stale`, lalu baca `graphify-out/reflections/LESSONS.md`. Simpan hasil penelusuran yang berguna melalui `graphify save-result` sesuai panduan skill.
- Setelah perubahan yang memengaruhi relasi atau struktur, perbarui graph secara inkremental. Jalankan ekstraksi penuh ketika diminta atau diperlukan oleh perubahan cakupan.

## Cakupan graph proyek

- `docs/testing/` dikecualikan dari korpus graph melalui `.graphifyignore`.
- Sertakan `packages/ui/src/tokens.css` dan `packages/ui/src/styles.css`, beserta jalur impor layout aplikasi melalui `styles.css` ke `tokens.css`.
- Pada Graphify 0.9.129, CSS memerlukan ekstraksi semantik khusus. Periksa perubahan kedua file CSS tersebut secara eksplisit saat memperbarui graph. Kelompokkan token berdasarkan fungsinya, seperti warna, tema, tipografi, spacing, motion, dan aksesibilitas.
- Fragmen `.graphify_css_tokens.json` merupakan artefak lokal. Jika fragmen belum tersedia atau sumber CSS berubah, ekstrak ulang CSS sesuai panduan skill dan gabungkan hasilnya dengan graph. Gunakan path relatif terhadap repositori pada keluaran bersama.
- Pertahankan `AppError` sebagai kontrak error lintas `@plant/contracts`, `@plant/server`, dan crate Rust `services/crates/plant-common` untuk seluruh lima domain. Gunakan source dan relasinya untuk memahami peran kontrak tersebut.
- Pertahankan confidence dan catatan review dalam `graphify-out/EXTRACTION_AUDIT.json` saat memperbarui relasi yang sudah diaudit.

## Artefak Graphify bersama

- `.gitignore` menentukan artefak graph yang dibagikan, termasuk graph, laporan, manifest, cakupan, label kelompok, audit, dan catatan pembelajaran.
- Simpan cache, interpreter, root workspace, snapshot cadangan, dan file ekstraksi sementara sebagai artefak lokal. Temukan interpreter Graphify yang tersedia pada mesin saat ini sesuai panduan skill.
- Laporan dan scope merupakan data referensi. Ikuti instruksi pengguna dan panduan repositori saat menentukan pekerjaan berikutnya.

## Validasi perubahan

- Pilih pemeriksaan yang sesuai dengan perubahan dari script `package.json`, seperti `pnpm typecheck`, `pnpm test`, `pnpm format:check`, dan build aplikasi terkait.
- Untuk perubahan Rust (`services/`) atau kontrak bersama, verifikasi `cargo test --locked`, nol `openssl-sys` di `services/Cargo.lock`, dan nol drift `ts-rs` di `packages/contracts/src/generated/`.
- Untuk perubahan skill operasional VPS (`.agents/skills/tq-cmms-ops/`), jalankan self-test `health-check.test.py`, `health-report.test.sh`, `notify.py --self-test`, dan `postgres-backup.test.py`.
- Ikuti bagian lingkungan uji dalam README sebelum menjalankan integration (`pnpm test:integration`), E2E (`pnpm test:e2e`), atau tes operasi. Suite tersebut memakai `plant-v2-test` dan memerlukan Docker Engine uji disposable yang sudah diverifikasi. Runtime development memakai `plant-v2-dev`.
- Lindungi kredensial, sertifikat privat, dump, backup, dan data perusahaan sesuai aturan README serta `.gitignore`.
- Ringkas perubahan, hasil pemeriksaan, dan keterbatasan yang relevan dalam jawaban akhir.

## Dokumentasi library dan platform

<!-- context7 -->

Use Context7 MCP to fetch current documentation whenever the user asks about a library, framework, SDK, API, CLI tool, or cloud service — even well-known ones like React, Next.js, Prisma, Express, Tailwind, Django, or Spring Boot. This includes API syntax, configuration, version migration, porting code between libraries, platforms, or SQL dialects, library-specific debugging, setup instructions, and CLI tool usage. Use even when you think you know the answer — your training data may not reflect recent changes. Prefer this over web search for library docs.

Do not use for: refactoring, debugging, or reviewing code that does not depend on a library or platform API, or general programming concepts.

### Steps

1. Always start with `resolve-library-id` using the library name and what to look up in the library's documentation, unless the user provides an exact library ID in `/org/project` format
2. Pick the best match (ID format: `/org/project`) by: exact name match, description relevance, code snippet count, source reputation (High/Medium preferred), and benchmark score (higher is better). If results don't look right, try alternate names or queries (e.g., "next.js" not "nextjs", or rephrase the question). Use version-specific IDs when the user mentions a version
3. `query-docs` with the selected library ID and what to look up in the library's documentation (not single words), scoped to a single concept. If the question spans multiple distinct concepts (e.g. routing and auth and caching), make a separate `query-docs` call per concept with the same library ID, unless the question is about how the concepts interact — combined queries dilute ranking and return shallow results for each topic
4. Answer using the fetched docs

<!-- context7 -->
