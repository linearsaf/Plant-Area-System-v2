import { sql } from 'drizzle-orm';
import {
  pgTable,
  char,
  integer,
  bigint,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  primaryKey,
} from 'drizzle-orm/pg-core';
import { text, varchar } from '@plant/server/postgres-schema';

const master = (name: string) =>
  pgTable(
    name,
    {
      id: varchar('id', { length: 36 }).primaryKey(),
      name: varchar('name', { length: 100 }).notNull(),
      active: boolean('active').notNull().default(true),
      sortOrder: integer('sort_order').notNull().default(0),
      version: integer('version').notNull().default(1),
      createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
      updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
    },
    (t) => [uniqueIndex(`${name}_name_uq`).on(t.name)],
  );
/** Master Discipline (K10). Nilai awal disisipkan migrasi. */
export const disciplines = master('disciplines');

/**
 * HAC/SAC lain sebuah drawing (relasi banyak). HAC utama tetap di `drawings.hac`; tabel ini hanya
 * berisi HAC tambahan supaya drawing yang dipakai di banyak equipment dapat dicari lewat tiap HAC.
 */
export const drawingHacs = pgTable(
  'drawing_hacs',
  {
    drawingId: varchar('drawing_id', { length: 36 }).notNull(),
    hac: varchar('hac', { length: 40 }).notNull(),
    position: integer('position').notNull(),
  },
  (t) => [primaryKey({ columns: [t.drawingId, t.hac] }), index('drawing_hacs_hac_idx').on(t.hac)],
);

/**
 * Akar agregat. `releasedRevisionId` = Final Drawing yang berlaku; `currentRevisionId` = revisi
 * yang sedang dikerjakan (sama dengan rilis bila tidak ada revisi aktif). Nomor unik di antara
 * drawing yang tidak void diterapkan lewat kolom generated.
 */
export const drawings = pgTable(
  'drawings',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    number: varchar('number', { length: 100 }),
    title: varchar('title', { length: 255 }),
    hac: varchar('hac', { length: 40 }).notNull(),
    disciplineId: varchar('discipline_id', { length: 36 }),
    description: text('description').notNull(),
    ownerId: varchar('owner_id', { length: 36 }).notNull(),
    ownerName: varchar('owner_name', { length: 100 }).notNull(),
    uploaderId: varchar('uploader_id', { length: 36 }).notNull(),
    uploaderName: varchar('uploader_name', { length: 100 }).notNull(),
    source: varchar('source', { length: 12 }).notNull(), // standard | legacy
    legacyNote: text('legacy_note'),
    currentRevisionId: varchar('current_revision_id', { length: 36 }),
    releasedRevisionId: varchar('released_revision_id', { length: 36 }),
    workStatus: varchar('work_status', { length: 24 }).notNull(),
    everSubmitted: boolean('ever_submitted').notNull().default(false),
    requestId: varchar('request_id', { length: 36 }),
    releasedAt: timestamp('released_at', { withTimezone: true, precision: 3 }),
    voidedAt: timestamp('voided_at', { withTimezone: true, precision: 3 }),
    voidReason: varchar('void_reason', { length: 500 }),
    voidedById: varchar('voided_by_id', { length: 36 }),
    voidedByName: varchar('voided_by_name', { length: 100 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
    numberActive: varchar('number_active', { length: 100 }).generatedAlwaysAs(
      sql`(case when "voided_at" is null then "number" end)`,
    ),
  },
  (t) => [
    uniqueIndex('drawings_number_active_uq').on(t.numberActive),
    index('drawings_status_time_idx').on(t.workStatus, t.updatedAt),
    index('drawings_released_idx').on(t.releasedAt, t.id),
    index('drawings_updated_idx').on(t.updatedAt, t.id),
    index('drawings_owner_idx').on(t.ownerId),
    index('drawings_hac_idx').on(t.hac),
  ],
);

/** Revisi selalu baris baru; revisi Completed tidak pernah diubah isinya. */
export const revisions = pgTable(
  'drawing_revisions',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    drawingId: varchar('drawing_id', { length: 36 }).notNull(),
    revisionNo: varchar('revision_no', { length: 20 }).notNull(),
    status: varchar('status', { length: 24 }).notNull(),
    cycle: integer('cycle').notNull().default(0),
    workingFileId: varchar('working_file_id', { length: 36 }),
    issuedFileId: varchar('issued_file_id', { length: 36 }),
    changeNote: varchar('change_note', { length: 1000 }).notNull().default(''),
    createdById: varchar('created_by_id', { length: 36 }).notNull(),
    createdByName: varchar('created_by_name', { length: 100 }).notNull(),
    submittedById: varchar('submitted_by_id', { length: 36 }),
    submittedByName: varchar('submitted_by_name', { length: 100 }),
    submittedAt: timestamp('submitted_at', { withTimezone: true, precision: 3 }),
    completedAt: timestamp('completed_at', { withTimezone: true, precision: 3 }),
    obsoleteAt: timestamp('obsolete_at', { withTimezone: true, precision: 3 }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, precision: 3 }),
    cancelReason: varchar('cancel_reason', { length: 500 }),
    cancelledById: varchar('cancelled_by_id', { length: 36 }),
    cancelledByName: varchar('cancelled_by_name', { length: 100 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
    revisionActive: varchar('revision_active', { length: 20 }).generatedAlwaysAs(
      sql`(case when "status" <> 'cancelled' then "revision_no" end)`,
    ),
  },
  (t) => [
    uniqueIndex('drawing_revisions_no_uq').on(t.drawingId, t.revisionActive),
    index('drawing_revisions_drawing_idx').on(t.drawingId, t.createdAt),
    index('drawing_revisions_status_idx').on(t.status, t.updatedAt),
  ],
);

/** Approval plan per revisi (PRD §4.2): level 1 wajib, level 2 opsional; satu baris per level. */
export const approvalSteps = pgTable(
  'revision_approval_steps',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    revisionId: varchar('revision_id', { length: 36 }).notNull(),
    level: integer('level').notNull(),
    assigneeId: varchar('assignee_id', { length: 36 }).notNull(),
    assigneeName: varchar('assignee_name', { length: 100 }).notNull(),
    assignedById: varchar('assigned_by_id', { length: 36 }).notNull(),
    assignedByName: varchar('assigned_by_name', { length: 100 }).notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    uniqueIndex('revision_approval_steps_level_uq').on(t.revisionId, t.level),
    index('revision_approval_steps_assignee_idx').on(t.assigneeId, t.level),
  ],
);

