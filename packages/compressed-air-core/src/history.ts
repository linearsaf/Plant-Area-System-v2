// History bacaan dan export XLSX (PRD §11.1, CAS-HI-001, asumsi A-08).
import { randomUUID } from 'node:crypto';
import { and, desc, eq, gte, inArray, isNull, lt, or } from 'drizzle-orm';
import writeXlsxFile, { type Cell, type Row } from 'write-excel-file/node';
import {
  AppError,
  casArea,
  casAreaScope,
  casEquipmentKinds,
  casExportKinds,
  casKindLabels,
  casStatusLabels,
  casWatchParameters,
  condensateLabels,
  wibDate,
  wibDayRange,
  type CasEquipmentKind,
  type CasExportKind,
  type CasStatus,
  type CasWatchParameter,
  type Condensate,
  type Identity,
} from '@plant/contracts';
import {
  limitsResolver,
  overOf,
  unitsDuring,
  verifiedReadings,
  type Unit,
  type VerifiedReading,
} from './observations';
import { breakdowns, equipment, watchlist } from './schema';
import { db, isUuid, requireArea, requireCas, writeAudit } from './support';
import { dateRange, trendSeries } from './trends';
import {
  casRustDirectExportEnabled,
  casRustExportEnabled,
  exportDirectXlsxViaWorker,
  exportXlsxViaWorker,
  plantWorkerBaseUrl,
  type WorkerEnv,
  type WorkerExportCell,
  type WorkerExportPayload,
} from './worker';

const MAX_ROWS = 50_000;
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

export type ExportCellValue =
  | null
  | { kind: 'string'; value: string }
  | { kind: 'boldString'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'date'; value: string }
  | { kind: 'time'; value: Date };

// Setiap sel bertipe eksplisit: teks selalu String sehingga `=cmd` tidak pernah menjadi formula (UAT-44).
const text = (v: string | null | undefined): ExportCellValue => (v ? { kind: 'string', value: v } : null);
const boldText = (v: string): ExportCellValue => ({ kind: 'boldString', value: v });
const num = (v: string | number | null | undefined): ExportCellValue =>
  v === null || v === undefined || v === '' ? null : { kind: 'number', value: Number(v) };
const WIB = 7 * 3_600_000;
const time = (d: Date | null | undefined): ExportCellValue => (d ? { kind: 'time', value: d } : null);
const day = (date: string): ExportCellValue => ({ kind: 'date', value: date });
const header = (labels: string[]): Row => labels.map((value) => ({ value, fontWeight: 'bold' as const }));
const areaLabel = (id: string) => casArea(id)?.label ?? id;

export type ExportSheetData = {
  headers: string[];
  rows: ExportCellValue[][];
  widths?: number[];
  notes?: [string, string][];
};

function toLegacyCell(cell: ExportCellValue): Cell {
  if (!cell) return null;
  switch (cell.kind) {
    case 'string':
      return { type: String, value: cell.value };
    case 'boldString':
      return { type: String, value: cell.value, fontWeight: 'bold' as const };
    case 'number':
      return { type: Number, value: cell.value };
    case 'date':
      return { type: Date, value: new Date(`${cell.value}T00:00:00Z`), format: 'yyyy-mm-dd' };
    case 'time':
      /** Excel tidak menyimpan zona waktu: nilai digeser ke jam dinding Asia/Jakarta. */
      return { type: Date, value: new Date(cell.value.getTime() + WIB), format: 'yyyy-mm-dd hh:mm' };
  }
}

function toWorkerCell(cell: ExportCellValue): WorkerExportCell {
  if (!cell) return { t: 'empty' };
  switch (cell.kind) {
    case 'string':
      return { t: 'string', v: cell.value };
    case 'boldString':
      return { t: 'boldString', v: cell.value };
    case 'number':
      return { t: 'number', v: cell.value };
    case 'date':
      return { t: 'date', v: cell.value };
    case 'time':
      return { t: 'dateTimeWib', v: cell.value.toISOString() };
  }
}

