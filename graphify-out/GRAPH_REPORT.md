# Graph Report - plant-area-system  (2026-12-08)

## Corpus Check
- 472 files · ~402,380 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 48 file(s) not represented in the graph (top: (none) 14, .css 14, .service 6)

## Summary
- 3911 nodes · 11235 edges · 204 communities (150 shown, 54 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 242 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `ec360f07`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Button
- compressed-air.ts
- bag-core/src/yolo.ts
- stock-workspace.tsx
- consumables-core/src/index.ts
- notify.py
- consumables-ui.spec.ts
- drawings-core/src/drawings.ts
- Desain: kompresi gambar Drawing Database ke WebP
- consumables-core/src/index.ts
- approval.ts
- tokens.css
- integration/consumables.test.ts
- ref_node_fs
- AppError
- yolo.test.ts
- admin-helpers.ts
- 0000_absent_thunderball.sql
- drawings-core/src/index.ts
- requests.ts
- portal-app-card.tsx
- pdf-viewer-core.tsx
- routes.rs
- positionKey
- picklist.tsx
- integration/drawings-workflow.test.ts
- drawings-import-legacy.ts
- Repository Automation Scripts
- drawings.spec.ts
- platform.test.ts
- Overlay
- environment
- UI Refresh Brief v2
- Continuous Integration Validation
- BagMonitor
- app/workspace.tsx
- monitor.tsx
- package.json
- ThemeProvider
- Bag Application Dependencies
- Consumables Application Dependencies
- insights.ts
- ShellSkeleton
- canDraw
- platform.test.ts
- Portal Application Dependencies
- drawings-core/package.json
- Auth Application Dependencies
- Langkah Eksekusi di VPS (`/opt/tq-cmms`)
- auth
- Consumable Room v1.1 R22
- auth-core/src/index.ts
- index.tsx
- consumables-core/src/yolo.ts
- Compose Runtime Services
- test-gateway-recovery.ts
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
- formatDate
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
- drawing-view.tsx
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
- Migrasi database dan impor data
- auth-core/migrations/0001_equipment_layout_checkpoint.sql
- bag-core/migrations/0001_equipment_layout_checkpoint.sql
- 0003_batch_cancellations.sql
- Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?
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
- pageIdentity
- Compressed Air Supply — Product Requirements Document (PRD)
- inspection.ts
- Identity
- compressed-air-core/src/support.ts
- Backup, offsite, restore
- drawings-core/src/support.ts
- images.ts
- integration/drawings-files.test.ts
- drawings/app/[section]/page.tsx
- health-report.test.sh
- GEMINI.md
- drawings-renderer
- files.ts
- compressed-air/package.json
- consumables.spec.ts
- integration/compressed-air.test.ts
- platform.test.ts
- library/[id]/page.tsx
- compressed-air-core/package.json
- UserDetailSheet
- compressed-air/tsconfig.json
- YoloWorkbench
- WorkbenchConnection
- createDocument
- Insiden
- auth
- compressed-air
- Kompresi Gambar Drawing Database ke WebP — Implementation Plan
- compressed-air/app/health/live/route.ts

## God Nodes (most connected - your core abstractions)
1. `AppError` - 302 edges
2. `Identity` - 79 edges
3. `canDraw()` - 74 edges
4. `react` - 66 edges
5. `db()` - 55 edges
6. `Icon()` - 53 edges
7. `pageIdentity()` - 50 edges
8. `mutate()` - 49 edges
9. `decimalUnits()` - 48 edges
10. `getAuthDb()` - 45 edges

## Surprising Connections (you probably didn't know these)
- `3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi")` --references--> `displayCompartment()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `3.6 Beban umur kritis per equipment (menggantikan "Per equipment")` --references--> `compareBagLoad()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan")` --references--> `hasWorkOrder()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `Cakupan graph proyek` --references--> `AppError`  [INFERRED]
  AGENTS.md → packages/contracts/src/index.ts
- `2. Batasan` --references--> `PortalSummary`  [INFERRED]
  docs/design/PORTAL-GOLD-STANDARD-PROMPT.md → packages/contracts/src/index.ts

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
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`

## Hyperedges (group relationships)
- **Cross-application UI modernization** — docs_design_ui_audit_portal_consumables_operational_hub, docs_design_ui_audit_portal_consumables_reversible_overlays, docs_design_ui_audit_portal_consumables_accessible_design_tokens, docs_design_ui_audit_portal_consumables_shell_skeleton, docs_design_ui_audit_portal_consumables_stock_query_feedback, docs_design_ui_audit_portal_consumables_reversible_cart [EXTRACTED 1.00]

## Communities (204 total, 54 thin omitted)

### Community 0 - "Button"
Cohesion: 0.07
Nodes (37): formatWib(), getJson(), newKey(), parse(), sendJson(), wib, ImageUpload(), Item (+29 more)

### Community 1 - "compressed-air.ts"
Cohesion: 0.05
Nodes (65): BreakdownFilters, BreakdownList(), BreakdownSheet(), Detail, elapsed(), Item, Page, Update (+57 more)

### Community 2 - "bag-core/src/yolo.ts"
Cohesion: 0.21
Nodes (22): Context, dynamic, json(), mutate(), PATCH, POST, getBagPool(), bagWorkbenchTables (+14 more)

### Community 3 - "stock-workspace.tsx"
Cohesion: 0.18
Nodes (21): AddToOrder(), Picklist(), submit(), ALL_AVAILABILITY_CHIPS, CORE_AVAILABILITY_VALUES, get(), ListPage, readCartSummary() (+13 more)

### Community 4 - "consumables-core/src/index.ts"
Cohesion: 0.20
Nodes (23): GET(), dateConditions(), documentDetail(), hecSuggestions(), listDocuments(), searchMaterials(), auditList(), discovery() (+15 more)

### Community 5 - "notify.py"
Cohesion: 0.09
Nodes (29): env_value(), main(), now(), rclone(), save(), size(), base(), container() (+21 more)

### Community 6 - "consumables-ui.spec.ts"
Cohesion: 0.04
Nodes (33): closeAuthDb(), authSchema, changePassword(), Identity, @playwright/test, paths, compose, docker() (+25 more)

### Community 7 - "drawings-core/src/drawings.ts"
Cohesion: 0.07
Nodes (55): 9. Pitfall Teknis & Invarian Wajib Diingat, 3. Aturan Keras, canSeeDrawing(), canSeeRevision(), canSeeWip(), cleanOtherHacs(), DrawingAccessFacts, DrawingCreateInput (+47 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.25
Nodes (8): Anti-goal (gagal walau secara teknis jalan), Desain: kompresi gambar Drawing Database ke WebP, Diserahkan ke builder, Keputusan builder (dibuat saat desain, dapat dikoreksi), Maksud, Non-goal, Pendekatan yang dipertimbangkan, Tujuan

### Community 9 - "consumables-core/src/index.ts"
Cohesion: 0.08
Nodes (24): closeConsumablesDb(), common, inventoryInput, materialInput, MoveKind, schemas, amount, Executor (+16 more)

### Community 10 - "approval.ts"
Cohesion: 0.06
Nodes (48): ApprovalActionView, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles, attachments, cancelRevisionSchema, canTransition() (+40 more)

### Community 11 - "tokens.css"
Cohesion: 0.20
Nodes (18): SIL Open Font License 1.1, Inter v4.1 Self-Hosted Font Asset, Bag age color scale, Brand color aliases, Design system cascade layers, Chart hatch patterns, Theme aware chart series, Component radius tokens (+10 more)

### Community 12 - "integration/consumables.test.ts"
Cohesion: 0.17
Nodes (19): consumablesSchema, materialDetail(), postMovement(), replay(), reconcile(), saveInventory(), saveMaterial(), failValidation() (+11 more)

### Community 13 - "ref_node_fs"
Cohesion: 0.11
Nodes (6): @cantoo/pdf-lib, verifier, args, extra, makeRasterRaw(), pdfWithImageXObject()

### Community 14 - "AppError"
Cohesion: 0.08
Nodes (57): Context, directory(), dynamic, imageVariant(), json(), mutate(), PATCH, peopleOrNull() (+49 more)

### Community 15 - "yolo.test.ts"
Cohesion: 0.15
Nodes (11): Admin(), dynamic, authWorkbenchTables, canManageApplicationStatus(), canManageYoloTarget(), isYoloAdmin(), isYoloEmail(), parseYesNoFlag() (+3 more)

### Community 16 - "admin-helpers.ts"
Cohesion: 0.05
Nodes (64): AdminConsole(), AccessDraft, AccessDraftDiff, adminGet(), AdminKpis, AdminTab, adminYoloGet(), adminYoloPatch() (+56 more)

### Community 17 - "0000_absent_thunderball.sql"
Cohesion: 0.18
Nodes (19): `catalog_imports`, `consumables_audit`, consumables_audit_time_idx, `inventory`, inventory_location_idx, `locations`, material_category_idx, `materials` (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.09
Nodes (54): IMAGE_MAX_BYTES, IMAGE_MAX_INPUT_PIXELS, IMAGE_MAX_SIDE, IMAGE_PASSTHROUGH_MAX_BYTES, maxPdfBytes(), PDF_COMPRESS_MIN_SAVING_BYTES, PDF_COMPRESS_MIN_SAVING_RATIO, PDF_IMAGE_MAX_MAX_SIDE (+46 more)

### Community 19 - "requests.ts"
Cohesion: 0.11
Nodes (41): canSeeRequest(), drafterDecisionSchema, DrawingsDashboard, hac, id, NotificationItem, requestCancelSchema, requestCreateSchema (+33 more)

### Community 20 - "portal-app-card.tsx"
Cohesion: 0.09
Nodes (34): dynamic, Portal(), wibDateFormatter, Commit 2: `feat(portal): rebuild hub on the Bag Filter dashboard system`, Kontrak ringkasan aplikasi (inti skalabilitas), AppId, equipmentSideSummary(), formatRelativeWib() (+26 more)

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.10
Nodes (26): dependencies, next@16.4.6, pdfjs-dist@6.4.299, @plant/contracts@workspace:*, @plant/drawings-core@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1 (+18 more)

### Community 22 - "routes.rs"
Cohesion: 0.11
Nodes (22): ApiError, BadRequest, Internal, NotFound, PayloadTooLarge, Unauthorized, Unavailable, Unprocessable (+14 more)

### Community 23 - "positionKey"
Cohesion: 0.20
Nodes (22): BulkSelection(), BulkSelectionForm(), Props, areaPositions(), BagArea, Compartment, compartmentChoices(), compartmentOptions() (+14 more)

### Community 24 - "picklist.tsx"
Cohesion: 0.05
Nodes (77): availabilityChips, CatalogEnrollSearch(), conversionSummary(), countLabels, editableDecimal(), EnrollmentSheet(), get(), InventoryEditor() (+69 more)

### Community 25 - "integration/drawings-workflow.test.ts"
Cohesion: 0.12
Nodes (16): dynamic, Page(), dynamic, Page(), drawingDetail(), inactiveAssignee(), DirectoryPerson, listMasters() (+8 more)

### Community 26 - "drawings-import-legacy.ts"
Cohesion: 0.10
Nodes (15): RFC-4180, legacyCreateSchema, fieldsSchema, legacyImportKey(), LegacyImportOutcome, LegacyImportRow, legacyImportRow(), parseCsv() (+7 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.06
Nodes (34): scripts, bootstrap, brand:generate, build, check:export, compressed-air:provision, consumables:import, consumables:import-naming (+26 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.13
Nodes (8): 5. Data dan aturan bisnis, json(), operator, people, Person, png, suffix, version()

### Community 29 - "platform.test.ts"
Cohesion: 0.12
Nodes (24): dynamic, POST(), dynamic, GET(), dynamic, GET(), dynamic, GET() (+16 more)

### Community 30 - "Overlay"
Cohesion: 0.23
Nodes (18): R22 List-First Catalog and Order Cart UX, DateTimeField(), fitTextarea(), highlight(), Select(), Textarea(), TimeColumn(), project() (+10 more)

### Community 31 - "environment"
Cohesion: 0.22
Nodes (15): environment, AUTH_DATABASE_URL, AUTH_MIGRATION_DATABASE_URL, BAG_DATABASE_URL, BAG_MIGRATION_DATABASE_URL, BOOTSTRAP_EMAIL, BOOTSTRAP_NAME, BOOTSTRAP_PASSWORD (+7 more)

### Community 32 - "UI Refresh Brief v2"
Cohesion: 0.10
Nodes (19): Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures, Portal operational hub, Reversible cart feedback, ShellSkeleton navigation fallback, 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter (+11 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "BagMonitor"
Cohesion: 0.14
Nodes (27): BagMonitor(), addPositions(), cellKey(), dismiss(), focus(), hover(), keyboard(), leaveHover() (+19 more)

### Community 35 - "app/workspace.tsx"
Cohesion: 0.09
Nodes (32): actionLabels, AuditList(), Event, Audit(), dynamic, dynamic, Page(), titles (+24 more)

### Community 36 - "monitor.tsx"
Cohesion: 0.14
Nodes (20): BatchCancellationDialog(), BatchRecord, CancellationNotice(), CoordinateHistory(), TimelineItem, HistoryActions, HistoryItem, Batch (+12 more)

### Community 37 - "package.json"
Cohesion: 0.12
Nodes (17): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+9 more)

### Community 38 - "ThemeProvider"
Cohesion: 0.19
Nodes (13): inter, Layout(), metadata, inter, Layout(), metadata, inter, Layout() (+5 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "insights.ts"
Cohesion: 0.11
Nodes (32): 1. Temuan dari screenshot dan source, 2. Tata letak baru, 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail, 3.2 Banner "Belum tercatat", 3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan") (+24 more)

### Community 42 - "ShellSkeleton"
Cohesion: 0.23
Nodes (8): Loading(), Loading(), Loading(), brandRevision, compactArtwork, fullArtwork, BrandLogo(), ShellSkeleton()

### Community 43 - "canDraw"
Cohesion: 0.10
Nodes (45): GET(), dynamic, Page(), canDraw(), drawingsNavigation(), drawingsPermission(), drawingsRole(), DrawingPermissions (+37 more)

### Community 44 - "platform.test.ts"
Cohesion: 0.18
Nodes (31): Context, dynamic, GET(), json(), mutate(), PATCH, POST, requireYoloHeader() (+23 more)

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
Cohesion: 0.08
Nodes (25): buildAuth(), publicOrigin(), cache, createDatabase(), getAuthAdapterDb(), appDirectory(), AuthAuditQuery, AuthAuditScope (+17 more)

### Community 52 - "index.tsx"
Cohesion: 0.07
Nodes (53): OverviewMap(), Item, Page, kinds, MastersManager(), dynamic, Profile(), ProfileForm() (+45 more)

### Community 53 - "consumables-core/src/yolo.ts"
Cohesion: 0.17
Nodes (37): Context, dynamic, json(), mutate(), PATCH, POST, rawJson(), getConsumablesPool() (+29 more)

### Community 54 - "Compose Runtime Services"
Cohesion: 0.08
Nodes (24): image, init, networks, restart, image, init, networks, restart (+16 more)

### Community 55 - "test-gateway-recovery.ts"
Cohesion: 0.13
Nodes (15): equipmentCodes, docker(), exists(), parseEnv(), root, run, verifyIsolatedRuntime(), actor (+7 more)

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
Cohesion: 0.21
Nodes (13): ApiError, DrawingForm(), submit(), Mode, options(), Person, Props, FileDrop() (+5 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.12
Nodes (17): condition, condition, condition, bag-filter, compressed-air, consumables, drawings, portal (+9 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.15
Nodes (27): Panduan pembatalan record Bag Filter, Setup development MacBook, Native Mac development setup, Migrasi database lokal ke VPS, Portable schema and data fingerprint, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, CI verified full SHA release (+19 more)

### Community 65 - "cache.rs"
Cohesion: 0.12
Nodes (10): a_hit_refreshes_recency(), atomic_write_and_single_flight(), Cache, collect(), evict(), eviction_removes_least_recently_used_first(), file(), Flight (+2 more)

### Community 66 - "formatDate"
Cohesion: 0.10
Nodes (24): dynamic, Page(), 3. Portal: hub yang tenang tapi berisi, dan siap untuk aplikasi baru, Kondisi sekarang, Kriteria selesai (Portal), Prinsip desain, Tata letak target, canConsume() (+16 more)

### Community 67 - "compressed-air/app/api/[...path]/route.ts"
Cohesion: 0.12
Nodes (47): Context, dynamic, GET(), json(), mutate(), notFound(), PATCH, POST (+39 more)

### Community 68 - "drawings-ops"
Cohesion: 0.09
Nodes (23): depends_on, entrypoint, environment, image, networks, restart, volumes, mysql (+15 more)

### Community 69 - "Drawing Database v1 — PRD dan prompt implementasi"
Cohesion: 0.05
Nodes (40): cancelled(), 10. Operasional, 11. Kriteria penerimaan, 12. Perbedaan terhadap referensi DrafTerra, 13. Saran lanjutan (belum masuk lingkup), 14. Hal yang masih perlu keputusan, 15.1 Peran dan tujuan, 15.3 Aturan kerja (+32 more)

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
Cohesion: 0.11
Nodes (25): 6.1 `packages/drawings-core/src/renderer.ts` & `index.ts`, 6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`), 6. Spesifikasi Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`), FileRow, call(), discard(), ensureDocumentInRenderer(), rendererBaseUrl() (+17 more)

### Community 76 - "contracts/src/index.ts"
Cohesion: 0.07
Nodes (34): activeAgeSummary(), ageStops, bagAgeIntervalDays, BagAgeLoad, bagAgeScaleDays, BagPriority, bagWarningDays, cancellationSchema (+26 more)

### Community 77 - "PRD Plant Area System v2"
Cohesion: 0.14
Nodes (17): BrandLogo artwork pipeline, Identitas TQ-CMMS, Kontrak API v2, Session identity and exact origin, Application context sidebar navigation, Perbaikan sidebar dan dashboard Consumables, Proportional count chart and compact Portal, Bag age map and selection (+9 more)

### Community 78 - "Container Health Checks"
Cohesion: 0.49
Nodes (14): healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, interval, retries (+6 more)

### Community 79 - "environment"
Cohesion: 0.38
Nodes (15): environment, environment, environment, environment, ALLOW_PORTAL_ADMIN_APP_STATUS, AUTH_INTERNAL_URL, AUTH_SECRET, NGINX_ENVSUBST_FILTER (+7 more)

### Community 80 - "r22-manual-import.ts"
Cohesion: 0.10
Nodes (27): dynamic, GET(), CsvRow, parseCsvTable(), cache, create(), getConsumablesDb(), importCatalog() (+19 more)

### Community 81 - "Prompt: Portal setara gold standard Bag Filter"
Cohesion: 0.20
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

### Community 85 - "drawing-view.tsx"
Cohesion: 0.08
Nodes (29): Draft, EquipmentSheet(), kindLabels, MasterList(), metaFields, toDraft(), Unit, actionLabels (+21 more)

### Community 86 - "Consumables TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 87 - "compressImage"
Cohesion: 0.40
Nodes (8): compressedName(), compressImage(), encode(), fitWithin(), keepOriginal(), add(), Task 6: Kompresi di browser dan thumbnail di UI, file()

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
Cohesion: 0.11
Nodes (30): Anchor, clampScale(), Failure, failures, FALLBACK_STATUSES, genericFailure, PdfTileViewer(), PdfTileViewerProps (+22 more)

### Community 94 - "Panduan agen untuk Plant Area System v2"
Cohesion: 0.22
Nodes (9): Agen di VPS produksi, Artefak Graphify bersama, Cakupan graph proyek, Dokumentasi library dan platform, Konteks proyek, Memakai Graphify pada sesi baru, Panduan agen untuk Plant Area System v2, Steps (+1 more)

### Community 95 - "storage.ts"
Cohesion: 0.07
Nodes (23): 1. Bacaan Wajib Sebelum Menulis Kode, 1. Browser: kompresi sebelum upload, 2. Server: periksa, konversi bila perlu, buat thumbnail, 3. Skema, 4. Penyajian dan cache, 5. Batas jumlah gambar, 6. Infra, 7. Dokumentasi (+15 more)

### Community 96 - "dev.ts"
Cohesion: 0.24
Nodes (17): apps, compose(), cores, databases, databaseUrls(), docker(), execute(), exists() (+9 more)

### Community 97 - "Domain Contract Dependencies"
Cohesion: 0.25
Nodes (8): dependencies, zod@4.6.7, exports, zod, name, private, type, version

### Community 98 - "pdf-viewer-core.tsx"
Cohesion: 0.11
Nodes (25): LockableOrientation, orientation(), PdfToolbar(), PdfToolbarProps, useViewerFullscreen(), CachedPageView, clampScale(), describe() (+17 more)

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
Cohesion: 0.14
Nodes (12): 1. Akun dan workspace, 2. Izin, 3. Sesi terjadwal, 4. Catat di HANDOVER-RESULT, Menjalankan agent CLI di VPS, 1. Timer health read-only, 2. Telegram, file drawing ke OneDrive, retensi 90 hari, 3. Catat di HANDOVER-RESULT (+4 more)

### Community 103 - "Health check, housekeeping, sertifikat"
Cohesion: 0.15
Nodes (13): Disk penuh / housekeeping, Health check, Health check, housekeeping, sertifikat, Rutin lain yang layak dicek, Sertifikat, 1. Persiapan (tanpa downtime), 2. Jendela rilis, 3. Smoke test setelah rilis (+5 more)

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
Cohesion: 0.10
Nodes (19): 5.1 Struktur Direktori Target, 5.2 Dependensi Crate (`Cargo.toml`), 5.3 Multi-Stage `Dockerfile`, 5.4 Konfigurasi Environment (`src/config.rs`), 5.5 Keamanan & Validasi Input (`src/auth.rs`), 5.6 Piramida Tile & Geometri (`src/pyramid.rs`), 5.7 PDFium Worker Thread & Rendering (`src/pdf.rs`), 5.8 Disk Cache & Singleflight (`src/cache.rs`) (+11 more)

### Community 111 - "0003_approval_workflow.sql"
Cohesion: 0.60
Nodes (4): `approval_actions`, approval_actions_drawing_idx, `revision_approval_steps`, revision_approval_steps_assignee_idx

### Community 113 - "Migrasi database dan impor data"
Cohesion: 0.33
Nodes (6): Bukti untuk laporan, Drawing Database: rekonsiliasi, storage, impor legacy, Impor master Consumables (instalasi tanpa restore saja), Impor saldo awal catatan manual R22, Migrasi database dan impor data, Migrasi schema/data

### Community 119 - "Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?, Source Nodes

### Community 120 - "Workspace Build Permissions"
Cohesion: 0.40
Nodes (4): allowBuilds, esbuild, sharp, packages

### Community 121 - "Source Formatting Configuration"
Cohesion: 0.40
Nodes (4): endOfLine, printWidth, singleQuote, trailingComma

### Community 135 - "ref_node_assert"
Cohesion: 0.09
Nodes (49): GET(), dynamic, EquipmentPage(), dynamic, GET(), CancellationColumns, cancellationMetadata(), cancelReplacement() (+41 more)

### Community 141 - "ref_node_path"
Cohesion: 0.08
Nodes (17): config, config, config, config, config, config, app, marker (+9 more)

### Community 163 - "Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)"
Cohesion: 0.15
Nodes (12): 10. Kriteria Penerimaan & Checklist Verifikasi, 1. Ringkasan Eksekutif & Masalah, 2. Tujuan, Non-Goal, dan Anti-Goal, 3. Keputusan Desain yang Sudah Dikunci, 4. Arsitektur Sistem & Alur Data, 8. Infrastruktur, Dev, CI & Dokumentasi Operasional, Alur Request, Cache Miss & Revalidation, Anti-Goal (gagal walau secara teknis jalan) (+4 more)

### Community 164 - "database-snapshot.ts"
Cohesion: 0.21
Nodes (11): args, capture(), compare(), databases, ephemeral, identifier(), migrationsHash(), walk() (+3 more)

### Community 165 - "auth.rs"
Cohesion: 0.26
Nodes (6): require_token(), sha256_validation(), token_comparison(), TOKEN_HEADER, token_matches(), valid_sha256()

### Community 166 - "drawings/app/layout.tsx"
Cohesion: 0.11
Nodes (8): inter, metadata, dynamic, inter, metadata, inter, metadata, next

### Community 167 - "drawings-renderer"
Cohesion: 0.15
Nodes (13): environment, image, init, networks, restart, volumes, CACHE_DIR, MAX_PDF_BYTES (+5 more)

### Community 168 - "main.rs"
Cohesion: 0.21
Nodes (5): healthcheck(), main(), serve(), shutdown(), router()

### Community 169 - "config.rs"
Cohesion: 0.24
Nodes (6): Config, config(), defaults_follow_the_prd(), MIB, rejects_missing_or_short_token_and_bad_numbers(), TOKEN

### Community 171 - "pageIdentity"
Cohesion: 0.10
Nodes (30): BagFilter(), dynamic, AuditList(), Entry, labels, summary(), dynamic, Page() (+22 more)

### Community 172 - "Compressed Air Supply — Product Requirements Document (PRD)"
Cohesion: 0.05
Nodes (42): 10.1 Metrics and scopes, 10.2 Calculation rules, 10. Performance and historical analytics, 11.1 Report definitions, 11. Watchlist, history and reporting, 12.1 Migration reconciliation, 12. Data migration, audit and integrity, 13.1 Functional screen inventory (not visual wireframes) (+34 more)

### Community 173 - "inspection.ts"
Cohesion: 0.14
Nodes (40): activeAt(), affected(), areasOverview(), asOfDate(), correctInspection(), correctionSchema, discardDraft(), draftOwned() (+32 more)

### Community 174 - "Identity"
Cohesion: 0.14
Nodes (15): 8.1 Bagian baru dan yang berubah, drawingsRoles, Grant, migrateCompressedAirCatalog(), provision(), provisionCompressedAir(), migrateConsumablesCatalog(), provision() (+7 more)

### Community 175 - "compressed-air-core/src/support.ts"
Cohesion: 0.07
Nodes (28): createSchema, kindOf(), lockUnit(), metadata, optionalDate, retireSchema, Unit, updateSchema (+20 more)

### Community 176 - "Backup, offsite, restore"
Cohesion: 0.33
Nodes (6): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`

