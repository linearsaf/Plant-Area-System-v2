---
type: "query"
date: "2026-12-10T10:28:18.791420+00:00"
question: "Di mana Compose PostgreSQL menjalankan seed, backup dan restore?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["backup_once()", "restore_once()", "seedEmptyInstallation()"]
---

# Q: Di mana Compose PostgreSQL menjalankan seed, backup dan restore?

## Answer

compose.yaml menjalankan postgres dan menunggu migrate; postgres-baseline.ts membuat skema dan seed untuk instalasi kosong. infra/postgres/backup.sh membuat paket empat database dan file Drawing bila memakai filesystem. Job restore memverifikasi checksum dan target kosong. health-check.sh membaca paket plant-pg dan status layanan postgres.

## Outcome

- Signal: useful

## Source Nodes

- backup_once()
- restore_once()
- seedEmptyInstallation()