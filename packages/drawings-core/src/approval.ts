// Alur approval (PRD §4.1–§4.4, §6.4, K6–K8, Fase 4): Submit, Check + approval plan, Approval L1,
// Final Approval, reject dengan lampiran, siklus, maker-checker, ganti approver, stamp/file issued,
// obsolete, revisi baru, pembatalan revisi dan Tugas saya.
import { randomBytes, randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import {
  AppError,
  approvalDecisionSchema,
  approvalLevels,
  approvalPlanSchema,
  approverRoles,
  canDraw,
  canSeeDrawing,
  canSeeWip,
  cancelRevisionSchema,
  checkDecisionSchema,
  drawingPermissions,
  drawingsPermission,
  drawingsRole,
  clampStampPlacement,
  type StampPlacement,
  editableRevisionStatuses,
  makerIds,
  newRevisionSchema,
  nextRevisionNo,
  nextStatus,
  submitSchema,
  type ActionableNotifications,
  type ApprovalActionView,
  type ApprovalStep,
  type DrawingDetail,
  type Identity,
  type RevisionStatus,
  type TaskItem,
  type TaskKind,
  type WorkflowAvailability,
  revisionStatusLabels,
  revisionStatusTone,
  wibWeekStarts,
} from '@plant/contracts';
import { approvalActions, approvalSteps, audit, drawings, files, revisions } from './postgres-schema';
import { enqueueDrawingsSearch } from './search';
import {
  conflictNumber,
  drawingDetailBase,
  facts,
  stampPlacementColumns,
  storedStampPlacement,
  type DirectoryPerson,
  type DrawingRow,
  type RevisionRow,
} from './drawings';
import { db, idempotent, lockDrawing, parse, writeAudit, type Tx } from './support';
import { getPage1VisualSize, parsePdfDocument, serialPdfJob, stampPdf } from './pdf';
import { readStampSource, resolveStampPlacement } from './stamp';
import { pdfCompressionEnabled, rustPdfPipelineEnabled } from './config';
import { optimizePdfWithQpdf } from './pdf-compress';
import { storageKey, withStorage } from './storage';
import {
  rendererBaseUrl,
  requestQrMatrix,
  stampPdfViaRenderer,
  warmRendererPreview,
} from './renderer';
import { notify, taskNotifications, type TaskEntry } from './notifications';
import { closeRequestForDrawing, requestTaskEntriesWithMeta } from './requests';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

type Directory = () => Promise<DirectoryPerson[]>;
const isId = (v: string) => /^[0-9a-f-]{36}$/.test(v);

/** Mengunci drawing (akar agregat) lalu revisi; memastikan revisi adalah revisi kerja yang berlaku. */
async function lockRevision(tx: Tx, actor: Identity, revisionId: string, expectedVersion: number) {
  if (!isId(revisionId)) throw new AppError(404, 'Revisi tidak ditemukan.');
  const [peek] = await tx
    .select({ drawingId: revisions.drawingId })
    .from(revisions)
    .where(eq(revisions.id, revisionId));
  if (!peek) throw new AppError(404, 'Revisi tidak ditemukan.');
  const d = await lockDrawing(
    tx,
    peek.drawingId,
    expectedVersion,
    (row) => canSeeDrawing(actor, facts(row)) && canSeeWip(actor, row),
  );
  const [rev] = await tx.select().from(revisions).where(eq(revisions.id, revisionId)).for('update');
  if (d.voidedAt) throw new AppError(409, 'Drawing sudah dibatalkan.', 'INVALID_TRANSITION');
  if (d.currentRevisionId !== rev.id)
    throw new AppError(409, 'Revisi ini bukan revisi yang sedang dikerjakan.', 'INVALID_TRANSITION');
  return { d, rev };
}
function requireNotMaker(actor: Identity, d: DrawingRow, rev: RevisionRow) {
  if (makerIds(d, rev).has(actor.id))
    throw new AppError(
      403,
      'Pembuat, owner atau pengirim revisi ini tidak dapat memutus Draft Review, Technical Check, atau Approval.',
      'MAKER_CHECKER',
    );
}
async function steps(executor: Tx | ReturnType<typeof db>, revisionId: string, lock = false) {
  const query = executor.select().from(approvalSteps).where(eq(approvalSteps.revisionId, revisionId));
  return lock ? query.for('update') : query;
}
/** Kandidat approver: pengguna aktif ber-role sesuai level dan bukan maker revisi ini. */
async function requireCandidate(
  directory: Directory,
  level: 1 | 2,
  personId: string,
  maker: Set<string>,
): Promise<DirectoryPerson> {
  const person = (await directory()).find(
    (p) => p.id === personId && (approverRoles[level] as readonly string[]).includes(p.role),
  );
  const label = level === 1 ? 'Engineer (Checker)' : 'Approver';
  if (!person)
    throw new AppError(
      400,
      `${label} harus pengguna aktif ber-role ${level === 1 ? 'Engineer (Checker) atau Admin' : 'Approver atau Admin'}.`,
      'VALIDATION',
    );
  if (maker.has(person.id))
    throw new AppError(403, `${person.name} terkena maker-checker dan tidak dapat dipilih.`, 'MAKER_CHECKER');
  return person;
}
async function upsertStep(
  tx: Tx,
  actor: Identity,
  revisionId: string,
  level: 1 | 2,
  person: DirectoryPerson,
  at: Date,
) {
  await tx
    .delete(approvalSteps)
    .where(and(eq(approvalSteps.revisionId, revisionId), eq(approvalSteps.level, level)));
  const step = {
    id: randomUUID(),
    revisionId,
    level,
    assigneeId: person.id,
    assigneeName: person.name,
    assignedById: actor.id,
    assignedByName: actor.name,
    assignedAt: at,
  };
  await tx.insert(approvalSteps).values(step);
  return step;
}
/** Menautkan gambar staged milik actor sebagai lampiran keputusan (maks. 10, JPEG/PNG/WebP). */
async function attachImages(tx: Tx, actor: Identity, ids: string[], actionId: string, at: Date) {
  if (!ids.length) return;
  if (new Set(ids).size !== ids.length) throw new AppError(400, 'Lampiran duplikat.', 'VALIDATION');
  const rows = await tx.select().from(files).where(inArray(files.id, ids)).for('update');
  if (
    rows.length !== ids.length ||
    rows.some((f) => f.ownerId !== actor.id || f.status !== 'staged' || f.kind !== 'image')
  )
    throw new AppError(
      400,
      'Lampiran tidak ditemukan atau sudah dipakai. Unggah ulang gambar.',
      'FILE_INVALID',
    );
  await tx
    .update(files)
    .set({
      status: 'attached',
      purpose: 'attachment',
      parentType: 'action',
      parentId: actionId,
      attachedAt: at,
    })
    .where(inArray(files.id, ids));
}
async function bump(tx: Tx, d: DrawingRow, set: Partial<DrawingRow>, at: Date) {
  await tx
    .update(drawings)
    .set({ ...set, version: d.version + 1, updatedAt: at })
    .where(eq(drawings.id, d.id));
  await enqueueDrawingsSearch(tx, [{ entityType: 'drawing', entityId: d.id, op: 'upsert' }]);
  return d.version + 1;
}
const done = <T extends object>(d: DrawingRow, body: T, status = 200) => ({ status, body, targetId: d.id });

const drawingLabel = (d: DrawingRow, rev: RevisionRow) => `${d.number ?? 'Drawing'} Rev ${rev.revisionNo}`;
const approvalAssignmentKey = (stepId: string, cycle: number) => `step:${stepId}:c${cycle}:assigned`;
const approvalReadyKey = (stepId: string, cycle: number) => `step:${stepId}:c${cycle}:ready`;
const revisionRejectionKey = (rev: RevisionRow, level: number) =>
  `revision:${rev.id}:c${rev.cycle}:l${level}:rejected`;

/** Notifikasi penugasan approver (PRD §4.8); satu per penugasan per siklus. */
async function notifyAssignee(
  tx: Tx,
  actor: Identity,
  d: DrawingRow,
  rev: RevisionRow,
  step: Pick<typeof approvalSteps.$inferSelect, 'id' | 'level' | 'assigneeId'>,
  label: string,
  at: Date,
) {
  const level = step.level as 1 | 2;
  await notify(
    tx,
    actor,
    {
      recipientId: step.assigneeId,
      kind: 'approval.assigned',
      title: `${approvalLevels[level]}: ${label}`,
      body:
        level === 2
          ? `Technical Check selesai. Anda dapat memutus Approval untuk ${d.title ?? 'drawing ini'}.`
          : `Anda ditugaskan memutus ${approvalLevels[level]} untuk ${d.title ?? 'drawing ini'}.`,
      href: `/drawings/library/${d.id}/review`,
      sourceKey:
        level === 2 ? approvalReadyKey(step.id, rev.cycle) : approvalAssignmentKey(step.id, rev.cycle),
    },
    at,
  );
}
/** Notifikasi revisi ditolak ke owner (reject selalu kembali ke owner). */
async function notifyRejected(
  tx: Tx,
  actor: Identity,
  d: DrawingRow,
  rev: RevisionRow,
  level: 0 | 1 | 2,
  note: string,
  label: string,
  at: Date,
) {
  await notify(
    tx,
    actor,
    {
      recipientId: d.ownerId,
      kind: 'revision.rejected',
      title: `${approvalLevels[level]} ditolak: ${label}`,
      body: note,
      href: `/drawings/library/${d.id}`,
      sourceKey: revisionRejectionKey(rev, level),
    },
    at,
  );
}

export async function submitRevision(
  actor: Identity,
  revisionId: string,
  input: unknown,
  key: string | null,
) {
  if (!canDraw(actor, 'drawing.edit_submit')) throw new AppError(403, 'Anda tidak dapat submit drawing.');
  const data = parse(submitSchema, input);
  return idempotent(actor, key, `revision.submit:${revisionId}`, data, async (tx) => {
    const { d, rev } = await lockRevision(tx, actor, revisionId, data.expectedVersion);
    if (!drawingPermissions(actor, { ...facts(d), currentStatus: rev.status as RevisionStatus }).edit)
      throw new AppError(403, 'Hanya owner atau Admin yang dapat submit revisi ini.');
    const to = nextStatus(rev.status as RevisionStatus, 'submit');
    const missing = [
      !d.number && 'Drawing No.',
      !d.title && 'Drawing Title',
      !d.disciplineId && 'Discipline',
    ].filter(Boolean);
    if (missing.length)
      throw new AppError(
        400,
        `Lengkapi ${missing.join(', ')} sebelum dikirim ke Draft Review.`,
        'VALIDATION',
      );
    if (!rev.workingFileId)
      throw new AppError(400, 'File PDF wajib diunggah sebelum dikirim ke Draft Review.', 'FILE_REQUIRED');
    const now = new Date(),
      cycle = rev.cycle + 1;
    await tx
      .update(revisions)
      .set({
        status: to,
        cycle,
        submittedById: actor.id,
        submittedByName: actor.name,
        submittedAt: now,
        updatedAt: now,
      })
      .where(eq(revisions.id, rev.id));
    const version = await bump(tx, d, { workStatus: to, everSubmitted: true }, now);
    await writeAudit(
      tx,
      actor,
      'revision.submitted',
      'revision',
      rev.id,
      { cycle, revisionNo: rev.revisionNo, fileId: rev.workingFileId },
      d.id,
      now,
    );
    return done(d, { id: rev.id, status: to, cycle, version });
  });
}

// Riwayat keputusan mencatat Check sebagai level 0.

export async function checkRevision(
  actor: Identity,
  revisionId: string,
  input: unknown,
  key: string | null,
  directory: Directory,
) {
  if (!canDraw(actor, 'revision.check')) throw new AppError(403, 'Anda tidak dapat melakukan Draft Review.');
  const data = parse(checkDecisionSchema, input);
  return idempotent(
    actor,
    key,
    `revision.check:${revisionId}`,
    data,
    async (tx, placement) => {
      const { d, rev } = await lockRevision(tx, actor, revisionId, data.expectedVersion);
      requireNotMaker(actor, d, rev);
      const approve = data.decision === 'approve';
      const to = nextStatus(rev.status as RevisionStatus, approve ? 'check.approve' : 'check.reject');
      const maker = makerIds(d, rev);
      const now = new Date(),
        actionId = randomUUID();
      let plan: { l1?: string; l2?: string | null } = {};
      if (approve) {
        const l1 = await requireCandidate(directory, 1, data.approverL1Id!, maker);
        const l2 = data.approverL2Id ? await requireCandidate(directory, 2, data.approverL2Id, maker) : null;
        // A fresh plan per cycle: previous assignments are replaced.
        await tx.delete(approvalSteps).where(eq(approvalSteps.revisionId, rev.id));
        const checker = await upsertStep(tx, actor, rev.id, 1, l1, now);
        if (l2) await upsertStep(tx, actor, rev.id, 2, l2, now);
        await notifyAssignee(tx, actor, d, rev, checker, drawingLabel(d, rev), now);
        plan = { l1: l1.name, l2: l2?.name ?? null };
      }
      await tx.insert(approvalActions).values({
        id: actionId,
        revisionId: rev.id,
        drawingId: d.id,
        cycle: rev.cycle,
        level: 0,
        decision: approve ? 'approved' : 'rejected',
        note: data.note,
        actorId: actor.id,
        actorName: actor.name,
        actorRole: drawingsRole(actor) ?? '',
        reviewedFileId: rev.workingFileId,
        createdAt: now,
      });
      await attachImages(tx, actor, data.attachmentIds, actionId, now);
      await tx
        .update(revisions)
        .set({
          status: to,
          updatedAt: now,
          ...(placement ? stampPlacementColumns(placement) : {}),
        })
        .where(eq(revisions.id, rev.id));
      const version = await bump(tx, d, { workStatus: to }, now);
      await writeAudit(
        tx,
        actor,
        approve ? 'revision.check_approved' : 'revision.check_rejected',
        'revision',
        rev.id,
        {
          cycle: rev.cycle,
          note: data.note,
          attachments: data.attachmentIds.length,
          ...plan,
          ...(placement ? { stampPlacement: placement } : {}),
        },
        d.id,
        now,
      );
      if (!approve) await notifyRejected(tx, actor, d, rev, 0, data.note, drawingLabel(d, rev), now);
      return done(d, { id: rev.id, status: to, version });
    },
    {
      prepare: async () => {
        if (data.decision !== 'approve') return null;
        const [rev] = await db().select().from(revisions).where(eq(revisions.id, revisionId));
        if (!rev || rev.status !== 'waiting_check' || !rev.workingFileId) return null;
        const [d] = await db().select().from(drawings).where(eq(drawings.id, rev.drawingId));
        if (!d || d.version !== data.expectedVersion || d.voidedAt || !canSeeDrawing(actor, facts(d)))
          return null;
        requireNotMaker(actor, d, rev);
        const [file] = await db().select().from(files).where(eq(files.id, rev.workingFileId));
        if (!file) throw new AppError(409, 'File kerja tidak ditemukan.', 'FILE_REQUIRED');
        const visual = await serialPdfJob(async () => getPage1VisualSize(await readStampSource(file)));
        const placement = data.stampPlacement === undefined ? storedStampPlacement(rev) : data.stampPlacement;
        if (placement) return clampStampPlacement(placement, visual.widthPt, visual.heightPt);
        const { x, y, scale } = await resolveStampPlacement(file, visual, 'md');
        return { x, y, scale };
      },
      rollback: async () => {},
    },
  );
}

type Issued = {
  fileId: string;
  key: string;
  size: number;
  sha256: string;
  pageCount: number | null;
  at: Date;
  cycle: number;
  workingFileId: string;
  verifyToken: string;
  placement: StampPlacement;
} | null;

/** Pemeriksaan izin keputusan approval yang sama di luar dan di dalam transaksi. */
function requireApprover(
  actor: Identity,
  level: 1 | 2,
  d: DrawingRow,
  rev: RevisionRow,
  plan: (typeof approvalSteps.$inferSelect)[],
) {
  const expected: RevisionStatus = level === 1 ? 'waiting_approval_1' : 'waiting_approval_2';
  if (rev.status !== expected)
    throw new AppError(409, 'Status revisi sudah berubah atau aksi ini tidak berlaku.', 'INVALID_TRANSITION');
  const step = plan.find((s) => s.level === level);
  const permission = drawingsPermission(actor, level === 1 ? 'revision.approve_l1' : 'revision.approve_l2');
  if (!step || step.assigneeId !== actor.id || permission === false)
    throw new AppError(403, 'Hanya assignee revisi ini yang dapat memutus tahap ini.', 'NOT_ASSIGNEE');
  requireNotMaker(actor, d, rev);
  return step;
}

async function requirePriorApprovals(rev: RevisionRow, level: 1 | 2) {
  const actions = await db()
    .select({ level: approvalActions.level })
    .from(approvalActions)
    .where(
      and(
        eq(approvalActions.revisionId, rev.id),
        eq(approvalActions.cycle, rev.cycle),
        eq(approvalActions.decision, 'approved'),
      ),
    );
  if (![0, 1].slice(0, level).every((prior) => actions.some((action) => action.level === prior)))
    throw new AppError(409, 'Keputusan tahap sebelumnya tidak lengkap.', 'INVALID_TRANSITION');
}

type QrProvider = (url: string) => Promise<boolean[][]> | boolean[][];

async function issueQr(url: string, testProvider?: QrProvider) {
  if (process.env.DRAWINGS_RENDERER_URL?.trim() || process.env.NODE_ENV === 'production')
    return requestQrMatrix(url);
  // The deterministic placeholder is restricted to test processes without a sidecar.
  if (process.env.NODE_ENV === 'test' || process.env.NODE_TEST_CONTEXT) {
    return (
      testProvider?.(url) ??
      Array.from({ length: 29 }, (_, y) => Array.from({ length: 29 }, (_, x) => (x * 3 + y * 5) % 7 < 3))
    );
  }
  return requestQrMatrix(url);
}

/** Membuat file issued berstempel di storage sebelum transaksi (PRD §6.4). File asli tidak diubah. */
async function prepareIssued(
  actor: Identity,
  level: 1 | 2,
  revisionId: string,
  approve: boolean,
  testProvider?: QrProvider,
): Promise<Issued> {
  if (!approve) return null;
  const [rev] = await db().select().from(revisions).where(eq(revisions.id, revisionId));
  if (!rev) throw new AppError(404, 'Revisi tidak ditemukan.');
  const [d] = await db().select().from(drawings).where(eq(drawings.id, rev.drawingId));
  if (!d || !canSeeDrawing(actor, facts(d))) throw new AppError(404, 'Revisi tidak ditemukan.');
  const plan = await steps(db(), rev.id);
  requireApprover(actor, level, d, rev, plan);
  const completes = level === 2 || !plan.some((s) => s.level === 2);
  // Every revision completed through approval is stamped, including revisions after a legacy upload.
  if (!completes || !rev.workingFileId) return null;
  const [working] = await db().select().from(files).where(eq(files.id, rev.workingFileId));
  if (!working) throw new AppError(409, 'File kerja tidak ditemukan.', 'FILE_REQUIRED');
  const at = new Date();
  await requirePriorApprovals(rev, level);
  const verifyToken = randomBytes(24).toString('base64url');
  const publicOrigin = process.env.PUBLIC_ORIGIN?.trim().replace(/\/+$/, '');
  if (!publicOrigin)
    throw AppError.technical(503, 'Origin verifikasi belum dikonfigurasi.', 'RENDERER_UNAVAILABLE');
  const verifyUrl = publicOrigin + '/drawings/verify/' + verifyToken;
  const source = await readStampSource(working);
  if (createHash('sha256').update(source).digest('hex') !== working.sha256)
    throw AppError.technical(503, 'File kerja di storage tidak sesuai catatan.', 'STORAGE_UNAVAILABLE');
  const stored = storedStampPlacement(rev);
  const fileId = randomUUID(),
    key = storageKey(fileId, 'pdf', at);
  const directory = await mkdtemp(join(tmpdir(), 'plant-issued-'));
  try {
    const path = join(directory, 'issued.pdf');
    if (rustPdfPipelineEnabled() && rendererBaseUrl() && process.env.SERVICE_TOKEN && !testProvider) {
      try {
        const stamped = await stampPdfViaRenderer(source, {
          approvedBy: actor.name,
          approvedAt: at.toISOString(),
          revisionNo: rev.revisionNo,
          verifyUrl,
          placement: stored ?? null,
          autoSlot: false,
          compress: pdfCompressionEnabled(),
        });
        await writeFile(path, stamped.bytes);
        await withStorage((s) =>
          s.put(key, path, {
            size: stamped.bytes.length,
            contentType: 'application/pdf',
            sha256: stamped.sha256,
          }),
        );
        if (!stamped.cached) {
          void warmRendererPreview({ storageKey: key, size: stamped.bytes.length, sha256: stamped.sha256 });
        }
        return {
          fileId,
          key,
          size: stamped.bytes.length,
          sha256: stamped.sha256,
          pageCount: working.pageCount,
          at,
          cycle: rev.cycle,
          workingFileId: working.id,
          verifyToken,
          placement: stamped.placement,
        };
      } catch (e) {
        if (!(e instanceof AppError) || e.status !== 503) throw e;
        console.warn(
          JSON.stringify({
            level: 'warn',
            event: 'drawings.stamp_rust_fallback',
            code: e.code,
            reason: e.message,
          }),
        );
      }
    }

    const qrMatrix = await issueQr(verifyUrl, testProvider);
    const visual = await serialPdfJob(() => getPage1VisualSize(source));
    const { x, y, scale } = stored
      ? clampStampPlacement(stored, visual.widthPt, visual.heightPt)
      : // In-flight approvals from before the QR migration use the same default as their preview.
        await resolveStampPlacement(working, visual, 'md', false);
    const placement = { x, y, scale };
    const optPath = join(directory, 'issued.qpdf.pdf');
    const finalFile = await serialPdfJob(async () => {
      const issued = Buffer.from(
        await stampPdf(source, {
          approvedBy: actor.name,
          approvedAt: at,
          revisionNo: rev.revisionNo,
          qrMatrix,
          placement,
        }),
      );
      await writeFile(path, issued);
      if (pdfCompressionEnabled() && (await optimizePdfWithQpdf(path, optPath))) {
        const optBytes = await readFile(optPath).catch(() => null);
        if (optBytes && optBytes.length > 0 && optBytes.length <= issued.length) {
          try {
            const check = await parsePdfDocument(optBytes);
            if (check.pageCount === working.pageCount) return { path: optPath, bytes: optBytes };
          } catch {}
        }
      }
      return { path, bytes: issued };
    });
    const sha256 = createHash('sha256').update(finalFile.bytes).digest('hex');
    await withStorage((s) =>
      s.put(key, finalFile.path, { size: finalFile.bytes.length, contentType: 'application/pdf', sha256 }),
    );
    // The stamped PDF is what the Library shows once Completed; a rolled-back approval only wastes a render.
    void warmRendererPreview({ storageKey: key, size: finalFile.bytes.length, sha256 });
    return {
      fileId,
      key,
      size: finalFile.bytes.length,
      sha256,
      pageCount: working.pageCount,
      at,
      cycle: rev.cycle,
      workingFileId: working.id,
      verifyToken,
      placement,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function decideApproval(
  actor: Identity,
  level: 1 | 2,
  revisionId: string,
  input: unknown,
  key: string | null,
  { testQrProvider }: { testQrProvider?: QrProvider } = {},
) {
  if (!canDraw(actor, level === 1 ? 'revision.approve_l1' : 'revision.approve_l2'))
    throw new AppError(403, 'Anda tidak dapat memutus tahap approval ini.', 'NOT_ASSIGNEE');
  const data = parse(approvalDecisionSchema, input);
  const approve = data.decision === 'approve';
  return idempotent<object, Issued>(
    actor,
    key,
    `revision.approve_l${level}:${revisionId}`,
    data,
    async (tx, issued) => {
      const { d, rev } = await lockRevision(tx, actor, revisionId, data.expectedVersion);
      const plan = await steps(tx, rev.id, true);
      requireApprover(actor, level, d, rev, plan);
      const finalApproval = plan.find((s) => s.level === 2);
      const to = nextStatus(
        rev.status as RevisionStatus,
        approve ? (level === 1 ? 'l1.approve' : 'l2.approve') : level === 1 ? 'l1.reject' : 'l2.reject',
        !!finalApproval,
      );
      const completed = to === 'completed';
      if (completed) {
        // The stamp was built outside the transaction; it must still match the locked state.
        if (!issued || issued.cycle !== rev.cycle || issued.workingFileId !== rev.workingFileId)
          throw new AppError(409, 'Data revisi berubah saat stamp dibuat. Coba lagi.', 'VERSION_CONFLICT');
      }
      const now = issued?.at ?? new Date(),
        actionId = randomUUID();
      await tx.insert(approvalActions).values({
        id: actionId,
        revisionId: rev.id,
        drawingId: d.id,
        cycle: rev.cycle,
        level,
        decision: approve ? 'approved' : 'rejected',
        note: data.note,
        actorId: actor.id,
        actorName: actor.name,
        actorRole: drawingsRole(actor) ?? '',
        reviewedFileId: rev.workingFileId,
        createdAt: now,
      });
      await attachImages(tx, actor, data.attachmentIds, actionId, now);
      let version: number;
      if (completed) {
        if (issued)
          await tx.insert(files).values({
            id: issued.fileId,
            kind: 'pdf',
            purpose: 'issued',
            storageKey: issued.key,
            originalName: `${d.number ?? 'Drawing'}_Rev-${rev.revisionNo}.pdf`,
            mime: 'application/pdf',
            size: issued.size,
            sha256: issued.sha256,
            pageCount: issued.pageCount,
            status: 'attached',
            ownerId: actor.id,
            ownerName: actor.name,
            parentType: 'revision',
            parentId: rev.id,
            createdAt: now,
            attachedAt: now,
          });
        await tx
          .update(revisions)
          .set({
            status: 'completed',
            completedAt: now,
            issuedFileId: issued?.fileId ?? null,
            verifyToken: issued?.verifyToken ?? null,
            ...stampPlacementColumns(issued?.placement ?? null),
            updatedAt: now,
          })
          .where(eq(revisions.id, rev.id));
        // K7: the previous Final Drawing stays valid until now; it becomes Obsolete in the same transaction.
        if (d.releasedRevisionId && d.releasedRevisionId !== rev.id)
          await tx
            .update(revisions)
            .set({ status: 'obsolete', obsoleteAt: now, updatedAt: now })
            .where(and(eq(revisions.id, d.releasedRevisionId), eq(revisions.status, 'completed')));
        version = await bump(
          tx,
          d,
          { workStatus: 'completed', releasedRevisionId: rev.id, currentRevisionId: rev.id, releasedAt: now },
          now,
        );
      } else {
        await tx.update(revisions).set({ status: to, updatedAt: now }).where(eq(revisions.id, rev.id));
        version = await bump(tx, d, { workStatus: to }, now);
      }
      await writeAudit(
        tx,
        actor,
        `revision.l${level}_${approve ? 'approved' : 'rejected'}`,
        'revision',
        rev.id,
        {
          cycle: rev.cycle,
          note: data.note,
          attachments: data.attachmentIds.length,
          ...(completed
            ? {
                completed: true,
                issuedFileId: issued?.fileId ?? null,
                obsoleted: d.releasedRevisionId,
                qrVerification: !!issued?.verifyToken,
              }
            : {}),
        },
        d.id,
        now,
      );
      const label = drawingLabel(d, rev);
      if (!approve) await notifyRejected(tx, actor, d, rev, level, data.note, label, now);
      if (to === 'waiting_approval_2' && finalApproval)
        await notifyAssignee(tx, actor, d, rev, finalApproval, label, now);
      if (completed) {
        await notify(
          tx,
          actor,
          {
            recipientId: d.ownerId,
            kind: 'drawing.completed',
            title: `${label} dirilis`,
            body: 'Released Drawing terbit dan dapat dibuka semua role.',
            href: `/drawings/library/${d.id}`,
            sourceKey: `revision:${rev.id}:completed`,
          },
          now,
        );
        // Request asal ditutup saat revisi pertama drawing itu Completed (§4.6 langkah 5).
        if (!d.releasedRevisionId) await closeRequestForDrawing(tx, actor, d, 'released', now);
      }
      return done(d, { id: rev.id, status: to, version });
    },
    {
      prepare: () => prepareIssued(actor, level, revisionId, approve, testQrProvider),
      rollback: async (issued) => {
        if (issued) await withStorage((s) => s.delete(issued.key));
      },
    },
  );
}

export async function updateApprovalPlan(
  actor: Identity,
  revisionId: string,
  input: unknown,
  directory: Directory,
) {
  if (!canDraw(actor, 'revision.reassign_approver'))
    throw new AppError(403, 'Anda tidak dapat mengubah rencana persetujuan.');
  const data = parse(approvalPlanSchema, input);
  return db().transaction(async (tx) => {
    const { d, rev } = await lockRevision(tx, actor, revisionId, data.expectedVersion);
    const status = rev.status as RevisionStatus;
    if (status !== 'waiting_approval_1' && status !== 'waiting_approval_2')
      throw new AppError(
        409,
        'Penugasan hanya dapat diubah selama revisi menunggu Technical Check atau Approval.',
        'INVALID_TRANSITION',
      );
    const maker = makerIds(d, rev);
    const now = new Date();
    const changes: Record<string, unknown> = {};
    const plan = await steps(tx, rev.id, true);
    if (data.approverL1Id !== undefined) {
      if (status !== 'waiting_approval_1')
        throw new AppError(
          409,
          'Engineer (Checker) tidak dapat diganti setelah Technical Check diputus.',
          'INVALID_TRANSITION',
        );
      const person = await requireCandidate(directory, 1, data.approverL1Id, maker);
      const previous = plan.find((s) => s.level === 1);
      changes.l1 = { from: previous?.assigneeName ?? null, to: person.name };
      if (previous?.assigneeId !== person.id) {
        const step = await upsertStep(tx, actor, rev.id, 1, person, now);
        await notifyAssignee(tx, actor, d, rev, step, drawingLabel(d, rev), now);
      }
    }
    if (data.approverL2Id !== undefined) {
      if (data.approverL2Id === null) {
        if (status === 'waiting_approval_2')
          throw new AppError(
            409,
            'Approver tidak dapat dikosongkan saat revisi menunggu Approval.',
            'INVALID_TRANSITION',
          );
        changes.l2 = { from: plan.find((s) => s.level === 2)?.assigneeName ?? null, to: null };
        await tx
          .delete(approvalSteps)
          .where(and(eq(approvalSteps.revisionId, rev.id), eq(approvalSteps.level, 2)));
      } else {
        const person = await requireCandidate(directory, 2, data.approverL2Id, maker);
        const previous = plan.find((s) => s.level === 2);
        changes.l2 = { from: previous?.assigneeName ?? null, to: person.name };
        if (previous?.assigneeId !== person.id) {
          const step = await upsertStep(tx, actor, rev.id, 2, person, now);
          if (status === 'waiting_approval_2')
            await notifyAssignee(tx, actor, d, rev, step, drawingLabel(d, rev), now);
        }
      }
    }
    const version = await bump(tx, d, {}, now);
    await writeAudit(tx, actor, 'revision.approval_plan_changed', 'revision', rev.id, changes, d.id, now);
    return { id: rev.id, version };
  });
}

export async function createRevision(actor: Identity, drawingId: string, input: unknown, key: string | null) {
  if (!canDraw(actor, 'revision.create')) throw new AppError(403, 'Anda tidak dapat membuat revisi baru.');
  const data = parse(newRevisionSchema, input);
  try {
    return await idempotent(actor, key, `revision.create:${drawingId}`, data, async (tx) => {
      const d = await lockDrawing(tx, drawingId, data.expectedVersion, (row) =>
        canSeeDrawing(actor, facts(row)),
      );
      const value = drawingsPermission(actor, 'revision.create');
      if (!(value === true || (value === 'own' && d.ownerId === actor.id)))
        throw new AppError(403, 'Hanya owner atau Admin yang dapat membuat revisi baru.');
      if (d.voidedAt) throw new AppError(409, 'Drawing sudah dibatalkan.', 'INVALID_TRANSITION');
      if (!d.releasedRevisionId || d.currentRevisionId !== d.releasedRevisionId)
        throw new AppError(
          409,
          'Revisi baru hanya dibuat dari Released Drawing tanpa revisi aktif.',
          'INVALID_TRANSITION',
        );
      const [released] = await tx.select().from(revisions).where(eq(revisions.id, d.releasedRevisionId));
      const now = new Date(),
        id = randomUUID(),
        revisionNo = data.revisionNo ?? nextRevisionNo(released.revisionNo);
      await tx.insert(revisions).values({
        id,
        drawingId: d.id,
        revisionNo,
        status: 'draft',
        changeNote: data.changeNote,
        createdById: actor.id,
        createdByName: actor.name,
        createdAt: now,
        updatedAt: now,
      });
      const version = await bump(tx, d, { currentRevisionId: id, workStatus: 'draft' }, now);
      await writeAudit(
        tx,
        actor,
        'revision.created',
        'revision',
        id,
        { revisionNo, from: released.revisionNo },
        d.id,
        now,
      );
      return { status: 201, body: { id, revisionNo, version }, targetId: d.id };
    });
  } catch (e) {
    throw conflictNumber(e);
  }
}

export async function cancelRevision(
  actor: Identity,
  revisionId: string,
  input: unknown,
  key: string | null,
) {
  if (!canDraw(actor, 'revision.cancel')) throw new AppError(403, 'Anda tidak dapat membatalkan revisi.');
  const data = parse(cancelRevisionSchema, input);
  return idempotent(actor, key, `revision.cancel:${revisionId}`, data, async (tx) => {
    const { d, rev } = await lockRevision(tx, actor, revisionId, data.expectedVersion);
    const value = drawingsPermission(actor, 'revision.cancel');
    if (!(value === true || (value === 'own' && d.ownerId === actor.id)))
      throw new AppError(403, 'Hanya owner atau Admin yang dapat membatalkan revisi.');
    if (!d.releasedRevisionId || d.releasedRevisionId === rev.id)
      throw new AppError(
        409,
        'Hanya revisi lanjutan dari Released Drawing yang dapat dibatalkan. Gunakan void untuk drawing.',
        'INVALID_TRANSITION',
      );
    nextStatus(rev.status as RevisionStatus, 'cancel');
    const now = new Date();
    await tx
      .update(revisions)
      .set({
        status: 'cancelled',
        cancelledAt: now,
        cancelReason: data.reason,
        cancelledById: actor.id,
        cancelledByName: actor.name,
        updatedAt: now,
      })
      .where(eq(revisions.id, rev.id));
    await tx.delete(approvalSteps).where(eq(approvalSteps.revisionId, rev.id));
    const version = await bump(
      tx,
      d,
      { currentRevisionId: d.releasedRevisionId, workStatus: 'completed' },
      now,
    );
    await writeAudit(
      tx,
      actor,
      'revision.cancelled',
      'revision',
      rev.id,
      { reason: data.reason, revisionNo: rev.revisionNo },
      d.id,
      now,
    );
    return done(d, { id: rev.id, status: 'cancelled', version });
  });
}

const inactiveAssignee = (people: DirectoryPerson[] | null, s: typeof approvalSteps.$inferSelect) =>
  !!people &&
  !people.some(
    (p) => p.id === s.assigneeId && (approverRoles[s.level as 1 | 2] as readonly string[]).includes(p.role),
  );

/** Detail drawing lengkap dengan approval plan, riwayat keputusan dan aksi yang tersedia. */
export async function drawingDetail(
  actor: Identity,
  id: string,
  people: DirectoryPerson[] | null = null,
): Promise<DrawingDetail> {
  const { detail, row: d, current: rev } = await drawingDetailBase(actor, id);
  const none: WorkflowAvailability = {
    submit: false,
    check: false,
    approveL1: false,
    approveL2: false,
    reassign: false,
    newRevision: false,
    cancelRevision: false,
    makerBlocked: false,
  };
  if (!detail.permissions.seeWip) return { ...detail, workflow: { steps: [], actions: [], available: none } };
  const plan = rev ? await steps(db(), rev.id) : [];
  const actionRows = await db()
    .select()
    .from(approvalActions)
    .where(eq(approvalActions.drawingId, d.id))
    .orderBy(desc(approvalActions.createdAt));
  const attachmentRows = actionRows.length
    ? await db()
        .select({ id: files.id, name: files.originalName, parentId: files.parentId })
        .from(files)
        .where(
          and(
            eq(files.parentType, 'action'),
            inArray(
              files.parentId,
              actionRows.map((a) => a.id),
            ),
            eq(files.status, 'attached'),
          ),
        )
    : [];
  const status = (rev?.status ?? null) as RevisionStatus | null;
  const cycleActions = rev ? actionRows.filter((a) => a.revisionId === rev.id && a.cycle === rev.cycle) : [];
  const stepsView: ApprovalStep[] = plan
    .sort((a, b) => a.level - b.level)
    .map((s) => ({
      level: s.level as 1 | 2,
      assignee: { id: s.assigneeId, name: s.assigneeName },
      assignedBy: { id: s.assignedById, name: s.assignedByName },
      assignedAt: s.assignedAt.toISOString(),
      inactive: inactiveAssignee(people, s),
      decided: cycleActions.some((a) => a.level === s.level),
    }));
  const actions: ApprovalActionView[] = actionRows.map((a) => ({
    id: a.id,
    revisionId: a.revisionId,
    cycle: a.cycle,
    level: a.level as 0 | 1 | 2,
    decision: a.decision as 'approved' | 'rejected',
    note: a.note,
    actor: { id: a.actorId, name: a.actorName },
    actorRole: a.actorRole,
    attachments: attachmentRows.filter((f) => f.parentId === a.id).map((f) => ({ id: f.id, name: f.name })),
    createdAt: a.createdAt.toISOString(),
  }));
  const maker = rev ? makerIds(d, rev).has(actor.id) : false;
  const isWorking = !!rev && rev.id !== d.releasedRevisionId && !d.voidedAt;
  const l1 = plan.find((s) => s.level === 1),
    l2 = plan.find((s) => s.level === 2);
  const ownerOrAdmin = (action: 'revision.create' | 'revision.cancel') => {
    const v = drawingsPermission(actor, action);
    return v === true || (v === 'own' && d.ownerId === actor.id);
  };
  const decider =
    (status === 'waiting_check' && canDraw(actor, 'revision.check')) ||
    (status === 'waiting_approval_1' && l1?.assigneeId === actor.id) ||
    (status === 'waiting_approval_2' && l2?.assigneeId === actor.id);
  const available: WorkflowAvailability = {
    submit: isWorking && detail.permissions.edit && !!status && editableRevisionStatuses.includes(status),
    check: isWorking && status === 'waiting_check' && canDraw(actor, 'revision.check') && !maker,
    approveL1:
      isWorking &&
      status === 'waiting_approval_1' &&
      l1?.assigneeId === actor.id &&
      canDraw(actor, 'revision.approve_l1') &&
      !maker,
    approveL2:
      isWorking &&
      status === 'waiting_approval_2' &&
      l2?.assigneeId === actor.id &&
      canDraw(actor, 'revision.approve_l2') &&
      !maker,
    reassign:
      isWorking &&
      (status === 'waiting_approval_1' || status === 'waiting_approval_2') &&
      canDraw(actor, 'revision.reassign_approver'),
    newRevision:
      !d.voidedAt &&
      !!d.releasedRevisionId &&
      d.currentRevisionId === d.releasedRevisionId &&
      ownerOrAdmin('revision.create'),
    cancelRevision:
      isWorking &&
      !!d.releasedRevisionId &&
      !!status &&
      editableRevisionStatuses.includes(status) &&
      ownerOrAdmin('revision.cancel'),
    makerBlocked: isWorking && maker && decider,
  };
  return { ...detail, workflow: { steps: stepsView, actions, available } };
}

const taskOrder: Record<TaskKind, number> = {
  inactive_approver: 0,
  rejected: 1,
  approval_l2: 2,
  approval_l1: 3,
  waiting_check: 4,
  request_review: 5,
  request_assignment: 6,
  draft: 7,
};
const rejectionLevel: Partial<Record<RevisionStatus, number>> = {
  check_rejected: 0,
  approval_1_rejected: 1,
  approval_2_rejected: 2,
};

async function collectTaskEntriesWithMeta(
  actor: Identity,
  people: DirectoryPerson[] | null,
  executor: Tx | ReturnType<typeof db>,
): Promise<{ entries: TaskEntry[]; requestsTruncated: boolean }> {
  if (!canDraw(actor, 'tasks')) return { entries: [], requestsTruncated: false };
  const rows = await executor
    .select({ d: drawings, r: revisions })
    .from(drawings)
    .innerJoin(revisions, eq(revisions.id, drawings.currentRevisionId))
    .where(
      and(
        isNull(drawings.voidedAt),
        or(isNull(drawings.releasedRevisionId), ne(drawings.currentRevisionId, drawings.releasedRevisionId)),
      ),
    );
  const ids = rows.map((x) => x.r.id);
  const plan = ids.length
    ? await executor.select().from(approvalSteps).where(inArray(approvalSteps.revisionId, ids))
    : [];
  const byRevision = new Map<string, typeof plan>();
  for (const step of plan) {
    const steps = byRevision.get(step.revisionId);
    if (steps) steps.push(step);
    else byRevision.set(step.revisionId, [step]);
  }
  const tasks: TaskEntry[] = [];
  const push = (
    kind: TaskKind,
    d: DrawingRow,
    r: RevisionRow,
    notificationKeys?: string[],
    detail?: string,
  ) =>
    tasks.push({
      task: {
        kind,
        key: `${kind}-${r.id}`,
        drawingId: d.id,
        revisionId: r.id,
        requestId: null,
        number: d.number,
        title: d.title,
        revisionNo: r.revisionNo,
        status: r.status,
        statusLabel: revisionStatusLabels[r.status as RevisionStatus],
        tone: revisionStatusTone(r.status as RevisionStatus),
        owner: d.ownerName,
        ...(detail ? { detail } : {}),
        updatedAt: r.updatedAt.toISOString(),
        href:
          kind === 'rejected' || kind === 'draft' || kind === 'inactive_approver'
            ? `/drawings/library/${d.id}`
            : `/drawings/library/${d.id}/review`,
      },
      notificationKeys,
    });
  const edit = drawingsPermission(actor, 'drawing.edit_submit');
  for (const { d, r } of rows) {
    const status = r.status as RevisionStatus;
    const own = edit === true ? d.ownerId === actor.id : edit === 'own' && d.ownerId === actor.id;
    const rejected = rejectionLevel[status];
    if (own && editableRevisionStatuses.includes(status))
      push(
        status === 'draft' ? 'draft' : 'rejected',
        d,
        r,
        rejected === undefined ? undefined : [revisionRejectionKey(r, rejected)],
      );
    const maker = makerIds(d, r).has(actor.id);
    if (status === 'waiting_check' && canDraw(actor, 'revision.check') && !maker) push('waiting_check', d, r);
    const revisionPlan = byRevision.get(r.id) ?? [];
    const level = status === 'waiting_approval_1' ? 1 : status === 'waiting_approval_2' ? 2 : 0;
    const step = revisionPlan.find((s) => s.level === level);
    if (
      step &&
      step.assigneeId === actor.id &&
      !maker &&
      canDraw(actor, level === 1 ? 'revision.approve_l1' : 'revision.approve_l2')
    )
      push(level === 1 ? 'approval_l1' : 'approval_l2', d, r, [
        ...(level === 2 ? [approvalReadyKey(step.id, r.cycle)] : []),
        approvalAssignmentKey(step.id, r.cycle),
        // Approval yang sudah berjalan memakai kunci lama per penerima, bukan per penugasan.
        `revision:${r.id}:c${r.cycle}:l${level}:assigned:${actor.id}`,
      ]);
    if (level && canDraw(actor, 'revision.reassign_approver')) {
      const inactiveLevels = revisionPlan
        .filter((s) => s.level >= level && inactiveAssignee(people, s))
        .map((s) => s.level)
        .sort((a, b) => a - b);
      if (inactiveLevels.length) {
        const detail =
          inactiveLevels.includes(1) && inactiveLevels.includes(2)
            ? 'Engineer (Checker) & Approver tidak aktif'
            : inactiveLevels.includes(1)
              ? 'Engineer (Checker) tidak aktif'
              : 'Approver tidak aktif';
        push('inactive_approver', d, r, undefined, detail);
      }
    }
  }
  const req = await requestTaskEntriesWithMeta(actor, executor);
  tasks.push(...req.entries);
  return { entries: tasks, requestsTruncated: req.truncated };
}

async function collectTaskEntries(
  actor: Identity,
  people: DirectoryPerson[] | null,
  executor: Tx | ReturnType<typeof db>,
): Promise<TaskEntry[]> {
  return (await collectTaskEntriesWithMeta(actor, people, executor)).entries;
}

function sortTaskEntries(tasks: TaskEntry[]) {
  return tasks.sort(
    ({ task: a }, { task: b }) =>
      taskOrder[a.kind] - taskOrder[b.kind] ||
      (rejectionLevel[b.status as RevisionStatus] ?? -1) -
        (rejectionLevel[a.status as RevisionStatus] ?? -1) ||
      b.updatedAt.localeCompare(a.updatedAt),
  );
}

/** Tugas saya dihitung dari keadaan data saat dibuka, sehingga tidak pernah basi (PRD §4.8). */
export async function listTasks(actor: Identity, people: DirectoryPerson[] | null): Promise<TaskItem[]> {
  if (!canDraw(actor, 'tasks')) return [];
  return sortTaskEntries(await collectTaskEntries(actor, people, db())).map(({ task }) => task);
}

const completedTaskActions = [
  'revision.submitted',
  'revision.check_approved',
  'revision.check_rejected',
  'revision.l1_approved',
  'revision.l1_rejected',
  'revision.l2_approved',
  'revision.l2_rejected',
  'revision.approval_plan_changed',
  'request.assigned',
  'request.review_rejected',
  'request.accepted',
  'request.drafter_rejected',
];
const waitingStatuses = ['waiting_check', 'waiting_approval_1', 'waiting_approval_2'] as const;

/** Batas waktu WIB untuk ringkasan tugas selesai bulan ini dan minggu ini (dijepit pada awal bulan). */
export function taskOverviewWindows(nowMs = Date.now()) {
  const wibOffset = 7 * 3_600_000;
  const wib = new Date(nowMs + wibOffset);
  const monthStart = new Date(Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), 1) - wibOffset);
  const weekStart = new Date(wibWeekStarts(nowMs, 1)[0].startMs);
  const effectiveWeekStart = weekStart < monthStart ? monthStart : weekStart;
  return { now: new Date(nowMs), monthStart, weekStart, effectiveWeekStart };
}

export async function drawingsTaskOverview(actor: Identity, people: DirectoryPerson[] | null) {
  if (!canDraw(actor, 'tasks')) throw new AppError(403, 'Anda tidak memiliki akses untuk halaman ini.');
  const { now, monthStart, effectiveWeekStart } = taskOverviewWindows();
  const canTrackWaiting = canDraw(actor, 'drawing.edit_submit');

  return db().transaction(
    async (tx) => {
      const { entries, requestsTruncated } = await collectTaskEntriesWithMeta(actor, people, tx);
      const items = sortTaskEntries(entries).map(({ task }) => task);
      const waitingWhere = and(
        eq(drawings.ownerId, actor.id),
        isNull(drawings.voidedAt),
        inArray(revisions.status, [...waitingStatuses]),
      );
      const [waiting, waitingCountRow] = canTrackWaiting
        ? await Promise.all([
            tx
              .select({
                id: drawings.id,
                number: drawings.number,
                title: drawings.title,
                revisionNo: revisions.revisionNo,
                status: revisions.status,
                updatedAt: revisions.updatedAt,
              })
              .from(drawings)
              .innerJoin(revisions, eq(revisions.id, drawings.currentRevisionId))
              .where(waitingWhere)
              .orderBy(desc(revisions.updatedAt), desc(drawings.id))
              .limit(5),
            tx
              .select({ total: sql<number>`COUNT(*)`.mapWith(Number) })
              .from(drawings)
              .innerJoin(revisions, eq(revisions.id, drawings.currentRevisionId))
              .where(waitingWhere)
              .then((rows) => rows[0]),
          ])
        : [[], { total: 0 }];
      const [completed] = await tx
        .select({
          month: sql<number>`COUNT(*) FILTER (WHERE ${gte(audit.createdAt, monthStart)})`.mapWith(Number),
          week: sql<number>`COUNT(*) FILTER (WHERE ${gte(audit.createdAt, effectiveWeekStart)})`.mapWith(
            Number,
          ),
        })
        .from(audit)
        .where(
          and(
            eq(audit.actorId, actor.id),
            inArray(audit.action, completedTaskActions),
            gte(audit.createdAt, monthStart),
            lt(audit.createdAt, now),
          ),
        );
      return {
        items,
        completed,
        waiting: waiting.map((row) => ({
          ...row,
          status: row.status as (typeof waitingStatuses)[number],
          updatedAt: row.updatedAt.toISOString(),
        })),
        waitingTotal: waitingCountRow?.total ?? 0,
        directoryUnavailable: canDraw(actor, 'revision.reassign_approver') && people === null,
        requestsTruncated,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/** Badge dan panel menggunakan tugas aktif serta status baca dari snapshot yang sama. */
export async function actionableNotifications(
  actor: Identity,
  people: DirectoryPerson[] | null,
  summary: boolean,
): Promise<ActionableNotifications> {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  if (!canDraw(actor, 'tasks')) return { unread: 0, taskCount: 0, ...(summary ? {} : { items: [] }) };
  return db().transaction(
    async (tx) => {
      const tasks = await collectTaskEntries(actor, people, tx);
      const items = await taskNotifications(tx, actor, summary ? tasks : sortTaskEntries(tasks));
      const unread = items.filter((item) => !item.read).length;
      return { unread, taskCount: tasks.length, ...(summary ? {} : { items }) };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

/** Lampiran keputusan (gambar) dengan izin mengikuti induknya: hanya yang boleh melihat data dalam proses. */
export async function attachmentFile(actor: Identity, id: string) {
  if (!canDraw(actor, 'read') || !isId(id)) throw new AppError(404, 'Lampiran tidak ditemukan.');
  const [file] = await db().select().from(files).where(eq(files.id, id));
  if (!file || file.parentType !== 'action' || file.status !== 'attached' || !file.parentId)
    throw new AppError(404, 'Lampiran tidak ditemukan.');
  const [action] = await db().select().from(approvalActions).where(eq(approvalActions.id, file.parentId));
  const [d] = action ? await db().select().from(drawings).where(eq(drawings.id, action.drawingId)) : [];
  if (!d || !canSeeDrawing(actor, facts(d)) || !canSeeWip(actor, d))
    throw new AppError(404, 'Lampiran tidak ditemukan.');
  return file;
}

/** Kandidat approver level 1/2 untuk revisi: role sesuai, aktif, dan bukan maker (K8). */
export async function approverCandidates(
  actor: Identity,
  revisionId: string,
  level: 1 | 2,
  people: DirectoryPerson[],
) {
  if (!canDraw(actor, 'revision.check') && !canDraw(actor, 'revision.reassign_approver'))
    throw new AppError(403, 'Daftar approver tidak tersedia untuk role Anda.');
  if (!isId(revisionId)) throw new AppError(404, 'Revisi tidak ditemukan.');
  const [rev] = await db().select().from(revisions).where(eq(revisions.id, revisionId));
  const [d] = rev ? await db().select().from(drawings).where(eq(drawings.id, rev.drawingId)) : [];
  if (!rev || !d || !canSeeDrawing(actor, facts(d))) throw new AppError(404, 'Revisi tidak ditemukan.');
  const maker = makerIds(d, rev);
  return people.filter(
    (p) => (approverRoles[level] as readonly string[]).includes(p.role) && !maker.has(p.id),
  );
}
