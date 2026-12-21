import { AppError, getEquipment, equipment, positionSchema, validPosition } from '@plant/contracts';
import { apiIdentity, failure, readJson, requireYoloApi, verifyOrigin } from '@plant/server';
import {
  snapshot,
  batchHistory,
  createReplacement,
  cancelReplacement,
  positionHistory,
  auditHistory,
  dashboard,
  activity,
  activityPage,
  portalSummary,
  bagPortalTrend,
  bagPortalAgeTrend,
  yoloPreviewDeleteBatches,
  yoloDeleteBatches,
  yoloUpdateBatch,
  yoloUncancelBatch,
  bagYoloUtilities,
  bagYoloListTables,
  bagYoloBrowseTable,
  bagYoloUpdateTableRow,
  bagYoloDeleteTableRows,
  bagYoloRunUtility,
} from '@plant/bag-core';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path: string[] }> };
const json = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { 'Cache-Control': 'no-store' } });
export async function GET(request: Request, context: Context) {
  try {
    const path = (await context.params).path,
      params = new URL(request.url).searchParams;
    if (path[0] === 'yolo') {
      const actor = await requireYoloApi(request, { requireHeader: false });
      const s = path.join('/');
      if (s === 'yolo/tables') return json({ tables: await bagYoloListTables(actor) });
      if (s === 'yolo/utilities') return json({ utilities: bagYoloUtilities });
      if (path.length === 4 && path[1] === 'tables' && path[3] === 'rows') {
        return json(
          await bagYoloBrowseTable(actor, path[2], {
            q: params.get('q') || '',
            page: params.has('page') ? Number(params.get('page')) : 1,
            pageSize: params.has('pageSize') ? Number(params.get('pageSize')) : 25,
          }),
        );
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    if (['dashboard', 'portal-summary', 'portal-trend', 'activity', 'discovery'].includes(path.join('/'))) {
      const actor = await apiIdentity(request, 'read');
      const codes = actor.grants.find((g) => g.appId === 'bag-filter')!.equipment;
      if (path[0] === 'portal-summary')
        return json(await portalSummary(actor, undefined, undefined, params.get('briefing') === '1'));
      if (path[0] === 'portal-trend')
        return json(
          params.get('metric') === 'age'
            ? await bagPortalAgeTrend(actor, params.get('unit'), params.get('range'))
            : await bagPortalTrend(actor, params.get('unit'), params.get('range')),
        );
      if (path[0] === 'dashboard') {
        const now = Date.now();
        const year = params.has('year')
          ? Number(params.get('year'))
          : new Date(now + 7 * 3600000).getUTCFullYear();
        return json(await dashboard(codes, year, now));
      }
      if (path[0] === 'activity') return json(await activityPage(codes, params.get('cursor')));
      return json({
        equipment: equipment.filter(
          (e) =>
            codes.includes(e.code) && e.code.toLowerCase().includes((params.get('q') || '').toLowerCase()),
        ),
        items: await activity(codes, params.get('q') || ''),
      });
    }
    if (path.join('/') === 'equipment') {
      const actor = await apiIdentity(request, 'read');
      const codes = actor.grants.find((g) => g.appId === 'bag-filter')!.equipment;
      return json({ equipment: equipment.filter((e) => codes.includes(e.code)) });
    }
    if (path.join('/') === 'audit') {
      const actor = await apiIdentity(request, 'audit');
      return json(
        await auditHistory(
          actor.grants.find((g) => g.appId === 'bag-filter')!.equipment,
          params.get('cursor'),
        ),
      );
    }
    if (path.length !== 3 || path[0] !== 'equipment') throw new AppError(404, 'Endpoint tidak ditemukan.');
    const code = path[1],
      eq = getEquipment(code);
    if (!eq) throw new AppError(404, 'Equipment tidak ditemukan.');
    await apiIdentity(request, 'read', code);
    if (path[2] === 'state') return json(await snapshot(code));
    if (path[2] === 'batches')
      return json(await batchHistory(code, params.get('q') || '', params.get('cursor')));
    if (path[2] === 'positions') {
      const p = positionSchema.safeParse({
        side: params.get('side'),
        compartment: Number(params.get('compartment')),
        column: Number(params.get('column')),
        row: Number(params.get('row')),
      });
      if (!p.success || !validPosition(p.data, eq)) throw new AppError(400, 'Koordinat tidak valid.');
      return json(await positionHistory(code, p.data, params.get('cursor')));
    }
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  } catch (e) {
    return failure(e);
  }
}
async function mutate(request: Request, context: Context) {
  try {
    verifyOrigin(request);
    const path = (await context.params).path;
    if (path[0] === 'yolo') {
      const actor = await requireYoloApi(request, { requireHeader: true });
      const body = await readJson(request, 65_536);
      const s = path.join('/');
      if (request.method === 'POST') {
        if (s === 'yolo/batches/preview-delete') return json(await yoloPreviewDeleteBatches(actor, body.ids));
        if (s === 'yolo/batches/delete') return json(await yoloDeleteBatches(actor, body.ids));
        if (path.length === 4 && path[1] === 'batches' && path[3] === 'uncancel') {
          return json(await yoloUncancelBatch(actor, path[2]));
        }
        if (path.length === 4 && path[1] === 'tables') {
          if (path[3] === 'update')
            return json(await bagYoloUpdateTableRow(actor, path[2], { key: body.key, patch: body.patch }));
          if (path[3] === 'delete')
            return json(await bagYoloDeleteTableRows(actor, path[2], { keys: body.keys }));
        }
        if (path.length === 3 && path[1] === 'utilities') {
          return json(await bagYoloRunUtility(actor, path[2]));
        }
      }
      if (request.method === 'PATCH' && path.length === 3 && path[1] === 'batches') {
        return json(await yoloUpdateBatch(actor, path[2], body));
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    if (request.method !== 'POST') throw new AppError(404, 'Endpoint tidak ditemukan.');
    if (
      path.length === 5 &&
      path[0] === 'equipment' &&
      path[2] === 'batches' &&
      path[4] === 'cancel' &&
      getEquipment(path[1])
    ) {
      const actor = await apiIdentity(request, 'cancel', path[1]);
      return json(
        await cancelReplacement(
          actor,
          path[1],
          path[3],
          await readJson(request, 8000),
          request.headers.get('idempotency-key'),
        ),
      );
    }
    if (path.length !== 3 || path[0] !== 'equipment' || path[2] !== 'batches' || !getEquipment(path[1]))
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    const actor = await apiIdentity(request, 'write', path[1]),
      body = await readJson(request);
    if (body.equipmentCode !== path[1]) throw new AppError(400, 'Equipment tidak sesuai alamat.');
    const result = await createReplacement(actor, body, request.headers.get('idempotency-key'));
    return json(result, result.replayed ? 200 : 201);
  } catch (e) {
    return failure(e);
  }
}
export const POST = mutate;
export const PATCH = mutate;
