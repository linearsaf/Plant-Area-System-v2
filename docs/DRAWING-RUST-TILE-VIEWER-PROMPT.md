# Prompt Handover Claude Code — MVP Rust Adaptive Tiling PDF Viewer (`axum` + `pdfium-render`)

> Serahkan seluruh dokumen ini bersama `docs/DRAWING-RUST-TILE-VIEWER-PRD.md` ke **Claude Code**. Dokumen disusun 3 Desember 2026 pada repo **Plant Area System v2** (`TQ-CMMS`) setelah PR #22 (`fix/drawings-mobile-pdf-crash`, `6be0676`) di-merge ke `main`.

---

## 0. Peran, Konteks, dan Setup Branch

Kamu adalah senior full-stack & systems engineer di monorepo **Plant Area System v2** (`pnpm`, Next.js App Router, React, TypeScript, Drizzle/MySQL 8.4, Docker Compose, dan Rust).

Tugasmu adalah mengimplementasikan **MVP Server-Side Adaptive Tiling PDF Viewer** untuk **Drawing Database** (`/drawings`) menggunakan sidecar **Rust (`axum` + `pdfium-render`)**, sekaligus mempromosikan tombol **Buka di tab baru** langsung ke toolbar utama mobile.

**Langkah Git pertama sebelum mengubah apa pun:**