/** Keputusan Check (0), Approval L1 (1), Final Approval (2) per siklus beserta file yang ditinjau. */
export const approvalActions = pgTable(
  'approval_actions',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    revisionId: varchar('revision_id', { length: 36 }).notNull(),
    drawingId: varchar('drawing_id', { length: 36 }).notNull(),
    cycle: integer('cycle').notNull(),
    level: integer('level').notNull(),
    decision: varchar('decision', { length: 12 }).notNull(), // approved | rejected
    note: varchar('note', { length: 1000 }).notNull().default(''),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    actorRole: varchar('actor_role', { length: 16 }).notNull(),
    reviewedFileId: varchar('reviewed_file_id', { length: 36 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    uniqueIndex('approval_actions_cycle_level_uq').on(t.revisionId, t.cycle, t.level),
    index('approval_actions_drawing_idx').on(t.drawingId, t.createdAt),
  ],
);

/** Drawing Request (PRD §4.6). Nomor `DRQ-YYYY-NNNNNN` dari `drawing_sequences`. */
export const requests = pgTable(
  'drawing_requests',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    number: varchar('number', { length: 20 }).notNull().unique(),
    requesterId: varchar('requester_id', { length: 36 }).notNull(),
    requesterName: varchar('requester_name', { length: 100 }).notNull(),
    hac: varchar('hac', { length: 40 }).notNull(),
    description: text('description').notNull(),
    purpose: varchar('purpose', { length: 1000 }).notNull(),
    status: varchar('status', { length: 32 }).notNull(),
    reviewerId: varchar('reviewer_id', { length: 36 }),
    reviewerName: varchar('reviewer_name', { length: 100 }),
    reviewNote: varchar('review_note', { length: 1000 }).notNull().default(''),
    drafterId: varchar('drafter_id', { length: 36 }),
    drafterName: varchar('drafter_name', { length: 100 }),
    drafterNote: varchar('drafter_note', { length: 1000 }).notNull().default(''),
    drawingId: varchar('drawing_id', { length: 36 }),
    closeReason: varchar('close_reason', { length: 500 }),
    closedAt: timestamp('closed_at', { withTimezone: true, precision: 3 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    index('drawing_requests_status_idx').on(t.status, t.updatedAt),
    index('drawing_requests_requester_idx').on(t.requesterId, t.createdAt),
    index('drawing_requests_drafter_idx').on(t.drafterId, t.status),
    index('drawing_requests_drawing_idx').on(t.drawingId),
  ],
);

/** Sekuens nomor per jenis dan tahun WIB; baris dikunci saat nomor diambil. */
export const sequences = pgTable(
  'drawing_sequences',
  {
    kind: varchar('kind', { length: 16 }).notNull(),
    year: integer('year').notNull(),
    lastValue: integer('last_value').notNull(),
  },
  (t) => [primaryKey({ columns: [t.kind, t.year] })],
);

/** Notifikasi in-app per penerima; `source_key` unik mencegah duplikasi saat retry. */
export const notifications = pgTable(
  'drawing_notifications',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    recipientId: varchar('recipient_id', { length: 36 }).notNull(),
    kind: varchar('kind', { length: 40 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    body: varchar('body', { length: 500 }).notNull(),
    href: varchar('href', { length: 300 }).notNull(),
    sourceKey: varchar('source_key', { length: 191 }).notNull().unique(),
    readAt: timestamp('read_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [index('drawing_notifications_recipient_idx').on(t.recipientId, t.createdAt)],
);

/** Idempotency-Key per actor; respons disimpan untuk replay payload yang sama. */
export const idempotency = pgTable(
  'drawing_idempotency',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    key: varchar('request_key', { length: 128 }).notNull(),
    hash: char('payload_hash', { length: 64 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetId: varchar('target_id', { length: 36 }).notNull(),
    status: integer('status').notNull(),
    response: text('response').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [uniqueIndex('drawing_idempotency_actor_key_uq').on(t.actorId, t.key)],
);

/**
 * Metadata file di object storage. Isi file tidak pernah disimpan di database.
 * `status`: `staged` (baru diunggah, belum dirujuk), `attached` (dirujuk data), `orphaned`
 * (staged kedaluwarsa atau diganti sebelum pernah submit; objek storage sudah dibersihkan).
 */
export const files = pgTable(
  'drawing_files',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    kind: varchar('kind', { length: 8 }).notNull(), // pdf | image
    purpose: varchar('purpose', { length: 16 }), // working | issued | attachment | reference (diisi saat attach)
    storageKey: varchar('storage_key', { length: 200 }).notNull().unique(),
    originalName: varchar('original_name', { length: 200 }).notNull(),
    mime: varchar('mime', { length: 64 }).notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: char('sha256', { length: 64 }).notNull(),
    pageCount: integer('page_count'),
    // Thumbnail WebP ≤ 480 px untuk gambar; null untuk PDF dan gambar sebelum 2026-11.
    thumbStorageKey: varchar('thumb_storage_key', { length: 200 }).unique(),
    thumbSize: bigint('thumb_size', { mode: 'number' }),
    thumbSha256: char('thumb_sha256', { length: 64 }),
    status: varchar('status', { length: 12 }).notNull(),
    ownerId: varchar('owner_id', { length: 36 }).notNull(),
    ownerName: varchar('owner_name', { length: 100 }).notNull(),
    parentType: varchar('parent_type', { length: 16 }),
    parentId: varchar('parent_id', { length: 36 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    attachedAt: timestamp('attached_at', { withTimezone: true, precision: 3 }),
    orphanedAt: timestamp('orphaned_at', { withTimezone: true, precision: 3 }),
  },
  (t) => [
    index('drawing_files_status_time_idx').on(t.status, t.createdAt),
    index('drawing_files_owner_idx').on(t.ownerId, t.createdAt),
    index('drawing_files_parent_idx').on(t.parentType, t.parentId),
  ],
);

/** Audit append-only. Actor disimpan sebagai snapshot; tanpa foreign key lintas database. */
export const audit = pgTable(
  'drawing_audit',
  {
    id: varchar('id', { length: 36 }).primaryKey(),
    actorId: varchar('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetType: varchar('target_type', { length: 16 }).notNull(),
    targetId: varchar('target_id', { length: 36 }).notNull(),
    drawingId: varchar('drawing_id', { length: 36 }),
    details: text('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    index('drawing_audit_time_idx').on(t.createdAt, t.id),
    index('drawing_audit_drawing_idx').on(t.drawingId, t.createdAt),
  ],
);
