import { AppError } from '@plant/contracts';
import { applySettingsToIndexes, getSearchClient, searchSettingsSchema } from '@plant/search-core';
import { failure, readJson, verifyOrigin } from '@plant/server';
import {
  callInternalService,
  fetchStoredSettings,
  requirePortalAdmin,
  type StoredSettingsPayload,
} from '../helpers';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    await requirePortalAdmin(request);
    return Response.json(await fetchStoredSettings(), { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}

export async function PUT(request: Request) {
  try {
    verifyOrigin(request);
    const actor = await requirePortalAdmin(request);
    const body = await readJson(request, 256_000);
    const parsed = searchSettingsSchema.safeParse(body.config);
    if (!parsed.success) {
      throw new AppError(400, parsed.error.issues[0]?.message || 'Konfigurasi pencarian tidak valid.');
    }

    const saved = await callInternalService<StoredSettingsPayload>('auth', '/auth/internal/search-settings', {
      method: 'PUT',
      body: {
        actor: {
          id: actor.id,
          name: actor.name,
          portalAdmin: actor.portalAdmin,
          mustChangePassword: actor.mustChangePassword,
        },
        expectedVersion: body.expectedVersion,
        config: parsed.data,
      },
      timeoutMs: 8000,
    });

    let syncStatus: 'applied' | 'saved_only' = 'saved_only';
    const client = getSearchClient('sync');
    if (client) {
      try {
        await applySettingsToIndexes(client, saved.config);
        syncStatus = 'applied';
      } catch {
        syncStatus = 'saved_only';
      }
    }

    return Response.json({ ...saved, syncStatus }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}
