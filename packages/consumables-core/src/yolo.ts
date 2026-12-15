import { randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  allowsDecimals,
  browseWorkbenchTable,
  decimalString,
  decimalUnits,
  deleteWorkbenchRows,
  isYoloAdmin,
  listWorkbenchTables,
  normalizeAliases,
  optionalYoloFlag,
  updateWorkbenchRow,
  validateCountQuantity,
  type Identity,
  type YoloImpactPreview,
  type YoloTableSpec,
  type YoloUtilityMeta,
  type YoloUtilityResult,
} from '@plant/contracts';
import { postgresWorkbenchExecutor } from '@plant/server/postgres';
import { R22_ROOM_ID } from './room';
import {
  audit,
  documentSequences,
  documents,
  idempotency,
  imports,
  inventory,
  locations,
  materials,
  movements,
} from './postgres-schema';
import { code, db, entry, parse, positive, recordId, stockLedgerDifferences } from './support';
import { enqueueConsumablesSearch, scheduleConsumablesSearchFlush } from './search';

export function requireConsumablesYolo(actor: Identity) {
  if (!actor.yoloAdmin || !isYoloAdmin(actor, process.env.YOLO_ADMIN_EMAILS)) {
    throw new AppError(403, 'Akses YOLO-MODE hanya untuk developer yang terdaftar di YOLO_ADMIN_EMAILS.');
  }
}

function normalizeIds(raw: unknown, max = 50): string[] {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) {
    throw new AppError(400, `Pilih 1 sampai ${max} item.`);
  }
  return Array.from(new Set(raw.map((id) => parse(recordId, id))));
}

type Tx = Parameters<Parameters<ReturnType<typeof db>['transaction']>[0]>[0];

type NegativeBalanceItem = {
  inventoryId: string;
  materialId: string;
  mmid: string;
  computedBalance: string;
};

async function simulateInventoryBalances(
  tx: Tx | ReturnType<typeof db>,
  inventoryIds: string[],
  excludingMovementIds: Set<string>,
): Promise<{ negativeItems: NegativeBalanceItem[] }> {
  if (!inventoryIds.length) return { negativeItems: [] };
  const invRows = await tx
    .select({
      id: inventory.id,
      materialId: inventory.materialId,
      mmid: materials.mmid,
    })
    .from(inventory)
    .innerJoin(materials, eq(materials.id, inventory.materialId))
    .where(inArray(inventory.id, inventoryIds));

  const moveRows = await tx
    .select({
      id: movements.id,
      inventoryId: movements.inventoryId,
      quantity: movements.quantity,
      createdAt: movements.createdAt,
    })
    .from(movements)
    .where(inArray(movements.inventoryId, inventoryIds))
    .orderBy(asc(movements.createdAt), asc(movements.id));

  const sumByInv = new Map<string, bigint>();
  for (const m of moveRows) {
    if (excludingMovementIds.has(m.id)) continue;
    sumByInv.set(m.inventoryId, (sumByInv.get(m.inventoryId) ?? 0n) + decimalUnits(m.quantity, true));
  }
  const negativeItems: NegativeBalanceItem[] = [];
  for (const inv of invRows) {
    const balance = sumByInv.get(inv.id) ?? 0n;
    if (balance < 0n) {
      negativeItems.push({
        inventoryId: inv.id,
        materialId: inv.materialId,
        mmid: inv.mmid,
        computedBalance: decimalString(balance),
      });
    }
  }
  return { negativeItems };
}

async function recalculateInventoryLedger(
  tx: Tx,
  actor: Identity,
  inventoryIds: string[],
  { forceClampZero }: { forceClampZero: boolean },
): Promise<{ clampedItems: NegativeBalanceItem[]; updatedCount: number }> {
  if (!inventoryIds.length) return { clampedItems: [], updatedCount: 0 };
  const invRows = await tx
    .select({
      id: inventory.id,
      materialId: inventory.materialId,
      quantity: inventory.quantity,
      version: inventory.version,
      locationId: inventory.locationId,
      locationName: locations.name,
      description: materials.description,
      commonName: materials.commonName,
      unit: materials.unit,
      mmid: materials.mmid,
    })
    .from(inventory)
    .innerJoin(materials, eq(materials.id, inventory.materialId))
    .innerJoin(locations, eq(locations.id, inventory.locationId))
    .where(inArray(inventory.id, inventoryIds))
    .for('update');

  const moveRows = await tx
    .select({
      id: movements.id,
      inventoryId: movements.inventoryId,
      quantity: movements.quantity,
      balanceAfter: movements.balanceAfter,
      createdAt: movements.createdAt,
    })
    .from(movements)
    .where(inArray(movements.inventoryId, inventoryIds))
    .orderBy(asc(movements.createdAt), asc(movements.id))
    .for('update');

  const grouped = new Map<string, typeof moveRows>();
  for (const row of moveRows) {
    const arr = grouped.get(row.inventoryId) ?? [];
    arr.push(row);
    grouped.set(row.inventoryId, arr);
  }

  const clampedItems: NegativeBalanceItem[] = [];
  const negativeItems: NegativeBalanceItem[] = [];
  let updatedCount = 0;

  for (const inv of invRows) {
    const list = grouped.get(inv.id) ?? [];
    let running = 0n;
    for (const m of list) {
      running += decimalUnits(m.quantity, true);
      const nextBalanceAfter = decimalString(running);
      if (m.balanceAfter !== nextBalanceAfter) {
        await tx.update(movements).set({ balanceAfter: nextBalanceAfter }).where(eq(movements.id, m.id));
      }
    }
    if (running < 0n) {
      const info: NegativeBalanceItem = {
        inventoryId: inv.id,
        materialId: inv.materialId,
        mmid: inv.mmid,
        computedBalance: decimalString(running),
      };
      negativeItems.push(info);
      if (!forceClampZero) continue;
      clampedItems.push(info);
      const adjustmentId = randomUUID();
      const quantity = decimalString(-running);
      await tx.insert(movements).values({
        id: adjustmentId,
        inventoryId: inv.id,
        materialId: inv.materialId,
        locationId: inv.locationId,
        mmid: inv.mmid,
        description: inv.description,
        commonName: inv.commonName,
        unit: inv.unit,
        locationName: inv.locationName,
        type: 'adjustment',
        quantity,
        balanceAfter: '0.000000',
        reference: 'YOLO-CLAMP',
        wo: '',
        job: '',
        reason: 'Koreksi saldo negatif setelah penghapusan paksa',
        actorId: actor.id,
        actorName: actor.name,
        createdAt: new Date(Math.max(Date.now(), list[list.length - 1].createdAt.getTime() + 1)),
      });
      await tx.insert(audit).values(
        entry(actor, 'stock.adjustment', adjustmentId, {
          ...info,
          quantity,
          balanceAfter: '0.000000',
          reference: 'YOLO-CLAMP',
        }),
      );
      await tx
        .update(inventory)
        .set({ quantity: '0.000000', version: inv.version + 1 })
        .where(eq(inventory.id, inv.id));
      updatedCount++;
      continue;
    }
    const finalQty = decimalString(running);
    if (inv.quantity !== finalQty) {
      await tx
        .update(inventory)
        .set({ quantity: finalQty, version: inv.version + 1 })
        .where(eq(inventory.id, inv.id));
      updatedCount++;
    }
  }

  if (negativeItems.length > 0 && !forceClampZero) {
    const preview = negativeItems.map((n) => `${n.mmid} (${n.computedBalance})`).join(', ');
    throw new AppError(
      409,
      `Saldo terhitung menjadi negatif untuk: ${preview}. Centang opsi paksa untuk menjepit saldo ke 0.`,
      'NEGATIVE_BALANCE',
    );
  }
  return { clampedItems, updatedCount };
}

