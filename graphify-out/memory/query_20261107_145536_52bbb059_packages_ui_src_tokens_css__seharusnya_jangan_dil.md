---
type: "query"
date: "2026-11-07T14:55:36.516014+00:00"
question: "`packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["AppError", "tokens.css", "styles.css"]
---

# Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?

## Answer

tokens.css was a filename-sensitive false positive and CSS is unsupported by the AST parser; it is included via an explicit semantic fragment (`.graphify_css_tokens.json`) plus `styles.css` import links from the five Next.js app layouts. `docs/testing/` stays excluded in `.graphifyignore`. `AppError` remains the shared status/message/code contract at `packages/contracts/src/index.ts` (L410), handled by `failure()` at `packages/server/src/index.ts` (L5), and mirrored on the Rust backend in `services/crates/plant-common` across all five domains (`plant-auth`, `plant-bag`, `plant-consumables`, `plant-drawings`, `plant-cas`).

## Outcome

- Signal: useful

## Source Nodes

- AppError
- tokens.css
- styles.css
