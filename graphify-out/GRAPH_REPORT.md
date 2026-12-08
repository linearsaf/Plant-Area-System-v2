# Graph Report - plant-area-system  (2026-12-09)

## Corpus Check
- 495 files · ~428,222 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 48 file(s) not represented in the graph (top: (none) 14, .css 14, .service 6)

## Summary
- 4205 nodes · 12668 edges · 215 communities (160 shown, 55 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 247 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `cc67eb22`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- library.tsx
- compressed-air.ts
- bag-core/src/yolo.ts
- stock-workspace.tsx
- consumables-core/src/index.ts
- notify.py
- consumables-ui.spec.ts
- drawings-core/src/drawings.ts
- Desain: kompresi gambar Drawing Database ke WebP
- unit/consumables.test.ts
- approval.ts
- tokens.css
- integration/consumables.test.ts
- ref_node_assert
- AppError
- yolo.test.ts
- admin-helpers.ts
- 0000_absent_thunderball.sql
- drawings-core/src/index.ts
- requests.ts
- index.tsx
- pdf-viewer-core.tsx
- routes.rs
- positionKey
- order-cart.tsx
- integration/drawings-workflow.test.ts
- drawings-import-legacy.ts
- Repository Automation Scripts
- drawings.spec.ts
- platform.test.ts
- compressed-air-analytics.ts
- environment
- UI Refresh Brief v2
- Continuous Integration Validation
- BagMonitor
- inspection-form.tsx
- monitor.tsx
- package.json
- equipment-view.tsx
- Bag Application Dependencies
- Consumables Application Dependencies
- insights.ts
- ShellSkeleton
- drawings-core/src/summary.ts
- platform.test.ts
- Portal Application Dependencies
- drawings-core/package.json
- Auth Application Dependencies
- Langkah Eksekusi di VPS (`/opt/tq-cmms`)
- auth
- Consumable Room v1.1 R22
- auth-core/src/index.ts
- react
- consumables-core/src/yolo.ts
- Compose Runtime Services
- dashboard.ts
- Consumables Core Dependencies
- pdf.rs
- select-e2e.ts
- Container Build Arguments
- Auth Core Dependencies
- Shared TypeScript Configuration
- drawing-form.tsx
- Nginx Service Routing
- Plant Area System v2
- cache.rs
- Dashboard
- compressed-air/app/api/[...path]/route.ts
- drawings-ops
- Drawing Database v1 — PRD dan prompt implementasi
- Bag Core Dependencies
- Shared UI Dependencies
- 0001_drawing_core.sql
- environment
- MySQL Credential Configuration
- renderer.ts
- contracts/src/index.ts
- PRD Plant Area System v2
- Container Health Checks
- environment
- r22-manual-import.ts
- Prompt: Portal setara gold standard Bag Filter
- Server Package Dependencies
- Auth TypeScript Configuration
- Bag TypeScript Configuration
- requests-ui.tsx
- Consumables TypeScript Configuration
- compressImage
- drawings/tsconfig.json
- Portal TypeScript Configuration
- package.json
- change-password/page.tsx
- 0000_amazing_impossible_man.sql
- pdf-tile-viewer.tsx
- Panduan agen untuk Plant Area System v2
- storage.ts
- dev.ts
- Domain Contract Dependencies
- pdf-viewer-core.tsx
- services
- pyramid.rs
- 0000_opposite_betty_ross.sql
- SKILL.md
- Health check, housekeeping, sertifikat
- health-check.sh
- Operasional produksi tq-cmms
- 0004_requests_notifications.sql
- 0000_file_storage.sql
- drawings
- 5. Spesifikasi Sidecar Rust (`services/drawings-renderer/`)
- drizzle-kit
- 0003_approval_workflow.sql
- 0005_drawing_hacs.sql
- picklist.tsx
- auth-core/migrations/0001_equipment_layout_checkpoint.sql
- bag-core/migrations/0001_equipment_layout_checkpoint.sql
- 0003_batch_cancellations.sql
- AppError
- Workspace Build Permissions
- Source Formatting Configuration
- health-report.sh
- Consumables Liveness Endpoint
- drawings/app/health/live/route.ts
- Portal Readiness Endpoint
- ref_node_assert
- health-record.sh
- ref_node_path
- Application Brand Symbol
- Application Brand Symbol
- Application Brand Symbol
- Application Brand Symbol
- Expanded Brand Wordmark
- Compact Brand Symbol
- CLAUDE.md
- TLS Certificate Setup
- Database Backup Shell
- Database Initialization Shell
- Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)
- database-snapshot.ts
- auth.rs
- drawings/app/layout.tsx
- drawings-renderer
- main.rs
- config.rs
- server/src/index.ts
- Compressed Air Supply — Product Requirements Document (PRD)
- inspection.ts
- Identity
- master.ts
- Backup, offsite, restore
- drawings-core/src/support.ts
- drawings-images.test.ts
- integration/drawings-files.test.ts
- drawings/app/[section]/page.tsx
- health-report.test.sh
- GEMINI.md
- drawings-renderer
- files.ts
- compressed-air/package.json
- consumables.spec.ts
- compressed-air-visibility.test.ts
- drizzle-orm
- drawing-view.tsx
- compressed-air-core/package.json
- decimalUnits
- compressed-air/tsconfig.json
- history.ts
- pdf.ts
- 0000_cas_core.sql
- Insiden
- auth
- compressed-air
- compressed-air-core/src/schema.ts
- compressed-air/app/health/live/route.ts
- 0002_cas_visibility.sql
- 3. Spesifikasi per widget
- breakdown-list.tsx
- equipment-migration.ts
- Runbook rilis Drawing Database v1
- Menjalankan agent CLI di VPS
- audit/audit-list.tsx
- area-board.tsx
- scripts

## God Nodes (most connected - your core abstractions)
1. `AppError` - 325 edges
2. `Identity` - 84 edges
3. `drizzle-orm` - 75 edges
4. `react` - 75 edges
5. `canDraw()` - 74 edges
6. `wibDate()` - 60 edges
7. `pageIdentity()` - 60 edges
8. `db()` - 55 edges
9. `Icon()` - 53 edges
10. `db()` - 50 edges

