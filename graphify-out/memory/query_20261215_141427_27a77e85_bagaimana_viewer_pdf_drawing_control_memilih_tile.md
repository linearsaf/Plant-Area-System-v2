---
type: "query"
date: "2026-12-15T14:14:27.660698+00:00"
question: "Bagaimana viewer PDF Drawing Control memilih tile Rust di desktop dan membatasi pekerjaan saat scroll?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["PdfViewer", "PdfTileViewer", "shouldUseTileViewer", "tilePageWindow", "serveRendererResponse", "cached_render"]
---

# Q: Bagaimana viewer PDF Drawing Control memilih tile Rust di desktop dan membatasi pekerjaan saat scroll?

## Answer

PdfViewer memakai metadata revisi untuk memilih tile pada perangkat sentuh atau PDF desktop berat. PdfTileViewer memakai tilePageWindow dan visibleTileRange untuk membatasi halaman dan permintaan. Gatekeeper melewatkan byte file setelah revisionFile memeriksa izin. Renderer Rust melewati pembacaan metadata saat WebP sudah ada di cache dan membatasi render sampai WebP dengan dua permit. Uji Chrome pada PDF A0 36 halaman tidak meminta PDF asli; fallback PDF.js tetap membaca PDF asli dan Next.js pada runtime ini tidak meneruskan Content-Length untuk negosiasi Range otomatis.

## Outcome

- Signal: useful

## Source Nodes

- PdfViewer
- PdfTileViewer
- shouldUseTileViewer
- tilePageWindow
- serveRendererResponse
- cached_render