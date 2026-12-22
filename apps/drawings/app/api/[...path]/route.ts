import {
  AppError,
  optionalYoloFlag,
  canDraw,
  drawingsNavigation,
  drawingsRole,
  stampScales,
} from '@plant/contracts';
import {
  apiIdentity,
  failure,
  fetchDirectory,
  readBinaryBody,
  readJson,
  requireYoloApi,
  verifyOrigin,
} from '@plant/server';
import {
  auditList,
  createDrawing,
  createLegacyDrawing,
  createMaster,
  drawingDetail,
  drawingTimeline,
  drawingsPortalSummary,
  drawingsPortalTrend,
  fileNameFromHeader,
  hacSuggestions,
  listDrawings,
  libraryOwners,
  listMasters,
  parseRendererTarget,
  serveRendererResponse,
  requireContentType,
  requireDrawings,
  requireUpload,
  revisionFile,
  serveFile,
  serveImage,
  stageUpload,
  stagedFileForOwner,
  suggestStampPlacementForFile,
  transferOwner,
  updateDrawing,
  updateMaster,
  uploadLimit,
  voidDrawing,
  submitRevision,
  checkRevision,
  decideApproval,
  updateApprovalPlan,
  createRevision,
  cancelRevision,
  listTasks,
  drawingsTaskOverview,
  actionableNotifications,
  attachmentFile,
  approverCandidates,
  listNotifications,
  markNotificationsRead,
  createRequest,
  reviewRequest,
  drafterDecision,
  cancelRequest,
  listRequests,
  requestDetail,
  requestImage,
  drawingsDashboard,
  drawingsActivity,
  drawingsDiscovery,
  yoloPreviewDeleteDrawings,
  yoloDeleteDrawings,
  yoloPreviewDeleteRevision,
  yoloDeleteRevision,
  yoloPreviewDeleteRequests,
  yoloDeleteRequests,
  yoloPreviewDeleteDisciplines,
  yoloDeleteDisciplines,
  yoloForceUpdateDrawing,
  yoloPurgeOrphanFiles,
  drawingsYoloUtilities,
  drawingsYoloListTables,
  drawingsYoloBrowseTable,
  drawingsYoloUpdateTableRow,
  drawingsYoloDeleteTableRows,
  drawingsYoloRunUtility,
  type FileIntent,
} from '@plant/drawings-core';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path: string[] }> };
const json = (v: unknown, status = 200) =>
  Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } });
const replayable = (r: { status: number; body: unknown; replayed: boolean }) =>
  json({ ...(r.body as object), replayed: r.replayed }, r.replayed ? 200 : r.status);
const directory = () => fetchDirectory('drawings');
// Inactive-approver marks are best effort: without the directory, tasks and detail still load.
const peopleOrNull = () => directory().catch(() => null);

/** `?variant=thumb` meminta thumbnail; nilai lain → file penuh. */
const imageVariant = (params: URLSearchParams) => (params.get('variant') === 'thumb' ? 'thumb' : 'full');

