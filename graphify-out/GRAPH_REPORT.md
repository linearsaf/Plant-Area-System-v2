# Graph Report - plant-area-system  (2026-12-09)

## Corpus Check
- 505 files · ~443,277 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 49 file(s) not represented in the graph (top: (none) 14, .css 14, .service 6)

## Summary
- 4330 nodes · 13108 edges · 219 communities (164 shown, 55 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 249 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Graph Freshness
- CAS and Portal grant sources incrementally refreshed through `cd340c5e`. The CSS typography supplement now includes the touch-input font token.
- The base corpus and community summaries below still use their previous snapshot.
- Built from commit: `b5dd5bec`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- summary.tsx
- compressed-air.ts
- compressed-air-core/src/legacy-import.ts
- Button
- consumables-core/src/index.ts
- notify.py
- consumables-ui.spec.ts
- drawings-core/src/drawings.ts
- Desain: kompresi gambar Drawing Database ke WebP
- consumables/app/api/[...path]/route.ts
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
- dashboard.tsx
- pdf-viewer-core.tsx
- routes.rs
- positionKey
- picklist.tsx
- integration/drawings-workflow.test.ts
- drawings-import-legacy.ts
- Repository Automation Scripts
- drawings.spec.ts
- platform.test.ts
- compressed-air-analytics.ts
- environment
- UI Refresh Brief v2
- Continuous Integration Validation
- monitor.tsx
- inspection-form.tsx
- admin-console.tsx
- package.json
- equipment-view.tsx
- Bag Application Dependencies
- Consumables Application Dependencies
- insights.ts
- Overlay
- db
- platform.test.ts
- Portal Application Dependencies
- drawings-core/package.json
- Auth Application Dependencies
- Langkah Eksekusi di VPS (`/opt/tq-cmms`)
- auth
- Consumable Room v1.1 R22
- verify/route.ts
- index.tsx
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
- compressedAirDatabaseReady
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
- yolo-workbench.tsx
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
- Runbook rilis Drawing Database v1
- health-check.sh
- Operasional produksi tq-cmms
- 0004_requests_notifications.sql
- 0000_file_storage.sql
- drawings
- 5. Spesifikasi Sidecar Rust (`services/drawings-renderer/`)
- drizzle-kit
- 0003_approval_workflow.sql
- 0005_drawing_hacs.sql
- library.tsx
- auth-core/migrations/0001_equipment_layout_checkpoint.sql
- bag-core/migrations/0001_equipment_layout_checkpoint.sql
- 0003_batch_cancellations.sql
- createDocument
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
- drawing-view.tsx
- master.ts
- Backup, offsite, restore
- drawings-core/src/support.ts
- ref_node_fs
- drawings/app/health/ready/route.ts
- UserDetailSheet
- health-report.test.sh
- GEMINI.md
- drawings-renderer
- files.ts
- compressed-air/package.json
- wibDate
- compressed-air/app/api/[...path]/route.ts
- Identity
- review-panel.tsx
- compressed-air-core/package.json
- decimalUnits
- compressed-air/tsconfig.json
- pdf-tile-viewer.tsx
- pdf.ts
- 0000_cas_core.sql
- Insiden
- auth
- compressed-air
- imports.ts
- compressed-air/app/health/live/route.ts
- 0002_cas_visibility.sql
- requests-ui.tsx
- imports-view.tsx
- pdf-viewer.tsx
- audit-panel.tsx
- line-chart.tsx
- test-gateway-recovery.ts
- compressed-air/app/client-api.ts
- scripts
- create-user-sheet.tsx
- Migrasi database dan impor data
- Kompresi Gambar Drawing Database ke WebP — Implementation Plan
- Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?

## God Nodes (most connected - your core abstractions)
1. `AppError` - 335 edges
2. `Identity` - 88 edges
3. `drizzle-orm` - 76 edges
4. `react` - 76 edges
5. `canDraw()` - 74 edges
6. `wibDate()` - 68 edges
7. `pageIdentity()` - 62 edges
8. `db()` - 58 edges
9. `db()` - 55 edges
10. `Icon()` - 53 edges

## Surprising Connections (you probably didn't know these)
- `3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi")` --references--> `displayCompartment()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan")` --references--> `hasWorkOrder()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `Cakupan graph proyek` --references--> `AppError`  [INFERRED]
  AGENTS.md → packages/contracts/src/index.ts
- `2. Batasan` --references--> `PortalSummary`  [INFERRED]
  docs/design/PORTAL-GOLD-STANDARD-PROMPT.md → packages/contracts/src/index.ts
- `8.1 Bagian baru dan yang berubah` --references--> `DrawingsGrant`  [INFERRED]
  docs/DRAWING-DATABASE-PRD.md → packages/contracts/src/drawings.ts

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

## Communities (219 total, 55 thin omitted)

### Community 0 - "summary.tsx"
Cohesion: 0.15
Nodes (14): formatWib(), getJson(), RequestBadge(), RequestList(), RequestView(), ToneBadge(), DrawingQuickAction, DrawingsSummary() (+6 more)

### Community 1 - "compressed-air.ts"
Cohesion: 0.08
Nodes (30): CasAreaDefinition, casAreaIds, casEntrySchema, casGrant(), CasIssue, CasNavItem, casPermissions, casRole() (+22 more)

### Community 2 - "compressed-air-core/src/legacy-import.ts"
Cohesion: 0.07
Nodes (37): RFC-4180, blank(), COLUMNS, COMPRESSOR, CONDENSATE, dmy(), DRYER, groupBy() (+29 more)

### Community 3 - "Button"
Cohesion: 0.07
Nodes (41): dynamic, Page(), titles, PrintButton(), descriptions, dynamic, Page(), titles (+33 more)

### Community 4 - "consumables-core/src/index.ts"
Cohesion: 0.07
Nodes (36): date, dateConditions(), docCols, header, hec, pickLine, qtyLine, requester (+28 more)

### Community 5 - "notify.py"
Cohesion: 0.09
Nodes (29): env_value(), main(), now(), rclone(), save(), size(), base(), container() (+21 more)

### Community 6 - "consumables-ui.spec.ts"
Cohesion: 0.06
Nodes (28): assertCanManageYoloTarget(), auditEntry(), changePassword(), createUser(), passwordField(), setAppGrant(), setCompressedAirGrant(), setGrant() (+20 more)

### Community 7 - "drawings-core/src/drawings.ts"
Cohesion: 0.05
Nodes (64): Page(), 9. Pitfall Teknis & Invarian Wajib Diingat, 3. Aturan Keras, canDraw(), canOpenDrawingsSection(), DrawingsAction, drawingsActions, DrawingsGrant (+56 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.09
Nodes (23): Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 3: Pemrosesan gambar dengan sharp, Task 7: Anggaran container, build image, dokumentasi, 1. Browser: kompresi sebelum upload, 3. Skema, 4. Penyajian dan cache (+15 more)

### Community 9 - "consumables/app/api/[...path]/route.ts"
Cohesion: 0.18
Nodes (28): Context, dynamic, GET(), json(), PATCH, POST, rawJson(), documentDetail() (+20 more)

### Community 10 - "approval.ts"
Cohesion: 0.06
Nodes (44): RevisionStatus, ApprovalActionView, approvalDecisionSchema, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles, attachments (+36 more)

### Community 11 - "tokens.css"
Cohesion: 0.19
Nodes (19): SIL Open Font License 1.1, Inter v4.1 Self-Hosted Font Asset, Bag age color scale, Brand color aliases, Design system cascade layers, Chart hatch patterns, Theme aware chart series, Component radius tokens (+11 more)

### Community 12 - "integration/consumables.test.ts"
Cohesion: 0.17
Nodes (18): closeConsumablesDb(), consumablesSchema, materialDetail(), postMovement(), replay(), saveInventory(), saveMaterial(), failValidation() (+10 more)

### Community 13 - "ref_node_assert"
Cohesion: 0.12
Nodes (20): closeBagDb(), bagSchema, canonicalReplacement(), createReplacement(), seedEquipment(), equipmentPositions(), Position, equipmentMigrationId (+12 more)

### Community 14 - "AppError"
Cohesion: 0.09
Nodes (59): Context, directory(), dynamic, imageVariant(), json(), mutate(), PATCH, peopleOrNull() (+51 more)

### Community 15 - "yolo.test.ts"
Cohesion: 0.07
Nodes (37): Admin(), dynamic, authWorkbenchTables, canManageApplicationStatus(), canManageYoloTarget(), isYoloAdmin(), isYoloEmail(), parseYesNoFlag() (+29 more)

### Community 16 - "admin-helpers.ts"
Cohesion: 0.09
Nodes (29): AccessDraft, AccessDraftDiff, AdminKpis, AUDIT_ACTION_LABELS, BAG_ROLE_DESCRIPTIONS, BAG_ROLE_LABELS, BAG_ROLE_OPTIONS, CAS_ROLE_OPTIONS (+21 more)

### Community 17 - "0000_absent_thunderball.sql"
Cohesion: 0.18
Nodes (19): `catalog_imports`, `consumables_audit`, consumables_audit_time_idx, `inventory`, inventory_location_idx, `locations`, material_category_idx, `materials` (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.10
Nodes (42): IMAGE_MAX_BYTES, IMAGE_MAX_INPUT_PIXELS, IMAGE_MAX_SIDE, IMAGE_PASSTHROUGH_MAX_BYTES, PDF_COMPRESS_MIN_SAVING_BYTES, PDF_COMPRESS_MIN_SAVING_RATIO, PDF_IMAGE_MAX_MAX_SIDE, PDF_IMAGE_MAX_PIXELS (+34 more)

### Community 19 - "requests.ts"
Cohesion: 0.12
Nodes (33): canSeeRequest(), drafterDecisionSchema, hac, id, NotificationItem, notificationReadSchema, requestCancelSchema, requestCreateSchema (+25 more)

### Community 20 - "dashboard.tsx"
Cohesion: 0.10
Nodes (34): Commit 2: `feat(portal): rebuild hub on the Bag Filter dashboard system`, Kontrak ringkasan aplikasi (inti skalabilitas), AppId, BagPriority, equipmentSideSummary(), formatDateWib(), formatRelativeWib(), hasWorkOrder() (+26 more)

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.13
Nodes (21): dependencies, next@16.4.6, pdfjs-dist@6.4.299, @plant/contracts@workspace:*, @plant/drawings-core@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1 (+13 more)

### Community 22 - "routes.rs"
Cohesion: 0.11
Nodes (22): ApiError, BadRequest, Internal, NotFound, PayloadTooLarge, Unauthorized, Unavailable, Unprocessable (+14 more)

### Community 23 - "positionKey"
Cohesion: 0.21
Nodes (20): BulkSelection(), BulkSelectionForm(), Props, areaPositions(), BagArea, Compartment, compartmentChoices(), compartmentOptions() (+12 more)

### Community 24 - "picklist.tsx"
Cohesion: 0.05
Nodes (43): availabilityChips, countLabels, ListPage, ManageTab, MasterSheetState, StockSubTab, ToastState, evaluateOption() (+35 more)

### Community 25 - "integration/drawings-workflow.test.ts"
Cohesion: 0.12
Nodes (15): dynamic, Page(), editableRevisionStatuses, drawingDetail(), inactiveAssignee(), DirectoryPerson, listMasters(), toItem() (+7 more)

### Community 26 - "drawings-import-legacy.ts"
Cohesion: 0.09
Nodes (13): legacyCreateSchema, fieldsSchema, legacyImportKey(), LegacyImportOutcome, LegacyImportRow, legacyImportRow(), args, dryRun (+5 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.06
Nodes (34): scripts, bootstrap, brand:generate, build, check:export, compressed-air:provision, consumables:import, consumables:import-naming (+26 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.14
Nodes (7): json(), operator, people, Person, png, suffix, version()

### Community 29 - "platform.test.ts"
Cohesion: 0.08
Nodes (26): dynamic, POST(), dynamic, GET(), dynamic, GET, handler(), PATCH (+18 more)

### Community 30 - "compressed-air-analytics.ts"
Cohesion: 0.04
Nodes (91): areaLabel(), breakdownsSheet(), day(), exportWorkbook(), Filter, filteredReadings(), header(), HistoryPage (+83 more)

### Community 31 - "environment"
Cohesion: 0.22
Nodes (15): environment, AUTH_DATABASE_URL, AUTH_MIGRATION_DATABASE_URL, BAG_DATABASE_URL, BAG_MIGRATION_DATABASE_URL, BOOTSTRAP_EMAIL, BOOTSTRAP_NAME, BOOTSTRAP_PASSWORD (+7 more)

### Community 32 - "UI Refresh Brief v2"
Cohesion: 0.10
Nodes (19): Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures, Portal operational hub, Reversible cart feedback, ShellSkeleton navigation fallback, 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter (+11 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "monitor.tsx"
Cohesion: 0.07
Nodes (52): activeAgeSummary(), BatchCancellationDialog(), BatchRecord, CancellationNotice(), CoordinateHistory(), TimelineItem, HistoryActions, HistoryItem (+44 more)

### Community 35 - "inspection-form.tsx"
Cohesion: 0.13
Nodes (33): fromWibInput(), newKey(), sendJson(), MeterEventForm(), Relationships(), ActiveBreakdown, Context, fieldId() (+25 more)

### Community 36 - "admin-console.tsx"
Cohesion: 0.15
Nodes (16): AdminConsole(), STATUS_CHIPS, AdminTab, computeAdminKpis(), filterUsers(), ManagedApplication, ManagedUser, RELEASED_APP_IDS (+8 more)

### Community 37 - "package.json"
Cohesion: 0.12
Nodes (17): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+9 more)

### Community 38 - "equipment-view.tsx"
Cohesion: 0.15
Nodes (41): AreaView(), mainValues(), Unit, dayFormat, ErrorNotice(), ExportButton(), fmt(), formatDay() (+33 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "insights.ts"
Cohesion: 0.10
Nodes (34): 1. Temuan dari screenshot dan source, 2. Tata letak baru, 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail, 3.2 Banner "Belum tercatat", 3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan") (+26 more)

### Community 42 - "Overlay"
Cohesion: 0.23
Nodes (17): project(), record(), rubberband(), Sample, shouldDismiss(), spring(), velocity(), IconName (+9 more)

### Community 43 - "db"
Cohesion: 0.18
Nodes (28): GET(), drawingsPermission(), drawingsRole(), requestScopes(), wibYear(), listTasks(), stampSlots(), countLibrary() (+20 more)

### Community 44 - "platform.test.ts"
Cohesion: 0.09
Nodes (48): Context, dynamic, GET(), json(), mutate(), PATCH, POST, requireYoloHeader() (+40 more)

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

### Community 51 - "verify/route.ts"
Cohesion: 0.15
Nodes (15): dynamic, GET(), dynamic, GET(), dynamic, GET(), 8.1 Bagian baru dan yang berubah, appDirectory() (+7 more)

### Community 52 - "index.tsx"
Cohesion: 0.05
Nodes (58): OverviewMap(), Loading(), Loading(), Loading(), dynamic, Profile(), ProfileForm(), casNavigation() (+50 more)

### Community 53 - "consumables-core/src/yolo.ts"
Cohesion: 0.22
Nodes (30): mutate(), getConsumablesPool(), db(), entry(), consumablesWorkbenchTables, consumablesYoloBrowseTable(), consumablesYoloDeleteTableRows(), consumablesYoloListTables() (+22 more)

### Community 54 - "Compose Runtime Services"
Cohesion: 0.08
Nodes (24): image, init, networks, restart, image, init, networks, restart (+16 more)

### Community 55 - "dashboard.ts"
Cohesion: 0.15
Nodes (41): GET(), activeEvents(), areaDetail(), areaSummary(), currentFindings(), dashboardDate(), dryerState(), equipmentDetail() (+33 more)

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
Cohesion: 0.20
Nodes (13): ApiError, parse(), wib, DrawingForm(), submit(), Mode, options(), Person (+5 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.12
Nodes (17): condition, condition, condition, bag-filter, compressed-air, consumables, drawings, portal (+9 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.15
Nodes (27): Panduan pembatalan record Bag Filter, Setup development MacBook, Native Mac development setup, Migrasi database lokal ke VPS, Portable schema and data fingerprint, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, CI verified full SHA release (+19 more)

### Community 65 - "cache.rs"
Cohesion: 0.12
Nodes (10): a_hit_refreshes_recency(), atomic_write_and_single_flight(), Cache, collect(), evict(), eviction_removes_least_recently_used_first(), file(), Flight (+2 more)

### Community 66 - "Dashboard"
Cohesion: 0.24
Nodes (11): dynamic, Page(), 3. Portal: hub yang tenang tapi berisi, dan siap untuk aplikasi baru, Kondisi sekarang, Kriteria selesai (Portal), Prinsip desain, Tata letak target, canConsume() (+3 more)

### Community 67 - "compressedAirDatabaseReady"
Cohesion: 0.50
Nodes (4): dynamic, GET(), compressedAirDatabaseReady(), n()

### Community 68 - "drawings-ops"
Cohesion: 0.09
Nodes (23): depends_on, entrypoint, environment, image, networks, restart, volumes, mysql (+15 more)

### Community 69 - "Drawing Database v1 — PRD dan prompt implementasi"
Cohesion: 0.05
Nodes (41): cancelled(), 10. Operasional, 11. Kriteria penerimaan, 12. Perbedaan terhadap referensi DrafTerra, 13. Saran lanjutan (belum masuk lingkup), 14. Hal yang masih perlu keputusan, 15.1 Peran dan tujuan, 15.3 Aturan kerja (+33 more)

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
Nodes (27): 6.1 `packages/drawings-core/src/renderer.ts` & `index.ts`, 6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`), 6. Spesifikasi Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`), FileRow, call(), discard(), ensureDocumentInRenderer(), rendererBaseUrl() (+19 more)

### Community 76 - "contracts/src/index.ts"
Cohesion: 0.09
Nodes (26): ageStops, bagAgeIntervalDays, BagAgeLoad, BagGrant, bagWarningDays, cancellationSchema, equipment, percentFormatters (+18 more)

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
Cohesion: 0.09
Nodes (33): dynamic, GET(), CsvRow, parseCsvTable(), cache, create(), getConsumablesDb(), importCatalog() (+25 more)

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

### Community 85 - "yolo-workbench.tsx"
Cohesion: 0.16
Nodes (7): DATABASES, formatCell(), rowKeyId(), rowKeyOf(), toInputDraft(), YoloWorkbench(), saveRowEdit()

### Community 86 - "Consumables TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 87 - "compressImage"
Cohesion: 0.27
Nodes (11): compressedName(), compressImage(), encode(), fitWithin(), keepOriginal(), ImageUpload(), add(), Item (+3 more)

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
Cohesion: 0.24
Nodes (7): ChangePassword(), dynamic, LoginForm(), PasswordForm(), dynamic, Login(), safeReturnTo()

### Community 92 - "0000_amazing_impossible_man.sql"
Cohesion: 0.27
Nodes (11): account_user_idx, `accounts`, `app_grants`, `applications`, `auth_audit`, auth_audit_time_idx, `login_attempts`, session_user_idx (+3 more)

### Community 93 - "pdf-tile-viewer.tsx"
Cohesion: 0.17
Nodes (18): clamp01(), computePinchScrollAnchor(), MAX_TILES_PER_PAGE, quarterTurn(), rotatedPageSize(), RotationDeg, selectTileLevel(), TILE_SIZE (+10 more)

### Community 94 - "Panduan agen untuk Plant Area System v2"
Cohesion: 0.22
Nodes (9): Agen di VPS produksi, Artefak Graphify bersama, Cakupan graph proyek, Dokumentasi library dan platform, Konteks proyek, Memakai Graphify pada sesi baru, Panduan agen untuk Plant Area System v2, Steps (+1 more)

### Community 95 - "storage.ts"
Cohesion: 0.08
Nodes (15): storageConfig(), assertKey(), ByteRange, createStorage(), FsStorage, getStorage(), S3Storage, Storage (+7 more)

### Community 96 - "dev.ts"
Cohesion: 0.10
Nodes (22): args, apps, compose(), cores, databases, databaseUrls(), docker(), execute() (+14 more)

### Community 97 - "Domain Contract Dependencies"
Cohesion: 0.25
Nodes (8): dependencies, zod@4.6.7, exports, zod, name, private, type, version

### Community 98 - "pdf-viewer-core.tsx"
Cohesion: 0.18
Nodes (13): CachedPageView, clampScale(), describe(), Failure, PdfViewerCore(), PdfViewerProps, presets, detectPdfViewerProfile() (+5 more)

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

### Community 103 - "Runbook rilis Drawing Database v1"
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
Cohesion: 0.11
Nodes (18): 5.1 Struktur Direktori Target, 5.2 Dependensi Crate (`Cargo.toml`), 5.3 Multi-Stage `Dockerfile`, 5.4 Konfigurasi Environment (`src/config.rs`), 5.5 Keamanan & Validasi Input (`src/auth.rs`), 5.6 Piramida Tile & Geometri (`src/pyramid.rs`), 5.7 PDFium Worker Thread & Rendering (`src/pdf.rs`), 5.8 Disk Cache & Singleflight (`src/cache.rs`) (+10 more)

### Community 111 - "0003_approval_workflow.sql"
Cohesion: 0.60
Nodes (4): `approval_actions`, approval_actions_drawing_idx, `revision_approval_steps`, revision_approval_steps_assignee_idx

### Community 113 - "library.tsx"
Cohesion: 0.13
Nodes (15): empty, filterKeys, Filters, first(), Library(), LibraryParams, PagePreview(), ReturnPoint (+7 more)

### Community 119 - "createDocument"
Cohesion: 0.33
Nodes (6): createDocument(), replay(), DocumentConflict, nextSequenceNumber(), readResult(), canonicalDocumentPayload()

### Community 120 - "Workspace Build Permissions"
Cohesion: 0.40
Nodes (4): allowBuilds, esbuild, sharp, packages

### Community 121 - "Source Formatting Configuration"
Cohesion: 0.40
Nodes (4): endOfLine, printWidth, singleQuote, trailingComma

### Community 135 - "ref_node_assert"
Cohesion: 0.10
Nodes (52): Context, dynamic, GET(), json(), mutate(), PATCH, POST, dynamic (+44 more)

### Community 141 - "ref_node_path"
Cohesion: 0.09
Nodes (18): config, config, config, config, config, config, app, marker (+10 more)

### Community 163 - "Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)"
Cohesion: 0.12
Nodes (15): 10. Kriteria Penerimaan & Checklist Verifikasi, 1. Ringkasan Eksekutif & Masalah, 2. Tujuan, Non-Goal, dan Anti-Goal, 3. Keputusan Desain yang Sudah Dikunci, 4. Arsitektur Sistem & Alur Data, 7.2 `apps/drawings/app/pdf-toolbar.tsx` & Perubahan Toolbar Mobile, 7.4 Routing & Pemilih Viewer (`pdf-viewer.tsx` & Pemanggil), 7. Spesifikasi Frontend Mobile Adaptive Tile Viewer & Toolbar (`apps/drawings/app/`) (+7 more)

### Community 164 - "database-snapshot.ts"
Cohesion: 0.21
Nodes (11): args, capture(), compare(), databases, ephemeral, identifier(), migrationsHash(), walk() (+3 more)

### Community 165 - "auth.rs"
Cohesion: 0.26
Nodes (6): require_token(), sha256_validation(), token_comparison(), TOKEN_HEADER, token_matches(), valid_sha256()

### Community 166 - "drawings/app/layout.tsx"
Cohesion: 0.09
Nodes (19): inter, Layout(), metadata, inter, Layout(), metadata, inter, metadata (+11 more)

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
Cohesion: 0.07
Nodes (48): actionLabels, AuditList(), Event, Audit(), dynamic, BagFilter(), dynamic, dynamic (+40 more)

### Community 172 - "Compressed Air Supply — Product Requirements Document (PRD)"
Cohesion: 0.05
Nodes (42): 10.1 Metrics and scopes, 10.2 Calculation rules, 10. Performance and historical analytics, 11.1 Report definitions, 11. Watchlist, history and reporting, 12.1 Migration reconciliation, 12. Data migration, audit and integrity, 13.1 Functional screen inventory (not visual wireframes) (+34 more)

### Community 173 - "inspection.ts"
Cohesion: 0.14
Nodes (33): affected(), correctionSchema, discardDraft(), draftOwned(), draftSchema, Event, eventsAt(), inspectionContext() (+25 more)

### Community 174 - "drawing-view.tsx"
Cohesion: 0.23
Nodes (12): actionLabels, ClampText(), DrawingTitle(), DrawingView(), Person, shown(), dynamic, Page() (+4 more)

### Community 175 - "master.ts"
Cohesion: 0.08
Nodes (79): mutate(), addBreakdownUpdate(), breakdownDetail(), Event, findEvent(), listBreakdowns(), Update, updateSchema (+71 more)

### Community 176 - "Backup, offsite, restore"
Cohesion: 0.33
Nodes (6): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`

