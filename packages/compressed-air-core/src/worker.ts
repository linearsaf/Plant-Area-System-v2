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