export async function GET(request: Request, context: Context) {
  try {
    const segments = (await context.params).path,
      path = segments.join('/'),
      params = new URL(request.url).searchParams;
    if (segments[0] === 'yolo') {
      const actor = await requireYoloApi(request, { requireHeader: false });
      if (path === 'yolo/tables') return json({ tables: await drawingsYoloListTables(actor) });
      if (path === 'yolo/utilities') return json({ utilities: drawingsYoloUtilities });
      if (segments.length === 4 && segments[1] === 'tables' && segments[3] === 'rows') {
        return json(
          await drawingsYoloBrowseTable(actor, segments[2], {
            q: params.get('q') || '',
            page: params.has('page') ? Number(params.get('page')) : 1,
            pageSize: params.has('pageSize') ? Number(params.get('pageSize')) : 25,
          }),
        );
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    const actor = await apiIdentity(request);
    requireDrawings(actor);
    if (path === 'me')
      return json({
        id: actor.id,
        name: actor.name,
        role: drawingsRole(actor),
        navigation: drawingsNavigation(actor),
      });
    if (path === 'portal-summary')
      return json(
        await drawingsPortalSummary(actor, await peopleOrNull(), undefined, params.get('briefing') === '1'),
      );
    if (path === 'portal-trend') return json(await drawingsPortalTrend(actor));
    if (path === 'dashboard')
      return json(
        await drawingsDashboard(
          actor,
          params.has('year') ? Number(params.get('year')) : undefined,
          await peopleOrNull(),
        ),
      );
    if (path === 'activity') return json(await drawingsActivity(actor, params.get('cursor')));
    if (
      segments.length === 3 &&
      segments[2] === 'stamp-slot' &&
      (segments[0] === 'uploads' || segments[0] === 'revisions')
    ) {
      const scale = stampScales.find((value) => value === (params.get('scale') ?? 'md'));
      if (!scale) throw AppError.technical(400, 'Ukuran stamp tidak valid.', 'VALIDATION');
      return json(
        await suggestStampPlacementForFile(
          actor,
          {
            kind: segments[0] === 'uploads' ? 'upload' : 'revision',
            id: segments[1],
          },
          scale,
          params.get('mode') !== 'default',
        ),
      );
    }
    if (path === 'discovery') {
      const rawScope = params.get('scope');
      const scope =
        rawScope === 'drawing' || rawScope === 'request'
          ? rawScope
          : rawScope
            ? (() => {
                throw new AppError(400, 'Scope pencarian tidak valid.');
              })()
            : undefined;
      const rawLimit = params.get('limit');
      const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : undefined;
      return json(await drawingsDiscovery(actor, params.get('q') || '', { scope, limit }));
    }
    if (path === 'notifications/actionable')
      return json(
        await actionableNotifications(
          actor,
          canDraw(actor, 'tasks') ? await peopleOrNull() : null,
          params.get('summary') === '1',
        ),
      );
    if (path === 'notifications') return json(await listNotifications(actor, params));
    if (path === 'requests') return json(await listRequests(actor, params));
    if (segments.length === 2 && segments[0] === 'requests')
      return json(await requestDetail(actor, segments[1]));
    if (path === 'masters') return json(await listMasters());
    if (path === 'drawings') return json(await listDrawings(actor, params));
    if (path === 'drawing-owners') return json(await libraryOwners(actor));
    if (path === 'hac-suggestions') return json(await hacSuggestions(actor, params.get('q') || ''));
    if (path === 'audit') return json(await auditList(actor, params.get('cursor')));
    if (path === 'people') {
      // Candidates for Drawn by (legacy) and owner transfer; only for roles that assign them.
      const purpose = params.get('for');
      if (purpose === 'legacy-owner' && canDraw(actor, 'drawing.legacy_upload'))
        return json({ people: (await directory()).filter((p) => p.role === 'drafter') });
      if (purpose === 'approver-l1' || purpose === 'approver-l2')
        return json({
          people: await approverCandidates(
            actor,
            params.get('revision') || '',
            purpose === 'approver-l1' ? 1 : 2,
            await directory(),
          ),
        });
      if (purpose === 'drafter' && canDraw(actor, 'request.review'))
        return json({ people: (await directory()).filter((p) => p.role === 'drafter') });
      if (purpose === 'owner' && canDraw(actor, 'drawing.transfer_owner'))
        return json({
          people: (await directory()).filter((p) => p.role === 'drafter' || p.role === 'admin'),
        });
      throw new AppError(403, 'Daftar pengguna tidak tersedia untuk keperluan ini.');
    }
    if (segments.length === 2 && segments[0] === 'drawings')
      return json(await drawingDetail(actor, segments[1], await peopleOrNull()));
    if (path === 'tasks') return json({ items: await listTasks(actor, await peopleOrNull()) });
    if (path === 'tasks/overview') return json(await drawingsTaskOverview(actor, await peopleOrNull()));
    if (path === 'tasks/count') return json({ count: (await listTasks(actor, await peopleOrNull())).length });
    if (segments.length === 2 && segments[0] === 'attachments') {
      // Decision attachments and request reference images share one URL; each checks its parent.
      const file = await attachmentFile(actor, segments[1]).catch((e) =>
        e instanceof AppError && e.status === 404 ? requestImage(actor, segments[1]) : Promise.reject(e),
      );
      return await serveImage(request, file, { name: file.originalName, variant: imageVariant(params) });
    }
    if (segments.length === 3 && segments[0] === 'drawings' && segments[2] === 'timeline')
      return json(await drawingTimeline(actor, segments[1], params.get('cursor')));
    if (segments.length === 3 && segments[0] === 'revisions' && segments[2] === 'file') {
      const intent = (params.get('intent') || 'view') as FileIntent;
      const disposition = intent === 'download' ? 'attachment' : 'inline';
      // Browser PDF viewers fetch in chunks; audit only the request that starts at byte 0.
      const range = request.headers.get('range');
      const { file, name } = await revisionFile(
        actor,
        segments[1],
        intent,
        !range || range.startsWith('bytes=0-'),
      );
      return await serveFile(request, file, { disposition, name, cache: 'revalidate' });
    }
    // Page metadata, previews and tiles rendered by the drawings-renderer sidecar.
    if (segments.length >= 3 && segments[0] === 'revisions' && segments[2] === 'pages') {
      const target = parseRendererTarget(segments.slice(3), params);
      const { file } = await revisionFile(actor, segments[1], 'view');
      if (file.kind !== 'pdf') throw new AppError(404, 'File revisi bukan PDF.');
      return await serveRendererResponse(request, file, target);
    }
    // Pratinjau file staged milik pengunggah, sebelum dirujuk drawing. Hanya inline/view.
    if (segments.length === 3 && segments[0] === 'uploads' && segments[2] === 'file') {
      const file = await stagedFileForOwner(actor, segments[1]);
      if (file.kind === 'image')
        return await serveImage(request, file, { name: file.originalName, variant: imageVariant(params) });
      return await serveFile(request, file, {
        disposition: 'inline',
        name: file.originalName,
        cache: 'revalidate',
      });
    }
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  } catch (e) {
    return failure(e);
  }
}
async function mutate(request: Request, context: Context) {
  try {
    verifyOrigin(request);
    const segments = (await context.params).path,
      path = segments.join('/');
    if (segments[0] === 'yolo') {
      const actor = await requireYoloApi(request, { requireHeader: true });
      const body = await readJson(request, 65_536);
      if (request.method === 'POST') {
        if (path === 'yolo/drawings/preview-delete')
          return json(await yoloPreviewDeleteDrawings(actor, body.ids));
        if (path === 'yolo/drawings/delete') return json(await yoloDeleteDrawings(actor, body.ids));
        if (segments.length === 4 && segments[1] === 'revisions') {
          if (segments[3] === 'preview-delete')
            return json(await yoloPreviewDeleteRevision(actor, segments[2]));
          if (segments[3] === 'delete') return json(await yoloDeleteRevision(actor, segments[2]));
        }
        if (path === 'yolo/requests/preview-delete')
          return json(await yoloPreviewDeleteRequests(actor, body.ids));
        if (path === 'yolo/requests/delete') return json(await yoloDeleteRequests(actor, body.ids));
        if (path === 'yolo/disciplines/preview-delete')
          return json(await yoloPreviewDeleteDisciplines(actor, body.ids));
        if (path === 'yolo/disciplines/delete') return json(await yoloDeleteDisciplines(actor, body.ids));
        if (path === 'yolo/files/purge')
          return json(
            await yoloPurgeOrphanFiles(actor, { includeAllStaged: optionalYoloFlag(body.includeAllStaged) }),
          );
        if (segments.length === 4 && segments[1] === 'tables') {
          if (segments[3] === 'update')
            return json(
              await drawingsYoloUpdateTableRow(actor, segments[2], { key: body.key, patch: body.patch }),
            );
          if (segments[3] === 'delete')
            return json(await drawingsYoloDeleteTableRows(actor, segments[2], { keys: body.keys }));
        }
        if (segments.length === 3 && segments[1] === 'utilities') {
          return json(await drawingsYoloRunUtility(actor, segments[2]));
        }
      }
      if (request.method === 'PATCH' && segments.length === 3 && segments[1] === 'drawings') {
        return json(await yoloForceUpdateDrawing(actor, segments[2], body, directory));
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    const actor = await apiIdentity(request);
    requireDrawings(actor);
    const key = request.headers.get('idempotency-key');
    if (request.method === 'POST' && path === 'uploads') {
      const kind = requireUpload(actor, new URL(request.url).searchParams.get('kind') || '');
      const declaredType = requireContentType(kind, request.headers.get('content-type'));
      const name = fileNameFromHeader(request.headers.get('x-file-name'), kind);
      const body = await readBinaryBody(request, { maxBytes: uploadLimit(kind) });
      return json(await stageUpload(actor, kind, name, declaredType, body), 201);
    }
    const body = await readJson(request);
    if (request.method === 'POST') {
      if (path === 'drawings') return replayable(await createDrawing(actor, body, key));
      if (path === 'drawings/legacy')
        return replayable(await createLegacyDrawing(actor, body, key, directory));
      if (segments.length === 3 && segments[0] === 'drawings' && segments[2] === 'void')
        return replayable(await voidDrawing(actor, segments[1], body, key));
      if (segments.length === 3 && segments[0] === 'drawings' && segments[2] === 'owner')
        return replayable(await transferOwner(actor, segments[1], body, key, directory));
      if (segments.length === 3 && segments[0] === 'drawings' && segments[2] === 'revisions')
        return replayable(await createRevision(actor, segments[1], body, key));
      if (segments.length === 3 && segments[0] === 'revisions') {
        const [, id, action] = segments;
        if (action === 'submit') return replayable(await submitRevision(actor, id, body, key));
        if (action === 'check') return replayable(await checkRevision(actor, id, body, key, directory));
        if (action === 'approve-l1') return replayable(await decideApproval(actor, 1, id, body, key));
        if (action === 'approve-l2') return replayable(await decideApproval(actor, 2, id, body, key));
        if (action === 'cancel') return replayable(await cancelRevision(actor, id, body, key));
      }
      if (path === 'requests') return replayable(await createRequest(actor, body, key));
      if (segments.length === 3 && segments[0] === 'requests') {
        const [, id, action] = segments;
        if (action === 'review') return replayable(await reviewRequest(actor, id, body, key, directory));
        if (action === 'drafter-decision') return replayable(await drafterDecision(actor, id, body, key));
        if (action === 'cancel') return replayable(await cancelRequest(actor, id, body, key));
      }
      if (path === 'notifications/read') return json(await markNotificationsRead(actor, body));
      if (path === 'masters/disciplines') return json(await createMaster(actor, 'disciplines', body), 201);
    }
    if (request.method === 'PATCH') {
      if (segments.length === 2 && segments[0] === 'drawings')
        return json(await updateDrawing(actor, segments[1], body));
      if (segments.length === 3 && segments[0] === 'revisions' && segments[2] === 'approval-plan')
        return json(await updateApprovalPlan(actor, segments[1], body, directory));
      if (segments.length === 3 && segments[0] === 'masters' && segments[1] === 'disciplines')
        return json(await updateMaster(actor, 'disciplines', segments[2], body));
    }
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  } catch (e) {
    return failure(e);
  }
}
export const POST = mutate;
export const PATCH = mutate;
