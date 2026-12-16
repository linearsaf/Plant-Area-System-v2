// Internal HTTP client for services/plant-worker (spreadsheet export & parsing).
import { AppError } from '@plant/contracts';

export type WorkerEnv = Record<string, string | undefined>;

export type WorkerExportCell =
  | { t: 'empty' }
  | { t: 'string'; v: string }
  | { t: 'boldString'; v: string }
  | { t: 'number'; v: number }
  | { t: 'date'; v: string }
  | { t: 'dateTimeWib'; v: string };

export type WorkerExportSheet = {
  name: string;
  headers: string[];
  widths: number[];
  stickyRows: number;
  rows: WorkerExportCell[][];
};

export type WorkerExportPayload = {
  sheets: WorkerExportSheet[];
};

export type ParsedExcelSheet = {
  sheetName: string;
  headers: string[];
  rows: string[][];
  rowCount: number;
};

export type DirectExportRequestPayload = {
  kind: 'inspections' | 'breakdowns' | 'trend' | 'watchlist';
  from: string;
  to: string;
  allowedAreas: string[];
  areaId: string | null;
  equipmentKind: string | null;
  equipmentId: string | null;
  status: string | null;
  metric: string | null;
  scope: string | null;
  actorName: string;
  filterSummary: string;
};

export type TrendsWorkerRequest = {
  metric: string;
  scope: string;
  from: string;
  to: string;
  allowedAreas: string[];
  areaId: string | null;
  equipmentId: string | null;
};

export type PressureMarginsWorkerRequest = {
  from: string;
  to: string;
  allowedAreas: string[];
};

export type WorkerTrendSeries = {
  id: string;
  label: string;
  role: 'unit' | 'area' | 'plant';
  values: (number | null)[];
  estimated: boolean[];
  coverage: { valid: number; applicable: number }[] | null;
  period: { value: number | null; valid: number; applicable: number };
  utilization: number | null;
};

export type WorkerTrendResult = {
  metric: string;
  label: string;
  unit: string;
  scope: string;
  from: string;
  to: string;
  dates: string[];
  areaId: string | null;
  equipmentId: string | null;
  notApplicable: boolean;
  series: WorkerTrendSeries[];
  reference: { label: string; values: (number | null)[] } | null;
  flagged: { equipmentId: string; sec: string; from: string; to: string; increment: number }[];
  units: { id: string; sec: string }[];
};

export type WorkerPressureMargins = {
  from: string;
  to: string;
  dates: string[];
  rows: {
    areaId: string;
    label: string;
    equipmentId: string;
    sec: string;
    values: (number | null)[];
    minimum: (number | null)[];
  }[];
};

const REQUEST_TIMEOUT_MS = 30_000;

const exportUnavailable = () =>
  AppError.technical(503, 'Layanan export Excel sementara tidak tersedia.', 'WORKER_UNAVAILABLE');

const parseUnavailable = () =>
  AppError.technical(503, 'Layanan parsing Excel sementara tidak tersedia.', 'WORKER_UNAVAILABLE');

