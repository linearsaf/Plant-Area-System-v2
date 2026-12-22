import { AppError, optionalYoloFlag, canConsume } from '@plant/contracts';
import { apiIdentity, failure, verifyOrigin, readJson, requireYoloApi } from '@plant/server';
import {
  listMaterials,
  listCategories,
  nextLocalMmid,
  listInventory,
  materialDetail,
  listMovements,
  movementDetail,
  auditList,
  stockDashboard,
  stockPortalSummary,
  stockPortalTrend,
  discovery,
  reconcile,
  saveMaterial,
  saveInventory,
  postMovement,
  createDocument,
  documentDetail,
  consumablesDocumentPdf,
  sanitizeConsumablesRecord,
  listDocuments,
  searchMaterials,
  hecSuggestions,
  DocumentConflict,
  yoloPreviewDeleteMaterials,
  yoloDeleteMaterials,
  yoloPreviewDeleteInventory,
  yoloDeleteInventory,
  yoloForceUpdateMaterial,
  yoloPreviewDeleteDocuments,
  yoloDeleteDocuments,
  yoloPreviewDeleteMovements,
  yoloDeleteMovements,
  yoloOverrideBalance,
  consumablesYoloUtilities,
  consumablesYoloListTables,
  consumablesYoloBrowseTable,
  consumablesYoloUpdateTableRow,
  consumablesYoloDeleteTableRows,
  consumablesYoloRunUtility,
} from '@plant/consumables-core';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path: string[] }> };
const rawJson = (v: unknown, status = 200) =>
  Response.json(v, { status, headers: { 'Cache-Control': 'no-store' } });
const json = (v: unknown, status = 200) =>
  Response.json(sanitizeConsumablesRecord(v), {
    status,
    headers: { 'Cache-Control': 'no-store' },
  });
