---
type: "query"
date: "2026-12-10T15:26:41.119230+00:00"
question: "Bagaimana port CAS terhubung ke transfer, readiness, backup dan route?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["compressedAirDatabaseReady", "getCompressedAirDb", "verifiedTrendPoints"]
---

# Q: Bagaimana port CAS terhubung ke transfer, readiness, backup dan route?

## Answer

CAS memakai node-postgres melalui createPostgresPool. postgres-databases mendaftarkan 16 tabel, postgres-transfer menjaga jejak sumber, dan infra/postgres membuat dump CAS format 2. Auth dan gateway tetap memakai kontrak scope CAS dari main.

## Outcome

- Signal: useful

## Source Nodes

- compressedAirDatabaseReady
- getCompressedAirDb
- verifiedTrendPoints