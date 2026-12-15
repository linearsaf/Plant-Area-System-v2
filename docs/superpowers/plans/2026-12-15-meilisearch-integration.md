# Integrasi Meilisearch & Admin Settings — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mengintegrasikan Meilisearch (`getmeili/meilisearch:v1.60.1`) sebagai mesin pencari sekunder untuk Consumable Room R22, Drawing Control, dan Global Quick Search (`Ctrl/Cmd+K`) di Portal, lengkap dengan sinkronisasi transaksional berbasis outbox, fallback otomatis ke PostgreSQL, serta halaman pengaturan Admin di `/admin?tab=search`.

**Architecture:** Container resmi `getmeili/meilisearch` berjalan di jaringan internal Docker `private` dan diakses server-side oleh `portal`, `consumables`, dan `drawings` melalui package bersama `@plant/search-core` (`meilisearch@0.64.0`). Mutasi pada `plant_consumables` dan `plant_drawings` menulis antrean `search_outbox` secara atomik dalam transaksi Drizzle lalu dikirim oleh in-process batch flusher, sementara konfigurasi Admin disimpan di `plant_auth.search_settings` dan operasi reindex lintas layanan dipicu melalui endpoint `/internal/search/*` berproteksi `X-Plant-Service-Token` + PostgreSQL advisory lock.

**Tech Stack:** Node.js 26.12.1, pnpm 12.14.0, Next.js 16.4.6, React 19.3.1, TypeScript 5.9.3, Drizzle ORM 0.45.4, PostgreSQL 18, `meilisearch@0.64.0`, `getmeili/meilisearch:v1.60.1`, Zod 4, `node:test` via `tsx`, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-15-meilisearch-integration-design.md](../specs/2026-12-15-meilisearch-integration-design.md)

## Global Constraints

- **Lingkup Fase 1:** Hanya mengindeks `consumables_materials`, `consumables_documents`, `drawings`, dan `drawings_requests`; tanpa ekstraksi teks isi PDF dan tanpa mengindeks Bag Filter / Compressed Air.
- **Keamanan & batas jaringan:** Meilisearch hanya di jaringan `private` (`MEILI_ENV=production`, `MEILI_NO_ANALYTICS=true`, `MEILISEARCH_MASTER_KEY` ≥ 16 byte); tidak pernah diekspos ke browser atau Nginx publik. Seluruh filter string wajib melalui `quoteMeiliString()`.
- **Kunci keamanan skema:** `filterableAttributes` dan `sortableAttributes` dikunci di `@plant/search-core` dan read-only di UI Admin agar kesalahan konfigurasi tidak pernah membocorkan data lintas RBAC.
- **Ketepatan kode pabrik:** `typoTolerance.disableOnNumbers: true` default aktif; `disableOnAttributes` mencakup field kode (`mmid`, `rack`, `number`, `wo`, `hec`, `reservationNo`, `costCenter`, `hac`, `otherHacs`). `minWordSizeForTypos` default `{ oneTypo: 4, twoTypos: 8 }` (rentang `oneTypo`: `3–10`, `twoTypos`: `6–20`, `twoTypos >= oneTypo`).
- **Batas kamus & query:** Maksimal `250` grup sinonim per indeks; `searchCutoffMs` default `250` (`50–2000`); `queryTimeoutMs` default `800` (`200–3000`); `pagination.maxTotalHits` default `1000` (`100–5000`); circuit breaker membuka 15 detik setelah 3 kegagalan query beruntun.
- **Soft dependency:** `/health/ready` seluruh aplikasi tetap `200 OK` saat Meilisearch mati atau lambat; query fallback otomatis ke PostgreSQL (`pg_trgm`/`LIKE`).
- **Anggaran VPS (`infra/deploy/compose.vps.yaml`):** `meilisearch` `mem_limit: 512m`, `cpus: 0.5`, `MEILI_MAX_INDEXING_MEMORY: 192Mb`, `MEILI_MAX_INDEXING_THREADS: 1`; `search-ops` `mem_limit: 512m`, `cpus: 0.5`. Healthcheck memakai `wget --no-verbose --tries=1 --spider http://127.0.0.1:7700/health || exit 1` (image Alpine tidak punya `curl`).
- **Kompatibilitas transfer:** Tabel `search_outbox` dan `search_settings` bersifat PostgreSQL-only dan wajib dikecualikan dari pemeriksaan tabel sumber MySQL di `scripts/postgres-transfer.ts`.
- **UI & bahasa:** Semua teks UI, label, dan pesan error memakai Bahasa Indonesia sesuai gaya repo. Saat mengerjakan Task 7 (`search-panel.tsx`), wajib memuat dan mengikuti skill `antislop`, `antislop-ui`, `antislop-copywriting`, dan `antislop-human`.
- **Kerapian build:** `apps/{portal,consumables,drawings}/next.config.ts` wajib mencantumkan `'@plant/search-core'` di `transpilePackages`. Tidak boleh mencetak secret/key ke log atau stdout.

## Review Focus

1. **Scope & filter injection across roles:** Query berisi kutip/operator (`" OR voided = true`, nama user berkutip) tidak pernah membocorkan drawing WIP orang lain, drawing void ke non-admin, atau request di luar cakupan `requestScopes(actor)`. → test `filter builders escape quotes and enforce every drawings and consumables role` (Task 1) & `GET /api/search respects role scope and resists filter injection` (Task 10).
2. **No 1-digit typo false match on plant codes:** Mencari `561-BF-01` atau MMID `10045678` tidak memunculkan `562-BF-01` atau `10045679`, sementara typo deskriptif (`"bering"`) dan sinonim (`"laher"`) tetap cocok ke `"Bearing"`. → test `strict code matching rejects single-digit typos while synonyms and descriptive typos match` (Task 10).
3. **Live stock hydration after `consume`:** Setelah stok material menjadi `0`, `listInventory?q=...&availability=available` langsung tidak mengembalikan material tersebut meski dokumen Meilisearch tidak menyimpan `quantity`. → test `listInventory hydrates live availability after stock drops to zero` (Task 10).
4. **Degradation & outbox recovery when Meilisearch stops:** Saat Meilisearch mati/timeout, `/health/ready` tetap 200, query fallback ke PG <1 dtk, mutasi menulis `search_outbox`, dan saat Meilisearch pulih antrean tersinkron bersih. → test `outbox queues while search engine is unreachable and drains on recovery` (Task 10).
5. **Admin settings persistence & RBAC lock:** Perubahan setting dari Admin tercatat di `auth_audit`, langsung diterapkan ke Meilisearch, tetap bertahan setelah `pnpm search:reindex`, non-`portalAdmin` ditolak `403`, `/internal/search/*` menolak token salah dengan `401/403`, dan `filterableAttributes` tidak dapat dimodifikasi lewat payload API. → test `admin search settings persist across reindex and enforce authorization` (Task 6 & Task 10).
6. **Transfer & ops monitoring compatibility:** Penambahan `search_settings`/`search_outbox` dan service `meilisearch`/`search-ops` tidak merusak `pnpm db:postgres:test`, `health-check.test.py`, atau `tests/unit/e2e-selection.test.ts`. → verifikasi pada Task 2, Task 9, dan Task 10.