async function trimOrDeleteDocuments(tx: Tx, documentIds: string[]) {
  const uniqueIds = Array.from(new Set(documentIds.filter(Boolean)));
  let deletedDocuments = 0;
  let updatedDocuments = 0;
  for (const docId of uniqueIds) {
    const remaining = await tx
      .select({
        id: movements.id,
        lineNo: movements.lineNo,
        type: movements.type,
        quantity: movements.quantity,
      })
      .from(movements)
      .where(eq(movements.documentId, docId))
      .for('update');
    const lineCount = remaining.filter((r) => r.lineNo !== null).length;
    if (lineCount === 0) {
      // Only synthetic, zero opening rows may be removed with an empty receipt.
      if (remaining.some((r) => r.type !== 'opening' || decimalUnits(r.quantity, true) !== 0n))
        throw new AppError(409, 'Dokumen masih memiliki pergerakan stok tanpa nomor baris.');
      if (remaining.length) {
        await tx.delete(idempotency).where(
          inArray(
            idempotency.movementId,
            remaining.map((r) => r.id),
          ),
        );
        await tx.delete(movements).where(eq(movements.documentId, docId));
      }
      await tx.delete(idempotency).where(eq(idempotency.documentId, docId));
      await tx.delete(documents).where(eq(documents.id, docId));
      await enqueueConsumablesSearch(tx, [{ entityType: 'document', entityId: docId, op: 'delete' }]);
      deletedDocuments++;
    } else {
      await tx.update(documents).set({ lineCount }).where(eq(documents.id, docId));
      await enqueueConsumablesSearch(tx, [{ entityType: 'document', entityId: docId, op: 'upsert' }]);
      updatedDocuments++;
    }
  }
  return { deletedDocuments, updatedDocuments };
}

export async function yoloPreviewDeleteMaterials(
  actor: Identity,
  rawIds: unknown,
): Promise<YoloImpactPreview> {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawIds);
  const database = db();
  const mats = await database.select().from(materials).where(inArray(materials.id, ids));
  if (mats.length !== ids.length) throw new AppError(404, 'Sebagian material tidak ditemukan.');

  const invRows = await database
    .select({ id: inventory.id })
    .from(inventory)
    .where(inArray(inventory.materialId, ids));
  const moveRows = await database
    .select({ id: movements.id, documentId: movements.documentId })
    .from(movements)
    .where(inArray(movements.materialId, ids));

  const affectedDocIds = Array.from(
    new Set(moveRows.map((m) => m.documentId).filter((v): v is string => !!v)),
  );
  let docsDeleted = 0;
  let docsTrimmed = 0;
  if (affectedDocIds.length) {
    const moveIdSet = new Set(moveRows.map((m) => m.id));
    const allDocMoves = await database
      .select({ id: movements.id, documentId: movements.documentId })
      .from(movements)
      .where(and(inArray(movements.documentId, affectedDocIds), isNotNull(movements.lineNo)));
    for (const docId of affectedDocIds) {
      const remaining = allDocMoves.filter((m) => m.documentId === docId && !moveIdSet.has(m.id)).length;
      if (remaining === 0) docsDeleted++;
      else docsTrimmed++;
    }
  }

  return {
    targetCount: mats.length,
    summary: `Menghapus permanen ${mats.length} master material beserta stok dan riwayatnya.`,
    impacts: [
      `${mats.length} master material (${mats
        .map((m) => m.mmid)
        .slice(0, 4)
        .join(', ')}${mats.length > 4 ? '…' : ''})`,
      `${invRows.length} baris stok R22 (inventory)`,
      `${moveRows.length} baris pergerakan stok (stock_movements)`,
      ...(docsDeleted ? [`${docsDeleted} dokumen stok ikut terhapus karena tidak bersisa baris`] : []),
      ...(docsTrimmed ? [`${docsTrimmed} dokumen multi-baris akan diperbarui jumlah barisnya`] : []),
    ],
    heavyCascade: mats.length >= 2 || moveRows.length > 0 || invRows.length > 0,
  };
}