/** Base URL without trailing slash, or null when unset or not http(s). */
export function plantWorkerBaseUrl(env: WorkerEnv = process.env): string | null {
  const raw = env.PLANT_WORKER_URL?.trim();
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return url.toString().replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/** Kill-switch CAS_RUST_EXPORT=on|off (default on when unset or not explicitly disabled). */
export function casRustExportEnabled(env: WorkerEnv = process.env): boolean {
  const raw = env.CAS_RUST_EXPORT?.trim().toLowerCase();
  if (!raw) return true;
  return !['off', '0', 'false', 'no'].includes(raw);
}

/** Kill-switch CAS_RUST_DIRECT_EXPORT=on|off (default on). */
export function casRustDirectExportEnabled(env: WorkerEnv = process.env): boolean {
  const raw = env.CAS_RUST_DIRECT_EXPORT?.trim().toLowerCase();
  if (!raw) return true;
  return !['off', '0', 'false', 'no'].includes(raw);
}

/** Kill-switch CAS_RUST_ANALYTICS=on|off (default on). */
export function casRustAnalyticsEnabled(env: WorkerEnv = process.env): boolean {
  const raw = env.CAS_RUST_ANALYTICS?.trim().toLowerCase();
  if (!raw) return true;
  return !['off', '0', 'false', 'no'].includes(raw);
}

function workerConfig(env: WorkerEnv, unavailableFn: () => AppError) {
  const base = plantWorkerBaseUrl(env);
  const token = env.SERVICE_TOKEN;
  if (!base || !token) throw unavailableFn();
  return { base, token };
}

async function readErrorPayload(response: Response): Promise<{ error?: string; code?: string }> {
  try {
    return (await response.json()) as { error?: string; code?: string };
  } catch {
    return {};
  }
}

export async function exportXlsxViaWorker(
  payload: WorkerExportPayload,
  env: WorkerEnv = process.env,
): Promise<Buffer> {
  const { base, token } = workerConfig(env, exportUnavailable);
  let response: Response;
  try {
    response = await fetch(`${base}/internal/excel/compressed-air/export`, {
      method: 'POST',
      headers: {
        'x-plant-service-token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw exportUnavailable();
  }

  if (!response.ok) {
    const body = await readErrorPayload(response);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 413) {
      throw new AppError(413, body.error || 'Export melebihi batas ukuran.', body.code || 'PAYLOAD_TOO_LARGE');
    }
    if (response.status === 400) {
      throw new AppError(400, body.error || 'Permintaan export tidak valid.', body.code || 'BAD_REQUEST');
    }
    throw exportUnavailable();
  }

  return Buffer.from(await response.arrayBuffer());
}

export async function parseExcelViaWorker(
  bytes: Uint8Array,
  filename: string,
  env: WorkerEnv = process.env,
): Promise<ParsedExcelSheet> {
  const { base, token } = workerConfig(env, parseUnavailable);
  const contentType = filename.toLowerCase().endsWith('.xls')
    ? 'application/vnd.ms-excel'
    : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  let response: Response;
  try {
    response = await fetch(`${base}/internal/excel/parse`, {
      method: 'POST',
      headers: {
        'x-plant-service-token': token,
        'Content-Type': contentType,
      },
      body: Buffer.from(bytes),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw parseUnavailable();
  }

  if (!response.ok) {
    const body = await readErrorPayload(response);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 422 || response.status === 400) {
      throw new AppError(400, body.error || 'File Excel tidak valid atau rusak.', 'IMPORT_INVALID');
    }
    if (response.status === 413) {
      throw new AppError(413, body.error || 'File Excel melebihi batas baris atau ukuran.', 'IMPORT_INVALID');
    }
    throw parseUnavailable();
  }

  return (await response.json()) as ParsedExcelSheet;
}

function escapeCsvCell(value: string): string {
  if (/[",\r\n]/.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

/** Converts normalized Excel headers and rows into canonical RFC-4180 CSV for `readLegacyCsv`. */
export function parsedSheetToCsv(sheet: ParsedExcelSheet): string {
  const lines = [sheet.headers, ...sheet.rows].map((row) => row.map(escapeCsvCell).join(','));
  return lines.join('\r\n');
}

const analyticsUnavailable = () =>
  AppError.technical(503, 'Layanan analitik sementara tidak tersedia.', 'WORKER_UNAVAILABLE');

export async function exportDirectXlsxViaWorker(
  payload: DirectExportRequestPayload,
  env: WorkerEnv = process.env,
): Promise<{ body: Buffer; rows: number }> {
  const { base, token } = workerConfig(env, exportUnavailable);
  let response: Response;
  try {
    response = await fetch(`${base}/internal/compressed-air/export`, {
      method: 'POST',
      headers: {
        'x-plant-service-token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw exportUnavailable();
  }

  if (!response.ok) {
    const body = await readErrorPayload(response);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 413) {
      throw new AppError(413, body.error || 'Export melebihi batas baris.', body.code || 'PAYLOAD_TOO_LARGE');
    }
    if (response.status === 400) {
      throw new AppError(400, body.error || 'Permintaan export tidak valid.', body.code || 'BAD_REQUEST');
    }
    if (response.status === 404) {
      throw new AppError(404, body.error || 'Aset atau jenis export tidak ditemukan.');
    }
    throw exportUnavailable();
  }

  const rowsHeader = Number(response.headers.get('x-plant-export-rows') ?? '0');
  const rows = Number.isFinite(rowsHeader) && rowsHeader >= 0 ? Math.floor(rowsHeader) : 0;
  return { body: Buffer.from(await response.arrayBuffer()), rows };
}

export async function fetchTrendsViaWorker(
  payload: TrendsWorkerRequest,
  env: WorkerEnv = process.env,
): Promise<WorkerTrendResult> {
  const { base, token } = workerConfig(env, analyticsUnavailable);
  let response: Response;
  try {
    response = await fetch(`${base}/internal/compressed-air/trends`, {
      method: 'POST',
      headers: {
        'x-plant-service-token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw analyticsUnavailable();
  }

  if (!response.ok) {
    const body = await readErrorPayload(response);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 400) {
      throw new AppError(400, body.error || 'Parameter trend tidak valid.', body.code || 'BAD_REQUEST');
    }
    if (response.status === 404) {
      throw new AppError(404, body.error || 'Aset atau area tidak ditemukan.');
    }
    if (response.status === 413) {
      throw new AppError(413, body.error || 'Rentang tanggal terlalu lebar.', body.code || 'PAYLOAD_TOO_LARGE');
    }
    throw analyticsUnavailable();
  }

  return (await response.json()) as WorkerTrendResult;
}

export async function fetchPressureMarginsViaWorker(
  payload: PressureMarginsWorkerRequest,
  env: WorkerEnv = process.env,
): Promise<WorkerPressureMargins> {
  const { base, token } = workerConfig(env, analyticsUnavailable);
  let response: Response;
  try {
    response = await fetch(`${base}/internal/compressed-air/pressure-margins`, {
      method: 'POST',
      headers: {
        'x-plant-service-token': token,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      cache: 'no-store',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw analyticsUnavailable();
  }

  if (!response.ok) {
    const body = await readErrorPayload(response);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 400) {
      throw new AppError(400, body.error || 'Parameter margin tekanan tidak valid.', body.code || 'BAD_REQUEST');
    }
    if (response.status === 413) {
      throw new AppError(413, body.error || 'Rentang tanggal terlalu lebar.', body.code || 'PAYLOAD_TOO_LARGE');
    }
    throw analyticsUnavailable();
  }

  return (await response.json()) as WorkerPressureMargins;
}