---

### Task 1: Package bersama `@plant/search-core`

**Files:**

- Create: `packages/search-core/package.json`
- Create: `packages/search-core/src/index.ts`
- Create: `packages/search-core/src/config.ts`
- Create: `packages/search-core/src/synonyms.ts`
- Create: `packages/search-core/src/settings-schema.ts`
- Create: `packages/search-core/src/indexes.ts`
- Create: `packages/search-core/src/filters.ts`
- Create: `packages/search-core/src/outbox.ts`
- Modify: `package.json` (tambah `"@plant/search-core": "workspace:*"` di root dependencies agar script `tsx` & tests dapat mengimpor), `pnpm-lock.yaml` via `pnpm install`
- Test: `tests/unit/search-core.test.ts`

**Interfaces:**

- Produces (diekspor dari `@plant/search-core`):
  - `SEARCH_INDEXES = { materials: 'consumables_materials', stockDocuments: 'consumables_documents', drawings: 'drawings', drawingRequests: 'drawings_requests' } as const`
  - `type SearchIndexName = (typeof SEARCH_INDEXES)[keyof typeof SEARCH_INDEXES]`
  - `type SearchConfig = { url: string; apiKey: string } | null`
  - `readSearchConfig(env?: NodeJS.ProcessEnv): SearchConfig`
  - `getSearchClient(kind: 'query' | 'sync', config?: SearchConfig, timeoutMs?: number): Meilisearch | null`
  - `createCircuitBreaker(opts?: { threshold?: number; openMs?: number })` → `{ canRequest(): boolean; recordSuccess(): void; recordFailure(): void; snapshot(): { open: boolean; failures: number; openUntil: number } }`
  - `searchSettingsSchema` (Zod), `type SearchSettingsConfig`, `defaultSearchSettings(): SearchSettingsConfig`, `compileSynonymsToMeiliMap(entries: SynonymEntry[]): Record<string, string[]>`
  - `buildMeiliIndexSettings(index: SearchIndexName, config: SearchSettingsConfig): Settings` (menggabungkan `config` dengan `filterableAttributes` & `sortableAttributes` yang dikunci)
  - `ensureIndexesConfigured(client: Meilisearch, config?: SearchSettingsConfig): Promise<void>`
  - `reindexAtomic<T extends Record<string, unknown>>(client: Meilisearch, index: SearchIndexName, docs: T[], config?: SearchSettingsConfig, batchSize?: number): Promise<{ indexed: number }>`
  - `quoteMeiliString(value: string): string`, `joinMeiliFilters(parts: (string | null | undefined)[]): string | undefined`
  - `consumablesMaterialFilter(opts: { includeInactive?: boolean; category?: string | null; inStockOnly?: boolean; criticalOnly?: boolean }): string | undefined`
  - `consumablesDocumentFilter(actor: Identity, opts?: { type?: string | null; reservationNo?: string | null; fromMs?: number; toMs?: number }): string`
  - `drawingsVisibilityFilter(actor: Identity, opts?: { tab?: LibraryTab | 'discovery'; disciplineId?: string | null; ownerId?: string | null; ownerName?: string | null; workStatus?: string | null; revisionNo?: string | null; fromMs?: number; toMs?: number }): string`
  - `drawingRequestsVisibilityFilter(actor: Identity, opts?: { scope?: RequestScope | 'discovery'; status?: string | null }): string | null`
  - `encodeSearchCursor(offset: number): string`, `decodeSearchCursor(raw: string | null): number | null`
  - `searchOutboxColumns`, `createOutboxFlusher(...)` → `{ scheduleFlush(): void; flushNow(): Promise<number>; stop(): void }`