export async function yoloDeleteMaterials(actor: Identity, rawIds: unknown) {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawIds);
  try {
    return await db().transaction(async (tx) => {
      const mats = await tx.select().from(materials).where(inArray(materials.id, ids)).for('update');
      if (mats.length !== ids.length) throw new AppError(404, 'Sebagian material tidak ditemukan.');
      const invRows = await tx
        .select({ id: inventory.id, quantity: inventory.quantity })
        .from(inventory)
        .where(inArray(inventory.materialId, ids))
        .for('update');
      const moveRows = await tx
        .select({ id: movements.id, documentId: movements.documentId })
        .from(movements)
        .where(inArray(movements.materialId, ids))
        .for('update');

      const moveIds = moveRows.map((m) => m.id);
      if (moveIds.length) {
        await tx.delete(idempotency).where(inArray(idempotency.movementId, moveIds));
        await tx.delete(movements).where(inArray(movements.id, moveIds));
      }
      const docIds = moveRows.map((m) => m.documentId).filter((v): v is string => !!v);
      const docRes = await trimOrDeleteDocuments(tx, docIds);
      if (invRows.length) {
        await tx.delete(inventory).where(
          inArray(
            inventory.id,
            invRows.map((i) => i.id),
          ),
        );
      }
      await tx.delete(materials).where(inArray(materials.id, ids));
      await enqueueConsumablesSearch(
        tx,
        ids.map((id) => ({ entityType: 'material', entityId: id, op: 'delete' })),
      );

      await tx.insert(audit).values(
        entry(actor, 'yolo.material.deleted', ids[0], {
          count: mats.length,
          materials: mats.map((m) => ({ id: m.id, mmid: m.mmid, description: m.description, unit: m.unit })),
          deletedInventoryCount: invRows.length,
          deletedMovementCount: moveIds.length,
          ...docRes,
        }),
      );
      return {
        deletedCount: mats.length,
        deletedInventoryCount: invRows.length,
        deletedMovementCount: moveIds.length,
        ...docRes,
      };
    });
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

export async function yoloPreviewDeleteInventory(
  actor: Identity,
  rawInventoryIds: unknown,
): Promise<YoloImpactPreview> {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawInventoryIds);
  const database = db();
  const invRows = await database
    .select({ id: inventory.id, materialId: inventory.materialId, mmid: materials.mmid })
    .from(inventory)
    .innerJoin(materials, eq(materials.id, inventory.materialId))
    .where(inArray(inventory.id, ids));
  if (invRows.length !== ids.length) throw new AppError(404, 'Sebagian stok R22 tidak ditemukan.');

  const moveRows = await database
    .select({ id: movements.id, documentId: movements.documentId })
    .from(movements)
    .where(inArray(movements.inventoryId, ids));
  const affectedDocs = Array.from(new Set(moveRows.map((m) => m.documentId).filter((v): v is string => !!v)));

  return {
    targetCount: invRows.length,
    summary: `Mengeluarkan ${invRows.length} item dari stok R22 (master material tetap dipertahankan).`,
    impacts: [
      `${invRows.length} baris stok R22 (${invRows
        .map((i) => i.mmid)
        .slice(0, 4)
        .join(', ')}${invRows.length > 4 ? '…' : ''})`,
      `${moveRows.length} baris pergerakan stok (stock_movements)`,
      ...(affectedDocs.length
        ? [`${affectedDocs.length} dokumen terkait dirapikan atau dihapus jika kosong`]
        : []),
    ],
    heavyCascade: invRows.length >= 2 || moveRows.length > 0,
  };
}

