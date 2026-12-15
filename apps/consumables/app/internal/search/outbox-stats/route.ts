import { consumablesOutboxStats } from '@plant/consumables-core';
import { failure, verifyInternal } from '@plant/server';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
  try {
    verifyInternal(request);
    return Response.json(await consumablesOutboxStats(), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (e) {
    return failure(e);
  }
}