export async function buildWorkbookBuffer(
  sheet: ExportSheetData,
  info: [string, ExportCellValue][],
  env: WorkerEnv = process.env,
): Promise<Buffer> {
  if (casRustExportEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    const payload: WorkerExportPayload = {
      sheets: [
        {
          name: 'Data',
          headers: sheet.headers,
          widths: sheet.widths ?? [],
          stickyRows: 1,
          rows: sheet.rows.map((row) => row.map(toWorkerCell)),
        },
        {
          name: 'Info',
          headers: [],
          widths: [18, 100],
          stickyRows: 0,
          rows: info.map(([k, v]) => [toWorkerCell(boldText(k)), toWorkerCell(v)]),
        },
      ],
    };
    try {
      return await exportXlsxViaWorker(payload, env);
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'cas.export.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }

  const sheets = [
    {
      sheet: 'Data',
      data: [header(sheet.headers), ...sheet.rows.map((row) => row.map(toLegacyCell))],
      columns: (sheet.widths ?? []).map((width) => ({ width })),
      stickyRowsCount: 1,
    },
    ...(info.length
      ? [
          {
            sheet: 'Info',
            data: info.map(([k, v]) => [{ value: k, fontWeight: 'bold' as const }, toLegacyCell(v)]),
            columns: [{ width: 18 }, { width: 100 }],
          },
        ]
      : []),
  ];
  return writeXlsxFile(sheets).toBuffer();
}

function inspectionsSheet(rows: VerifiedReading[], units: Map<string, Unit>): ExportSheetData {
  return {
    headers: [
      'Tanggal',
      'Waktu ukur',
      'Area',
      'Aset',
      'Jenis',
      'Status',
      'PV (bar)',
      'Element Outlet (°C)',
      'Output CX (°C)',
      'Running hours (jam)',
      'PDP (°C)',
      'Inlet AY (°C)',
      'Outlet AY (°C)',
      'Condensate',
      'Catatan',
      'Raw Mill',
      'Cooling Tower',
      'Flow',
      'ID sesi',
      'Revisi',
      'Dikirim oleh',
    ],
    widths: [11, 16, 22, 12, 14, 11, 9, 11, 11, 12, 9, 9, 9, 11, 30, 9, 11, 8, 38, 7, 20],
    rows: rows.map((r) => [
      day(r.businessDate),
      time(r.measuredAt),
      text(areaLabel(r.areaId)),
      text(units.get(r.equipmentId)?.displaySec),
      text(casKindLabels[r.kind]),
      text(r.status ? (casStatusLabels[r.status as CasStatus] ?? r.status) : null),
      num(r.pressureBar),
      num(r.elementOutletC),
      num(r.outputC),
      num(r.runningHours),
      num(r.pdpC),
      num(r.inletC),
      num(r.outletC),
      text(r.condensate ? (condensateLabels[r.condensate as Condensate] ?? r.condensate) : null),
      text(r.remarks),
      text(r.rawMill),
      text(r.coolingTower),
      num(r.flow),
      text(r.sessionId),
      num(r.revision),
      text(r.submittedByName),
    ]),
  };
}

async function breakdownsSheet(filter: Filter): Promise<ExportSheetData> {
  const ids = filter.units.map((u) => u.id);
  const rows = ids.length
    ? await db()
        .select({ event: breakdowns, sec: equipment.displaySec, kind: equipment.kind })
        .from(breakdowns)
        .innerJoin(equipment, eq(equipment.id, breakdowns.equipmentId))
        .where(
          and(
            inArray(breakdowns.equipmentId, ids),
            lt(breakdowns.startedAt, wibDayRange(filter.to).end),
            or(isNull(breakdowns.endedAt), gte(breakdowns.endedAt, wibDayRange(filter.from).start)),
          ),
        )
        .orderBy(desc(breakdowns.startedAt))
    : [];
  return {
    headers: [
      'Area',
      'Aset',
      'Jenis',
      'Mulai',
      'Selesai',
      'Durasi (jam)',
      'Status',
      'Alasan',
      'PIC',
      'Tindakan',
      'Catatan',
      'Tindakan penyelesaian',
      'Diselesaikan oleh',
      'Dibuka oleh',
      'Ditutup oleh',
    ],
    widths: [22, 12, 14, 16, 16, 11, 9, 30, 18, 30, 30, 30, 18, 18, 18],
    rows: rows.map(({ event: e, sec, kind }) => [
      text(areaLabel(e.areaId)),
      text(sec),
      text(casKindLabels[kind as CasEquipmentKind]),
      time(e.startedAt),
      time(e.endedAt),
      num(e.endedAt ? Math.round((e.endedAt.getTime() - e.startedAt.getTime()) / 36_000) / 100 : null),
      text(e.endedAt ? 'Solved' : 'Aktif'),
      text(e.reason),
      text(e.pic),
      text(e.action),
      text(e.remarks),
      text(e.resolutionAction),
      text(e.resolvedBy),
      text(e.openedByName),
      text(e.closedByName),
    ]),
  };
}

async function watchlistSheet(filter: Filter): Promise<ExportSheetData> {
  const ids = filter.units.map((u) => u.id);
  const rows = ids.length
    ? await db()
        .select({ item: watchlist, sec: equipment.displaySec })
        .from(watchlist)
        .innerJoin(equipment, eq(equipment.id, watchlist.equipmentId))
        .where(
          and(
            inArray(watchlist.equipmentId, ids),
            lt(watchlist.startedAt, wibDayRange(filter.to).end),
            or(isNull(watchlist.closedAt), gte(watchlist.closedAt, wibDayRange(filter.from).start)),
          ),
        )
        .orderBy(desc(watchlist.startedAt))
    : [];
  return {
    headers: [
      'Area',
      'Aset',
      'Parameter',
      'Temuan',
      'Mulai',
      'PIC',
      'Rekomendasi',
      'Kondisi terkini',
      'Status',
      'Ditutup',
      'Alasan tutup',
      'Ditutup oleh',
      'Dicatat oleh',
    ],
    widths: [22, 12, 16, 36, 16, 18, 30, 30, 9, 16, 30, 18, 18],
    rows: rows.map(({ item: w, sec }) => [
      text(areaLabel(w.areaId)),
      text(sec),
      text(casWatchParameters[w.parameter as CasWatchParameter]?.label ?? w.parameter),
      text(w.finding),
      time(w.startedAt),
      text(w.pic),
      text(w.recommendedAction),
      text(w.condition),
      text(w.status === 'open' ? 'Terbuka' : 'Ditutup'),
      time(w.closedAt),
      text(w.closeReason),
      text(w.closedByName),
      text(w.createdByName),
    ]),
  };
}

async function trendSheet(actor: Identity, params: URLSearchParams): Promise<ExportSheetData> {
  const trend = await trendSeries(actor, params);
  const unit = trend.unit;
  const means = trend.series.filter((s) => s.coverage);
  return {
    headers: [
      'Tanggal',
      ...trend.series.map((s) => `${s.label} (${unit})`),
      ...means.map((s) => `${s.label}: unit valid`),
      ...(trend.reference ? [`${trend.reference.label} (bar)`] : []),
      ...(trend.metric === 'running_hours' ? ['Estimasi rata-rata'] : []),
    ],
    widths: [11, ...trend.series.map(() => 16), ...means.map(() => 14), 14, 12],
    rows: trend.dates.map((date, i) => [
      day(date),
      ...trend.series.map((s) => num(s.values[i] === null ? null : Math.round(s.values[i]! * 1000) / 1000)),
      ...means.map((s) => text(`${s.coverage![i].valid}/${s.coverage![i].applicable}`)),
      ...(trend.reference ? [num(trend.reference.values[i])] : []),
      ...(trend.metric === 'running_hours'
        ? [text(trend.series.some((s) => s.estimated[i]) ? 'Ya' : null)]
        : []),
    ]),
    notes: [
      ['Metric', `${trend.label} (${unit})`],
      [
        'Metode',
        'Rata-rata area dan plant berbobot per equipment (bukan rata-rata dari rata-rata area). ' +
          'Hari tanpa bacaan valid dibiarkan kosong, tidak dianggap 0.',
      ],
      ...(trend.metric === 'running_hours'
        ? ([
            [
              'Running hours',
              'Laju per hari dari interval hour meter yang berakhir pada tanggal itu. Interval lebih dari satu hari ' +
                'adalah estimasi rata-rata. Interval negatif tanpa meter event ditandai dan tidak dihitung.',
            ],
          ] as [string, string][])
        : []),
      ...(trend.notApplicable
        ? ([['Catatan', 'Metric tidak berlaku untuk scope ini.']] as [string, string][])
        : []),
    ],
  };
}

const kindTitles: Record<CasExportKind, string> = {
  inspections: 'Bacaan inspeksi',
  breakdowns: 'Breakdown',
  trend: 'Trend',
  watchlist: 'Watchlist',
};

/** Workbook XLSX: sheet Data + sheet Info (provenance). Dibatasi 50.000 baris dan dicatat di audit. */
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

  if (casRustDirectExportEnabled(env) && plantWorkerBaseUrl(env) && env.SERVICE_TOKEN) {
    try {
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
    } catch (err) {
      if (!(err instanceof AppError) || err.status !== 503) throw err;
      console.warn(
        JSON.stringify({
          event: 'cas.direct_export.worker_fallback',
          code: err.code,
          reason: err.message,
        }),
      );
    }
  }

  const sheet =
    kind === 'inspections'
      ? inspectionsSheet(await filteredReadings(filter), new Map(filter.units.map((u) => [u.id, u])))
      : kind === 'breakdowns'
        ? await breakdownsSheet(filter)
        : kind === 'watchlist'
          ? await watchlistSheet(filter)
          : await trendSheet(actor, params);
  if (sheet.rows.length > MAX_ROWS)
    throw new AppError(
      413,
      `Export berisi ${sheet.rows.length.toLocaleString('id-ID')} baris, melebihi batas ${MAX_ROWS.toLocaleString('id-ID')}. Persempit filter.`,
    );
  const now = new Date();
  const info: [string, ExportCellValue][] = [
    ['Jenis export', text(kindTitles[kind])],
    ['Rentang tanggal', text(`${filter.from} s.d. ${filter.to}`)],
    ['Filter', text(filterSummary)],
    ['Jumlah baris', num(sheet.rows.length)],
    ['Dibuat', time(now)],
    ['Dibuat oleh', text(actor.name)],
    ['Zona waktu', text('Semua kolom waktu dalam UTC+7.')],
    [
      'Sumber',
      text(
        'TQ-CMMS Compressed Air Supply. Bacaan = revisi terkini dari inspeksi yang sudah dikirim; draft tidak ikut.',
      ),
    ],
    ...(sheet.notes ?? []).map(([k, v]): [string, ExportCellValue] => [k, text(v)]),
  ];
  const body = await buildWorkbookBuffer(sheet, info, env);
  await writeAudit(db(), actor, 'export.created', 'export', randomUUID(), filter.areaId, {
    kind,
    from: filter.from,
    to: filter.to,
    filters,
    rows: sheet.rows.length,
  });
  return { filename, body };
}
export type HistoryPage = Awaited<ReturnType<typeof historyReadings>>;
