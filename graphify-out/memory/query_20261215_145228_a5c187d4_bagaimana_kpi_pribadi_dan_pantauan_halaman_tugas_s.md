---
type: "query"
date: "2026-12-15T14:52:28.546261+00:00"
question: "Bagaimana KPI pribadi dan pantauan halaman Tugas saya dihitung?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["drawingsTaskOverview", "collectTaskEntries", "TaskList"]
---

# Q: Bagaimana KPI pribadi dan pantauan halaman Tugas saya dihitung?

## Answer

drawingsTaskOverview memakai collectTaskEntries untuk antrean, audit berdasarkan actorId untuk tindakan alur kerja bulan dan minggu WIB, dan revisi aktif milik actor untuk lima drawing menunggu pihak lain. Endpoint tasks/overview terpisah dari tasks dan tasks/count.

## Outcome

- Signal: useful

## Source Nodes

- drawingsTaskOverview
- collectTaskEntries
- TaskList