### Community 177 - "drawings-core/src/support.ts"
Cohesion: 0.09
Nodes (25): IDEMPOTENCY_KEY, masterCreateSchema, MasterItem, masterUpdateSchema, createMaster(), labels, requireAdmin(), tables (+17 more)

### Community 178 - "images.ts"
Cohesion: 0.11
Nodes (24): Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 3: Pemrosesan gambar dengan sharp, Task 7: Anggaran container, build image, dokumentasi, Pengujian, createImageSlots(), defaultSlots (+16 more)

### Community 179 - "integration/drawings-files.test.ts"
Cohesion: 0.09
Nodes (14): dynamic, GET(), storageConfig(), cache, closeDrawingsDb(), create(), getDrawingsDb(), drawingsDatabaseReady() (+6 more)

### Community 180 - "drawings/app/[section]/page.tsx"
Cohesion: 0.10
Nodes (20): AuditList(), first(), Library(), LibraryParams, PagePreview(), WibDate(), dynamic, Page() (+12 more)

### Community 181 - "health-report.test.sh"
Cohesion: 0.50
Nodes (3): health-report.test.sh script, TQ_ROOT, TQ_STATE_DIR

### Community 184 - "files.ts"
Cohesion: 0.17
Nodes (23): RFC-5987, Task 4: Simpan hasil konversi dan thumbnail, Task 5: Penyajian thumbnail dan cache gambar, Kondisi saat ini, Body, cleanupStagedFiles(), contentDisposition(), fileNameFromHeader() (+15 more)

