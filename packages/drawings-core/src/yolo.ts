import { desc, eq, inArray, lt, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  MAX_OTHER_HACS,
  browseWorkbenchTable,
  cleanOtherHacs,
  databaseErrorCode,
  deleteWorkbenchRows,
  isYoloAdmin,
  listWorkbenchTables,
  normalizeHac,
  optionalYoloFlag,
  revisionStatuses,
  updateWorkbenchRow,
  type Identity,
  type YoloImpactPreview,
  type YoloTableSpec,
  type YoloUtilityMeta,
  type YoloUtilityResult,
} from '@plant/contracts';
import { postgresWorkbenchExecutor } from '@plant/server/postgres';
import {
  approvalActions,
  approvalSteps,
  audit,
  disciplines,
  drawingHacs,
  drawings,
  files,
  idempotency,
  notifications,
  requests,
  revisions,
  sequences,
} from './postgres-schema';
import { getStorage } from './storage';
import { auditEntry, db, parse, writeAudit } from './support';
import { enqueueDrawingsSearch, scheduleDrawingsSearchFlush } from './search';

export function requireDrawingsYolo(actor: Identity) {
  if (!actor.yoloAdmin || !isYoloAdmin(actor, process.env.YOLO_ADMIN_EMAILS)) {
    throw new AppError(403, 'Akses YOLO-MODE hanya untuk developer yang terdaftar di YOLO_ADMIN_EMAILS.');
  }
}

function normalizeUuidList(raw: unknown, max = 50): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) {
    throw new AppError(400, `Pilih 1 sampai ${max} item.`);
  }
  return Array.from(
    new Set(
      raw.map((id) => {
        if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/i.test(id.trim())) {
          throw new AppError(400, 'ID tidak valid.');
        }
        return id.trim();
      }),
    ),
  );
}