- [ ] **Step 1: Tulis unit test gagal di `tests/unit/search-core.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SEARCH_INDEXES,
  buildMeiliIndexSettings,
  compileSynonymsToMeiliMap,
  createCircuitBreaker,
  decodeSearchCursor,
  defaultSearchSettings,
  drawingRequestsVisibilityFilter,
  drawingsVisibilityFilter,
  encodeSearchCursor,
  quoteMeiliString,
  readSearchConfig,
  searchSettingsSchema,
} from '@plant/search-core';

test('readSearchConfig returns null when MEILISEARCH_URL is empty', () => {
  assert.equal(readSearchConfig({ MEILISEARCH_URL: '   ', MEILISEARCH_MASTER_KEY: 'x'.repeat(16) }), null);
  assert.deepEqual(
    readSearchConfig({
      MEILISEARCH_URL: 'http://meilisearch:7700/',
      MEILISEARCH_MASTER_KEY: 'secret-key-123456',
    }),
    { url: 'http://meilisearch:7700', apiKey: 'secret-key-123456' },
  );
});

test('defaultSearchSettings keeps numeric/code typo protection and compiles bidirectional synonyms', () => {
  const cfg = defaultSearchSettings();
  const parsed = searchSettingsSchema.parse(cfg);
  const matSettings = buildMeiliIndexSettings(SEARCH_INDEXES.materials, parsed);
  assert.equal(matSettings.typoTolerance?.disableOnNumbers, true);
  assert.ok(matSettings.typoTolerance?.disableOnAttributes?.includes('mmid'));
  assert.deepEqual(matSettings.filterableAttributes, [
    'active',
    'critical',
    'category',
    'inStock',
    'inventoryActive',
  ]);

  const compiled = compileSynonymsToMeiliMap([
    { terms: ['bearing', 'laher', 'laker'], bidirectional: true },
    { terms: ['bf', 'bag filter'], bidirectional: false },
  ]);
  assert.deepEqual(compiled.bearing, ['laher', 'laker']);
  assert.deepEqual(compiled.laher, ['bearing', 'laker']);
  assert.deepEqual(compiled.bf, ['bag filter']);
  assert.equal(compiled['bag filter'], undefined);
});

test('quoteMeiliString escapes quotes and backslashes; visibility filters enforce scope per role', () => {
  assert.equal(quoteMeiliString('a"b\\c'), '"a\\"b\\\\c"');
  const viewer = {
    id: 'u-1',
    name: 'Viewer "A"',
    email: 'v@example.test',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'drawings' as const, role: 'viewer' as const }],
  };
  assert.equal(
    drawingsVisibilityFilter(viewer, { tab: 'discovery' }),
    'voided = false AND hasReleased = true',
  );
  assert.throws(() => drawingsVisibilityFilter(viewer, { tab: 'void' }));

  const drafter = { ...viewer, grants: [{ appId: 'drawings' as const, role: 'drafter' as const }] };
  assert.equal(
    drawingsVisibilityFilter(drafter, { tab: 'wip' }),
    'voided = false AND hasWip = true AND ownerId = "u-1"',
  );
  assert.equal(
    drawingRequestsVisibilityFilter(drafter, { scope: 'discovery' }),
    '(requesterId = "u-1" OR drafterId = "u-1")',
  );
});

test('circuit breaker opens after threshold and search cursor round-trips', () => {
  let now = 1000;
  const cb = createCircuitBreaker({ threshold: 3, openMs: 15_000, now: () => now });
  assert.equal(cb.canRequest(), true);
  cb.recordFailure();
  cb.recordFailure();
  assert.equal(cb.canRequest(), true);
  cb.recordFailure();
  assert.equal(cb.canRequest(), false);
  now += 15_001;
  assert.equal(cb.canRequest(), true);

  const cur = encodeSearchCursor(50);
  assert.equal(decodeSearchCursor(cur), 50);
  assert.equal(decodeSearchCursor('not-valid'), null);
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL karena package `@plant/search-core` belum ada.

- [ ] **Step 3: Implementasi `@plant/search-core` dan instal dependency `meilisearch@0.64.0`**

1. Buat `packages/search-core/package.json` dengan `"meilisearch": "0.64.0"`, `"@plant/contracts": "workspace:*"`, `"drizzle-orm": "0.45.4"`, `"zod": "^4.0.0"` (sesuai versi zod di workspace — salin versi exact dari `packages/contracts/package.json`), serta exports `.`, `./filters`, `./outbox`.
2. Tambah `"@plant/search-core": "workspace:*"` ke root `package.json`, jalankan `pnpm install`.
3. Implementasikan `config.ts`, `synonyms.ts`, `settings-schema.ts` (validasi whitelist field per indeks, batas ≤ 250 grup sinonim, preset `rankingRules` `'standard' | 'exactness'`, `searchCutoffMs`, `queryTimeoutMs`, `pagination.maxTotalHits`), `indexes.ts` (`reindexAtomic` via `createIndex` staging + `addDocumentsInBatches` + `waitTask` + `swapIndexes` + `deleteIndexIfExists`), `filters.ts`, dan `outbox.ts` (`createOutboxFlusher` dengan `unref()`, single-flight guard, dan `flushNow()`).
4. Re-export API publik di `packages/search-core/src/index.ts`.

- [ ] **Step 4: Verifikasi unit test dan typecheck lulus**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add package.json pnpm-lock.yaml packages/search-core tests/unit/search-core.test.ts
git commit -m "feat(search): add shared @plant/search-core package"
```

---

### Task 2: Penyimpanan setting Admin di `auth-core` & kompatibilitas transfer PostgreSQL

**Files:**

- Modify: `packages/auth-core/src/postgres-schema.ts`, `packages/auth-core/src/index.ts`
- Modify: `packages/auth-core/package.json` (tambah `@plant/search-core: workspace:*`)
- Create: `packages/auth-core/postgres-migrations/0002_search_settings.sql`
- Modify: `packages/auth-core/postgres-migrations/meta/_journal.json`
- Create: `packages/auth-core/src/search-settings.ts`
- Modify: `apps/auth/app/api/[...all]/route.ts` (atau tambahkan route internal `/auth/internal/search-settings` untuk dibaca/ditulis oleh `apps/portal` dan `scripts/search-reindex.ts` via `SERVICE_TOKEN`)
- Modify: `scripts/postgres-databases.ts`, `scripts/postgres-transfer.ts`
- Test: `tests/unit/search-settings-auth.test.ts`

**Interfaces:**

- Produces (dari `@plant/auth-core`):
  - Tabel `searchSettings` (`id` PK default `'default'`, `config` `text` JSON, `version` `integer`, `updatedById`, `updatedByName`, `updatedAt`).
  - `getSearchSettings(): Promise<{ config: SearchSettingsConfig; version: number; updatedAt: string | null; updatedByName: string | null }>`
  - `saveSearchSettings(actor: Identity, body: unknown): Promise<{ config: SearchSettingsConfig; version: number }>` (memeriksa `actor.portalAdmin`, validasi `searchSettingsSchema` + `expectedVersion` optimistic lock, menulis `auth_audit` dengan action `'search.settings_updated'`)
  - `resetSearchSettings(actor: Identity, expectedVersion?: number): Promise<{ config: SearchSettingsConfig; version: number }>` (menulis `auth_audit` `'search.settings_reset'`)
  - `recordSearchReindexAudit(actor: Identity, details: { target: string; counts: Record<string, number> }): Promise<void>` (menulis `auth_audit` `'search.reindexed'`)
- Produces (`scripts/postgres-transfer.ts`): daftar pengecualian tabel PostgreSQL-only (`const postgresOnlyTables = new Set(['search_outbox', 'search_settings'])`) di `checkSource` dan `beginTarget`.

- [ ] **Step 1: Tulis test gagal di `tests/unit/search-settings-auth.test.ts` dan test pengecualian transfer**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { isPostgresOnlyTable } from '../../scripts/postgres-databases';
import { searchSettings } from '../../packages/auth-core/src/postgres-schema';

