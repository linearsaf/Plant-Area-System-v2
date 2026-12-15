import { flushDrawingsSearchOutbox } from '@plant/drawings-core';
import { failure, verifyInternal } from '@plant/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyInternal(request);
    const flushed = await flushDrawingsSearchOutbox();
    return Response.json({ ok: true, flushed }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}