### Community 177 - "drawings-core/src/support.ts"
Cohesion: 0.09
Nodes (34): revisionStatuses, auditList(), drawingTimeline(), revisionSummaries(), toTimeline(), labels, tables, listNotifications() (+26 more)

### Community 178 - "ref_node_fs"
Cohesion: 0.09
Nodes (13): sharp, verifier, [full, compact], outputs, revision, root, sources, extra (+5 more)

### Community 179 - "drawings/app/health/ready/route.ts"
Cohesion: 0.67
Nodes (3): dynamic, GET(), drawingsDatabaseReady()

### Community 180 - "UserDetailSheet"
Cohesion: 0.18
Nodes (15): adminGet(), adminPost(), adminYoloGet(), adminYoloPatch(), adminYoloPost(), parseAdminJson(), UserDetailSheet(), confirmDiscardIfDirty() (+7 more)

### Community 181 - "health-report.test.sh"
Cohesion: 0.50
Nodes (3): health-report.test.sh script, TQ_ROOT, TQ_STATE_DIR

### Community 184 - "files.ts"
Cohesion: 0.08
Nodes (36): RFC-5987, 1. Bacaan Wajib Sebelum Menulis Kode, Task 4: Simpan hasil konversi dan thumbnail, Task 5: Penyajian thumbnail dan cache gambar, 2. Server: periksa, konversi bila perlu, buat thumbnail, Kondisi saat ini, cache, closeDrawingsDb() (+28 more)