### Community 185 - "compressed-air/package.json"
Cohesion: 0.11
Nodes (21): dependencies, next@16.4.6, @plant/compressed-air-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+13 more)

### Community 186 - "consumables.spec.ts"
Cohesion: 0.18
Nodes (19): assertCanManageYoloTarget(), auditEntry(), createUser(), passwordField(), requireAdmin(), resetPassword(), setAppGrant(), setCompressedAirGrant() (+11 more)

### Community 187 - "integration/compressed-air.test.ts"
Cohesion: 0.13
Nodes (10): cache, closeCompressedAirDb(), create(), getCompressedAirDb(), getCompressedAirPool(), CasEntry, Context, daysAgo() (+2 more)

### Community 188 - "platform.test.ts"
Cohesion: 0.14
Nodes (7): dynamic, GET(), getAuth(), login(), actor, pos, signIn()

### Community 189 - "library/[id]/page.tsx"
Cohesion: 0.21
Nodes (13): ClampText(), DrawingTitle(), DrawingView(), run(), shown(), dynamic, Page(), DrawingStatusBadge() (+5 more)

### Community 190 - "compressed-air-core/package.json"
Cohesion: 0.16
Nodes (14): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, zod@4.6.7, exports, ./schema, drizzle-orm (+6 more)

### Community 191 - "UserDetailSheet"
Cohesion: 0.23
Nodes (12): adminPost(), ApplicationsPanel(), toggleApp(), UserDetailSheet(), confirmDiscardIfDirty(), handleClose(), handleInspectAudit(), handleNavigate() (+4 more)

