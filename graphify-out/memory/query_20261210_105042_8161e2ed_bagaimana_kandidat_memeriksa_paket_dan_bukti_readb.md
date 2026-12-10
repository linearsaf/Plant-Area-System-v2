---
type: "query"
date: "2026-12-10T10:50:42.725928+00:00"
question: "Bagaimana kandidat memeriksa paket dan bukti readback offsite PostgreSQL?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["select_backup()", "verify_backup()"]
---

# Q: Bagaimana kandidat memeriksa paket dan bukti readback offsite PostgreSQL?

## Answer

postgres-backup.py memilih paket PostgreSQL maksimal 26 jam dan memverifikasi manifest, anggota TAR, dan SHA-256. health-check.sh mencocokkan objects dengan transferEvidence untuk .tar.age PostgreSQL. Runner privat dan salinan monitor VPS disiapkan di staging sesuai runbook.

## Outcome

- Signal: useful

## Source Nodes

- select_backup()
- verify_backup()