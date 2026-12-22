import { R22_ROOM_ID } from './room';
import { createHash, randomUUID } from 'node:crypto';
import { eq, and, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  canConsume,
  decimalUnits,
  decimalString,
  allowsDecimals,
  formatNextLocalMmid,
  normalizeAliases,
  R22_LOCAL_MMID_PREFIX,
  validateCountQuantity,
  stockDocumentLabels,
  movementTypes,
  wibWeekStarts,
  type Identity,
  type PortalSummary,
  type PortalTrend,
  type StockAction,
  type Material,
  type InventoryItem,
  type Movement,
  type StockDashboard,
} from '@plant/contracts';
import { getConsumablesDb } from './database';
import { dateConditions, listDocuments } from './documents';
import { materials, locations, inventory, movements, idempotency, audit } from './postgres-schema';
export { getConsumablesDb, getConsumablesPool, closeConsumablesDb } from './database';
export * as consumablesSchema from './postgres-schema';
export * from './yolo';
import {
  enqueueConsumablesSearch,
  pageByRankedIds,
  scheduleConsumablesSearchFlush,
  searchMaterialIdsViaMeili,
} from './search';
export {
  enqueueConsumablesSearch,
  flushConsumablesSearchOutbox,
  scheduleConsumablesSearchFlush,
  consumablesOutboxStats,
  reindexConsumablesSearch,
} from './search';
export {
  createDocument,
  documentDetail,
  listDocuments,
  searchMaterials,
  hecSuggestions,
  DocumentConflict,
} from './documents';
export {
  consumablesWorkerBaseUrl,
  consumablesRustPdfEnabled,
  sanitizeConsumablesRecord,
  safePdfFilename,
  buildConsumablesPdfPayload,
  requestConsumablesDocumentPdf,
  consumablesDocumentPdf,
  type ConsumablesPdfEnv,
  type ConsumablesPdfPayload,
  type ConsumablesPdfLinePayload,
} from './pdf';
import {
  rows,
  requireStock,
  scope,
  entry,
  failValidation,
  parse,
  amount,
  positive,
  recordId,
  code,
  retryableStockError,
  search,
  materialSearch,
  page,
  matCols,
  invCols,
  joinInv,
  moveCols,
  normalize,
  db,
  stockLedgerDifferences,
} from './support';
export { requireStock, stockLedgerDifferences } from './support';
const materialInput = z
  .object({
    mmid: z.string().trim().min(1).max(80),
    description: z.string().trim().min(1).max(160),
    commonName: z.string().trim().max(160).default(''),
    unit: z.string().trim().min(1).max(30),
    sapUnit: z.string().trim().min(1).max(30).optional(),
    aliases: z.string().max(500).transform(normalizeAliases).optional(),
    decimalAllowed: z.boolean().optional(),
    category: z.string().trim().max(100).default(''),
    mrpType: z.string().trim().max(30).default(''),
    critical: z.boolean().default(false),
    packSize: positive.nullable().default(null),
    active: z.boolean().default(true),
    version: z.number().int().positive().optional(),
  })
  .strict();
const inventoryInput = z
  .object({
    materialId: recordId,
    rack: z.string().trim().max(100).default(''),
    active: z.boolean().default(true),
    version: z.number().int().positive().optional(),
  })
  .strict();