1. Pastikan tidak bekerja di branch lama `fix/drawings-mobile-pdf-crash` (PR #22 sudah di-merge).
2. Jalankan `git fetch origin main` lalu buat branch baru dari `origin/main`, misalnya:
   ```bash
   git checkout -b feat/drawings-rust-tile-viewer origin/main
   ```

---

## 1. Bacaan Wajib Sebelum Menulis Kode

Baca file berikut secara berurutan agar desainmu konsisten penuh dengan arsitektur, kontrak error, dan guard keamanan repo:

1. `AGENTS.md` dan `README.md` (konvensi proyek, lingkungan uji, keamanan, dan perintah verifikasi).
2. `docs/DRAWING-RUST-TILE-VIEWER-PRD.md` (spesifikasi MVP utama, piramida tile, kontrak endpoint, UX mobile, pitfall PDFium, dan acceptance criteria).
3. `docs/DRAWING-DATABASE-PRD.md` §6–§7 dan `docs/API.md` §`Drawing Database v1`.
4. Source backend & storage Drawings:
   - `packages/drawings-core/src/drawings.ts` (`revisionFile`)
   - `packages/drawings-core/src/files.ts` (`serveFile`, `matchesEtag`)
   - `packages/drawings-core/src/storage.ts` (`Storage`, `FsStorage`, `S3Storage`)
   - `packages/drawings-core/src/config.ts` & `packages/drawings-core/src/index.ts`
   - `packages/server/src/index.ts` (pola `x-plant-service-token` & `AppError`)
   - `apps/drawings/app/api/[...path]/route.ts`
5. Source frontend Drawings viewer:
   - `apps/drawings/app/pdf-viewer.tsx`
   - `apps/drawings/app/pdf-viewer-core.tsx`
   - `apps/drawings/app/pdf-viewer-profile.ts`
   - `apps/drawings/app/drawing-view.tsx`, `apps/drawings/app/review-panel.tsx`, `apps/drawings/app/view/[revisionId]/page.tsx`, `apps/drawings/app/pdf-upload.tsx`
   - `apps/drawings/app/drawings.css`
6. Infrastruktur, CI, Dev, Ops, dan Tests:
   - `compose.yaml` dan `infra/deploy/compose.vps.yaml`
   - `infra/nginx/default.conf.template` dan `infra/nginx/drawings-headers.conf`
   - `scripts/dev.ts`, `scripts/e2e-selection.ts`, `.github/workflows/ci.yml`, `.env.example`
   - `tests/e2e/drawings.spec.ts` dan `tests/unit/e2e-selection.test.ts`
   - `.agents/skills/tq-cmms-ops/SKILL.md`

---

## 2. Urutan Implementasi Bertahap

Kerjakan berurutan agar setiap lapisan teruji sebelum lanjut ke lapisan berikutnya.

### Fase 1 — Sidecar Rust (`services/drawings-renderer/`)

1. Buat `services/drawings-renderer/Cargo.toml`, `Cargo.lock`, dan `src/{main,config,auth,pyramid,pdf,cache,routes}.rs` sesuai §5 di `docs/DRAWING-RUST-TILE-VIEWER-PRD.md`.
2. Pastikan poin kritis ini terpenuhi:
   - Auth constant-time (`subtle::ConstantTimeEq`) pada `X-Plant-Service-Token` untuk semua route `/internal/*`.
   - Validasi ketat `:sha256` (`^[0-9a-f]{64}$`) dan verifikasi hash saat streaming `PUT` (batas `MAX_PDF_BYTES` default 30 MiB).
   - 1 OS worker thread khusus `pdfium-worker` dengan bounded queue (`32`), max `2` `PdfDocument` terbuka, drop otomatis setelah `30s` idle.
   - Tile render memakai `PdfRenderConfig::set_fixed_size` + `.clip(0, 0, tile_w, tile_h)` + `.render_form_data(false)` + `.render_annotations(true)` + `.reset_matrix(...)` — **jangan double-rotate** `/Rotate` intrinsik PDF.
   - Encoding lossy WebP (`webp` crate / `libwebp`, kualitas ~82) dilakukan di `spawn_blocking` (terbatas `Semaphore(2)`) di luar worker PDFium.
   - Cache disk (`pdfs/` <= 128 MB, `tiles/` <= 300 MB) menulis secara atomik (`.tmp` -> `rename`), memperbarui `mtime` saat hit, mengevict LRU, dan memakai singleflight per render key.
3. Buat `services/drawings-renderer/Dockerfile`:
   - Multi-stage build (`rust:1.86-bookworm` -> `cargo test --locked` -> `cargo build --release --locked`).
   - Stage `pdfium`: download `bblanchon/pdfium-binaries` **versi Chromium ter-pin** (mendukung `TARGETARCH` `amd64`/`arm64`) dengan **verifikasi `sha256sum`**.
   - Runtime `debian:bookworm-slim` (glibc), user non-root `renderer`, built-in `--healthcheck` (tanpa perlu `curl`).
4. Verifikasi Fase 1: bangun image `plant-drawings-renderer:smoke`, jalankan container dengan `--memory=384m`, uji `401` tanpa token, `PUT` PDF A1/A0 multi-halaman -> `GET /pages`, `/preview`, dan `/tile?z=3&x=0&y=0`, cek `RIFF....WEBP` + ukuran `512x512` + `docker stats`.

### Fase 2 — Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`)

1. Buat `packages/drawings-core/src/renderer.ts` dan re-export di `packages/drawings-core/src/index.ts`.
   - Singleflight in-process per `sha256` saat `404` cache miss: stream PDF dari `Storage` (`fs` maupun `s3`) melalui `PUT /internal/documents/{sha256}`, lalu retry `GET` 1x.
   - Tangani ketiadaan `DRAWINGS_RENDERER_URL`, `SERVICE_TOKEN`, timeout, dan `5xx` dengan melempar `AppError(503, ..., 'RENDERER_UNAVAILABLE')`.
   - Implementasikan `ETag` + `If-None-Match` (`304 Not Modified` tanpa memanggil sidecar) + `Cache-Control: private, no-cache, no-transform` + `X-Content-Type-Options: nosniff`.
2. Tambahkan 3 route `GET` di `apps/drawings/app/api/[...path]/route.ts`:
   - `revisions/:id/pages`
   - `revisions/:id/pages/:page/preview`
   - `revisions/:id/pages/:page/tile`
     Semua wajib melewati `apiIdentity`, `requireDrawings`, `revisionFile(actor, id, 'view')`, `file.kind === 'pdf'`, dan validasi integer query/path.
3. Buat unit test `tests/unit/drawings-renderer-client.test.ts` (cache hit, cache miss singleflight parallel, ETag `304`, error `503`).

### Fase 3 — Frontend Mobile Adaptive Tile Viewer & Toolbar (`apps/drawings/app/`)

1. Buat `apps/drawings/app/tile-viewer-math.ts` dan unit test `tests/unit/drawings-tile-viewer.test.ts` (pemilihan level `z`, `visibleTileRange` termasuk rotasi `0/90/180/270` & tile tepi, `computePinchScrollAnchor`).
2. Ekstrak `apps/drawings/app/pdf-toolbar.tsx` untuk dipakai bersama `PdfViewerCore` dan `PdfTileViewer`:
   - Hapus `pdf-wide-only` dari tautan **Buka di tab baru** sehingga tampil langsung di toolbar utama pada semua ukuran layar.
   - Ganti tombol overflow `...` 1-item dengan ikon **Print** langsung ketika `printUrl` ada.
   - Perbarui `apps/drawings/app/drawings.css` (`@container (max-width: 440px)`) sehingga seluruh tombol muat 1 baris dengan `0` overlap di `390px`.
3. Buat `apps/drawings/app/pdf-tile-viewer.tsx`:
   - `[data-viewer-mode="tile"]`, continuous vertical scroll, lazy-load & unmount preview `IntersectionObserver`, `touch-action: pan-x pan-y`, 2-jari pinch zoom (`1x-6x`), double-tap (`1x <-> 2.75x`), debounce ~80ms, adaptive `512x512` tile overlay di atas preview, rotate 90° CSS, fullscreen + Android landscape lock + iOS pseudo-fullscreen, watermark, dan **fallback otomatis ke `PdfViewerCore`** hanya saat `503`/network error.
4. Hubungkan di `pdf-viewer.tsx` (dynamic import terpisah + `tileBaseUrl?: string | null`), `pdf-viewer-core.tsx`, `drawing-view.tsx`, `review-panel.tsx`, dan `view/[revisionId]/page.tsx`. Pastikan `pdf-upload.tsx` **tidak** memakai `tileBaseUrl`.

### Fase 4 — Infrastruktur, Dev, CI, E2E & Dokumentasi

1. Perbarui `compose.yaml` (service `drawings-renderer`, named volume `drawings-renderer-cache` **bukan `tmpfs`**, `DRAWINGS_RENDERER_URL`, `depends_on` di `drawings`) dan `infra/deploy/compose.vps.yaml` (`mem_limit: 384m`, `cpus: 1.0`).
2. Perbarui `.env.example`, `scripts/dev.ts`, `scripts/e2e-selection.ts` (petakan `^services/drawings-renderer/` ke `'drawings'`), `tests/unit/e2e-selection.test.ts`, dan `.github/workflows/ci.yml` (step test Rust + logs `drawings-renderer` pada diagnosa gagal).
3. Perbarui `tests/e2e/drawings.spec.ts`:
   - Pastikan tes desktop `1440px` dan `390px` yang sudah ada memverifikasi **Buka di tab baru** tampil langsung di toolbar tanpa overlap dan desktop tetap memakai PDF.js.
   - Tambahkan tes **mobile touch terpisah** (`viewport: 390x844`, `hasTouch: true`, `isMobile: true`, Android UA) yang memverifikasi `[data-viewer-mode="tile"]`, preview `img.tile-preview`, request `/tile?z=...` (`200 image/webp`) saat zoom, 0 CSP violation, dan 0 toolbar overlap.
4. Perbarui `docs/API.md`, `docs/DRAWING-DATABASE-PRD.md`, dan `.agents/skills/tq-cmms-ops/SKILL.md` (daftar runtime/image produksi).

### Fase 5 — Verifikasi Akhir

Jalankan seluruh perintah verifikasi dan laporkan hasil nyatanya (jangan mengarang output yang tidak dijalankan):

- `cargo test --locked` (atau via stage builder Docker jika `cargo` belum terpasang di host)
- Docker smoke test container `drawings-renderer` dengan `--memory=384m`
- `pnpm format:check`
- `pnpm typecheck`
- `pnpm test`
- `pnpm --filter @plant/drawings build`
- E2E Playwright (`tests/e2e/drawings.spec.ts` termasuk skenario mobile touch) pada stack `plant-v2-test` bila Docker Engine aktif

---

## 3. Aturan Keras

- **Jangan** ubah perilaku viewer desktop (harus tetap PDF.js) atau staged upload preview (`pdf-upload.tsx`).
- **Jangan** masukkan kredensial DB/S3 ke `drawings-renderer` atau memakai `tmpfs` untuk cache tile.
- **Jangan** lemahkan pemeriksaan `revisionFile` / `auth_request` / `X-Plant-Service-Token` atau membocorkan rahasia `.env` ke log/output/commit.
- Gunakan `AppError` di `@plant/drawings-core` agar kontrak error lintas layanan tetap konsisten.
- Jika ada langkah yang terblokir (mis. toolchain atau Docker), berhenti dan laporkan dengan jujur apa yang sudah terverifikasi dan apa yang masih tertunda.
