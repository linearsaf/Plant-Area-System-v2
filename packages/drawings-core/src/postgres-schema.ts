import { sql } from 'drizzle-orm';
import {
  pgTable,
  bigserial,
  char,
  integer,
  bigint,
  doublePrecision,
  timestamp,
  boolean,
  index,
  uniqueIndex,
  primaryKey,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { revisionStatuses } from '@plant/contracts';
import { searchOutboxColumns } from '@plant/search-core/outbox';
import { key, oneOf, text, textC, varchar } from '@plant/pg-legacy/postgres-schema';

const master = (name: string) =>
  pgTable(
    name,
    {
      id: key('id', { length: 36 }).primaryKey(),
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
    drawingId: key('drawing_id', { length: 36 })
      .notNull()
      .references((): AnyPgColumn => drawings.id),
    hac: varchar('hac', { length: 40 }).notNull(),
    position: integer('position').notNull(),
    hacSearch: textC('hac_search').generatedAlwaysAs(sql`plant_fold(hac)`),
  },
  (t) => [
    primaryKey({ columns: [t.drawingId, t.hac] }),
    index('drawing_hacs_search_trgm_idx').using('gin', t.hacSearch.op('gin_trgm_ops')),
    index('drawing_hacs_hac_search_idx').on(t.hacSearch),
  ],
);

/**
 * Akar agregat. `releasedRevisionId` = Final Drawing yang berlaku; `currentRevisionId` = revisi
 * yang sedang dikerjakan (sama dengan rilis bila tidak ada revisi aktif). Nomor unik di antara
 * drawing yang tidak void diterapkan lewat kolom generated.
 */
export const drawings = pgTable(
  'drawings',
  {
    id: key('id', { length: 36 }).primaryKey(),
    number: varchar('number', { length: 100 }),
    title: varchar('title', { length: 255 }),
    hac: varchar('hac', { length: 40 }).notNull(),
    disciplineId: key('discipline_id', { length: 36 }).references(() => disciplines.id),
    description: text('description').notNull(),
    ownerId: key('owner_id', { length: 36 }).notNull(),
    ownerName: varchar('owner_name', { length: 100 }).notNull(),
    uploaderId: key('uploader_id', { length: 36 }).notNull(),
    uploaderName: varchar('uploader_name', { length: 100 }).notNull(),
    source: varchar('source', { length: 12 }).notNull(), // standard | legacy
    legacyNote: text('legacy_note'),
    // Both FKs are DEFERRABLE INITIALLY DEFERRED in the migration: a drawing is inserted before its revision.
    currentRevisionId: key('current_revision_id', { length: 36 }).references((): AnyPgColumn => revisions.id),
    releasedRevisionId: key('released_revision_id', { length: 36 }).references(
      (): AnyPgColumn => revisions.id,
    ),
    workStatus: varchar('work_status', { length: 24 }).notNull(),
    everSubmitted: boolean('ever_submitted').notNull().default(false),
    requestId: key('request_id', { length: 36 }),
    releasedAt: timestamp('released_at', { withTimezone: true, precision: 3 }),
    voidedAt: timestamp('voided_at', { withTimezone: true, precision: 3 }),
    voidReason: varchar('void_reason', { length: 500 }),
    voidedById: key('voided_by_id', { length: 36 }),
    voidedByName: varchar('voided_by_name', { length: 100 }),
    version: integer('version').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true, precision: 3 }).notNull(),
    numberActive: varchar('number_active', { length: 100 }).generatedAlwaysAs(
      sql`(case when "voided_at" is null then "number" end)`,
    ),
    // Case- and accent-folded number/title/HAC for the library search (trigram index).
    searchText: textC('search_text').generatedAlwaysAs(
      sql`plant_fold(coalesce(number, '') || ' ' || coalesce(title, '') || ' ' || hac)`,
    ),
  },
  (t) => [
    uniqueIndex('drawings_number_active_uq').on(t.numberActive),
    index('drawings_status_time_idx').on(t.workStatus, t.updatedAt),
    index('drawings_released_list_idx')
      .on(t.releasedAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.voidedAt} IS NULL AND ${t.releasedRevisionId} IS NOT NULL`),
    index('drawings_updated_idx').on(t.updatedAt, t.id),
    index('drawings_owner_idx').on(t.ownerId),
    index('drawings_current_revision_idx').on(t.currentRevisionId),
    index('drawings_released_revision_idx')
      .on(t.releasedRevisionId)
      .where(sql`${t.releasedRevisionId} IS NOT NULL`),
    index('drawings_search_trgm_idx').using('gin', t.searchText.op('gin_trgm_ops')),
    index('drawings_hac_search_idx').on(sql`(plant_fold(${t.hac}) COLLATE "C")`),
    check('drawings_work_status_ck', oneOf(t.workStatus, revisionStatuses)),
  ],
);

/** Revisi selalu baris baru; revisi Completed tidak pernah diubah isinya. */
export const revisions = pgTable(
  'drawing_revisions',
  {
    id: key('id', { length: 36 }).primaryKey(),
    drawingId: key('drawing_id', { length: 36 })
      .notNull()
      .references((): AnyPgColumn => drawings.id),
    revisionNo: varchar('revision_no', { length: 20 }).notNull(),
    status: varchar('status', { length: 24 }).notNull(),
    cycle: integer('cycle').notNull().default(0),
    workingFileId: key('working_file_id', { length: 36 }),
    issuedFileId: key('issued_file_id', { length: 36 }),
    verifyToken: key('verify_token', { length: 64 }),
    stampX: doublePrecision('stamp_x'),
    stampY: doublePrecision('stamp_y'),
    stampScale: varchar('stamp_scale', { length: 8 }),
    changeNote: varchar('change_note', { length: 1000 }).notNull().default(''),
    createdById: key('created_by_id', { length: 36 }).notNull(),
    createdByName: varchar('created_by_name', { length: 100 }).notNull(),
    submittedById: key('submitted_by_id', { length: 36 }),
    submittedByName: varchar('submitted_by_name', { length: 100 }),
    submittedAt: timestamp('submitted_at', { withTimezone: true, precision: 3 }),
    completedAt: timestamp('completed_at', { withTimezone: true, precision: 3 }),
    obsoleteAt: timestamp('obsolete_at', { withTimezone: true, precision: 3 }),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true, precision: 3 }),
    cancelReason: varchar('cancel_reason', { length: 500 }),
    cancelledById: key('cancelled_by_id', { length: 36 }),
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
    check('drawing_revisions_status_ck', oneOf(t.status, revisionStatuses)),
    uniqueIndex('drawing_revisions_verify_token_uq')
      .on(t.verifyToken)
      .where(sql`${t.verifyToken} IS NOT NULL`),
    check('drawing_revisions_stamp_x_ck', sql`${t.stampX} BETWEEN 0 AND 1`),
    check('drawing_revisions_stamp_y_ck', sql`${t.stampY} BETWEEN 0 AND 1`),
    check('drawing_revisions_stamp_scale_ck', oneOf(t.stampScale, ['sm', 'md', 'lg'])),
  ],
);

/** Approval plan per revisi (PRD §4.2): level 1 wajib, level 2 opsional; satu baris per level. */
export const approvalSteps = pgTable(
  'revision_approval_steps',
  {
    id: key('id', { length: 36 }).primaryKey(),
    revisionId: key('revision_id', { length: 36 })
      .notNull()
      .references(() => revisions.id),
    level: integer('level').notNull(),
    assigneeId: key('assignee_id', { length: 36 }).notNull(),
    assigneeName: varchar('assignee_name', { length: 100 }).notNull(),
    assignedById: key('assigned_by_id', { length: 36 }).notNull(),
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
    id: key('id', { length: 36 }).primaryKey(),
    revisionId: key('revision_id', { length: 36 })
      .notNull()
      .references(() => revisions.id),
    drawingId: key('drawing_id', { length: 36 }).notNull(),
    cycle: integer('cycle').notNull(),
    level: integer('level').notNull(),
    decision: varchar('decision', { length: 12 }).notNull(), // approved | rejected
    note: varchar('note', { length: 1000 }).notNull().default(''),
    actorId: key('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    actorRole: varchar('actor_role', { length: 16 }).notNull(),
    reviewedFileId: key('reviewed_file_id', { length: 36 }),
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
    id: key('id', { length: 36 }).primaryKey(),
    number: varchar('number', { length: 20 }).notNull().unique(),
    requesterId: key('requester_id', { length: 36 }).notNull(),
    requesterName: varchar('requester_name', { length: 100 }).notNull(),
    hac: varchar('hac', { length: 40 }).notNull(),
    description: text('description').notNull(),
    purpose: varchar('purpose', { length: 1000 }).notNull(),
    status: varchar('status', { length: 32 }).notNull(),
    reviewerId: key('reviewer_id', { length: 36 }),
    reviewerName: varchar('reviewer_name', { length: 100 }),
    reviewNote: varchar('review_note', { length: 1000 }).notNull().default(''),
    drafterId: key('drafter_id', { length: 36 }),
    drafterName: varchar('drafter_name', { length: 100 }),
    drafterNote: varchar('drafter_note', { length: 1000 }).notNull().default(''),
    drawingId: key('drawing_id', { length: 36 }),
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
    id: key('id', { length: 36 }).primaryKey(),
    recipientId: key('recipient_id', { length: 36 }).notNull(),
    kind: varchar('kind', { length: 40 }).notNull(),
    title: varchar('title', { length: 200 }).notNull(),
    body: varchar('body', { length: 500 }).notNull(),
    href: varchar('href', { length: 300 }).notNull(),
    sourceKey: key('source_key', { length: 191 }).notNull().unique(),
    readAt: timestamp('read_at', { withTimezone: true, precision: 3 }),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    index('drawing_notifications_recipient_idx').on(t.recipientId, t.createdAt),
    index('drawing_notifications_unread_idx')
      .on(t.recipientId, t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())
      .where(sql`${t.readAt} IS NULL`),
  ],
);

/** Idempotency-Key per actor; respons disimpan untuk replay payload yang sama. */
export const idempotency = pgTable(
  'drawing_idempotency',
  {
    id: key('id', { length: 36 }).primaryKey(),
    actorId: key('actor_id', { length: 36 }).notNull(),
    key: key('request_key', { length: 128 }).notNull(),
    hash: char('payload_hash', { length: 64 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetId: key('target_id', { length: 36 }).notNull(),
    status: integer('status').notNull(),
    response: text('response').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [uniqueIndex('drawing_idempotency_actor_key_uq').on(t.actorId, t.key)],
);

/**
 * Metadata file di object storage. `staged` belum dirujuk, sedangkan `attached` sudah dirujuk.
 * File staged kedaluwarsa atau file yang diganti sebelum submit pertama ditandai `orphaned` sebelum objek storage dihapus.
 */
export const files = pgTable(
  'drawing_files',
  {
    id: key('id', { length: 36 }).primaryKey(),
    kind: varchar('kind', { length: 8 }).notNull(), // pdf | image
    purpose: varchar('purpose', { length: 16 }), // working | issued | attachment | reference (diisi saat attach)
    storageKey: key('storage_key', { length: 200 }).notNull().unique(),
    originalName: varchar('original_name', { length: 200 }).notNull(),
    mime: varchar('mime', { length: 64 }).notNull(),
    size: bigint('size', { mode: 'number' }).notNull(),
    sha256: char('sha256', { length: 64 }).notNull(),
    pageCount: integer('page_count'),
    // Thumbnail WebP ≤ 480 px untuk gambar; null untuk PDF dan gambar sebelum 2026-11.
    thumbStorageKey: key('thumb_storage_key', { length: 200 }).unique(),
    thumbSize: bigint('thumb_size', { mode: 'number' }),
    thumbSha256: char('thumb_sha256', { length: 64 }),
    status: varchar('status', { length: 12 }).notNull(),
    ownerId: key('owner_id', { length: 36 }).notNull(),
    ownerName: varchar('owner_name', { length: 100 }).notNull(),
    parentType: varchar('parent_type', { length: 16 }),
    parentId: key('parent_id', { length: 36 }),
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
    id: key('id', { length: 36 }).primaryKey(),
    actorId: key('actor_id', { length: 36 }).notNull(),
    actorName: varchar('actor_name', { length: 100 }).notNull(),
    action: varchar('action', { length: 64 }).notNull(),
    targetType: varchar('target_type', { length: 16 }).notNull(),
    targetId: key('target_id', { length: 36 }).notNull(),
    drawingId: key('drawing_id', { length: 36 }),
    details: text('details').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull(),
  },
  (t) => [
    index('drawing_audit_time_idx').on(t.createdAt, t.id),
    index('drawing_audit_drawing_idx').on(t.drawingId, t.createdAt),
  ],
);

export const searchOutbox = pgTable('search_outbox', searchOutboxColumns, (t) => [
  index('drawings_search_outbox_next_idx').on(t.nextAttemptAt, t.id),
]);

/** Antrean persisten warming preview PDF halaman 1 untuk menggantikan batas in-memory 20 item. */
export const previewWarmJobs = pgTable(
  'preview_warm_jobs',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    sha256: char('sha256', { length: 64 }).notNull(),
    storageKey: key('storage_key', { length: 200 }).notNull(),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
    lastError: text('last_error'),
    createdAt: timestamp('created_at', { withTimezone: true, precision: 3 }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('preview_warm_jobs_sha256_uq').on(t.sha256),
    index('preview_warm_jobs_next_idx').on(t.nextAttemptAt, t.id),
  ],
);
