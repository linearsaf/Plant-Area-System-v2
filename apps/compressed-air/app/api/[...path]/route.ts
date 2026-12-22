import { AppError, casAreaScope, casNavigation, casRole, type Identity } from '@plant/contracts';
import { apiIdentity, failure, readJson, verifyOrigin } from '@plant/server';
import {
  addBreakdownUpdate,
  addWatchUpdate,
  areaDetail,
  areasOverview,
  breakdownDetail,
  closeWatch,
  commitImport,
  compressedAirActivity,
  compressedAirAudit,
  compressedAirDiscovery,
  compressedAirPortalSummary,
  compressedAirPortalTrend,
  correctInspection,
  createEquipment,
  createMeterEvent,
  createThreshold,
  createWatch,
  discardDraft,
  discardImport,
  endRelationship,
  equipmentDetail,
  exportWorkbook,
  historyReadings,
  importDetail,
  inspectionContext,
  linkDryer,
  listBreakdowns,
  listEquipment,
  listImports,
  listThresholds,
  plantDashboard,
  pressureMargins,
  requireCas,
  retireEquipment,
  rollbackImport,
  saveDraft,
  sessionRevisions,
  stageImport,
  submitInspection,
  trendSeries,
  updateEquipment,
  watchDetail,
  watchlistView,
  writeDeniedAudit,
} from '@plant/compressed-air-core';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path: string[] }> };
const json = (v: unknown, status = 200) =>
  Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } });
const replayable = (r: { status: number; body: unknown; replayed: boolean }) =>
  json({ ...(r.body as object), replayed: r.replayed }, r.replayed ? 200 : r.status);
const notFound = () => new AppError(404, 'Endpoint tidak ditemukan.');

export async function GET(request: Request, context: Context) {
  try {
    const segments = (await context.params).path,
      path = segments.join('/'),
      params = new URL(request.url).searchParams;
    const actor = await apiIdentity(request);
    requireCas(actor);
    if (path === 'me')
      return json({
        id: actor.id,
        name: actor.name,
        role: casRole(actor),
        areas: casAreaScope(actor),
        navigation: casNavigation(actor),
      });
    if (path === 'portal-summary')
      return json(await compressedAirPortalSummary(actor, undefined, params.get('briefing') === '1'));
    if (path === 'portal-trend') return json(await compressedAirPortalTrend(actor));
    if (path === 'activity') return json(await compressedAirActivity(actor, params.get('cursor')));
    if (path === 'discovery') {
      const rawLimit = params.get('limit');
      const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : undefined;
      return json(await compressedAirDiscovery(actor, params.get('q') || '', limit));
    }
    if (path === 'audit')
      return json(
        await compressedAirAudit(actor, params.get('cursor'), {
          areaId: params.get('areaId'),
          group: params.get('group'),
          from: params.get('from'),
          to: params.get('to'),
        }),
      );
    if (path === 'areas') return json(await areasOverview(actor, params.get('date')));
    if (segments.length === 3 && segments[0] === 'inspections')
      return json(await inspectionContext(actor, segments[1], segments[2]));
    if (segments.length === 3 && segments[0] === 'sessions' && segments[2] === 'revisions')
      return json(await sessionRevisions(actor, segments[1]));
    if (path === 'breakdowns') return json(await listBreakdowns(actor, params));
    if (segments.length === 2 && segments[0] === 'breakdowns')
      return json(await breakdownDetail(actor, segments[1]));
    if (path === 'equipment') return json(await listEquipment(actor, params));
    if (path === 'dashboard') return json(await plantDashboard(actor, params.get('date')));
    if (segments.length === 3 && segments[0] === 'areas' && segments[2] === 'detail')
      return json(await areaDetail(actor, segments[1], params.get('date')));
    if (segments.length === 3 && segments[0] === 'equipment' && segments[2] === 'detail')
      return json(await equipmentDetail(actor, segments[1], params.get('date')));
    if (path === 'trends') return json(await trendSeries(actor, params));
    if (path === 'pressure-margins') return json(await pressureMargins(actor, params));
    if (path === 'watchlist') return json(await watchlistView(actor, params));
    if (segments.length === 2 && segments[0] === 'watchlist')
      return json(await watchDetail(actor, segments[1]));
    if (path === 'thresholds') return json(await listThresholds(actor, params));
    if (path === 'history') return json(await historyReadings(actor, params));
    if (path === 'imports') return json(await listImports(actor));
    if (segments.length === 2 && segments[0] === 'imports')
      return json(await importDetail(actor, segments[1]));
    if (segments.length === 2 && segments[0] === 'export') {
      const file = await exportWorkbook(actor, segments[1], params);
      return new Response(new Uint8Array(file.body), {
        headers: {
          'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'Content-Disposition': `attachment; filename="${file.filename}"`,
          'Cache-Control': 'no-store',
        },
      });
    }
    throw notFound();
  } catch (e) {
    return failure(e);
  }
}

