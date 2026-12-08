import { compressedAirDatabaseReady } from '@plant/compressed-air-core';
export const dynamic = 'force-dynamic';
// Database (migrasi + seed master) dan Auth.
export async function GET() {
  try {
    await compressedAirDatabaseReady();
    const r = await fetch(`${process.env.AUTH_INTERNAL_URL}/auth/health/ready`, {
      signal: AbortSignal.timeout(3000),
      cache: 'no-store',
    });
    if (!r.ok) throw Error();
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
