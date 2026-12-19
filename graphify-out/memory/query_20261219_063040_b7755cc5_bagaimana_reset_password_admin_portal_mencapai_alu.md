---
type: "query"
date: "2026-12-19T06:30:40.606629+00:00"
question: "Bagaimana reset password admin Portal mencapai alur login Auth?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["packages_auth_core_src_index_resetpassword", "packages_auth_core_src_index_login"]
---

# Q: Bagaimana reset password admin Portal mencapai alur login Auth?

## Answer

Portal memanggil proxy /api/admin/users/:id/password ke Auth manage; resetPassword memperbarui kredensial dalam transaksi, menandai mustChangePassword dan mencabut sesi. Source memverifikasi update sebelumnya dapat sukses tanpa baris credential; perbaikan membuat credential jika belum ada.

## Outcome

- Signal: useful

## Source Nodes

- packages_auth_core_src_index_resetpassword
- packages_auth_core_src_index_login