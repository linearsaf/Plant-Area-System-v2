export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const base = (process.env.PLANT_WORKER_URL || process.env.AUTH_INTERNAL_URL || '').replace(/\/+$/, '');
    if (!base) throw Error();
    const r = await fetch(`${base}/health/ready`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(5000),
    });
    if (!r.ok) throw Error();
    return Response.json({ status: 'ready' });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503 });
  }
}
