// Internal HTTP client for services/plant-worker R22 document PDF generation.
import {
  AppError,
  costCenterLabel,
  formatQuantity,
  type DocumentResult,
  type Identity,
} from '@plant/contracts';
import { documentDetail } from './documents';

export type ConsumablesPdfEnv = Record<string, string | undefined>;

export type ConsumablesPdfLinePayload = {
  lineNo: number;
  mmid: string;
  primaryName: string;
  description: string;
  quantityDisplay: string;
  unit: string;
  sapQuantityDisplay?: string;
  sapUnit?: string;
  packSizeDisplay?: string;
};

export type ConsumablesPdfPayload = {
  document: {
    number: string;
    type: 'consume' | 'return' | 'picklist';
    createdAt: string;
    hecOrLocation: string;
    wo: string;
    note: string;
    requesterName: string;
    requesterNik: string;
    actorName: string;
    channel: 'self' | 'cashier';
    sourceRef: string;
    reservationNo: string;
    equipmentNo: string;
    costCenterLabel: string;
    functionalLocation: string;
    requiredDate: string;
  };
  lines: ConsumablesPdfLinePayload[];
};

const REQUEST_TIMEOUT_MS = 25_000;
const STRIPPED_LOCATION_KEYS = new Set([
  'locationId',
  'locationName',
  'locationIds',
  'locationActive',
]);

const pdfDisabled = () =>
  new AppError(503, 'Unduh PDF sementara dinonaktifkan. Gunakan tombol Cetak bukti.', 'PDF_DISABLED');

const pdfUnavailable = () =>
  AppError.technical(503, 'Layanan pembuatan PDF sementara tidak tersedia.', 'WORKER_UNAVAILABLE');

/** Base URL without trailing slash, or null when unset or not http(s). */
export function consumablesWorkerBaseUrl(env: ConsumablesPdfEnv = process.env): string | null {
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

/** Kill-switch CONSUMABLES_RUST_PDF=on|off (default on unless explicitly disabled). */
export function consumablesRustPdfEnabled(env: ConsumablesPdfEnv = process.env): boolean {
  const raw = env.CONSUMABLES_RUST_PDF?.trim().toLowerCase();
  if (!raw) return true;
  return !['off', '0', 'false', 'no'].includes(raw);
}

/** Strips legacy R22 location fields before returning JSON or calling internal workers. */
export function sanitizeConsumablesRecord<T>(value: T): T {
  return JSON.parse(
    JSON.stringify(value, (key, v) => (STRIPPED_LOCATION_KEYS.has(key) ? undefined : v)),
  ) as T;
}

export function safePdfFilename(docNumber: string): string {
  const stem = docNumber
    .trim()
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^[.-]+/, '')
    .slice(0, 64);
  return `${stem || 'r22-document'}.pdf`;
}

export function buildConsumablesPdfPayload(result: DocumentResult): ConsumablesPdfPayload {
  const clean = sanitizeConsumablesRecord(result);
  const { document: d, lines } = clean;
  return {
    document: {
      number: d.number,
      type: d.type,
      createdAt: d.createdAt,
      hecOrLocation: d.hec || d.functionalLocation || '',
      wo: d.wo || '',
      note: d.note || '',
      requesterName: d.requesterName,
      requesterNik: d.requesterNik || '',
      actorName: d.actorName,
      channel: d.channel,
      sourceRef: d.sourceRef || '',
      reservationNo: d.reservationNo || '',
      equipmentNo: d.equipmentNo || '',
      costCenterLabel: costCenterLabel(d.costCenter) || '',
      functionalLocation: d.functionalLocation || '',
      requiredDate: d.requiredDate || '',
    },
    lines: lines.map((l) => {
      const hasSap = Boolean(l.sapQuantity && l.sapUnit);
      return {
        lineNo: l.lineNo,
        mmid: l.mmid,
        primaryName: l.commonName || l.description,
        description: l.description,
        quantityDisplay: formatQuantity(l.quantity.replace('-', '')),
        unit: l.unit,
        ...(hasSap
          ? {
              sapQuantityDisplay: formatQuantity(l.sapQuantity!),
              sapUnit: l.sapUnit!,
              ...(l.packSize ? { packSizeDisplay: formatQuantity(l.packSize) } : {}),
            }
          : {}),
      };
    }),
  };
}

async function readErrorPayload(response: Response): Promise<{ error?: string; code?: string }> {
  try {
    return (await response.json()) as { error?: string; code?: string };
  } catch {
    return {};
  }
}

export async function requestConsumablesDocumentPdf(
  result: DocumentResult,
  env: ConsumablesPdfEnv = process.env,
): Promise<{ body: Buffer; filename: string }> {
  if (!consumablesRustPdfEnabled(env)) throw pdfDisabled();
  const base = consumablesWorkerBaseUrl(env);
  const token = env.SERVICE_TOKEN;
  if (!base || !token) throw pdfUnavailable();

  const payload = buildConsumablesPdfPayload(result);
  let response: Response;
  try {
    response = await fetch(`${base}/internal/pdf/consumables/document`, {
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
    throw pdfUnavailable();
  }

  if (!response.ok) {
    const errBody = await readErrorPayload(response);
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 413) {
      throw new AppError(413, errBody.error || 'Dokumen terlalu besar.', errBody.code || 'PAYLOAD_TOO_LARGE');
    }
    if (response.status === 400) {
      throw new AppError(400, errBody.error || 'Data dokumen tidak valid.', errBody.code || 'BAD_REQUEST');
    }
    throw pdfUnavailable();
  }

  const body = Buffer.from(await response.arrayBuffer());
  if (!body.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
    throw pdfUnavailable();
  }

  const headerName = /filename="([^"]+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1];
  return {
    body,
    filename: safePdfFilename((headerName || payload.document.number).replace(/\.pdf$/i, '')),
  };
}

/** Validates document scope/RBAC via `documentDetail` then renders its official PDF via `plant-worker`. */
export async function consumablesDocumentPdf(
  actor: Identity,
  id: string,
  env: ConsumablesPdfEnv = process.env,
): Promise<{ body: Buffer; filename: string }> {
  const detail = await documentDetail(actor, id);
  return requestConsumablesDocumentPdf(detail, env);
}