export async function yoloDeleteInventory(actor: Identity, rawInventoryIds: unknown) {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawInventoryIds);
  try {
    return await db().transaction(async (tx) => {
      const invRows = await tx.select().from(inventory).where(inArray(inventory.id, ids)).for('update');
      if (invRows.length !== ids.length) throw new AppError(404, 'Sebagian stok R22 tidak ditemukan.');
      const moveRows = await tx
        .select({ id: movements.id, documentId: movements.documentId })
        .from(movements)
        .where(inArray(movements.inventoryId, ids))
        .for('update');
      const moveIds = moveRows.map((m) => m.id);
      if (moveIds.length) {
        await tx.delete(idempotency).where(inArray(idempotency.movementId, moveIds));
        await tx.delete(movements).where(inArray(movements.id, moveIds));
      }
      const docRes = await trimOrDeleteDocuments(
        tx,
        moveRows.map((m) => m.documentId).filter((v): v is string => !!v),
      );
      await tx.delete(inventory).where(inArray(inventory.id, ids));
      await enqueueConsumablesSearch(
        tx,
        invRows.map((inv) => ({ entityType: 'material', entityId: inv.materialId, op: 'upsert' })),
      );
      await tx.insert(audit).values(
        entry(actor, 'yolo.inventory.deleted', ids[0], {
          count: invRows.length,
          inventoryIds: ids,
          deletedMovementCount: moveIds.length,
          ...docRes,
        }),
      );
      return { deletedCount: invRows.length, deletedMovementCount: moveIds.length, ...docRes };
    });
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

const forceMaterialSchema = z
  .object({
    mmid: z.string().trim().min(1).max(80).optional(),
    description: z.string().trim().min(1).max(160).optional(),
    commonName: z.string().trim().max(160).optional(),
    aliases: z.string().max(500).transform(normalizeAliases).optional(),
    unit: z.string().trim().min(1).max(30).optional(),
    sapUnit: z.string().trim().max(30).optional(),
    decimalAllowed: z.boolean().optional(),
    conversionReviewed: z.boolean().optional(),
    category: z.string().trim().max(100).optional(),
    mrpType: z.string().trim().max(30).optional(),
    critical: z.boolean().optional(),
    packSize: positive.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();

export async function yoloForceUpdateMaterial(actor: Identity, id: string, body: unknown) {
  requireConsumablesYolo(actor);
  parse(recordId, id);
  const input = parse(forceMaterialSchema, body);
  if (Object.keys(input).length === 0) throw new AppError(400, 'Tidak ada field yang diubah.');

  const now = new Date();
  try {
    return await db().transaction(async (tx) => {
      const [old] = await tx.select().from(materials).where(eq(materials.id, id)).for('update');
      if (!old) throw new AppError(404, 'Material tidak ditemukan.');

      const nextUnit = input.unit ?? old.unit;
      const nextSapUnit = input.sapUnit !== undefined ? input.sapUnit : old.sapUnit;
      const nextPackSize = input.packSize !== undefined ? input.packSize : old.packSize;
      const nextDecimal =
        input.decimalAllowed !== undefined
          ? input.decimalAllowed
          : input.unit !== undefined
            ? allowsDecimals(nextUnit)
            : old.decimalAllowed;

      const patch: Partial<typeof materials.$inferInsert> = {
        mmid: input.mmid ?? old.mmid,
        description: input.description ?? old.description,
        commonName: input.commonName ?? old.commonName,
        aliases: input.aliases ?? old.aliases,
        unit: nextUnit,
        sapUnit: nextSapUnit || nextUnit,
        decimalAllowed: nextDecimal,
        conversionReviewed: input.conversionReviewed ?? old.conversionReviewed,
        category: input.category ?? old.category,
        mrpType: input.mrpType ?? old.mrpType,
        critical: input.critical ?? old.critical,
        packSize: nextPackSize,
        active: input.active ?? old.active,
        version: old.version + 1,
        updatedAt: now,
      };
      await tx.update(materials).set(patch).where(eq(materials.id, id));
      await enqueueConsumablesSearch(tx, [{ entityType: 'material', entityId: id, op: 'upsert' }]);
      await tx.insert(audit).values(
        entry(actor, 'yolo.material.force_updated', id, {
          before: {
            mmid: old.mmid,
            description: old.description,
            unit: old.unit,
            sapUnit: old.sapUnit,
            packSize: old.packSize,
            decimalAllowed: old.decimalAllowed,
            active: old.active,
          },
          after: patch,
        }),
      );
      return { ok: true, id, version: patch.version };
    });
  } catch (e) {
    if (code(e) === '23505') throw new AppError(409, 'MMID sudah dipakai material lain.');
    throw e;
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

export async function yoloPreviewDeleteDocuments(
  actor: Identity,
  rawIds: unknown,
): Promise<YoloImpactPreview> {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawIds);
  const database = db();
  const docs = await database.select().from(documents).where(inArray(documents.id, ids));
  if (docs.length !== ids.length) throw new AppError(404, 'Sebagian dokumen tidak ditemukan.');

  const moveRows = await database
    .select({ id: movements.id, inventoryId: movements.inventoryId })
    .from(movements)
    .where(inArray(movements.documentId, ids));

  const invIds = Array.from(new Set(moveRows.map((m) => m.inventoryId)));
  const sim = await simulateInventoryBalances(database, invIds, new Set(moveRows.map((m) => m.id)));

  const warnings: string[] = [];
  if (sim.negativeItems.length) {
    warnings.push(
      `Saldo akhir menjadi negatif untuk: ${sim.negativeItems.map((n) => `${n.mmid} (${n.computedBalance})`).join(', ')}. Default akan menolak kecuali Anda mencentang opsi paksa jepit ke 0.`,
    );
  }

  return {
    targetCount: docs.length,
    summary: `Menghapus permanen ${docs.length} dokumen stok beserta ${moveRows.length} baris pergerakannya dan menghitung ulang saldo R22.`,
    impacts: [
      `${docs.length} dokumen (${docs
        .map((d) => d.number)
        .slice(0, 4)
        .join(', ')}${docs.length > 4 ? '…' : ''})`,
      `${moveRows.length} baris pergerakan stok (stock_movements)`,
      `${invIds.length} item stok R22 akan dihitung ulang saldonya`,
    ],
    ...(warnings.length ? { warnings } : {}),
    canForceClampZero: sim.negativeItems.length > 0,
    heavyCascade: docs.length >= 2 || moveRows.length > 0,
  };
}

export async function yoloDeleteDocuments(
  actor: Identity,
  rawIds: unknown,
  options: { forceClampZero?: boolean } = {},
) {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawIds);
  const forceClampZero = optionalYoloFlag(options.forceClampZero);
  try {
    return await db().transaction(async (tx) => {
      const docs = await tx.select().from(documents).where(inArray(documents.id, ids)).for('update');
      if (docs.length !== ids.length) throw new AppError(404, 'Sebagian dokumen tidak ditemukan.');
      const moveRows = await tx
        .select()
        .from(movements)
        .where(inArray(movements.documentId, ids))
        .for('update');
      const moveIds = moveRows.map((m) => m.id);
      const invIds = Array.from(new Set(moveRows.map((m) => m.inventoryId)));

      await tx.delete(idempotency).where(inArray(idempotency.documentId, ids));
      if (moveIds.length) {
        await tx.delete(idempotency).where(inArray(idempotency.movementId, moveIds));
        await tx.delete(movements).where(inArray(movements.id, moveIds));
      }
      await tx.delete(documents).where(inArray(documents.id, ids));
      await enqueueConsumablesSearch(
        tx,
        ids.map((id) => ({ entityType: 'document', entityId: id, op: 'delete' })),
      );

      const recalc = await recalculateInventoryLedger(tx, actor, invIds, { forceClampZero });
      await tx.insert(audit).values(
        entry(actor, 'yolo.document.deleted', ids[0], {
          count: docs.length,
          documents: docs.map((d) => ({ id: d.id, number: d.number, type: d.type })),
          deletedMovementCount: moveIds.length,
          forceClampZero,
          clampedItems: recalc.clampedItems,
        }),
      );
      return {
        deletedCount: docs.length,
        deletedMovementCount: moveIds.length,
        recalculatedCount: recalc.updatedCount,
        clampedItems: recalc.clampedItems,
      };
    });
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

export async function yoloPreviewDeleteMovements(
  actor: Identity,
  rawIds: unknown,
): Promise<YoloImpactPreview> {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawIds);
  const database = db();
  const moveRows = await database.select().from(movements).where(inArray(movements.id, ids));
  if (moveRows.length !== ids.length) throw new AppError(404, 'Sebagian baris pergerakan tidak ditemukan.');

  const invIds = Array.from(new Set(moveRows.map((m) => m.inventoryId)));
  const sim = await simulateInventoryBalances(database, invIds, new Set(ids));

  const docIds = Array.from(new Set(moveRows.map((m) => m.documentId).filter((v): v is string => !!v)));
  let docsDeleted = 0;
  let docsTrimmed = 0;
  if (docIds.length) {
    const idSet = new Set(ids);
    const siblings = await database
      .select({ id: movements.id, documentId: movements.documentId })
      .from(movements)
      .where(and(inArray(movements.documentId, docIds), isNotNull(movements.lineNo)));
    for (const dId of docIds) {
      const rem = siblings.filter((s) => s.documentId === dId && !idSet.has(s.id)).length;
      if (rem === 0) docsDeleted++;
      else docsTrimmed++;
    }
  }

  const warnings: string[] = [];
  if (sim.negativeItems.length) {
    warnings.push(
      `Saldo akhir menjadi negatif untuk: ${sim.negativeItems.map((n) => `${n.mmid} (${n.computedBalance})`).join(', ')}. Default akan menolak kecuali opsi paksa jepit ke 0 dicentang.`,
    );
  }

  return {
    targetCount: moveRows.length,
    summary: `Menghapus permanen ${moveRows.length} baris pergerakan stok dan menghitung ulang saldo R22.`,
    impacts: [
      `${moveRows.length} baris stock_movements`,
      `${invIds.length} item stok R22 dihitung ulang saldonya`,
      ...(docsDeleted ? [`${docsDeleted} dokumen ikut terhapus karena tidak bersisa baris`] : []),
      ...(docsTrimmed ? [`${docsTrimmed} dokumen multi-baris diperbarui lineCount-nya`] : []),
    ],
    ...(warnings.length ? { warnings } : {}),
    canForceClampZero: sim.negativeItems.length > 0,
    heavyCascade: moveRows.length >= 2 || docsDeleted > 0,
  };
}

export async function yoloDeleteMovements(
  actor: Identity,
  rawIds: unknown,
  options: { forceClampZero?: boolean } = {},
) {
  requireConsumablesYolo(actor);
  const ids = normalizeIds(rawIds);
  const forceClampZero = optionalYoloFlag(options.forceClampZero);
  try {
    return await db().transaction(async (tx) => {
      const moveRows = await tx.select().from(movements).where(inArray(movements.id, ids)).for('update');
      if (moveRows.length !== ids.length)
        throw new AppError(404, 'Sebagian baris pergerakan tidak ditemukan.');
      const invIds = Array.from(new Set(moveRows.map((m) => m.inventoryId)));
      const docIds = moveRows.map((m) => m.documentId).filter((v): v is string => !!v);

      await tx.delete(idempotency).where(inArray(idempotency.movementId, ids));
      await tx.delete(movements).where(inArray(movements.id, ids));
      const docRes = await trimOrDeleteDocuments(tx, docIds);
      const recalc = await recalculateInventoryLedger(tx, actor, invIds, { forceClampZero });

      await tx.insert(audit).values(
        entry(actor, 'yolo.movement.deleted', ids[0], {
          count: moveRows.length,
          movements: moveRows.map((m) => ({
            id: m.id,
            mmid: m.mmid,
            type: m.type,
            quantity: m.quantity,
            documentId: m.documentId,
          })),
          ...docRes,
          forceClampZero,
          clampedItems: recalc.clampedItems,
        }),
      );
      return {
        deletedCount: moveRows.length,
        ...docRes,
        recalculatedCount: recalc.updatedCount,
        clampedItems: recalc.clampedItems,
      };
    });
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

const overrideBalanceSchema = z
  .object({
    materialId: recordId,
    quantity: z.string().trim().min(1),
    initialized: z.boolean().optional(),
    reason: z.string().trim().min(1).max(500),
    mode: z.enum(['adjustment', 'raw']).default('adjustment'),
  })
  .strict();

export async function yoloOverrideBalance(actor: Identity, body: unknown) {
  requireConsumablesYolo(actor);
  const input = parse(overrideBalanceSchema, body);
  return db().transaction(async (tx) => {
    const [l] = await tx.select().from(locations).where(eq(locations.id, R22_ROOM_ID)).for('update');
    const [m] = await tx.select().from(materials).where(eq(materials.id, input.materialId)).for('update');
    const [i] = await tx
      .select()
      .from(inventory)
      .where(eq(inventory.materialId, input.materialId))
      .for('update');
    if (!l || !m || !i) throw new AppError(404, 'Stok R22 untuk material ini tidak ditemukan.');

    let target: string;
    try {
      target = validateCountQuantity(input.quantity, m.decimalAllowed);
    } catch (e) {
      throw new AppError(400, e instanceof Error ? e.message : 'Jumlah target tidak valid.');
    }

    const beforeQty = decimalUnits(i.quantity);
    const targetQty = decimalUnits(target);
    const nextInitialized = input.initialized ?? true;
    const now = new Date();

    if (input.mode === 'adjustment') {
      const delta = targetQty - beforeQty;
      if (delta === 0n && nextInitialized === i.initialized) {
        throw new AppError(400, 'Saldo target dan status sudah sama.');
      }
      if (delta !== 0n) {
        await tx.insert(movements).values({
          id: randomUUID(),
          inventoryId: i.id,
          materialId: m.id,
          locationId: l.id,
          mmid: m.mmid,
          description: m.description,
          commonName: m.commonName,
          unit: m.unit,
          locationName: l.name,
          type: 'adjustment',
          quantity: decimalString(delta),
          balanceAfter: target,
          packs: null,
          packSize: null,
          reference: 'YOLO-OVERRIDE',
          wo: '',
          job: '',
          reason: input.reason,
          actorId: actor.id,
          actorName: actor.name,
          createdAt: now,
        });
      }
      await tx
        .update(inventory)
        .set({ quantity: target, initialized: nextInitialized, version: i.version + 1 })
        .where(eq(inventory.id, i.id));
      await tx.insert(audit).values(
        entry(actor, 'yolo.balance.overridden', i.id, {
          materialId: m.id,
          mmid: m.mmid,
          before: i.quantity,
          after: target,
          initialized: nextInitialized,
          reason: input.reason,
        }),
      );
      return { ok: true, inventoryId: i.id, quantity: target, mode: 'adjustment' as const };
    }

    await tx
      .update(inventory)
      .set({ quantity: target, initialized: nextInitialized, version: i.version + 1 })
      .where(eq(inventory.id, i.id));
    await tx.insert(audit).values(
      entry(actor, 'yolo.balance.raw_overridden', i.id, {
        materialId: m.id,
        mmid: m.mmid,
        before: i.quantity,
        after: target,
        initialized: nextInitialized,
        reason: input.reason,
      }),
    );
    return { ok: true, inventoryId: i.id, quantity: target, mode: 'raw' as const };
  });
}

export const consumablesWorkbenchTables: readonly YoloTableSpec[] = [
  {
    name: 'materials',
    label: 'Master Material (materials)',
    primaryKey: ['id'],
    defaultSort: { column: 'updated_at', dir: 'DESC' },
    searchColumns: ['id', 'mmid', 'description', 'common_name', 'aliases', 'category'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'mmid', type: 'string', nullable: false, maxLength: 80 },
      { name: 'description', type: 'string', nullable: false, maxLength: 160 },
      { name: 'common_name', type: 'string', nullable: false, maxLength: 160 },
      { name: 'unit', type: 'string', nullable: false, maxLength: 30 },
      { name: 'sap_unit', type: 'string', nullable: false, maxLength: 30 },
      { name: 'aliases', type: 'string', nullable: false, maxLength: 500 },
      { name: 'decimal_allowed', type: 'boolean', nullable: false },
      { name: 'conversion_reviewed', type: 'boolean', nullable: false },
      { name: 'category', type: 'string', nullable: false, maxLength: 100 },
      { name: 'mrp_type', type: 'string', nullable: false, maxLength: 30 },
      { name: 'critical', type: 'boolean', nullable: false },
      { name: 'pack_size', type: 'decimal', nullable: true },
      { name: 'active', type: 'boolean', nullable: false },
      { name: 'version', type: 'number', nullable: false },
      { name: 'source_batch', type: 'string', nullable: true, maxLength: 100 },
      { name: 'source_date', type: 'string', nullable: true, maxLength: 10 },
      { name: 'created_at', type: 'datetime', nullable: false },
      { name: 'updated_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'inventory',
    label: 'Stok R22 (inventory)',
    primaryKey: ['id'],
    defaultSort: { column: 'id', dir: 'ASC' },
    searchColumns: ['id', 'material_id', 'rack'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'material_id', type: 'string', nullable: false, readOnly: true },
      { name: 'location_id', type: 'string', nullable: false, readOnly: true },
      { name: 'rack', type: 'string', nullable: false, maxLength: 100 },
      { name: 'quantity', type: 'decimal', nullable: false },
      { name: 'initialized', type: 'boolean', nullable: false },
      { name: 'active', type: 'boolean', nullable: false },
      { name: 'version', type: 'number', nullable: false },
    ],
  },
  {
    name: 'stock_documents',
    label: 'Dokumen Stok (stock_documents)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'number', 'type', 'hec', 'wo', 'requester_name', 'cost_center', 'reservation_no'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'number', type: 'string', nullable: false, maxLength: 30 },
      { name: 'type', type: 'string', nullable: false, maxLength: 16 },
      { name: 'hec', type: 'string', nullable: false, maxLength: 20 },
      { name: 'wo', type: 'string', nullable: false, maxLength: 100 },
      { name: 'note', type: 'string', nullable: false, maxLength: 500 },
      { name: 'channel', type: 'string', nullable: false, maxLength: 10 },
      { name: 'requester_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'requester_nik', type: 'string', nullable: false, maxLength: 30 },
      { name: 'source_ref', type: 'string', nullable: false, maxLength: 100 },
      { name: 'reservation_no', type: 'string', nullable: false, maxLength: 30 },
      { name: 'equipment_no', type: 'string', nullable: false, maxLength: 100 },
      { name: 'functional_location', type: 'string', nullable: false, maxLength: 100 },
      { name: 'cost_center', type: 'string', nullable: false, maxLength: 40 },
      { name: 'required_date', type: 'date', nullable: true },
      { name: 'line_count', type: 'number', nullable: false },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'stock_movements',
    label: 'Ledger Stok (stock_movements)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'document_id', 'mmid', 'description', 'type', 'wo', 'job', 'reason', 'actor_name'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'document_id', type: 'string', nullable: true },
      { name: 'line_no', type: 'number', nullable: true },
      { name: 'inventory_id', type: 'string', nullable: false, readOnly: true },
      { name: 'material_id', type: 'string', nullable: false, readOnly: true },
      { name: 'mmid', type: 'string', nullable: false, maxLength: 80 },
      { name: 'description', type: 'string', nullable: false, maxLength: 160 },
      { name: 'unit', type: 'string', nullable: false, maxLength: 30 },
      { name: 'type', type: 'string', nullable: false, maxLength: 16 },
      { name: 'quantity', type: 'decimal', nullable: false },
      { name: 'balance_after', type: 'decimal', nullable: false },
      { name: 'reference', type: 'string', nullable: false, maxLength: 200 },
      { name: 'wo', type: 'string', nullable: false, maxLength: 100 },
      { name: 'job', type: 'string', nullable: false, maxLength: 500 },
      { name: 'reason', type: 'string', nullable: false, maxLength: 500 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'stock_document_sequences',
    label: 'Sekuens Nomor Dokumen (stock_document_sequences)',
    primaryKey: ['type', 'year'],
    defaultSort: { column: 'year', dir: 'DESC' },
    searchColumns: ['type'],
    columns: [
      { name: 'type', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'year', type: 'number', nullable: false, primaryKey: true, readOnly: true },
      { name: 'last_value', type: 'number', nullable: false },
    ],
  },
  {
    name: 'stock_idempotency',
    label: 'Idempotensi Stok (stock_idempotency)',
    primaryKey: ['id'],
    defaultSort: { column: 'id', dir: 'DESC' },
    searchColumns: ['id', 'actor_id', 'request_key', 'movement_id', 'document_id'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 64 },
      { name: 'request_key', type: 'string', nullable: false, maxLength: 128 },
      { name: 'payload_hash', type: 'string', nullable: false, maxLength: 64 },
      { name: 'movement_id', type: 'string', nullable: true },
      { name: 'document_id', type: 'string', nullable: true },
    ],
  },
  {
    name: 'catalog_imports',
    label: 'Lock Impor Katalog (catalog_imports)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'checksum'],
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'checksum', type: 'string', nullable: false, maxLength: 64 },
      { name: 'row_count', type: 'number', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'consumables_audit',
    label: 'Audit Consumables (consumables_audit)',
    primaryKey: ['id'],
    defaultSort: { column: 'created_at', dir: 'DESC' },
    searchColumns: ['id', 'actor_name', 'action', 'target_id', 'details'],
    isAudit: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'actor_id', type: 'string', nullable: false, maxLength: 64 },
      { name: 'actor_name', type: 'string', nullable: false, maxLength: 100 },
      { name: 'action', type: 'string', nullable: false, maxLength: 64 },
      { name: 'target_id', type: 'string', nullable: false, maxLength: 100 },
      { name: 'details', type: 'text', nullable: false },
      { name: 'created_at', type: 'datetime', nullable: false },
    ],
  },
  {
    name: 'locations',
    label: 'Ruang R22 (locations)',
    primaryKey: ['id'],
    defaultSort: { column: 'id', dir: 'ASC' },
    searchColumns: ['id', 'name'],
    readOnly: true,
    columns: [
      { name: 'id', type: 'string', nullable: false, primaryKey: true, readOnly: true },
      { name: 'name', type: 'string', nullable: false, readOnly: true },
      { name: 'active', type: 'boolean', nullable: false, readOnly: true },
      { name: 'version', type: 'number', nullable: false, readOnly: true },
      { name: 'created_at', type: 'datetime', nullable: false, readOnly: true },
    ],
  },
];

export const consumablesYoloUtilities: readonly YoloUtilityMeta[] = [
  {
    id: 'reconcile-check',
    label: 'Cek rekonsiliasi saldo vs ledger',
    description:
      'Memeriksa apakah ada selisih antara kolom inventory.quantity dan total SUM(stock_movements.quantity).',
  },
  {
    id: 'reset-document-sequences',
    label: 'Sinkronkan sekuens nomor dokumen',
    description:
      'Menyelaraskan stock_document_sequences ke nomor maksimum dokumen yang tersimpan per tipe dan tahun.',
    destructive: true,
  },
  {
    id: 'clear-idempotency',
    label: 'Bersihkan kunci idempotensi (stock_idempotency)',
    description: 'Menghapus seluruh cache replay Idempotency-Key transaksi R22.',
    destructive: true,
  },
  {
    id: 'clear-catalog-imports',
    label: 'Hapus lock impor CSV (catalog_imports)',
    description:
      'Menghapus riwayat checksum impor katalog agar CSV yang sama dapat diimpor ulang bila diperlukan.',
    destructive: true,
  },
];

export async function consumablesYoloListTables(actor: Identity) {
  requireConsumablesYolo(actor);
  return listWorkbenchTables(consumablesWorkbenchTables, postgresWorkbenchExecutor(db()));
}

export async function consumablesYoloBrowseTable(
  actor: Identity,
  table: string,
  options: { q?: string; page?: number; pageSize?: number },
) {
  requireConsumablesYolo(actor);
  return browseWorkbenchTable(consumablesWorkbenchTables, postgresWorkbenchExecutor(db()), table, options);
}

export async function consumablesYoloUpdateTableRow(
  actor: Identity,
  table: string,
  input: { key: unknown; patch: unknown },
) {
  requireConsumablesYolo(actor);
  try {
    return await db().transaction(async (tx) => {
      const result = await updateWorkbenchRow(
        consumablesWorkbenchTables,
        postgresWorkbenchExecutor(tx),
        table,
        input,
      );
      if (table === 'materials' && typeof input.key === 'string') {
        await enqueueConsumablesSearch(tx, [{ entityType: 'material', entityId: input.key, op: 'upsert' }]);
      } else if (table === 'stock_documents' && typeof input.key === 'string') {
        await enqueueConsumablesSearch(tx, [{ entityType: 'document', entityId: input.key, op: 'upsert' }]);
      } else if (table === 'inventory' && typeof input.key === 'string') {
        const [inv] = await tx
          .select({ materialId: inventory.materialId })
          .from(inventory)
          .where(eq(inventory.id, input.key));
        if (inv) {
          await enqueueConsumablesSearch(tx, [
            { entityType: 'material', entityId: inv.materialId, op: 'upsert' },
          ]);
        }
      }
      await tx
        .insert(audit)
        .values(entry(actor, 'yolo.table.updated', table, { table, key: input.key, patch: input.patch }));
      return result;
    });
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

export async function consumablesYoloDeleteTableRows(
  actor: Identity,
  table: string,
  input: { keys: unknown },
) {
  requireConsumablesYolo(actor);
  try {
    return await db().transaction(async (tx) => {
      const invMaterialIds =
        table === 'inventory' && Array.isArray(input.keys)
          ? (
              await tx
                .select({ materialId: inventory.materialId })
                .from(inventory)
                .where(
                  inArray(
                    inventory.id,
                    input.keys.filter((k): k is string => typeof k === 'string'),
                  ),
                )
            ).map((r) => r.materialId)
          : [];
      const result = await deleteWorkbenchRows(
        consumablesWorkbenchTables,
        postgresWorkbenchExecutor(tx),
        table,
        input,
      );
      const deletedKeys = (result.keys as unknown[]).filter((k): k is string => typeof k === 'string');
      if (table === 'materials') {
        await enqueueConsumablesSearch(
          tx,
          deletedKeys.map((id) => ({ entityType: 'material', entityId: id, op: 'delete' })),
        );
      } else if (table === 'stock_documents') {
        await enqueueConsumablesSearch(
          tx,
          deletedKeys.map((id) => ({ entityType: 'document', entityId: id, op: 'delete' })),
        );
      } else if (table === 'inventory' && invMaterialIds.length) {
        await enqueueConsumablesSearch(
          tx,
          invMaterialIds.map((id) => ({ entityType: 'material', entityId: id, op: 'upsert' })),
        );
      }
      await tx.insert(audit).values(
        entry(actor, 'yolo.table.deleted', table, {
          table,
          deletedCount: result.deletedCount,
          keys: result.keys,
        }),
      );
      return result;
    });
  } finally {
    scheduleConsumablesSearchFlush();
  }
}

export async function consumablesYoloRunUtility(
  actor: Identity,
  utilityId: string,
): Promise<YoloUtilityResult> {
  requireConsumablesYolo(actor);
  if (utilityId === 'reconcile-check') {
    const mismatches = await stockLedgerDifferences();
    return {
      ok: true,
      summary: mismatches.length
        ? `Ditemukan ${mismatches.length} item dengan selisih saldo vs ledger.`
        : 'Rekonsiliasi bersih: seluruh saldo R22 cocok dengan ledger.',
      details: { mismatchCount: mismatches.length, mismatches: mismatches.slice(0, 20) },
    };
  }
  if (utilityId === 'reset-document-sequences') {
    const updated = await db().transaction(async (tx) => {
      const seqs = await tx.select().from(documentSequences).for('update');
      const allDocs = await tx.select({ type: documents.type, number: documents.number }).from(documents);
      const maxByKey = new Map<string, number>();
      for (const d of allDocs) {
        const match = /^(?:R22-)?[A-Z]+-(\d{4})-(\d+)$/.exec(d.number);
        if (!match) continue;
        const key = `${d.type}:${Number(match[1])}`;
        const seqVal = Number(match[2]);
        if (seqVal > (maxByKey.get(key) ?? 0)) maxByKey.set(key, seqVal);
      }
      let count = 0;
      for (const s of seqs) {
        const nextVal = maxByKey.get(`${s.type}:${s.year}`) ?? 0;
        if (s.lastValue !== nextVal) {
          await tx
            .update(documentSequences)
            .set({ lastValue: nextVal })
            .where(sql`${documentSequences.type} = ${s.type} AND ${documentSequences.year} = ${s.year}`);
          count++;
        }
      }
      return count;
    });
    return { ok: true, summary: `Menyelaraskan ${updated} sekuens nomor dokumen.` };
  }
  if (utilityId === 'clear-idempotency') {
    const [cnt] = await db()
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(idempotency);
    await db().delete(idempotency);
    return { ok: true, summary: `Membersihkan ${Number(cnt?.cnt ?? 0)} baris stock_idempotency.` };
  }
  if (utilityId === 'clear-catalog-imports') {
    const [cnt] = await db()
      .select({ cnt: sql<number>`COUNT(*)` })
      .from(imports);
    await db().delete(imports);
    return { ok: true, summary: `Menghapus ${Number(cnt?.cnt ?? 0)} baris lock catalog_imports.` };
  }
  throw new AppError(404, 'Utilitas tidak dikenal.');
}
