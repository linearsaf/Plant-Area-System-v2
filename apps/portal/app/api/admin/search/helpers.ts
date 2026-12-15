import { AppError, type Identity } from '@plant/contracts';
import {
  ALL_SEARCH_INDEXES,
  SEARCH_INDEXES,
  type SearchIndexName,
  type SearchSettingsConfig,
  defaultSearchSettings,
} from '@plant/search-core';
import { apiIdentity } from '@plant/server';

export function assertPortalAdmin(actor: Identity): Identity {
  if (!actor.portalAdmin || actor.mustChangePassword) {
    throw new AppError(403, 'Akses admin sistem diperlukan.');
  }
  return actor;
}

export async function requirePortalAdmin(request: Request): Promise<Identity> {
  return assertPortalAdmin(await apiIdentity(request));
}

export type ReindexTarget = 'all' | SearchIndexName;

export function parseReindexTarget(body: Record<string, unknown>): ReindexTarget {
  const target = body.target;
  if (target === undefined || target === 'all') return 'all';
  if (typeof target === 'string' && (ALL_SEARCH_INDEXES as readonly string[]).includes(target)) {
    return target as SearchIndexName;
  }
  throw new AppError(400, 'Target reindex tidak valid.');
}

function internalBase(envKey: string, fallback: string) {
  return (process.env[envKey]?.trim() || fallback).replace(/\/+$/, '');
}

function serviceToken(): string {
  const token = process.env.SERVICE_TOKEN;
  if (!token) throw AppError.technical(503, 'Konfigurasi layanan internal belum tersedia.');
  return token;
}

export async function callInternalService<T>(
  service: 'auth' | 'consumables' | 'drawings',
  path: string,
  options: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const base =
    service === 'auth'
      ? internalBase('AUTH_INTERNAL_URL', 'http://localhost:3001')
      : service === 'consumables'
        ? internalBase('CONSUMABLES_INTERNAL_URL', 'http://localhost:3003')
        : internalBase('DRAWINGS_INTERNAL_URL', 'http://localhost:3004');
  const url = `${base}${path}`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method ?? 'GET',
      headers: {
        'x-plant-service-token': serviceToken(),
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(options.timeoutMs ?? 15_000),
    });
  } catch {
    throw new AppError(503, `Layanan ${service} sementara tidak tersedia.`);
  }
  const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new AppError(
      response.status >= 400 && response.status < 600 ? response.status : 503,
      typeof payload.error === 'string' && payload.error
        ? payload.error
        : `Permintaan ke layanan ${service} gagal.`,
      typeof payload.code === 'string' ? payload.code : undefined,
    );
  }
  return payload as T;
}

export type StoredSettingsPayload = {
  config: SearchSettingsConfig;
  version: number;
  updatedAt: string | null;
  updatedByName: string | null;
};

export async function fetchStoredSettings(): Promise<StoredSettingsPayload> {
  try {
    return await callInternalService<StoredSettingsPayload>('auth', '/auth/internal/search-settings', {
      timeoutMs: 5000,
    });
  } catch {
    return {
      config: defaultSearchSettings(),
      version: 0,
      updatedAt: null,
      updatedByName: null,
    };
  }
}

export function domainReindexPayloads(target: ReindexTarget): {
  consumables: 'all' | 'materials' | 'documents' | null;
  drawings: 'all' | 'drawings' | 'requests' | null;
} {
  if (target === 'all') return { consumables: 'all', drawings: 'all' };
  if (target === SEARCH_INDEXES.materials) return { consumables: 'materials', drawings: null };
  if (target === SEARCH_INDEXES.stockDocuments) return { consumables: 'documents', drawings: null };
  if (target === SEARCH_INDEXES.drawings) return { consumables: null, drawings: 'drawings' };
  return { consumables: null, drawings: 'requests' };
}
