---
type: "query"
date: "2026-12-21T13:15:37.370529+00:00"
question: "Where does the shared quick search connect to RBAC and modal presentation?"
contributor: "graphify"
outcome: "useful"
source_nodes: ["packages_ui_src_workspace_workspace"]
---

# Q: Where does the shared quick search connect to RBAC and modal presentation?

## Answer

WorkspaceInner in packages/ui/src/workspace.tsx derives grants, navigation, and discovery sources; quick-search.ts formats result metadata and scope text; Overlay supplies the native dialog; refresh.css owns command styles. Verified on current source.

## Outcome

- Signal: useful

## Source Nodes

- packages_ui_src_workspace_workspace