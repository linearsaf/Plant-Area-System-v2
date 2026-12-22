// History bacaan dan export XLSX direct via plant-worker (PRD §11.1, CAS-HI-001, asumsi A-08).
import { randomUUID } from 'node:crypto';
import {
  AppError,
  casArea,
  casAreaScope,
  casEquipmentKinds,
  casExportKinds,
  casKindLabels,
  casStatusLabels,
  type CasEquipmentKind,
  type CasExportKind,
  type CasStatus,
  type Identity,
} from '@plant/contracts';
import { limitsResolver, overOf, unitsDuring, verifiedReadings } from './observations';
import { db, isUuid, requireArea, requireCas, writeAudit } from './support';
import { dateRange } from './trends';
import { exportDirectXlsxViaWorker, type WorkerEnv } from './worker';

const PAGE = 500;

/** Filter bersama History dan export: rentang, area, jenis, aset dan status bacaan. */
async function readingFilter(actor: Identity, params: URLSearchParams) {
  const { from, to } = dateRange(params);
  const areaId = params.get('areaId') || null;
  if (areaId) requireArea(actor, areaId);
  const kind = (params.get('kind') || null) as CasEquipmentKind | null;
  if (kind && !casEquipmentKinds.includes(kind)) throw new AppError(400, 'Jenis aset tidak dikenal.');
  const status = params.get('status') || null;
  if (status && !(status in casStatusLabels)) throw new AppError(400, 'Status tidak dikenal.');
  const equipmentId = params.get('equipmentId') || null;
  if (equipmentId && !isUuid(equipmentId)) throw new AppError(404, 'Aset tidak ditemukan.');
  const units = (await unitsDuring(areaId ? [areaId] : casAreaScope(actor), from, to)).filter(
    (u) => (!kind || u.kind === kind) && (!equipmentId || u.id === equipmentId),
  );
  if (equipmentId && !units.length) throw new AppError(404, 'Aset tidak ditemukan.');
  return { from, to, areaId, kind, status, equipmentId, units };
}
type Filter = Awaited<ReturnType<typeof readingFilter>>;

async function filteredReadings(filter: Filter) {
  const rows = await verifiedReadings(
    filter.units.map((u) => u.id),
    filter.from,
    filter.to,
  );
  return (filter.status ? rows.filter((r) => r.status === filter.status) : rows).reverse();
}

/** Bacaan terverifikasi terbaru dulu; tabel dibatasi 500 baris, data lengkap lewat export. */
export async function historyReadings(actor: Identity, params: URLSearchParams) {
  requireCas(actor);
  const filter = await readingFilter(actor, params);
  const rows = await filteredReadings(filter);
  const units = new Map(filter.units.map((u) => [u.id, u]));
  const limits = await limitsResolver(filter.units);
  return {
    from: filter.from,
    to: filter.to,
    total: rows.length,
    truncated: rows.length > PAGE,
    items: rows.slice(0, PAGE).map((r) => ({
      id: r.id,
      date: r.businessDate,
      measuredAt: r.measuredAt.toISOString(),
      areaId: r.areaId,
      equipmentId: r.equipmentId,
      sec: units.get(r.equipmentId)?.displaySec ?? '',
      kind: r.kind,
      status: r.status,
      pressureBar: r.pressureBar,
      elementOutletC: r.elementOutletC,
      outputC: r.outputC,
      runningHours: r.runningHours,
      pdpC: r.pdpC,
      inletC: r.inletC,
      outletC: r.outletC,
      condensate: r.condensate,
      remarks: r.remarks,
      sessionId: r.sessionId,
      revision: r.revision,
      submittedByName: r.submittedByName,
      /** Field yang melewati threshold yang berlaku pada tanggal bacaan itu. */
      over: units.has(r.equipmentId)
        ? overOf(units.get(r.equipmentId)!, r, limits(units.get(r.equipmentId)!, r.businessDate))
        : [],
    })),
  };
}

const areaLabel = (id: string) => casArea(id)?.label ?? id;

/** Workbook XLSX: sheet Data + sheet Info (provenance) dibentuk langsung oleh plant-worker (fail-closed). */
export async function exportWorkbook(
  actor: Identity,
  kindInput: string,
  params: URLSearchParams,
  env: WorkerEnv = process.env,
) {
  requireCas(actor);
  const kind = kindInput as CasExportKind;
  if (!casExportKinds.includes(kind)) throw new AppError(404, 'Jenis export tidak dikenal.');
  const filter = await readingFilter(actor, params);
  const filters = [
    filter.areaId && `Area ${areaLabel(filter.areaId)}`,
    filter.kind && casKindLabels[filter.kind],
    filter.equipmentId && filter.units[0]?.displaySec,
    filter.status && kind === 'inspections' && `Status ${casStatusLabels[filter.status as CasStatus]}`,
  ].filter(Boolean);
  const filterSummary = filters.length ? filters.join(', ') : 'Semua area dalam akses Anda';
  const filename = `cas-${kind}-${filter.from}_${filter.to}.xlsx`;

  const direct = await exportDirectXlsxViaWorker(
    {
      kind,
      from: filter.from,
      to: filter.to,
      allowedAreas: casAreaScope(actor),
      areaId: filter.areaId,
      equipmentKind: filter.kind,
      equipmentId: filter.equipmentId,
      status: filter.status,
      metric: params.get('metric'),
      scope: params.get('scope'),
      actorName: actor.name,
      filterSummary,
    },
    env,
  );
  await writeAudit(db(), actor, 'export.created', 'export', randomUUID(), filter.areaId, {
    kind,
    from: filter.from,
    to: filter.to,
    filters,
    rows: direct.rows,
  });
  return { filename, body: direct.body };
}
export type HistoryPage = Awaited<ReturnType<typeof historyReadings>>;
