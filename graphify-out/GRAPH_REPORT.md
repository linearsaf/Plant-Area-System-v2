# Graph Report - plant-area-system  (2026-12-06)

## Corpus Check
- 426 files · ~363,465 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 47 file(s) not represented in the graph (top: (none) 14, .css 13, .service 6)

## Summary
- 3451 nodes · 10156 edges · 184 communities (132 shown, 52 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 235 edges (avg confidence: 0.91)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `316709f9`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Button
- monitor.tsx
- bag-core/src/index.ts
- ui-audit.spec.ts
- consumables/app/api/[...path]/route.ts
- notify.py
- Identity
- drawings-core/src/drawings.ts
- Desain: kompresi gambar Drawing Database ke WebP
- consumables-core/src/index.ts
- approval.ts
- Application Theme Layouts
- integration/consumables.test.ts
- ref_node_fs
- drawings-core/src/yolo.ts
- yolo.test.ts
- admin-helpers.ts
- 0000_absent_thunderball.sql
- drawings-core/src/index.ts
- requests.ts
- integration/drawings-files.test.ts
- pdf-viewer-core.tsx
- routes.rs
- FsStorage
- picklist.tsx
- drawings/app/api/[...path]/route.ts
- drawings-import-legacy.ts
- Repository Automation Scripts
- drawings.spec.ts
- platform.test.ts
- consumables-ui.spec.ts
- environment
- UI Refresh Brief v2
- Continuous Integration Validation
- monitor.tsx
- server/src/index.ts
- files.ts
- package.json
- AppError
- Bag Application Dependencies
- Consumables Application Dependencies
- insights.ts
- unit/drawings-files.test.ts
- db
- auth-core/src/yolo.ts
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
- admin-helpers.test.ts
- Nginx Service Routing
- Plant Area System v2
- cache.rs
- Prompt lanjutan: font Inter, Portal yang siap bertambah aplikasi, dan posisi menu header
- UserDetailSheet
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
- create-user-sheet.tsx
- Consumables TypeScript Configuration
- compressImage
- drawings/tsconfig.json
- Portal TypeScript Configuration
- package.json
- images.ts
- 0000_amazing_impossible_man.sql
- pdf-tile-viewer.tsx
- Panduan agen untuk Plant Area System v2
- Database Migration Containers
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
- drawings-core/src/support.ts
- auth.rs
- batch-cancellation.tsx
- drawings-renderer
- main.rs
- config.rs
- contracts/src/drawings.ts
- masters.ts
- identityForCookie
- consumables.spec.ts
- WorkbenchConnection
- Backup, offsite, restore
- consumables-migration.test.ts
- scripts
- applications-panel.tsx
- consumables
- health-report.test.sh
- GEMINI.md
- drawings-renderer

## God Nodes (most connected - your core abstractions)
1. `AppError` - 275 edges
2. `Icon()` - 75 edges
3. `canDraw()` - 74 edges
4. `Identity` - 70 edges
5. `Button()` - 69 edges
6. `BagMonitor()` - 56 edges
7. `Overlay()` - 56 edges
8. `db()` - 55 edges
9. `mutate()` - 49 edges
10. `Input()` - 49 edges

## Surprising Connections (you probably didn't know these)
- `Non-Goal (di luar cakupan MVP)` --references--> `PdfViewerCore()`  [INFERRED]
  docs/DRAWING-RUST-TILE-VIEWER-PRD.md → apps/drawings/app/pdf-viewer-core.tsx
- `6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`)` --references--> `page()`  [INFERRED]
  docs/DRAWING-RUST-TILE-VIEWER-PRD.md → packages/consumables-core/src/support.ts
- `Cakupan graph proyek` --references--> `AppError`  [INFERRED]
  AGENTS.md → packages/contracts/src/index.ts
- `2. Batasan` --references--> `PortalSummary`  [INFERRED]
  docs/design/PORTAL-GOLD-STANDARD-PROMPT.md → packages/contracts/src/index.ts
- `Tujuan` --references--> `revisionFile()`  [INFERRED]
  docs/DRAWING-RUST-TILE-VIEWER-PRD.md → packages/drawings-core/src/drawings.ts

## Import Cycles
- 2-file cycle: `services/drawings-renderer/src/auth.rs -> services/drawings-renderer/src/routes.rs -> services/drawings-renderer/src/auth.rs`
- 2-file cycle: `packages/drawings-core/src/files.ts -> packages/drawings-core/src/renderer.ts -> packages/drawings-core/src/files.ts`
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

## Communities (184 total, 52 thin omitted)

### Community 0 - "Button"
Cohesion: 0.06
Nodes (65): actionLabels, Item, Page, ClampText(), ApiError, formatWib(), getJson(), newKey() (+57 more)

### Community 1 - "monitor.tsx"
Cohesion: 0.08
Nodes (61): BatchCancellationDialog(), Batch, Installed, MarqueeDrag, overviewFilterRules, Page, Snapshot, OverviewMap() (+53 more)

### Community 2 - "bag-core/src/index.ts"
Cohesion: 0.10
Nodes (54): Context, dynamic, GET(), json(), mutate(), PATCH, POST, dynamic (+46 more)

### Community 3 - "ui-audit.spec.ts"
Cohesion: 0.29
Nodes (3): InventoryItem, actor, materials

### Community 4 - "consumables/app/api/[...path]/route.ts"
Cohesion: 0.19
Nodes (22): GET(), replay(), dateConditions(), documentDetail(), hecSuggestions(), listDocuments(), readResult(), searchMaterials() (+14 more)

### Community 5 - "notify.py"
Cohesion: 0.09
Nodes (29): env_value(), main(), now(), rclone(), save(), size(), base(), container() (+21 more)

### Community 6 - "Identity"
Cohesion: 0.06
Nodes (39): 8.1 Bagian baru dan yang berubah, closeAuthDb(), authSchema, closeBagDb(), bagSchema, canonicalReplacement(), createReplacement(), seedEquipment() (+31 more)

### Community 7 - "drawings-core/src/drawings.ts"
Cohesion: 0.07
Nodes (55): drawingsPermission(), canSeeRevision(), canSeeWip(), cleanOtherHacs(), DrawingAccessFacts, DrawingCreateInput, drawingCreateSchema, drawingFileName() (+47 more)

### Community 8 - "Desain: kompresi gambar Drawing Database ke WebP"
Cohesion: 0.14
Nodes (14): 1. Browser: kompresi sebelum upload, 4. Penyajian dan cache, 5. Batas jumlah gambar, 6. Infra, 7. Dokumentasi, Anti-goal (gagal walau secara teknis jalan), Desain, Desain: kompresi gambar Drawing Database ke WebP (+6 more)

### Community 9 - "consumables-core/src/index.ts"
Cohesion: 0.07
Nodes (29): date, docCols, DocumentConflict, header, hec, pickLine, qtyLine, requester (+21 more)

### Community 10 - "approval.ts"
Cohesion: 0.06
Nodes (29): IMAGE_MAX_PER_ITEM, ApprovalActionView, approvalDecisionSchema, ApprovalLevel, approvalPlanSchema, ApprovalStep, approverRoles, attachments (+21 more)

### Community 11 - "Application Theme Layouts"
Cohesion: 0.06
Nodes (45): inter, Layout(), metadata, inter, Layout(), metadata, inter, Layout() (+37 more)

### Community 12 - "integration/consumables.test.ts"
Cohesion: 0.16
Nodes (21): closeConsumablesDb(), consumablesSchema, listCategories(), materialDetail(), nextLocalMmid(), postMovement(), replay(), reconcile() (+13 more)

### Community 13 - "ref_node_fs"
Cohesion: 0.07
Nodes (24): verifier, args, args, capture(), compare(), databases, ephemeral, identifier() (+16 more)

### Community 14 - "drawings-core/src/yolo.ts"
Cohesion: 0.12
Nodes (42): mutate(), optionalYoloFlag(), getDrawingsPool(), requireUpload(), markNotificationsRead(), approvalActions, approvalSteps, audit (+34 more)

### Community 15 - "yolo.test.ts"
Cohesion: 0.09
Nodes (33): authWorkbenchTables, canManageApplicationStatus(), canManageYoloTarget(), isYoloAdmin(), isYoloEmail(), parseYesNoFlag(), parseYoloAdmins(), browseWorkbenchTable() (+25 more)

### Community 16 - "admin-helpers.ts"
Cohesion: 0.10
Nodes (27): AccessDraft, AccessDraftDiff, AdminKpis, AdminTab, adminYoloGet(), adminYoloPatch(), adminYoloPost(), AUDIT_ACTION_LABELS (+19 more)

### Community 17 - "0000_absent_thunderball.sql"
Cohesion: 0.18
Nodes (19): `catalog_imports`, `consumables_audit`, consumables_audit_time_idx, `inventory`, inventory_location_idx, `locations`, material_category_idx, `materials` (+11 more)

### Community 18 - "drawings-core/src/index.ts"
Cohesion: 0.11
Nodes (35): IMAGE_MAX_BYTES, IMAGE_MAX_INPUT_PIXELS, IMAGE_MAX_SIDE, IMAGE_PASSTHROUGH_MAX_BYTES, maxPdfBytes(), PDF_COMPRESS_MIN_SAVING_BYTES, PDF_COMPRESS_MIN_SAVING_RATIO, PDF_IMAGE_MAX_MAX_SIDE (+27 more)

### Community 19 - "requests.ts"
Cohesion: 0.12
Nodes (38): drawingsRole(), canSeeRequest(), drafterDecisionSchema, hac, id, requestCancelSchema, requestCreateSchema, RequestDetail (+30 more)

### Community 20 - "integration/drawings-files.test.ts"
Cohesion: 0.09
Nodes (14): dynamic, GET(), storageConfig(), cache, closeDrawingsDb(), create(), getDrawingsDb(), drawingsDatabaseReady() (+6 more)

### Community 21 - "pdf-viewer-core.tsx"
Cohesion: 0.13
Nodes (21): dependencies, next@16.4.6, pdfjs-dist@6.4.299, @plant/contracts@workspace:*, @plant/drawings-core@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1 (+13 more)

### Community 22 - "routes.rs"
Cohesion: 0.11
Nodes (22): ApiError, BadRequest, Internal, NotFound, PayloadTooLarge, Unauthorized, Unavailable, Unprocessable (+14 more)

### Community 23 - "FsStorage"
Cohesion: 0.10
Nodes (15): 2. Server: periksa, konversi bila perlu, buat thumbnail, assertKey(), ByteRange, createStorage(), FsStorage, getStorage(), S3Storage, storageKey() (+7 more)

### Community 24 - "picklist.tsx"
Cohesion: 0.05
Nodes (91): AddToOrder(), availabilityChips, CatalogEnrollSearch(), conversionSummary(), countLabels, editableDecimal(), EnrollmentSheet(), get() (+83 more)

### Community 25 - "drawings/app/api/[...path]/route.ts"
Cohesion: 0.07
Nodes (30): dynamic, GET(), Context, directory(), dynamic, GET(), imageVariant(), json() (+22 more)

### Community 26 - "drawings-import-legacy.ts"
Cohesion: 0.10
Nodes (15): RFC-4180, legacyCreateSchema, fieldsSchema, legacyImportKey(), LegacyImportOutcome, LegacyImportRow, legacyImportRow(), parseCsv() (+7 more)

### Community 27 - "Repository Automation Scripts"
Cohesion: 0.06
Nodes (32): scripts, bootstrap, brand:generate, build, check:export, consumables:import, consumables:import-naming, consumables:import-r22 (+24 more)

### Community 28 - "drawings.spec.ts"
Cohesion: 0.13
Nodes (8): 5. Data dan aturan bisnis, json(), operator, people, Person, png, suffix, version()

### Community 29 - "platform.test.ts"
Cohesion: 0.12
Nodes (23): dynamic, POST(), dynamic, GET(), dynamic, GET, handler(), PATCH (+15 more)

### Community 30 - "consumables-ui.spec.ts"
Cohesion: 0.15
Nodes (5): StockDashboard, actor, temporary, types, year

### Community 31 - "environment"
Cohesion: 0.16
Nodes (16): command, depends_on, environment, image, networks, profiles, AUTH_DATABASE_URL, AUTH_MIGRATION_DATABASE_URL (+8 more)

### Community 32 - "UI Refresh Brief v2"
Cohesion: 0.12
Nodes (20): BrandLogo artwork pipeline, Identitas TQ-CMMS, Application context sidebar navigation, Perbaikan sidebar dan dashboard Consumables, Proportional count chart and compact Portal, Accessible design tokens, Portal and Consumables UI audit, Momentum-aware drawer gestures (+12 more)

### Community 33 - "Continuous Integration Validation"
Cohesion: 0.07
Nodes (28): BASE_SHA, BEFORE_SHA, EVENT_NAME, GIT_REF, SPECS, jobs, validate, name (+20 more)

### Community 34 - "monitor.tsx"
Cohesion: 0.09
Nodes (49): BulkSelection(), BulkSelectionForm(), Props, BagMonitor(), addPositions(), cellKey(), dismiss(), focus() (+41 more)

### Community 35 - "server/src/index.ts"
Cohesion: 0.06
Nodes (54): actionLabels, AuditList(), Event, Audit(), dynamic, BagFilter(), dynamic, dynamic (+46 more)

### Community 36 - "files.ts"
Cohesion: 0.12
Nodes (24): RFC-5987, 1. Bacaan Wajib Sebelum Menulis Kode, Task 4: Simpan hasil konversi dan thumbnail, Task 5: Penyajian thumbnail dan cache gambar, 3. Skema, Kondisi saat ini, Body, cleanupStagedFiles() (+16 more)

### Community 37 - "package.json"
Cohesion: 0.10
Nodes (20): devDependencies, @aws-sdk/client-s3@3.1160.0, @cantoo/pdf-lib@2.11.1, @playwright/test@1.64.1, prettier@3.9.10, sharp@0.35.5, tsx@4.23.15, @types/node@22.19.19 (+12 more)

### Community 38 - "AppError"
Cohesion: 0.16
Nodes (37): 9. Pitfall Teknis & Invarian Wajib Diingat, 3. Aturan Keras, canSeeDrawing(), makerIds(), nextStatus(), AppError, approverCandidates(), attachImages() (+29 more)

### Community 39 - "Bag Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/bag-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 40 - "Consumables Application Dependencies"
Cohesion: 0.10
Nodes (24): dependencies, next@16.4.6, @plant/consumables-core@workspace:*, @plant/contracts@workspace:*, @plant/server@workspace:*, @plant/ui@workspace:*, react@19.3.1, react-dom@19.3.1 (+16 more)

### Community 41 - "insights.ts"
Cohesion: 0.11
Nodes (32): 1. Temuan dari screenshot dan source, 2. Tata letak baru, 3.0 Grafik pemasangan, 3.10 Kartu Equipment bawah, 3.11 Format angka, 3.1 KPI rail, 3.2 Banner "Belum tercatat", 3.4 Kompartemen paling kritis (menggantikan "Satu batch, banyak posisi") (+24 more)

### Community 42 - "unit/drawings-files.test.ts"
Cohesion: 0.15
Nodes (22): fileNameFromHeader(), requireContentType(), assertStampable(), clampText(), formatStampTime(), invalid(), normalizeRotation(), parsePdfDocument() (+14 more)

### Community 43 - "db"
Cohesion: 0.18
Nodes (15): DrawingsDashboard, NotificationItem, listTasks(), DirectoryPerson, otherHacLike(), counts(), drawingsDashboard(), drawingsDiscovery() (+7 more)

### Community 44 - "auth-core/src/yolo.ts"
Cohesion: 0.14
Nodes (35): Context, dynamic, GET(), json(), mutate(), PATCH, POST, requireYoloHeader() (+27 more)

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
Nodes (21): condition, depends_on, image, init, networks, restart, depends_on, depends_on (+13 more)

### Community 50 - "Consumable Room v1.1 R22"
Cohesion: 0.11
Nodes (23): R22 document API, R22 Work Area Stock and Loans API, Audit baseline Plant Area System, Legacy Vinext Cloudflare D1 export, Consumable Room v1.1 R22, Fixed point atomic stock documents, HAC SAC and mandatory Cost Center, Picklist K3 auto enrollment (+15 more)

### Community 51 - "auth-core/src/index.ts"
Cohesion: 0.10
Nodes (31): getAuthDb(), assertCanManageYoloTarget(), auditEntry(), authAudit(), AuthAuditQuery, changePassword(), createUser(), decodeGrant() (+23 more)

### Community 52 - "index.tsx"
Cohesion: 0.04
Nodes (73): ChangePassword(), dynamic, LoginForm(), PasswordForm(), dynamic, Login(), Loading(), Loading() (+65 more)

### Community 53 - "consumables-core/src/yolo.ts"
Cohesion: 0.17
Nodes (36): Context, dynamic, json(), mutate(), PATCH, POST, rawJson(), getConsumablesPool() (+28 more)

### Community 54 - "Compose Runtime Services"
Cohesion: 0.10
Nodes (19): image, init, networks, restart, name, networks, gateway, private (+11 more)

### Community 55 - "test-gateway-recovery.ts"
Cohesion: 0.24
Nodes (8): actor, compose, docker(), inspect(), names, run, sentinels, services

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
Cohesion: 0.32
Nodes (12): APP, build, build, args, context, dockerfile, target, build (+4 more)

### Community 60 - "Auth Core Dependencies"
Cohesion: 0.16
Nodes (15): dependencies, better-auth@1.7.12, drizzle-orm@0.45.4, mysql2@3.24.6, @plant/contracts@workspace:*, exports, ./schema, better-auth (+7 more)

### Community 61 - "Shared TypeScript Configuration"
Cohesion: 0.12
Nodes (15): compilerOptions, allowImportingTsExtensions, esModuleInterop, jsx, lib, module, moduleResolution, noEmit (+7 more)

### Community 62 - "admin-helpers.test.ts"
Cohesion: 0.20
Nodes (10): computeAdminKpis(), diffAccessDraft(), draftFromUser(), filterUsers(), formatAuditDetails(), formatAuditTarget(), roleLabelForApp(), summarizeUserGrants() (+2 more)

### Community 63 - "Nginx Service Routing"
Cohesion: 0.13
Nodes (15): condition, condition, bag-filter, consumables, drawings, portal, condition, depends_on (+7 more)

### Community 64 - "Plant Area System v2"
Cohesion: 0.16
Nodes (27): Panduan pembatalan record Bag Filter, Setup development MacBook, Native Mac development setup, Migrasi database lokal ke VPS, Portable schema and data fingerprint, Single writer database cutover, Pengembangan lokal sampai pembaruan VPS, CI verified full SHA release (+19 more)

### Community 65 - "cache.rs"
Cohesion: 0.12
Nodes (10): a_hit_refreshes_recency(), atomic_write_and_single_flight(), Cache, collect(), evict(), eviction_removes_least_recently_used_first(), file(), Flight (+2 more)

### Community 66 - "Prompt lanjutan: font Inter, Portal yang siap bertambah aplikasi, dan posisi menu header"
Cohesion: 0.12
Nodes (16): 0. Konteks dan prioritas acuan, 1. Keputusan font: self-host Inter, 2. Masalah kecil yang terlihat di screenshot setelah Codex, 3. Portal: hub yang tenang tapi berisi, dan siap untuk aplikasi baru, 4. Posisi menu header di desktop ("Aktivitas aplikasi" dan Akun), 5. Urutan kerja dan laporan, Implementasi, Keputusan (+8 more)

### Community 67 - "UserDetailSheet"
Cohesion: 0.22
Nodes (13): adminPost(), appDisplayName(), ApplicationsPanel(), toggleApp(), UserDetailSheet(), confirmDiscardIfDirty(), handleClose(), handleInspectAudit() (+5 more)

### Community 68 - "drawings-ops"
Cohesion: 0.14
Nodes (14): depends_on, mysql, depends_on, image, networks, profiles, volumes, command (+6 more)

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
Cohesion: 0.24
Nodes (14): environment, environment, DRAWINGS_DATABASE_URL, DRAWINGS_MAX_PDF_MB, DRAWINGS_PDF_COMPRESSION, DRAWINGS_RENDERER_URL, DRAWINGS_S3_ACCESS_KEY_ID, DRAWINGS_S3_BUCKET (+6 more)

### Community 74 - "MySQL Credential Configuration"
Cohesion: 0.15
Nodes (13): AUTH_DB_PASSWORD, BAG_DB_PASSWORD, CONSUMABLES_DB_PASSWORD, DRAWINGS_DB_PASSWORD, MYSQL_ROOT_HOST, MYSQL_ROOT_PASSWORD, command, environment (+5 more)

### Community 75 - "renderer.ts"
Cohesion: 0.11
Nodes (26): 6.1 `packages/drawings-core/src/renderer.ts` & `index.ts`, 6.2 Gatekeeper Route Handler (`apps/drawings/app/api/[...path]/route.ts`), 6. Spesifikasi Backend Gatekeeper (`packages/drawings-core/` & `apps/drawings/`), FileRow, call(), discard(), ensureDocumentInRenderer(), rendererBaseUrl() (+18 more)

### Community 76 - "contracts/src/index.ts"
Cohesion: 0.06
Nodes (47): 3.3 Kepatuhan WO (menggantikan "Cakupan pemasangan"), 3.6 Beban umur kritis per equipment (menggantikan "Per equipment"), 3.7 Spotlight "Prioritas tertinggi", AppId, bagAgeIntervalDays, BagAgeLoad, BagBrand, bagBrands (+39 more)

### Community 77 - "PRD Plant Area System v2"
Cohesion: 0.17
Nodes (10): Kontrak API v2, Idempotent Bag Filter batches, Session identity and exact origin, Whole batch cancellation, Active installation age and yearly replacements, PRD Plant Area System v2, Six equipment coordinate catalog, Global Constraints (+2 more)

### Community 78 - "Container Health Checks"
Cohesion: 0.51
Nodes (13): healthcheck, healthcheck, healthcheck, healthcheck, healthcheck, interval, retries, start_period (+5 more)

### Community 79 - "environment"
Cohesion: 0.30
Nodes (16): environment, environment, environment, ALLOW_PORTAL_ADMIN_APP_STATUS, AUTH_INTERNAL_URL, AUTH_SECRET, BAG_DATABASE_URL, CONSUMABLES_DATABASE_URL (+8 more)

### Community 80 - "r22-manual-import.ts"
Cohesion: 0.08
Nodes (36): dynamic, GET(), CsvRow, parseCsvTable(), cache, create(), getConsumablesDb(), importCatalog() (+28 more)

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

### Community 85 - "create-user-sheet.tsx"
Cohesion: 0.28
Nodes (5): buildCredentialCopyText(), generateTemporaryPassword(), randomIndex(), CreatedAccount, CreateUserSheet()

### Community 86 - "Consumables TypeScript Configuration"
Cohesion: 0.20
Nodes (9): compilerOptions, allowJs, incremental, jsx, plugins, exclude, extends, include (+1 more)

### Community 87 - "compressImage"
Cohesion: 0.47
Nodes (7): compressedName(), compressImage(), encode(), fitWithin(), keepOriginal(), add(), Task 6: Kompresi di browser dan thumbnail di UI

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
Cohesion: 0.11
Nodes (23): Review Focus, Task 1: Batas 10 gambar dan 25 MB, Task 2: Aturan murni gambar dan key thumbnail, Task 3: Pemrosesan gambar dengan sharp, Task 7: Anggaran container, build image, dokumentasi, Pengujian, createImageSlots(), defaultSlots (+15 more)

### Community 92 - "0000_amazing_impossible_man.sql"
Cohesion: 0.27
Nodes (11): account_user_idx, `accounts`, `app_grants`, `applications`, `auth_audit`, auth_audit_time_idx, `login_attempts`, session_user_idx (+3 more)

### Community 93 - "pdf-tile-viewer.tsx"
Cohesion: 0.13
Nodes (27): Anchor, clampScale(), Failure, failures, FALLBACK_STATUSES, genericFailure, PdfTileViewer(), PdfTileViewerProps (+19 more)

### Community 94 - "Panduan agen untuk Plant Area System v2"
Cohesion: 0.22
Nodes (9): Agen di VPS produksi, Artefak Graphify bersama, Cakupan graph proyek, Dokumentasi library dan platform, Konteks proyek, Memakai Graphify pada sesi baru, Panduan agen untuk Plant Area System v2, Steps (+1 more)

### Community 95 - "Database Migration Containers"
Cohesion: 0.22
Nodes (9): entrypoint, environment, image, networks, restart, volumes, MYSQL_HOST, MYSQL_PWD (+1 more)

### Community 96 - "dev.ts"
Cohesion: 0.14
Nodes (27): project(), record(), rubberband(), Sample, shouldDismiss(), spring(), velocity(), move() (+19 more)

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
Cohesion: 0.10
Nodes (17): Gejala umum, Insiden, Migrasi gagal, Perubahan tak dikenal di server, Urutan pertama, 1. Akun dan workspace, 2. Izin, 3. Sesi terjadwal (+9 more)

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
Cohesion: 0.11
Nodes (18): 5.1 Struktur Direktori Target, 5.2 Dependensi Crate (`Cargo.toml`), 5.3 Multi-Stage `Dockerfile`, 5.4 Konfigurasi Environment (`src/config.rs`), 5.5 Keamanan & Validasi Input (`src/auth.rs`), 5.6 Piramida Tile & Geometri (`src/pyramid.rs`), 5.7 PDFium Worker Thread & Rendering (`src/pdf.rs`), 5.8 Disk Cache & Singleflight (`src/cache.rs`) (+10 more)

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
Cohesion: 0.13
Nodes (13): activeAgeSummary(), drawingsRoles, ageStops, appCatalog, bagAgeScaleDays, dataTextTone(), relativeLuminance(), actor (+5 more)

### Community 141 - "ref_node_path"
Cohesion: 0.08
Nodes (16): config, config, config, config, config, app, marker, require (+8 more)

### Community 163 - "Drawing Database — Server-Side Adaptive Tiling PDF Viewer (Rust Sidecar MVP PRD)"
Cohesion: 0.12
Nodes (16): 10. Kriteria Penerimaan & Checklist Verifikasi, 1. Ringkasan Eksekutif & Masalah, 2. Tujuan, Non-Goal, dan Anti-Goal, 3. Keputusan Desain yang Sudah Dikunci, 4. Arsitektur Sistem & Alur Data, 7.2 `apps/drawings/app/pdf-toolbar.tsx` & Perubahan Toolbar Mobile, 7.3 `apps/drawings/app/pdf-tile-viewer.tsx`, 7.4 Routing & Pemilih Viewer (`pdf-viewer.tsx` & Pemanggil) (+8 more)

### Community 164 - "drawings-core/src/support.ts"
Cohesion: 0.18
Nodes (15): IDEMPOTENCY_KEY, notificationReadSchema, auditList(), drawingTimeline(), toTimeline(), listNotifications(), NotificationInput, toItem() (+7 more)

### Community 165 - "auth.rs"
Cohesion: 0.26
Nodes (6): require_token(), sha256_validation(), token_comparison(), TOKEN_HEADER, token_matches(), valid_sha256()

### Community 166 - "batch-cancellation.tsx"
Cohesion: 0.28
Nodes (10): BatchRecord, CancellationNotice(), CoordinateHistory(), TimelineItem, HistoryActions, HistoryItem, BatchCancellation, BatchStatus (+2 more)

### Community 167 - "drawings-renderer"
Cohesion: 0.15
Nodes (13): environment, image, init, networks, restart, volumes, CACHE_DIR, MAX_PDF_BYTES (+5 more)

### Community 168 - "main.rs"
Cohesion: 0.21
Nodes (5): healthcheck(), main(), serve(), shutdown(), router()

### Community 169 - "config.rs"
Cohesion: 0.24
Nodes (6): Config, config(), defaults_follow_the_prd(), MIB, rejects_missing_or_short_token_and_bad_numbers(), TOKEN

### Community 171 - "contracts/src/drawings.ts"
Cohesion: 0.17
Nodes (11): DrawingsAction, drawingsActions, DrawingsGrant, DrawingsNavItem, drawingsPermissions, DrawingsPermissionValue, DrawingsRole, drawingsRoleDescriptions (+3 more)

### Community 172 - "masters.ts"
Cohesion: 0.25
Nodes (10): masterCreateSchema, masterUpdateSchema, createMaster(), labels, listMasters(), requireAdmin(), tables, toItem() (+2 more)

### Community 173 - "identityForCookie"
Cohesion: 0.33
Nodes (7): dynamic, GET(), dynamic, GET(), appDirectory(), identityForCookie(), verifyInternal()

### Community 174 - "consumables.spec.ts"
Cohesion: 0.29
Nodes (6): admin, materials, post(), roleUsers, save(), suffix

### Community 176 - "Backup, offsite, restore"
Cohesion: 0.33
Nodes (6): Backup, offsite, restore, Backup sesuai permintaan, Offsite, Pemulihan sebenarnya, Restore drill (target terpisah), Yang dibuat sidecar `backup`

### Community 178 - "scripts"
Cohesion: 0.40
Nodes (5): scripts, build, dev, start, typecheck

### Community 179 - "applications-panel.tsx"
Cohesion: 0.40
Nodes (4): ManagedApplication, ManagedUser, RELEASED_APP_IDS, ReleasedAppId

### Community 180 - "consumables"
Cohesion: 0.40
Nodes (5): image, init, networks, restart, consumables

## Ambiguous Edges - Review These
- `project()` → `verifyIsolatedRuntime()`  [AMBIGUOUS]
  scripts/smoke-dev.ts · relation: indirect_call

## Knowledge Gaps
- **57 isolated node(s):** `RFC-5987`, `drawings-renderer`, `Busy`, `BadPdf`, `Preview` (+52 more)
  These have ≤1 connection - possible missing edges or undocumented components. (Counts symbols only; 1195 node(s) total have ≤1 connection when file, concept and rationale nodes are included.)
- **52 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `AppError` connect `AppError` to `Button`, `bag-core/src/index.ts`, `consumables/app/api/[...path]/route.ts`, `Identity`, `drawings-core/src/drawings.ts`, `ref_node_assert`, `consumables-core/src/index.ts`, `approval.ts`, `integration/consumables.test.ts`, `drawings-core/src/yolo.ts`, `yolo.test.ts`, `drawings-core/src/index.ts`, `requests.ts`, `integration/drawings-files.test.ts`, `FsStorage`, `picklist.tsx`, `drawings/app/api/[...path]/route.ts`, `drawings-import-legacy.ts`, `platform.test.ts`, `server/src/index.ts`, `files.ts`, `drawings-core/src/support.ts`, `insights.ts`, `unit/drawings-files.test.ts`, `db`, `auth-core/src/yolo.ts`, `identityForCookie`, `masters.ts`, `auth-core/src/index.ts`, `consumables-core/src/yolo.ts`, `renderer.ts`, `contracts/src/index.ts`, `r22-manual-import.ts`, `images.ts`, `Panduan agen untuk Plant Area System v2`, `Q: `packages/ui/src/tokens.css` seharusnya jangan dilewati. lalu docs\testing dan `AppError` apakah itu penting sehingga harus dimasukkan dalam graph?`?**
  _High betweenness centrality (0.090) - this node is a cross-community bridge._
- **Are the 6 inferred relationships involving `AppError` (e.g. with `Cakupan graph proyek` and `15.2 Bacaan wajib sebelum menulis kode`) actually correct?**
  _`AppError` has 6 INFERRED edges - model-reasoned connections that need verification._
- **What connects `RFC-5987`, `drawings-renderer`, `Busy` to the rest of the system?**
  _57 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `Button` be split into smaller, more focused modules?**
  _Cohesion score 0.057631257631257635 - nodes in this community are weakly interconnected._
- **Why does `@playwright/test` connect `auth-core/src/index.ts` to `ui-audit.spec.ts`, `package.json`, `Identity`, `ref_node_fs`, `consumables.spec.ts`, `test-gateway-recovery.ts`, `package.json`, `drawings.spec.ts`, `consumables-ui.spec.ts`?**
  _High betweenness centrality (0.026) - this node is a cross-community bridge._
- **Should `monitor.tsx` be split into smaller, more focused modules?**
  _Cohesion score 0.0822267620020429 - nodes in this community are weakly interconnected._

### Low-confidence Hints
_AMBIGUOUS edges — the extractor was unsure. Verify before acting on these._

- **What is the exact relationship between `project()` and `verifyIsolatedRuntime()`?**
  _Edge tagged AMBIGUOUS (relation: indirect_call) - confidence is low._