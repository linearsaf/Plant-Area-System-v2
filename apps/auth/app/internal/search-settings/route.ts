import {
  getSearchSettings,
  recordSearchReindexAudit,
  resetSearchSettings,
  saveSearchSettings,
} from '@plant/auth-core';
import { AppError, type Identity } from '@plant/contracts';
import { failure, readJson, verifyInternal } from '@plant/server';

export const dynamic = 'force-dynamic';

function parseActor(raw: unknown): Pick<Identity, 'id' | 'name' | 'portalAdmin' | 'mustChangePassword'> {
  if (!raw || typeof raw !== 'object') throw new AppError(400, 'Identitas actor diperlukan.');
  const a = raw as Record<string, unknown>;
  if (typeof a.id !== 'string' || typeof a.name !== 'string') {
    throw new AppError(400, 'Identitas actor tidak valid.');
  }
  return {
    id: a.id,
    name: a.name,
    portalAdmin: Boolean(a.portalAdmin),
    mustChangePassword: Boolean(a.mustChangePassword),
  };
}

export async function GET(request: Request) {
  try {
    verifyInternal(request);
    return Response.json(await getSearchSettings(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}

export async function PUT(request: Request) {
  try {
    verifyInternal(request);
    const body = await readJson(request, 256_000);
    const actor = parseActor(body.actor);
    const result = await saveSearchSettings(actor, {
      expectedVersion: body.expectedVersion,
      config: body.config,
    });
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}

export async function POST(request: Request) {
  try {
    verifyInternal(request);
    const body = await readJson(request, 64_000);
    const actor = parseActor(body.actor);
    if (body.action === 'reset') {
      const expectedVersion = typeof body.expectedVersion === 'number' ? body.expectedVersion : undefined;
      return Response.json(await resetSearchSettings(actor, expectedVersion), {
        headers: { 'Cache-Control': 'no-store' },
      });
    }
    if (body.action === 'audit-reindex') {
      const target = typeof body.target === 'string' ? body.target : 'all';
      const counts =
        body.counts && typeof body.counts === 'object' ? (body.counts as Record<string, number>) : {};
      await recordSearchReindexAudit(actor, { target, counts });
      return Response.json({ ok: true }, { headers: { 'Cache-Control': 'no-store' } });
    }
    throw new AppError(400, 'Aksi tidak dikenal.');
  } catch (e) {
    return failure(e);
  }
}