### Community 185 - "compressed-air/package.json"
Cohesion: 0.11
Nodes (21): dependencies, next@16.4.6, @plant/compressed-air-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+13 more)

### Community 186 - "wibDate"
Cohesion: 0.20
Nodes (14): Draft, EquipmentSheet(), MasterList(), metaFields, toDraft(), Unit, dynamic, Page() (+6 more)

### Community 187 - "compressed-air/app/api/[...path]/route.ts"
Cohesion: 0.04
Nodes (39): Context, dynamic, json(), notFound(), PATCH, POST, replayable(), cache (+31 more)

### Community 188 - "Identity"
Cohesion: 0.06
Nodes (31): closeAuthDb(), authSchema, equipmentCodes, Identity, drizzle-orm, mysql2, @playwright/test, migrateCompressedAirCatalog() (+23 more)

### Community 189 - "review-panel.tsx"
Cohesion: 0.16
Nodes (15): newKey(), sendJson(), run(), RequestForm(), run(), Person, ReviewPanel(), submit() (+7 more)

### Community 190 - "compressed-air-core/package.json"
Cohesion: 0.15
Nodes (14): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, write-excel-file@4.1.8, zod@4.6.7, exports, ./schema (+6 more)

### Community 191 - "decimalUnits"
Cohesion: 0.15
Nodes (37): AddToOrder(), CatalogEnrollSearch(), conversionSummary(), editableDecimal(), EnrollmentSheet(), get(), InventoryEditor(), ManageWorkspace() (+29 more)

