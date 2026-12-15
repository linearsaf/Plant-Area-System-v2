import { drawingsOutboxStats } from '@plant/drawings-core';
import { failure, verifyInternal } from '@plant/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    verifyInternal(request);
    return Response.json(await drawingsOutboxStats(), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    return failure(e);
  }
}
