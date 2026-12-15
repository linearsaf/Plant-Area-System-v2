import { AppError } from '@plant/contracts';
import { reindexConsumablesSearch } from '@plant/consumables-core';
import { defaultSearchSettings, searchSettingsSchema } from '@plant/search-core';
import { failure, readJson, verifyInternal } from '@plant/server';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  try {
    verifyInternal(request);
    const body = await readJson(request, 256_000);
    const rawTarget = body.target;
    const target =
      rawTarget === 'materials' || rawTarget === 'documents' || rawTarget === 'all' ? rawTarget : 'all';
    let config = defaultSearchSettings();
    if (body.config !== undefined) {
      const parsed = searchSettingsSchema.safeParse(body.config);
      if (!parsed.success) {
        throw new AppError(400, parsed.error.issues[0]?.message || 'Konfigurasi pencarian tidak valid.');
      }
      config = parsed.data;
    }
    const counts = await reindexConsumablesSearch({ target, config });
    return Response.json({ ok: true, counts }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return failure(e);
  }
}