### Community 192 - "compressed-air/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 193 - "pdf-tile-viewer.tsx"
Cohesion: 0.18
Nodes (14): Anchor, clampScale(), Failure, failures, FALLBACK_STATUSES, genericFailure, PdfTileViewer(), PdfTileViewerProps (+6 more)

### Community 194 - "pdf.ts"
Cohesion: 0.13
Nodes (24): maxPdfBytes(), fileNameFromHeader(), requireContentType(), uploadLimit(), assertStampable(), clampText(), formatStampTime(), invalid() (+16 more)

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

### Community 199 - "imports.ts"
Cohesion: 0.10
Nodes (31): Batch, batchView(), closeSchema, commitImport(), findBatch(), importDetail(), insertChunks(), listImports() (+23 more)

### Community 204 - "0002_cas_visibility.sql"
Cohesion: 0.29
Nodes (10): `cas_meter_events`, cas_meter_events_equipment_idx, `cas_relationships`, cas_relationships_compressor_idx, cas_relationships_dryer_idx, `cas_watchlist`, cas_watchlist_area_idx, cas_watchlist_equipment_idx (+2 more)

### Community 205 - "requests-ui.tsx"
Cohesion: 0.13
Nodes (8): Page, Person, scopeLabels, RequestDetail, RequestListItem, RequestScope, requestStatuses, requestStatusLabels