## Surprising Connections (you probably didn't know these)
- `3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi")` --references--> `displayCompartment()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `Cakupan graph proyek` --references--> `AppError`  [INFERRED]
  AGENTS.md → packages/contracts/src/index.ts
- `2. Batasan` --references--> `PortalSummary`  [INFERRED]
  docs/design/PORTAL-GOLD-STANDARD-PROMPT.md → packages/contracts/src/index.ts
- `8.1 Bagian baru dan yang berubah` --references--> `DrawingsGrant`  [INFERRED]
  docs/DRAWING-DATABASE-PRD.md → packages/contracts/src/drawings.ts
- `1. Browser: kompresi sebelum upload` --references--> `ImageUpload()`  [INFERRED]
  docs/superpowers/specs/2026-11-21-drawings-image-compression-design.md → apps/drawings/app/image-upload.tsx

## Import Cycles
- 2-file cycle: `services/drawings-renderer/src/auth.rs -> services/drawings-renderer/src/routes.rs -> services/drawings-renderer/src/auth.rs`
- 2-file cycle: `packages/drawings-core/src/files.ts -> packages/drawings-core/src/renderer.ts -> packages/drawings-core/src/files.ts`
- 2-file cycle: `packages/contracts/src/drawings-requests.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts`
- 2-file cycle: `packages/contracts/src/consumables.ts -> packages/contracts/src/index.ts -> packages/contracts/src/consumables.ts`
- 2-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-model.ts`
- 2-file cycle: `packages/contracts/src/compressed-air.ts -> packages/contracts/src/index.ts -> packages/contracts/src/compressed-air.ts`
- 2-file cycle: `packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings.ts`
- 2-file cycle: `packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts`
- 3-file cycle: `packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/compressed-air-analytics.ts -> packages/contracts/src/compressed-air.ts -> packages/contracts/src/index.ts -> packages/contracts/src/compressed-air-analytics.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`

## Hyperedges (group relationships)
- **Cross-application UI modernization** — docs_design_ui_audit_portal_consumables_operational_hub, docs_design_ui_audit_portal_consumables_reversible_overlays, docs_design_ui_audit_portal_consumables_accessible_design_tokens, docs_design_ui_audit_portal_consumables_shell_skeleton, docs_design_ui_audit_portal_consumables_stock_query_feedback, docs_design_ui_audit_portal_consumables_reversible_cart [EXTRACTED 1.00]

## Communities (215 total, 55 thin omitted)

### Community 0 - "library.tsx"
Cohesion: 0.08
Nodes (30): AuditList(), Item, Page, ApiError, formatWib(), getJson(), parse(), wib (+22 more)

### Community 1 - "compressed-air.ts"
Cohesion: 0.07
Nodes (36): casAreaIds, casAreas, casEntrySchema, casEquipmentKinds, CasIssue, CasNavItem, casPermissions, casRoles (+28 more)

### Community 2 - "bag-core/src/yolo.ts"
Cohesion: 0.20
Nodes (24): Context, dynamic, GET(), json(), mutate(), PATCH, POST, getBagPool() (+16 more)

### Community 3 - "stock-workspace.tsx"
Cohesion: 0.14
Nodes (28): AddToOrder(), Picklist(), submit(), descriptions, dynamic, Page(), titles, ALL_AVAILABILITY_CHIPS (+20 more)

### Community 4 - "consumables-core/src/index.ts"
Cohesion: 0.08
Nodes (46): GET(), date, dateConditions(), docCols, documentDetail(), header, hec, hecSuggestions() (+38 more)

### Community 5 - "notify.py"
Cohesion: 0.09
Nodes (29): env_value(), main(), now(), rclone(), save(), size(), base(), container() (+21 more)

### Community 6 - "consumables-ui.spec.ts"
Cohesion: 0.06
Nodes (29): assertCanManageYoloTarget(), changePassword(), createUser(), passwordField(), setAppGrant(), setGrant(), drawingsRoles, equipmentCodes (+21 more)

