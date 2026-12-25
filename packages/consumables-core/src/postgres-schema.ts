import {
  pgTable,
  boolean,
  integer,
  numeric,
  timestamp,
  index,
  uniqueIndex,
  check,
  primaryKey,
  date,
} from 'drizzle-orm/pg-core';
import { movementTypes, stockDocumentChannels, stockDocumentLabels } from '@plant/contracts';
import { searchOutboxColumns } from '@plant/search-core/outbox';
import { key, oneOf, text, textC, varchar } from '@plant/pg-legacy/postgres-schema';
import { sql } from 'drizzle-orm';
export const materials = pgTable(
  'materials',
  {
    id: key('id', { length: 36 }).primaryKey(),
    mmid: varchar('mmid', { length: 80 }).notNull().unique(),
    description: varchar('description', { length: 160 }).notNull(),
    commonName: varchar('common_name', { length: 160 }).notNull(),
    unit: varchar('unit', { length: 30 }).notNull(),
    sapUnit: varchar('sap_unit', { length: 30 }).notNull().default(''),
    aliases: varchar('aliases', { length: 500 }).notNull().default(''),
    decimalAllowed: boolean('decimal_allowed').notNull().default(true),
    conversionReviewed: boolean('conversion_reviewed').notNull().default(true),
    category: varchar('category', { length: 100 }).notNull(),
    mrpType: varchar('mrp_type', { length: 30 }).notNull(),
    critical: boolean('critical').notNull(),
    packSize: numeric('pack_size', { precision: 18, scale: 6 }),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
    sourceBatch: varchar('source_batch', { length: 100 }),
    sourceDate: varchar('source_date', { length: 10 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
    // Case- and accent-folded copy of the searchable fields; served by a trigram index.
    searchText: textC('search_text').generatedAlwaysAs(
      sql`plant_fold(mmid || ' ' || common_name || ' ' || aliases || ' ' || description || ' ' || category)`,
    ),
  },
  (t) => [
    index('material_category_idx').on(t.category, t.id),
    index('materials_search_trgm_idx').using('gin', t.searchText.op('gin_trgm_ops')),
  ],
);
export const locations = pgTable('locations', {
  id: key('id', { length: 36 }).primaryKey(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  active: boolean('active').notNull().default(true),
  version: integer('version').notNull().default(1),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
});
export const inventory = pgTable(
  'inventory',
  {
    id: key('id', { length: 36 }).primaryKey(),
    materialId: key('material_id', { length: 36 })
      .notNull()
      .references(() => materials.id),
    locationId: key('location_id', { length: 36 })
      .notNull()
      .references(() => locations.id),
    rack: varchar('rack', { length: 100 }).notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 6 }).notNull().default('0'),
    initialized: boolean('initialized').notNull().default(false),
    active: boolean('active').notNull().default(true),
    version: integer('version').notNull().default(1),
  },
  (t) => [
    uniqueIndex('inventory_material_location_uq').on(t.materialId, t.locationId),
    index('inventory_location_idx').on(t.locationId, t.id),
    check('inventory_quantity_nonnegative', sql`${t.quantity} >= 0`),
  ],
);
export const documents = pgTable(
  'stock_documents',
  {
    id: key('id', { length: 36 }).primaryKey(),
    number: varchar('number', { length: 30 }).notNull().unique(),
    type: varchar('type', { length: 16 }).notNull(),
    locationId: key('location_id', { length: 36 })
      .notNull()
      .references(() => locations.id),
    locationName: varchar('location_name', { length: 100 }).notNull(),
    hec: varchar('hec', { length: 20 }).notNull().default(''),
    wo: varchar('wo', { length: 100 }).notNull().default(''),
    note: varchar('note', { length: 500 }).notNull().default(''),
    channel: varchar('channel', { length: 10 }).notNull(),
    requesterName: varchar('requester_name', { length: 100 }).notNull(),
    requesterNik: varchar('requester_nik', { length: 30 }).notNull().default(''),
    sourceRef: varchar('source_ref', { length: 100 }).notNull().default(''),
    reservationNo: varchar('reservation_no', { length: 30 }).notNull().default(''),
    equipmentNo: varchar('equipment_no', { length: 100 }).notNull().default(''),
    functionalLocation: varchar('functional_location', { length: 100 }).notNull().default(''),
    costCenter: varchar('cost_center', { length: 40 }).notNull().default(''),
    requiredDate: date('required_date', { mode: 'string' }),
    lineCount: integer('line_count').notNull(),
    actorId: key('actor_id', { length: 64 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    index('document_location_time_idx').on(t.locationId, t.createdAt, t.id),
    index('document_type_time_idx').on(t.type, t.createdAt, t.id),
    check('stock_documents_type_ck', oneOf(t.type, Object.keys(stockDocumentLabels))),
    check('stock_documents_channel_ck', oneOf(t.channel, stockDocumentChannels)),
    index('document_reservation_idx').on(t.reservationNo),
  ],
);
export const documentSequences = pgTable(
  'stock_document_sequences',
  {
    type: varchar('type', { length: 16 }).notNull(),
    year: integer('year').notNull(),
    lastValue: integer('last_value').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.type, t.year] })],
);
export const movements = pgTable(
  'stock_movements',
  {
    id: key('id', { length: 36 }).primaryKey(),
    documentId: key('document_id', { length: 36 }).references(() => documents.id),
    lineNo: integer('line_no'),
    commonName: varchar('common_name', { length: 160 }),
    sapUnit: varchar('sap_unit', { length: 30 }),
    sapQuantity: numeric('sap_quantity', { precision: 18, scale: 6 }),
    inventoryId: key('inventory_id', { length: 36 })
      .notNull()
      .references(() => inventory.id),
    materialId: key('material_id', { length: 36 })
      .notNull()
      .references(() => materials.id),
    locationId: key('location_id', { length: 36 })
      .notNull()
      .references(() => locations.id),
    mmid: varchar('mmid', { length: 80 }).notNull(),
    description: varchar('description', { length: 160 }).notNull(),
    unit: varchar('unit', { length: 30 }).notNull(),
    locationName: varchar('location_name', { length: 100 }).notNull(),
    type: varchar('type', { length: 16 }).notNull(),
    quantity: numeric('quantity', { precision: 18, scale: 6 }).notNull(),
    balanceAfter: numeric('balance_after', { precision: 18, scale: 6 }).notNull(),
    packs: integer('packs'),
    packSize: numeric('pack_size', { precision: 18, scale: 6 }),
    reference: varchar('reference', { length: 200 }).notNull(),
    wo: varchar('wo', { length: 100 }).notNull(),
    job: varchar('job', { length: 500 }).notNull(),
    reason: varchar('reason', { length: 500 }).notNull(),
    actorId: key('actor_id', { length: 64 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    index('movement_location_time_idx').on(t.locationId, t.createdAt, t.id),
    index('movement_material_idx').on(t.materialId, t.createdAt, t.id),
    index('stock_movements_inventory_idx').on(t.inventoryId),
    uniqueIndex('movement_document_line_uq').on(t.documentId, t.lineNo),
    check('stock_movements_type_ck', oneOf(t.type, movementTypes)),
  ],
);
export const idempotency = pgTable(
  'stock_idempotency',
  {
    id: key('id', { length: 36 }).primaryKey(),
    actorId: key('actor_id', { length: 64 }).notNull(),
    key: key('request_key', { length: 128 }).notNull(),
    hash: key('payload_hash', { length: 64 }).notNull(),
    movementId: key('movement_id', { length: 36 }).references(() => movements.id),
    documentId: key('document_id', { length: 36 }).references(() => documents.id),
  },
  (t) => [
    uniqueIndex('stock_idempotency_actor_key_uq').on(t.actorId, t.key),
    index('stock_idempotency_movement_idx')
      .on(t.movementId)
      .where(sql`${t.movementId} IS NOT NULL`),
    index('stock_idempotency_document_idx')
      .on(t.documentId)
      .where(sql`${t.documentId} IS NOT NULL`),
    check(
      'stock_idempotency_one_target',
      sql`(${t.movementId} IS NOT NULL) <> (${t.documentId} IS NOT NULL)`,
    ),
  ],
);
export const audit = pgTable(
  'consumables_audit',
  {
    id: key('id', { length: 36 }).primaryKey(),
    actorId: key('actor_id', { length: 64 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetId: key('target_id', { length: 100 }).notNull(),
    details: text('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [index('consumables_audit_time_idx').on(t.createdAt, t.id)],
);
export const imports = pgTable('catalog_imports', {
  id: varchar('id', { length: 100 }).primaryKey(),
  checksum: key('checksum', { length: 64 }).notNull(),
  rowCount: integer('row_count').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
});
export const searchOutbox = pgTable('search_outbox', searchOutboxColumns, (t) => [
  index('consumables_search_outbox_next_idx').on(t.nextAttemptAt, t.id),
]);
