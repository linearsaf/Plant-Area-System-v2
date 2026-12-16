---
type: "query"
date: "2026-12-16T15:46:18.005963+00:00"
question: "Mengapa loader dan sidebar Bag Filter berkedip saat berpindah halaman?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["apps_bag_filter_app_bag_filter_frame_bagfilterframe", "packages_ui_src_workspace_workspace"]
---

# Q: Mengapa loader dan sidebar Bag Filter berkedip saat berpindah halaman?

## Answer

Fallback app/loading.tsx lama langsung dilepas oleh Suspense. Shell sebelumnya dimiliki setiap halaman dan membaca status plant-sidebar dari localStorage setelah render. Layout Bag Filter kini mempertahankan Shell dan loader. Cookie memberi sidebar status awal di SSR, dan indikator navigasi baru muncul setelah 180 ms.

## Outcome

- Signal: useful

## Source Nodes

- apps_bag_filter_app_bag_filter_frame_bagfilterframe
- packages_ui_src_workspace_workspace