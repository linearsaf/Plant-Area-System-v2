# Graph Report - plant-area-system  (2026-12-01)

## Corpus Check
- 386 files · ~303,728 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 37 file(s) not represented in the graph (top: (none) 12, .css 12, .conf 4)

## Summary
- 2629 nodes · 7662 edges · 143 communities (105 shown, 38 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 185 edges (avg confidence: 0.92)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `b03e3f69`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- requests-ui.tsx
- Icon
- bag-core/src/index.ts
- index.tsx
- consumables/app/api/[...path]/route.ts
- documents.ts
- ref_node_crypto
- canDraw
- Desain: kompresi gambar Drawing Database ke WebP
- consumables-core/src/index.ts
- drawings-workflow.ts
- Application Theme Layouts
- integration/consumables.test.ts
- dev.ts
- database-snapshot.ts
- index.tsx
- integration/drawings-workflow.test.ts
- drawings-requests.ts
- drawings-core/src/index.ts
- drawings-core/src/support.ts
- test-operations.ts
- pdf-viewer-core.tsx
- bag-bulk-selection.spec.ts
- unit/drawings-files.test.ts
- manage-workspace.tsx
- server/src/index.ts
- drawings-import-legacy.ts
- Repository Automation Scripts
- drawings.spec.ts
- auth-core/src/index.ts
- Identity
- environment
- Cross Application UI Design
- Continuous Integration Validation
- monitor.tsx
- drawings-model.ts
- positionKey
- package.json
- AppError
- Bag Application Dependencies
- Consumables Application Dependencies
- insights.ts
- BagMonitor
- contracts/src/drawings.ts
- tokens.css
- Portal Application Dependencies
- drawings-core/package.json
- Auth Application Dependencies
- Langkah Eksekusi di VPS (`/opt/tq-cmms`)
- drawings
- Consumable Room v1.1 R22
- getAuthDb
- drawings/app/api/[...path]/route.ts
- contracts.test.ts
- Compose Runtime Services
- test-gateway-recovery.ts
- Consumables Core Dependencies
- smoke-dev.ts
- select-e2e.ts
- Container Build Arguments
- Auth Core Dependencies
- Shared TypeScript Configuration
- Button
- Nginx Service Routing
- Plant Area System v2
- 3. Spesifikasi per widget
- Backup, offsite, restore
- drawings-model.test.ts
- drawings-ops
- Drawing Database v1 — PRD dan prompt implementasi
- Bag Core Dependencies
- Shared UI Dependencies
- bag-map.spec.ts
- environment
- MySQL Credential Configuration
- generate-brand.mjs
- contracts/src/index.ts
- UI refresh v2 Plant Area System
- Container Health Checks
- r22-manual-import.ts
- consumables.spec.ts
- Server Package Dependencies
- Auth TypeScript Configuration
- Bag TypeScript Configuration
- Consumables TypeScript Configuration
- compressImage
- drawings/tsconfig.json
- Portal TypeScript Configuration
- package.json
- ref_node_assert
- Panduan agen untuk Plant Area System v2
- Database Migration Containers
- Domain Contract Dependencies
- services
- color.test.ts
- brand.tsx
- SKILL.md
- Health check, housekeeping, sertifikat
- health-check.sh
- Operasional produksi tq-cmms
- drizzle-kit
- Migrasi database dan impor data
- auth
- Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?
- Workspace Build Permissions
- Source Formatting Configuration
- health-report.sh
- Consumables Liveness Endpoint
- drawings/app/health/live/route.ts
- Portal Readiness Endpoint
- health-record.sh
- ref_next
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

## God Nodes (most connected - your core abstractions)
1. `AppError` - 205 edges
2. `canDraw()` - 74 edges
3. `Button()` - 69 edges
4. `Identity` - 65 edges
5. `Icon()` - 62 edges
6. `Overlay()` - 53 edges
7. `BagMonitor()` - 51 edges
8. `Input()` - 46 edges
9. `decimalUnits()` - 43 edges
10. `db()` - 43 edges

## Surprising Connections (you probably didn't know these)
- `1. Browser: kompresi sebelum upload` --references--> `ImageUpload()`  [INFERRED]
  docs/superpowers/specs/2026-11-21-drawings-image-compression-design.md → apps/drawings/app/image-upload.tsx
- `3.11 Format angka` --references--> `portalSummary()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/bag-core/src/insights.ts
- `8.1 Bagian baru dan yang berubah` --references--> `DrawingsGrant`  [INFERRED]
  docs/DRAWING-DATABASE-PRD.md → packages/contracts/src/drawings.ts
- `3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi")` --references--> `displayCompartment()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts
- `3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan")` --references--> `hasWorkOrder()`  [INFERRED]
  docs/design/BAG-FILTER-DASHBOARD-POLISH.md → packages/contracts/src/index.ts

## Import Cycles
- 2-file cycle: `packages/contracts/src/drawings-requests.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts`
- 2-file cycle: `packages/contracts/src/consumables.ts -> packages/contracts/src/index.ts -> packages/contracts/src/consumables.ts`
- 2-file cycle: `packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts`
- 2-file cycle: `packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings.ts`
- 2-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`
- 3-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-model.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-requests.ts -> packages/contracts/src/drawings-model.ts`
- 4-file cycle: `packages/contracts/src/drawings-model.ts -> packages/contracts/src/drawings.ts -> packages/contracts/src/index.ts -> packages/contracts/src/drawings-workflow.ts -> packages/contracts/src/drawings-model.ts`

## Hyperedges (group relationships)
- **Cross-application UI modernization** — docs_design_ui_audit_portal_consumables_operational_hub, docs_design_ui_audit_portal_consumables_reversible_overlays, docs_design_ui_audit_portal_consumables_accessible_design_tokens, docs_design_ui_audit_portal_consumables_shell_skeleton, docs_design_ui_audit_portal_consumables_stock_query_feedback, docs_design_ui_audit_portal_consumables_reversible_cart [EXTRACTED 1.00]

## Communities (143 total, 38 thin omitted)

### Community 0 - "requests-ui.tsx"
Cohesion: 0.08
Nodes (54): actionLabels, Item, Page, ClampText(), ApiError, formatWib(), getJson(), newKey() (+46 more)

### Community 1 - "Icon"
Cohesion: 0.08
Nodes (50): descriptions, dynamic, Page(), titles, StockHistory(), open(), get(), StockWorkspace() (+42 more)

### Community 2 - "bag-core/src/index.ts"
Cohesion: 0.09
Nodes (45): dynamic, EquipmentPage(), dynamic, GET(), CancellationColumns, cancellationMetadata(), cancelReplacement(), errorCode() (+37 more)

### Community 3 - "index.tsx"
Cohesion: 0.06
Nodes (57): ChangePassword(), dynamic, LoginForm(), PasswordForm(), dynamic, Login(), Loading(), Loading() (+49 more)

### Community 4 - "consumables/app/api/[...path]/route.ts"
Cohesion: 0.20
Nodes (29): Context, dynamic, GET(), json(), PATCH, POST, documentDetail(), hecSuggestions() (+21 more)

### Community 5 - "documents.ts"
Cohesion: 0.13
Nodes (17): createDocument(), replay(), date, dateConditions(), docCols, DocumentConflict, header, hec (+9 more)

### Community 6 - "ref_node_crypto"
Cohesion: 0.12
Nodes (18): closeBagDb(), canonicalReplacement(), seedEquipment(), drawingsRoles, equipmentPositions(), validateInstallationDate(), provision(), provisionConsumables() (+10 more)

### Community 7 - "canDraw"
Cohesion: 0.11
Nodes (59): GET(), dynamic, Page(), dynamic, Page(), canDraw(), drawingsPermission(), drawingsRole() (+51 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.12
Nodes (16): 1. Browser: kompresi sebelum upload, 3. Skema, 4. Penyajian dan cache, 5. Batas jumlah gambar, 6. Infra, 7. Dokumentasi, Anti-goal (gagal walau secara teknis jalan), Desain (+8 more)

### Community 9 - "consumables-core/src/index.ts"
Cohesion: 0.14
Nodes (20): common, inventoryInput, materialInput, MoveKind, schemas, amount, Executor, invCols (+12 more)

### Community 10 - "drawings-workflow.ts"
Cohesion: 0.10
Nodes (21): RevisionStatus, revisionStatuses, ApprovalActionView, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles, attachments (+13 more)

### Community 11 - "Application Theme Layouts"
Cohesion: 0.13
Nodes (18): inter, Layout(), metadata, inter, Layout(), metadata, inter, Layout() (+10 more)

### Community 12 - "integration/consumables.test.ts"
Cohesion: 0.17
Nodes (18): mutate(), consumablesSchema, postMovement(), replay(), saveInventory(), saveMaterial(), code(), entry() (+10 more)

### Community 13 - "dev.ts"
Cohesion: 0.24
Nodes (17): apps, compose(), cores, databases, databaseUrls(), docker(), execute(), exists() (+9 more)

### Community 14 - "database-snapshot.ts"
Cohesion: 0.21
Nodes (11): args, capture(), compare(), databases, ephemeral, identifier(), migrationsHash(), walk() (+3 more)

### Community 15 - "index.tsx"
Cohesion: 0.06
Nodes (46): dynamic, Page(), dynamic, Page(), DrawingsSummary(), n(), series, Commit 2: `feat(portal): rebuild hub on the Bag Filter dashboard system` (+38 more)

### Community 16 - "integration/drawings-workflow.test.ts"
Cohesion: 0.12
Nodes (21): dynamic, Page(), dynamic, Page(), editableRevisionStatuses, drawingDetail(), inactiveAssignee(), maxPdfBytes() (+13 more)

### Community 17 - "drawings-requests.ts"
Cohesion: 0.10
Nodes (19): IMAGE_MAX_PER_ITEM, drafterDecisionSchema, DrawingsDashboard, hac, id, notificationReadSchema, requestCancelSchema, requestCreateSchema (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.04
Nodes (102): dynamic, GET(), RFC-5987, Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 3: Pemrosesan gambar dengan sharp, Task 4: Simpan hasil konversi dan thumbnail (+94 more)

### Community 19 - "drawings-core/src/support.ts"
Cohesion: 0.09
Nodes (27): NotificationItem, createMaster(), labels, MasterKind, requireAdmin(), tables, updateMaster(), NotificationInput (+19 more)

### Community 20 - "test-operations.ts"
Cohesion: 0.15
Nodes (5): args, compose, docker(), persistedSql, run

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.06
Nodes (37): clampScale(), describe(), Failure, LockableOrientation, orientation(), PdfViewerCore(), PdfViewerProps, presets (+29 more)

### Community 22 - "bag-bulk-selection.spec.ts"
Cohesion: 0.43
Nodes (5): addFull(), area(), choose(), openBulk(), users

### Community 23 - "unit/drawings-files.test.ts"
Cohesion: 0.09
Nodes (24): assertStampable(), clampText(), formatStampTime(), invalid(), normalizeRotation(), parsePdfDocument(), queue, STAMP_GAP (+16 more)

### Community 24 - "manage-workspace.tsx"
Cohesion: 0.08
Nodes (84): AddToOrder(), AliasInput(), availabilityChips, CatalogEnrollSearch(), conversionSummary(), countLabels, editableDecimal(), EnrollmentSheet() (+76 more)

### Community 25 - "server/src/index.ts"
Cohesion: 0.06
Nodes (49): dynamic, POST(), dynamic, GET(), dynamic, GET(), dynamic, GET() (+41 more)

### Community 26 - "drawings-import-legacy.ts"
Cohesion: 0.09
Nodes (23): RFC-4180, cleanOtherHacs(), legacyCreateSchema, attachWorkingFile(), conflictNumber(), createDrawing(), createLegacyDrawing(), replaceOtherHacs() (+15 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.06
Nodes (32): scripts, bootstrap, brand:generate, build, check:export, consumables:import, consumables:import-naming, consumables:import-r22 (+24 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.14
Nodes (8): 5. Data dan aturan bisnis, json(), operator, people, Person, png, suffix, version()

### Community 29 - "auth-core/src/index.ts"
Cohesion: 0.11
Nodes (26): dynamic, GET(), buildAuth(), getAuth(), publicOrigin(), cache, closeAuthDb(), createDatabase() (+18 more)

### Community 30 - "Identity"
Cohesion: 0.07
Nodes (10): authSchema, Identity, @playwright/test, users, actor, temporary, types, year (+2 more)

### Community 31 - "environment"
Cohesion: 0.11
Nodes (30): environment, environment, command, depends_on, environment, image, networks, profiles (+22 more)

### Community 32 - "Cross Application UI Design"
Cohesion: 0.09
Nodes (22): Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures, Portal operational hub, Reversible cart feedback, ShellSkeleton navigation fallback, 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter (+14 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "monitor.tsx"
Cohesion: 0.17
Nodes (20): BatchCancellationDialog(), BatchRecord, CancellationNotice(), CoordinateHistory(), TimelineItem, HistoryActions, HistoryItem, Batch (+12 more)

### Community 35 - "drawings-model.ts"
Cohesion: 0.08
Nodes (24): DrawingAccessFacts, DrawingCreateInput, DrawingListItem, drawingMetadataFields, DrawingPage, DrawingUpdateInput, hac, id (+16 more)

### Community 36 - "positionKey"
Cohesion: 0.23
Nodes (19): BulkSelection(), BulkSelectionForm(), Props, areaPositions(), BagArea, Compartment, compartmentChoices(), compartmentOptions() (+11 more)

### Community 37 - "package.json"
Cohesion: 0.10
Nodes (20): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+12 more)

### Community 38 - "AppError"
Cohesion: 0.14
Nodes (52): canSeeDrawing(), makerIds(), nextStatus(), AppError, approverCandidates(), attachImages(), attachmentFile(), bump() (+44 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "insights.ts"
Cohesion: 0.19
Nodes (23): Context, dynamic, GET(), json(), 1. Temuan dari screenshot dan source, 2. Tata letak baru, 4. Perubahan API (aditif), 6. Urutan pengerjaan (satu PR, commit bertahap) (+15 more)

### Community 42 - "BagMonitor"
Cohesion: 0.14
Nodes (23): BagMonitor(), addPositions(), cellKey(), dismiss(), focus(), hover(), keyboard(), leaveHover() (+15 more)

### Community 43 - "contracts/src/drawings.ts"
Cohesion: 0.15
Nodes (14): DrawingsAction, drawingsActions, DrawingsGrant, DrawingsNavItem, drawingsPermissions, DrawingsPermissionValue, DrawingsRole, drawingsRoleDescriptions (+6 more)

### Community 44 - "tokens.css"
Cohesion: 0.20
Nodes (18): SIL Open Font License 1.1, Inter v4.1 Self-Hosted Font Asset, Bag age color scale, Brand color aliases, Design system cascade layers, Chart hatch patterns, Theme aware chart series, Component radius tokens (+10 more)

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
Cohesion: 0.11
Nodes (20): condition, depends_on, depends_on, image, init, networks, restart, depends_on (+12 more)

### Community 50 - "Consumable Room v1.1 R22"
Cohesion: 0.10
Nodes (24): Idempotent Bag Filter batches, R22 document API, R22 Work Area Stock and Loans API, Audit baseline Plant Area System, Legacy Vinext Cloudflare D1 export, Whole batch cancellation, Consumable Room v1.1 R22, Fixed point atomic stock documents (+16 more)

### Community 51 - "getAuthDb"
Cohesion: 0.14
Nodes (29): Context, dynamic, GET(), POST(), 8.1 Bagian baru dan yang berubah, getAuthDb(), auditEntry(), authAudit() (+21 more)

### Community 52 - "drawings/app/api/[...path]/route.ts"
Cohesion: 0.18
Nodes (18): Context, directory(), dynamic, imageVariant(), json(), mutate(), PATCH, peopleOrNull() (+10 more)

### Community 53 - "contracts.test.ts"
Cohesion: 0.19
Nodes (13): activeAgeSummary(), cellAgeBucket(), OverviewActions, OverviewCompartment, ageHours(), bagColor(), displayCompartment(), replacementSchema (+5 more)

### Community 54 - "Compose Runtime Services"
Cohesion: 0.11
Nodes (18): image, init, networks, restart, name, networks, gateway, private (+10 more)

### Community 55 - "test-gateway-recovery.ts"
Cohesion: 0.24
Nodes (8): actor, compose, docker(), inspect(), names, run, sentinels, services

### Community 56 - "Consumables Core Dependencies"
Cohesion: 0.14
Nodes (17): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, zod@4.6.7, exports, ./import, ./r22-manual-import (+9 more)

### Community 57 - "smoke-dev.ts"
Cohesion: 0.39
Nodes (6): docker(), exists(), parseEnv(), root, run, verifyIsolatedRuntime()

### Community 58 - "select-e2e.ts"
Cohesion: 0.19
Nodes (13): Area, areaPaths, noBrowserImpact, selectE2e(), Selection, specAreas, changedSince(), decide() (+5 more)

### Community 59 - "Container Build Arguments"
Cohesion: 0.20
Nodes (16): APP, build, build, args, context, dockerfile, target, build (+8 more)

### Community 60 - "Auth Core Dependencies"
Cohesion: 0.16
Nodes (15): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, exports, ./schema, better-auth (+7 more)

### Community 61 - "Shared TypeScript Configuration"
Cohesion: 0.12
Nodes (15): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+7 more)

### Community 62 - "Button"
Cohesion: 0.15
Nodes (17): dynamic, Page(), titles, PrintButton(), Application, Applications(), Admin(), dynamic (+9 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.13
Nodes (15): condition, condition, bag-filter, consumables, drawings, portal, condition, depends_on (+7 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.16
Nodes (27): Panduan pembatalan record Bag Filter, Setup development MacBook, Native Mac development setup, Migrasi database lokal ke VPS, Portable schema and data fingerprint, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, CI verified full SHA release (+19 more)

### Community 65 - "3. Spesifikasi per widget"
Cohesion: 0.18
Nodes (11): 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail, 3.2 Banner "Belum tercatat", 3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan"), 3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi"), 3.5 Indeks Kesehatan Bag (menggantikan gauge "Posisi terpasang") (+3 more)

### Community 66 - "Backup, offsite, restore"
Cohesion: 0.33
Nodes (6): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`

### Community 67 - "drawings-model.test.ts"
Cohesion: 0.28
Nodes (7): submit(), drawingCreateSchema, drawingUpdateSchema, MAX_OTHER_HACS, normalizeHac(), revisionStatusTone(), splitHacs()

### Community 68 - "drawings-ops"
Cohesion: 0.14
Nodes (14): depends_on, mysql, depends_on, image, networks, profiles, volumes, command (+6 more)

### Community 69 - "Drawing Database v1 — PRD dan prompt implementasi"
Cohesion: 0.06
Nodes (37): cancelled(), 10. Operasional, 11. Kriteria penerimaan, 12. Perbedaan terhadap referensi DrafTerra, 13. Saran lanjutan (belum masuk lingkup), 14. Hal yang masih perlu keputusan, 15.1 Peran dan tujuan, 15.3 Aturan kerja (+29 more)

### Community 70 - "Bag Core Dependencies"
Cohesion: 0.18
Nodes (13): dependencies, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, exports, ./schema, drizzle-orm, mysql2 (+5 more)

### Community 71 - "Shared UI Dependencies"
Cohesion: 0.18
Nodes (13): dependencies, @plant/contracts@workspace:*, react@19.3.1, react-dom@19.3.1, exports, ./styles.css, @plant/contracts, react (+5 more)

### Community 73 - "environment"
Cohesion: 0.27
Nodes (13): environment, environment, DRAWINGS_DATABASE_URL, DRAWINGS_MAX_PDF_MB, DRAWINGS_PDF_COMPRESSION, DRAWINGS_S3_ACCESS_KEY_ID, DRAWINGS_S3_BUCKET, DRAWINGS_S3_ENDPOINT (+5 more)

### Community 74 - "MySQL Credential Configuration"
Cohesion: 0.15
Nodes (13): AUTH_DB_PASSWORD, BAG_DB_PASSWORD, CONSUMABLES_DB_PASSWORD, DRAWINGS_DB_PASSWORD, MYSQL_ROOT_HOST, MYSQL_ROOT_PASSWORD, command, environment (+5 more)

### Community 75 - "generate-brand.mjs"
Cohesion: 0.25
Nodes (5): [full, compact], outputs, revision, root, sources

### Community 76 - "contracts/src/index.ts"
Cohesion: 0.07
Nodes (44): 3.6 Beban umur kritis per equipment (menggantikan "Per equipment"), 3.7 Spotlight "Prioritas tertinggi", bagAgeIntervalDays, BagAgeLoad, BagGrant, BagPriority, BagRole, bagRoles (+36 more)

### Community 77 - "UI refresh v2 Plant Area System"
Cohesion: 0.17
Nodes (14): BrandLogo artwork pipeline, Identitas TQ-CMMS, Kontrak API v2, Session identity and exact origin, Application context sidebar navigation, Perbaikan sidebar dan dashboard Consumables, Proportional count chart and compact Portal, Active installation age and yearly replacements (+6 more)

### Community 78 - "Container Health Checks"
Cohesion: 0.53
Nodes (12): healthcheck, healthcheck, healthcheck, healthcheck, interval, retries, start_period, test (+4 more)

### Community 80 - "r22-manual-import.ts"
Cohesion: 0.08
Nodes (36): dynamic, GET(), CsvRow, parseCsvTable(), cache, closeConsumablesDb(), create(), getConsumablesDb() (+28 more)

### Community 81 - "consumables.spec.ts"
Cohesion: 0.29
Nodes (6): admin, materials, post(), roleUsers, save(), suffix

### Community 82 - "Server Package Dependencies"
Cohesion: 0.22
Nodes (10): dependencies, next@16.4.6, @plant/contracts@workspace:*, exports, next, @plant/contracts, name, private (+2 more)

### Community 83 - "Auth TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 84 - "Bag TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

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

### Community 91 - "ref_node_assert"
Cohesion: 0.16
Nodes (5): R22_ROOM_ID, verifier, preflightSingleRoom(), extra, specs

### Community 94 - "Panduan agen untuk Plant Area System v2"
Cohesion: 0.22
Nodes (9): Agen di VPS produksi, Artefak Graphify bersama, Cakupan graph proyek, Dokumentasi library dan platform, Konteks proyek, Memakai Graphify pada sesi baru, Panduan agen untuk Plant Area System v2, Steps (+1 more)

### Community 95 - "Database Migration Containers"
Cohesion: 0.22
Nodes (9): entrypoint, environment, image, networks, restart, volumes, MYSQL_HOST, MYSQL_PWD (+1 more)

### Community 97 - "Domain Contract Dependencies"
Cohesion: 0.25
Nodes (8): dependencies, zod@4.6.7, exports, zod, name, private, type, version

### Community 99 - "services"
Cohesion: 0.25
Nodes (7): networks, networks, networks, egress, services, drawings, drawings-ops

### Community 100 - "color.test.ts"
Cohesion: 0.53
Nodes (4): ageStops, bagAgeScaleDays, dataTextTone(), relativeLuminance()

### Community 101 - "brand.tsx"
Cohesion: 0.70
Nodes (3): brandRevision, compactArtwork, fullArtwork

### Community 102 - "SKILL.md"
Cohesion: 0.13
Nodes (13): Gejala umum, Insiden, Migrasi gagal, Perubahan tak dikenal di server, Urutan pertama, 1. Agy dan workspace, 2. Izin, 3. Timer health read-only (+5 more)

### Community 103 - "Health check, housekeeping, sertifikat"
Cohesion: 0.15
Nodes (13): Disk penuh / housekeeping, Health check, Health check, housekeeping, sertifikat, Rutin lain yang layak dicek, Sertifikat, 1. Persiapan (tanpa downtime), 2. Jendela rilis, 3. Smoke test setelah rilis (+5 more)

### Community 104 - "health-check.sh"
Cohesion: 0.38
Nodes (4): dc.sh script, env_key(), probe(), health-check.sh script

### Community 105 - "Operasional produksi tq-cmms"
Cohesion: 0.29
Nodes (7): Batas keras, Gerbang otorisasi, Identitas produksi, Laporan, Mulai setiap sesi, Operasional produksi tq-cmms, Router tugas

### Community 113 - "Migrasi database dan impor data"
Cohesion: 0.33
Nodes (6): Bukti untuk laporan, Drawing Database: rekonsiliasi, storage, impor legacy, Impor master Consumables (instalasi tanpa restore saja), Impor saldo awal catatan manual R22, Migrasi database dan impor data, Migrasi schema/data

### Community 116 - "auth"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, auth

### Community 119 - "Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?, Source Nodes

### Community 120 - "Workspace Build Permissions"
Cohesion: 0.40
Nodes (4): allowBuilds, esbuild, sharp, packages

### Community 121 - "Source Formatting Configuration"
Cohesion: 0.40
Nodes (4): endOfLine, printWidth, singleQuote, trailingComma

### Community 141 - "ref_next"
Cohesion: 0.13
Nodes (11): config, config, config, config, config, app, marker, require (+3 more)

## Knowledge Gaps
- **45 isolated node(s):** `../../tsconfig.json`, `../../tsconfig.json`, `../../tsconfig.json`, `../../tsconfig.json`, `../../tsconfig.json` (+40 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 952 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **38 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `Icon`, `bag-core/src/index.ts`, `consumables/app/api/[...path]/route.ts`, `documents.ts`, `ref_node_crypto`, `canDraw`, `consumables-core/src/index.ts`, `drawings-workflow.ts`, `integration/consumables.test.ts`, `integration/drawings-workflow.test.ts`, `drawings-core/src/index.ts`, `drawings-core/src/support.ts`, `unit/drawings-files.test.ts`, `manage-workspace.tsx`, `server/src/index.ts`, `drawings-import-legacy.ts`, `auth-core/src/index.ts`, `insights.ts`, `getAuthDb`, `drawings/app/api/[...path]/route.ts`, `Button`, `contracts/src/index.ts`, `r22-manual-import.ts`, `ref_node_assert`, `Panduan agen untuk Plant Area System v2`, `Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?`?**
  _High betweenness centrality (0.084) - this node is a cross-community bridge._
- **Are the 3 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 3 INFERRED edges - model-reasoned connections that need verification._
- **What connects `../../tsconfig.json`, `../../tsconfig.json`, `../../tsconfig.json` to the rest of the system?**
  _45 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `requests-ui.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.07950310559006211 - nodes in this community are weakly interconnected._
- **Why does `@playwright/test` connect `Identity` to `package.json`, `bag-map.spec.ts`, `consumables.spec.ts`, `getAuthDb`, `test-operations.ts`, `bag-bulk-selection.spec.ts`, `test-gateway-recovery.ts`, `smoke-dev.ts`, `package.json`, `ref_node_assert`, `drawings.spec.ts`?**
  _High betweenness centrality (0.081) - this node is a cross-community bridge._
- **Should `Icon` be split into smaller, more focused modules?**
  _Cohesion score 0.07704918032786885 - nodes in this community are weakly interconnected._
- **Why does `scripts` connect `Repository Automation Scripts` to `package.json`?**
  _High betweenness centrality (0.039) - this node is a cross-community bridge._