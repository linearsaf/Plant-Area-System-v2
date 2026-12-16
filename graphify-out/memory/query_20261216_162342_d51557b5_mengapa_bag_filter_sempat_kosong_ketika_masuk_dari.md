---
type: "query"
date: "2026-12-16T16:23:42.516093+00:00"
question: "Mengapa Bag Filter sempat kosong ketika masuk dari zona lain dan di mana progres navigasi dimiliki?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["packages_ui_src_route_progress_routeprogressprovider", "apps_bag_filter_app_layout_layout", "packages_ui_src_skeleton_shellskeleton"]
---

# Q: Mengapa Bag Filter sempat kosong ketika masuk dari zona lain dan di mana progres navigasi dimiliki?

## Answer

Masuk antar aplikasi adalah navigasi dokumen penuh pada zona Next.js terpisah. Bag Filter sekarang merender ShellSkeleton saat identitas belum tersedia, lalu shell asli dengan batas Suspense khusus konten saat snapshot equipment dimuat. RouteProgressProvider dipasang melalui ThemeProvider di keenam zona dan juga terhubung ke navigasi client Bag Filter.

## Outcome

- Signal: useful

## Source Nodes

- packages_ui_src_route_progress_routeprogressprovider
- apps_bag_filter_app_layout_layout
- packages_ui_src_skeleton_shellskeleton