export async function GET(request: Request, context: Context) {
  try {
    const path = (await context.params).path,
      p = new URL(request.url).searchParams,
      s = path.join('/');
    if (path[0] === 'yolo') {
      const a = await requireYoloApi(request, { requireHeader: false });
      if (s === 'yolo/tables') return rawJson({ tables: await consumablesYoloListTables(a) });
      if (s === 'yolo/utilities') return rawJson({ utilities: consumablesYoloUtilities });
      if (path.length === 4 && path[1] === 'tables' && path[3] === 'rows') {
        return rawJson(
          await consumablesYoloBrowseTable(a, path[2], {
            q: p.get('q') || '',
            page: p.has('page') ? Number(p.get('page')) : 1,
            pageSize: p.has('pageSize') ? Number(p.get('pageSize')) : 25,
          }),
        );
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    const a = await apiIdentity(request);
    if (!canConsume(a, 'read')) throw new AppError(403, 'Akses Consumable Room belum diberikan.');
    if (path[0] === 'locations')
      return json({ error: 'Pengelolaan lokasi tidak digunakan. R22 memakai satu stok.' }, 410);
    if ([...p.keys()].some((k) => /location/i.test(k)))
      throw new AppError(400, 'Filter lokasi tidak digunakan pada R22.');
    if (s === 'search') return json(await searchMaterials(a, p));
    if (s === 'catalog-search') return json(await searchMaterials(a, p, true));
    if (s === 'hec-suggestions') return json(await hecSuggestions(a, p.get('q') || ''));
    if (s === 'documents') return json(await listDocuments(a, p));
    if (path.length === 3 && path[0] === 'documents' && path[2] === 'pdf') {
      const pdf = await consumablesDocumentPdf(a, path[1]);
      return new Response(new Uint8Array(pdf.body), {
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${pdf.filename}"`,
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store',
        },
      });
    }
    if (path.length === 2 && path[0] === 'documents') return json(await documentDetail(a, path[1]));
    if (s === 'categories') return json(await listCategories(a));
    if (s === 'next-local-mmid') return json(await nextLocalMmid(a));
    if (s === 'materials') return json(await listMaterials(a, p));
    if (s === 'inventory') return json(await listInventory(a, p));
    if (s === 'movements') return json(await listMovements(a, p));
    if (path.length === 2 && path[0] === 'materials') return json(await materialDetail(a, path[1]));
    if (path.length === 2 && path[0] === 'movements') return json(await movementDetail(a, path[1]));
    if (s === 'audit') return json(await auditList(a, p));
    if (s === 'reconciliation') return json(await reconcile(a));
    if (s === 'portal-summary')
      return json(await stockPortalSummary(a, undefined, p.get('briefing') === '1'));
    if (s === 'portal-trend') return json(await stockPortalTrend(a));
    if (s === 'dashboard')
      return json(await stockDashboard(a, p.has('year') ? Number(p.get('year')) : undefined));
    if (s === 'activity') {
      const params = new URLSearchParams({ limit: '12' });
      const cursor = p.get('cursor');
      if (cursor) params.set('cursor', cursor);
      return json(await listDocuments(a, params));
    }
    if (s === 'discovery') {
      const rawScope = p.get('scope');
      const scope =
        rawScope === 'material'
          ? 'material'
          : rawScope
            ? (() => {
                throw new AppError(400, 'Scope pencarian tidak valid.');
              })()
            : undefined;
      const rawLimit = p.get('limit');
      const limit = rawLimit !== null && rawLimit !== '' ? Number(rawLimit) : undefined;
      return json(await discovery(a, p.get('q') || '', { scope, limit }));
    }
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  } catch (e) {
    return failure(e);
  }
}
async function mutate(request: Request, context: Context) {
  try {
    verifyOrigin(request);
    const path = (await context.params).path,
      s = path.join('/');
    if (path[0] === 'yolo') {
      const a = await requireYoloApi(request, { requireHeader: true });
      const body = await readJson(request, 65_536);
      if (request.method === 'POST') {
        if (s === 'yolo/materials/preview-delete')
          return rawJson(await yoloPreviewDeleteMaterials(a, body.ids));
        if (s === 'yolo/materials/delete') return rawJson(await yoloDeleteMaterials(a, body.ids));
        if (s === 'yolo/inventory/preview-delete')
          return rawJson(await yoloPreviewDeleteInventory(a, body.ids));
        if (s === 'yolo/inventory/delete') return rawJson(await yoloDeleteInventory(a, body.ids));
        if (s === 'yolo/inventory/override-balance') return rawJson(await yoloOverrideBalance(a, body));
        if (s === 'yolo/documents/preview-delete')
          return rawJson(await yoloPreviewDeleteDocuments(a, body.ids));
        if (s === 'yolo/documents/delete')
          return rawJson(
            await yoloDeleteDocuments(a, body.ids, { forceClampZero: optionalYoloFlag(body.forceClampZero) }),
          );
        if (s === 'yolo/movements/preview-delete')
          return rawJson(await yoloPreviewDeleteMovements(a, body.ids));
        if (s === 'yolo/movements/delete')
          return rawJson(
            await yoloDeleteMovements(a, body.ids, { forceClampZero: optionalYoloFlag(body.forceClampZero) }),
          );
        if (path.length === 4 && path[1] === 'tables') {
          if (path[3] === 'update')
            return rawJson(
              await consumablesYoloUpdateTableRow(a, path[2], { key: body.key, patch: body.patch }),
            );
          if (path[3] === 'delete')
            return rawJson(await consumablesYoloDeleteTableRows(a, path[2], { keys: body.keys }));
        }
        if (path.length === 3 && path[1] === 'utilities') {
          return rawJson(await consumablesYoloRunUtility(a, path[2]));
        }
      }
      if (request.method === 'PATCH' && path.length === 3 && path[1] === 'materials') {
        return rawJson(await yoloForceUpdateMaterial(a, path[2], body));
      }
      throw new AppError(404, 'Endpoint tidak ditemukan.');
    }
    const a = await apiIdentity(request);
    if (!canConsume(a, 'read')) throw new AppError(403, 'Akses Consumable Room belum diberikan.');
    if (request.method === 'POST' && path.length === 1 && ['issues', 'receipts'].includes(path[0]))
      return json({ error: 'Gunakan /consume-orders atau /picklist-receipts.' }, 410);
    if (path[0] === 'locations')
      return json({ error: 'Pengelolaan lokasi tidak digunakan. R22 memakai satu stok.' }, 410);
    const body = await readJson(request);
    const documentType = (
      { 'consume-orders': 'consume', 'return-orders': 'return', 'picklist-receipts': 'picklist' } as const
    )[path[0] as 'consume-orders'];
    if (request.method === 'POST' && path.length === 1 && documentType) {
      const result = await createDocument(a, documentType, body, request.headers.get('idempotency-key'));
      return json(result, result.replayed ? 200 : 201);
    }
    const kind = (
      {
        receipts: 'receipt',
        issues: 'issue',
        'opening-balances': 'opening',
        adjustments: 'adjustment',
      } as const
    )[path[0] as 'receipts'];
    if (request.method === 'POST' && path.length === 1 && kind) {
      const result = await postMovement(a, kind, body, request.headers.get('idempotency-key'));
      return json(result, result.replayed ? 200 : 201);
    }
    if (
      (request.method === 'POST' && path.length === 1) ||
      (request.method === 'PATCH' && path.length === 2)
    ) {
      const id = path[1];
      if (path[0] === 'materials') return json(await saveMaterial(a, body, id), id ? 200 : 201);
      if (path[0] === 'inventory') return json(await saveInventory(a, body, id), id ? 200 : 201);
    }
    throw new AppError(404, 'Endpoint tidak ditemukan.');
  } catch (e) {
    if (e instanceof DocumentConflict) return json({ error: e.message, code: e.code, lines: e.lines }, 409);
    return failure(e);
  }
}
export const POST = mutate;
export const PATCH = mutate;
