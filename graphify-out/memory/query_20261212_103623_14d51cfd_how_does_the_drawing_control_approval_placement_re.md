---
type: "query"
date: "2026-12-12T10:36:23.200009+00:00"
question: "How does the Drawing Control approval placement reach the issued PDF and public verification page?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["checkRevision", "decideApproval", "stampPdf", "getPublicVerification"]
---

# Q: How does the Drawing Control approval placement reach the issued PDF and public verification page?

## Answer

checkRevision stores the locked placement for the working revision. decideApproval prepares the token and QR via the renderer before the transaction, then commits the issued file, token and release pointer together. getPublicVerification projects public fields only and uses the current release pointer for status.

## Outcome

- Signal: useful

## Source Nodes

- checkRevision
- decideApproval
- stampPdf
- getPublicVerification