### Community 192 - "compressed-air/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 193 - "YoloWorkbench"
Cohesion: 0.32
Nodes (6): formatCell(), rowKeyId(), rowKeyOf(), toInputDraft(), YoloWorkbench(), saveRowEdit()

### Community 195 - "createDocument"
Cohesion: 0.40
Nodes (5): createDocument(), replay(), DocumentConflict, nextSequenceNumber(), readResult()

### Community 196 - "Insiden"
Cohesion: 0.40
Nodes (5): Gejala umum, Insiden, Migrasi gagal, Perubahan tak dikenal di server, Urutan pertama

### Community 197 - "auth"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, auth

### Community 198 - "compressed-air"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, compressed-air

### Community 199 - "Kompresi Gambar Drawing Database ke WebP — Implementation Plan"
Cohesion: 0.40
Nodes (3): Global Constraints, Kompresi Gambar Drawing Database ke WebP — Implementation Plan, Pemeriksaan manual sebelum go-live

## Knowledge Gaps
- **60 isolated node(s):** `TQ_ROOT`, `TQ_STATE_DIR`, `../../tsconfig.json`, `RFC-5987`, `drawings-renderer` (+55 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1385 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **54 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `bag-core/src/yolo.ts`, `consumables-core/src/index.ts`, `consumables-ui.spec.ts`, `ref_node_assert`, `drawings-core/src/drawings.ts`, `consumables-core/src/index.ts`, `approval.ts`, `integration/consumables.test.ts`, `yolo.test.ts`, `drawings-core/src/index.ts`, `requests.ts`, `picklist.tsx`, `integration/drawings-workflow.test.ts`, `drawings-import-legacy.ts`, `platform.test.ts`, `app/workspace.tsx`, `insights.ts`, `canDraw`, `platform.test.ts`, `inspection.ts`, `Identity`, `compressed-air-core/src/support.ts`, `drawings-core/src/support.ts`, `images.ts`, `auth-core/src/index.ts`, `integration/drawings-files.test.ts`, `consumables-core/src/yolo.ts`, `files.ts`, `consumables.spec.ts`, `integration/compressed-air.test.ts`, `platform.test.ts`, `library/[id]/page.tsx`, `compressed-air/app/api/[...path]/route.ts`, `createDocument`, `renderer.ts`, `contracts/src/index.ts`, `r22-manual-import.ts`, `Panduan agen untuk Plant Area System v2`, `storage.ts`, `pdf-viewer-core.tsx`, `Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?`?**
  _High betweenness centrality (0.085) - this node is a cross-community bridge._
- **Are the 6 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 6 INFERRED edges - model-reasoned connections that need verification._
- **What connects `TQ_ROOT`, `TQ_STATE_DIR`, `../../tsconfig.json` to the rest of the system?**
  _60 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Button` be split into smaller, more focused modules?**
  _Cohesion score 0.06949152542372881 - nodes in this community are weakly interconnected._
- **Why does `Identity` connect `consumables-ui.spec.ts` to `compressed-air.ts`, `bag-core/src/yolo.ts`, `stock-workspace.tsx`, `ref_node_assert`, `drawings-core/src/drawings.ts`, `consumables-core/src/index.ts`, `approval.ts`, `integration/consumables.test.ts`, `AppError`, `drawings-core/src/index.ts`, `requests.ts`, `portal-app-card.tsx`, `picklist.tsx`, `integration/drawings-workflow.test.ts`, `drawings-import-legacy.ts`, `drawings.spec.ts`, `platform.test.ts`, `BagMonitor`, `app/workspace.tsx`, `insights.ts`, `canDraw`, `inspection.ts`, `Identity`, `compressed-air-core/src/support.ts`, `drawings-core/src/support.ts`, `auth-core/src/index.ts`, `index.tsx`, `consumables-core/src/yolo.ts`, `drawings/app/[section]/page.tsx`, `test-gateway-recovery.ts`, `files.ts`, `integration/drawings-files.test.ts`, `consumables.spec.ts`, `integration/compressed-air.test.ts`, `platform.test.ts`, `formatDate`, `compressed-air/app/api/[...path]/route.ts`, `contracts/src/index.ts`, `drawing-view.tsx`?**
  _High betweenness centrality (0.032) - this node is a cross-community bridge._
- **Should `compressed-air.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.04912280701754386 - nodes in this community are weakly interconnected._
- **Why does `UI refresh v2 Plant Area System` connect `PRD Plant Area System v2` to `Plant Area System v2`, `Overlay`?**
  _High betweenness centrality (0.025) - this node is a cross-community bridge._