function formatMb(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

async function deleteStorageKeysAfterCommit(keys: Iterable<string>) {
  const unique = Array.from(new Set(keys)).filter(Boolean);
  if (!unique.length) return { deletedObjects: 0, failedObjects: 0 };
  let storage;
  try {
    storage = getStorage();
  } catch {
    return { deletedObjects: 0, failedObjects: unique.length };
  }
  let deletedObjects = 0;
  let failedObjects = 0;
  for (const key of unique) {
    try {
      await storage.delete(key);
      deletedObjects++;
    } catch {
      failedObjects++;
    }
  }
  return { deletedObjects, failedObjects };
}

function collectFileKeysAndBytes(
  fileRows: Array<{
    storageKey: string;
    size: number;
    thumbStorageKey: string | null;
    thumbSize: number | null;
  }>,
) {
  const keys: string[] = [];
  let totalBytes = 0;
  for (const f of fileRows) {
    keys.push(f.storageKey);
    totalBytes += Number(f.size || 0);
    if (f.thumbStorageKey) {
      keys.push(f.thumbStorageKey);
      totalBytes += Number(f.thumbSize || 0);
    }
  }
  return { keys, totalBytes };
}

export async function yoloPreviewDeleteDrawings(
  actor: Identity,
  rawIds: unknown,
): Promise<YoloImpactPreview> {
  requireDrawingsYolo(actor);
  const ids = normalizeUuidList(rawIds);
  const database = db();
  const drawingRows = await database.select().from(drawings).where(inArray(drawings.id, ids));
  if (drawingRows.length !== ids.length) throw new AppError(404, 'Sebagian drawing tidak ditemukan.');

  const revRows = await database.select().from(revisions).where(inArray(revisions.drawingId, ids));
  const revIds = revRows.map((r) => r.id);
  const actionRows = await database
    .select({ id: approvalActions.id, reviewedFileId: approvalActions.reviewedFileId })
    .from(approvalActions)
    .where(inArray(approvalActions.drawingId, ids));
  const actionIds = actionRows.map((a) => a.id);

  const fileIds = Array.from(
    new Set(
      [
        ...revRows.flatMap((r) => [r.workingFileId, r.issuedFileId]),
        ...actionRows.map((a) => a.reviewedFileId),
      ].filter((v): v is string => !!v),
    ),
  );

  const fileConditions = [];
  if (fileIds.length) fileConditions.push(inArray(files.id, fileIds));
  if (revIds.length) {
    fileConditions.push(
      sql`(${files.parentType} = 'revision' AND ${files.parentId} IN (${sql.join(
        revIds.map((r) => sql`${r}`),
        sql`, `,
      )}))`,
    );
  }
  if (actionIds.length) {
    fileConditions.push(
      sql`(${files.parentType} = 'action' AND ${files.parentId} IN (${sql.join(
        actionIds.map((a) => sql`${a}`),
        sql`, `,
      )}))`,
    );
  }

  const linkedFiles = fileConditions.length
    ? await database
        .select()
        .from(files)
        .where(or(...fileConditions))
    : [];
  const { totalBytes } = collectFileKeysAndBytes(linkedFiles);

  const linkedRequests = await database
    .select({ id: requests.id })
    .from(requests)
    .where(inArray(requests.drawingId, ids));

  return {
    targetCount: drawingRows.length,
    summary: `Menghapus permanen ${drawingRows.length} drawing beserta revisi, riwayat approval, dan file PDF/gambar di storage.`,
    impacts: [
      `${drawingRows.length} drawing (${drawingRows
        .map((d) => d.number || d.title || d.id.slice(0, 8))
        .slice(0, 4)
        .join(', ')}${drawingRows.length > 4 ? '…' : ''})`,
      `${revRows.length} revisi (drawing_revisions)`,
      `${actionRows.length} catatan keputusan approval`,
      `${linkedFiles.length} file di storage (${formatMb(totalBytes)}) akan dihapus permanen`,
      ...(linkedRequests.length
        ? [`${linkedRequests.length} Drawing Request akan dilepas tautannya (drawing_id = NULL)`]
        : []),
    ],
    heavyCascade: drawingRows.length >= 2 || revRows.length > 0 || linkedFiles.length > 0,
  };
}

export async function yoloDeleteDrawings(actor: Identity, rawIds: unknown) {
  requireDrawingsYolo(actor);
  const ids = normalizeUuidList(rawIds);
  const { deletedCount, storageKeys, linkedRequestsUnlinked, deletedRevisions, deletedFiles } =
    await db().transaction(async (tx) => {
      const drawingRows = await tx.select().from(drawings).where(inArray(drawings.id, ids)).for('update');
      if (drawingRows.length !== ids.length) throw new AppError(404, 'Sebagian drawing tidak ditemukan.');

      const revRows = await tx
        .select()
        .from(revisions)
        .where(inArray(revisions.drawingId, ids))
        .for('update');
      const revIds = revRows.map((r) => r.id);

      const actionRows = await tx
        .select()
        .from(approvalActions)
        .where(inArray(approvalActions.drawingId, ids))
        .for('update');
      const actionIds = actionRows.map((a) => a.id);

      const fileIds = Array.from(
        new Set(
          [
            ...revRows.flatMap((r) => [r.workingFileId, r.issuedFileId]),
            ...actionRows.map((a) => a.reviewedFileId),
          ].filter((v): v is string => !!v),
        ),
      );
      const fileConditions = [];
      if (fileIds.length) fileConditions.push(inArray(files.id, fileIds));
      if (revIds.length) {
        fileConditions.push(
          sql`(${files.parentType} = 'revision' AND ${files.parentId} IN (${sql.join(
            revIds.map((r) => sql`${r}`),
            sql`, `,
          )}))`,
        );
      }
      if (actionIds.length) {
        fileConditions.push(
          sql`(${files.parentType} = 'action' AND ${files.parentId} IN (${sql.join(
            actionIds.map((a) => sql`${a}`),
            sql`, `,
          )}))`,
        );
      }
      const linkedFiles = fileConditions.length
        ? await tx
            .select()
            .from(files)
            .where(or(...fileConditions))
            .for('update')
        : [];
      const { keys } = collectFileKeysAndBytes(linkedFiles);

      const linkedRequests = await tx
        .select({ id: requests.id })
        .from(requests)
        .where(inArray(requests.drawingId, ids));
      if (linkedRequests.length) {
        await tx
          .update(requests)
          .set({ drawingId: null, updatedAt: new Date() })
          .where(inArray(requests.drawingId, ids));
      }

      for (const dId of ids) {
        await tx.delete(notifications).where(sql`${notifications.href} LIKE ${`/drawings/library/${dId}%`}`);
      }
      await tx.delete(idempotency).where(inArray(idempotency.targetId, ids));
      if (revIds.length) {
        await tx.delete(approvalSteps).where(inArray(approvalSteps.revisionId, revIds));
      }
      await tx.delete(approvalActions).where(inArray(approvalActions.drawingId, ids));
      await tx.delete(revisions).where(inArray(revisions.drawingId, ids));
      await tx.delete(drawingHacs).where(inArray(drawingHacs.drawingId, ids));
      if (linkedFiles.length) {
        await tx.delete(files).where(
          inArray(
            files.id,
            linkedFiles.map((f) => f.id),
          ),
        );
      }
      await tx.delete(drawings).where(inArray(drawings.id, ids));
      await enqueueDrawingsSearch(
        tx,
        ids.map((id) => ({ entityType: 'drawing', entityId: id, op: 'delete' })),
      );

      await writeAudit(
        tx,
        actor,
        'yolo.drawing.deleted',
        'drawing',
        ids[0],
        {
          count: drawingRows.length,
          drawings: drawingRows.map((d) => ({
            id: d.id,
            number: d.number,
            title: d.title,
            hac: d.hac,
            workStatus: d.workStatus,
          })),
          deletedRevisions: revIds.length,
          deletedFiles: linkedFiles.length,
          unlinkedRequests: linkedRequests.length,
        },
        null,
      );

      return {
        deletedCount: drawingRows.length,
        storageKeys: keys,
        linkedRequestsUnlinked: linkedRequests.length,
        deletedRevisions: revIds.length,
        deletedFiles: linkedFiles.length,
      };
    });

  scheduleDrawingsSearchFlush();
  const storageResult = await deleteStorageKeysAfterCommit(storageKeys);
  return {
    deletedCount,
    deletedRevisions,
    deletedFiles,
    linkedRequestsUnlinked,
    ...storageResult,
  };
}

export async function yoloPreviewDeleteRevision(
  actor: Identity,
  revisionId: string,
): Promise<YoloImpactPreview> {
  requireDrawingsYolo(actor);
  if (!/^[0-9a-f-]{36}$/i.test(revisionId)) throw new AppError(404, 'Revisi tidak ditemukan.');
  const database = db();
  const [rev] = await database.select().from(revisions).where(eq(revisions.id, revisionId));
  if (!rev) throw new AppError(404, 'Revisi tidak ditemukan.');

  const allRevs = await database.select().from(revisions).where(eq(revisions.drawingId, rev.drawingId));
  if (allRevs.length <= 1) {
    throw new AppError(409, 'Ini satu-satunya revisi; hapus drawing-nya secara keseluruhan.');
  }

  const actions = await database
    .select()
    .from(approvalActions)
    .where(eq(approvalActions.revisionId, revisionId));
  const actionIds = actions.map((a) => a.id);
  const fileIds = Array.from(
    new Set(
      [rev.workingFileId, rev.issuedFileId, ...actions.map((a) => a.reviewedFileId)].filter(
        (v): v is string => !!v,
      ),
    ),
  );
  const fileConditions = [];
  if (fileIds.length) fileConditions.push(inArray(files.id, fileIds));
  fileConditions.push(sql`(${files.parentType} = 'revision' AND ${files.parentId} = ${revisionId})`);
  if (actionIds.length) {
    fileConditions.push(
      sql`(${files.parentType} = 'action' AND ${files.parentId} IN (${sql.join(
        actionIds.map((a) => sql`${a}`),
        sql`, `,
      )}))`,
    );
  }
  const linkedFiles = await database
    .select()
    .from(files)
    .where(or(...fileConditions));
  const { totalBytes } = collectFileKeysAndBytes(linkedFiles);

  return {
    targetCount: 1,
    summary: `Menghapus revisi Rev ${rev.revisionNo} (${rev.status}) dan memulihkan pointer revisi drawing.`,
    impacts: [
      `1 revisi: Rev ${rev.revisionNo} (${rev.status})`,
      `${actions.length} riwayat keputusan approval`,
      `${linkedFiles.length} file PDF/gambar di storage (${formatMb(totalBytes)})`,
      'Pointer currentRevisionId/releasedRevisionId drawing akan disesuaikan ke revisi tersisa.',
    ],
    heavyCascade: linkedFiles.length > 0 || rev.status === 'completed',
  };
}

export async function yoloDeleteRevision(actor: Identity, revisionId: string) {
  requireDrawingsYolo(actor);
  if (!/^[0-9a-f-]{36}$/i.test(revisionId)) throw new AppError(404, 'Revisi tidak ditemukan.');

  const { drawingId, storageKeys, nextCurrentId, nextReleasedId, nextWorkStatus } = await db().transaction(
    async (tx) => {
      const [rev] = await tx.select().from(revisions).where(eq(revisions.id, revisionId)).for('update');
      if (!rev) throw new AppError(404, 'Revisi tidak ditemukan.');
      const [d] = await tx.select().from(drawings).where(eq(drawings.id, rev.drawingId)).for('update');
      if (!d) throw new AppError(404, 'Drawing induk tidak ditemukan.');

      const remainingRevs = (
        await tx
          .select()
          .from(revisions)
          .where(eq(revisions.drawingId, d.id))
          .orderBy(desc(revisions.createdAt), desc(revisions.id))
          .for('update')
      ).filter((r) => r.id !== revisionId);

      if (remainingRevs.length === 0) {
        throw new AppError(409, 'Ini satu-satunya revisi; hapus drawing-nya secara keseluruhan.');
      }

      const actions = await tx
        .select()
        .from(approvalActions)
        .where(eq(approvalActions.revisionId, revisionId))
        .for('update');
      const actionIds = actions.map((a) => a.id);
      const fileIds = Array.from(
        new Set(
          [rev.workingFileId, rev.issuedFileId, ...actions.map((a) => a.reviewedFileId)].filter(
            (v): v is string => !!v,
          ),
        ),
      );
      const fileConditions = [];
      if (fileIds.length) fileConditions.push(inArray(files.id, fileIds));
      fileConditions.push(sql`(${files.parentType} = 'revision' AND ${files.parentId} = ${revisionId})`);
      if (actionIds.length) {
        fileConditions.push(
          sql`(${files.parentType} = 'action' AND ${files.parentId} IN (${sql.join(
            actionIds.map((a) => sql`${a}`),
            sql`, `,
          )}))`,
        );
      }
      const linkedFiles = await tx
        .select()
        .from(files)
        .where(or(...fileConditions))
        .for('update');
      const { keys } = collectFileKeysAndBytes(linkedFiles);

      await tx.delete(approvalSteps).where(eq(approvalSteps.revisionId, revisionId));
      await tx.delete(approvalActions).where(eq(approvalActions.revisionId, revisionId));
      if (linkedFiles.length) {
        await tx.delete(files).where(
          inArray(
            files.id,
            linkedFiles.map((f) => f.id),
          ),
        );
      }
      await tx.delete(revisions).where(eq(revisions.id, revisionId));

      const now = new Date();
      let released = remainingRevs.find((r) => r.status === 'completed') ?? null;
      if (!released && d.releasedRevisionId === revisionId) {
        const prevObsolete = remainingRevs.find((r) => r.status === 'obsolete');
        if (prevObsolete) {
          await tx
            .update(revisions)
            .set({ status: 'completed', obsoleteAt: null, updatedAt: now })
            .where(eq(revisions.id, prevObsolete.id));
          released = { ...prevObsolete, status: 'completed', obsoleteAt: null };
        }
      }
      const activeNonCancelled = remainingRevs.find((r) => r.status !== 'cancelled') ?? remainingRevs[0];
      const current = activeNonCancelled ?? released ?? remainingRevs[0];
      const workStatus = d.voidedAt ? d.workStatus : current.status;
      const releasedAt = released ? (released.completedAt ?? d.releasedAt) : null;

      await tx
        .update(drawings)
        .set({
          currentRevisionId: current.id,
          releasedRevisionId: released ? released.id : null,
          releasedAt,
          workStatus,
          version: d.version + 1,
          updatedAt: now,
        })
        .where(eq(drawings.id, d.id));
      await enqueueDrawingsSearch(tx, [{ entityType: 'drawing', entityId: d.id, op: 'upsert' }]);

      await writeAudit(
        tx,
        actor,
        'yolo.revision.deleted',
        'revision',
        revisionId,
        {
          revisionNo: rev.revisionNo,
          status: rev.status,
          drawingId: d.id,
          nextCurrentId: current.id,
          nextReleasedId: released?.id ?? null,
        },
        d.id,
        now,
      );

      return {
        drawingId: d.id,
        storageKeys: keys,
        nextCurrentId: current.id,
        nextReleasedId: released?.id ?? null,
        nextWorkStatus: workStatus,
      };
    },
  );

  scheduleDrawingsSearchFlush();
  const storageResult = await deleteStorageKeysAfterCommit(storageKeys);
  return {
    deleted: true,
    drawingId,
    nextCurrentId,
    nextReleasedId,
    nextWorkStatus,
    ...storageResult,
  };
}

export async function yoloPreviewDeleteRequests(
  actor: Identity,
  rawIds: unknown,
): Promise<YoloImpactPreview> {
  requireDrawingsYolo(actor);
  const ids = normalizeUuidList(rawIds);
  const database = db();
  const reqRows = await database.select().from(requests).where(inArray(requests.id, ids));
  if (reqRows.length !== ids.length) throw new AppError(404, 'Sebagian request tidak ditemukan.');

  const linkedFiles = await database
    .select()
    .from(files)
    .where(
      sql`${files.parentType} = 'request' AND ${files.parentId} IN (${sql.join(
        ids.map((id) => sql`${id}`),
        sql`, `,
      )})`,
    );
  const { totalBytes } = collectFileKeysAndBytes(linkedFiles);

  const linkedDrawings = await database
    .select({ id: drawings.id })
    .from(drawings)
    .where(inArray(drawings.requestId, ids));

  return {
    targetCount: reqRows.length,
    summary: `Menghapus permanen ${reqRows.length} Drawing Request beserta gambar referensinya.`,
    impacts: [
      `${reqRows.length} request (${reqRows
        .map((r) => r.number)
        .slice(0, 4)
        .join(', ')}${reqRows.length > 4 ? '…' : ''})`,
      `${linkedFiles.length} gambar referensi di storage (${formatMb(totalBytes)})`,
      ...(linkedDrawings.length
        ? [`${linkedDrawings.length} drawing akan dilepas tautannya (request_id = NULL)`]
        : []),
    ],
    heavyCascade: reqRows.length >= 2 || linkedFiles.length > 0,
  };
}

export async function yoloDeleteRequests(actor: Identity, rawIds: unknown) {
  requireDrawingsYolo(actor);
  const ids = normalizeUuidList(rawIds);
  const { deletedCount, storageKeys } = await db().transaction(async (tx) => {
    const reqRows = await tx.select().from(requests).where(inArray(requests.id, ids)).for('update');
    if (reqRows.length !== ids.length) throw new AppError(404, 'Sebagian request tidak ditemukan.');

    const linkedFiles = await tx
      .select()
      .from(files)
      .where(
        sql`${files.parentType} = 'request' AND ${files.parentId} IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `,
        )})`,
      )
      .for('update');
    const { keys } = collectFileKeysAndBytes(linkedFiles);

    await tx
      .update(drawings)
      .set({ requestId: null, updatedAt: new Date() })
      .where(inArray(drawings.requestId, ids));
    if (linkedFiles.length) {
      await tx.delete(files).where(
        inArray(
          files.id,
          linkedFiles.map((f) => f.id),
        ),
      );
    }
    await tx.delete(requests).where(inArray(requests.id, ids));
    await enqueueDrawingsSearch(
      tx,
      ids.map((id) => ({ entityType: 'request', entityId: id, op: 'delete' })),
    );

    await writeAudit(tx, actor, 'yolo.request.deleted', 'request', ids[0], {
      count: reqRows.length,
      numbers: reqRows.map((r) => r.number),
      deletedFiles: linkedFiles.length,
    });
    return { deletedCount: reqRows.length, storageKeys: keys };
  });

  scheduleDrawingsSearchFlush();
  const storageResult = await deleteStorageKeysAfterCommit(storageKeys);
  return { deletedCount, ...storageResult };
}

export async function yoloPreviewDeleteDisciplines(
  actor: Identity,
  rawIds: unknown,
): Promise<YoloImpactPreview> {
  requireDrawingsYolo(actor);
  const ids = normalizeUuidList(rawIds);
  const database = db();
  const rows = await database.select().from(disciplines).where(inArray(disciplines.id, ids));
  if (rows.length !== ids.length) throw new AppError(404, 'Sebagian Discipline tidak ditemukan.');

  const linkedDrawings = await database
    .select({ id: drawings.id })
    .from(drawings)
    .where(inArray(drawings.disciplineId, ids));

  return {
    targetCount: rows.length,
    summary: `Menghapus permanen ${rows.length} master Discipline.`,
    impacts: [
      `${rows.length} master Discipline (${rows.map((r) => r.name).join(', ')})`,
      ...(linkedDrawings.length
        ? [`${linkedDrawings.length} drawing akan diset disciplineId = NULL`]
        : ['Tidak ada drawing yang merujuk Discipline ini']),
    ],
    heavyCascade: rows.length >= 2 || linkedDrawings.length > 0,
  };
}

export async function yoloDeleteDisciplines(actor: Identity, rawIds: unknown) {
  requireDrawingsYolo(actor);
  const ids = normalizeUuidList(rawIds);
  try {
    return await db().transaction(async (tx) => {
      const rows = await tx.select().from(disciplines).where(inArray(disciplines.id, ids)).for('update');
      if (rows.length !== ids.length) throw new AppError(404, 'Sebagian Discipline tidak ditemukan.');

      const linkedDrawings = await tx
        .select({ id: drawings.id })
        .from(drawings)
        .where(inArray(drawings.disciplineId, ids));
      await tx
        .update(drawings)
        .set({ disciplineId: null, updatedAt: new Date() })
        .where(inArray(drawings.disciplineId, ids));
      if (linkedDrawings.length) {
        await enqueueDrawingsSearch(
          tx,
          linkedDrawings.map((d) => ({ entityType: 'drawing', entityId: d.id, op: 'upsert' })),
        );
      }
      await tx.delete(disciplines).where(inArray(disciplines.id, ids));
      await writeAudit(tx, actor, 'yolo.discipline.deleted', 'discipline', ids[0], {
        count: rows.length,
        names: rows.map((r) => r.name),
      });
      return { deletedCount: rows.length };
    });
  } finally {
    scheduleDrawingsSearchFlush();
  }
}

const forceDrawingSchema = z
  .object({
    number: z.string().trim().max(100).nullable().optional(),
    title: z.string().trim().max(255).nullable().optional(),
    hac: z.string().transform(normalizeHac).pipe(z.string().min(1).max(40)).optional(),
    otherHacs: z
      .array(z.string().transform(normalizeHac).pipe(z.string().min(1).max(40)))
      .max(MAX_OTHER_HACS)
      .optional(),
    disciplineId: z.string().uuid().nullable().optional(),
    description: z.string().max(10000).optional(),
    ownerId: z.string().min(1).max(36).optional(),
    ownerName: z.string().trim().min(1).max(100).optional(),
    workStatus: z.enum(revisionStatuses).optional(),
    source: z.enum(['standard', 'legacy']).optional(),
    legacyNote: z.string().max(5000).nullable().optional(),
    unvoid: z.boolean().optional(),
  })
  .strict();

export async function yoloForceUpdateDrawing(
  actor: Identity,
  id: string,
  body: unknown,
  directory?: () => Promise<Array<{ id: string; name: string }>>,
) {
  requireDrawingsYolo(actor);
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError(404, 'Drawing tidak ditemukan.');
  const data = parse(forceDrawingSchema, body);
  if (Object.keys(data).length === 0) throw new AppError(400, 'Tidak ada field yang diubah.');

  let resolvedOwnerName = data.ownerName;
  if (data.ownerId && !resolvedOwnerName && directory) {
    const people = await directory().catch(() => []);
    const found = people.find((p) => p.id === data.ownerId);
    if (found) resolvedOwnerName = found.name;
  }

  try {
    return await db().transaction(async (tx) => {
      const [d] = await tx.select().from(drawings).where(eq(drawings.id, id)).for('update');
      if (!d) throw new AppError(404, 'Drawing tidak ditemukan.');

      if (data.disciplineId) {
        const [disc] = await tx
          .select({ id: disciplines.id })
          .from(disciplines)
          .where(eq(disciplines.id, data.disciplineId));
        if (!disc) throw new AppError(400, 'Discipline tidak ditemukan.');
      }

      const now = new Date();
      const nextHac = data.hac ?? d.hac;
      let nextWorkStatus = data.workStatus ?? d.workStatus;
      const patch: Partial<typeof drawings.$inferInsert> = {
        number: data.number !== undefined ? (data.number ? data.number.trim() : null) : d.number,
        title: data.title !== undefined ? (data.title ? data.title.trim() : null) : d.title,
        hac: nextHac,
        disciplineId: data.disciplineId !== undefined ? data.disciplineId : d.disciplineId,
        description: data.description !== undefined ? data.description.trim() : d.description,
        ownerId: data.ownerId ?? d.ownerId,
        ownerName: resolvedOwnerName ?? d.ownerName,
        source: data.source ?? d.source,
        legacyNote: data.legacyNote !== undefined ? data.legacyNote : d.legacyNote,
        updatedAt: now,
        version: d.version + 1,
      };

      if (data.unvoid) {
        patch.voidedAt = null;
        patch.voidReason = null;
        patch.voidedById = null;
        patch.voidedByName = null;
        if (!data.workStatus && d.currentRevisionId) {
          const [rev] = await tx
            .select({ status: revisions.status })
            .from(revisions)
            .where(eq(revisions.id, d.currentRevisionId));
          if (rev) nextWorkStatus = rev.status as typeof nextWorkStatus;
        }
      }
      patch.workStatus = nextWorkStatus;

      await tx.update(drawings).set(patch).where(eq(drawings.id, id));
      if (data.otherHacs !== undefined || data.hac !== undefined) {
        const currentOthers =
          data.otherHacs ??
          (
            await tx.select({ hac: drawingHacs.hac }).from(drawingHacs).where(eq(drawingHacs.drawingId, id))
          ).map((r) => r.hac);
        const cleaned = cleanOtherHacs(nextHac, currentOthers);
        await tx.delete(drawingHacs).where(eq(drawingHacs.drawingId, id));
        if (cleaned.length) {
          await tx
            .insert(drawingHacs)
            .values(cleaned.map((hac, position) => ({ drawingId: id, hac, position })));
        }
      }
      await enqueueDrawingsSearch(tx, [{ entityType: 'drawing', entityId: id, op: 'upsert' }]);

      await writeAudit(
        tx,
        actor,
        'yolo.drawing.force_updated',
        'drawing',
        id,
        {
          before: {
            number: d.number,
            title: d.title,
            hac: d.hac,
            workStatus: d.workStatus,
            voidedAt: d.voidedAt,
            ownerId: d.ownerId,
          },
          after: data,
        },
        id,
        now,
      );
      return { ok: true, id, version: patch.version };
    });
  } catch (e) {
    if (databaseErrorCode(e) === '23505') {
      throw new AppError(409, 'Nomor drawing aktif sudah digunakan drawing lain.', 'DUPLICATE_NUMBER');
    }
    throw e;
  } finally {
    scheduleDrawingsSearchFlush();
  }
}

export async function yoloPurgeOrphanFiles(
  actor: Identity,
  { includeAllStaged = false }: { includeAllStaged?: boolean } = {},
) {
  requireDrawingsYolo(actor);
  const statuses = optionalYoloFlag(includeAllStaged) ? ['orphaned', 'staged'] : ['orphaned'];
  // Uploads and stamped PDFs reach storage before their database transaction commits.
  // Unknown objects are report-only in drawings:reconcile, never safe to purge online.
  const { keys, totalBytes, count } = await db().transaction(async (tx) => {
    const targets = await tx.select().from(files).where(inArray(files.status, statuses)).for('update');
    if (targets.length) {
      await tx.delete(files).where(
        inArray(
          files.id,
          targets.map((f) => f.id),
        ),
      );
    }
    const selected = collectFileKeysAndBytes(targets);
    await writeAudit(tx, actor, 'yolo.files.purged', 'file', 'purge', {
      includeAllStaged,
      deletedDbRows: targets.length,
      selectedBytes: selected.totalBytes,
    });
    return { ...selected, count: targets.length };
  });
  const result = await deleteStorageKeysAfterCommit(keys);
  return {
    ok: true as const,
    deletedDbRows: count,
    unreferencedStorageObjects: 0,
    freedBytes: result.failedObjects ? 0 : totalBytes,
    ...result,
  };
}

export const drawingsWorkbenchTables: readonly YoloTableSpec[] = [
  {
    name: 'drawings',
    label: 'Drawings (drawings)',
    primaryKey: ['id'],
    defaultSort: { column: 'updated_at', dir: 'DESC' },
    searchColumns: ['id', 'number', 'title', 'hac', 'owner_name', 'work_status'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'number', type: 'string', nullable: true, maxLength: 100 },
      { name: 'title', type: 'string', nullable: true, maxLength: 255 },
      { name: 'hac', type: 'string', nullable: false, maxLength: 40 },
      { name: 'discipline_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'description', type: 'text', nullable: false },
      { name: 'owner_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'owner_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'source', type: 'string', nullable: false, maxLength: 12 },
      { name: 'legacy_note', type: 'text', nullable: true },
      { name: 'current_revision_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'released_revision_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'work_status', type: 'string', nullable: false, maxLength: 24 },
      { name: 'ever_submitted', type: 'boolean', nullable: false },
      { name: 'request_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'released_at', type: 'datetime', nullable: true },
      { name: 'voided_at', type: 'datetime', nullable: true },
      { name: 'void_reason', type: 'string', nullable: true, maxLength: 500 },
      { name: 'version', type: 'number', nullable: false },
      { name: 'number_active', type: 'string', nullable: true, generated: true, readOnly: true },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_revisions',
    label: 'Revisi Drawing (drawing_revisions)',
    primaryKey: ['id'],
    defaultSort: { column: 'updated_at', dir: 'DESC' },
    searchColumns: ['id', 'drawing_id', 'revision_no', 'status', 'change_note'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'drawing_id', type: 'string', nullable: false, readOnly: true },
      { name: 'revision_no', type: 'string', nullable: false, maxLength: 20 },
      { name: 'status', type: 'string', nullable: false, maxLength: 24 },
      { name: 'cycle', type: 'number', nullable: false },
      { name: 'working_file_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'issued_file_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'change_note', type: 'string', nullable: false, maxLength: 1000 },
      { name: 'submitted_at', type: 'datetime', nullable: true },
      { name: 'completed_at', type: 'datetime', nullable: true },
      { name: 'obsolete_at', type: 'datetime', nullable: true },
      { name: 'cancelled_at', type: 'datetime', nullable: true },
      { name: 'cancel_reason', type: 'string', nullable: true, maxLength: 500 },
      { name: 'revision_active', type: 'string', nullable: true, generated: true, readOnly: true },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_hacs',
    label: 'HAC Tambahan (drawing_hacs)',
    primaryKey: ['drawing_id', 'hac'],
    defaultSort: { column: 'drawing_id', dir: 'ASC' },
    searchColumns: ['drawing_id', 'hac'],
    columns: [
      { name: 'drawing_id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'hac', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'position', type: 'number', nullable: false },
    ],
  },
  {
    name: 'revision_approval_steps',
    label: 'Rencana Approval (revision_approval_steps)',
    primaryKey: ['id'],
    defaultSort: { column: 'assigned_at', dir: 'DESC' },
    searchColumns: ['id', 'revision_id', 'assignee_name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'revision_id', type: 'string', nullable: false, readOnly: true },
      { name: 'level', type: 'number', nullable: false },
      { name: 'assignee_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'assignee_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'assigned_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'approval_actions',
    label: 'Keputusan Approval (approval_actions)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'revision_id', 'drawing_id', 'decision', 'actor_name', 'note'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'revision_id', type: 'string', nullable: false, readOnly: true },
      { name: 'drawing_id', type: 'string', nullable: false, readOnly: true },
      { name: 'cycle', type: 'number', nullable: false },
      { name: 'level', type: 'number', nullable: false },
      { name: 'decision', type: 'string', nullable: false, maxLength: 12 },
      { name: 'note', type: 'string', nullable: false, maxLength: 1000 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_requests',
    label: 'Drawing Requests (drawing_requests)',
    primaryKey: ['id'],
    defaultSort: { column: 'updated_at', dir: 'DESC' },
    searchColumns: ['id', 'number', 'hac', 'status', 'requester_name', 'drafter_name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'number', type: 'string', nullable: false, maxLength: 20 },
      { name: 'requester_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'hac', type: 'string', nullable: false, maxLength: 40 },
      { name: 'description', type: 'text', nullable: false },
      { name: 'purpose', type: 'string', nullable: false, maxLength: 1000 },
      { name: 'status', type: 'string', nullable: false, maxLength: 32 },
      { name: 'reviewer_name', type: 'string', nullable: true, maxLength: 100 },
      { name: 'review_note', type: 'string', nullable: false, maxLength: 1000 },
      { name: 'drafter_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'drafter_name', type: 'string', nullable: true, maxLength: 100 },
      { name: 'drawing_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'close_reason', type: 'string', nullable: true, maxLength: 500 },
      { name: 'version', type: 'number', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'disciplines',
    label: 'Master Discipline (disciplines)',
    primaryKey: ['id'],
    defaultSort: { column: 'sort_order', dir: 'ASC' },
    searchColumns: ['id', 'name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'active', type: 'boolean', nullable: false },
      { name: 'sort_order', type: 'number', nullable: false },
      { name: 'version', type: 'number', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_files',
    label: 'File Storage Metadata (drawing_files)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'original_name', 'storage_key', 'status', 'kind', 'owner_name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'kind', type: 'string', nullable: false, maxLength: 8 },
      { name: 'purpose', type: 'string', nullable: true, maxLength: 16 },
      { name: 'storage_key', type: 'string', nullable: false, readOnly: true },
      { name: 'original_name', type: 'string', nullable: false, maxLength: 200 },
      { name: 'mime', type: 'string', nullable: false, maxLength: 64 },
      { name: 'size', type: 'number', nullable: false, readOnly: true },
      { name: 'status', type: 'string', nullable: false, maxLength: 12 },
      { name: 'owner_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'parent_type', type: 'string', nullable: true, maxLength: 16 },
      { name: 'parent_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_notifications',
    label: 'Notifikasi (drawing_notifications)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'recipient_id', 'kind', 'title', 'href'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'recipient_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'kind', type: 'string', nullable: false, maxLength: 40 },
      { name: 'title', type: 'string', nullable: false, maxLength: 200 },
      { name: 'body', type: 'string', nullable: false, maxLength: 500 },
      { name: 'href', type: 'string', nullable: false, maxLength: 300 },
      { name: 'read_at', type: 'datetime', nullable: true },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_sequences',
    label: 'Sekuens Request (drawing_sequences)',
    primaryKey: ['kind', 'year'],
    defaultSort: { column: 'year', dir: 'DESC' },
    searchColumns: ['kind'],
    columns: [
      { name: 'kind', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'year', type: 'number', nullable: false, primaryKey: true, readOnly: true },
      { name: 'last_value', type: 'number', nullable: false },
    ],
  },
  {
    name: 'drawing_idempotency',
    label: 'Idempotensi Drawings (drawing_idempotency)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'actor_id', 'request_key', 'action', 'target_id'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'request_key', type: 'string', nullable: false, maxLength: 128 },
      { name: 'action', type: 'string', nullable: false, maxLength: 64 },
      { name: 'target_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'status', type: 'number', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'drawing_audit',
    label: 'Audit Drawings (drawing_audit)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'actor_name', 'action', 'target_type', 'target_id', 'drawing_id', 'details'],
    isAudit: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'action', type: 'string', nullable: false, maxLength: 64 },
      { name: 'target_type', type: 'string', nullable: false, maxLength: 16 },
      { name: 'target_id', type: 'string', nullable: false, maxLength: 36 },
      { name: 'drawing_id', type: 'string', nullable: true, maxLength: 36 },
      { name: 'details', type: 'text', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
];

export const drawingsYoloUtilities: readonly YoloUtilityMeta[] = [
  {
    id: 'purge-orphan-files',
    label: 'Bersihkan file orphan',
    description:
      'Hanya menghapus file berstatus orphaned. Objek tanpa baris database diperiksa lewat drawings:reconcile.',
    destructive: true,
  },
  {
    id: 'purge-all-staged-files',
    label: 'Bersihkan seluruh file staged & orphan',
    description:
      'Menghapus seluruh upload sementara (staged) dan orphaned beserta file fisiknya dari storage.',
    destructive: true,
    requireTyped: true,
  },
  {
    id: 'reset-request-sequence',
    label: 'Sinkronkan sekuens nomor Drawing Request',
    description: 'Menyelaraskan drawing_sequences ke nomor DRQ maksimum yang masih ada.',
    destructive: true,
  },
  {
    id: 'clear-read-notifications',
    label: 'Bersihkan notifikasi yang sudah dibaca',
    description: 'Menghapus baris drawing_notifications yang sudah memiliki read_at.',
    destructive: true,
  },
  {
    id: 'clear-idempotency',
    label: 'Bersihkan kunci idempotensi (drawing_idempotency)',
    description: 'Menghapus seluruh cache replay Idempotency-Key pada Drawing Control.',
    destructive: true,
  },
];

export async function drawingsYoloListTables(actor: Identity) {
  requireDrawingsYolo(actor);
  return listWorkbenchTables(drawingsWorkbenchTables, postgresWorkbenchExecutor(db()));
}

export async function drawingsYoloBrowseTable(
  actor: Identity,
  table: string,
  options: { q?: string; page?: number; pageSize?: number },
) {
  requireDrawingsYolo(actor);
  return browseWorkbenchTable(drawingsWorkbenchTables, postgresWorkbenchExecutor(db()), table, options);
}

export async function drawingsYoloUpdateTableRow(
  actor: Identity,
  table: string,
  input: { key: unknown; patch: unknown },
) {
  requireDrawingsYolo(actor);
  try {
    return await db().transaction(async (tx) => {
      const result = await updateWorkbenchRow(
        drawingsWorkbenchTables,
        postgresWorkbenchExecutor(tx),
        table,
        input,
      );
      if (table === 'drawings' && typeof input.key === 'string') {
        await enqueueDrawingsSearch(tx, [{ entityType: 'drawing', entityId: input.key, op: 'upsert' }]);
      } else if (table === 'drawing_requests' && typeof input.key === 'string') {
        await enqueueDrawingsSearch(tx, [{ entityType: 'request', entityId: input.key, op: 'upsert' }]);
      } else if (table === 'disciplines' && typeof input.key === 'string') {
        const linked = await tx
          .select({ id: drawings.id })
          .from(drawings)
          .where(eq(drawings.disciplineId, input.key));
        if (linked.length) {
          await enqueueDrawingsSearch(
            tx,
            linked.map((d) => ({ entityType: 'drawing', entityId: d.id, op: 'upsert' })),
          );
        }
      }
      await tx.insert(audit).values(
        auditEntry(actor, 'yolo.table.updated', 'drawing', table, {
          table,
          key: input.key,
          patch: input.patch,
        }),
      );
      return result;
    });
  } finally {
    scheduleDrawingsSearchFlush();
  }
}

export async function drawingsYoloDeleteTableRows(actor: Identity, table: string, input: { keys: unknown }) {
  requireDrawingsYolo(actor);
  try {
    return await db().transaction(async (tx) => {
      const result = await deleteWorkbenchRows(
        drawingsWorkbenchTables,
        postgresWorkbenchExecutor(tx),
        table,
        input,
      );
      const deletedKeys = (result.keys as unknown[]).filter((k): k is string => typeof k === 'string');
      if (table === 'drawings') {
        await enqueueDrawingsSearch(
          tx,
          deletedKeys.map((id) => ({ entityType: 'drawing', entityId: id, op: 'delete' })),
        );
      } else if (table === 'drawing_requests') {
        await enqueueDrawingsSearch(
          tx,
          deletedKeys.map((id) => ({ entityType: 'request', entityId: id, op: 'delete' })),
        );
      }
      await tx.insert(audit).values(
        auditEntry(actor, 'yolo.table.deleted', 'drawing', table, {
          table,
          deletedCount: result.deletedCount,
          keys: result.keys,
        }),
      );
      return result;
    });
  } finally {
    scheduleDrawingsSearchFlush();
  }
}

export async function drawingsYoloRunUtility(actor: Identity, utilityId: string): Promise<YoloUtilityResult> {
  requireDrawingsYolo(actor);
  const database = db();
  if (utilityId === 'purge-orphan-files' || utilityId === 'purge-all-staged-files') {
    const res = await yoloPurgeOrphanFiles(actor, {
      includeAllStaged: utilityId === 'purge-all-staged-files',
    });
    return {
      ok: res.ok,
      summary: res.failedObjects
        ? `Pembersihan belum lengkap. ${res.failedObjects} objek gagal dihapus. Jalankan drawings:reconcile.`
        : `Pembersihan selesai. ${res.deletedDbRows} baris DB, ${res.deletedObjects} objek (${formatMb(res.freedBytes)}).`,
      details: res,
    };
  }
  if (utilityId === 'reset-request-sequence') {
    const updated = await database.transaction(async (tx) => {
      const seqs = await tx.select().from(sequences).for('update');
      const allReqs = await tx.select({ number: requests.number }).from(requests);
      const maxByYear = new Map<number, number>();
      for (const r of allReqs) {
        const match = /^DRQ-(\d{4})-(\d+)$/.exec(r.number);
        if (!match) continue;
        const year = Number(match[1]);
        const seqVal = Number(match[2]);
        if (seqVal > (maxByYear.get(year) ?? 0)) maxByYear.set(year, seqVal);
      }
      let count = 0;
      for (const s of seqs) {
        if (s.kind !== 'request') continue;
        const nextVal = maxByYear.get(s.year) ?? 0;
        if (s.lastValue !== nextVal) {
          await tx
            .update(sequences)
            .set({ lastValue: nextVal })
            .where(sql`${sequences.kind} = ${s.kind} AND ${sequences.year} = ${s.year}`);
          count++;
        }
      }
      return count;
    });
    return { ok: true, summary: `Menyelaraskan ${updated} sekuens Drawing Request.` };
  }
  if (utilityId === 'clear-read-notifications') {
    const [cnt] = await database
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(notifications)
      .where(sql`${notifications.readAt} IS NOT NULL`);
    await database.delete(notifications).where(sql`${notifications.readAt} IS NOT NULL`);
    return { ok: true, summary: `Menghapus ${Number(cnt?.cnt ?? 0)} notifikasi terbaca.` };
  }
  if (utilityId === 'clear-idempotency') {
    const [cnt] = await database.select({ cnt: sql<number>`COUNT(*)` }).from(idempotency);
    await database.delete(idempotency);
    return { ok: true, summary: `Membersihkan ${Number(cnt?.cnt ?? 0)} baris drawing_idempotency.` };
  }
  throw new AppError(404, 'Utilitas tidak dikenal.');
}
