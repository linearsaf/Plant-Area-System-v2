import { and, asc, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import {
  approvalLevels,
  drawingsRoleLabels,
  drawingVerifyToken,
  type ApprovalLevel,
  type PublicDrawingVerification,
} from '@plant/contracts';
import { approvalActions, disciplines, drawingHacs, drawings, revisions } from './postgres-schema';
import { db, iso } from './support';

const latest = alias(revisions, 'latest_revision');

export async function getPublicVerification(token: string): Promise<PublicDrawingVerification | null> {
  if (!drawingVerifyToken.test(token)) return null;
  const [record] = await db()
    .select({
      drawingId: drawings.id,
      number: drawings.number,
      title: drawings.title,
      hac: drawings.hac,
      discipline: disciplines.name,
      drawnBy: drawings.ownerName,
      voidedAt: drawings.voidedAt,
      revisionId: revisions.id,
      revisionNo: revisions.revisionNo,
      releaseStatus: revisions.status,
      releasedAt: revisions.completedAt,
      cycle: revisions.cycle,
      releasedRevisionId: drawings.releasedRevisionId,
      latestRevisionNo: latest.revisionNo,
      latestReleasedAt: latest.completedAt,
    })
    .from(revisions)
    .innerJoin(drawings, eq(revisions.drawingId, drawings.id))
    .leftJoin(disciplines, eq(drawings.disciplineId, disciplines.id))
    .leftJoin(latest, eq(drawings.releasedRevisionId, latest.id))
    // An original legacy import has cycle zero and no issued file. A later digital revision can
    // be verified independently while the drawing retains its legacy source for provenance.
    .where(
      and(
        eq(revisions.verifyToken, token),
        inArray(revisions.status, ['completed', 'obsolete']),
        gt(revisions.cycle, 0),
        isNotNull(revisions.issuedFileId),
      ),
    );
  if (!record?.releasedAt) return null;
  const { drawingId, revisionId, cycle, number, title, hac, discipline, drawnBy, releasedAt, voidedAt } =
    record;
  const status = voidedAt
    ? 'void'
    : record.releaseStatus === 'obsolete' || record.releasedRevisionId !== revisionId
      ? 'obsolete'
      : 'valid';
  const [otherHacs, actions] = await Promise.all([
    db()
      .select({ hac: drawingHacs.hac })
      .from(drawingHacs)
      .where(eq(drawingHacs.drawingId, drawingId))
      .orderBy(asc(drawingHacs.position)),
    db()
      .select({
        level: approvalActions.level,
        actorName: approvalActions.actorName,
        role: approvalActions.actorRole,
        decidedAt: approvalActions.createdAt,
      })
      .from(approvalActions)
      .where(
        and(
          eq(approvalActions.revisionId, revisionId),
          eq(approvalActions.cycle, cycle),
          eq(approvalActions.decision, 'approved'),
        ),
      )
      .orderBy(asc(approvalActions.level)),
  ]);
  return {
    drawingId,
    number,
    title,
    hac,
    discipline,
    drawnBy,
    otherHacs: otherHacs.map((item) => item.hac),
    revisionNo: record.revisionNo,
    releasedAt: releasedAt.toISOString(),
    status,
    voidedAt: iso(voidedAt),
    latestRevisionNo: status === 'obsolete' ? record.latestRevisionNo : null,
    latestReleasedAt: status === 'obsolete' ? iso(record.latestReleasedAt) : null,
    approvals: actions.map(({ level, actorName, role, decidedAt }) => ({
      level: level as ApprovalLevel,
      label: approvalLevels[level as ApprovalLevel],
      actorName,
      actorRoleLabel: drawingsRoleLabels[role as keyof typeof drawingsRoleLabels] ?? role,
      decidedAt: decidedAt.toISOString(),
    })),
  };
}
