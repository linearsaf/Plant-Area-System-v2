---
type: "query"
date: "2026-12-21T19:40:43.666893+00:00"
question: "Bagaimana ringkasan Portal, RBAC, dan data tren berhubungan dengan empat modul?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["packages_ui_src_portal_app_card_portalhub", "packages_contracts_src_index_portalsummary", "packages_bag_core_src_insights_portalsummary"]
---

# Q: Bagaimana ringkasan Portal, RBAC, dan data tren berhubungan dengan empat modul?

## Answer

PortalHub meminta PortalSummary per grant; empat service summary menyediakan health, attention, recent dan action. Bag Filter mempunyai jalur Rust langsung dan fallback TS. PortalTrends memakai endpoint portal-trend per tab aktif, terpisah dari mode briefing. FilterChipRow dan LineChart mempertahankan komponen UI bersama.

## Outcome

- Signal: useful

## Source Nodes

- packages_ui_src_portal_app_card_portalhub
- packages_contracts_src_index_portalsummary
- packages_bag_core_src_insights_portalsummary