async function mutate(request: Request, context: Context) {
  let actor: Identity | null = null,
    path = '';
  try {
    verifyOrigin(request);
    const segments = (await context.params).path;
    path = segments.join('/');
    actor = await apiIdentity(request);
    requireCas(actor);
    const key = request.headers.get('idempotency-key');
    // Impor CSV dikirim sebagai base64 (≤ 5 MB file); endpoint lain tetap 128 KB.
    const body = await readJson(request, path === 'imports' ? 7_400_000 : undefined);
    if (request.method === 'POST') {
      if (segments.length === 4 && segments[0] === 'inspections') {
        const [, area, date, action] = segments;
        if (action === 'draft') return json(await saveDraft(actor, area, date, body));
        if (action === 'discard') return json(await discardDraft(actor, area, date, body));
        if (action === 'submit') return replayable(await submitInspection(actor, area, date, body, key));
      }
      if (segments.length === 3 && segments[0] === 'sessions' && segments[2] === 'corrections')
        return replayable(await correctInspection(actor, segments[1], body, key));
      if (segments.length === 3 && segments[0] === 'breakdowns' && segments[2] === 'updates')
        return replayable(await addBreakdownUpdate(actor, segments[1], body, key));
      if (path === 'equipment') return json(await createEquipment(actor, body), 201);
      if (segments.length === 3 && segments[0] === 'equipment' && segments[2] === 'retire')
        return json(await retireEquipment(actor, segments[1], body));
      if (path === 'watchlist') return replayable(await createWatch(actor, body, key));
      if (segments.length === 3 && segments[0] === 'watchlist' && segments[2] === 'updates')
        return replayable(await addWatchUpdate(actor, segments[1], body, key));
      if (segments.length === 3 && segments[0] === 'watchlist' && segments[2] === 'close')
        return replayable(await closeWatch(actor, segments[1], body, key));
      if (path === 'thresholds') return json(await createThreshold(actor, body), 201);
      if (segments.length === 3 && segments[0] === 'equipment' && segments[2] === 'relationships')
        return json(await linkDryer(actor, segments[1], body), 201);
      if (segments.length === 3 && segments[0] === 'relationships' && segments[2] === 'end')
        return json(await endRelationship(actor, segments[1], body));
      if (segments.length === 3 && segments[0] === 'equipment' && segments[2] === 'meter-events')
        return json(await createMeterEvent(actor, segments[1], body), 201);
      if (path === 'imports') return json(await stageImport(actor, body), 201);
      if (segments.length === 3 && segments[0] === 'imports') {
        const [, id, action] = segments;
        if (action === 'commit') return json(await commitImport(actor, id, body));
        if (action === 'rollback') return json(await rollbackImport(actor, id, body));
        if (action === 'discard') return json(await discardImport(actor, id, body));
      }
    }
    if (request.method === 'PATCH' && segments.length === 2 && segments[0] === 'equipment')
      return json(await updateEquipment(actor, segments[1], body));
    throw notFound();
  } catch (e) {
    // CAS-AU-001: mutasi yang ditolak karena izin atau scope ikut diaudit.
    if (actor && e instanceof AppError && (e.status === 403 || e.status === 404))
      await writeDeniedAudit(actor, request.method, path, e.status, e.code);
    return failure(e);
  }
}
export const POST = mutate;
export const PATCH = mutate;
