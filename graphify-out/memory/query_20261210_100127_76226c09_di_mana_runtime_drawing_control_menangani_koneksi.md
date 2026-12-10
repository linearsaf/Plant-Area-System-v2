---
type: "query"
date: "2026-12-10T10:01:27.867622+00:00"
question: "Di mana runtime Drawing Control menangani koneksi, nomor request, dan konflik setelah port PostgreSQL?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["getDrawingsDb()", "nextSequence()", "uniqueConstraint()", "idempotent()", "postgresWorkbenchExecutor()"]
---

# Q: Di mana runtime Drawing Control menangani koneksi, nomor request, dan konflik setelah port PostgreSQL?

## Answer

database.ts memakai createPostgresPool dengan role plant_drawings. requests.ts menaikkan sekuens (kind, year) dengan upsert dan returning dalam transaksi. support.ts meneruskan constraint 23505 ke conflictNumber dan memeriksa replay sesudah rollback. yolo.ts memakai postgresWorkbenchExecutor dalam transaksi audit.

## Outcome

- Signal: useful

## Source Nodes

- getDrawingsDb()
- nextSequence()
- uniqueConstraint()
- idempotent()
- postgresWorkbenchExecutor()