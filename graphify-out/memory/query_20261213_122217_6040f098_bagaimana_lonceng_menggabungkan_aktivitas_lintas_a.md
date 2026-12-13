---
type: "query"
date: "2026-12-13T12:22:17.939634+00:00"
question: "Bagaimana lonceng menggabungkan aktivitas lintas aplikasi dan menyimpan status baca?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["Activity", "ShellActive", "drawingsActivity()", "listNotifications()", "markNotificationsRead()", "listTasks()", "PortalActivityFeed()"]
---

# Q: Bagaimana lonceng menggabungkan aktivitas lintas aplikasi dan menyimpan status baca?

## Answer

Kode commit 4b4f0a2 diverifikasi pada packages/ui/src/workspace.tsx L188, L386, L420, L658, dan L837. Shell memuat aktivitas Bag Filter, Consumable Room R22, Drawing dan Compressed Air Supply berdasarkan grant. Hasil digabung dan dipotong menjadi 24 terbaru. Klik lonceng memajukan timestamp per sumber di localStorage dan mengirim all:true ke tindakan baca Drawing. Status baca yang dikirim Drawing tidak dipakai oleh pemetaan UI. Drawing punya daftar per penerima, hitungan unread dan pembacaan per ID di packages/drawings-core/src/notifications.ts L50 dan L81. Status pekerjaan aktif bersumber dari listTasks pada approval.ts L993. Portal memiliki feed ringkasan dan filter aplikasi tersendiri pada packages/ui/src/portal-app-card.tsx L706.

## Outcome

- Signal: useful

## Source Nodes

- Activity
- ShellActive
- drawingsActivity()
- listNotifications()
- markNotificationsRead()
- listTasks()
- PortalActivityFeed()