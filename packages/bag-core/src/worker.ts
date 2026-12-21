// Internal HTTP client for services/plant-worker (Bag Filter read-heavy snapshots & dashboard).
import {
  AppError,
  type Equipment,
  type EquipmentCode,
  type PortalSummary,
  type Position,
} from '@plant/contracts';

export type BagWorkerEnv = Record<string, string | undefined>;

export type BagSnapshotPosition = Position & {
  id: string;
  batchId: string;
  installedAt: string;
  brand: string | null;
};

export type BagSnapshotResult = {
  equipment: Equipment;
  positions: BagSnapshotPosition[];
  recorded: number;
  total: number;
  serverTime: string;
  updatedAt: string | null;
  yearlyReplacements: {
    year: number;
    total: number;
    previousYear: number;
    previousTotal: number;
  };
};

export type BagActivityItem = {
  id: string;
  equipmentCode: EquipmentCode;
  wo: string;
  reason: string;
  brand: string | null;
  positionCount: number;
  actorName: string;
  installedAt: string;
  createdAt: string;
};

export type BagDashboardResult = {
  serverTime: string;
  year: number;
  currentYear: number;
  total: number;
  installed: number;
  neverInstalled: number;
  older900: number;
  older1260: number;
  distribution: number[];
  perEquipment: {
    code: EquipmentCode;
    total: number;
    installed: number;
    older900: number;
    older1260: number;
    distribution: number[];
  }[];
  compartments: {
    equipmentCode: EquipmentCode;
    side: Position['side'];
    compartment: number;
    installed: number;
    older1260: number;
    warning: number;
    oldestInstalledAt: string;
    label: string;
  }[];
  woCompliance: { bags: number; bagsWithWo: number; batches: number; batchesWithoutWo: number };
  priority: {
    level: 'critical' | 'warning' | 'healthy';
    code: EquipmentCode | null;
    count: number;
    installed: number;
  };
  series: { quarter: number; label: string; total: number; brands: Record<string, number> }[];
  periodTotal: number;
  previousTotal: number;
  recent: BagActivityItem[];
};

const REQUEST_TIMEOUT_MS = 30_000;

const analyticsUnavailable = () =>
  AppError.technical(503, 'Layanan analitik Bag Filter sementara tidak tersedia.', 'WORKER_UNAVAILABLE');

/** Base URL without trailing slash, or null when unset or not http(s). */
export function plantWorkerBaseUrl(env: BagWorkerEnv = process.env): string | null {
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

/** Kill-switch BAG_RUST_ANALYTICS=on|off (default on when unset or not explicitly disabled). */
export function bagRustAnalyticsEnabled(env: BagWorkerEnv = process.env): boolean {
  const raw = env.BAG_RUST_ANALYTICS?.trim().toLowerCase();
  if (!raw) return true;
  return !['off', '0', 'false', 'no'].includes(raw);
}

async function postWorkerJson<T>(path: string, payload: unknown, env: BagWorkerEnv): Promise<T> {
  const base = plantWorkerBaseUrl(env);
  const token = env.SERVICE_TOKEN;
  if (!base || !token) throw analyticsUnavailable();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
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
    const body = (await response.json().catch(() => ({}))) as { error?: string; code?: string };
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 400) {
      throw new AppError(400, body.error || 'Permintaan Bag Filter tidak valid.', body.code || 'BAD_REQUEST');
    }
    if (response.status === 404) {
      throw new AppError(404, body.error || 'Equipment tidak ditemukan.');
    }
    throw analyticsUnavailable();
  }

  return (await response.json()) as T;
}

export function fetchBagSnapshotViaWorker(
  payload: { code: string; nowMs?: number },
  env: BagWorkerEnv = process.env,
): Promise<BagSnapshotResult> {
  return postWorkerJson<BagSnapshotResult>('/internal/bag-filter/snapshot', payload, env);
}

export function fetchBagDashboardViaWorker(
  payload: { codes: EquipmentCode[]; year: number; nowMs?: number },
  env: BagWorkerEnv = process.env,
): Promise<BagDashboardResult> {
  return postWorkerJson<BagDashboardResult>('/internal/bag-filter/dashboard', payload, env);
}

export function fetchBagPortalSummaryViaWorker(
  payload: { codes: EquipmentCode[]; readOnly: boolean; nowMs?: number; briefing?: boolean },
  env: BagWorkerEnv = process.env,
): Promise<PortalSummary> {
  return postWorkerJson<PortalSummary>('/internal/bag-filter/portal-summary', payload, env);
}
