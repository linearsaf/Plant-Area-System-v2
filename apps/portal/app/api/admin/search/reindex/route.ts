import { failure, readJson, verifyOrigin } from '@plant/server';
import {
  callInternalService,
  domainReindexPayloads,
  fetchStoredSettings,
  parseReindexTarget,
  requirePortalAdmin,
} from '../helpers';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyOrigin(request);
    const actor = await requirePortalAdmin(request);
    const body = await readJson(request, 16_000).catch(() => ({}) as Record<string, unknown>);
    const target = parseReindexTarget(body);
    const plan = domainReindexPayloads(target);
    const stored = await fetchStoredSettings();

    const jobs: Array<Promise<{ counts?: Record<string, number> }>> = [];
    if (plan.consumables) {
      jobs.push(
        callInternalService<{ counts?: Record<string, number> }>(
          'consumables',
          '/consumables/internal/search/reindex',
          {
            method: 'POST',
            body: { target: plan.consumables, config: stored.config },
            timeoutMs: 120_000,
          },
        ),
      );
    }
    if (plan.drawings) {
      jobs.push(
        callInternalService<{ counts?: Record<string, number> }>(
          'drawings',
          '/drawings/internal/search/reindex',
          {
            method: 'POST',
            body: { target: plan.drawings, config: stored.config },
            timeoutMs: 120_000,
          },
        ),
      );
    }

    const results = await Promise.all(jobs);
    const counts: Record<string, number> = {};
    for (const r of results) {
      if (r.counts) Object.assign(counts, r.counts);
    }

    await callInternalService('auth', '/auth/internal/search-settings', {
      method: 'POST',
      body: {
        action: 'audit-reindex',
        actor: {
          id: actor.id,
          name: actor.name,
          portalAdmin: actor.portalAdmin,
          mustChangePassword: actor.mustChangePassword,
        },
        target,
        counts,
      },
      timeoutMs: 5000,
    }).catch(() => {});

    return Response.json({ ok: true, target, counts }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}
