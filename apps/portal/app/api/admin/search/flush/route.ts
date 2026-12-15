import { failure, verifyOrigin } from '@plant/server';
import { callInternalService, requirePortalAdmin } from '../helpers';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyOrigin(request);
    await requirePortalAdmin(request);
    const [consumables, drawings] = await Promise.all([
      callInternalService<{ flushed: number }>('consumables', '/consumables/internal/search/flush', {
        method: 'POST',
        timeoutMs: 30_000,
      }),
      callInternalService<{ flushed: number }>('drawings', '/drawings/internal/search/flush', {
        method: 'POST',
        timeoutMs: 30_000,
      }),
    ]);
    return Response.json(
      { ok: true, flushed: { consumables: consumables.flushed, drawings: drawings.flushed } },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  } catch (e) {
    return failure(e);
  }
}