### Community 206 - "imports-view.tsx"
Cohesion: 0.10
Nodes (24): BreakdownFilters, BreakdownList(), BreakdownSheet(), Detail, elapsed(), Item, Page, Update (+16 more)

### Community 207 - "pdf-viewer.tsx"
Cohesion: 0.29
Nodes (8): FileDrop(), formatSize(), PdfUpload(), PdfViewer(), PdfViewerProps, Tile, Core, ViewerLoading()

### Community 208 - "audit-panel.tsx"
Cohesion: 0.23
Nodes (10): appDisplayName(), auditActionLabel(), AuditEvent, AuditScope, formatAuditDetails(), formatAuditTarget(), roleLabelForApp(), AuditPanel() (+2 more)

### Community 209 - "line-chart.tsx"
Cohesion: 0.24
Nodes (8): valueScale(), day(), isNum(), LineChart(), LineReference, LineSeries, longDay, shortDay

### Community 210 - "test-gateway-recovery.ts"
Cohesion: 0.24
Nodes (8): actor, compose, docker(), inspect(), names, run, sentinels, services

### Community 211 - "compressed-air/app/client-api.ts"
Cohesion: 0.15
Nodes (14): Entry, labels, ApiError, download(), getJson(), parse(), toWibInput(), wib (+6 more)

