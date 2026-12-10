import { sql } from 'drizzle-orm';
import {
  pgTable,
  integer,
  bigint,
  timestamp,
  check,
  index,
  uniqueIndex,
  primaryKey,
  foreignKey,
} from 'drizzle-orm/pg-core';
import { text, varchar } from '@plant/server/postgres-schema';
export const dataMigrations = pgTable('data_migrations', {
  id: varchar('id', { length: 100 }).primaryKey(),
  completedAt: timestamp('completed_at', { withTimezone: true, precision: 3 }).notNull(),
});
export const equipmentTable = pgTable('equipment', {
  code: varchar('code', { length: 16 }).primaryKey(),
  perSide: integer('per_side').notNull(),
});
export const coordinates = pgTable(
  'coordinates',
  {
    equipmentCode: varchar('equipment_code', { length: 16 })
      .notNull()
      .references(() => equipmentTable.code),
    side: varchar('side', { length: 8 }).notNull(),
    compartment: integer('compartment').notNull(),
    column: integer('col').notNull(),
    row: integer('row_no').notNull(),
  },
  (t) => [primaryKey({ columns: [t.equipmentCode, t.side, t.compartment, t.column, t.row] })],
);
export const batches = pgTable(
  'replacement_batches',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    equipmentCode: varchar('equipment_code', { length: 16 })
      .notNull()
      .references(() => equipmentTable.code),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    installedAt: timestamp('installed_at', { withTimezone: true, precision: 3 }).notNull(),
    reason: varchar('reason', { length: 500 }).notNull(),
    wo: varchar('wo', { length: 100 }).notNull(),
    brand: varchar('brand', { length: 40 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    positionCount: integer('position_count').notNull(),
  },
  (t) => [
    uniqueIndex('batch_actor_key_unique').on(t.actorId, t.idempotencyKey),
    index('batch_equipment_time_idx').on(t.equipmentCode, t.createdAt, t.id),
  ],
);
export const installations = pgTable(
  'installations',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedByDefaultAsIdentity(),
    batchId: varchar('batch_id', { length: 36 })
      .notNull()
      .references(() => batches.id),
    equipmentCode: varchar('equipment_code', { length: 16 }).notNull(),
    side: varchar('side', { length: 8 }).notNull(),
    compartment: integer('compartment').notNull(),
    column: integer('col').notNull(),
    row: integer('row_no').notNull(),
    installedAt: timestamp('installed_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    check('installations_id_nonnegative', sql`${t.id} >= 0`),
    uniqueIndex('batch_position_unique').on(t.batchId, t.side, t.compartment, t.column, t.row),
    index('installation_position_time_idx').on(
      t.equipmentCode,
      t.side,
      t.compartment,
      t.column,
      t.row,
      t.installedAt,
      t.id,
    ),
    foreignKey({
      columns: [t.equipmentCode, t.side, t.compartment, t.column, t.row],
      foreignColumns: [
        coordinates.equipmentCode,
        coordinates.side,
        coordinates.compartment,
        coordinates.column,
        coordinates.row,
      ],
      name: 'installation_coordinate_fk',
    }),
  ],
);
export const batchCancellations = pgTable(
  'batch_cancellations',
  {
    batchId: varchar('batch_id', { length: 36 })
      .primaryKey()
      .references(() => batches.id),
    reason: varchar('reason', { length: 500 }).notNull(),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, precision: 3 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 128 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
  },
  (t) => [uniqueIndex('cancellation_actor_key_unique').on(t.actorId, t.idempotencyKey)],
);
export const bagAudit = pgTable(
  'bag_audit',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    batchId: varchar('batch_id', { length: 36 }).references(() => batches.id, { onDelete: 'set null' }),
    equipmentCode: varchar('equipment_code', { length: 16 }).notNull(),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    details: text('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [index('bag_audit_equipment_time_idx').on(t.equipmentCode, t.createdAt, t.id)],
);
