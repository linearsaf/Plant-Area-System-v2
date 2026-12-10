import { getAuthDb, getAuth } from '@plant/auth-core';
import { sql } from 'drizzle-orm';
export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    getAuth();
    await getAuthDb().execute(sql`SELECT id FROM applications LIMIT 1`);
    return Response.json({ status: 'ready' });
  } catch {
    return Response.json({ status: 'unavailable' }, { status: 503 });
  }
}
