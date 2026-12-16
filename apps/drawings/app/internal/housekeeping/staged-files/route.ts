import { cleanupStagedFiles } from '@plant/drawings-core';
import { failure, verifyInternal } from '@plant/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyInternal(request);
    let limit = 50;
    const contentLength = request.headers.get('content-length');
    if (contentLength !== '0') {
      const parsed = (await request.json().catch(() => null)) as { limit?: unknown } | null;
      if (parsed && typeof parsed.limit === 'number' && Number.isInteger(parsed.limit)) {
        limit = Math.min(Math.max(parsed.limit, 1), 200);
      }
    }
    const removed = await cleanupStagedFiles(Date.now(), limit);
    return Response.json({ ok: true, removed }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}
