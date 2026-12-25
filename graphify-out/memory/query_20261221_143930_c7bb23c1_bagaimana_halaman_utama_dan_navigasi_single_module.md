---
type: "query"
date: "2026-12-21T14:39:30.097726+00:00"
question: "Bagaimana halaman utama dan navigasi single-module mengikuti RBAC lintas aplikasi?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["packages_ui_src_workspace_workspace", "packages_server_src_index_pageidentity"]
---

# Q: Bagaimana halaman utama dan navigasi single-module mengikuti RBAC lintas aplikasi?

## Answer

`workspaceNavigation` di `packages/contracts` menghitung modul operasional dari grant efektif dan aturan read. Halaman Beranda (`apps/portal`) memuat RBAC sekali melalui `pageIdentity` (`packages/server`, memanggil `plant-worker` `/auth/internal/session`), sebelum rendering, lalu mengirim HTTP 307 untuk akun single-module. `Workspace` memakai `homeHref` untuk logo, sidebar, dan pencarian. `BagMonitor` menggunakan kebijakan yang sama untuk breadcrumb. Alur login dan wajib ganti password (`/auth/login`, `/auth/change-password` di `apps/portal` + API `plant-auth` di `plant-worker`) memakai `returnTo` aman dan `location.replace`. Admin sistem mempertahankan Beranda. Berlaku untuk lima aplikasi Next.js produksi.

## Outcome

- Signal: useful

## Source Nodes

- packages_ui_src_workspace_workspace
- packages_server_src_index_pageidentity
