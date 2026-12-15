import { applySettingsToIndexes, getSearchClient } from '@plant/search-core';
import { failure, readJson, verifyOrigin } from '@plant/server';
import { callInternalService, requirePortalAdmin, type StoredSettingsPayload } from '../../helpers';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyOrigin(request);
    const actor = await requirePortalAdmin(request);
    const body = await readJson(request, 16_000).catch(() => ({}) as Record<string, unknown>);

    const saved = await callInternalService<StoredSettingsPayload>('auth', '/auth/internal/search-settings', {
      method: 'POST',
      body: {
        action: 'reset',
        actor: {
          id: actor.id,
          name: actor.name,
          portalAdmin: actor.portalAdmin,
          mustChangePassword: actor.mustChangePassword,
        },
        expectedVersion: body.expectedVersion,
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
