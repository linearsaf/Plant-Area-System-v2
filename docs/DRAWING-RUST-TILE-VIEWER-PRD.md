# Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)

> [!NOTE]
> **[HISTORICAL — EARLY MVP SPEC (3 DES 2026)]** Dokumen ini adalah spesifikasi desain MVP fase awal (3 Desember 2026, mobile-only dengan Next.js sebagai gatekeeper). Pada arsitektur aktif pasca-Phase 6D, `plant-worker` berperan sebagai gatekeeper otorisasi & penulis storage, sedangkan `drawings-renderer` beroperasi dengan akses baca-saja ke storage plus kompresi PDF/gambar pada Rust `1.100.1` dalam workspace `services/`. Lihat acuan aktif di [PRD Drawing Control §7.1](DRAWING-DATABASE-PRD.md#71-tile-viewer-sidecar-drawings-renderer), [ADR 0001](adr/0001-two-rust-binaries-modular-workspace.md), dan [ADR 0004](adr/0004-ts-rs-contracts-and-storage-write-ownership.md).

> Dokumen spesifikasi MVP & arsitektur implementasi. Disusun 3 Desember 2026 untuk diserahkan ke engineering / coding agent (**Claude Code**) pada repo **Plant Area System v2** (`TQ-CMMS`).
> Referensi riwayat: fase awal mitigasi klien PDF.js di-merge melalui PR #22 (`fix/drawings-mobile-pdf-crash`, commit `6be0676`). Dokumen ini mendefinisikan langkah berikutnya: memindahkan rasterisasi PDF untuk perangkat mobile ke sidecar Rust (`axum` + `pdfium-render`).
>
> Batas mobile-only dan kriteria penerimaan di bawah merekam MVP awal. Kebijakan desktop, batas render di viewport, dan fallback saat ini tercatat di [PRD Drawing Control §7.1](DRAWING-DATABASE-PRD.md#71-tile-viewer-sidecar-drawings-renderer).

---

## 1. Ringkasan Eksekutif & Masalah

Pengguna **Drawing Database** (`/drawings`) di **Google Chrome Mobile** mengalami masalah nyata pada PDF engineering/CAD dan hasil scan multi-halaman beresolusi tinggi:

1. **Tab / browser crash (OOM) saat scroll naik-turun:** Merender beberapa halaman beresolusi besar sekaligus di tab Chrome Mobile melalui `pdfjs-dist` (`<canvas>` WebAssembly/2D bitmap) menghabiskan kuota memori GPU/renderer Android & iOS.
2. **Ketajaman dimensi CAD tidak terbaca saat memori dibatasi:** Membatasi `canvasMaxAreaInBytes` (mis. 20 MB) pada PDF.js memaksa browser me-downsample seluruh lembar A1/A0 secara statis, membuat teks angka dimensi kecil pada scan CAD menjadi kabur/tidak terbaca, dan mode 1-halaman terasa lamban saat berpindah halaman.
3. **Akses darurat ke viewer native tersembunyi:** Tombol **Buka di tab baru** saat ini disembunyikan di balik menu overflow `...` (`Aksi file lain`) pada layar sempit/mobile.

### Solusi MVP

Membangun layanan internal **sidecar Rust (`drawings-renderer`)** berbasis `axum` + `pdfium-render` (engine PDFium yang sama dengan **Native Chrome PDF Viewer**) untuk menyajikan:

- **Preview halaman ringan (`<= 1280px` long side, lossy WebP)** untuk continuous vertical scroll di mobile tanpa menghabiskan RAM GPU.
- **Tile adaptif on-demand (`512x512` WebP hingga ~350 DPI)** hanya untuk potongan bidang yang sedang terlihat di viewport saat pengguna melakukan pinch-zoom atau double-tap, sehingga angka dimensi CAD setajam PDFium desktop tanpa memuat seluruh kanvas raksasa di browser.
- **Promosi tombol "Buka di tab baru"** langsung ke toolbar utama mobile dalam satu baris tanpa overlap pada viewport `390px`.

---

## 2. Tujuan, Non-Goal, dan Anti-Goal

### Tujuan

1. Menghilangkan crash Chrome Mobile saat membuka dan men-scroll naik-turun PDF engineering multi-halaman ukuran besar.
2. Menghasilkan ketajaman rendering setara Chrome PDFium native hingga ~350 DPI saat user melakukan zoom ke detail dimensi gambar.
3. Berjalan **otomatis hanya di perangkat mobile/touch** tanpa toggle manual; **desktop tetap 100% memakai PDF.js**.
4. Memiliki **fallback otomatis ke PDF.js** apabila `DRAWINGS_RENDERER_URL` tidak dikonfigurasi atau container `drawings-renderer` tidak dapat dijangkau.
5. Beroperasi aman di balik otorisasi Next.js (`revisionFile`), mendukung driver storage `fs` dan `s3`, serta memenuhi anggaran memori VPS produksi (`384 MiB` untuk sidecar).

### Non-Goal (di luar cakupan MVP)

- Mengubah viewer **desktop** (desktop tetap memakai `PdfViewerCore` / PDF.js).
- Mengaktifkan tile viewer pada pratinjau file **staged upload** (`apps/drawings/app/pdf-upload.tsx` / `/drawings/api/uploads/:id/file`); form upload tetap memakai PDF.js.
- Seleksi teks (_text layer_), pencarian teks (_Ctrl+F_), anotasi interaktif, atau pengeditan PDF pada tile viewer mobile.
- Menyimpan tile ke bucket S3 atau mengganti mekanisme penyimpanan `fs`/`s3` di `packages/drawings-core`.

### Anti-Goal (gagal walau secara teknis jalan)

- Melewati pemeriksaan RBAC/status revisi `revisionFile(actor, revisionId, 'view')` atau mengizinkan cache CDN/browser lintas pengguna.
- Memberikan kredensial database MySQL atau kredensial S3 ke container Rust `drawings-renderer`.
- Memakai `tmpfs` di RAM untuk cache renderer sehingga memakan kuota `mem_limit: 384m` dan memicu OOM killer di VPS.
- Membuat tombol toolbar mobile tumpang tindih (_overlap_) pada viewport `390px`, atau memecah tes desktop/mobile Playwright.
- Membuat healthcheck `/drawings/health/ready` gagal hanya karena `drawings-renderer` sedang restart (karena `drawings` punya fallback otomatis ke PDF.js).

---

## 3. Keputusan Desain yang Sudah Dikunci

Seluruh poin di bawah sudah diputuskan oleh pemilik proyek melalui sesi `/grill-me` dan **wajib diikuti**:

| #   | Topik                         | Keputusan Terkunci                                                                                                                                                                                  |
| --- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | **Aktivasi viewer**           | Aktif otomatis khusus perangkat mobile/touch (`detectPdfViewerProfile().isMobile`); tanpa toggle manual. Desktop selalu memakai PDF.js.                                                             |
| D2  | **Cakupan rute**              | Semua viewer revisi: Detail Drawing (`/library/[id]`), Full Viewer (`/view/[revisionId]`), dan Review Room (`/library/[id]/review`). Staged Upload (`pdf-upload.tsx`) tetap memakai PDF.js.         |
| D3  | **Topologi & fallback**       | Sidecar internal `drawings-renderer` (`axum` + `pdfium-render`) di jaringan `private` dengan budget VPS `~384 MiB` RAM + fallback otomatis ke PDF.js bila sidecar off/unreachable (`503`).          |
| D4  | **UX mobile & toolbar**       | Continuous vertical scroll (lazy-load WebP preview) + adaptive `512x512` tile hingga ~350 DPI saat pinch/double-tap zoom; tombol **Buka di tab baru** langsung di toolbar utama mobile.             |
| D5  | **Transfer PDF & disk cache** | `drawings` men-stream PDF via `PUT /internal/documents/:sha256` saat cache miss (`404`); bekerja identik untuk `fs` dan `s3` tanpa kredensial DB/S3 di Rust; disk LRU (~128 MB PDF + ~300 MB tile). |
| D6  | **Branch Git**                | Mulai dari branch baru berbasis `origin/main` (mis. `feat/drawings-rust-tile-viewer`), karena PR #22 sudah di-merge.                                                                                |

---

## 4. Arsitektur Sistem & Alur Data

```mermaid
flowchart LR
    Mobile["Chrome / Safari Mobile"]
    Nginx["Nginx Gateway (HTTP/2 + auth_request)"]
    Drawings["Next.js drawings (Auth, RBAC, ETag 304)"]
    Storage["Storage (fs volume / S3)"]
    Renderer["Rust drawings-renderer (axum + pdfium-render)"]
    Cache["Bounded Disk LRU (128 MB PDF + 300 MB WebP)"]

    Mobile -->|"GET /drawings/api/revisions/:id/pages, preview, tile"| Nginx
    Nginx -->|"verified identity"| Drawings
    Drawings -->|"X-Plant-Service-Token + sha256"| Renderer
    Drawings -.->|"Stream PDF on 404 cache miss (singleflight)"| Storage
    Renderer <-->|"atomic tmp + rename"| Cache
```

### Alur Request, Cache Miss & Revalidation

```mermaid
sequenceDiagram
    participant B as Mobile Browser
    participant D as Next.js drawings
    participant S as Storage (fs/s3)
    participant R as Rust drawings-renderer

    B->>D: GET /drawings/api/revisions/:id/pages
    D->>D: revisionFile(actor, id, "view") + cek If-None-Match (ETag)
    D->>R: GET /internal/documents/{sha256}/pages
    alt Cache miss (404)
        R-->>D: 404 Not Found
        D->>S: withStorage(s => s.get(file.storageKey))
        D->>R: PUT /internal/documents/{sha256} (stream + singleflight per sha256)
        R->>R: Verifikasi SHA-256 + atomic save + evict LRU
        R-->>D: 201 Created
        D->>R: GET /internal/documents/{sha256}/pages
    end
    R-->>D: 200 application/json (pages, dimensi pt, preview & tile levels z=0..3)
    D-->>B: 200 application/json (ETag + Cache-Control: private, no-cache, no-transform)

    B->>D: GET .../pages/1/preview (lazy saat mendekati viewport)
    D->>R: GET /internal/documents/{sha256}/pages/1/preview
    R-->>D: 200 image/webp (<=1280px, q=82, ~40-90 KB)
    D-->>B: 200 image/webp (ETag + 304 revalidation)

    Note over B: Pengguna pinch-zoom atau double-tap ke area angka dimensi
    B->>D: GET .../pages/1/tile?z=3&x=4&y=2 (hanya tile di viewport)
    D->>R: GET /internal/documents/{sha256}/pages/1/tile?z=3&x=4&y=2
    R->>R: PdfRenderConfig clip + reset_matrix (bitmap 1 MB) -> WebP q=82
    R-->>D: 200 image/webp (~15-35 KB)
    D-->>B: 200 image/webp (ETag + 304 revalidation)
```

---

## 5. Spesifikasi Sidecar Rust (`services/drawings-renderer/`)

Service Rust dibuat independen di `services/drawings-renderer/` (tidak masuk workspace Node `pnpm-workspace.yaml`).

### 5.1 Struktur Direktori Target

```text
services/drawings-renderer/
  Cargo.toml
  Cargo.lock
  Dockerfile
  src/
    main.rs
    config.rs
    auth.rs
    pyramid.rs
    pdf.rs
    cache.rs
    routes.rs
```

### 5.2 Dependensi Crate (`Cargo.toml`)

- Web & async runtime: `axum = "0.8"`, `tokio = { version = "1", features = ["rt-multi-thread", "macros", "signal", "sync", "fs", "io-util"] }`, `tower-http = { version = "0.6", features = ["limit", "trace"] }`, `futures-util = "0.3"`.
- PDF engine: `pdfium-render` (`0.8` >= `0.8.15` atau `0.9`; memakai fitur default `thread_safe` + `image`, binding dinamis runtime ke `libpdfium.so`).
- Encoding WebP: **`webp`** (binding `libwebp` Google untuk **lossy WebP kualitas ~82.0**). Jangan memakai encoder default `image` crate (`image-webp`), karena encoder tersebut menghasilkan lossless WebP yang jauh lebih besar dan lambat untuk scan CAD.
- Utilitas & keamanan: `sha2`, `hex`, `subtle` (`ConstantTimeEq`), `serde`, `serde_json`, `tracing`, `tracing-subscriber`, `thiserror` (atau error enum eksplisit).
- Pastikan di image builder/runtime terpasang `libwebp-dev` / `libwebp7` bila diperlukan oleh crate `webp` (atau build bundled C dengan `gcc` + `pkg-config` di stage builder).

### 5.3 Multi-Stage `Dockerfile`

1. **`builder` (`rust:1.86-bookworm`):**
   - Pasang `pkg-config`, `libwebp-dev` jika link dinamis, atau toolchain C standar.
   - Cache dependensi dengan menyalin `Cargo.toml`/`Cargo.lock` lebih dulu, jalankan **`cargo test --locked`** untuk seluruh unit test Rust, lalu `cargo build --release --locked`.
2. **`pdfium` (`debian:bookworm-slim`):**
   - Gunakan `ARG TARGETARCH` agar bekerja di `amd64` (VPS) maupun `arm64`:
     - `amd64` -> `pdfium-linux-x64.tgz`
     - `arm64` -> `pdfium-linux-arm64.tgz`
   - **Pin versi Chromium release tertentu** dari `bblanchon/pdfium-binaries` (jangan memakai `latest` yang tidak deterministik!) dan **wajib verifikasi `sha256sum -c`** sebelum mengekstrak `lib/libpdfium.so`.
3. **`runtime` (`debian:bookworm-slim`):**
   - **Wajib glibc (`debian:bookworm-slim`)**, bukan Alpine/musl, karena `libpdfium.so` dari `bblanchon/pdfium-binaries` dikompilasi terhadap glibc.
   - Salin `/usr/local/bin/drawings-renderer` dan `/usr/local/lib/libpdfium.so`, jalankan `ldconfig`.
   - Buat user non-root `renderer` (`uid 10001`) dan direktori `/var/cache/drawings-renderer` milik `renderer` (`chmod 700`).
   - Dukung sub-mode CLI `--healthcheck` (melakukan koneksi TCP/HTTP lokal ke `http://127.0.0.1:${PORT}/health/ready`) sehingga image runtime tetap minimalis tanpa `curl` atau `wget`.

### 5.4 Konfigurasi Environment (`src/config.rs`)

| Variabel            | Default                        | Keterangan                                                                            |
| ------------------- | ------------------------------ | ------------------------------------------------------------------------------------- |
| `PORT`              | `8080`                         | Port HTTP internal container                                                          |
| `SERVICE_TOKEN`     | _(wajib)_                      | Token bersama internal; minimal 32 karakter; tolak startup bila kosong/terlalu pendek |
| `PDFIUM_LIB_PATH`   | `/usr/local/lib/libpdfium.so`  | Lokasi `libpdfium.so`                                                                 |
| `CACHE_DIR`         | `/var/cache/drawings-renderer` | Root direktori disk cache (`pdfs/` dan `tiles/`)                                      |
| `PDF_CACHE_MAX_MB`  | `128`                          | Batas maksimum disk cache file PDF sumber                                             |
| `TILE_CACHE_MAX_MB` | `300`                          | Batas maksimum disk cache `meta.json` + preview/tile WebP                             |
| `MAX_PDF_BYTES`     | `31457280` (30 MiB)            | Batas body `PUT` (memberi headroom di atas upload max 25 MiB + stamp halaman 1)       |
| `WEBP_QUALITY`      | `82.0`                         | Kualitas encoding lossy WebP (`1.0..=100.0`)                                          |

### 5.5 Keamanan & Validasi Input (`src/auth.rs`)

- Semua route `/internal/*` wajib dilindungi middleware `x-plant-service-token` menggunakan `subtle::ConstantTimeEq` terhadap `SERVICE_TOKEN` (mengembalikan `401` bila gagal). Route `/health/*` bebas token untuk Docker healthcheck.
- Parameter `:sha256` **wajib** memenuhi regex/validator persis **64 karakter hex huruf kecil (`[0-9a-f]{64}`)** sebelum menyentuh filesystem (`400 Bad Request` bila tidak valid), mencegah _path traversal_.
- Pada `PUT /internal/documents/:sha256`, body dibaca sebagai stream (`axum::body::Body::into_data_stream()`), di-hash `Sha256` secara inkremental sambil ditulis ke file sementara, dibatalkan jika melampaui `MAX_PDF_BYTES` (`413 Payload Too Large`), dan diverifikasi hash aktual == `:sha256` (`400 Bad Request` bila tidak cocok) sebelum atomic rename.

### 5.6 Piramida Tile & Geometri (`src/pyramid.rs`)

- Konstanta:
  - `PREVIEW_MAX_SIDE = 1280` px
  - `TILE_SIZE = 512` px
  - `MAX_VIRTUAL_SIDE = 24_000` px (cukup untuk kertas A0 pada 350 DPI `~16.382 x 11.589 px`, dan melindungi server dari PDF berdimensi abnormal)
  - Level zoom `z = 0..=3`: `[72.0, 144.0, 216.0, 350.0]` DPI (`scale = dpi / 72.0`).
- Untuk setiap halaman dengan dimensi tampilan `(width_pt, height_pt)` (memperhitungkan orientasi efektif PDF):
  - Hitung dimensi preview `(preview_width, preview_height)` berasio tetap dengan sisi terpanjang `<= 1280px`.
  - Untuk setiap `z` (`0..=3`):
    - Jika sisi terpanjang pada DPI target melebihi `MAX_VIRTUAL_SIDE`, skala diturunkan proporsional agar `max(width_px, height_px) <= MAX_VIRTUAL_SIDE`.
    - `cols = ceil(width_px / 512)`, `rows = ceil(height_px / 512)`.
  - Fungsi `tile_rect(level, x, y)` mengembalikan `(x_offset, y_offset, tile_w, tile_h)` dengan ukuran tepat untuk tile tepi (`min(512, total - offset)`), memastikan bitmap tepi tidak membesar melebihi batas kanvas halaman.

### 5.7 PDFium Worker Thread & Rendering (`src/pdf.rs`)

PDFium tidak thread-safe. Oleh karena itu arsitektur worker harus terisolasi:

- **1 OS thread khusus (`pdfium-worker`)** pemilik instance `Pdfium::bind_to_library(...)`.
- Komunikasi melalui `std::sync::mpsc::sync_channel` berkapasitas terbatas (**32 item**) + `tokio::sync::oneshot` untuk hasil. Bila antrean penuh -> kembalikan `503 Service Unavailable`.
- **LRU Dokumen Terbuka:** worker hanya menyimpan maksimal **2 `PdfDocument` terbuka** di memori, dan menutup seluruh dokumen terbuka jika tidak ada permintaan selama **30 detik** (`recv_timeout`) agar RSS sidecar kembali rendah (~20 MiB) saat idle.
- **Konfigurasi Rendering Preview:**
  - Gunakan `PdfRenderConfig::new().set_target_width(preview_w).set_target_height(preview_h).render_annotations(true)` (background putih default dari `clear_before_rendering(true)` + `PdfColor::WHITE`).
- **Konfigurasi Rendering Tile (`512x512`):**
  - Gunakan path matriks + clipping resmi `pdfium-render` agar PDFium hanya mengalokasikan bitmap sebesar `tile_w x tile_h` (~1 MB), **bukan** bitmap seluruh halaman A0 pada 350 DPI:
    ```rust
    let config = PdfRenderConfig::new()
        .set_fixed_size(tile_w, tile_h)
        .clip(0, 0, tile_w, tile_h)
        .render_form_data(false)
        .render_annotations(true)
        .reset_matrix(PdfMatrix::new(
            scale,
            0.0,
            0.0,
            scale,
            -(x_offset as f32),
            -(y_offset as f32),
        ))?;
    ```
  - **Invarian wajib `pdfium-render`:** `FPDF_RenderPageBitmapWithMatrix` secara internal sudah menerapkan `/Rotate` intrinsik halaman sebelum matriks pemanggil. **Jangan** memutar `PdfMatrix` secara manual untuk halaman `/Rotate 90/180/270`, cukup hitung `(width_pt, height_pt)` sesuai dimensi halaman setelah rotasi PDF.
  - **Form flattening / anotasi:** Perhatikan bahwa di `pdfium-render`, `clip()` + `reset_matrix()` menonaktifkan rendering form-data interaktif (`render_form_data(false)` wajib diset eksplisit). Anotasi non-interaktif dan konten vektor/raster (termasuk stempel persetujuan `pdf-lib`) tetap ter-render.
- **Parallel WebP Encoding:** Setelah bitmap RGBA (maks 1 MB untuk tile, ~6 MB untuk preview) diambil dari worker thread, lepaskan worker dan jalankan `webp::Encoder::from_rgba(&rgba, w, h).encode(webp_quality)` di `tokio::task::spawn_blocking` (dibatasi `Semaphore(2)`).

### 5.8 Disk Cache & Singleflight (`src/cache.rs`)

- Struktur direktori di dalam `CACHE_DIR`:
  - `pdfs/{sha256}.pdf` (maks `PDF_CACHE_MAX_MB`, default `128 MB`)
  - `tiles/{sha256}/meta.json`
  - `tiles/{sha256}/p{page}_preview.webp`
  - `tiles/{sha256}/p{page}_z{z}_x{x}_y{y}.webp`
- Penulisan selalu melalui file sementara `.tmp-{pid}-{seq}` lalu `std::fs::rename` secara atomik.
- Setiap cache hit memperbarui `mtime` file/direktori agar eviction LRU mempertahankan dokumen yang aktif dilihat.
- **Singleflight per render key** (`Mutex<HashMap<String, Arc<Notify>>>`) mencegah dua request bersamaan merender tile atau preview yang sama dua kali.
- Eviction LRU berjalan asinkron/bounded ketika ukuran direktori `pdfs/` atau `tiles/` melampaui batas konfigurasi.

### 5.9 Kontrak Endpoint Internal Sidecar (`src/routes.rs`)

| Method & Path                                                 | Auth | Respon Sukses                                       | Error Utama                             |
| ------------------------------------------------------------- | ---- | --------------------------------------------------- | --------------------------------------- |
| `GET /health/live`                                            | No   | `200 {"ok":true}`                                   | —                                       |
| `GET /health/ready`                                           | No   | `200 {"ok":true}` (cek worker + cache dir writable) | `503`                                   |
| `HEAD /internal/documents/{sha256}`                           | Yes  | `200` (jika PDF ada di cache)                       | `400`, `401`, `404`                     |
| `PUT /internal/documents/{sha256}`                            | Yes  | `201` / `200` (atomic save + hash match)            | `400` (hash mismatch/invalid), `413`    |
| `GET /internal/documents/{sha256}/pages`                      | Yes  | `200 application/json` (lihat schema di bawah)      | `400`, `401`, `404` (miss), `422` (bad) |
| `GET /internal/documents/{sha256}/pages/{page}/preview`       | Yes  | `200 image/webp`                                    | `400`, `401`, `404`                     |
| `GET /internal/documents/{sha256}/pages/{page}/tile?z=&x=&y=` | Yes  | `200 image/webp`                                    | `400` (out-of-range), `401`, `404`      |

**Schema JSON `/internal/documents/{sha256}/pages`:**

```json
{
  "sha256": "...",
  "pageCount": 12,
  "tileSize": 512,
  "pages": [
    {
      "page": 1,
      "widthPt": 2384.0,
      "heightPt": 1684.0,
      "previewWidth": 1280,
      "previewHeight": 904,
      "levels": [
        { "z": 0, "dpi": 72, "widthPx": 2384, "heightPx": 1684, "cols": 5, "rows": 4 },
        { "z": 1, "dpi": 144, "widthPx": 4768, "heightPx": 3368, "cols": 10, "rows": 7 },
        { "z": 2, "dpi": 216, "widthPx": 7152, "heightPx": 5052, "cols": 14, "rows": 10 },
        { "z": 3, "dpi": 350, "widthPx": 11589, "heightPx": 8186, "cols": 23, "rows": 16 }
      ]
    }
  ]
}
```

---

## 6. Spesifikasi Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`)

### 6.1 `packages/drawings-core/src/renderer.ts` & `index.ts`

1. **Konfigurasi & Invarian Error:**
   - `rendererBaseUrl(env = process.env)`: mengembalikan URL tanpa trailing slash atau `null` bila `DRAWINGS_RENDERER_URL` kosong/tidak valid.
   - Jika `DRAWINGS_RENDERER_URL` tidak aktif, `SERVICE_TOKEN` kosong, jaringan gagal, timeout (`15_000 ms` untuk `PUT`/metadata, `10_000 ms` untuk preview/tile), atau sidecar membalas `5xx`: lempar **`AppError(503, 'Renderer tile sementara tidak tersedia.', 'RENDERER_UNAVAILABLE')`** sesuai kontrak error aplikasi.
2. **Cache-Miss Upload & Singleflight:**
   - `ensureDocumentInRenderer(file, storage)`: memakai `Map<string, Promise<void>>` berdasar `file.sha256` agar jika 8 request tile terkena `404` bersamaan, hanya **1 stream `PUT`** yang dibuka dari `withStorage((s) => s.get(file.storageKey), storage)`.
   - Mengirim `X-Plant-Service-Token`, `Content-Type: application/pdf`, `Content-Length: String(file.size)`, dan `duplex: 'half'` (diperlukan Node `fetch` saat body berupa `ReadableStream`). Batalkan stream secara bersih bila gagal (`body.cancel()`).
3. **Cache HTTP & Keamanan Browser (`serveRendererResponse`):**
   - Hitung `ETag` deterministik berdasarkan `sha256` + versi format + parameter:
     - Pages: `"${file.sha256}-v1-pages"`
     - Preview: `"${file.sha256}-v1-p${page}-prev"`
     - Tile: `"${file.sha256}-v1-p${page}-z${z}-x${x}-y${y}"`
   - Cek `If-None-Match` (sama seperti `serveFile` di `packages/drawings-core/src/files.ts`) -> **balas `304 Not Modified` langsung** tanpa menghubungi sidecar maupun storage.
   - Wajib kirim header:
     - `Cache-Control: private, no-cache, no-transform` untuk `pages` dan URL tanpa `?v=`; `private, max-age=3600, no-transform` untuk `preview`/`tile` dengan `?v=` (viewer memakai 16 karakter awal `sha256` dari `pages`, Library memakai `updatedAt` drawing). File di balik URL revisi bisa berganti (draft diganti, resubmit, stamp issued), jadi hanya URL berversi yang boleh dipakai ulang; perubahan role/void berlaku paling lambat 1 jam untuk gambar yang sudah dimuat browser
     - `X-Content-Type-Options: nosniff`
     - `ETag`
   - Re-export fungsi & tipe dari `packages/drawings-core/src/index.ts`.

### 6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`)

Tambahkan 3 endpoint `GET` di bawah `apiIdentity(request)` -> `requireDrawings(actor)` -> `revisionFile(actor, revisionId, 'view')` -> pastikan `file.kind === 'pdf'`:

1. `GET /drawings/api/revisions/:id/pages`
2. `GET /drawings/api/revisions/:id/pages/:page/preview` (`page`: integer `1..=500`)
3. `GET /drawings/api/revisions/:id/pages/:page/tile?z=&x=&y=` (`page`: `1..=500`, `z`: `0..=3`, `x`/`y`: `0..=255`)

> **Nginx & CSP:** Karena ketiga endpoint berada di bawah `/drawings/api/`, konfigurasi `infra/nginx/default.conf.template` (`auth_request /_verify_drawings`, `http2 on;`) dan `infra/nginx/drawings-headers.conf` (`img-src 'self' data: blob:`) **langsung mendukung tanpa perubahan Nginx**.

---

## 7. Spesifikasi Frontend Mobile Adaptive Tile Viewer & Toolbar (`apps/drawings/app/`)

### 7.1 `apps/drawings/app/tile-viewer-math.ts` _(Pure TypeScript)_

Fungsi murni yang sepenuhnya dapat diuji lewat unit test Node:

- Tipe `TileLevelInfo`, `TilePageInfo`, `TilePagesPayload`, `RotationDeg` (`0 | 90 | 180 | 270`).
- `rotatedPageSize(widthPt, heightPt, rotation)`: menukar lebar/tinggi untuk rotasi `90°` dan `270°`.
- `selectTileLevel(page, renderedCssWidth, dpr)`:
  - Target piksel layar `targetPx = renderedCssWidth * Math.min(dpr, 2)`.
  - Jika `page.previewWidth >= targetPx * 0.9` (tampilan fit-width normal tanpa zoom) -> kembalikan `null` (cukup gunakan `<img class="tile-preview">`, tidak perlu meminta tile).
  - Selain itu pilih level `z` terendah yang memenuhi `levelWidth >= targetPx * 0.85`, atau level tertinggi yang tersedia (`z = 3`). _(Catatan: ketika di-rotate 90°/270°, bandingkan sisi terpanjang/lebar fisik halaman dengan tepat terhadap orientasi rotasi CSS.)_
- `visibleTileRange({ page, level, rotation, scrollLeft, scrollTop, viewportWidth, viewportHeight, pageLeft, pageTop, pageWidth, pageHeight, overscanTiles = 1 })`:
  - Hitung irisan viewport dalam ruang tampilan terotasi, petakan ke koordinat tile kanonik PDF `(x, y)` (menangani rotasi `0°/90°/180°/270°`), dan kembalikan daftar tile aktif `{ key, x, y, leftPct, topPct, widthPct, heightPct }` (maksimal batas aman per halaman, mis. <= 48 tile di viewport).
- `computePinchScrollAnchor({ oldScale, newScale, scrollLeft, scrollTop, focalX, focalY, stageLeft, stageTop })`:
  - Menjaga titik pusat cubitan jari atau titik double-tap tetap stabil di layar saat skala berubah.

### 7.2 `apps/drawings/app/pdf-toolbar.tsx` & Perubahan Toolbar Mobile

Ekstrak komponen toolbar dari `pdf-viewer-core.tsx` agar dipakai bersama oleh **PDF.js viewer** dan **Rust Tile viewer**, sekaligus memperbaiki penempatan tombol **Buka di tab baru**:

1. **Promosi "Buka di tab baru" ke toolbar utama:**
   - Hapus kelas `pdf-wide-only` pada tautan `aria-label="Buka di tab baru"` sehingga selalu terlihat di baris utama baik desktop maupun mobile.
2. **Menghapus menu overflow 1-item (`...`):**
   - Setelah "Buka di tab baru" keluar dari menu `...`, satu-satunya aksi tersisa di sana hanyalah `Print` (khusus revisi `completed` / `printUrl != null`).
   - Tampilkan ikon `Print` secara langsung di `.pdf-actions` menggantikan tombol `...` saat `printUrl` diberikan — hemat 1 tap, menghilangkan `Overlay` duplikat, dan memakan lebar yang sama persis.
3. **Perhitungan Muat 1 Baris di `390px` (`apps/drawings/app/drawings.css`):**
   - Di `@container (max-width: 440px)`: atur `.pdf-toolbar .icon-button { width: 36px; min-height: 40px; }` dan `.pdf-toolbar .pdf-page input { width: 2.4em; padding-inline: 2px; }`.
   - Total lebar pada toolbar mobile terpadat (Prev + input + `/ N` + Next + Rotate + Tab Baru + Download + Fullscreen + Print): sekitar `6 * 36 + 34 + 24 + padding/gaps ~= 318px` di dalam kontainer `~350px` (`390px` viewport minus padding panel) -> **1 baris penuh, 0 wrap tak terkendali, 0 overlap**.

### 7.3 `apps/drawings/app/pdf-tile-viewer.tsx`

Komponen React `'use client'` khusus mobile/touch dengan root `.pdf-frame[data-viewer-mode="tile"]`:

1. **Inisialisasi & Fallback Otomatis:**
   - Saat mount, fetch `${tileBaseUrl}/pages` memakai `AbortController`.
   - Jika status HTTP adalah `503`/`502`/`504` atau network error (mis. `DRAWINGS_RENDERER_URL` kosong atau container `drawings-renderer` mati/restart) -> panggil `onFallback()` agar `PdfViewer` beralih seketika ke `PdfViewerCore` (PDF.js).
   - Jika `401`/`403`/`404` -> tampilkan error status yang sesuai tanpa fallback sia-sia.
2. **Continuous Vertical Scroll & Pembatasan Memori GPU:**
   - Render kerangka seluruh halaman vertikal dengan aspect-ratio tepat berdasarkan metadata `pages`.
   - Gunakan `IntersectionObserver` (`rootMargin: '600px 0px'`) + jendela halaman aktif (`|i - activePage| <= 2` atau beririsan viewport) untuk memasang/melepas `<img class="tile-preview" decoding="async">` sehingga pada PDF 30+ halaman, hanya beberapa bitmap WebP yang berada di GPU pada satu waktu.
3. **Interaksi Touch Halus (Pinch-Zoom, Pan, Double-Tap):**
   - `touch-action: pan-x pan-y` pada `.tile-stage-scroll` (scroll & pan 1 jari dikelola native oleh compositor browser 60fps).
   - Listener 2-jari (`touchstart`/`touchmove`/`touchend` dengan `{ passive: false }` hanya saat 2 jari aktif): perbesar skala `1.0` s/d `6.0` dengan live feedback halus, lalu commit lebar/tinggi layout + `computePinchScrollAnchor`.
   - Double-tap pada halaman: toggle `1.0x <-> 2.75x` berpusat di titik ketukan.
4. **Adaptive Tile Overlay (`512x512`):**
   - Saat `selectTileLevel(...) !== null`, pasang overlay `<img class="tile-cell">` **hanya untuk `visibleTileRange`** pada halaman yang tampak (debounce ringan `~80 ms` saat scroll/fling cepat, dan langsung di-unmount begitu keluar viewport atau turun ke level preview).
   - Gambar preview tetap dirender di bawah lapisan tile sehingga tidak pernah muncul kedip putih (_flash_) selama tile dimuat.
   - Tidak memutar ulang request server saat pengguna menekan **Rotate 90°**: rotasi dilakukan murni dengan CSS pada wrapper halaman sementara `visibleTileRange` memetakan kotak pandang ke koordinat tile kanonik.
5. **Paritas Fitur:**
   - Toolbar lengkap: Prev/Next page, input nomor halaman + auto-sync saat scroll, Rotate 90°, Buka di tab baru, Download (bila `downloadUrl`), Print (bila `printUrl`), Fullscreen (dengan `screen.orientation.lock('landscape')` di Android + `is-pseudo-fullscreen` di iOS Safari).
   - Watermark overlay (`Belum final`, `Obsolete`, `Cancelled`, `Dibatalkan`) tetap tampil konsisten di atas stage.

### 7.4 Routing & Pemilih Viewer (`pdf-viewer.tsx` & Pemanggil)

- **`apps/drawings/app/pdf-viewer.tsx`:**
  - Tambah prop opsional `tileBaseUrl?: string | null` pada `PdfViewerProps`.
  - Gunakan dua `next/dynamic(..., { ssr: false })` terpisah: `PdfViewerCore` dan `PdfTileViewer` — desktop tidak perlu mengunduh kode tile viewer, dan mobile yang memakai tile viewer tidak perlu mengunduh `pdfjs-dist` kecuali fallback dipicu.
  - Pemilihan mode di client: `const useTile = Boolean(tileBaseUrl && detectPdfViewerProfile().isMobile && !fallback)`.
- **Pemanggil yang diteruskan `tileBaseUrl` (`${tileBaseUrl}` = `/drawings/api/revisions/${revId}` saat `hasFile` benar):**
  - `apps/drawings/app/drawing-view.tsx`
  - `apps/drawings/app/review-panel.tsx`
  - `apps/drawings/app/view/[revisionId]/page.tsx`
- **Pemanggil yang TIDAK diberi `tileBaseUrl` (tetap PDF.js):**
  - `apps/drawings/app/pdf-upload.tsx`

---

## 8. Infrastruktur, Dev, CI & Dokumentasi Operasional

1. **`compose.yaml`:**
   - Tambah service `drawings-renderer`:
     - `build: { context: ./services/drawings-renderer, dockerfile: Dockerfile }`
     - `image: plant-drawings-renderer:${RELEASE_TAG:-local}`
     - `networks: [private]` (tanpa port host, tanpa akses internet/DB/S3)
     - `environment`: `PORT: 8080`, `SERVICE_TOKEN`, `CACHE_DIR: /var/cache/drawings-renderer`, `PDF_CACHE_MAX_MB: 512`, `TILE_CACHE_MAX_MB: 1024`, `MAX_PDF_BYTES: 31457280`, `WEBP_QUALITY: 82`
     - `volumes`: `drawings-renderer-cache:/var/cache/drawings-renderer` (**volume disk Docker, BUKAN `tmpfs`**)
     - `healthcheck`: `["CMD", "/usr/local/bin/drawings-renderer", "--healthcheck"]`
   - Pada service `drawings`:
     - Tambah env `DRAWINGS_RENDERER_URL: ${DRAWINGS_RENDERER_URL:-http://drawings-renderer:8080}`
     - Tambah `drawings-renderer: { condition: service_healthy }` pada `depends_on` (memastikan CI `up -d --build --wait nginx backup` otomatis membangun dan menunggu `drawings-renderer` sehat; sedangkan di VPS operator memakai `--no-deps` dan `/drawings/health/ready` tetap independen).
   - Tambah `drawings-renderer-cache:` pada blok `volumes:` paling bawah.
2. **`infra/deploy/compose.vps.yaml`:**
   - Tambah service `drawings-renderer`:
     ```yaml
     drawings-renderer:
       mem_limit: 384m
       cpus: 1.0
       logging: *bounded-logging
     ```
   - Catatan kapasitas VPS: total batas runtime naik +384 MiB (masih dalam kapasitas RAM VPS 8,7 GB). Build VPS tetap dijalankan **serial satu image setiap kali** (`plant-drawings-renderer:<RELEASE_TAG>`).
3. **`scripts/dev.ts`:**
   - Bangun/start service `drawings-renderer` pada `pnpm dev:up` dan sertakan di `pnpm dev:logs` agar pengembang bisa langsung menguji tile viewer lokal lewat `https://localhost:9443`.
4. **`scripts/e2e-selection.ts` & `tests/unit/e2e-selection.test.ts`:**
   - Tambahkan aturan `/^services\/drawings-renderer\//` ke `areaPaths.drawings` sehingga perubahan khusus sidecar Rust hanya memicu `drawings.spec.ts` + `ui-audit.spec.ts` (bukan full suite).
5. **`.github/workflows/ci.yml`:**
   - Tambahkan step ringan untuk menjalankan unit test Rust (`docker build --target test ...` atau target builder) bila perubahan menyentuh `services/drawings-renderer/` atau saat stack dibangun.
   - Tambahkan `drawings-renderer` ke baris `logs` pada langkah `Diagnose failed test stack`.
6. **`.env.example`, `docs/API.md`, `docs/DRAWING-DATABASE-PRD.md`, `.agents/skills/tq-cmms-ops/SKILL.md`:**
   - Dokumentasikan variabel `DRAWINGS_RENDERER_URL`, 3 endpoint baru di `docs/API.md`, ringkasan tile viewer di `docs/DRAWING-DATABASE-PRD.md`, serta daftar runtime/image `drawings-renderer` / `plant-drawings-renderer:<RELEASE_TAG>` pada skill ops VPS.

---

## 9. Pitfall Teknis & Invarian Wajib Diingat

1. **Jangan double-rotate PDFium:** `FPDF_RenderPageBitmapWithMatrix` (`pdfium-render` `.reset_matrix()` + `.clip()`) sudah menggabungkan `/Rotate` intrinsik halaman secara otomatis. Jangan pernah menambahkan matriks rotasi ekstra untuk `/Rotate 90/180/270`.
2. **Wajib `.render_form_data(false)`:** Saat memakai `.clip()` dan `.reset_matrix()` di `pdfium-render`, set `.render_form_data(false)` secara eksplisit dan tetap aktifkan `.render_annotations(true)`.
3. **Lossy WebP memakai `webp` (`libwebp`), bukan `image-webp`:** Encoder `image` crate default di Rust hanya lossless; pakai `libwebp` kualitas `82` agar ukuran tile `512x512` berkisar `15-35 KB`.
4. **Disk cache pakai named volume, jangan `tmpfs`:** `tmpfs` memotong kuota RAM `384m` container dan bisa menyebabkan cgroup OOM kill saat cache mencapai 300-400 MB.
5. **E2E Playwright `390px` vs Mobile Touch Context:** Tes eksisting di `tests/e2e/drawings.spec.ts` pada `[390, 'dark']` dijalankan di konteks **desktop** (`pointer: fine`, UA non-mobile), sehingga tetap merender `.pdfViewer .page canvas` (desktop mode) dan menguji toolbar `390px` tanpa overlap. Tambahkan tes **mobile touch terpisah** (memakai `hasTouch: true`, `isMobile: true`, atau Android UA) untuk menguji `[data-viewer-mode="tile"]`, preview, dan request `/tile?z=...` tanpa merusak tes desktop `390px` yang sudah ada.
6. **Kontrak `AppError` & Keamanan:** Pertahankan `AppError` untuk semua error backend; jangan pernah mencetak token/env/kredensial atau melonggarkan pemeriksaan `revisionFile`.

---

## 10. Kriteria Penerimaan & Checklist Verifikasi

Implementasi dianggap selesai hanya jika **seluruh** pemeriksaan berikut dijalankan dan lolos:

1. **Unit Tests Rust (`services/drawings-renderer`):** `cargo test --locked` lolos (validasi `sha256`, piramida tile `pyramid.rs` termasuk tile tepi, auth constant-time, cache LRU eviction).
2. **Unit Tests TypeScript:**
   - `tests/unit/drawings-tile-viewer.test.ts` (level selection, visible tiles untuk rotasi `0/90/180/270`, pinch scroll anchor).
   - `tests/unit/drawings-renderer-client.test.ts` (cache hit, cache miss `404` -> singleflight `PUT` 1x untuk request paralel -> retry, ETag `304`, error `503` -> `RENDERER_UNAVAILABLE`).
   - Update `tests/unit/e2e-selection.test.ts` untuk mapping `services/drawings-renderer/`.
3. **Static & Build Checks:**
   - `pnpm format:check` -> exit 0
   - `pnpm typecheck` -> exit 0
   - `pnpm test` -> semua test lulus
   - `pnpm --filter @plant/drawings build` -> exit 0
4. **Docker Container & Smoke Test (`drawings-renderer`):**
   - Image berhasil dibangun (`docker build`).
   - Container dijalankan dengan `--memory=384m`, merespons `200` pada `/health/ready`, menolak `401` tanpa `X-Plant-Service-Token`.
   - `PUT /internal/documents/:sha256` -> `GET /pages`, `/pages/1/preview`, `/pages/1/tile?z=3&x=0&y=0` mengembalikan header `image/webp`, magic bytes `RIFF....WEBP`, ukuran tile `512x512`, dan penggunaan RAM container (`docker stats --no-stream`) berada di bawah `384 MiB`.
5. **E2E Playwright (`tests/e2e/drawings.spec.ts`):**
   - Desktop `1440px` & narrow desktop `390px`: PDF.js tetap jalan, 0 pelanggaran CSP, tombol **Buka di tab baru** tampil langsung di toolbar tanpa overlap.
   - Mobile touch (`390x844`, `hasTouch: true`, Android UA): `[data-viewer-mode="tile"]` aktif otomatis, `img.tile-preview` termuat (`naturalWidth > 0`), zoom memicu `GET .../tile?z=...` (`200 image/webp`), 0 pelanggaran CSP, 0 toolbar overlap.
