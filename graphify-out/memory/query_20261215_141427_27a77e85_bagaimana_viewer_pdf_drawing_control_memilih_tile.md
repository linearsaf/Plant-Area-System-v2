---
type: "query"
date: "2026-12-15T14:14:27.660698+00:00"
question: "Bagaimana viewer PDF Drawing Control memilih tile Rust di desktop dan membatasi pekerjaan saat scroll?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["PdfViewer", "PdfTileViewer", "shouldUseTileViewer", "tilePageWindow", "cached_render"]
---

# Q: Bagaimana viewer PDF Drawing Control memilih tile Rust di desktop dan membatasi pekerjaan saat scroll?

## Answer

`PdfViewer` memakai metadata revisi untuk memilih tile pada perangkat sentuh atau PDF desktop berat. `PdfTileViewer` memakai `tilePageWindow` dan `visibleTileRange` untuk membatasi halaman dan permintaan. Gatekeeper kini berada di Rust `plant-worker` (`services/plant-worker/src/handlers/direct_drawings.rs` + `services/crates/plant-drawings/src/renderer_client.rs`), memeriksa izin sebelum meneruskan permintaan ke sidecar `drawings-renderer` (yang membaca origin storage baca-saja `:ro` / S3 `GetObject` langsung saat cache miss). Renderer Rust melewati pembacaan metadata saat WebP sudah ada di cache (`cached_render`) dan membatasi render secara paralel. Fallback PDF.js tetap membaca PDF asli lewat `/drawings/api/revisions/:id/file`.

## Outcome

- Signal: useful

## Source Nodes

- PdfViewer
- PdfTileViewer
- shouldUseTileViewer
- tilePageWindow
- cached_render
