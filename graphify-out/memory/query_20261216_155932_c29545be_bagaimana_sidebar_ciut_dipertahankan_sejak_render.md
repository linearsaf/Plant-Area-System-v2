---
type: "query"
date: "2026-12-16T15:59:32.840767+00:00"
question: "Bagaimana sidebar ciut dipertahankan sejak render pertama di semua aplikasi?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["packages_ui_src_theme_script_sidebarscript", "packages_ui_src_workspace_workspace", "packages_ui_src_skeleton_shellskeleton"]
---

# Q: Bagaimana sidebar ciut dipertahankan sejak render pertama di semua aplikasi?

## Answer

Root layout aplikasi membaca cookie plant-sidebar dan memasoknya ke SidebarPreferenceProvider. SidebarScript menetapkan ukuran sebelum paint untuk preferensi lokal lama atau default tablet. Workspace dan ShellSkeleton memakai ukuran yang sama sejak markup pertama. Tangkapan layar sidebar hanya mengubah ukuran saat toggle eksplisit.

## Outcome

- Signal: useful

## Source Nodes

- packages_ui_src_theme_script_sidebarscript
- packages_ui_src_workspace_workspace
- packages_ui_src_skeleton_shellskeleton