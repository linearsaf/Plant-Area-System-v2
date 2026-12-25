---
type: "query"
date: "2026-12-13T12:22:17.939634+00:00"
question: "Bagaimana lonceng menggabungkan aktivitas lintas aplikasi dan menyimpan status baca?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["Activity", "ShellActive", "PortalActivityFeed()"]
---

# Q: Bagaimana lonceng menggabungkan aktivitas lintas aplikasi dan menyimpan status baca?

## Answer

Shell di `packages/ui/src/workspace.tsx` memuat aktivitas Bag Filter, Consumable Room R22, Drawing Control, dan Compressed Air Supply berdasarkan grant melalui endpoint `/{modul}/api/activity` yang dilayani langsung oleh `plant-worker`. Hasil digabung dan dipotong menjadi 24 terbaru. Klik lonceng memajukan timestamp per sumber di `localStorage` dan mengirim `all:true` ke `/drawings/api/notifications/read`. Backend notifikasi Drawing Control (daftar per penerima, hitungan unread, pembacaan per ID, dan antrean tugas) kini berada di Rust `services/crates/plant-drawings/` dan `services/plant-worker/src/handlers/direct_drawings.rs`. Beranda memiliki feed ringkasan dan filter aplikasi tersendiri pada `packages/ui/src/portal-app-card.tsx`.

## Outcome

- Signal: useful

## Source Nodes

- Activity
- ShellActive
- PortalActivityFeed()