### Community 7 - "drawings-core/src/drawings.ts"
Cohesion: 0.07
Nodes (74): canDraw(), drawingsPermission(), canSeeDrawing(), canSeeRevision(), canSeeWip(), cleanOtherHacs(), DrawingAccessFacts, DrawingCreateInput (+66 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.13
Nodes (15): 1. Browser: kompresi sebelum upload, 3. Skema, 4. Penyajian dan cache, 5. Batas jumlah gambar, 6. Infra, 7. Dokumentasi, Anti-goal (gagal walau secara teknis jalan), Desain (+7 more)

### Community 9 - "unit/consumables.test.ts"
Cohesion: 0.09
Nodes (13): canonicalDocumentPayload(), ConsumablesGrant, COUNT_UNITS, DocumentResult, formatNextLocalMmid(), HEC_PATTERN, Material, R22_COST_CENTERS (+5 more)

### Community 10 - "approval.ts"
Cohesion: 0.06
Nodes (51): RevisionStatus, revisionStatuses, ApprovalActionView, approvalDecisionSchema, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles (+43 more)

### Community 11 - "tokens.css"
Cohesion: 0.20
Nodes (18): SIL Open Font License 1.1, Inter v4.1 Self-Hosted Font Asset, Bag age color scale, Brand color aliases, Design system cascade layers, Chart hatch patterns, Theme aware chart series, Component radius tokens (+10 more)

### Community 12 - "integration/consumables.test.ts"
Cohesion: 0.17
Nodes (21): consumablesSchema, listCategories(), materialDetail(), nextLocalMmid(), postMovement(), reconcile(), saveInventory(), saveMaterial() (+13 more)

### Community 13 - "ref_node_assert"
Cohesion: 0.12
Nodes (10): R22_ROOM_ID, mysql2, preflightSingleRoom(), actor, body(), create(), other, p (+2 more)

### Community 14 - "AppError"
Cohesion: 0.11
Nodes (46): Context, directory(), dynamic, GET(), imageVariant(), json(), mutate(), PATCH (+38 more)

### Community 15 - "yolo.test.ts"
Cohesion: 0.10
Nodes (21): authWorkbenchTables, browseWorkbenchTable(), coerceColumnValue(), deleteWorkbenchRows(), escapeLike(), findMysqlCode(), findTableSpec(), formatUtcMysqlDatetime() (+13 more)

### Community 16 - "admin-helpers.ts"
Cohesion: 0.05
Nodes (77): AdminConsole(), STATUS_CHIPS, AccessDraft, AccessDraftDiff, adminGet(), AdminKpis, adminPost(), AdminTab (+69 more)

### Community 17 - "0000_absent_thunderball.sql"
Cohesion: 0.18
Nodes (19): `catalog_imports`, `consumables_audit`, consumables_audit_time_idx, `inventory`, inventory_location_idx, `locations`, material_category_idx, `materials` (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.09
Nodes (46): Task 3: Pemrosesan gambar dengan sharp, Pengujian, IMAGE_MAX_BYTES, IMAGE_MAX_INPUT_PIXELS, IMAGE_MAX_SIDE, IMAGE_PASSTHROUGH_MAX_BYTES, PDF_COMPRESS_MIN_SAVING_BYTES, PDF_COMPRESS_MIN_SAVING_RATIO (+38 more)

### Community 19 - "requests.ts"
Cohesion: 0.11
Nodes (40): Page(), DrawingsRole, drawingsRole(), canSeeRequest(), drafterDecisionSchema, hac, id, requestCancelSchema (+32 more)

### Community 20 - "index.tsx"
Cohesion: 0.05
Nodes (56): inter, Layout(), metadata, inter, Layout(), metadata, inter, Layout() (+48 more)

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.13
Nodes (21): dependencies, next@16.4.6, pdfjs-dist@6.4.299, @plant/contracts@workspace:*, @plant/drawings-core@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1 (+13 more)

### Community 22 - "routes.rs"
Cohesion: 0.11
Nodes (22): ApiError, BadRequest, Internal, NotFound, PayloadTooLarge, Unauthorized, Unavailable, Unprocessable (+14 more)

### Community 23 - "positionKey"
Cohesion: 0.21
Nodes (20): BulkSelection(), BulkSelectionForm(), Props, areaPositions(), BagArea, Compartment, compartmentChoices(), compartmentOptions() (+12 more)

### Community 24 - "order-cart.tsx"
Cohesion: 0.09
Nodes (19): evaluateOption(), MaterialSearch(), MaterialSearchMode, OptionAvailability, ownStockUnits(), focusField(), formatInputQuantity(), LineCheck (+11 more)

### Community 25 - "integration/drawings-workflow.test.ts"
Cohesion: 0.14
Nodes (10): 4.4 Revisi baru dan Final Drawing (K7), drawingDetail(), directory(), draft(), key(), ownerOf(), people, stagedPdf() (+2 more)

### Community 26 - "drawings-import-legacy.ts"
Cohesion: 0.10
Nodes (14): RFC-4180, fieldsSchema, legacyImportKey(), LegacyImportOutcome, LegacyImportRow, legacyImportRow(), parseCsv(), args (+6 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.06
Nodes (34): scripts, bootstrap, brand:generate, build, check:export, compressed-air:provision, consumables:import, consumables:import-naming (+26 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.13
Nodes (8): 5. Data dan aturan bisnis, json(), operator, people, Person, png, suffix, version()

### Community 29 - "platform.test.ts"
Cohesion: 0.11
Nodes (25): dynamic, POST(), dynamic, GET(), dynamic, GET(), dynamic, GET() (+17 more)

### Community 30 - "compressed-air-analytics.ts"
Cohesion: 0.06
Nodes (51): appliesOn(), meterEvents, Daily, dailyValues(), dateRange(), groupBy(), meterEvent(), TrendResult (+43 more)

### Community 31 - "environment"
Cohesion: 0.22
Nodes (15): environment, AUTH_DATABASE_URL, AUTH_MIGRATION_DATABASE_URL, BAG_DATABASE_URL, BAG_MIGRATION_DATABASE_URL, BOOTSTRAP_EMAIL, BOOTSTRAP_NAME, BOOTSTRAP_PASSWORD (+7 more)

### Community 32 - "UI Refresh Brief v2"
Cohesion: 0.09
Nodes (22): Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures, Portal operational hub, Reversible cart feedback, ShellSkeleton navigation fallback, 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter (+14 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "BagMonitor"
Cohesion: 0.14
Nodes (28): BagMonitor(), addPositions(), cellKey(), dismiss(), focus(), hover(), keyboard(), leaveHover() (+20 more)

### Community 35 - "inspection-form.tsx"
Cohesion: 0.08
Nodes (63): ApiError, download(), fromWibInput(), getJson(), newKey(), parse(), sendJson(), toWibInput() (+55 more)

### Community 36 - "monitor.tsx"
Cohesion: 0.13
Nodes (23): BatchCancellationDialog(), BatchRecord, CancellationNotice(), CoordinateHistory(), TimelineItem, HistoryActions, HistoryItem, Batch (+15 more)

### Community 37 - "package.json"
Cohesion: 0.12
Nodes (17): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+9 more)

### Community 38 - "equipment-view.tsx"
Cohesion: 0.16
Nodes (36): AreaView(), mainValues(), Unit, dayFormat, ErrorNotice(), ExportButton(), fmt(), formatDay() (+28 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "insights.ts"
Cohesion: 0.23
Nodes (19): 1. Temuan dari screenshot dan source, 2. Tata letak baru, 4. Perubahan API (aditif), 6. Urutan pengerjaan (satu PR, commit bertahap), 7. Validasi, 8. Di luar cakupan, Rencana polish Ringkasan Bag Filter, Commit 1: `feat(contracts): extend portal summary for hub v3` (+11 more)

### Community 42 - "ShellSkeleton"
Cohesion: 0.23
Nodes (8): Loading(), Loading(), Loading(), brandRevision, compactArtwork, fullArtwork, BrandLogo(), ShellSkeleton()

### Community 43 - "drawings-core/src/summary.ts"
Cohesion: 0.20
Nodes (15): revisionStatusTone(), inactiveAssignee(), listTasks(), DirectoryPerson, drawings, requests, counts(), drawingsDashboard() (+7 more)

### Community 44 - "platform.test.ts"
Cohesion: 0.12
Nodes (36): Context, dynamic, GET(), json(), mutate(), PATCH, POST, requireYoloHeader() (+28 more)

### Community 45 - "Portal Application Dependencies"
Cohesion: 0.11
Nodes (22): dependencies, next@16.4.6, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1, next (+14 more)

### Community 46 - "drawings-core/package.json"
Cohesion: 0.12
Nodes (21): dependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, sharp@0.35.5, zod@4.6.7 (+13 more)

### Community 47 - "Auth Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/auth-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 48 - "Langkah Eksekusi di VPS (`/opt/tq-cmms`)"
Cohesion: 0.15
Nodes (13): 1. Salin CSV Privat dari Workstation ke VPS & Verifikasi Checksum, 2. Masuk Sesi Ops, Backup Pra-Perubahan & Maintenance Window, 3. Dry-Run (Read-Only Check), 4. Apply Impor & Verifikasi Idempoten + Rekonsiliasi, 5. Buka Maintenance & Smoke Check, Format Header CSV (8 Kolom), Langkah Eksekusi di VPS (`/opt/tq-cmms`), Panduan Migrasi Data Catatan Manual R22 ke VPS Produksi (`tq-cmms.com`) (+5 more)

### Community 49 - "auth"
Cohesion: 0.10
Nodes (23): condition, depends_on, depends_on, command, depends_on, image, networks, profiles (+15 more)

### Community 50 - "Consumable Room v1.1 R22"
Cohesion: 0.10
Nodes (24): Idempotent Bag Filter batches, R22 document API, R22 Work Area Stock and Loans API, Audit baseline Plant Area System, Legacy Vinext Cloudflare D1 export, Whole batch cancellation, Consumable Room v1.1 R22, Fixed point atomic stock documents (+16 more)

### Community 51 - "auth-core/src/index.ts"
Cohesion: 0.14
Nodes (19): dynamic, GET(), appDirectory(), AuthAuditQuery, AuthAuditScope, decodeGrant(), DirectoryEntry, setCompressedAirGrant() (+11 more)

### Community 52 - "react"
Cohesion: 0.07
Nodes (48): Movement, StockDashboard, wibInput(), DateTimeField(), fitTextarea(), highlight(), TimeColumn(), project() (+40 more)

### Community 53 - "consumables-core/src/yolo.ts"
Cohesion: 0.17
Nodes (37): Context, dynamic, json(), mutate(), PATCH, POST, rawJson(), getConsumablesPool() (+29 more)

### Community 54 - "Compose Runtime Services"
Cohesion: 0.08
Nodes (24): image, init, networks, restart, image, init, networks, restart (+16 more)

### Community 55 - "dashboard.ts"
Cohesion: 0.11
Nodes (40): activeEvents(), areaDetail(), AreaDetail, areaSummary(), currentFindings(), dashboardDate(), dryerState(), equipmentDetail() (+32 more)

### Community 56 - "Consumables Core Dependencies"
Cohesion: 0.14
Nodes (17): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, zod@4.6.7, exports, ./import, ./r22-manual-import (+9 more)

### Community 57 - "pdf.rs"
Cohesion: 0.10
Nodes (18): document(), IDLE_CLOSE, Job, PageSizes, Ping, Render, MAX_OPEN_DOCUMENTS, PdfWorker (+10 more)

### Community 58 - "select-e2e.ts"
Cohesion: 0.18
Nodes (14): Area, areaPaths, noBrowserImpact, selectE2e(), Selection, specAreas, changedSince(), decide() (+6 more)

### Community 59 - "Container Build Arguments"
Cohesion: 0.31
Nodes (13): APP, build, build, args, context, dockerfile, target, build (+5 more)

### Community 60 - "Auth Core Dependencies"
Cohesion: 0.16
Nodes (15): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, exports, ./schema, better-auth (+7 more)

### Community 61 - "Shared TypeScript Configuration"
Cohesion: 0.12
Nodes (15): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+7 more)

### Community 62 - "drawing-form.tsx"
Cohesion: 0.15
Nodes (18): DrawingForm(), submit(), Mode, options(), Person, Props, FileDrop(), formatSize() (+10 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.12
Nodes (17): condition, condition, condition, bag-filter, compressed-air, consumables, drawings, portal (+9 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.16
Nodes (27): Panduan pembatalan record Bag Filter, Setup development MacBook, Native Mac development setup, Migrasi database lokal ke VPS, Portable schema and data fingerprint, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, CI verified full SHA release (+19 more)

### Community 65 - "cache.rs"
Cohesion: 0.12
Nodes (10): a_hit_refreshes_recency(), atomic_write_and_single_flight(), Cache, collect(), evict(), eviction_removes_least_recently_used_first(), file(), Flight (+2 more)

### Community 66 - "Dashboard"
Cohesion: 0.22
Nodes (14): 3. Portal: hub yang tenang tapi berisi, dan siap untuk aplikasi baru, Kondisi sekarang, Kontrak ringkasan aplikasi (inti skalabilitas), Kriteria selesai (Portal), Prinsip desain, Tata letak target, Dashboard(), EquipmentCards() (+6 more)

### Community 67 - "compressed-air/app/api/[...path]/route.ts"
Cohesion: 0.12
Nodes (49): Context, dynamic, GET(), json(), notFound(), PATCH, POST, replayable() (+41 more)

### Community 68 - "drawings-ops"
Cohesion: 0.09
Nodes (23): depends_on, entrypoint, environment, image, networks, restart, volumes, mysql (+15 more)

### Community 69 - "Drawing Database v1 — PRD dan prompt implementasi"
Cohesion: 0.06
Nodes (37): cancelled(), 10. Operasional, 11. Kriteria penerimaan, 12. Perbedaan terhadap referensi DrafTerra, 13. Saran lanjutan (belum masuk lingkup), 14. Hal yang masih perlu keputusan, 15.1 Peran dan tujuan, 15.3 Aturan kerja (+29 more)

### Community 70 - "Bag Core Dependencies"
Cohesion: 0.18
Nodes (13): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, exports, ./schema, drizzle-orm, mysql2 (+5 more)

### Community 71 - "Shared UI Dependencies"
Cohesion: 0.18
Nodes (13): dependencies, @plant/contracts@workspace:*, react@19.3.1, react-dom@19.3.1, exports, ./styles.css, @plant/contracts, react (+5 more)

### Community 72 - "0001_drawing_core.sql"
Cohesion: 0.23
Nodes (13): `areas`, `disciplines`, `drawing_idempotency`, `drawing_revisions`, drawing_revisions_drawing_idx, drawing_revisions_status_idx, `drawings`, drawings_area_idx (+5 more)

### Community 73 - "environment"
Cohesion: 0.26
Nodes (13): environment, environment, DRAWINGS_MAX_PDF_MB, DRAWINGS_PDF_COMPRESSION, DRAWINGS_RENDERER_URL, DRAWINGS_S3_ACCESS_KEY_ID, DRAWINGS_S3_BUCKET, DRAWINGS_S3_ENDPOINT (+5 more)

### Community 74 - "MySQL Credential Configuration"
Cohesion: 0.14
Nodes (14): AUTH_DB_PASSWORD, BAG_DB_PASSWORD, COMPRESSED_AIR_DB_PASSWORD, CONSUMABLES_DB_PASSWORD, DRAWINGS_DB_PASSWORD, MYSQL_ROOT_HOST, MYSQL_ROOT_PASSWORD, command (+6 more)

### Community 75 - "renderer.ts"
Cohesion: 0.10
Nodes (27): 6.1 `packages/drawings-core/src/renderer.ts` & `index.ts`, 6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`), 6. Spesifikasi Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`), prepareIssued(), FileRow, call(), discard(), ensureDocumentInRenderer() (+19 more)

### Community 76 - "contracts/src/index.ts"
Cohesion: 0.06
Nodes (47): activeAgeSummary(), 3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan"), 3.6 Beban umur kritis per equipment (menggantikan "Per equipment"), 3.7 Spotlight "Prioritas tertinggi", ageStops, bagAgeIntervalDays, BagAgeLoad, bagAgeScaleDays (+39 more)

### Community 77 - "PRD Plant Area System v2"
Cohesion: 0.13
Nodes (17): BrandLogo artwork pipeline, Identitas TQ-CMMS, Kontrak API v2, Session identity and exact origin, Application context sidebar navigation, Perbaikan sidebar dan dashboard Consumables, Proportional count chart and compact Portal, Active installation age and yearly replacements (+9 more)

### Community 78 - "Container Health Checks"
Cohesion: 0.49
Nodes (14): healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, interval, retries (+6 more)

### Community 79 - "environment"
Cohesion: 0.38
Nodes (15): environment, environment, environment, environment, ALLOW_PORTAL_ADMIN_APP_STATUS, AUTH_INTERNAL_URL, AUTH_SECRET, NGINX_ENVSUBST_FILTER (+7 more)

### Community 80 - "r22-manual-import.ts"
Cohesion: 0.09
Nodes (34): dynamic, GET(), CsvRow, parseCsvTable(), cache, closeConsumablesDb(), create(), getConsumablesDb() (+26 more)

### Community 81 - "Prompt: Portal setara gold standard Bag Filter"
Cohesion: 0.18
Nodes (10): 1. Tujuan, 2. Batasan, 3. Hasil audit: Portal dibanding gold standard, 4. Rancangan target (≥1536 px), 5. Langkah implementasi, 6. Kriteria penerimaan, 7. Laporan, 8. Keputusan yang diambil dalam brief ini (dapat dibatalkan pengguna) (+2 more)

### Community 82 - "Server Package Dependencies"
Cohesion: 0.22
Nodes (10): dependencies, next@16.4.6, @plant/contracts@workspace:*, exports, next, @plant/contracts, name, private (+2 more)

### Community 83 - "Auth TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 84 - "Bag TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 85 - "requests-ui.tsx"
Cohesion: 0.09
Nodes (13): Page, Person, scopeLabels, DATABASES, formatCell(), rowKeyId(), rowKeyOf(), toInputDraft() (+5 more)

### Community 86 - "Consumables TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 87 - "compressImage"
Cohesion: 0.23
Nodes (13): compressedName(), compressImage(), encode(), fitWithin(), keepOriginal(), ImageUpload(), add(), Item (+5 more)

### Community 88 - "drawings/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 89 - "Portal TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 90 - "package.json"
Cohesion: 0.10
Nodes (26): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/auth-core@workspace:*, @plant/bag-core@workspace:*, @plant/compressed-air-core@workspace:*, @plant/consumables-core@workspace:* (+18 more)

### Community 91 - "change-password/page.tsx"
Cohesion: 0.27
Nodes (7): ChangePassword(), dynamic, LoginForm(), PasswordForm(), dynamic, Login(), safeReturnTo()

### Community 92 - "0000_amazing_impossible_man.sql"
Cohesion: 0.27
Nodes (11): account_user_idx, `accounts`, `app_grants`, `applications`, `auth_audit`, auth_audit_time_idx, `login_attempts`, session_user_idx (+3 more)

### Community 93 - "pdf-tile-viewer.tsx"
Cohesion: 0.13
Nodes (27): Anchor, clampScale(), Failure, failures, FALLBACK_STATUSES, genericFailure, PdfTileViewer(), PdfTileViewerProps (+19 more)

### Community 94 - "Panduan agen untuk Plant Area System v2"
Cohesion: 0.22
Nodes (9): Agen di VPS produksi, Artefak Graphify bersama, Cakupan graph proyek, Dokumentasi library dan platform, Konteks proyek, Memakai Graphify pada sesi baru, Panduan agen untuk Plant Area System v2, Steps (+1 more)

### Community 95 - "storage.ts"
Cohesion: 0.07
Nodes (22): 0. Peran, Konteks, dan Setup Branch, 1. Bacaan Wajib Sebelum Menulis Kode, 2. Urutan Implementasi Bertahap, 3. Aturan Keras, Fase 2 — Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`), Fase 4 — Infrastruktur, Dev, CI, E2E & Dokumentasi, Fase 5 — Verifikasi Akhir, Prompt Handover Claude Code — MVP Rust Adaptive Tiling PDF Viewer (`axum` + `pdfium-render`) (+14 more)

### Community 96 - "dev.ts"
Cohesion: 0.24
Nodes (17): apps, compose(), cores, databases, databaseUrls(), docker(), execute(), exists() (+9 more)

### Community 97 - "Domain Contract Dependencies"
Cohesion: 0.25
Nodes (8): dependencies, zod@4.6.7, exports, zod, name, private, type, version

### Community 98 - "pdf-viewer-core.tsx"
Cohesion: 0.14
Nodes (18): LockableOrientation, orientation(), PdfToolbar(), PdfToolbarProps, useViewerFullscreen(), CachedPageView, clampScale(), describe() (+10 more)

### Community 99 - "services"
Cohesion: 0.25
Nodes (7): networks, networks, networks, egress, services, drawings, drawings-ops

### Community 100 - "pyramid.rs"
Cohesion: 0.15
Nodes (20): A0, a0_levels_match_the_prd_example(), abnormal_pages_are_capped_at_the_virtual_side(), edge_tiles_are_cropped_and_out_of_range_is_none(), Level, level(), LEVEL_DPI, level_scale() (+12 more)

### Community 101 - "0000_opposite_betty_ross.sql"
Cohesion: 0.44
Nodes (8): `bag_audit`, bag_audit_equipment_time_idx, batch_equipment_time_idx, `coordinates`, `equipment`, installation_position_time_idx, `installations`, `replacement_batches`

### Community 102 - "SKILL.md"
Cohesion: 0.13
Nodes (13): Bukti untuk laporan, Drawing Database: rekonsiliasi, storage, impor legacy, Impor master Consumables (instalasi tanpa restore saja), Impor saldo awal catatan manual R22, Migrasi database dan impor data, Migrasi schema/data, 1. Timer health read-only, 2. Telegram, file drawing ke OneDrive, retensi 90 hari (+5 more)

### Community 103 - "Health check, housekeeping, sertifikat"
Cohesion: 0.33
Nodes (6): Disk penuh / housekeeping, Health check, Health check, housekeeping, sertifikat, Rutin lain yang layak dicek, Sertifikat, status()

### Community 104 - "health-check.sh"
Cohesion: 0.38
Nodes (4): dc.sh script, env_key(), probe(), health-check.sh script

### Community 105 - "Operasional produksi tq-cmms"
Cohesion: 0.29
Nodes (7): Batas keras, Gerbang otorisasi, Identitas produksi, Laporan, Mulai setiap sesi, Operasional produksi tq-cmms, Router tugas

### Community 106 - "0004_requests_notifications.sql"
Cohesion: 0.36
Nodes (8): `drawing_notifications`, drawing_notifications_recipient_idx, `drawing_requests`, drawing_requests_drafter_idx, drawing_requests_drawing_idx, drawing_requests_requester_idx, drawing_requests_status_idx, `drawing_sequences`

### Community 107 - "0000_file_storage.sql"
Cohesion: 0.43
Nodes (7): `drawing_audit`, drawing_audit_drawing_idx, drawing_audit_time_idx, `drawing_files`, drawing_files_owner_idx, drawing_files_parent_idx, drawing_files_status_time_idx

### Community 108 - "drawings"
Cohesion: 0.33
Nodes (6): image, init, networks, restart, volumes, drawings

### Community 109 - "5. Spesifikasi Sidecar Rust (`services/drawings-renderer/`)"
Cohesion: 0.15
Nodes (13): 5.1 Struktur Direktori Target, 5.2 Dependensi Crate (`Cargo.toml`), 5.3 Multi-Stage `Dockerfile`, 5.4 Konfigurasi Environment (`src/config.rs`), 5.5 Keamanan & Validasi Input (`src/auth.rs`), 5.6 Piramida Tile & Geometri (`src/pyramid.rs`), 5.7 PDFium Worker Thread & Rendering (`src/pdf.rs`), 5.8 Disk Cache & Singleflight (`src/cache.rs`) (+5 more)

### Community 111 - "0003_approval_workflow.sql"
Cohesion: 0.60
Nodes (4): `approval_actions`, approval_actions_drawing_idx, `revision_approval_steps`, revision_approval_steps_assignee_idx

### Community 113 - "picklist.tsx"
Cohesion: 0.15
Nodes (15): availabilityChips, CatalogEnrollSearch(), countLabels, get(), ListPage, ManageTab, MasterSheetState, StockSubTab (+7 more)

### Community 119 - "AppError"
Cohesion: 0.15
Nodes (18): Answer, Outcome, Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?, Source Nodes, cancelReplacement(), createReplacement(), createDocument(), replay() (+10 more)

### Community 120 - "Workspace Build Permissions"
Cohesion: 0.40
Nodes (4): allowBuilds, esbuild, sharp, packages

### Community 121 - "Source Formatting Configuration"
Cohesion: 0.40
Nodes (4): endOfLine, printWidth, singleQuote, trailingComma

### Community 135 - "ref_node_assert"
Cohesion: 0.13
Nodes (31): dynamic, EquipmentPage(), dynamic, GET(), CancellationColumns, cancellationMetadata(), cache, createDatabase() (+23 more)

### Community 141 - "ref_node_path"
Cohesion: 0.05
Nodes (30): config, config, config, config, config, config, verifier, app (+22 more)

### Community 163 - "Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)"
Cohesion: 0.12
Nodes (16): 10. Kriteria Penerimaan & Checklist Verifikasi, 1. Ringkasan Eksekutif & Masalah, 2. Tujuan, Non-Goal, dan Anti-Goal, 3. Keputusan Desain yang Sudah Dikunci, 4. Arsitektur Sistem & Alur Data, 7.2 `apps/drawings/app/pdf-toolbar.tsx` & Perubahan Toolbar Mobile, 7.3 `apps/drawings/app/pdf-tile-viewer.tsx`, 7.4 Routing & Pemilih Viewer (`pdf-viewer.tsx` & Pemanggil) (+8 more)

### Community 164 - "database-snapshot.ts"
Cohesion: 0.21
Nodes (11): args, capture(), compare(), databases, ephemeral, identifier(), migrationsHash(), walk() (+3 more)

### Community 165 - "auth.rs"
Cohesion: 0.26
Nodes (6): require_token(), sha256_validation(), token_comparison(), TOKEN_HEADER, token_matches(), valid_sha256()

### Community 166 - "drawings/app/layout.tsx"
Cohesion: 0.15
Nodes (6): inter, metadata, inter, metadata, inter, metadata

### Community 167 - "drawings-renderer"
Cohesion: 0.15
Nodes (13): environment, image, init, networks, restart, volumes, CACHE_DIR, MAX_PDF_BYTES (+5 more)

### Community 168 - "main.rs"
Cohesion: 0.21
Nodes (5): healthcheck(), main(), serve(), shutdown(), router()

### Community 169 - "config.rs"
Cohesion: 0.24
Nodes (6): Config, config(), defaults_follow_the_prd(), MIB, rejects_missing_or_short_token_and_bad_numbers(), TOKEN

### Community 171 - "server/src/index.ts"
Cohesion: 0.06
Nodes (57): actionLabels, AuditList(), Event, Audit(), dynamic, BagFilter(), dynamic, dynamic (+49 more)

### Community 172 - "Compressed Air Supply — Product Requirements Document (PRD)"
Cohesion: 0.05
Nodes (42): 10.1 Metrics and scopes, 10.2 Calculation rules, 10. Performance and historical analytics, 11.1 Report definitions, 11. Watchlist, history and reporting, 12.1 Migration reconciliation, 12. Data migration, audit and integrity, 13.1 Functional screen inventory (not visual wireframes) (+34 more)

### Community 173 - "inspection.ts"
Cohesion: 0.15
Nodes (32): affected(), correctInspection(), correctionSchema, discardDraft(), draftOwned(), draftSchema, Event, eventsAt() (+24 more)

### Community 174 - "Identity"
Cohesion: 0.18
Nodes (12): 8.1 Bagian baru dan yang berubah, Grant, migrateCompressedAirCatalog(), provision(), provisionCompressedAir(), migrateConsumablesCatalog(), provision(), provisionConsumables() (+4 more)

### Community 175 - "master.ts"
Cohesion: 0.08
Nodes (58): mutate(), createEquipment(), createMeterEvent(), createSchema, createThreshold(), endRelationship(), equipmentView(), kindOf() (+50 more)

### Community 176 - "Backup, offsite, restore"
Cohesion: 0.33
Nodes (6): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`

### Community 177 - "drawings-core/src/support.ts"
Cohesion: 0.07
Nodes (30): IDEMPOTENCY_KEY, masterCreateSchema, MasterItem, masterUpdateSchema, NotificationItem, notificationReadSchema, labels, MasterKind (+22 more)

### Community 178 - "drawings-images.test.ts"
Cohesion: 0.24
Nodes (6): sharp, canvas(), clean, fixture(), sha(), vp8()

### Community 179 - "integration/drawings-files.test.ts"
Cohesion: 0.09
Nodes (15): dynamic, GET(), storageConfig(), cache, closeDrawingsDb(), create(), getDrawingsDb(), drawingsDatabaseReady() (+7 more)

### Community 180 - "drawings/app/[section]/page.tsx"
Cohesion: 0.19
Nodes (12): canOpenDrawingsSection(), DrawingsAction, drawingsActions, DrawingsGrant, drawingsNavigation(), DrawingsNavItem, drawingsPermissions, DrawingsPermissionValue (+4 more)

### Community 181 - "health-report.test.sh"
Cohesion: 0.50
Nodes (3): health-report.test.sh script, TQ_ROOT, TQ_STATE_DIR

### Community 184 - "files.ts"
Cohesion: 0.10
Nodes (35): dynamic, Page(), RFC-5987, Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 4: Simpan hasil konversi dan thumbnail, Task 5: Penyajian thumbnail dan cache gambar (+27 more)

### Community 185 - "compressed-air/package.json"
Cohesion: 0.11
Nodes (21): dependencies, next@16.4.6, @plant/compressed-air-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+13 more)

### Community 186 - "consumables.spec.ts"
Cohesion: 0.13
Nodes (20): Admin(), canManageApplicationStatus(), canManageYoloTarget(), isYoloAdmin(), isYoloEmail(), parseYesNoFlag(), parseYoloAdmins(), YoloColumnMeta (+12 more)

### Community 187 - "compressed-air-visibility.test.ts"
Cohesion: 0.06
Nodes (21): cache, closeCompressedAirDb(), create(), getCompressedAirDb(), getCompressedAirPool(), CasEntry, Context, daysAgo() (+13 more)

### Community 188 - "drizzle-orm"
Cohesion: 0.06
Nodes (27): cache, closeAuthDb(), createDatabase(), getAuthAdapterDb(), authSchema, closeBagDb(), bagSchema, better-auth (+19 more)

### Community 189 - "drawing-view.tsx"
Cohesion: 0.11
Nodes (29): actionLabels, ClampText(), newKey(), sendJson(), DrawingTitle(), DrawingView(), run(), Person (+21 more)

### Community 190 - "compressed-air-core/package.json"
Cohesion: 0.15
Nodes (14): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, write-excel-file@4.1.8, zod@4.6.7, exports, ./schema (+6 more)

### Community 191 - "decimalUnits"
Cohesion: 0.23
Nodes (23): conversionSummary(), editableDecimal(), EnrollmentSheet(), InventoryEditor(), ManageWorkspace(), MasterEditorSheet(), parseCountInput(), send() (+15 more)

### Community 192 - "compressed-air/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 193 - "history.ts"
Cohesion: 0.24
Nodes (20): areaLabel(), breakdownsSheet(), day(), exportWorkbook(), Filter, filteredReadings(), header(), HistoryPage (+12 more)

### Community 194 - "pdf.ts"
Cohesion: 0.16
Nodes (20): assertStampable(), clampText(), formatStampTime(), invalid(), normalizeRotation(), parsePdfDocument(), queue, STAMP_GAP (+12 more)

### Community 195 - "0000_cas_core.sql"
Cohesion: 0.15
Nodes (19): `cas_areas`, `cas_audit`, cas_audit_area_idx, cas_audit_time_idx, `cas_breakdown_updates`, cas_breakdown_updates_event_idx, `cas_breakdowns`, cas_breakdowns_area_idx (+11 more)

### Community 196 - "Insiden"
Cohesion: 0.40
Nodes (5): Gejala umum, Insiden, Migrasi gagal, Perubahan tak dikenal di server, Urutan pertama

### Community 197 - "auth"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, auth

### Community 198 - "compressed-air"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, compressed-air

### Community 199 - "compressed-air-core/src/schema.ts"
Cohesion: 0.13
Nodes (11): areas, breakdowns, breakdownUpdates, equipment, readings, relationships, revisions, sessions (+3 more)

### Community 204 - "0002_cas_visibility.sql"
Cohesion: 0.29
Nodes (10): `cas_meter_events`, cas_meter_events_equipment_idx, `cas_relationships`, cas_relationships_compressor_idx, cas_relationships_dryer_idx, `cas_watchlist`, cas_watchlist_area_idx, cas_watchlist_equipment_idx (+2 more)

### Community 205 - "3. Spesifikasi per widget"
Cohesion: 0.20
Nodes (10): 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail, 3.2 Banner "Belum tercatat", 3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi"), 3.5 Indeks Kesehatan Bag (menggantikan gauge "Posisi terpasang"), 3.8 Aktivitas terbaru (+2 more)

### Community 206 - "breakdown-list.tsx"
Cohesion: 0.31
Nodes (8): BreakdownFilters, BreakdownList(), BreakdownSheet(), Detail, elapsed(), Item, Page, Update

### Community 207 - "equipment-migration.ts"
Cohesion: 0.43
Nodes (7): canonicalReplacement(), equipmentPositions(), equipmentMigrationId, migrateBag(), migrateEquipmentData(), migrateGrants(), verifyBagCatalog()

### Community 208 - "Runbook rilis Drawing Database v1"
Cohesion: 0.33
Nodes (6): 1. Persiapan (tanpa downtime), 2. Jendela rilis, 3. Smoke test setelah rilis, 4. Rollback, 5. Pindah driver `fs` → `s3` (setelah go-live), Runbook rilis Drawing Database v1

### Community 209 - "Menjalankan agent CLI di VPS"
Cohesion: 0.40
Nodes (5): 1. Akun dan workspace, 2. Izin, 3. Sesi terjadwal, 4. Catat di HANDOVER-RESULT, Menjalankan agent CLI di VPS

### Community 210 - "audit/audit-list.tsx"
Cohesion: 0.50
Nodes (4): AuditList(), Entry, labels, summary()

### Community 211 - "area-board.tsx"
Cohesion: 0.50
Nodes (4): AreaBoard(), AreaSummary, Overview, statusText()

### Community 212 - "scripts"
Cohesion: 0.40
Nodes (5): scripts, build, dev, start, typecheck

## Knowledge Gaps
- **60 isolated node(s):** `TQ_ROOT`, `TQ_STATE_DIR`, `drawings-renderer`, `RFC-5987`, `../../tsconfig.json` (+55 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1448 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **55 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `bag-core/src/yolo.ts`, `consumables-core/src/index.ts`, `consumables-ui.spec.ts`, `ref_node_assert`, `drawings-core/src/drawings.ts`, `unit/consumables.test.ts`, `approval.ts`, `integration/consumables.test.ts`, `ref_node_assert`, `AppError`, `yolo.test.ts`, `drawings-core/src/index.ts`, `requests.ts`, `integration/drawings-workflow.test.ts`, `drawings-import-legacy.ts`, `platform.test.ts`, `compressed-air-analytics.ts`, `insights.ts`, `server/src/index.ts`, `platform.test.ts`, `inspection.ts`, `drawings-core/src/summary.ts`, `master.ts`, `Identity`, `drawings-core/src/support.ts`, `drawings-images.test.ts`, `auth-core/src/index.ts`, `integration/drawings-files.test.ts`, `consumables-core/src/yolo.ts`, `dashboard.ts`, `files.ts`, `compressed-air-visibility.test.ts`, `drizzle-orm`, `drawing-view.tsx`, `history.ts`, `pdf.ts`, `compressed-air/app/api/[...path]/route.ts`, `renderer.ts`, `contracts/src/index.ts`, `equipment-migration.ts`, `r22-manual-import.ts`, `Panduan agen untuk Plant Area System v2`, `storage.ts`, `5. Spesifikasi Sidecar Rust (`services/drawings-renderer/`)`?**
  _High betweenness centrality (0.124) - this node is a cross-community bridge._
- **Are the 6 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 6 INFERRED edges - model-reasoned connections that need verification._
- **What connects `TQ_ROOT`, `TQ_STATE_DIR`, `drawings-renderer` to the rest of the system?**
  _60 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `library.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.0824524312896406 - nodes in this community are weakly interconnected._
- **Why does `Identity` connect `consumables-ui.spec.ts` to `compressed-air.ts`, `bag-core/src/yolo.ts`, `stock-workspace.tsx`, `consumables-core/src/index.ts`, `ref_node_assert`, `drawings-core/src/drawings.ts`, `unit/consumables.test.ts`, `approval.ts`, `integration/consumables.test.ts`, `ref_node_assert`, `AppError`, `drawings-core/src/index.ts`, `requests.ts`, `index.tsx`, `order-cart.tsx`, `integration/drawings-workflow.test.ts`, `drawings-import-legacy.ts`, `drawings.spec.ts`, `compressed-air-analytics.ts`, `BagMonitor`, `inspection-form.tsx`, `insights.ts`, `server/src/index.ts`, `platform.test.ts`, `inspection.ts`, `drawings-core/src/summary.ts`, `master.ts`, `Identity`, `drawings-core/src/support.ts`, `auth-core/src/index.ts`, `drawings/app/[section]/page.tsx`, `consumables-core/src/yolo.ts`, `react`, `dashboard.ts`, `files.ts`, `integration/drawings-files.test.ts`, `consumables.spec.ts`, `compressed-air-visibility.test.ts`, `drizzle-orm`, `history.ts`, `compressed-air/app/api/[...path]/route.ts`, `contracts/src/index.ts`, `requests-ui.tsx`, `picklist.tsx`?**
  _High betweenness centrality (0.039) - this node is a cross-community bridge._
- **Should `compressed-air.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.06736353077816493 - nodes in this community are weakly interconnected._
- **Why does `UI refresh v2 Plant Area System` connect `PRD Plant Area System v2` to `UI Refresh Brief v2`, `Prompt: Portal setara gold standard Bag Filter`, `stock-workspace.tsx`, `Plant Area System v2`?**
  _High betweenness centrality (0.020) - this node is a cross-community bridge._