### Community 212 - "scripts"
Cohesion: 0.40
Nodes (5): scripts, build, dev, start, typecheck

### Community 215 - "create-user-sheet.tsx"
Cohesion: 0.32
Nodes (5): buildCredentialCopyText(), generateTemporaryPassword(), randomIndex(), CreatedAccount, CreateUserSheet()

### Community 216 - "Migrasi database dan impor data"
Cohesion: 0.33
Nodes (6): Bukti untuk laporan, Drawing Database: rekonsiliasi, storage, impor legacy, Impor master Consumables (instalasi tanpa restore saja), Impor saldo awal catatan manual R22, Migrasi database dan impor data, Migrasi schema/data

### Community 217 - "Kompresi Gambar Drawing Database ke WebP — Implementation Plan"
Cohesion: 0.40
Nodes (3): Global Constraints, Kompresi Gambar Drawing Database ke WebP — Implementation Plan, Pemeriksaan manual sebelum go-live

### Community 218 - "Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?, Source Nodes

## Knowledge Gaps
- **60 isolated node(s):** `RFC-4180`, `TQ_ROOT`, `TQ_STATE_DIR`, `drawings-renderer`, `RFC-5987` (+55 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1494 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **55 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `compressed-air-core/src/legacy-import.ts`, `Button`, `consumables-core/src/index.ts`, `consumables-ui.spec.ts`, `ref_node_assert`, `drawings-core/src/drawings.ts`, `consumables/app/api/[...path]/route.ts`, `approval.ts`, `Desain: kompresi gambar Drawing Database ke WebP`, `integration/consumables.test.ts`, `ref_node_assert`, `yolo.test.ts`, `drawings-core/src/index.ts`, `requests.ts`, `picklist.tsx`, `integration/drawings-workflow.test.ts`, `drawings-import-legacy.ts`, `platform.test.ts`, `compressed-air-analytics.ts`, `insights.ts`, `db`, `platform.test.ts`, `server/src/index.ts`, `drawing-view.tsx`, `master.ts`, `inspection.ts`, `drawings-core/src/support.ts`, `ref_node_fs`, `verify/route.ts`, `consumables-core/src/yolo.ts`, `dashboard.ts`, `files.ts`, `compressed-air/app/api/[...path]/route.ts`, `Identity`, `pdf.ts`, `compressedAirDatabaseReady`, `imports.ts`, `renderer.ts`, `contracts/src/index.ts`, `r22-manual-import.ts`, `Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?`, `Panduan agen untuk Plant Area System v2`, `storage.ts`, `createDocument`?**
  _High betweenness centrality (0.122) - this node is a cross-community bridge._
- **Are the 6 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 6 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-4180`, `TQ_ROOT`, `TQ_STATE_DIR` to the rest of the system?**
  _60 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `compressed-air.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.07777777777777778 - nodes in this community are weakly interconnected._
- **Why does `Identity` connect `Identity` to `compressed-air.ts`, `Button`, `consumables-core/src/index.ts`, `consumables-ui.spec.ts`, `ref_node_assert`, `drawings-core/src/drawings.ts`, `consumables/app/api/[...path]/route.ts`, `approval.ts`, `integration/consumables.test.ts`, `ref_node_assert`, `yolo.test.ts`, `drawings-core/src/index.ts`, `requests.ts`, `dashboard.tsx`, `picklist.tsx`, `integration/drawings-workflow.test.ts`, `drawings-import-legacy.ts`, `drawings.spec.ts`, `platform.test.ts`, `compressed-air-analytics.ts`, `monitor.tsx`, `insights.ts`, `Overlay`, `db`, `platform.test.ts`, `inspection.ts`, `server/src/index.ts`, `master.ts`, `drawings-core/src/support.ts`, `index.tsx`, `consumables-core/src/yolo.ts`, `dashboard.ts`, `files.ts`, `compressed-air/app/api/[...path]/route.ts`, `decimalUnits`, `pdf.ts`, `imports.ts`, `contracts/src/index.ts`, `test-gateway-recovery.ts`?**
  _High betweenness centrality (0.036) - this node is a cross-community bridge._
- **Should `compressed-air-core/src/legacy-import.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.06829268292682927 - nodes in this community are weakly interconnected._
- **Why does `UI refresh v2 Plant Area System` connect `PRD Plant Area System v2` to `Plant Area System v2`, `decimalUnits`?**
  _High betweenness centrality (0.025) - this node is a cross-community bridge._