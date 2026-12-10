import { createHash, randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import {
  AppError,
  allowsDecimals,
  decimalString,
  decimalUnits,
  localDecimal,
  normalizeAliases,
  validateCountQuantity,
} from '@plant/contracts';
import { getConsumablesDb } from './database';
import { parseCsvTable } from './csv';
import { R22_ROOM_ID } from './room';
import { audit, imports, inventory, locations, materials, movements } from './postgres-schema';

const headers = [
  'mmid',
  'description',
  'unit',
  'quantity',
  'sap_unit',
  'pack_size',
  'aliases',
  'reason',
] as const;
const DEFAULT_REASON = 'Migrasi saldo awal catatan manual R22';
const ACTOR_ID = 'system:r22-manual-import';
const ACTOR_NAME = 'R22 manual import';

export type R22ManualRow = {
  row: number;
  mmid: string;
  description: string;
  unit: string;
  quantity: string | null;
  sapUnit: string | null;
  packSize: string | null;
  aliases: string;
  reason: string;
};

export function parseR22ManualCsv(contents: string) {
  const table = parseCsvTable(contents, headers);
  const seen = new Set<string>();
  const parsed: R22ManualRow[] = table.map(({ row, values }) => {
    const fail = (message: string): never => {
      throw new AppError(400, `Baris ${row}: ${message}`);
    };
    const mmid = values.mmid;
    if (!mmid || mmid.length > 80) fail('MMID wajib, maksimal 80 karakter.');
    if (seen.has(mmid.toUpperCase())) fail('MMID duplikat.');
    seen.add(mmid.toUpperCase());

    const description = values.description;
    if (!description || description.length > 160) fail('Deskripsi wajib, maksimal 160 karakter.');

    const unit = values.unit;
    if (!unit || unit.length > 30) fail('Satuan R22 wajib, maksimal 30 karakter.');

    let sapUnit: string | null = null;
    if (values.sap_unit) {
      if (values.sap_unit.length > 30) fail('Satuan SAP maksimal 30 karakter.');
      sapUnit = values.sap_unit;
    }

    let packSize: string | null = null;
    if (values.pack_size) {
      try {
        const n = decimalUnits(localDecimal(values.pack_size));
        if (n <= 0n) throw Error('Konversi harus lebih besar dari nol.');
        packSize = decimalString(n);
      } catch (e) {
        fail((e as Error).message);
      }
    }

    let quantity: string | null = null;
    if (values.quantity) {
      try {
        quantity = validateCountQuantity(localDecimal(values.quantity), allowsDecimals(unit));
      } catch (e) {
        fail((e as Error).message);
      }
    }

    let aliases = '';
    if (values.aliases) {
      if (values.aliases.length > 500) fail('Alias maksimal 500 karakter.');
      try {
        aliases = normalizeAliases(values.aliases);
      } catch (e) {
        fail((e as Error).message);
      }
    }

    const reason = values.reason || DEFAULT_REASON;
    if (reason.length > 500) fail('Alasan maksimal 500 karakter.');

    return { row, mmid, description, unit, quantity, sapUnit, packSize, aliases, reason };
  });

  return { checksum: createHash('sha256').update(contents).digest('hex'), rows: parsed };
}

export type R22ManualImportResult = {
  batch: string;
  checksum: string;
  count: number;
  materialsCreated: number;
  materialsUnitUpdated: number;
  inventoryInitialized: number;
  inventoryUncounted: number;
  skippedExistingInventory: number;
  replayed: boolean;
  applied: boolean;
};

export async function importR22Manual(contents: string, apply = false): Promise<R22ManualImportResult> {
  const data = parseR22ManualCsv(contents);
  const db = getConsumablesDb();
  const batch = 'r22-manual-' + data.checksum;

  return db.transaction(async (tx) => {
    const [location] = await tx.select().from(locations).where(eq(locations.id, R22_ROOM_ID)).for('update');
    if (!location || !location.active)
      throw new AppError(409, 'Konfigurasi ruang R22 belum tersedia. Jalankan db:migrate terlebih dahulu.');

    const [old] = await tx.select().from(imports).where(eq(imports.id, batch)).for('update');
    if (old) {
      return {
        batch,
        checksum: data.checksum,
        count: data.rows.length,
        materialsCreated: 0,
        materialsUnitUpdated: 0,
        inventoryInitialized: 0,
        inventoryUncounted: 0,
        skippedExistingInventory: 0,
        replayed: true,
        applied: false,
      };
    }

    const existingMaterials = await tx.select().from(materials);
    const byCode = new Map(existingMaterials.map((m) => [m.mmid.toUpperCase(), m]));
    const existingInventory = await tx.select().from(inventory).where(eq(inventory.locationId, R22_ROOM_ID));
    const inventoryByMaterialId = new Map(existingInventory.map((i) => [i.materialId, i]));

    const now = new Date();
    const wibDate = new Date(now.getTime() + 7 * 3600000).toISOString().slice(0, 10);

    let materialsCreated = 0;
    let materialsUnitUpdated = 0;
    let inventoryInitialized = 0;
    let inventoryUncounted = 0;
    let skippedExistingInventory = 0;

    for (const row of data.rows) {
      const existing = byCode.get(row.mmid.toUpperCase());
      if (existing && inventoryByMaterialId.has(existing.id)) {
        skippedExistingInventory++;
        continue;
      }

      let materialId: string;
      let effectiveMmid: string;
      let effectiveDescription: string;
      let effectiveCommonName: string;
      let effectiveUnit: string;
      let effectiveDecimalAllowed: boolean;

      if (!existing) {
        materialId = randomUUID();
        effectiveMmid = row.mmid;
        const sapUnit = row.sapUnit || row.unit;
        const decimalAllowed = allowsDecimals(row.unit);
        const conversionReviewed = sapUnit.toUpperCase() === row.unit.toUpperCase() || Boolean(row.packSize);
        effectiveDescription = row.description;
        effectiveCommonName = '';
        effectiveUnit = row.unit;
        effectiveDecimalAllowed = decimalAllowed;
        materialsCreated++;

        if (apply) {
          await tx.insert(materials).values({
            id: materialId,
            mmid: row.mmid,
            description: row.description,
            commonName: '',
            unit: row.unit,
            sapUnit,
            aliases: row.aliases,
            decimalAllowed,
            conversionReviewed,
            category: '',
            mrpType: '',
            critical: false,
            packSize: row.packSize,
            active: true,
            version: 1,
            sourceBatch: batch,
            sourceDate: wibDate,
            createdAt: now,
            updatedAt: now,
          });
        }
      } else {
        const [locked] = await tx.select().from(materials).where(eq(materials.id, existing.id)).for('update');
        if (!locked.active) throw new AppError(409, `Baris ${row.row}: master ${row.mmid} nonaktif.`);
        materialId = locked.id;
        effectiveMmid = locked.mmid;
        effectiveDescription = locked.description;
        effectiveCommonName = locked.commonName;
        effectiveUnit = row.unit;

        if (locked.unit !== row.unit) {
          const [used] = await tx
            .select({ id: movements.id })
            .from(movements)
            .where(eq(movements.materialId, locked.id))
            .limit(1);
          if (used) {
            throw new AppError(
              409,
              `Baris ${row.row}: satuan R22 ${row.mmid} sudah terkunci oleh transaksi sebelumnya.`,
            );
          }
          const effectiveSapUnit = row.sapUnit || locked.sapUnit || locked.unit;
          const effectivePackSize =
            row.packSize ??
            (effectiveSapUnit.toUpperCase() === row.unit.toUpperCase() ? locked.packSize : null);
          const conversionReviewed =
            effectiveSapUnit.toUpperCase() === row.unit.toUpperCase() || Boolean(effectivePackSize);
          effectiveDecimalAllowed = allowsDecimals(row.unit);
          materialsUnitUpdated++;

          if (apply) {
            await tx
              .update(materials)
              .set({
                unit: row.unit,
                sapUnit: effectiveSapUnit,
                packSize: effectivePackSize,
                ...(row.aliases && !locked.aliases ? { aliases: row.aliases } : {}),
                decimalAllowed: effectiveDecimalAllowed,
                conversionReviewed,
                version: locked.version + 1,
                updatedAt: now,
              })
              .where(eq(materials.id, locked.id));
          }
        } else {
          effectiveDecimalAllowed = locked.decimalAllowed;
          const nextSapUnit = row.sapUnit ?? locked.sapUnit;
          const nextPackSize = row.packSize ?? locked.packSize;
          if (nextSapUnit !== locked.sapUnit || nextPackSize !== locked.packSize) {
            const conversionReviewed =
              nextSapUnit.toUpperCase() === locked.unit.toUpperCase() || Boolean(nextPackSize);
            if (apply) {
              await tx
                .update(materials)
                .set({
                  sapUnit: nextSapUnit,
                  packSize: nextPackSize,
                  conversionReviewed,
                  version: locked.version + 1,
                  updatedAt: now,
                })
                .where(eq(materials.id, locked.id));
            }
          }
        }
      }

      let normalizedQty: string | null = null;
      if (row.quantity !== null) {
        try {
          normalizedQty = validateCountQuantity(row.quantity, effectiveDecimalAllowed);
        } catch (e) {
          throw new AppError(400, `Baris ${row.row}: ${(e as Error).message}`);
        }
      }

      if (normalizedQty === null) {
        inventoryUncounted++;
        if (apply) {
          await tx.insert(inventory).values({
            id: randomUUID(),
            materialId,
            locationId: R22_ROOM_ID,
            rack: '',
            quantity: '0.000000',
            initialized: false,
            active: true,
            version: 1,
          });
        }
      } else {
        inventoryInitialized++;
        if (apply) {
          const invId = randomUUID();
          const moveId = randomUUID();
          await tx.insert(inventory).values({
            id: invId,
            materialId,
            locationId: R22_ROOM_ID,
            rack: '',
            quantity: normalizedQty,
            initialized: true,
            active: true,
            version: 2,
          });
          await tx.insert(movements).values({
            id: moveId,
            inventoryId: invId,
            materialId,
            locationId: R22_ROOM_ID,
            mmid: effectiveMmid,
            description: effectiveDescription,
            commonName: effectiveCommonName,
            unit: effectiveUnit,
            locationName: location.name,
            type: 'opening',
            quantity: normalizedQty,
            balanceAfter: normalizedQty,
            packs: null,
            packSize: null,
            reference: '',
            wo: '',
            job: '',
            reason: row.reason,
            actorId: ACTOR_ID,
            actorName: ACTOR_NAME,
            createdAt: now,
          });
          await tx.insert(audit).values({
            id: randomUUID(),
            actorId: ACTOR_ID,
            actorName: ACTOR_NAME,
            action: 'stock.opening',
            targetId: moveId,
            details: JSON.stringify({
              batch,
              inventoryId: invId,
              quantity: normalizedQty,
              balanceAfter: normalizedQty,
            }),
            createdAt: now,
          });
        }
      }
    }

    if (apply) {
      await tx.insert(imports).values({
        id: batch,
        checksum: data.checksum,
        rowCount: data.rows.length,
        createdAt: now,
      });
      await tx.insert(audit).values({
        id: randomUUID(),
        actorId: ACTOR_ID,
        actorName: ACTOR_NAME,
        action: 'r22.manual-imported',
        targetId: batch,
        details: JSON.stringify({
          checksum: data.checksum,
          count: data.rows.length,
          materialsCreated,
          materialsUnitUpdated,
          inventoryInitialized,
          inventoryUncounted,
          skippedExistingInventory,
        }),
        createdAt: now,
      });
    }

    return {
      batch,
      checksum: data.checksum,
      count: data.rows.length,
      materialsCreated,
      materialsUnitUpdated,
      inventoryInitialized,
      inventoryUncounted,
      skippedExistingInventory,
      replayed: false,
      applied: apply,
    };
  });
}