test('search_settings table exists in auth schema and is marked postgres-only for transfer', () => {
  assert.ok(searchSettings);
  assert.equal(isPostgresOnlyTable('search_settings'), true);
  assert.equal(isPostgresOnlyTable('search_outbox'), true);
  assert.equal(isPostgresOnlyTable('users'), false);
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL (`isPostgresOnlyTable` dan `searchSettings` belum didefinisikan).

- [ ] **Step 3: Implementasi skema, migrasi, service `search-settings.ts`, internal auth route, dan pengecualian transfer**

1. Tambah `searchSettings` ke `packages/auth-core/src/postgres-schema.ts`, buat `0002_search_settings.sql` (`CREATE TABLE IF NOT EXISTS "search_settings" ...`) dan daftarkan ke `meta/_journal.json` serta `databases` di `scripts/postgres-databases.ts`.
2. Tambah helper `isPostgresOnlyTable(name: string)` di `scripts/postgres-databases.ts` (`'search_outbox' | 'search_settings'`) dan terapkan di `checkSource` serta `beginTarget` pada `scripts/postgres-transfer.ts` agar migrasi MySQL → PostgreSQL tidak gagal karena tabel PostgreSQL-only.
3. Implementasikan `packages/auth-core/src/search-settings.ts` (optimistic locking `VERSION_CONFLICT` 409 + pencatatan `auth_audit`), ekspor dari `packages/auth-core/src/index.ts`.
4. Tambah handler di `apps/auth/app/internal/search-settings/route.ts` (verifikasi `X-Plant-Service-Token` memakai `timingSafeEqual` seperti `apps/auth/app/internal/verify/route.ts`; `GET` mengembalikan setting aktif, `PUT`/`POST` menerima mutasi/audit atas nama `actor`).

- [ ] **Step 4: Jalankan verifikasi**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/auth-core apps/auth scripts/postgres-databases.ts scripts/postgres-transfer.ts tests/unit/search-settings-auth.test.ts
git commit -m "feat(auth): persist Meilisearch admin settings and exempt PG-only search tables from transfer"
```

---

### Task 3: Outbox, query Meilisearch & internal endpoints di `consumables-core` / `consumables`

**Files:**

- Modify: `packages/consumables-core/package.json` (tambah `@plant/search-core: workspace:*`)
- Modify: `packages/consumables-core/src/postgres-schema.ts`
- Create: `packages/consumables-core/postgres-migrations/0003_search_outbox.sql`
- Modify: `packages/consumables-core/postgres-migrations/meta/_journal.json`
- Create: `packages/consumables-core/src/search.ts`
- Modify: `packages/consumables-core/src/index.ts`, `packages/consumables-core/src/documents.ts`, `packages/consumables-core/src/yolo.ts`
- Create: `apps/consumables/app/internal/search/reindex/route.ts`
- Create: `apps/consumables/app/internal/search/outbox-stats/route.ts`
- Create: `apps/consumables/app/internal/search/flush/route.ts`
- Test: `tests/unit/consumables-search.test.ts`

**Interfaces:**

- Produces (dari `@plant/consumables-core`):
  - `enqueueConsumablesSearch(tx, items: Array<{ entityType: 'material' | 'document'; entityId: string; op: 'upsert' | 'delete' }>): Promise<void>`
  - `flushConsumablesSearchOutbox(): Promise<number>`
  - `scheduleConsumablesSearchFlush(): void`
  - `consumablesOutboxStats(): Promise<{ pending: number; failed: number; oldestCreatedAt: string | null }>`
  - `reindexConsumablesSearch(opts: { target: 'all' | 'materials' | 'documents'; config: SearchSettingsConfig }): Promise<Record<string, number>>` (dilindungi PostgreSQL `pg_try_advisory_lock` di `plant_consumables`)

- [ ] **Step 1: Tulis unit test untuk mapping dokumen & perilaku fallback saat Meilisearch off di `tests/unit/consumables-search.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { toMaterialSearchDoc, toStockDocumentSearchDoc } from '../../packages/consumables-core/src/search';

test('toMaterialSearchDoc omits volatile quantity and sets inventory flags', () => {
  const doc = toMaterialSearchDoc({
    id: 'mat-1',
    mmid: '10045678',
    commonName: 'Bearing 6205',
    aliases: 'Laher 6205',
    description: 'DEEP GROOVE BALL BEARING',
    category: 'Mechanical',
    rack: 'A1-02',
    active: true,
    critical: true,
    inventoryActive: true,
    inStock: true,
  });
  assert.equal('quantity' in doc, false);
  assert.equal(doc.inStock, true);
  assert.equal(doc.inventoryActive, true);
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL (`toMaterialSearchDoc` belum ada).

- [ ] **Step 3: Implementasi `search_outbox`, `search.ts`, integrasi mutasi & query, serta rute internal `apps/consumables`**

1. Tambah tabel `searchOutbox` pada `packages/consumables-core/src/postgres-schema.ts` + migrasi `0003_search_outbox.sql` + `_journal.json`.
2. Di `packages/consumables-core/src/search.ts`:
   - Implementasikan `toMaterialSearchDoc`, `toStockDocumentSearchDoc`, loader full reindex (`loadAllMaterialSearchDocs`, `loadAllStockDocumentSearchDocs`), flusher `createOutboxFlusher` dengan `FOR UPDATE SKIP LOCKED`, serta query adapter (`searchMaterialIdsViaMeili`, `searchDocumentIdsViaMeili`).
   - Pada `listInventory` ketika `q` terisi: panggil Meilisearch untuk mendapatkan maksimal 500 `id` kandidat yang cocok → hydrate baris aktual dari PostgreSQL beserta filter live `availability` (`available`/`empty`/`uncounted`/`critical`) dengan `ORDER BY array_position($ids, m.id)` + cursor offset; jika Meilisearch off/timeout/null, fallback langsung ke query PostgreSQL `materialSearch`.
   - Terapkan pola fallback identik pada `listMaterials`, `searchMaterials`, `listDocuments`, dan `discovery`.
3. Pasang `enqueueConsumablesSearch` dalam transaksi dan `scheduleConsumablesSearchFlush()` setelah commit pada: `saveMaterial`, `saveInventory`, `createDocument`, `yoloDeleteMaterials`, `yoloDeleteInventory`, `yoloForceUpdateMaterial`, `yoloDeleteDocuments`, serta generic YOLO update/delete di `yolo.ts`.
4. Tambah endpoint internal di `apps/consumables/app/internal/search/{reindex,outbox-stats,flush}/route.ts` yang memverifikasi `X-Plant-Service-Token` memakai `timingSafeEqual` (401/403 jika gagal).

- [ ] **Step 4: Jalankan verifikasi**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/consumables-core apps/consumables tests/unit/consumables-search.test.ts
git commit -m "feat(consumables): add search_outbox sync, Meilisearch query hydration, and internal reindex routes"
```

---

### Task 4: Outbox, query Meilisearch & internal endpoints di `drawings-core` / `drawings`

**Files:**

- Modify: `packages/drawings-core/package.json` (tambah `@plant/search-core: workspace:*`)
- Modify: `packages/drawings-core/src/postgres-schema.ts`, `packages/drawings-core/src/index.ts`
- Create: `packages/drawings-core/postgres-migrations/0003_search_outbox.sql`
- Modify: `packages/drawings-core/postgres-migrations/meta/_journal.json`
- Create: `packages/drawings-core/src/search.ts`
- Modify: `packages/drawings-core/src/drawings.ts`, `packages/drawings-core/src/approval.ts`, `packages/drawings-core/src/masters.ts`, `packages/drawings-core/src/requests.ts`, `packages/drawings-core/src/summary.ts`, `packages/drawings-core/src/yolo.ts`
- Create: `apps/drawings/app/internal/search/reindex/route.ts`
- Create: `apps/drawings/app/internal/search/outbox-stats/route.ts`
- Create: `apps/drawings/app/internal/search/flush/route.ts`
- Test: `tests/unit/drawings-search.test.ts`

**Interfaces:**

- Produces (dari `@plant/drawings-core`):
  - `enqueueDrawingsSearch(tx, items: Array<{ entityType: 'drawing' | 'request'; entityId: string; op: 'upsert' | 'delete' }>): Promise<void>`
  - `flushDrawingsSearchOutbox(): Promise<number>`
  - `scheduleDrawingsSearchFlush(): void`
  - `drawingsOutboxStats(): Promise<{ pending: number; failed: number; oldestCreatedAt: string | null }>`
  - `reindexDrawingsSearch(opts: { target: 'all' | 'drawings' | 'requests'; config: SearchSettingsConfig }): Promise<Record<string, number>>` (dilindungi PG advisory lock)

- [ ] **Step 1: Tulis unit test di `tests/unit/drawings-search.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { toDrawingSearchDoc } from '../../packages/drawings-core/src/search';

test('toDrawingSearchDoc derives hasReleased and hasWip accurately for standard and revising drawings', () => {
  const releasedOnly = toDrawingSearchDoc({
    id: 'd-1',
    number: 'DWG-561-001',
    title: 'Bag Filter Layout',
    hac: '561-BF1',
    otherHacs: ['561-FN1'],
    description: 'Main layout',
    disciplineId: 'disc-1',
    disciplineName: 'Mechanical',
    ownerId: 'u-1',
    ownerName: 'Budi',
    source: 'standard',
    workStatus: 'completed',
    currentRevisionId: 'r-1',
    releasedRevisionId: 'r-1',
    currentRevisionNo: 'A',
    releasedRevisionNo: 'A',
    releasedAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    voidedAt: null,
  });
  assert.equal(releasedOnly.hasReleased, true);
  assert.equal(releasedOnly.hasWip, false);
  assert.deepEqual(releasedOnly.otherHacs, ['561-FN1']);
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL (`toDrawingSearchDoc` belum ada).

- [ ] **Step 3: Implementasi `search_outbox`, `search.ts`, hook mutasi & query, serta rute internal `apps/drawings`**

1. Tambah `searchOutbox` pada `packages/drawings-core/src/postgres-schema.ts` + migrasi `0003_search_outbox.sql` + `_journal.json`.
2. Di `packages/drawings-core/src/search.ts`: implementasikan `toDrawingSearchDoc`, `toDrawingRequestSearchDoc`, flusher, loader reindex, dan adapter query dengan fallback `null`.
3. Pasang `enqueueDrawingsSearch` + `scheduleDrawingsSearchFlush()` pada:
   - `drawings.ts`: `createDrawing`, `createLegacyDrawing`, `updateDrawing`, `voidDrawing`, `transferOwner`
   - `approval.ts`: `submitRevision`, `checkRevision`, `decideApproval`, `createRevision`, `cancelRevision`
   - `masters.ts`: `updateMaster` (saat nama discipline berubah, enqueue semua `drawingId` dengan `disciplineId` terkait)
   - `requests.ts`: `createRequest`, `reviewRequest`, `drafterDecision`, `cancelRequest`, `closeRequestForDrawing`
   - `yolo.ts`: `yoloDeleteDrawings`, `yoloDeleteRevision`, `yoloDeleteRequests`, `yoloDeleteDisciplines`, `yoloForceUpdateDrawing`, `drawingsYoloUpdateTableRow`, `drawingsYoloDeleteTableRows`
4. Integrasikan query Meilisearch (ketika `q` non-kosong + fallback PG bila null) pada `listDrawings` (menjaga `counts` per tab dan hydrate penuh dari PG), `listRequests`, dan `drawingsDiscovery`.
5. Tambah rute internal `/drawings/internal/search/{reindex,outbox-stats,flush}` berproteksi `X-Plant-Service-Token`.

- [ ] **Step 4: Jalankan verifikasi**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add packages/drawings-core apps/drawings tests/unit/drawings-search.test.ts
git commit -m "feat(drawings): add search_outbox sync, visibility-filtered queries, and internal reindex routes"
```

---

### Task 5: Global Quick Search `GET /api/search` di Portal & pembaruan UI Shell

**Files:**

- Modify: `apps/portal/package.json`, `apps/portal/next.config.ts`, `apps/consumables/next.config.ts`, `apps/drawings/next.config.ts`
- Create: `apps/portal/app/api/search/route.ts`
- Modify: `packages/ui/src/workspace.tsx`
- Test: `tests/unit/portal-search.test.ts`

**Interfaces:**

- Produces (`GET /api/search?q=...` di Portal):
  - Memverifikasi `apiIdentity(request)` (tanpa app grant khusus, lalu menyaring indeks berdasarkan `grants` pada `Identity`).
  - Mengembalikan HTTP `200` dengan `{ engine: 'meilisearch', materials: [...], documents: [...], drawings: [...], requests: [...] }` atau `{ engine: 'fallback' }` saat Meilisearch nonaktif/timeout/error (HTTP 200 agar tidak menimbulkan error console di browser).

- [ ] **Step 1: Tulis unit test untuk builder `multiSearch` Portal dan perilaku fallback di `tests/unit/portal-search.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGlobalSearchQueries } from '../../apps/portal/app/api/search/route';

test('buildGlobalSearchQueries includes only indexes authorized for actor grants', () => {
  const actor = {
    id: 'u-1',
    name: 'Operator',
    email: 'op@example.test',
    portalAdmin: false,
    mustChangePassword: false,
    grants: [{ appId: 'consumables' as const, role: 'operator' as const }],
  };
  const queries = buildGlobalSearchQueries(actor, 'bearing');
  assert.deepEqual(
    queries.map((q) => q.indexUid),
    ['consumables_materials', 'consumables_documents'],
  );
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL (`buildGlobalSearchQueries` belum ada).

- [ ] **Step 3: Implementasi `GET /api/search`, perbarui `workspace.tsx` & `next.config.ts`**

1. Tambahkan `@plant/search-core` ke `apps/portal/package.json` dan ke `transpilePackages` di `apps/portal/next.config.ts`, `apps/consumables/next.config.ts`, dan `apps/drawings/next.config.ts`.
2. Buat `apps/portal/app/api/search/route.ts`: ekspor fungsi murni `buildGlobalSearchQueries(actor, q)` dan handler `GET` (maks `q` 200 karakter, `q.trim().length < 2` langsung kembalikan hasil kosong; panggil `client.multiSearch({ queries })` dengan filter scope dari `@plant/search-core/filters` dan circuit breaker).
3. Perbarui efek `Ctrl/Cmd+K` di `packages/ui/src/workspace.tsx`: untuk `q.trim().length >= 2` dan ada grant `consumables`/`drawings`, panggil `/api/search?q=...` paralel dengan `/bag-filter/api/discovery` dan `/compressed-air/api/discovery`; jika `/api/search` mengembalikan `{ engine: 'fallback' }` atau error, otomatis fallback ke `/consumables/api/discovery` dan `/drawings/api/discovery` tanpa mengubah tampilan UI.

- [ ] **Step 4: Jalankan verifikasi**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/portal apps/consumables/next.config.ts apps/drawings/next.config.ts packages/ui/src/workspace.tsx tests/unit/portal-search.test.ts
git commit -m "feat(portal): add /api/search multiSearch endpoint with automatic discovery fallback"
```

---

### Task 6: Portal Admin Search API Routes (`/api/admin/search/*`)

**Files:**

- Create: `apps/portal/app/api/admin/search/status/route.ts`
- Create: `apps/portal/app/api/admin/search/settings/route.ts`
- Create: `apps/portal/app/api/admin/search/settings/reset/route.ts`
- Create: `apps/portal/app/api/admin/search/reindex/route.ts`
- Create: `apps/portal/app/api/admin/search/flush/route.ts`
- Create: `apps/portal/app/api/admin/search/test/route.ts`
- Create: `apps/portal/app/api/admin/search/helpers.ts`
- Test: `tests/unit/portal-admin-search-api.test.ts`

**Interfaces:**

- Produces:
  - `GET /api/admin/search/status`: status Meilisearch (`ok`, `mode: 'active' | 'fallback' | 'disabled'`, `version`, `databaseSize`, `indexes` 4 indeks, `activeTasks`, `failedTasks`), statistik outbox dari `CONSUMABLES_INTERNAL_URL` & `DRAWINGS_INTERNAL_URL`, dan `settings` aktif dari `AUTH_INTERNAL_URL`.
  - `GET /api/admin/search/settings`, `PUT /api/admin/search/settings`, `POST /api/admin/search/settings/reset`: baca/validasi/simpan ke `auth/internal/search-settings` (optimistic lock + `auth_audit`) lalu apply `updateSettings` ke seluruh indeks Meilisearch yang terkait.
  - `POST /api/admin/search/reindex`: menerima `{ target: 'all' | 'consumables_materials' | 'consumables_documents' | 'drawings' | 'drawings_requests' }`, memicu `/internal/search/reindex` dengan `X-Plant-Service-Token`, lalu mencatat `auth_audit`.
  - `POST /api/admin/search/flush`: memicu `/internal/search/flush` pada Consumables & Drawings.
  - `POST /api/admin/search/test`: menerima `{ index, q }`, menjalankan search uji di Meilisearch (`limit: 5`, `attributesToHighlight` opsional untuk preview sandbox) beserta `processingTimeMs`.
  - Seluruh route wajib memeriksa `identity.portalAdmin` (403 jika bukan) dan semua mutasi wajib memanggil `verifyOrigin(request)`.

- [ ] **Step 1: Tulis unit test validasi otorisasi & payload endpoint admin di `tests/unit/portal-admin-search-api.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { assertPortalAdmin, parseReindexTarget } from '../../apps/portal/app/api/admin/search/helpers';

test('assertPortalAdmin rejects non-admin and parseReindexTarget validates index whitelist', () => {
  assert.throws(
    () =>
      assertPortalAdmin({
        id: 'u-1',
        name: 'A',
        email: 'a@b.c',
        portalAdmin: false,
        mustChangePassword: false,
        grants: [],
      }),
    (err: { status?: number }) => err.status === 403,
  );
  assert.equal(parseReindexTarget({ target: 'drawings' }), 'drawings');
  assert.throws(
    () => parseReindexTarget({ target: 'users' }),
    (err: { status?: number }) => err.status === 400,
  );
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL (`apps/portal/app/api/admin/search/helpers.ts` belum ada).

- [ ] **Step 3: Implementasi `helpers.ts` dan keenam route handler Admin Search**

Pastikan seluruh fetch antar-layanan (`AUTH_INTERNAL_URL`, `CONSUMABLES_INTERNAL_URL`, `DRAWINGS_INTERNAL_URL`) membawa `X-Plant-Service-Token`, memiliki timeout eksplisit (`AbortSignal.timeout`), dan tidak pernah membocorkan URL internal atau token pada pesan error ke browser.

- [ ] **Step 4: Jalankan verifikasi**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/portal/app/api/admin/search tests/unit/portal-admin-search-api.test.ts
git commit -m "feat(portal): add admin search management API routes"
```

---

### Task 7: Portal Admin UI — Tab `Pencarian` (`/admin?tab=search`)

> **Catatan implementasi:** Saat menjalankan Task ini, baca dan ikuti skill `antislop`, `antislop-ui`, `antislop-copywriting`, dan `antislop-human`.

**Files:**

- Create: `apps/portal/app/admin/search-panel.tsx`
- Modify: `apps/portal/app/admin/admin-console.tsx` (tambah tab `Pencarian` / `'search'`, perbarui `switchTab` & baca param `tab=search`)
- Modify: `apps/portal/app/admin/admin-helpers.ts` (perluas `AdminTab = 'users' | 'applications' | 'audit' | 'search' | 'yolo'` + helper fetch `/api/admin/search/*`)

**Interfaces:**

- Consumes: Task 6 (`/api/admin/search/{status,settings,settings/reset,reindex,flush,test}`).
- Produces: Komponen `SearchPanel` dengan 5 bagian terstruktur menggunakan komponen `@plant/ui` yang ada:
  1. Status kesehatan Meilisearch, ukuran LMDB, antrean `search_outbox`, tabel 4 indeks + tombol **Reindex indeks ini**, **Reindex semua indeks** (konfirmasi via `useConfirmation`), dan **Flush outbox sekarang**.
  2. Kebijakan Typo Tolerance (`enabled`, `disableOnNumbers`, `minWordSizeForTypos` `oneTypo`/`twoTypos`, checklist `disableOnAttributes`, daftar `disableOnWords`).
  3. Kamus Sinonim CRUD (filter cakupan `Consumables (Material)` / `Drawings`, pencarian, tambah/hapus grup sinonim 1-arah/2-arah, tombol **Pulihkan kamus bawaan** dengan konfirmasi).
  4. Pengaturan Esensial Rekomendasi (`searchableAttributes` urut atas/bawah dalam whitelist, `stopWords`, `separatorTokens`, `nonSeparatorTokens`, `dictionary`, `proximityPrecision`, `prefixSearch`, preset `rankingRules`, `searchCutoffMs`, `queryTimeoutMs`, `maxTotalHits`, serta tampilan read-only `filterableAttributes` & `sortableAttributes`).
  5. Sandbox Uji Pencarian Langsung (pilih indeks, input query, tampilkan 5 hasil teratas + `processingTimeMs`).

- [ ] **Step 1: Muat skill `antislop` terkait dan tinjau pola CSS/komponen `admin-console.tsx` & `applications-panel.tsx`**

Pastikan tidak ada duplikasi style atau kontras yang buruk; gunakan kelas `.panel`, `.badge`, `.notice`, `.admin-app-list`, `.field`, `Button`, `Input`, `Select`, `TableSkeleton`, `useConfirmation`.

- [ ] **Step 2: Implementasi `admin-helpers.ts`, `search-panel.tsx`, dan integrasi tab di `admin-console.tsx`**

Tambahkan validasi form client sebelum submit (mis. `twoTypos >= oneTypo`, tidak ada grup sinonim kosong) dan proteksi tombol simpan ketika tidak ada perubahan (_dirty tracking_).

- [ ] **Step 3: Jalankan verifikasi typecheck & build Portal**

Run: `pnpm typecheck && pnpm --filter @plant/portal build`
Expected: PASS tanpa error TypeScript atau Next.js build.

- [ ] **Step 4: Commit**

```bash
git add apps/portal/app/admin
git commit -m "feat(portal): add Meilisearch settings, synonyms, and reindex admin tab"
```

---

### Task 8: CLI operasional `scripts/search-reindex.ts`

**Files:**

- Create: `scripts/search-reindex.ts`
- Modify: `package.json` (tambah `"search:reindex": "tsx scripts/search-reindex.ts"` dan `"search:status": "tsx scripts/search-reindex.ts --status"`)
- Test: `tests/unit/search-reindex-cli.test.ts`

**Interfaces:**

- Produces:
  - `parseReindexArgs(argv: string[])` → `{ statusOnly: boolean; index: 'all' | 'materials' | 'documents' | 'drawings' | 'requests' }`
  - `pnpm search:reindex [--index=materials|documents|drawings|requests]` membaca `search_settings` dari `plant_auth` (atau default jika kosong), mengeksekusi `reindexAtomic` per target dengan advisory lock, dan memangkas `search_outbox` yang lebih lama dari snapshot start.
  - `pnpm search:status` menampilkan status koneksi Meilisearch, jumlah dokumen 4 indeks, dan jumlah pending `search_outbox` sebagai JSON aman tanpa kredensial.

- [ ] **Step 1: Tulis unit test argumen & format output di `tests/unit/search-reindex-cli.test.ts`**

```ts
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseReindexArgs } from '../../scripts/search-reindex';

test('parseReindexArgs parses --status and --index flags safely', () => {
  assert.deepEqual(parseReindexArgs([]), { statusOnly: false, index: 'all' });
  assert.deepEqual(parseReindexArgs(['--status']), { statusOnly: true, index: 'all' });
  assert.deepEqual(parseReindexArgs(['--index=drawings']), { statusOnly: false, index: 'drawings' });
  assert.throws(() => parseReindexArgs(['--index=unknown']));
});
```

- [ ] **Step 2: Jalankan test untuk memastikan gagal**

Run: `pnpm test`
Expected: FAIL (`scripts/search-reindex.ts` belum ada).

- [ ] **Step 3: Implementasi `scripts/search-reindex.ts` dan tambahkan script ke `package.json`**

Pastikan import `pathToFileURL(process.argv[1]).href === import.meta.url` dipakai sebelum eksekusi CLI agar file dapat diimpor bersih oleh unit test.

- [ ] **Step 4: Jalankan verifikasi**

Run: `pnpm test && pnpm typecheck`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/search-reindex.ts package.json tests/unit/search-reindex-cli.test.ts
git commit -m "feat(search): add search:reindex and search:status CLI scripts"
```

---

### Task 9: Docker Compose, VPS limits, Dev, Test, CI & Health Check

**Files:**

- Modify: `compose.yaml`
- Modify: `infra/deploy/compose.vps.yaml`
- Modify: `.env.example`
- Modify: `scripts/dev.ts`
- Modify: `scripts/prepare-test.ts`
- Modify: `.github/workflows/ci.yml`
- Modify: `.agents/skills/tq-cmms-ops/scripts/health-check.sh`, `.agents/skills/tq-cmms-ops/scripts/health-check.test.py`

- [ ] **Step 1: Perbarui `compose.yaml` dan `infra/deploy/compose.vps.yaml`**

1. Di `compose.yaml`:
   - Pin `x-meilisearch-image: &meilisearch-image getmeili/meilisearch:v1.60.1@sha256:<digest-terverifikasi>` (ambil digest via `docker buildx imagetools inspect getmeili/meilisearch:v1.60.1`).
   - Tambah service `meilisearch` pada `networks: [private]`, `volume meili-data:/meili_data`, `MEILI_ENV: production`, `MEILI_MASTER_KEY: ${MEILISEARCH_MASTER_KEY:?Set MEILISEARCH_MASTER_KEY}`, `MEILI_NO_ANALYTICS: "true"`, `MEILI_MAX_INDEXING_MEMORY: ${MEILISEARCH_MAX_INDEXING_MEMORY:-192Mb}`, `MEILI_MAX_INDEXING_THREADS: ${MEILISEARCH_MAX_INDEXING_THREADS:-1}`, healthcheck `["CMD-SHELL", "wget --no-verbose --tries=1 --spider http://127.0.0.1:7700/health || exit 1"]`.
   - Tambah `MEILISEARCH_URL` & `MEILISEARCH_MASTER_KEY` pada `portal`, `consumables`, `drawings`, serta `CONSUMABLES_INTERNAL_URL: http://consumables:3000` dan `DRAWINGS_INTERNAL_URL: http://drawings:3000` pada `portal` (tanpa menambah `depends_on: meilisearch: service_healthy` pada app agar tetap _soft dependency_).
   - Tambah job `search-ops` (`profiles: [ops]`, `image: plant-tools:${RELEASE_TAG:-local}`, `command: [search:reindex]`) dan volume `meili-data:`.
2. Di `infra/deploy/compose.vps.yaml`: tambah limit `meilisearch` (`mem_limit: 512m`, `cpus: 0.5`, `MEILI_MAX_INDEXING_MEMORY: 192Mb`, `MEILI_MAX_INDEXING_THREADS: 1`) dan `search-ops` (`mem_limit: 512m`, `cpus: 0.5`).

- [ ] **Step 2: Perbarui `.env.example`, `scripts/dev.ts`, `scripts/prepare-test.ts`, dan `.github/workflows/ci.yml`**

1. `.env.example`: dokumentasikan `MEILISEARCH_MASTER_KEY`, `MEILISEARCH_URL`, `MEILISEARCH_MAX_INDEXING_MEMORY`, `MEILISEARCH_MAX_INDEXING_THREADS`.
2. `scripts/dev.ts`: tambah `'search-core'` ke `cores`, `'MEILISEARCH_MASTER_KEY'` ke `secrets` & `extendEnvironment()`, expose `127.0.0.1:17700:7700` di `.deploy/dev/compose.yaml`, tulis `MEILISEARCH_URL=http://127.0.0.1:17700` di `host.env`, jalankan `meilisearch` pada `dev:up` dan sertakan di `dev:logs`.
3. `scripts/prepare-test.ts`: generate `MEILISEARCH_MASTER_KEY`, tambahkan override `meilisearch` (`ports: ["127.0.0.1:17701:7700"]`, `networks: [private, test-host]`) ke `.test-runtime/compose.yaml` dan `MEILISEARCH_URL=http://127.0.0.1:17701` + `CONSUMABLES_INTERNAL_URL=http://localhost:3003` + `DRAWINGS_INTERNAL_URL=http://localhost:3004` ke `host.env`.
4. `.github/workflows/ci.yml`: nyalakan `meilisearch` bersama `postgres mysql-legacy s3`, jalankan `pnpm search:reindex` sebelum integration tests, dan ikutkan `meilisearch` pada log diagnosa saat gagal.

- [ ] **Step 3: Perbarui monitoring VPS `health-check.sh` dan uji regresinya**

Tambah `"meilisearch"` ke `expected` services dan `"search-ops"` ke `jobs` di `.agents/skills/tq-cmms-ops/scripts/health-check.sh`, lalu perbarui `SERVICES` di `.agents/skills/tq-cmms-ops/scripts/health-check.test.py`.

- [ ] **Step 4: Jalankan verifikasi**

Run: `python3 .agents/skills/tq-cmms-ops/scripts/health-check.test.py && bash .agents/skills/tq-cmms-ops/scripts/health-report.test.sh && pnpm typecheck`
Expected: PASS pada seluruh tes regresi health-check dan typecheck.

- [ ] **Step 5: Commit**

```bash
git add compose.yaml infra/deploy/compose.vps.yaml .env.example scripts/dev.ts scripts/prepare-test.ts .github/workflows/ci.yml .agents/skills/tq-cmms-ops/scripts/health-check.sh .agents/skills/tq-cmms-ops/scripts/health-check.test.py
git commit -m "chore(infra): wire Meilisearch container, VPS resource limits, dev/test/CI, and health check"
```

---

### Task 10: Integration tests, E2E, dokumentasi & pembaruan Graphify

**Files:**

- Create: `tests/integration/search.test.ts`
- Create: `tests/e2e/search.spec.ts`
- Modify: `scripts/e2e-selection.ts` (petakan `tests/e2e/search.spec.ts` & area `search-core` sesuai `tests/unit/e2e-selection.test.ts`)
- Modify: `README.md`, `docs/OPERATIONS.md`, `.agents/skills/tq-cmms-ops/SKILL.md`
- Update: `graphify-out/` secara inkremental

- [ ] **Step 1: Tulis `tests/integration/search.test.ts` untuk 6 skenario Review Focus**

Mencakup (terhadap stack `plant-v2-test`):

1. `search_outbox` sync (create/update/YOLO delete material & document; create/approval/void/discipline rename/request/YOLO delete drawing → `flush*Outbox()`).
2. Strict code matching (`561-BF-01` vs `562-BF-01`, `10045678` vs `10045679`) vs descriptive typo (`"bering"`) & synonym (`"laher"`).
3. Live availability hydration di `listInventory` sesudah transaksi `consume` menolkan stok.
4. Isolasi scope RBAC & resistensi _filter injection_ di `GET /api/search` & `listDrawings`.
5. Graceful fallback ke PostgreSQL saat `MEILISEARCH_URL` diarahkan ke port mati + recovery outbox setelah kembali terhubung.
6. Persistensi `search_settings` + audit trail + proteksi `403` non-admin + proteksi `401/403` `/internal/search/*` + idempotensi `pnpm search:reindex`.

- [ ] **Step 2: Tulis `tests/e2e/search.spec.ts` dan daftarkan di `scripts/e2e-selection.ts`**

1. Uji `Ctrl/Cmd+K` mencari typo/sinonim material dan kode HAC drawing lalu navigasi ke hasil.
2. Uji Admin `/admin?tab=search`: buka tab, verifikasi status 4 indeks, tambah sinonim uji, uji di sandbox, klik reindex, lalu pulihkan kamus bawaan.
3. Pastikan `tests/unit/e2e-selection.test.ts` lulus.

- [ ] **Step 3: Jalankan seluruh suite verifikasi**

Run:

- `pnpm typecheck`
- `pnpm test`
- `pnpm build`
- `pnpm db:postgres:test` (pada Docker Engine uji disposable)
- `node --env-file=.test-runtime/host.env --import tsx --test --test-concurrency=1 tests/integration/search.test.ts`
- `pnpm exec playwright test tests/e2e/search.spec.ts`
  Expected: Semua PASS tanpa skip atau failure.

- [ ] **Step 4: Perbarui dokumentasi operasional & Graphify**

1. Tambahkan bagian Meilisearch (`MEILISEARCH_MASTER_KEY`, `pnpm search:reindex`, prosedur pasca-restore/upgrade) pada `README.md`, `docs/OPERATIONS.md`, dan `.agents/skills/tq-cmms-ops/SKILL.md`.
2. Jalankan pembaruan graph inkremental (`graphify` `--update`) sesuai panduan `AGENTS.md`.

- [ ] **Step 5: Commit**

```bash
git add tests/integration/search.test.ts tests/e2e/search.spec.ts scripts/e2e-selection.ts README.md docs/OPERATIONS.md .agents/skills/tq-cmms-ops/SKILL.md graphify-out
git commit -m "test(search): add integration/E2E coverage, update ops docs, and refresh graph"
```
