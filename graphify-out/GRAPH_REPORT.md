# Graph Report - plant-area-system  (2026-12-10)

## Corpus Check
- 552 files · ~496,998 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 50 file(s) not represented in the graph (top: (none) 15, .css 14, .service 6)

## Summary
- 4822 nodes · 14283 edges · 219 communities (162 shown, 57 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 294 edges (avg confidence: 0.92)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `6a4395cb`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- requests-ui.tsx
- compressed-air.ts
- compressed-air-core/src/legacy-import.ts
- react
- consumables-core/src/index.ts
- json
- compressed-air.spec.ts
- drawings-core/src/drawings.ts
- Desain: kompresi gambar Drawing Database ke WebP
- dashboard-view.tsx
- drawings-workflow.ts
- ReadingValue
- postgres-transfer.ts
- ref_node_assert
- AppError
- yolo-workbench.ts
- admin-helpers.ts
- 0000_absent_thunderball.sql
- drawings-core/src/index.ts
- requests.ts
- Icon
- pdf-viewer-core.tsx
- routes.rs
- history.ts
- picklist.tsx
- integration/drawings-workflow.test.ts
- Operasional PostgreSQL
- Repository Automation Scripts
- drawings.spec.ts
- auth-core/src/index.ts
- dashboard.ts
- bootstrap
- UI Refresh Brief v2
- Continuous Integration Validation
- monitor.tsx
- equipment-view.tsx
- platform.test.ts
- package.json
- cas-ui.tsx
- Bag Application Dependencies
- Consumables Application Dependencies
- contracts/src/index.ts
- Overlay
- seed-compressed-air-dev.ts
- getAuthDb
- Portal Application Dependencies
- drawings-core/package.json
- Auth Application Dependencies
- Langkah Eksekusi di VPS (`/opt/tq-cmms`)
- migrate
- Consumable Room v1.1 R22
- ref_node_crypto
- index.tsx
- consumables-core/src/yolo.ts
- services
- test-postgres-transfer.ts
- Consumables Core Dependencies
- pdf.rs
- select-e2e.ts
- Container Build Arguments
- Auth Core Dependencies
- Shared TypeScript Configuration
- consumables.spec.ts
- Nginx Service Routing
- Plant Area System v2
- cache.rs
- contracts/src/drawings.ts
- backup
- Drawing Database v1 — PRD dan prompt implementasi
- Bag Core Dependencies
- Shared UI Dependencies
- 0001_drawing_core.sql
- environment
- environment
- .technical
- restore
- UI refresh v2 Plant Area System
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
- compressed-air-legacy-import.test.ts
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
- test-operations.ts
- auth-core/migrations/0001_equipment_layout_checkpoint.sql
- bag-core/migrations/0001_equipment_layout_checkpoint.sql
- 0003_batch_cancellations.sql
- consumables-core/src/schema.ts
- Workspace Build Permissions
- Source Formatting Configuration
- health-report.sh
- Consumables Liveness Endpoint
- drawings/app/health/live/route.ts
- Portal Readiness Endpoint
- bag-core/src/index.ts
- health-record.sh
- ref_node_url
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
- tokens.css
- drawings-renderer
- main.rs
- config.rs
- server/src/index.ts
- Compressed Air Supply — Product Requirements Document (PRD)
- inspection.ts
- drawing-view.tsx
- compressed-air/app/api/[...path]/route.ts
- Backup, offsite, restore
- drawings-core/src/schema.ts
- generate-brand.mjs
- smoke-dev.ts
- UserDetailSheet
- health-report.test.sh
- GEMINI.md
- drawings-renderer
- drawings-import-legacy.ts
- compressed-air/package.json
- bag-core/src/schema.ts
- compressed-air-imports.test.ts
- Identity
- drawing-form.tsx
- compressed-air-core/package.json
- decimalUnits
- compressed-air/tsconfig.json
- copy-pdfjs-assets.mjs
- drawings-ops
- 0000_cas_core.sql
- Insiden
- auth
- postgres/backup.sh
- imports.ts
- compressed-air/app/health/live/route.ts
- 0002_cas_visibility.sql
- bag-filter
- Q: Di mana runtime Drawing Control menangani koneksi, nomor request, dan konflik setelah port PostgreSQL?
- pdf-viewer.tsx
- Q: Di mana Compose PostgreSQL menjalankan seed, backup dan restore?
- 4. Temuan
- Q: Bagaimana kandidat memeriksa paket dan bukti readback offsite PostgreSQL?
- inspection-form.tsx
- scripts
- 7.3 `apps/drawings/app/pdf-tile-viewer.tsx`
- Migrasi database dan impor data
- postgres/init.sh
- Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?

## God Nodes (most connected - your core abstractions)
1. `AppError` - 311 edges
2. `Identity` - 90 edges
3. `react` - 79 edges
4. `canDraw()` - 74 edges
5. `pageIdentity()` - 62 edges
6. `Icon()` - 62 edges
7. `db()` - 60 edges
8. `wibDate()` - 60 edges
9. `db()` - 59 edges
10. `Button()` - 55 edges

## Surprising Connections (you probably didn't know these)
- `6.5 State per kartu` --references--> `ErrorNotice()`  [INFERRED]
  docs/design/CAS-DASHBOARD-MANAGER-AUDIT.md → apps/compressed-air/app/cas-ui.tsx
- `Daily Inspection: daftar area` --references--> `formatDay()`  [INFERRED]
  docs/design/CAS-PAGES-UX-AUDIT.md → apps/compressed-air/app/cas-ui.tsx
- `Master aset dan threshold` --references--> `formatDay()`  [INFERRED]
  docs/design/CAS-PAGES-UX-AUDIT.md → apps/compressed-air/app/cas-ui.tsx
- `F-04 · Tinggi · LOW dari bacaan lama tampil sama dengan LOW terkini` --references--> `PressureSummary()`  [INFERRED]
  docs/design/CAS-DASHBOARD-MANAGER-AUDIT.md → apps/compressed-air/app/cas-ui.tsx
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

## Communities (219 total, 57 thin omitted)

### Community 0 - "requests-ui.tsx"
Cohesion: 0.08
Nodes (28): actionLabels, AuditList(), Item, Page, formatWib(), getJson(), LibraryParams, dynamic (+20 more)

### Community 1 - "compressed-air.ts"
Cohesion: 0.07
Nodes (41): pressureSummary(), round3(), CasHeadroom, casAreaIds, casEntrySchema, casGrant(), CasIssue, casNavigation() (+33 more)

### Community 2 - "compressed-air-core/src/legacy-import.ts"
Cohesion: 0.08
Nodes (25): blank(), COLUMNS, COMPRESSOR, CONDENSATE, dmy(), DRYER, groupBy(), headerKey() (+17 more)

### Community 3 - "react"
Cohesion: 0.08
Nodes (33): CloseDialog(), AuditItem, ConsumablesWorkspace(), get(), labels, ListItem, ListPage, ListSource (+25 more)

### Community 4 - "consumables-core/src/index.ts"
Cohesion: 0.06
Nodes (81): GET(), closeConsumablesDb(), createDocument(), replay(), date, dateConditions(), docCols, DocumentConflict (+73 more)

### Community 5 - "json"
Cohesion: 0.06
Nodes (37): env_value(), main(), now(), rclone(), save(), size(), base(), container() (+29 more)

### Community 6 - "compressed-air.spec.ts"
Cohesion: 0.18
Nodes (6): candidates, operator, people, Person, suffix, today

### Community 7 - "drawings-core/src/drawings.ts"
Cohesion: 0.03
Nodes (90): cleanOtherHacs(), DrawingAccessFacts, DrawingCreateInput, drawingCreateSchema, drawingFileName(), DrawingListItem, drawingMetadataFields, DrawingPage (+82 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.12
Nodes (16): 1. Browser: kompresi sebelum upload, 3. Skema, 4. Penyajian dan cache, 5. Batas jumlah gambar, 6. Infra, 7. Dokumentasi, Anti-goal (gagal walau secara teknis jalan), Desain (+8 more)

### Community 9 - "dashboard-view.tsx"
Cohesion: 0.10
Nodes (32): decimal(), shortDay(), signed(), Action, actionQueue(), Area, compressorStates, countBy() (+24 more)

### Community 10 - "drawings-workflow.ts"
Cohesion: 0.11
Nodes (20): ApprovalActionView, approvalDecisionSchema, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles, attachments, cancelRevisionSchema (+12 more)

### Community 11 - "ReadingValue"
Cohesion: 0.07
Nodes (35): MarginBar(), ReadingValue(), StatusBar(), 1. Ringkasan, 2. Siapa memakai halaman apa, 3. Bukti terukur, 4. Yang sudah baik dan harus dipertahankan, 5. Temuan lintas halaman (+27 more)

### Community 12 - "postgres-transfer.ts"
Cohesion: 0.16
Nodes (26): seedEquipment(), clients, seedEmptyInstallation(), initializeCasCatalog(), seedCasMaster(), CutoverError, Database, databases (+18 more)

### Community 13 - "ref_node_assert"
Cohesion: 0.09
Nodes (23): closeBagDb(), bagSchema, canonicalReplacement(), createReplacement(), equipmentPositions(), Position, equipmentMigrationId, migrateBag() (+15 more)

### Community 14 - "AppError"
Cohesion: 0.06
Nodes (94): Context, directory(), dynamic, GET(), imageVariant(), json(), mutate(), PATCH (+86 more)

### Community 15 - "yolo-workbench.ts"
Cohesion: 0.07
Nodes (35): authWorkbenchTables, canManageYoloTarget(), isYoloEmail(), parseYesNoFlag(), parseYoloAdmins(), browseWorkbenchTable(), coerceColumnValue(), deleteWorkbenchRows() (+27 more)

### Community 16 - "admin-helpers.ts"
Cohesion: 0.05
Nodes (63): AdminConsole(), STATUS_CHIPS, AccessDraft, AccessDraftDiff, adminGet(), AdminKpis, AdminTab, adminYoloGet() (+55 more)

### Community 17 - "0000_absent_thunderball.sql"
Cohesion: 0.18
Nodes (19): `catalog_imports`, `consumables_audit`, consumables_audit_time_idx, `inventory`, inventory_location_idx, `locations`, material_category_idx, `materials` (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.03
Nodes (119): RFC-5987, 9. Pitfall Teknis & Invarian Wajib Diingat, 1. Bacaan Wajib Sebelum Menulis Kode, 3. Aturan Keras, Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 3: Pemrosesan gambar dengan sharp (+111 more)

### Community 19 - "requests.ts"
Cohesion: 0.06
Nodes (51): dynamic, GET(), canSeeRequest(), drafterDecisionSchema, DrawingsDashboard, hac, id, NotificationItem (+43 more)

### Community 20 - "Icon"
Cohesion: 0.07
Nodes (47): actionLabels, AuditList(), Event, OverviewMap(), Commit 2: `feat(portal): rebuild hub on the Bag Filter dashboard system`, 3. Portal: hub yang tenang tapi berisi, dan siap untuk aplikasi baru, Kondisi sekarang, Kontrak ringkasan aplikasi (inti skalabilitas) (+39 more)

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.13
Nodes (21): dependencies, next@16.4.6, pdfjs-dist@6.4.299, @plant/contracts@workspace:*, @plant/drawings-core@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1 (+13 more)

### Community 22 - "routes.rs"
Cohesion: 0.11
Nodes (22): ApiError, BadRequest, Internal, NotFound, PayloadTooLarge, Unauthorized, Unavailable, Unprocessable (+14 more)

### Community 23 - "history.ts"
Cohesion: 0.15
Nodes (24): areaLabel(), breakdownsSheet(), day(), exportWorkbook(), Filter, filteredReadings(), header(), HistoryPage (+16 more)

### Community 24 - "picklist.tsx"
Cohesion: 0.06
Nodes (35): availabilityChips, CatalogEnrollSearch(), countLabels, get(), ListPage, ManageTab, MasterSheetState, StockSubTab (+27 more)

### Community 25 - "integration/drawings-workflow.test.ts"
Cohesion: 0.14
Nodes (9): listMasters(), toItem(), directory(), key(), ownerOf(), people, release(), u (+1 more)

### Community 26 - "Operasional PostgreSQL"
Cohesion: 0.22
Nodes (9): Backup PostgreSQL, Checkpoint offsite OneDrive, Instalasi dan migrasi skema, Konfigurasi Drawing filesystem untuk rehearsal, Operasional PostgreSQL, Readiness, Restore drill pada project terpisah, Uji staging dengan kandidat yang sama (+1 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.05
Nodes (38): scripts, bootstrap, brand:generate, build, check:export, compressed-air:provision, compressed-air:seed-dev, consumables:import (+30 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.13
Nodes (8): 5. Data dan aturan bisnis, json(), operator, people, Person, png, suffix, version()

### Community 29 - "auth-core/src/index.ts"
Cohesion: 0.06
Nodes (48): dynamic, POST(), dynamic, GET(), dynamic, GET(), dynamic, GET() (+40 more)

### Community 30 - "dashboard.ts"
Cohesion: 0.04
Nodes (96): AreaDetail, areaSummary(), currentFindings(), currentInputs(), dashboardDate(), dryerState(), EquipmentDetail, Event (+88 more)

### Community 31 - "bootstrap"
Cohesion: 0.18
Nodes (11): command, depends_on, environment, image, networks, profiles, AUTH_DATABASE_URL, BOOTSTRAP_EMAIL (+3 more)

### Community 32 - "UI Refresh Brief v2"
Cohesion: 0.09
Nodes (22): Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures, Portal operational hub, Reversible cart feedback, ShellSkeleton navigation fallback, 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter (+14 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "monitor.tsx"
Cohesion: 0.07
Nodes (68): BatchCancellationDialog(), BatchRecord, CancellationNotice(), BulkSelection(), BulkSelectionForm(), Props, CoordinateHistory(), TimelineItem (+60 more)

### Community 35 - "equipment-view.tsx"
Cohesion: 0.07
Nodes (51): AuditFilters, Entry, labels, none, summary(), BreakdownFilters, Detail, Item (+43 more)

### Community 36 - "platform.test.ts"
Cohesion: 0.18
Nodes (18): assertCanManageYoloTarget(), auditEntry(), createUser(), requireAdmin(), resetPassword(), setAppGrant(), setApplicationStatus(), setCompressedAirGrant() (+10 more)

### Community 37 - "package.json"
Cohesion: 0.09
Nodes (28): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+20 more)

### Community 38 - "cas-ui.tsx"
Cohesion: 0.10
Nodes (65): AreaView(), AuditList(), BreakdownList(), BreakdownSheet(), elapsed(), condensateText(), dayFormat, ErrorNotice() (+57 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "contracts/src/index.ts"
Cohesion: 0.05
Nodes (72): activeAgeSummary(), RFC-4180, 1. Temuan dari screenshot dan source, 2. Tata letak baru, 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail (+64 more)

### Community 42 - "Overlay"
Cohesion: 0.15
Nodes (25): project(), record(), rubberband(), Sample, shouldDismiss(), spring(), velocity(), IconName (+17 more)

### Community 43 - "seed-compressed-air-dev.ts"
Cohesion: 0.14
Nodes (21): normalizeFinding(), insertCasFixtureRows(), actor, atWib(), between(), Breakdown, dates, DAYS (+13 more)

### Community 44 - "getAuthDb"
Cohesion: 0.23
Nodes (27): Context, dynamic, GET(), json(), mutate(), PATCH, POST, requireYoloHeader() (+19 more)

### Community 45 - "Portal Application Dependencies"
Cohesion: 0.11
Nodes (22): dependencies, next@16.4.6, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1, next (+14 more)

### Community 46 - "drawings-core/package.json"
Cohesion: 0.11
Nodes (23): dependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, drizzle-orm@0.45.4, pg@8.23.1, @plant/contracts@workspace:*, @plant/server@workspace:*, sharp@0.35.5 (+15 more)

### Community 47 - "Auth Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/auth-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 48 - "Langkah Eksekusi di VPS (`/opt/tq-cmms`)"
Cohesion: 0.15
Nodes (13): 1. Salin CSV Privat dari Workstation ke VPS & Verifikasi Checksum, 2. Masuk Sesi Ops, Backup Pra-Perubahan & Maintenance Window, 3. Dry-Run (Read-Only Check), 4. Apply Impor & Verifikasi Idempoten + Rekonsiliasi, 5. Buka Maintenance & Smoke Check, Format Header CSV (8 Kolom), Langkah Eksekusi di VPS (`/opt/tq-cmms`), Panduan Migrasi Data Catatan Manual R22 ke VPS Produksi (`tq-cmms.com`) (+5 more)

### Community 49 - "migrate"
Cohesion: 0.10
Nodes (22): condition, depends_on, depends_on, depends_on, depends_on, image, init, networks (+14 more)

### Community 50 - "Consumable Room v1.1 R22"
Cohesion: 0.08
Nodes (27): Kontrak API v2, Idempotent Bag Filter batches, R22 document API, R22 Work Area Stock and Loans API, Session identity and exact origin, Audit baseline Plant Area System, Legacy Vinext Cloudflare D1 export, Whole batch cancellation (+19 more)

### Community 51 - "ref_node_crypto"
Cohesion: 0.11
Nodes (22): 8.1 Bagian baru dan yang berubah, account, applications, audit, dataMigrations, grants, loginAttempts, session (+14 more)

### Community 52 - "index.tsx"
Cohesion: 0.09
Nodes (25): Loading(), Loading(), Loading(), brandRevision, compactArtwork, fullArtwork, BrandLogo(), Confirmation (+17 more)

### Community 53 - "consumables-core/src/yolo.ts"
Cohesion: 0.15
Nodes (40): Context, dynamic, json(), mutate(), PATCH, POST, rawJson(), movementDetail() (+32 more)

### Community 54 - "services"
Cohesion: 0.07
Nodes (27): name, networks, gateway, private, depends_on, image, init, networks (+19 more)

### Community 55 - "test-postgres-transfer.ts"
Cohesion: 0.12
Nodes (12): container(), context, contextInfo, docker(), fixturePositions, migratedBatch, migratorPassword, names (+4 more)

### Community 56 - "Consumables Core Dependencies"
Cohesion: 0.13
Nodes (19): dependencies, drizzle-orm@0.45.4, pg@8.23.1, @plant/contracts@workspace:*, @plant/server@workspace:*, zod@4.6.7, exports, ./import (+11 more)

### Community 57 - "pdf.rs"
Cohesion: 0.11
Nodes (18): document(), IDLE_CLOSE, Job, PageSizes, Ping, Render, MAX_OPEN_DOCUMENTS, PdfWorker (+10 more)

### Community 58 - "select-e2e.ts"
Cohesion: 0.18
Nodes (14): Area, areaPaths, noBrowserImpact, selectE2e(), Selection, specAreas, changedSince(), decide() (+6 more)

### Community 59 - "Container Build Arguments"
Cohesion: 0.18
Nodes (19): APP, build, build, args, context, dockerfile, target, build (+11 more)

### Community 60 - "Auth Core Dependencies"
Cohesion: 0.14
Nodes (17): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, pg@8.23.1, @plant/contracts@workspace:*, @plant/server@workspace:*, exports, ./schema (+9 more)

### Community 61 - "Shared TypeScript Configuration"
Cohesion: 0.12
Nodes (15): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+7 more)

### Community 62 - "consumables.spec.ts"
Cohesion: 0.20
Nodes (10): Admin(), dynamic, canManageApplicationStatus(), isYoloAdmin(), admin, materials, post(), roleUsers (+2 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.12
Nodes (17): condition, condition, condition, bag-filter, compressed-air, consumables, drawings, portal (+9 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.13
Nodes (32): Panduan pembatalan record Bag Filter, Setup development MacBook, Native Mac development setup, Migrasi database lokal ke VPS, Portable schema and data fingerprint, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, CI verified full SHA release (+24 more)

### Community 65 - "cache.rs"
Cohesion: 0.12
Nodes (10): a_hit_refreshes_recency(), atomic_write_and_single_flight(), Cache, collect(), evict(), eviction_removes_least_recently_used_first(), file(), Flight (+2 more)

### Community 66 - "contracts/src/drawings.ts"
Cohesion: 0.19
Nodes (12): DrawingsAction, drawingsActions, DrawingsGrant, drawingsNavigation(), DrawingsNavItem, drawingsPermissions, DrawingsPermissionValue, DrawingsRole (+4 more)

### Community 68 - "backup"
Cohesion: 0.19
Nodes (13): command, entrypoint, environment, image, networks, restart, volumes, PGCONNECT_TIMEOUT (+5 more)

### Community 69 - "Drawing Database v1 — PRD dan prompt implementasi"
Cohesion: 0.05
Nodes (40): cancelled(), 10. Operasional, 11. Kriteria penerimaan, 12. Perbedaan terhadap referensi DrafTerra, 13. Saran lanjutan (belum masuk lingkup), 14. Hal yang masih perlu keputusan, 15.1 Peran dan tujuan, 15.3 Aturan kerja (+32 more)

### Community 70 - "Bag Core Dependencies"
Cohesion: 0.16
Nodes (15): dependencies, drizzle-orm@0.45.4, pg@8.23.1, @plant/contracts@workspace:*, @plant/server@workspace:*, exports, ./schema, drizzle-orm (+7 more)

### Community 71 - "Shared UI Dependencies"
Cohesion: 0.18
Nodes (13): dependencies, @plant/contracts@workspace:*, react@19.3.1, react-dom@19.3.1, exports, ./styles.css, @plant/contracts, react (+5 more)

### Community 72 - "0001_drawing_core.sql"
Cohesion: 0.23
Nodes (13): `areas`, `disciplines`, `drawing_idempotency`, `drawing_revisions`, drawing_revisions_drawing_idx, drawing_revisions_status_idx, `drawings`, drawings_area_idx (+5 more)

### Community 73 - "environment"
Cohesion: 0.24
Nodes (14): environment, environment, DRAWINGS_DATABASE_URL, DRAWINGS_MAX_PDF_MB, DRAWINGS_PDF_COMPRESSION, DRAWINGS_RENDERER_URL, DRAWINGS_S3_ACCESS_KEY_ID, DRAWINGS_S3_BUCKET (+6 more)

### Community 74 - "environment"
Cohesion: 0.12
Nodes (16): AUTH_DB_PASSWORD, BAG_DB_PASSWORD, COMPRESSED_AIR_DB_PASSWORD, CONSUMABLES_DB_PASSWORD, DRAWINGS_DB_PASSWORD, PLANT_POSTGRES_BACKUP_PASSWORD, PLANT_POSTGRES_MIGRATION_PASSWORD, POSTGRES_PASSWORD (+8 more)

### Community 75 - ".technical"
Cohesion: 0.10
Nodes (29): Persiapan manual di VPS sebelum rehearsal, fileNameFromHeader(), FileRow, call(), discard(), ensureDocumentInRenderer(), parseRendererTarget(), rendererBaseUrl() (+21 more)

### Community 76 - "restore"
Cohesion: 0.18
Nodes (11): postgres, depends_on, condition, command, depends_on, entrypoint, image, networks (+3 more)

### Community 77 - "UI refresh v2 Plant Area System"
Cohesion: 0.31
Nodes (9): BrandLogo artwork pipeline, Identitas TQ-CMMS, Application context sidebar navigation, Perbaikan sidebar dan dashboard Consumables, Proportional count chart and compact Portal, Separate transaction chart semantics, UI refresh v2 Plant Area System, Reversible overlays and momentum gestures (+1 more)

### Community 78 - "Container Health Checks"
Cohesion: 0.49
Nodes (14): healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, interval, retries (+6 more)

### Community 79 - "environment"
Cohesion: 0.28
Nodes (18): environment, environment, environment, environment, ALLOW_PORTAL_ADMIN_APP_STATUS, AUTH_INTERNAL_URL, AUTH_SECRET, BAG_DATABASE_URL (+10 more)

### Community 80 - "r22-manual-import.ts"
Cohesion: 0.09
Nodes (34): dynamic, GET(), CsvRow, parseCsvTable(), cache, create(), getConsumablesDb(), getConsumablesPool() (+26 more)

### Community 81 - "Prompt: Portal setara gold standard Bag Filter"
Cohesion: 0.18
Nodes (10): 1. Tujuan, 2. Batasan, 3. Hasil audit: Portal dibanding gold standard, 4. Rancangan target (≥1536 px), 5. Langkah implementasi, 6. Kriteria penerimaan, 7. Laporan, 8. Keputusan yang diambil dalam brief ini (dapat dibatalkan pengguna) (+2 more)

### Community 82 - "Server Package Dependencies"
Cohesion: 0.15
Nodes (15): dependencies, drizzle-orm@0.45.4, next@16.4.6, pg@8.23.1, @plant/contracts@workspace:*, exports, ./postgres, ./postgres-schema (+7 more)

### Community 83 - "Auth TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 84 - "Bag TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 85 - "yolo-workbench.tsx"
Cohesion: 0.12
Nodes (7): DATABASES, formatCell(), rowKeyId(), rowKeyOf(), toInputDraft(), YoloWorkbench(), saveRowEdit()

### Community 86 - "Consumables TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 87 - "compressImage"
Cohesion: 0.23
Nodes (12): compressedName(), compressImage(), encode(), fitWithin(), keepOriginal(), ImageUpload(), add(), Item (+4 more)

### Community 88 - "drawings/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 89 - "Portal TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 90 - "package.json"
Cohesion: 0.09
Nodes (22): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, pg@8.23.1, @plant/auth-core@workspace:*, @plant/bag-core@workspace:*, @plant/compressed-air-core@workspace:* (+14 more)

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

### Community 95 - "compressed-air-legacy-import.test.ts"
Cohesion: 0.22
Nodes (5): context(), csv, link(), plan(), units

### Community 96 - "dev.ts"
Cohesion: 0.24
Nodes (17): apps, compose(), cores, databases, databaseUrls(), docker(), execute(), exists() (+9 more)

### Community 97 - "Domain Contract Dependencies"
Cohesion: 0.25
Nodes (8): dependencies, zod@4.6.7, exports, zod, name, private, type, version

### Community 98 - "pdf-viewer-core.tsx"
Cohesion: 0.20
Nodes (12): LockableOrientation, orientation(), PdfToolbar(), PdfToolbarProps, useViewerFullscreen(), CachedPageView, clampScale(), describe() (+4 more)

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

### Community 113 - "test-operations.ts"
Cohesion: 0.22
Nodes (7): compose, docker(), readiness(), restore, run, servicePaths, source

### Community 119 - "consumables-core/src/schema.ts"
Cohesion: 0.20
Nodes (9): audit, documents, documentSequences, idempotency, imports, inventory, locations, materials (+1 more)

### Community 120 - "Workspace Build Permissions"
Cohesion: 0.40
Nodes (4): allowBuilds, esbuild, sharp, packages

### Community 121 - "Source Formatting Configuration"
Cohesion: 0.40
Nodes (4): endOfLine, printWidth, singleQuote, trailingComma

### Community 135 - "bag-core/src/index.ts"
Cohesion: 0.08
Nodes (62): Context, dynamic, GET(), json(), mutate(), PATCH, POST, dynamic (+54 more)

### Community 141 - "ref_node_url"
Cohesion: 0.15
Nodes (6): config, config, config, config, config, config

### Community 163 - "Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)"
Cohesion: 0.12
Nodes (15): 10. Kriteria Penerimaan & Checklist Verifikasi, 1. Ringkasan Eksekutif & Masalah, 2. Tujuan, Non-Goal, dan Anti-Goal, 3. Keputusan Desain yang Sudah Dikunci, 4. Arsitektur Sistem & Alur Data, 6.1 `packages/drawings-core/src/renderer.ts` & `index.ts`, 6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`), 6. Spesifikasi Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`) (+7 more)

### Community 164 - "database-snapshot.ts"
Cohesion: 0.21
Nodes (11): args, capture(), compare(), databases, ephemeral, identifier(), migrationsHash(), walk() (+3 more)

### Community 165 - "auth.rs"
Cohesion: 0.26
Nodes (6): require_token(), sha256_validation(), token_comparison(), TOKEN_HEADER, token_matches(), valid_sha256()

### Community 166 - "tokens.css"
Cohesion: 0.06
Nodes (38): inter, Layout(), metadata, inter, Layout(), metadata, inter, metadata (+30 more)

### Community 167 - "drawings-renderer"
Cohesion: 0.15
Nodes (13): environment, image, init, networks, restart, volumes, CACHE_DIR, MAX_PDF_BYTES (+5 more)

### Community 168 - "main.rs"
Cohesion: 0.19
Nodes (5): healthcheck(), main(), serve(), shutdown(), router()

### Community 169 - "config.rs"
Cohesion: 0.24
Nodes (6): Config, config(), defaults_follow_the_prd(), MIB, rejects_missing_or_short_token_and_bad_numbers(), TOKEN

### Community 171 - "server/src/index.ts"
Cohesion: 0.06
Nodes (63): Audit(), dynamic, BagFilter(), dynamic, dynamic, Page(), day(), dynamic (+55 more)

### Community 172 - "Compressed Air Supply — Product Requirements Document (PRD)"
Cohesion: 0.05
Nodes (42): 10.1 Metrics and scopes, 10.2 Calculation rules, 10. Performance and historical analytics, 11.1 Report definitions, 11. Watchlist, history and reporting, 12.1 Migration reconciliation, 12. Data migration, audit and integrity, 13.1 Functional screen inventory (not visual wireframes) (+34 more)

### Community 173 - "inspection.ts"
Cohesion: 0.13
Nodes (38): activeAt(), affected(), areasOverview(), asOfDate(), correctInspection(), correctionSchema, discardDraft(), draftOwned() (+30 more)

### Community 174 - "drawing-view.tsx"
Cohesion: 0.12
Nodes (26): ClampText(), DrawingTitle(), DrawingView(), run(), Person, shown(), empty, filterKeys (+18 more)

### Community 175 - "compressed-air/app/api/[...path]/route.ts"
Cohesion: 0.06
Nodes (103): Context, dynamic, GET(), json(), mutate(), notFound(), PATCH, POST (+95 more)

### Community 176 - "Backup, offsite, restore"
Cohesion: 0.33
Nodes (6): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`

### Community 177 - "drawings-core/src/schema.ts"
Cohesion: 0.14
Nodes (12): approvalActions, approvalSteps, audit, disciplines, drawingHacs, drawings, files, idempotency (+4 more)

### Community 178 - "generate-brand.mjs"
Cohesion: 0.25
Nodes (5): [full, compact], outputs, revision, root, sources

### Community 179 - "smoke-dev.ts"
Cohesion: 0.29
Nodes (8): clients, docker(), exists(), parseEnv(), root, run, target, verifyIsolatedRuntime()

### Community 180 - "UserDetailSheet"
Cohesion: 0.22
Nodes (13): adminPost(), appDisplayName(), ApplicationsPanel(), toggleApp(), UserDetailSheet(), confirmDiscardIfDirty(), handleClose(), handleInspectAudit() (+5 more)

### Community 181 - "health-report.test.sh"
Cohesion: 0.50
Nodes (3): health-report.test.sh script, TQ_ROOT, TQ_STATE_DIR

### Community 184 - "drawings-import-legacy.ts"
Cohesion: 0.06
Nodes (22): storageConfig(), cache, closeDrawingsDb(), create(), getDrawingsDb(), getDrawingsPool(), stagedFileForOwner(), drawingsSchema (+14 more)

### Community 185 - "compressed-air/package.json"
Cohesion: 0.11
Nodes (21): dependencies, next@16.4.6, @plant/compressed-air-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+13 more)

### Community 186 - "bag-core/src/schema.ts"
Cohesion: 0.25
Nodes (7): bagAudit, batchCancellations, batches, coordinates, dataMigrations, equipmentTable, installations

### Community 187 - "compressed-air-imports.test.ts"
Cohesion: 0.04
Nodes (35): closeCompressedAirDb(), getCompressedAirPool(), CasAreaId, casAreas, CasEntry, CasRole, admin, days (+27 more)

### Community 188 - "Identity"
Cohesion: 0.05
Nodes (33): closeAuthDb(), authSchema, changePassword(), passwordField(), equipmentCodes, Identity, @playwright/test, paths (+25 more)

### Community 189 - "drawing-form.tsx"
Cohesion: 0.12
Nodes (25): ApiError, newKey(), parse(), sendJson(), wib, DrawingForm(), submit(), Mode (+17 more)

### Community 190 - "compressed-air-core/package.json"
Cohesion: 0.13
Nodes (19): dependencies, drizzle-orm@0.45.4, pg@8.23.1, @plant/contracts@workspace:*, @plant/server@workspace:*, write-excel-file@4.1.8, zod@4.6.7, exports (+11 more)

### Community 191 - "decimalUnits"
Cohesion: 0.09
Nodes (62): AddToOrder(), conversionSummary(), editableDecimal(), EnrollmentSheet(), InventoryEditor(), ManageWorkspace(), MasterEditorSheet(), parseCountInput() (+54 more)

### Community 192 - "compressed-air/tsconfig.json"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 193 - "copy-pdfjs-assets.mjs"
Cohesion: 0.25
Nodes (6): app, marker, require, source, target, { version }

### Community 194 - "drawings-ops"
Cohesion: 0.33
Nodes (6): depends_on, image, networks, profiles, volumes, drawings-ops

### Community 195 - "0000_cas_core.sql"
Cohesion: 0.15
Nodes (19): `cas_areas`, `cas_audit`, cas_audit_area_idx, cas_audit_time_idx, `cas_breakdown_updates`, cas_breakdown_updates_event_idx, `cas_breakdowns`, cas_breakdowns_area_idx (+11 more)

### Community 196 - "Insiden"
Cohesion: 0.40
Nodes (5): Gejala umum, Insiden, Migrasi gagal, Perubahan tak dikenal di server, Urutan pertama

### Community 197 - "auth"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, auth

### Community 198 - "postgres/backup.sh"
Cohesion: 0.47
Nodes (4): backup_once(), LC_ALL, restore_once(), backup.sh script

### Community 199 - "imports.ts"
Cohesion: 0.05
Nodes (44): dynamic, GET(), Batch, closeSchema, Preview, Q, stageSchema, versionSchema (+36 more)

### Community 204 - "0002_cas_visibility.sql"
Cohesion: 0.29
Nodes (10): `cas_meter_events`, cas_meter_events_equipment_idx, `cas_relationships`, cas_relationships_compressor_idx, cas_relationships_dryer_idx, `cas_watchlist`, cas_watchlist_area_idx, cas_watchlist_equipment_idx (+2 more)

### Community 205 - "bag-filter"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, bag-filter

### Community 206 - "Q: Di mana runtime Drawing Control menangani koneksi, nomor request, dan konflik setelah port PostgreSQL?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: Di mana runtime Drawing Control menangani koneksi, nomor request, dan konflik setelah port PostgreSQL?, Source Nodes

### Community 207 - "pdf-viewer.tsx"
Cohesion: 0.22
Nodes (11): PdfViewer(), PdfViewerProps, detectPdfViewerProfile(), PdfViewerEnvironment, PdfViewerProfile, PdfViewerTier, resolvePdfViewerProfile(), shouldPruneCachedPage() (+3 more)

### Community 208 - "Q: Di mana Compose PostgreSQL menjalankan seed, backup dan restore?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: Di mana Compose PostgreSQL menjalankan seed, backup dan restore?, Source Nodes

### Community 209 - "4. Temuan"
Cohesion: 0.05
Nodes (39): 1. Ringkasan, 2. Pertanyaan yang harus terjawab di layar pertama, 3. Yang sudah baik dan harus dipertahankan, 4. Temuan, 5. Grafik yang perlu ditampilkan, 6.1 Design Read, 6.2 Susunan desktop (1280 px ke atas), 6.3 Susunan ponsel (di bawah 640 px) (+31 more)

### Community 210 - "Q: Bagaimana kandidat memeriksa paket dan bukti readback offsite PostgreSQL?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: Bagaimana kandidat memeriksa paket dan bukti readback offsite PostgreSQL?, Source Nodes

### Community 211 - "inspection-form.tsx"
Cohesion: 0.08
Nodes (24): pressureText(), toWibInput(), action(), AreaRow(), AreaSummary, Overview, sentAt(), statusText() (+16 more)

### Community 212 - "scripts"
Cohesion: 0.40
Nodes (5): scripts, build, dev, start, typecheck

### Community 215 - "7.3 `apps/drawings/app/pdf-tile-viewer.tsx`"
Cohesion: 0.50
Nodes (4): 7.2 `apps/drawings/app/pdf-toolbar.tsx` & Perubahan Toolbar Mobile, 7.3 `apps/drawings/app/pdf-tile-viewer.tsx`, 7.4 Routing & Pemilih Viewer (`pdf-viewer.tsx` & Pemanggil), 7. Spesifikasi Frontend Mobile Adaptive Tile Viewer & Toolbar (`apps/drawings/app/`)

### Community 216 - "Migrasi database dan impor data"
Cohesion: 0.33
Nodes (6): Bukti untuk laporan, Drawing Database: rekonsiliasi, storage, impor legacy, Impor master Consumables (instalasi tanpa restore saja), Impor saldo awal catatan manual R22, Migrasi database dan impor data, Migrasi schema/data

### Community 218 - "Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?"
Cohesion: 0.40
Nodes (4): Answer, Outcome, Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?, Source Nodes

## Knowledge Gaps
- **61 isolated node(s):** `LC_ALL`, `RFC-5987`, `TQ_ROOT`, `TQ_STATE_DIR`, `drawings-renderer` (+56 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1717 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **57 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `compressed-air-core/src/legacy-import.ts`, `consumables-core/src/index.ts`, `bag-core/src/index.ts`, `drawings-core/src/drawings.ts`, `drawings-workflow.ts`, `ref_node_assert`, `yolo-workbench.ts`, `drawings-core/src/index.ts`, `requests.ts`, `history.ts`, `picklist.tsx`, `integration/drawings-workflow.test.ts`, `auth-core/src/index.ts`, `dashboard.ts`, `platform.test.ts`, `contracts/src/index.ts`, `server/src/index.ts`, `getAuthDb`, `inspection.ts`, `drawing-view.tsx`, `compressed-air/app/api/[...path]/route.ts`, `consumables-core/src/yolo.ts`, `drawings-import-legacy.ts`, `compressed-air-imports.test.ts`, `Identity`, `imports.ts`, `.technical`, `r22-manual-import.ts`, `Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?`, `Panduan agen untuk Plant Area System v2`?**
  _High betweenness centrality (0.107) - this node is a cross-community bridge._
- **Are the 6 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 6 INFERRED edges - model-reasoned connections that need verification._
- **What connects `LC_ALL`, `RFC-5987`, `TQ_ROOT` to the rest of the system?**
  _61 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `requests-ui.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.07585568917668825 - nodes in this community are weakly interconnected._
- **Why does `Kontrak API v2` connect `Consumable Room v1.1 R22` to `Plant Area System v2`, `Compressed Air Supply — Product Requirements Document (PRD)`?**
  _High betweenness centrality (0.025) - this node is a cross-community bridge._
- **Should `compressed-air.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.0666049953746531 - nodes in this community are weakly interconnected._
- **Why does `Identity` connect `Identity` to `compressed-air.ts`, `react`, `consumables-core/src/index.ts`, `compressed-air.spec.ts`, `bag-core/src/index.ts`, `drawings-core/src/drawings.ts`, `ref_node_assert`, `AppError`, `yolo-workbench.ts`, `drawings-core/src/index.ts`, `requests.ts`, `Icon`, `history.ts`, `picklist.tsx`, `integration/drawings-workflow.test.ts`, `drawings.spec.ts`, `auth-core/src/index.ts`, `dashboard.ts`, `monitor.tsx`, `equipment-view.tsx`, `platform.test.ts`, `contracts/src/index.ts`, `Overlay`, `server/src/index.ts`, `getAuthDb`, `inspection.ts`, `compressed-air/app/api/[...path]/route.ts`, `consumables-core/src/yolo.ts`, `test-postgres-transfer.ts`, `drawings-import-legacy.ts`, `compressed-air-imports.test.ts`, `consumables.spec.ts`, `decimalUnits`, `contracts/src/drawings.ts`, `imports.ts`?**
  _High betweenness centrality (0.025) - this node is a cross-community bridge._