export async function saveMaterial(actor: Identity, body: unknown, id?: string) {
  requireStock(actor, id ? 'manage' : 'receive');
  const parsed = parse(materialInput, body);
  const input = {
    ...parsed,
    sapUnit: parsed.sapUnit ?? parsed.unit,
    aliases: parsed.aliases ?? '',
    decimalAllowed: parsed.decimalAllowed ?? allowsDecimals(parsed.unit),
    conversionReviewed: true,
  };
  const now = new Date();
  try {
    return await db().transaction(async (tx) => {
      if (!id) {
        if (!input.active) throw new AppError(400, 'Material baru harus aktif.');
        if (input.sapUnit.toUpperCase() !== input.unit.toUpperCase() && !input.packSize)
          throw new AppError(400, 'Faktor konversi SAP wajib diisi jika Satuan SAP berbeda dari Satuan R22.');
        id = randomUUID();
        await tx.insert(materials).values({ ...input, id, version: 1, createdAt: now, updatedAt: now });
      } else {
        const [old] = await tx.select().from(materials).where(eq(materials.id, id)).for('update');
        if (!old) throw new AppError(404, 'Material tidak ditemukan.');
        if (input.version !== old.version)
          throw new AppError(409, 'Master berubah. Muat ulang sebelum menyimpan.');
        if (input.mmid !== old.mmid) throw new AppError(400, 'SAP/MMID tidak dapat diubah.');
        if (input.unit !== old.unit) {
          const [used] = await tx
            .select({ id: movements.id })
            .from(movements)
            .where(eq(movements.materialId, id))
            .limit(1);
          if (used) throw new AppError(409, 'Satuan dikunci setelah transaksi pertama.');
        }
        if (!input.active) {
          const [stock] = await tx
            .select({ id: inventory.id })
            .from(inventory)
            .where(and(eq(inventory.materialId, id), sql`${inventory.quantity}>0`))
            .limit(1);
          if (stock) throw new AppError(409, 'Material masih memiliki saldo.');
        }
        const effectiveSapUnit = parsed.sapUnit ?? old.sapUnit;
        if (effectiveSapUnit.toUpperCase() !== input.unit.toUpperCase() && !input.packSize)
          throw new AppError(400, 'Faktor konversi SAP wajib diisi jika Satuan SAP berbeda dari Satuan R22.');
        await tx
          .update(materials)
          .set({
            ...input,
            sapUnit: effectiveSapUnit,
            aliases: parsed.aliases ?? old.aliases,
            decimalAllowed: parsed.decimalAllowed ?? old.decimalAllowed,
            conversionReviewed: parsed.sapUnit === undefined ? old.conversionReviewed : true,
            version: old.version + 1,
            updatedAt: now,
          })
          .where(eq(materials.id, id));
      }
      await tx.insert(audit).values(entry(actor, 'material.saved', id, { ...input }));
      await enqueueConsumablesSearch(tx, [{ entityType: 'material', entityId: id, op: 'upsert' }]);
      return { id };
    });
  } catch (e) {
    if (code(e) === '23505') throw new AppError(409, 'SAP/MMID sudah terdaftar.');
    throw e;
  } finally {
    scheduleConsumablesSearchFlush();
  }
}
export async function saveInventory(actor: Identity, body: unknown, id?: string) {
  requireStock(actor, 'manage');
  const input = { ...parse(inventoryInput, body), locationId: R22_ROOM_ID };
  try {
    return await db().transaction(async (tx) => {
      const [l] = await tx.select().from(locations).where(eq(locations.id, input.locationId)).for('update');
      const [m] = await tx.select().from(materials).where(eq(materials.id, input.materialId)).for('update');
      if (!m || !l) throw new AppError(404, 'Material atau konfigurasi R22 tidak ditemukan.');
      if (!m.active || !l.active) throw new AppError(409, 'Material atau konfigurasi R22 tidak aktif.');
      if (!id) {
        if (!input.active) throw new AppError(400, 'Daftar stok baru harus aktif.');
        id = randomUUID();
        await tx.insert(inventory).values({ ...input, id, version: 1 });
      } else {
        const [old] = await tx.select().from(inventory).where(eq(inventory.id, id)).for('update');
        if (!old) throw new AppError(404, 'Daftar stok tidak ditemukan.');
        if (old.materialId !== input.materialId || old.locationId !== input.locationId)
          throw new AppError(400, 'Identitas daftar stok tidak dapat diubah.');
        if (input.version !== old.version) throw new AppError(409, 'Stok berubah. Muat ulang.');
        if (!input.active && decimalUnits(old.quantity) > 0n)
          throw new AppError(409, 'Material masih memiliki saldo.');
        await tx
          .update(inventory)
          .set({ rack: input.rack, active: input.active, version: old.version + 1 })
          .where(eq(inventory.id, id));
      }
      await tx.insert(audit).values(entry(actor, 'inventory.saved', id, input));
      await enqueueConsumablesSearch(tx, [
        { entityType: 'material', entityId: input.materialId, op: 'upsert' },
      ]);
      return { id };
    });
  } catch (e) {
    if (code(e) === '23505') throw new AppError(409, 'Material sudah terdaftar dalam stok R22.');
    throw e;
  } finally {
    scheduleConsumablesSearchFlush();
  }
}
const common = { materialId: recordId };
const schemas = {
  opening: z
    .object({
      ...common,
      quantity: amount,
      reason: z.string().trim().min(1).max(500),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  adjustment: z
    .object({
      ...common,
      quantity: amount,
      reason: z.string().trim().min(1).max(500),
      expectedVersion: z.number().int().positive(),
    })
    .strict(),
  issue: z
    .object({
      ...common,
      quantity: positive,
      job: z.string().trim().min(1).max(500),
      wo: z.string().trim().max(100).default(''),
      reference: z.string().trim().max(200).default(''),
    })
    .strict(),
  receipt: z.discriminatedUnion('mode', [
    z
      .object({
        ...common,
        mode: z.literal('base'),
        quantity: positive,
        reference: z.string().trim().min(1).max(200),
      })
      .strict(),
    z
      .object({
        ...common,
        mode: z.literal('pack'),
        packs: z.number().int().min(1).max(100000),
        materialVersion: z.number().int().positive(),
        reference: z.string().trim().min(1).max(200),
      })
      .strict(),
  ]),
};
type MoveKind = keyof typeof schemas;
export async function postMovement(actor: Identity, kind: MoveKind, body: unknown, key: string | null) {
  if (!Object.hasOwn(schemas, kind)) throw new AppError(400, 'Jenis transaksi tidak valid.');
  const input = {
    ...parse(schemas[kind] as z.ZodType<Record<string, unknown>>, body),
    locationId: R22_ROOM_ID,
  } as Record<string, unknown> & { materialId: string; locationId: string };
  requireStock(actor, kind === 'issue' ? 'issue' : kind === 'receipt' ? 'receive' : 'manage');
  if (!key || !/^[A-Za-z0-9._:-]{8,128}$/.test(key))
    throw AppError.technical(400, 'Idempotency-Key wajib, 8–128 karakter.');
  const canonical = JSON.stringify(
    Object.fromEntries(Object.entries({ kind, ...input }).sort(([a], [b]) => a.localeCompare(b))),
  );
  const hash = createHash('sha256').update(canonical).digest('hex');
  async function replay() {
    const [old] = await db()
      .select()
      .from(idempotency)
      .where(and(eq(idempotency.actorId, actor.id), eq(idempotency.key, key!)));
    if (!old) return null;
    if (old.hash !== hash) throw new AppError(409, 'Key sudah digunakan untuk payload berbeda.');
    if (!old.movementId) throw new AppError(409, 'Key digunakan untuk dokumen.');
    const [move] = await db().select().from(movements).where(eq(movements.id, old.movementId));
    return { movement: move, replayed: true };
  }
  const old = await replay();
  if (old) return old;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await db().transaction(async (tx) => {
        const [l] = await tx.select().from(locations).where(eq(locations.id, input.locationId)).for('update');
        const [m] = await tx.select().from(materials).where(eq(materials.id, input.materialId)).for('update');
        const [i] = await tx
          .select()
          .from(inventory)
          .where(and(eq(inventory.materialId, input.materialId), eq(inventory.locationId, input.locationId)))
          .for('update');
        // Recheck after acquiring locks: another identical request may have committed while waiting.
        const [previous] = await tx
          .select()
          .from(idempotency)
          .where(and(eq(idempotency.actorId, actor.id), eq(idempotency.key, key!)))
          .for('update');
        if (previous) {
          if (previous.hash !== hash) throw new AppError(409, 'Key sudah digunakan untuk payload berbeda.');
          if (!previous.movementId) throw new AppError(409, 'Key digunakan untuk dokumen.');
          const [movement] = await tx.select().from(movements).where(eq(movements.id, previous.movementId));
          return { movement, replayed: true };
        }
        if (!m || !l || !i) throw new AppError(404, 'Material belum terdaftar dalam stok R22.');
        if (!m.active || !l.active || !i.active)
          throw new AppError(409, 'Material atau konfigurasi stok tidak aktif.');
        if (kind !== 'opening' && !i.initialized)
          throw new AppError(409, 'Konfirmasikan saldo awal terlebih dahulu.');
        if (kind === 'opening' && i.initialized) throw new AppError(409, 'Saldo awal sudah dicatat.');
        if ((kind === 'opening' || kind === 'adjustment') && input.expectedVersion !== i.version)
          throw new AppError(409, 'Saldo berubah. Muat ulang sebelum menghitung selisih.');
        const before = decimalUnits(i.quantity);
        let delta = 0n;
        let packs: number | null = null;
        if (kind === 'opening' || kind === 'adjustment') {
          let target: string;
          try {
            target = validateCountQuantity(String(input.quantity), m.decimalAllowed);
          } catch (e) {
            return failValidation(e);
          }
          delta = decimalUnits(target) - before;
        } else if (kind === 'issue') delta = -decimalUnits(input.quantity);
        else if (input.mode === 'pack') {
          if (!m.packSize || input.materialVersion !== m.version)
            throw new AppError(409, 'Konfigurasi kemasan berubah/belum diatur. Muat ulang.');
          packs = input.packs as number;
          delta = decimalUnits(m.packSize) * BigInt(packs);
        } else delta = decimalUnits(input.quantity);
        const after = before + delta;
        if (after < 0n) throw new AppError(409, 'Stok tidak mencukupi.');
        if (kind === 'adjustment' && delta === 0n) throw new AppError(400, 'Jumlah fisik sama dengan saldo.');
        let quantity: string, balanceAfter: string;
        try {
          quantity = decimalString(delta);
          balanceAfter = decimalString(after);
        } catch (e) {
          return failValidation(e);
        }
        const movement = {
          id: randomUUID(),
          inventoryId: i.id,
          materialId: m.id,
          locationId: l.id,
          mmid: m.mmid,
          description: m.description,
          unit: m.unit,
          locationName: l.name,
          type: kind,
          quantity,
          balanceAfter,
          packs,
          packSize: packs === null ? null : m.packSize,
          reference: String(input.reference || ''),
          wo: String(input.wo || ''),
          job: String(input.job || ''),
          reason: String(input.reason || ''),
          actorId: actor.id,
          actorName: actor.name,
          createdAt: new Date(),
        };
        await tx
          .update(inventory)
          .set({ quantity: balanceAfter, initialized: true, version: i.version + 1 })
          .where(eq(inventory.id, i.id));
        await tx.insert(movements).values(movement);
        await tx
          .insert(idempotency)
          .values({ id: randomUUID(), actorId: actor.id, key: key!, hash, movementId: movement.id });
        await tx.insert(audit).values(
          entry(actor, `stock.${kind}`, movement.id, {
            inventoryId: i.id,
            before: i.quantity,
            quantity,
            balanceAfter,
          }),
        );
        return { movement, replayed: false };
      });
    } catch (e) {
      if (code(e) === '23505') {
        const result = await replay();
        if (result) return result;
      }
      if (!retryableStockError(e)) throw e;
    }
  }
  throw new AppError(503, 'Transaksi sibuk. Coba lagi dengan key yang sama.');
}
export async function listMaterials(actor: Identity, p: URLSearchParams, options?: { masterOnly?: boolean }) {
  requireStock(actor, 'read');
  const q = (p.get('q') || '').trim();
  if (q.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  const baseConditions = [sql`1=1`];
  if (p.get('category')) baseConditions.push(sql`m.category=${p.get('category')}`);
  if (p.get('active') !== 'all') baseConditions.push(sql`m.active`);
  if (options?.masterOnly) {
    baseConditions.push(
      sql`NOT EXISTS(SELECT 1 FROM inventory inv WHERE inv.material_id=m.id AND inv.location_id=${R22_ROOM_ID})`,
    );
  }

  if (q) {
    const ids = await searchMaterialIdsViaMeili(q, {
      includeInactive: p.get('active') === 'all',
      category: p.get('category'),
      masterOnly: options?.masterOnly,
    });
    if (ids !== null) {
      const result = await pageByRankedIds<Material>(
        sql`SELECT ${matCols} FROM materials m`,
        baseConditions,
        sql`m.id`,
        ids,
        p,
      );
      return { ...result, items: result.items.map(normalize) };
    }
  }

  const conditions = [...baseConditions, ...materialSearch(q)];
  const result = await page<Material>(
    sql`SELECT ${matCols},m.mmid AS "cursorSort" FROM materials m`,
    conditions,
    sql`m.mmid`,
    sql`m.id`,
    p,
  );
  return { ...result, items: result.items.map(normalize) };
}
export async function listInventory(actor: Identity, p: URLSearchParams) {
  if (
    p.get('availability') &&
    !['available', 'empty', 'uncounted', 'critical'].includes(p.get('availability')!)
  )
    throw new AppError(400, 'Filter ketersediaan tidak valid.');
  const q = (p.get('q') || '').trim();
  if (q.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  const baseConditions = [scope(actor, sql`i.location_id`)];

  if (p.get('materialId')) baseConditions.push(sql`i.material_id=${p.get('materialId')}`);
  if (p.get('category')) baseConditions.push(sql`m.category=${p.get('category')}`);
  if (p.get('active') !== 'all') baseConditions.push(sql`i.active AND m.active AND l.active`);
  if (p.get('availability') === 'available') baseConditions.push(sql`i.initialized AND i.quantity>0`);
  else if (p.get('availability') === 'empty') baseConditions.push(sql`i.initialized AND i.quantity=0`);
  else if (p.get('availability') === 'uncounted') baseConditions.push(sql`NOT i.initialized`);
  else if (p.get('availability') === 'critical')
    baseConditions.push(sql`m.critical AND i.initialized AND i.quantity=0`);

  if (q && !p.get('materialId')) {
    const ids = await searchMaterialIdsViaMeili(q, {
      includeInactive: p.get('active') === 'all',
      category: p.get('category'),
      inStockOnly: true,
      criticalOnly: p.get('availability') === 'critical',
    });
    if (ids !== null) {
      const result = await pageByRankedIds<InventoryItem>(
        sql`SELECT ${invCols} FROM ${joinInv}`,
        baseConditions,
        sql`m.id`,
        ids,
        p,
      );
      return { ...result, items: result.items.map(normalize) };
    }
  }

  const conditions = [...baseConditions, ...materialSearch(q)];
  const result = await page<InventoryItem>(
    sql`SELECT ${invCols},m.mmid AS "cursorSort",i.id AS "cursorId" FROM ${joinInv}`,
    conditions,
    sql`m.mmid`,
    sql`i.id`,
    p,
  );
  return { ...result, items: result.items.map(normalize) };
}
export async function listCategories(actor: Identity) {
  requireStock(actor, 'read');
  return {
    items: (
      await rows<{ category: string }>(
        db(),
        sql`SELECT DISTINCT category FROM materials WHERE category <> '' ORDER BY category`,
      )
    ).map((v) => v.category),
  };
}
export async function nextLocalMmid(actor: Identity) {
  requireStock(actor, 'receive');
  const existing = await rows<{ mmid: string }>(
    db(),
    sql`SELECT mmid FROM materials WHERE mmid LIKE ${R22_LOCAL_MMID_PREFIX + '%'}`,
  );
  return { mmid: formatNextLocalMmid(existing.map((v) => v.mmid)) };
}
export async function materialDetail(actor: Identity, id: string) {
  requireStock(actor, 'read');
  const [material] = await db().select().from(materials).where(eq(materials.id, id));
  if (!material) throw new AppError(404, 'Material tidak ditemukan.');
  const [stock] = (
    await rows<InventoryItem>(
      db(),
      sql`SELECT ${invCols} FROM ${joinInv} WHERE m.id=${id} AND ${scope(actor, sql`i.location_id`)}`,
    )
  ).map(normalize);
  const [used] = await db()
    .select({ id: movements.id })
    .from(movements)
    .where(eq(movements.materialId, id))
    .limit(1);
  return {
    material: { ...material, unitLocked: !!used, inStock: !!stock },
    stock: stock || null,
  };
}
export async function listMovements(actor: Identity, p: URLSearchParams) {
  const conditions = [
    scope(actor, sql`v.location_id`),
    ...search(p.get('q') || '', [
      sql`v.mmid`,
      sql`v.description`,
      sql`v.reference`,
      sql`v.wo`,
      sql`v.job`,
      sql`v.reason`,
      sql`v.actor_name`,
    ]),
  ];

  if (p.get('materialId')) conditions.push(sql`v.material_id=${p.get('materialId')}`);
  if (p.get('documentId')) conditions.push(sql`v.document_id=${p.get('documentId')}`);
  if (p.get('type')) {
    if (!(movementTypes as readonly string[]).includes(p.get('type')!))
      throw new AppError(400, 'Jenis transaksi tidak valid.');
    conditions.push(sql`v.type=${p.get('type')}`);
  }
  conditions.push(...dateConditions(p, sql`v.created_at`));
  return page<Movement>(
    sql`SELECT ${moveCols},v.created_at AS "cursorSort" FROM stock_movements v`,
    conditions,
    sql`v.created_at`,
    sql`v.id`,
    p,
    true,
  );
}
export async function movementDetail(actor: Identity, id: string) {
  const [item] = await rows<Movement>(
    db(),
    sql`SELECT ${moveCols} FROM stock_movements v WHERE v.id=${id} AND ${scope(actor, sql`v.location_id`)}`,
  );
  if (!item) throw new AppError(404, 'Transaksi tidak ditemukan.');
  return { movement: item };
}
export async function auditList(actor: Identity, p: URLSearchParams) {
  requireStock(actor, 'audit');
  return page<{
    id: string;
    action: string;
    actorName: string;
    targetId: string;
    details: string;
    createdAt: string;
  }>(
    sql`SELECT id,action,actor_name AS "actorName",target_id AS "targetId",details,
      created_at AS "createdAt",created_at AS "cursorSort" FROM consumables_audit`,
    [sql`1=1`],
    sql`created_at`,
    sql`id`,
    p,
    true,
  );
}
async function stockCounts(actor: Identity) {
  const [counts] = await rows<{
    operational: string;
    available: string;
    empty: string;
    criticalEmpty: string;
    uncounted: string;
  }>(
    db(),
    sql`SELECT COUNT(*) AS operational,
      COUNT(*) FILTER (WHERE i.initialized AND i.quantity>0) AS available,
      COUNT(*) FILTER (WHERE i.initialized AND i.quantity=0) AS "empty",
      COUNT(*) FILTER (WHERE i.initialized AND i.quantity=0 AND m.critical) AS "criticalEmpty",
      COUNT(*) FILTER (WHERE NOT i.initialized) AS uncounted
      FROM ${joinInv} WHERE ${scope(actor, sql`i.location_id`)} AND i.active AND m.active AND l.active`,
  );
  return {
    operational: Number(counts.operational),
    available: Number(counts.available),
    empty: Number(counts.empty),
    criticalEmpty: Number(counts.criticalEmpty),
    uncounted: Number(counts.uncounted),
  };
}
export async function stockDashboard(
  actor: Identity,
  year = new Date(Date.now() + 7 * 3600000).getUTCFullYear(),
): Promise<StockDashboard> {
  const currentYear = new Date(Date.now() + 7 * 3600000).getUTCFullYear();
  if (!Number.isInteger(year) || year < 2000 || year > currentYear)
    throw new AppError(400, 'Tahun tidak valid.');
  const counts = await stockCounts(actor);
  const start = new Date(`${year}-01-01T00:00:00+07:00`),
    end = new Date(`${year + 1}-01-01T00:00:00+07:00`);
  const quarter = sql`EXTRACT(QUARTER FROM v.created_at AT TIME ZONE 'Asia/Jakarta')::int`;
  const summary = await rows<{
    quarter: number;
    type: 'consume' | 'return' | 'picklist' | 'opening' | 'adjustment';
    count: string;
  }>(
    db(),
    sql`SELECT ${quarter} AS quarter,v.type,COUNT(*) AS count FROM stock_documents v
      WHERE ${scope(actor, sql`v.location_id`)} AND v.created_at>=${start} AND v.created_at<${end}
      GROUP BY quarter,v.type
      UNION ALL
      SELECT ${quarter} AS quarter,v.type,COUNT(*) AS count FROM stock_movements v
      WHERE ${scope(actor, sql`v.location_id`)} AND v.document_id IS NULL
        AND v.type IN ('opening','adjustment') AND v.created_at>=${start} AND v.created_at<${end}
      GROUP BY quarter,v.type`,
  );
  const [legacy] = await rows<{ count: string }>(
    db(),
    sql`SELECT COUNT(*) AS count FROM stock_movements v WHERE ${scope(actor, sql`v.location_id`)} AND v.document_id IS NULL AND v.type IN ('issue','receipt') AND v.created_at>=${start} AND v.created_at<${end}`,
  );
  const series = Array.from({ length: 4 }, (_, i) => ({
    quarter: i + 1,
    opening: 0,
    consume: 0,
    return: 0,
    picklist: 0,
    adjustment: 0,
  }));
  for (const v of summary) series[v.quarter - 1][v.type] = Number(v.count);
  return {
    ...counts,
    year,
    currentYear,
    series,
    legacyMovementCount: Number(legacy.count),
    recent: (await listDocuments(actor, new URLSearchParams({ limit: '8' }))).items,
  };
}
export async function stockPortalSummary(
  actor: Identity,
  now = Date.now(),
  briefing = false,
): Promise<PortalSummary> {
  const { operational, available, empty, criticalEmpty, uncounted } = await stockCounts(actor);
  const action = canConsume(actor, 'issue')
    ? { label: 'Consume Order', href: '/consumables/consume', icon: 'issue' as const }
    : canConsume(actor, 'receive')
      ? { label: 'Penerimaan Picklist', href: '/consumables/picklist', icon: 'receipt' as const }
      : undefined;
  const docs = (await listDocuments(actor, new URLSearchParams({ limit: '5' }))).items;

  const weeks = briefing ? [] : wibWeekStarts(now, 12);
  const weekCounts: Record<string, number> = Object.fromEntries(weeks.map((w) => [w.start, 0]));
  const docRows = weeks.length
    ? await rows<{ createdAt: string }>(
        db(),
        sql`SELECT v.created_at AS "createdAt" FROM stock_documents v
      WHERE ${scope(actor, sql`v.location_id`)} AND v.created_at >= ${new Date(weeks[0].startMs)}
        AND v.created_at < ${new Date(weeks[11].endMs)} AND v.created_at <= ${new Date(now + 60000)}`,
      )
    : [];
  for (const d of docRows) {
    const t = Date.parse(d.createdAt);
    const targetWeek = weeks.find((w) => t >= w.startMs && t < w.endMs);
    if (targetWeek) weekCounts[targetWeek.start]++;
  }

  const pct = operational > 0 ? ((available / operational) * 100).toFixed(1).replace('.', ',') : '0,0';

  return {
    appId: 'consumables',
    updatedAt: docs[0]?.createdAt ?? new Date(now).toISOString(),
    headline: {
      label: 'Tersedia',
      value: available,
      total: operational,
      unit: 'material',
      caption: operational > 0 ? `${pct}% material dikelola mempunyai stok` : 'Belum ada material dikelola',
      href: '/consumables/stock',
    },
    health: {
      label: 'Material tersedia',
      value: available,
      total: operational,
      format: 'percent',
      caption: `${available.toLocaleString('id-ID')} dari ${operational.toLocaleString('id-ID')} material dikelola`,
      segments: [
        { label: 'Tersedia', value: available, tone: 'accent' },
        { label: 'Stok nol', value: empty, tone: 'danger' },
        { label: 'Belum dihitung', value: uncounted, tone: 'neutral' },
      ],
      metrics: [
        { label: 'Stok nol', value: empty, tone: criticalEmpty ? 'danger' : empty ? 'warning' : 'neutral' },
        { label: 'Saldo awal belum dihitung', value: uncounted, tone: uncounted ? 'warning' : 'neutral' },
      ],
    },
    metrics: [
      {
        key: 'empty',
        label: 'Stok nol',
        value: empty,
        href: '/consumables/stock?availability=empty',
        tone: criticalEmpty > 0 ? 'danger' : empty > 0 ? 'warning' : 'neutral',
      },
      {
        key: 'uncounted',
        label: 'Belum dihitung',
        value: uncounted,
        href: '/consumables/stock?availability=uncounted',
        tone: 'neutral',
      },
    ],
    attention: [
      ...(criticalEmpty > 0
        ? [
            {
              key: 'r22-critical-empty',
              group: {
                key: 'r22-critical',
                label: 'Kritis, stok nol',
                unit: 'material',
              },
              label: 'Kritis, stok nol',
              value: criticalEmpty,
              severity: 'danger' as const,
              href: '/consumables/stock?availability=critical',
              context: 'Material kritis tanpa persediaan',
              actionLabel: 'Lihat stok nol',
            },
          ]
        : []),
      ...(empty > criticalEmpty
        ? [
            {
              key: 'r22-empty',
              group: { key: 'r22-empty', label: 'Stok nol', unit: 'material' },
              label: 'Material stok nol',
              value: empty - criticalEmpty,
              severity: 'warning' as const,
              href: '/consumables/stock?availability=empty',
              context: 'Material nonkritis tanpa persediaan',
              actionLabel: 'Lihat stok nol',
            },
          ]
        : []),
      ...(uncounted > 0
        ? [
            {
              key: 'r22-uncounted',
              group: {
                key: 'r22-uncounted',
                label: 'Belum dihitung',
                unit: 'material',
              },
              label: 'Material belum dihitung',
              value: uncounted,
              severity: 'warning' as const,
              href: '/consumables/stock?availability=uncounted',
              context: 'Saldo awal belum dihitung',
              actionLabel: 'Lihat material',
            },
          ]
        : []),
    ],
    activity: {
      unitSingular: 'dokumen',
      weeks: weeks.map((w) => ({ start: w.start, count: weekCounts[w.start] })),
    },
    recent: docs.slice(0, 5).map((d) => ({
      id: d.id,
      title: `${stockDocumentLabels[d.type]} · ${d.hec || 'R22'}`,
      meta: `${d.number} · ${d.actorName}`,
      at: d.createdAt,
      href: `/consumables/history?document=${encodeURIComponent(d.id)}`,
      value: d.lineCount,
      unit: 'item',
    })),
    ...(action ? { action } : {}),
  };
}
export async function stockPortalTrend(actor: Identity, now = Date.now()): Promise<PortalTrend> {
  const weeks = wibWeekStarts(now, 12);
  const moves = await rows<{ week: string; type: string; count: string }>(
    db(),
    sql`
    SELECT to_char(date_trunc('week', v.created_at AT TIME ZONE 'Asia/Jakarta'), 'YYYY-MM-DD') AS week,
      v.type, COUNT(*) AS count FROM stock_documents v
    WHERE ${scope(actor, sql`v.location_id`)} AND v.type IN ('picklist', 'consume')
      AND v.created_at >= ${new Date(weeks[0].startMs)} AND v.created_at <= ${new Date(now)} GROUP BY 1,2`,
  );
  return {
    dates: weeks.map((w) => w.start),
    unit: 'dokumen',
    series: ['picklist', 'consume'].map((key) => ({
      key,
      label: key === 'picklist' ? 'Picklist' : 'Consume',
      values: weeks.map((w) => Number(moves.find((m) => m.week === w.start && m.type === key)?.count ?? 0)),
    })),
  };
}
export async function discovery(
  actor: Identity,
  q: string,
  options?: { scope?: 'material'; limit?: number },
) {
  const rawLimit = options?.limit;
  const limit = Number.isFinite(rawLimit)
    ? Math.max(1, Math.min(15, Math.floor(rawLimit!)))
    : options?.scope === 'material'
      ? 15
      : 8;
  const p = new URLSearchParams({ q, limit: String(limit) });
  if (options?.scope === 'material') {
    const r22 = await listInventory(actor, p);
    let masterMaterials: Material[] = [];
    if (canConsume(actor, 'manage')) {
      const masterLimit = Math.min(limit, 10);
      const master = await listMaterials(actor, new URLSearchParams({ q, limit: String(masterLimit) }), {
        masterOnly: true,
      });
      masterMaterials = master.items;
    }
    return { materials: r22.items, masterMaterials, items: [] };
  }
  const [m, v] = await Promise.all([listMaterials(actor, p), listDocuments(actor, p)]);
  return { materials: m.items, items: v.items };
}
export async function reconcile(actor: Identity) {
  requireStock(actor, 'audit');
  return { items: await stockLedgerDifferences() };
}
