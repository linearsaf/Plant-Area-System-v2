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

workspaceNavigation di contracts menghitung modul operasional dari grant efektif dan aturan read. Portal page memuat RBAC Auth sekali melalui pageIdentity, sebelum rendering, lalu mengirim HTTP 307 untuk single-module. Workspace memakai homeHref untuk logo, sidebar dan pencarian. BagMonitor menggunakan kebijakan yang sama untuk breadcrumb. Auth memakai returnTo aman dan location.replace, termasuk sepanjang proses wajib ganti password. Admin sistem mempertahankan Beranda. Diverifikasi pada source dan enam build produksi memakai identitas sintetis.

## Outcome

- Signal: useful

## Source Nodes

- packages_ui_src_workspace_workspace
- packages_server_src_index_pageidentity
