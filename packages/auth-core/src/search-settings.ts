import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { AppError, type Identity } from '@plant/contracts';
import { defaultSearchSettings, searchSettingsSchema, type SearchSettingsConfig } from '@plant/search-core';
import { getAuthDb } from './database';
import { audit, searchSettings } from './postgres-schema';

const ROW_ID = 'default';

export type StoredSearchSettings = {
  config: SearchSettingsConfig;
  version: number;
  updatedAt: string | null;
  updatedByName: string | null;
};

function requireSearchAdmin(actor: Pick<Identity, 'id' | 'name' | 'portalAdmin' | 'mustChangePassword'>) {
  if (!actor.portalAdmin || actor.mustChangePassword) {
    throw new AppError(403, 'Akses admin sistem diperlukan.');
  }
}

function decodeConfig(raw: string): SearchSettingsConfig {
  try {
    const parsed = searchSettingsSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data;
  } catch {}
  return defaultSearchSettings();
}

export async function getSearchSettings(): Promise<StoredSearchSettings> {
  const [row] = await getAuthDb().select().from(searchSettings).where(eq(searchSettings.id, ROW_ID));
  if (!row) {
    return {
      config: defaultSearchSettings(),
      version: 0,
      updatedAt: null,
      updatedByName: null,
    };
  }
  return {
    config: decodeConfig(row.config),
    version: row.version,
    updatedAt: row.updatedAt.toISOString(),
    updatedByName: row.updatedByName,
  };
}

export async function saveSearchSettings(
  actor: Pick<Identity, 'id' | 'name' | 'portalAdmin' | 'mustChangePassword'>,
  body: unknown,
): Promise<StoredSearchSettings> {
  requireSearchAdmin(actor);
  if (!body || typeof body !== 'object') {
    throw new AppError(400, 'Pengaturan pencarian tidak valid.');
  }
  const { expectedVersion, config: rawConfig } = body as {
    expectedVersion?: unknown;
    config?: unknown;
  };
  if (
    expectedVersion !== undefined &&
    (typeof expectedVersion !== 'number' || !Number.isInteger(expectedVersion) || expectedVersion < 0)
  ) {
    throw new AppError(400, 'Versi pengaturan tidak valid.');
  }
  const parsed = searchSettingsSchema.safeParse(rawConfig);
  if (!parsed.success) {
    throw new AppError(400, parsed.error.issues[0]?.message || 'Pengaturan pencarian tidak valid.');
  }

  const now = new Date();
  const serialized = JSON.stringify(parsed.data);

  return getAuthDb().transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(searchSettings)
      .where(eq(searchSettings.id, ROW_ID))
      .for('update');
    const currentVersion = existing?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
      throw new AppError(
        409,
        'Pengaturan pencarian sudah diubah admin lain. Muat ulang lalu coba lagi.',
        'VERSION_CONFLICT',
      );
    }

    const nextVersion = currentVersion + 1;
    if (!existing) {
      await tx.insert(searchSettings).values({
        id: ROW_ID,
        config: serialized,
        version: nextVersion,
        updatedById: actor.id,
        updatedByName: actor.name,
        updatedAt: now,
      });
    } else {
      await tx
        .update(searchSettings)
        .set({
          config: serialized,
          version: nextVersion,
          updatedById: actor.id,
          updatedByName: actor.name,
          updatedAt: now,
        })
        .where(eq(searchSettings.id, ROW_ID));
    }

    await tx.insert(audit).values({
      id: randomUUID(),
      actorId: actor.id,
      actorName: actor.name,
      action: 'search.settings_updated',
      targetId: ROW_ID,
      details: JSON.stringify({
        version: nextVersion,
        rankingPreset: parsed.data.rankingPreset,
        typoEnabled: parsed.data.typoTolerance.enabled,
        disableOnNumbers: parsed.data.typoTolerance.disableOnNumbers,
        materialSynonymGroups: parsed.data.synonyms.materials.length,
        drawingsSynonymGroups: parsed.data.synonyms.drawings.length,
      }),
      createdAt: now,
    });

    return {
      config: parsed.data,
      version: nextVersion,
      updatedAt: now.toISOString(),
      updatedByName: actor.name,
    };
  });
}

export async function resetSearchSettings(
  actor: Pick<Identity, 'id' | 'name' | 'portalAdmin' | 'mustChangePassword'>,
  expectedVersion?: number,
): Promise<StoredSearchSettings> {
  requireSearchAdmin(actor);
  const defaults = defaultSearchSettings();
  const now = new Date();
  const serialized = JSON.stringify(defaults);

  return getAuthDb().transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(searchSettings)
      .where(eq(searchSettings.id, ROW_ID))
      .for('update');
    const currentVersion = existing?.version ?? 0;
    if (expectedVersion !== undefined && expectedVersion !== currentVersion) {
      throw new AppError(
        409,
        'Pengaturan pencarian sudah diubah admin lain. Muat ulang lalu coba lagi.',
        'VERSION_CONFLICT',
      );
    }

    const nextVersion = currentVersion + 1;
    if (!existing) {
      await tx.insert(searchSettings).values({
        id: ROW_ID,
        config: serialized,
        version: nextVersion,
        updatedById: actor.id,
        updatedByName: actor.name,
        updatedAt: now,
      });
    } else {
      await tx
        .update(searchSettings)
        .set({
          config: serialized,
          version: nextVersion,
          updatedById: actor.id,
          updatedByName: actor.name,
          updatedAt: now,
        })
        .where(eq(searchSettings.id, ROW_ID));
    }

    await tx.insert(audit).values({
      id: randomUUID(),
      actorId: actor.id,
      actorName: actor.name,
      action: 'search.settings_reset',
      targetId: ROW_ID,
      details: JSON.stringify({ version: nextVersion }),
      createdAt: now,
    });

    return {
      config: defaults,
      version: nextVersion,
      updatedAt: now.toISOString(),
      updatedByName: actor.name,
    };
  });
}

export async function recordSearchReindexAudit(
  actor: Pick<Identity, 'id' | 'name' | 'portalAdmin' | 'mustChangePassword'>,
  details: { target: string; counts: Record<string, number> },
): Promise<void> {
  requireSearchAdmin(actor);
  await getAuthDb()
    .insert(audit)
    .values({
      id: randomUUID(),
      actorId: actor.id,
      actorName: actor.name,
      action: 'search.reindexed',
      targetId: details.target,
      details: JSON.stringify(details),
      createdAt: new Date(),
    });
}
