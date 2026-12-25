---
type: "query"
date: "2026-12-10T10:28:18.791420+00:00"
question: "Di mana Compose PostgreSQL menjalankan seed, backup dan restore?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["backup_once()", "restore_once()", "run_all_migrations()"]
---

# Q: Di mana Compose PostgreSQL menjalankan seed, backup dan restore?

## Answer

`compose.yaml` menjalankan `postgres` (PostgreSQL 18.7 dengan 5 database: `plant_auth`, `plant_bag_filter`, `plant_consumables`, `plant_drawings`, `plant_compressed_air`) dan menunggu job `migrate` (`plant-worker migrate --seed`), yang mengeksekusi migrasi `sqlx::migrate!` (`services/migrations/`) dan seed instalasi kosong melalui `plant_auth::migrator::run_all_migrations`. `infra/postgres/backup.sh` membuat paket TAR berisi 5 dump database, `SHA256SUMS`, dan `drawings-files.tar.gz` bila driver `fs`. Job `restore` memverifikasi checksum dan target kosong. `.agents/skills/tq-cmms-ops/scripts/health-check.sh` membaca paket `plant-pg-*.tar` dan status 11 layanan runtime.

## Outcome

- Signal: useful

## Source Nodes

- backup_once()
- restore_once()
- run_all_migrations()
