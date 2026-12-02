# Graph Report - plant-area-system  (2026-12-02)

## Corpus Check
- 391 files · ~312,018 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 37 file(s) not represented in the graph (top: (none) 12, .css 12, .conf 4)

## Summary
- 2865 nodes · 8046 edges · 165 communities (118 shown, 47 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 182 edges (avg confidence: 0.92)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `6ad653cc`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Button
- Icon
- bag-core/src/index.ts
- index.tsx
- consumables/app/api/[...path]/route.ts
- documents.ts
- migrate.ts
- drawings-core/src/drawings.ts
- Desain: kompresi gambar Drawing Database ke WebP
- consumables-core/src/index.ts
- drawings-workflow.ts
- Application Theme Layouts
- integration/consumables.test.ts
- dev.ts
- drawings-core/src/support.ts
- dashboard.tsx
- admin-helpers.ts
- 0000_absent_thunderball.sql
- drawings-core/src/index.ts
- requests.ts
- integration/drawings-files.test.ts
- pdf-viewer-core.tsx
- bag-bulk-selection.spec.ts
- FsStorage
- order-cart.tsx
- server/src/index.ts
- drawings-import-legacy.ts
- Repository Automation Scripts
- drawings.spec.ts
- platform.test.ts
- consumables.spec.ts
- environment
- UI Refresh Brief v2
- Continuous Integration Validation
- monitor.tsx
- integration/drawings-workflow.test.ts
- files.ts
- package.json
- AppError
- Bag Application Dependencies
- Consumables Application Dependencies
- insights.ts
- unit/drawings-files.test.ts
- canDraw
- order-cart.tsx
- Portal Application Dependencies
- drawings-core/package.json
- Auth Application Dependencies
- Langkah Eksekusi di VPS (`/opt/tq-cmms`)
- drawings
- Consumable Room v1.1 R22
- auth-core/src/index.ts
- Overlay
- library.tsx
- Compose Runtime Services
- test-gateway-recovery.ts
- Consumables Core Dependencies
- audit-panel.tsx
- select-e2e.ts
- Container Build Arguments
- Auth Core Dependencies
- Shared TypeScript Configuration
- admin-console.tsx
- Nginx Service Routing
- Plant Area System v2
- 3. Spesifikasi per widget
- stock-summary.tsx
- UserDetailSheet
- drawings-ops
- Drawing Database v1 — PRD dan prompt implementasi
- Bag Core Dependencies
- Shared UI Dependencies
- 0001_drawing_core.sql
- environment
- MySQL Credential Configuration
- ref_node_fs
- contracts/src/index.ts
- PRD Plant Area System v2
- Container Health Checks
- environment
- r22-manual-import.ts
- Prompt: Portal setara gold standard Bag Filter
- Server Package Dependencies
- Auth TypeScript Configuration
- Bag TypeScript Configuration
- create-user-sheet.tsx
- Consumables TypeScript Configuration
- compressImage
- drawings/tsconfig.json
- Portal TypeScript Configuration
- package.json
- images.ts
- 0000_amazing_impossible_man.sql
- summary.tsx
- Panduan agen untuk Plant Area System v2
- Database Migration Containers
- portal-app-card.tsx
- Domain Contract Dependencies
- Workspace
- services
- UI refresh v2 Plant Area System
- 0000_opposite_betty_ross.sql
- SKILL.md
- Health check, housekeeping, sertifikat
- health-check.sh
- Operasional produksi tq-cmms
- 0004_requests_notifications.sql
- 0000_file_storage.sql
- drawings
- audit/page.tsx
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
- quarterly-chart.tsx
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
- Setup awal Antigravity CLI di VPS

## God Nodes (most connected - your core abstractions)
1. `AppError` - 206 edges
2. `canDraw()` - 72 edges
3. `Identity` - 65 edges
4. `Button()` - 58 edges
5. `Icon()` - 58 edges
6. `Overlay()` - 51 edges
7. `BagMonitor()` - 51 edges
8. `decimalUnits()` - 43 edges
9. `db()` - 43 edges
10. `Input()` - 41 edges

## Surprising Connections (you probably didn't know these)
- `Cakupan graph proyek` --references--> `AppError`  [INFERRED]
  AGENTS.md → packages/contracts/src/index.ts
- `8.1 Bagian baru dan yang berubah` --references--> `DrawingsGrant`  [INFERRED]
  docs/DRAWING-DATABASE-PRD.md → packages/contracts/src/drawings.ts
- `1. Browser: kompresi sebelum upload` --references--> `ImageUpload()`  [INFERRED]
  docs/superpowers/specs/2026-11-21-drawings-image-compression-design.md → apps/drawings/app/image-upload.tsx
- `3.6 Beban umur kritis per equipment (menggantikan "Per equipment")` --references--> `compareBagLoad()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan")` --references--> `hasWorkOrder()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts

## Import Cycles
- 2-file cycle: `packages/contracts/src/drawings-requests.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts`
- 2-file cycle: `packages/contracts/src/consumables.ts -> packages/contracts/src/index.ts -> packages/contracts/src/consumables.ts`
- 2-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-model.ts`
- 2-file cycle: `packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings.ts`
- 2-file cycle: `packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts`
- 3-file cycle: `packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`

## Hyperedges (group relationships)
- **Cross-application UI modernization** — docs_design_ui_audit_portal_consumables_operational_hub, docs_design_ui_audit_portal_consumables_reversible_overlays, docs_design_ui_audit_portal_consumables_accessible_design_tokens, docs_design_ui_audit_portal_consumables_shell_skeleton, docs_design_ui_audit_portal_consumables_stock_query_feedback, docs_design_ui_audit_portal_consumables_reversible_cart [EXTRACTED 1.00]

## Communities (165 total, 47 thin omitted)

### Community 0 - "Button"
Cohesion: 0.07
Nodes (65): BatchCancellationDialog(), actionLabels, AuditList(), Item, Page, ClampText(), ApiError, formatWib() (+57 more)

### Community 1 - "Icon"
Cohesion: 0.18
Nodes (25): ManageWorkspace(), descriptions, dynamic, Page(), titles, StockHistory(), StockWorkspace(), AuditItem (+17 more)

### Community 2 - "bag-core/src/index.ts"
Cohesion: 0.08
Nodes (47): Context, dynamic, GET(), json(), dynamic, EquipmentPage(), CancellationColumns, cancellationMetadata() (+39 more)

### Community 3 - "index.tsx"
Cohesion: 0.11
Nodes (28): AddToOrder(), Loading(), ALL_AVAILABILITY_CHIPS, CORE_AVAILABILITY_VALUES, get(), ListPage, readCartSummary(), ToastState (+20 more)

### Community 4 - "consumables/app/api/[...path]/route.ts"
Cohesion: 0.20
Nodes (29): Context, dynamic, GET(), json(), PATCH, POST, documentDetail(), hecSuggestions() (+21 more)

### Community 5 - "documents.ts"
Cohesion: 0.14
Nodes (16): createDocument(), replay(), date, dateConditions(), docCols, DocumentConflict, header, hec (+8 more)

### Community 6 - "migrate.ts"
Cohesion: 0.19
Nodes (10): 8.1 Bagian baru dan yang berubah, seedEquipment(), Grant, migrateConsumablesCatalog(), provision(), provisionConsumables(), preflightSingleRoom(), migrateDrawingsCatalog() (+2 more)

### Community 7 - "drawings-core/src/drawings.ts"
Cohesion: 0.08
Nodes (52): canSeeRevision(), canSeeWip(), DrawingAccessFacts, DrawingCreateInput, drawingCreateSchema, drawingFileName(), drawingMetadataFields, drawingPermissions() (+44 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.13
Nodes (15): 1. Browser: kompresi sebelum upload, 3. Skema, 4. Penyajian dan cache, 5. Batas jumlah gambar, 6. Infra, 7. Dokumentasi, Anti-goal (gagal walau secara teknis jalan), Desain (+7 more)

### Community 9 - "consumables-core/src/index.ts"
Cohesion: 0.15
Nodes (19): common, inventoryInput, materialInput, MoveKind, schemas, Executor, failValidation(), invCols (+11 more)

### Community 10 - "drawings-workflow.ts"
Cohesion: 0.10
Nodes (21): RevisionStatus, revisionStatuses, ApprovalActionView, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles, attachments (+13 more)

### Community 11 - "Application Theme Layouts"
Cohesion: 0.06
Nodes (45): inter, Layout(), metadata, inter, Layout(), metadata, inter, Layout() (+37 more)

### Community 12 - "integration/consumables.test.ts"
Cohesion: 0.17
Nodes (18): mutate(), closeConsumablesDb(), consumablesSchema, postMovement(), replay(), saveInventory(), saveMaterial(), code() (+10 more)

### Community 13 - "dev.ts"
Cohesion: 0.09
Nodes (32): args, capture(), compare(), databases, ephemeral, identifier(), migrationsHash(), walk() (+24 more)

### Community 14 - "drawings-core/src/support.ts"
Cohesion: 0.09
Nodes (28): masterCreateSchema, masterUpdateSchema, createMaster(), labels, requireAdmin(), tables, toItem(), updateMaster() (+20 more)

### Community 15 - "dashboard.tsx"
Cohesion: 0.18
Nodes (18): BagPriority, compareBagLoad(), equipmentSideSummary(), formatDateWib(), hasWorkOrder(), loadShare(), brandColors, brandLabel() (+10 more)

### Community 16 - "admin-helpers.ts"
Cohesion: 0.10
Nodes (25): AccessDraft, AccessDraftDiff, AdminKpis, AUDIT_ACTION_LABELS, BAG_ROLE_DESCRIPTIONS, BAG_ROLE_LABELS, BAG_ROLE_OPTIONS, CONSUMABLES_ROLE_DESCRIPTIONS (+17 more)

### Community 17 - "0000_absent_thunderball.sql"
Cohesion: 0.18
Nodes (19): `catalog_imports`, `consumables_audit`, consumables_audit_time_idx, `inventory`, inventory_location_idx, `locations`, material_category_idx, `materials` (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.12
Nodes (35): IMAGE_MAX_BYTES, IMAGE_MAX_INPUT_PIXELS, IMAGE_MAX_SIDE, IMAGE_PASSTHROUGH_MAX_BYTES, maxPdfBytes(), PDF_COMPRESS_MIN_SAVING_BYTES, PDF_COMPRESS_MIN_SAVING_RATIO, PDF_IMAGE_MAX_MAX_SIDE (+27 more)

### Community 19 - "requests.ts"
Cohesion: 0.10
Nodes (36): IMAGE_MAX_PER_ITEM, canSeeRequest(), drafterDecisionSchema, DrawingsDashboard, hac, id, NotificationItem, notificationReadSchema (+28 more)

### Community 20 - "integration/drawings-files.test.ts"
Cohesion: 0.10
Nodes (14): dynamic, GET(), storageConfig(), cache, closeDrawingsDb(), create(), getDrawingsDb(), drawingsDatabaseReady() (+6 more)

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.06
Nodes (37): clampScale(), describe(), Failure, LockableOrientation, orientation(), PdfViewerCore(), PdfViewerProps, presets (+29 more)

### Community 22 - "bag-bulk-selection.spec.ts"
Cohesion: 0.43
Nodes (5): addFull(), area(), choose(), openBulk(), users

### Community 23 - "FsStorage"
Cohesion: 0.09
Nodes (13): 2. Server: periksa, konversi bila perlu, buat thumbnail, assertKey(), ByteRange, createStorage(), FsStorage, getStorage(), S3Storage, Storage (+5 more)

### Community 24 - "order-cart.tsx"
Cohesion: 0.10
Nodes (54): AliasInput(), availabilityChips, CatalogEnrollSearch(), conversionSummary(), countLabels, editableDecimal(), EnrollmentSheet(), get() (+46 more)

### Community 25 - "server/src/index.ts"
Cohesion: 0.10
Nodes (38): dynamic, GET(), dynamic, GET(), dynamic, GET(), POST(), Context (+30 more)

### Community 26 - "drawings-import-legacy.ts"
Cohesion: 0.10
Nodes (15): RFC-4180, legacyCreateSchema, fieldsSchema, legacyImportKey(), LegacyImportOutcome, LegacyImportRow, legacyImportRow(), parseCsv() (+7 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.06
Nodes (32): scripts, bootstrap, brand:generate, build, check:export, consumables:import, consumables:import-naming, consumables:import-r22 (+24 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.17
Nodes (5): operator, people, Person, png, suffix

### Community 29 - "platform.test.ts"
Cohesion: 0.11
Nodes (15): dynamic, POST(), dynamic, GET(), buildAuth(), getAuth(), publicOrigin(), cache (+7 more)

### Community 30 - "consumables.spec.ts"
Cohesion: 0.06
Nodes (16): authSchema, equipmentCodes, @playwright/test, admin, materials, post(), roleUsers, save() (+8 more)

### Community 31 - "environment"
Cohesion: 0.15
Nodes (18): command, depends_on, environment, image, networks, profiles, AUTH_DATABASE_URL, AUTH_MIGRATION_DATABASE_URL (+10 more)

### Community 32 - "UI Refresh Brief v2"
Cohesion: 0.09
Nodes (22): Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures, Portal operational hub, Reversible cart feedback, ShellSkeleton navigation fallback, 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter (+14 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "monitor.tsx"
Cohesion: 0.06
Nodes (67): activeAgeSummary(), BatchRecord, CancellationNotice(), BulkSelection(), BulkSelectionForm(), Props, CoordinateHistory(), TimelineItem (+59 more)

### Community 35 - "integration/drawings-workflow.test.ts"
Cohesion: 0.09
Nodes (30): BagFilter(), dynamic, dynamic, Page(), dynamic, Page(), dynamic, Page() (+22 more)

### Community 36 - "files.ts"
Cohesion: 0.16
Nodes (24): RFC-5987, Task 4: Simpan hasil konversi dan thumbnail, Task 5: Penyajian thumbnail dan cache gambar, Kondisi saat ini, Body, cleanupStagedFiles(), contentDisposition(), fileObjects() (+16 more)

### Community 37 - "package.json"
Cohesion: 0.10
Nodes (20): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+12 more)

### Community 38 - "AppError"
Cohesion: 0.16
Nodes (46): canSeeDrawing(), makerIds(), nextStatus(), AppError, approverCandidates(), attachImages(), attachmentFile(), bump() (+38 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "insights.ts"
Cohesion: 0.19
Nodes (23): dynamic, GET(), 1. Temuan dari screenshot dan source, 2. Tata letak baru, 4. Perubahan API (aditif), 6. Urutan pengerjaan (satu PR, commit bertahap), 7. Validasi, 8. Di luar cakupan (+15 more)

### Community 42 - "unit/drawings-files.test.ts"
Cohesion: 0.15
Nodes (22): fileNameFromHeader(), requireContentType(), assertStampable(), clampText(), formatStampTime(), invalid(), normalizeRotation(), parsePdfDocument() (+14 more)

### Community 43 - "canDraw"
Cohesion: 0.13
Nodes (34): dynamic, Page(), pages, canDraw(), canOpenDrawingsSection(), DrawingsAction, drawingsActions, DrawingsGrant (+26 more)

### Community 44 - "order-cart.tsx"
Cohesion: 0.05
Nodes (23): dynamic, Page(), titles, PrintButton(), formatInputQuantity(), LineCheck, PendingOrderConfirm, ConsumablesGrant (+15 more)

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
Cohesion: 0.14
Nodes (13): 1. Salin CSV Privat dari Workstation ke VPS & Verifikasi Checksum, 2. Masuk Sesi Ops, Backup Pra-Perubahan & Maintenance Window, 3. Dry-Run (Read-Only Check), 4. Apply Impor & Verifikasi Idempoten + Rekonsiliasi, 5. Buka Maintenance & Smoke Check, Format Header CSV (8 Kolom), Langkah Eksekusi di VPS (`/opt/tq-cmms`), Panduan Migrasi Data Catatan Manual R22 ke VPS Produksi (`tq-cmms.com`) (+5 more)

### Community 49 - "drawings"
Cohesion: 0.12
Nodes (19): condition, depends_on, depends_on, image, init, networks, restart, depends_on (+11 more)

### Community 50 - "Consumable Room v1.1 R22"
Cohesion: 0.10
Nodes (27): R22 Work Area Stock and Loans API, Audit baseline Plant Area System, Legacy Vinext Cloudflare D1 export, Consumable Room v1.1 R22, Fixed point atomic stock documents, Picklist K3 auto enrollment, Shared Pool Umum R22, Multi-Area Stock and Cross-Area Borrowing (+19 more)

### Community 51 - "auth-core/src/index.ts"
Cohesion: 0.11
Nodes (44): Context, dynamic, GET(), POST(), getAuthDb(), appDirectory(), auditEntry(), authAudit() (+36 more)

### Community 52 - "Overlay"
Cohesion: 0.11
Nodes (28): save(), wibInput(), wibToIso(), DateTimeField(), fitTextarea(), highlight(), TimeColumn(), project() (+20 more)

### Community 53 - "library.tsx"
Cohesion: 0.13
Nodes (19): DrawingTitle(), empty, filterKeys, Filters, first(), dynamic, Page(), LibraryParams (+11 more)

### Community 54 - "Compose Runtime Services"
Cohesion: 0.11
Nodes (18): image, init, networks, restart, name, networks, gateway, private (+10 more)

### Community 55 - "test-gateway-recovery.ts"
Cohesion: 0.24
Nodes (8): actor, compose, docker(), inspect(), names, run, sentinels, services

### Community 56 - "Consumables Core Dependencies"
Cohesion: 0.14
Nodes (17): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, zod@4.6.7, exports, ./import, ./r22-manual-import (+9 more)

### Community 57 - "audit-panel.tsx"
Cohesion: 0.16
Nodes (10): adminGet(), auditActionLabel(), AuditEvent, AuditScope, formatAuditDetails(), parseAdminJson(), roleLabelForApp(), AuditPanel() (+2 more)

### Community 58 - "select-e2e.ts"
Cohesion: 0.18
Nodes (14): Area, areaPaths, noBrowserImpact, selectE2e(), Selection, specAreas, changedSince(), decide() (+6 more)

### Community 59 - "Container Build Arguments"
Cohesion: 0.20
Nodes (16): APP, build, build, args, context, dockerfile, target, build (+8 more)

### Community 60 - "Auth Core Dependencies"
Cohesion: 0.16
Nodes (15): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, exports, ./schema, better-auth (+7 more)

### Community 61 - "Shared TypeScript Configuration"
Cohesion: 0.12
Nodes (15): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+7 more)

### Community 62 - "admin-console.tsx"
Cohesion: 0.11
Nodes (18): AdminConsole(), STATUS_CHIPS, AdminTab, computeAdminKpis(), filterUsers(), ManagedApplication, ManagedUser, RELEASED_APP_IDS (+10 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.13
Nodes (15): condition, condition, bag-filter, consumables, drawings, portal, condition, depends_on (+7 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.26
Nodes (16): Panduan pembatalan record Bag Filter, Setup development MacBook, Migrasi database lokal ke VPS, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, Handover OpenClaw database, Database migration checkpoints M0 M8, Deployment checkpoints C0 C12 (+8 more)

### Community 65 - "3. Spesifikasi per widget"
Cohesion: 0.15
Nodes (13): 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail, 3.2 Banner "Belum tercatat", 3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan"), 3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi"), 3.5 Indeks Kesehatan Bag (menggantikan gauge "Posisi terpasang") (+5 more)

### Community 66 - "stock-summary.tsx"
Cohesion: 0.12
Nodes (18): 3. Portal: hub yang tenang tapi berisi, dan siap untuk aplikasi baru, Kondisi sekarang, Kontrak ringkasan aplikasi (inti skalabilitas), Kriteria selesai (Portal), Prinsip desain, Tata letak target, QuarterlyChart(), movementLabels (+10 more)

### Community 67 - "UserDetailSheet"
Cohesion: 0.23
Nodes (12): adminPost(), appDisplayName(), formatAuditTarget(), UserDetailSheet(), confirmDiscardIfDirty(), handleClose(), handleInspectAudit(), handleNavigate() (+4 more)

### Community 68 - "drawings-ops"
Cohesion: 0.14
Nodes (14): depends_on, mysql, depends_on, image, networks, profiles, volumes, command (+6 more)

### Community 69 - "Drawing Database v1 — PRD dan prompt implementasi"
Cohesion: 0.05
Nodes (42): cancelled(), 10. Operasional, 11. Kriteria penerimaan, 12. Perbedaan terhadap referensi DrafTerra, 13. Saran lanjutan (belum masuk lingkup), 14. Hal yang masih perlu keputusan, 15.1 Peran dan tujuan, 15.3 Aturan kerja (+34 more)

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
Cohesion: 0.27
Nodes (13): environment, environment, DRAWINGS_DATABASE_URL, DRAWINGS_MAX_PDF_MB, DRAWINGS_PDF_COMPRESSION, DRAWINGS_S3_ACCESS_KEY_ID, DRAWINGS_S3_BUCKET, DRAWINGS_S3_ENDPOINT (+5 more)

### Community 74 - "MySQL Credential Configuration"
Cohesion: 0.15
Nodes (13): AUTH_DB_PASSWORD, BAG_DB_PASSWORD, CONSUMABLES_DB_PASSWORD, DRAWINGS_DB_PASSWORD, MYSQL_ROOT_HOST, MYSQL_ROOT_PASSWORD, command, environment (+5 more)

### Community 75 - "ref_node_fs"
Cohesion: 0.08
Nodes (14): verifier, args, [full, compact], outputs, revision, root, sources, extra (+6 more)

### Community 76 - "contracts/src/index.ts"
Cohesion: 0.06
Nodes (40): canonicalReplacement(), applicationStatusAdminEmails, bagAgeIntervalDays, BagAgeLoad, BagGrant, bagRoles, bagWarningDays, cancellationSchema (+32 more)

### Community 77 - "PRD Plant Area System v2"
Cohesion: 0.15
Nodes (13): Kontrak API v2, Idempotent Bag Filter batches, R22 document API, Session identity and exact origin, Whole batch cancellation, HAC SAC and mandatory Cost Center, R22 single shared stock, R22 single room preflight (+5 more)

### Community 78 - "Container Health Checks"
Cohesion: 0.53
Nodes (12): healthcheck, healthcheck, healthcheck, healthcheck, interval, retries, start_period, test (+4 more)

### Community 79 - "environment"
Cohesion: 0.33
Nodes (13): environment, environment, environment, APP_STATUS_ADMIN_EMAILS, AUTH_INTERNAL_URL, AUTH_SECRET, NGINX_ENVSUBST_FILTER, NODE_ENV (+5 more)

### Community 80 - "r22-manual-import.ts"
Cohesion: 0.08
Nodes (37): dynamic, GET(), CsvRow, parseCsvTable(), cache, create(), getConsumablesDb(), importCatalog() (+29 more)

### Community 81 - "Prompt: Portal setara gold standard Bag Filter"
Cohesion: 0.17
Nodes (12): 1. Tujuan, 2. Batasan, 3. Hasil audit: Portal dibanding gold standard, 4. Rancangan target (≥1536 px), 5. Langkah implementasi, 6. Kriteria penerimaan, 7. Laporan, 8. Keputusan yang diambil dalam brief ini (dapat dibatalkan pengguna) (+4 more)

### Community 82 - "Server Package Dependencies"
Cohesion: 0.22
Nodes (10): dependencies, next@16.4.6, @plant/contracts@workspace:*, exports, next, @plant/contracts, name, private (+2 more)

### Community 83 - "Auth TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 84 - "Bag TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 85 - "create-user-sheet.tsx"
Cohesion: 0.24
Nodes (5): buildCredentialCopyText(), generateTemporaryPassword(), randomIndex(), CreatedAccount, CreateUserSheet()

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
Nodes (25): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/auth-core@workspace:*, @plant/bag-core@workspace:*, @plant/consumables-core@workspace:*, @plant/contracts@workspace:* (+17 more)

### Community 91 - "images.ts"
Cohesion: 0.10
Nodes (23): Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 3: Pemrosesan gambar dengan sharp, Task 7: Anggaran container, build image, dokumentasi, Pengujian, createImageSlots(), defaultSlots (+15 more)

### Community 92 - "0000_amazing_impossible_man.sql"
Cohesion: 0.27
Nodes (11): account_user_idx, `accounts`, `app_grants`, `applications`, `auth_audit`, auth_audit_time_idx, `login_attempts`, session_user_idx (+3 more)

### Community 93 - "summary.tsx"
Cohesion: 0.11
Nodes (8): dynamic, Page(), dynamic, Page(), DrawingQuickAction, DrawingsSummary(), n(), series

### Community 94 - "Panduan agen untuk Plant Area System v2"
Cohesion: 0.22
Nodes (9): Agen di VPS produksi, Artefak Graphify bersama, Cakupan graph proyek, Dokumentasi library dan platform, Konteks proyek, Memakai Graphify pada sesi baru, Panduan agen untuk Plant Area System v2, Steps (+1 more)

### Community 95 - "Database Migration Containers"
Cohesion: 0.22
Nodes (9): entrypoint, environment, image, networks, restart, volumes, MYSQL_HOST, MYSQL_PWD (+1 more)

### Community 96 - "portal-app-card.tsx"
Cohesion: 0.15
Nodes (19): dynamic, Portal(), wibDateFormatter, Commit 2: `feat(portal): rebuild hub on the Bag Filter dashboard system`, AppId, formatRelativeWib(), PortalIconName, AnimatedNumber() (+11 more)

### Community 97 - "Domain Contract Dependencies"
Cohesion: 0.25
Nodes (8): dependencies, zod@4.6.7, exports, zod, name, private, type, version

### Community 98 - "Workspace"
Cohesion: 0.21
Nodes (15): ChangePassword(), dynamic, LoginForm(), PasswordForm(), dynamic, Login(), dynamic, Profile() (+7 more)

### Community 99 - "services"
Cohesion: 0.25
Nodes (7): networks, networks, networks, egress, services, drawings, drawings-ops

### Community 100 - "UI refresh v2 Plant Area System"
Cohesion: 0.31
Nodes (9): BrandLogo artwork pipeline, Identitas TQ-CMMS, Application context sidebar navigation, Perbaikan sidebar dan dashboard Consumables, Proportional count chart and compact Portal, Separate transaction chart semantics, UI refresh v2 Plant Area System, Reversible overlays and momentum gestures (+1 more)

### Community 101 - "0000_opposite_betty_ross.sql"
Cohesion: 0.44
Nodes (8): `bag_audit`, bag_audit_equipment_time_idx, batch_equipment_time_idx, `coordinates`, `equipment`, installation_position_time_idx, `installations`, `replacement_batches`

### Community 102 - "SKILL.md"
Cohesion: 0.12
Nodes (14): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`, Gejala umum, Insiden (+6 more)

### Community 103 - "Health check, housekeeping, sertifikat"
Cohesion: 0.14
Nodes (14): Disk penuh / housekeeping, Health check, Health check, housekeeping, sertifikat, Rutin lain yang layak dicek, Sertifikat, 1. Persiapan (tanpa downtime), 2. Jendela rilis, 3. Smoke test setelah rilis (+6 more)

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

### Community 109 - "audit/page.tsx"
Cohesion: 0.38
Nodes (4): AuditList(), Event, Audit(), dynamic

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

### Community 135 - "quarterly-chart.tsx"
Cohesion: 0.38
Nodes (4): countScale(), ChartQuarter, ChartSeries, ranges

### Community 141 - "ref_node_path"
Cohesion: 0.13
Nodes (11): config, config, config, config, config, app, marker, require (+3 more)

### Community 163 - "Setup awal Antigravity CLI di VPS"
Cohesion: 0.40
Nodes (5): 1. Agy dan workspace, 2. Izin, 3. Timer health read-only, 4. Catat di HANDOVER-RESULT, Setup awal Antigravity CLI di VPS

## Ambiguous Edges - Review These
- `compose()` → `project()`  [AMBIGUOUS]
  scripts/dev.ts · relation: indirect_call
- `setup()` → `project()`  [AMBIGUOUS]
  scripts/dev.ts · relation: indirect_call
- `project()` → `verifyIsolatedRuntime()`  [AMBIGUOUS]
  scripts/smoke-dev.ts · relation: indirect_call

## Knowledge Gaps
- **45 isolated node(s):** `RFC-4180`, `RFC-5987`, `../../tsconfig.json`, `../../tsconfig.json`, `../../tsconfig.json` (+40 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1030 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **47 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `bag-core/src/index.ts`, `consumables/app/api/[...path]/route.ts`, `documents.ts`, `drawings-core/src/drawings.ts`, `consumables-core/src/index.ts`, `drawings-workflow.ts`, `integration/consumables.test.ts`, `drawings-core/src/support.ts`, `drawings-core/src/index.ts`, `requests.ts`, `integration/drawings-files.test.ts`, `FsStorage`, `server/src/index.ts`, `drawings-import-legacy.ts`, `platform.test.ts`, `integration/drawings-workflow.test.ts`, `files.ts`, `insights.ts`, `unit/drawings-files.test.ts`, `canDraw`, `order-cart.tsx`, `auth-core/src/index.ts`, `library.tsx`, `contracts/src/index.ts`, `r22-manual-import.ts`, `images.ts`, `Panduan agen untuk Plant Area System v2`, `Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?`?**
  _High betweenness centrality (0.096) - this node is a cross-community bridge._
- **Are the 3 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 3 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-4180`, `RFC-5987`, `../../tsconfig.json` to the rest of the system?**
  _45 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Button` be split into smaller, more focused modules?**
  _Cohesion score 0.07140758154569497 - nodes in this community are weakly interconnected._
- **Why does `Identity` connect `contracts/src/index.ts` to `Icon`, `bag-core/src/index.ts`, `index.tsx`, `consumables/app/api/[...path]/route.ts`, `documents.ts`, `drawings-core/src/drawings.ts`, `consumables-core/src/index.ts`, `integration/consumables.test.ts`, `drawings-core/src/support.ts`, `drawings-core/src/index.ts`, `requests.ts`, `integration/drawings-files.test.ts`, `bag-bulk-selection.spec.ts`, `order-cart.tsx`, `server/src/index.ts`, `drawings-import-legacy.ts`, `drawings.spec.ts`, `platform.test.ts`, `consumables.spec.ts`, `integration/drawings-workflow.test.ts`, `files.ts`, `AppError`, `insights.ts`, `unit/drawings-files.test.ts`, `canDraw`, `order-cart.tsx`, `auth-core/src/index.ts`, `Overlay`, `test-gateway-recovery.ts`, `stock-summary.tsx`, `portal-app-card.tsx`, `Workspace`?**
  _High betweenness centrality (0.037) - this node is a cross-community bridge._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `compose()` and `project()`?**
  _Edge tagged AMBIGUOUS (relation: indirect_call) - confidence is low._
- **What is the exact relationship between `setup()` and `project()`?**
  _Edge tagged AMBIGUOUS (relation: indirect_call) - confidence is low._