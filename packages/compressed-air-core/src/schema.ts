// Schema Drizzle database `plant_compressed_air` (PRD docs/COMPRESSED-AIR-PRD.md).
// Semua tabel berawalan `cas_`. Waktu disimpan UTC; tanggal bisnis (`business_date`) dalam WIB.
import {
  pgTable,
  varchar,
  char,
  integer,
  text,
  timestamp,
  date,
  numeric,
  boolean,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

const id = () => varchar('id', { length: 36 }).primaryKey();
const at = (name: string) => timestamp(name, { precision: 3, withTimezone: true });
const measure = (name: string) => numeric(name, { precision: 10, scale: 3 });

/** Sepuluh area operasi (seed dari `casAreas`). */
export const areas = pgTable('cas_areas', {
  id: varchar('id', { length: 32 }).primaryKey(),
  label: varchar('label', { length: 80 }).notNull(),
  secPrefix: varchar('sec_prefix', { length: 8 }).notNull(),
  line: integer('line'),
  sortOrder: integer('sort_order').notNull(),
});

/**
 * Master aset CX/CP, AY dan PV. `sec` unik ternormalisasi; `display_sec` mempertahankan ejaan asli.
 * Aset tidak pernah dihapus: `retired_on` mengeluarkannya dari roster mulai tanggal itu.
 */
export const equipment = pgTable(
  'cas_equipment',
  {
    id: id(),
    areaId: varchar('area_id', { length: 32 })
      .notNull()
      .references(() => areas.id),
    sec: varchar('sec', { length: 24 }).notNull(),
    displaySec: varchar('display_sec', { length: 24 }).notNull(),
    kind: varchar('kind', { length: 12 }).notNull(), // compressor | dryer | vessel
    name: varchar('name', { length: 120 }),
    manufacturer: varchar('manufacturer', { length: 120 }),
    model: varchar('model', { length: 120 }),
    serial: varchar('serial', { length: 120 }),
    installedOn: date('installed_on', { mode: 'string' }),
    commissionedOn: date('commissioned_on', { mode: 'string' }),
    specs: text('specs'),
    hostAssetId: varchar('host_asset_id', { length: 64 }),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    retiredOn: date('retired_on', { mode: 'string' }),
    sortOrder: integer('sort_order').notNull(),
    version: integer('version').notNull(),
    createdAt: at('created_at').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('cas_equipment_sec_uq').on(t.sec),
    index('cas_equipment_area_idx').on(t.areaId, t.sortOrder),
  ],
);

/** Threshold per tanggal berlaku. Fase awal hanya minimum tekanan PV (`pv_min_bar`). */
export const thresholds = pgTable(
  'cas_thresholds',
  {
    id: id(),
    scopeType: varchar('scope_type', { length: 12 }).notNull(), // area | equipment
    scopeId: varchar('scope_id', { length: 36 }).notNull(),
    parameter: varchar('parameter', { length: 32 }).notNull(),
    value: measure('value').notNull(),
    unit: varchar('unit', { length: 8 }).notNull(),
    effectiveFrom: at('effective_from').notNull(),
    approvedBy: varchar('approved_by', { length: 100 }).notNull(),
    createdById: varchar('created_by_id', { length: 36 }).notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [index('cas_thresholds_scope_idx').on(t.scopeType, t.scopeId, t.parameter, t.effectiveFrom)],
);

/** Satu sesi per area per tanggal WIB. Draft disimpan sebagai JSON sampai submit. */
export const sessions = pgTable(
  'cas_sessions',
  {
    id: id(),
    areaId: varchar('area_id', { length: 32 }).notNull(),
    businessDate: date('business_date', { mode: 'string' }).notNull(),
    status: varchar('status', { length: 12 }).notNull(), // draft | submitted
    ownerId: varchar('owner_id', { length: 36 }).notNull(),
    ownerName: varchar('owner_name', { length: 100 }).notNull(),
    draft: text('draft'),
    currentRevision: integer('current_revision'),
    version: integer('version').notNull(),
    createdAt: at('created_at').notNull(),
    updatedAt: at('updated_at').notNull(),
    submittedAt: at('submitted_at'),
    /** Batch impor legacy asal sesi (lineage); null untuk inspeksi live. */
    importBatchId: varchar('import_batch_id', { length: 36 }),
  },
  (t) => [
    uniqueIndex('cas_sessions_area_date_uq').on(t.areaId, t.businessDate),
    index('cas_sessions_date_idx').on(t.businessDate),
    index('cas_sessions_import_idx').on(t.importBatchId),
  ],
);

/** Revisi immutable per submit atau koreksi; berisi konteks area (Raw Mill / Cooling Tower). */
export const revisions = pgTable(
  'cas_session_revisions',
  {
    id: id(),
    sessionId: varchar('session_id', { length: 36 })
      .notNull()
      .references(() => sessions.id),
    revision: integer('revision').notNull(),
    measuredAt: at('measured_at').notNull(),
    submittedAt: at('submitted_at').notNull(),
    submittedById: varchar('submitted_by_id', { length: 36 }).notNull(),
    submittedByName: varchar('submitted_by_name', { length: 100 }).notNull(),
    rawMill: varchar('raw_mill', { length: 4 }),
    coolingTower: varchar('cooling_tower', { length: 4 }),
    flow: measure('flow'),
    reason: text('reason'),
  },
  (t) => [uniqueIndex('cas_revisions_session_uq').on(t.sessionId, t.revision)],
);

/** Bacaan per aset per revisi. Null berarti tidak diukur; tidak pernah diganti 0. */
export const readings = pgTable(
  'cas_readings',
  {
    id: id(),
    sessionId: varchar('session_id', { length: 36 })
      .notNull()
      .references(() => sessions.id),
    revision: integer('revision').notNull(),
    equipmentId: varchar('equipment_id', { length: 36 })
      .notNull()
      .references(() => equipment.id),
    kind: varchar('kind', { length: 12 }).notNull(),
    status: varchar('status', { length: 12 }),
    pressureBar: measure('pressure_bar'),
    elementOutletC: measure('element_outlet_c'),
    outputC: measure('output_c'),
    runningHours: numeric('running_hours', { precision: 12, scale: 3 }),
    pdpC: measure('pdp_c'),
    inletC: measure('inlet_c'),
    outletC: measure('outlet_c'),
    condensate: varchar('condensate', { length: 8 }),
    remarks: text('remarks'),
    breakdownId: varchar('breakdown_id', { length: 36 }),
    measuredAt: at('measured_at').notNull(),
  },
  (t) => [
    uniqueIndex('cas_readings_session_equipment_uq').on(t.sessionId, t.revision, t.equipmentId),
    index('cas_readings_equipment_time_idx').on(t.equipmentId, t.measuredAt),
  ],
);

/**
 * Event breakdown persisten. `active_key` = equipment id selama terbuka dan NULL setelah Solved;
 * unique index-nya membuat dua event aktif untuk satu aset mustahil (CAS-BD-001).
 */
export const breakdowns = pgTable(
  'cas_breakdowns',
  {
    id: id(),
    equipmentId: varchar('equipment_id', { length: 36 })
      .notNull()
      .references(() => equipment.id),
    areaId: varchar('area_id', { length: 32 }).notNull(),
    startedAt: at('started_at').notNull(),
    endedAt: at('ended_at'),
    reason: text('reason').notNull(),
    pic: varchar('pic', { length: 100 }).notNull(),
    action: text('action'),
    remarks: text('remarks'),
    resolutionAction: text('resolution_action'),
    resolvedBy: varchar('resolved_by', { length: 100 }),
    openedSessionId: varchar('opened_session_id', { length: 36 }).notNull(),
    closedSessionId: varchar('closed_session_id', { length: 36 }),
    openedById: varchar('opened_by_id', { length: 36 }).notNull(),
    openedByName: varchar('opened_by_name', { length: 100 }).notNull(),
    closedById: varchar('closed_by_id', { length: 36 }),
    closedByName: varchar('closed_by_name', { length: 100 }),
    activeKey: varchar('active_key', { length: 36 }),
    importBatchId: varchar('import_batch_id', { length: 36 }),
    /** Impor legacy: waktu selesai diambil dari bacaan non-breakdown berikutnya, bukan dari Solved. */
    endEstimated: boolean('end_estimated').notNull().default(false),
    version: integer('version').notNull(),
    createdAt: at('created_at').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('cas_breakdowns_active_uq').on(t.activeKey),
    index('cas_breakdowns_import_idx').on(t.importBatchId),
    index('cas_breakdowns_equipment_idx').on(t.equipmentId, t.startedAt),
    index('cas_breakdowns_area_idx').on(t.areaId, t.startedAt),
  ],
);

/** Catatan progres breakdown, append-only. */
export const breakdownUpdates = pgTable(
  'cas_breakdown_updates',
  {
    id: id(),
    breakdownId: varchar('breakdown_id', { length: 36 })
      .notNull()
      .references(() => breakdowns.id),
    note: text('note').notNull(),
    pic: varchar('pic', { length: 100 }),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [index('cas_breakdown_updates_event_idx').on(t.breakdownId, t.createdAt)],
);

/**
 * Relasi kompresor → air dryer yang dikonfigurasi admin (PRD §4.1); tidak ada pasangan wajib.
 * `active_key` = `compressor:dryer` selama berlaku dan NULL setelah diakhiri: satu relasi aktif per pasangan.
 */
export const relationships = pgTable(
  'cas_relationships',
  {
    id: id(),
    compressorId: varchar('compressor_id', { length: 36 }).notNull(),
    dryerId: varchar('dryer_id', { length: 36 }).notNull(),
    effectiveFrom: date('effective_from', { mode: 'string' }).notNull(),
    endedOn: date('ended_on', { mode: 'string' }),
    activeKey: varchar('active_key', { length: 73 }),
    createdById: varchar('created_by_id', { length: 36 }).notNull(),
    createdByName: varchar('created_by_name', { length: 100 }).notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [
    uniqueIndex('cas_relationships_active_uq').on(t.activeKey),
    index('cas_relationships_compressor_idx').on(t.compressorId),
    index('cas_relationships_dryer_idx').on(t.dryerId),
  ],
);

/**
 * Watchlist manual (PRD §11). `open_key` = sha256(equipment|parameter|temuan ternormalisasi) selama
 * terbuka dan NULL setelah ditutup: duplikat terbuka ditolak oleh unique index (CAS-WL-001).
 */
export const watchlist = pgTable(
  'cas_watchlist',
  {
    id: id(),
    equipmentId: varchar('equipment_id', { length: 36 }).notNull(),
    areaId: varchar('area_id', { length: 32 }).notNull(),
    parameter: varchar('parameter', { length: 24 }).notNull(),
    finding: text('finding').notNull(),
    startedAt: at('started_at').notNull(),
    pic: varchar('pic', { length: 100 }).notNull(),
    recommendedAction: text('recommended_action'),
    condition: text('current_condition'),
    status: varchar('status', { length: 8 }).notNull(), // open | closed
    closedAt: at('closed_at'),
    closeReason: text('close_reason'),
    closedById: varchar('closed_by_id', { length: 36 }),
    closedByName: varchar('closed_by_name', { length: 100 }),
    sourceRef: varchar('source_ref', { length: 36 }),
    openKey: char('open_key', { length: 64 }),
    createdById: varchar('created_by_id', { length: 36 }).notNull(),
    createdByName: varchar('created_by_name', { length: 100 }).notNull(),
    version: integer('version').notNull(),
    createdAt: at('created_at').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('cas_watchlist_open_uq').on(t.openKey),
    index('cas_watchlist_area_idx').on(t.areaId, t.status, t.startedAt),
    index('cas_watchlist_equipment_idx').on(t.equipmentId, t.startedAt),
  ],
);

/** Catatan pemantauan Watchlist, append-only. */
export const watchlistUpdates = pgTable(
  'cas_watchlist_updates',
  {
    id: id(),
    watchlistId: varchar('watchlist_id', { length: 36 })
      .notNull()
      .references(() => watchlist.id),
    note: text('note').notNull(),
    condition: text('current_condition'),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [index('cas_watchlist_updates_item_idx').on(t.watchlistId, t.createdAt)],
);

/** Bukti reset/penggantian/overhaul hour meter (CAS-CX-003); `meter_after` menjadi baseline baru. */
export const meterEvents = pgTable(
  'cas_meter_events',
  {
    id: id(),
    equipmentId: varchar('equipment_id', { length: 36 }).notNull(),
    type: varchar('type', { length: 12 }).notNull(), // reset | replacement | overhaul
    occurredAt: at('occurred_at').notNull(),
    meterBefore: numeric('meter_before', { precision: 12, scale: 3 }),
    meterAfter: numeric('meter_after', { precision: 12, scale: 3 }).notNull(),
    notes: text('notes').notNull(),
    createdById: varchar('created_by_id', { length: 36 }).notNull(),
    createdByName: varchar('created_by_name', { length: 100 }).notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [index('cas_meter_events_equipment_idx').on(t.equipmentId, t.occurredAt)],
);

/**
 * Batch impor data Google Sheets lama (PRD CAS-MI-001/002). `content` menyimpan isi file untuk lineage.
 * `active_hash` = sha256 selama staged/committed dan NULL setelah rollback/dibuang: file yang sama ditolak.
 */
export const importBatches = pgTable(
  'cas_import_batches',
  {
    id: id(),
    filename: varchar('filename', { length: 200 }).notNull(),
    sha256: char('sha256', { length: 64 }).notNull(),
    activeHash: char('active_hash', { length: 64 }),
    content: text('content').notNull(),
    status: varchar('status', { length: 12 }).notNull(), // staged | committed | rolled_back | discarded
    summary: text('summary').notNull(), // JSON preview saat staging, hasil saat commit
    reason: text('reason'),
    createdById: varchar('created_by_id', { length: 36 }).notNull(),
    createdByName: varchar('created_by_name', { length: 100 }).notNull(),
    createdAt: at('created_at').notNull(),
    committedAt: at('committed_at'),
    closedAt: at('closed_at'),
    version: integer('version').notNull(),
    updatedAt: at('updated_at').notNull(),
  },
  (t) => [
    uniqueIndex('cas_import_batches_hash_uq').on(t.activeHash),
    index('cas_import_batches_time_idx').on(t.createdAt),
  ],
);

/** Baris staging per batch: isi asli (JSON), disposisi dan alasan; `session_id` diisi saat commit. */
export const importRows = pgTable(
  'cas_import_rows',
  {
    id: id(),
    batchId: varchar('batch_id', { length: 36 })
      .notNull()
      .references(() => importBatches.id),
    rowNo: integer('row_no').notNull(),
    raw: text('raw').notNull(),
    disposition: varchar('disposition', { length: 12 }).notNull(), // ready | warning | quarantined | merged
    issues: text('issues').notNull(),
    equipmentId: varchar('equipment_id', { length: 36 }),
    businessDate: date('business_date', { mode: 'string' }),
    sessionId: varchar('session_id', { length: 36 }),
  },
  (t) => [uniqueIndex('cas_import_rows_batch_row_uq').on(t.batchId, t.rowNo)],
);

/** Idempotency-Key per actor; respons disimpan untuk replay payload yang sama. */
export const idempotency = pgTable(
  'cas_idempotency',
  {
    id: id(),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    key: varchar('request_key', { length: 128 }).notNull(),
    hash: char('payload_hash', { length: 64 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetId: varchar('target_id', { length: 36 }).notNull(),
    status: integer('status').notNull(),
    response: text('response').notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [uniqueIndex('cas_idempotency_actor_key_uq').on(t.actorId, t.key)],
);

/** Audit append-only. Actor disimpan sebagai snapshot; tanpa foreign key lintas database. */
export const audit = pgTable(
  'cas_audit',
  {
    id: id(),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetType: varchar('target_type', { length: 16 }).notNull(),
    targetId: varchar('target_id', { length: 36 }).notNull(),
    areaId: varchar('area_id', { length: 32 }),
    details: text('details').notNull(),
    createdAt: at('created_at').notNull(),
  },
  (t) => [
    index('cas_audit_time_idx').on(t.createdAt, t.id),
    index('cas_audit_area_idx').on(t.areaId, t.createdAt),
  ],
);
