import { R22_ROOM_ID } from './room';
import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  AppError,
  allowsDecimals,
  canConsume,
  normalizeHec,
  HEC_PATTERN,
  decimalString,
  decimalUnits,
  validateStockQuantity,
  sapToR22,
  canonicalDocumentPayload,
  type Identity,
  type StockDocument,
  type StockDocumentLine,
  type StockDocumentType,
  type StockLineConflict,
  type DocumentResult,
  type MaterialSearchResult,
} from '@plant/contracts';
import {
  documents,
  documentSequences,
  materials,
  locations,
  inventory,
  movements,
  idempotency,
  audit,
} from './postgres-schema';
import {
  db,
  rows,
  parse,
  positive,
  recordId,
  requireStock,
  scope,
  entry,
  code,
  retryableStockError,
  page,
  search,
  materialSearch,
  matCols,
  moveCols,
  normalize,
} from './support';
import {
  enqueueConsumablesSearch,
  pageByRankedIds,
  scheduleConsumablesSearchFlush,
  searchDocumentIdsViaMeili,
  searchMaterialIdsViaMeili,
  type ConsumablesOutboxItem,
} from './search';

const text = (n: number) => z.string().trim().max(n).default('');
const hec = z
  .string()
  .transform(normalizeHec)
  .refine((v) => HEC_PATTERN.test(v), 'HAC/SAC wajib dengan format XXX-XXX, contoh 452-BU1.');
const qtyLine = z.object({ materialId: recordId, quantity: positive }).strict();
const requester = z
  .object({ name: z.string().trim().min(1).max(100), nik: text(30) })
  .strict()
  .optional();
const header = { hec, wo: text(100), note: text(500), requester };
const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine(
    (v) => Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v,
    'Tanggal tidak valid.',
  )
  .optional();
const pickLine = z.union([
  z
    .object({
      materialId: recordId,
      sapQuantity: positive,
      materialVersion: z.number().int().positive().optional(),
      sapUnit: z.string().trim().min(1).max(30).optional(),
      packSize: positive.optional(),
      r22Unit: z.string().trim().min(1).max(30).optional(),
    })
    .strict(),
  qtyLine.extend({ materialVersion: z.number().int().positive().optional() }),
]);
const schemas = {
  consume: z.object({ ...header, lines: z.array(qtyLine).min(1).max(50) }).strict(),
  return: z.object({ ...header, sourceRef: text(100), lines: z.array(qtyLine).min(1).max(50) }).strict(),
  picklist: z
    .object({
      reservationNo: text(30),
      wo: z.string().trim().min(1).max(100),
      woDescription: text(500),
      equipmentNo: text(100),
      functionalLocation: text(100),
      costCenter: z.string().trim().min(1, 'Cost Center wajib diisi.').max(40),
      requiredDate: date,
      lines: z.array(pickLine).min(1).max(100),
    })
    .strict(),
};
export class DocumentConflict extends AppError {
  constructor(public lines: StockLineConflict[]) {
    super(409, 'Ada baris yang perlu ditinjau. Saldo belum diubah.', 'STOCK_LINE_CONFLICT');
  }
}
const docCols = sql`d.id,d.number,d.type,d.hec,d.wo,d.note,d.channel,d.requester_name AS "requesterName",
  d.requester_nik AS "requesterNik",d.source_ref AS "sourceRef",d.reservation_no AS "reservationNo",
  d.equipment_no AS "equipmentNo",d.functional_location AS "functionalLocation",d.cost_center AS "costCenter",
  to_char(d.required_date,'YYYY-MM-DD') AS "requiredDate",d.line_count AS "lineCount",
  d.actor_id AS "actorId",d.actor_name AS "actorName",d.created_at AS "createdAt"`;
type Tx = Parameters<Parameters<ReturnType<typeof db>['transaction']>[0]>[0];
async function readResult(tx: Tx | ReturnType<typeof db>, id: string): Promise<DocumentResult> {
  const [document] = await rows<StockDocument>(
    tx,
    sql`SELECT ${docCols} FROM stock_documents d WHERE d.id=${id}`,
  );
  const lines = await rows<StockDocumentLine>(
    tx,
    sql`SELECT ${moveCols} FROM stock_movements v WHERE v.document_id=${id} AND v.line_no IS NOT NULL ORDER BY v.line_no`,
  );
  return { document, lines };
}
async function nextSequenceNumber(tx: Tx, type: string, prefix: string, year: number): Promise<string> {
  const [sequence] = await tx
    .insert(documentSequences)
    .values({ type, year, lastValue: 1 })
    .onConflictDoUpdate({
      target: [documentSequences.type, documentSequences.year],
      set: { lastValue: sql`${documentSequences.lastValue} + 1` },
      setWhere: sql`${documentSequences.lastValue} < 999999`,
    })
    .returning({ lastValue: documentSequences.lastValue });
  if (!sequence) throw new AppError(409, 'Kapasitas nomor dokumen tahun ini telah tercapai.');
  return `R22-${prefix}-${year}-${String(sequence.lastValue).padStart(6, '0')}`;
}
export async function createDocument(
  actor: Identity,
  type: StockDocumentType,
  body: unknown,
  key: string | null,
): Promise<DocumentResult> {
  if (!Object.hasOwn(schemas, type)) throw new AppError(400, 'Jenis dokumen tidak valid.');
  requireStock(actor, type === 'consume' ? 'issue' : type === 'return' ? 'return' : 'receive');
  // Check impersonation before schema parsing, including explicitly supplied null/undefined.
  if (body && typeof body === 'object' && Object.hasOwn(body, 'requester') && !canConsume(actor, 'onbehalf'))
    throw new AppError(403, 'Hanya R22 Cashier atau admin yang dapat mengisi peminta lain.');
  const input = {
    ...parse(schemas[type] as z.ZodType<Record<string, unknown>>, body),
    locationId: R22_ROOM_ID,
  } as {
    locationId: string;
    hec?: string;
    wo: string;
    note?: string;
    requester?: { name: string; nik?: string };
    sourceRef?: string;
    reservationNo?: string;
    woDescription?: string;
    equipmentNo?: string;
    functionalLocation?: string;
    costCenter?: string;
    requiredDate?: string;
    lines: Array<{
      materialId: string;
      quantity?: string;
      sapQuantity?: string;
      materialVersion?: number;
      sapUnit?: string;
      packSize?: string;
      r22Unit?: string;
    }>;
  };
  if (!key || !/^[A-Za-z0-9._:-]{8,128}$/.test(key))
    throw AppError.technical(400, 'Idempotency-Key wajib, 8–128 karakter.');
  if (new Set(input.lines.map((l) => l.materialId)).size !== input.lines.length)
    throw new AppError(400, 'Material duplikat dalam dokumen.');
  const hash = createHash('sha256')
    .update(canonicalDocumentPayload({ type, ...input }))
    .digest('hex');
  async function replay(executor: Tx | ReturnType<typeof db>, locked = false) {
    const query = executor
      .select()
      .from(idempotency)
      .where(and(eq(idempotency.actorId, actor.id), eq(idempotency.key, key!)));
    const [old] = locked ? await query.for('update') : await query;
    if (!old) return null;
    if (old.hash !== hash || !old.documentId)
      throw new AppError(409, 'Key sudah digunakan untuk payload berbeda.');
    return { ...(await readResult(executor, old.documentId)), replayed: true };
  }
  const previous = await replay(db());
  if (previous) return previous;
  let created = false;
  try {
    for (let attempt = 0; attempt < 3; attempt++)
      try {
        const result = await db().transaction(async (tx) => {
          const outboxItems: ConsumablesOutboxItem[] = [];
          const [location] = await tx
            .select()
            .from(locations)
            .where(eq(locations.id, input.locationId))
            .for('update');
          if (!location) throw AppError.technical(404, 'Konfigurasi R22 belum tersedia. Jalankan migrasi.');
          const uniqueMaterialIds = Array.from(new Set(input.lines.map((l) => l.materialId))).sort();
          // One round trip per table; ORDER BY keeps a stable lock order (rows are locked after the sort).
          const lockedMaterials = new Map(
            (
              await tx
                .select()
                .from(materials)
                .where(inArray(materials.id, uniqueMaterialIds))
                .orderBy(asc(materials.id))
                .for('update')
            ).map((m) => [m.id, m]),
          );
          if (lockedMaterials.size !== uniqueMaterialIds.length)
            throw new AppError(404, 'MMID tidak ada pada master. Admin perlu menambahkan material.');
          // Location lock also serializes creation of missing inventory rows.
          const stocks = new Map(
            (
              await tx
                .select()
                .from(inventory)
                .where(
                  and(
                    eq(inventory.locationId, input.locationId),
                    inArray(inventory.materialId, uniqueMaterialIds),
                  ),
                )
                .orderBy(asc(inventory.materialId))
                .for('update')
            ).map((i) => [i.materialId, i]),
          );
          const again = await replay(tx, true);
          if (again) return again;

          const converted: Array<{
            quantity: string;
            sapUnit: string | null;
            sapQuantity: string | null;
            packSize: string | null;
            unit: string;
            updateMasterUnit: boolean;
            decimalAllowed: boolean;
          }> = [];
          const conflicts: StockLineConflict[] = [];

          for (const [idx, line] of input.lines.entries()) {
            const m = lockedMaterials.get(line.materialId)!;
            const i = stocks.get(line.materialId);
            let error = '';

            let resolved: {
              quantity: string;
              sapUnit: string | null;
              sapQuantity: string | null;
              packSize: string | null;
              unit: string;
              updateMasterUnit: boolean;
              decimalAllowed: boolean;
            } = {
              quantity: line.quantity || line.sapQuantity || '0',
              sapUnit: null,
              sapQuantity: null,
              packSize: null,
              unit: m.unit,
              updateMasterUnit: false,
              decimalAllowed: m.decimalAllowed,
            };
            if (!location.active || !m.active || (i && !i.active))
              error = 'Material atau daftar stok tidak aktif.';
            else if (!i && type !== 'picklist') error = 'Material belum terdaftar dalam stok R22.';
            else if (i && !i.initialized) error = 'Belum dihitung. Admin perlu mengonfirmasi saldo awal.';
            else if (line.materialVersion !== undefined && line.materialVersion !== m.version)
              error = 'Konfigurasi material berubah. Hapus baris dan pilih ulang material.';
            if (!error) {
              try {
                if (line.sapQuantity) {
                  const hasOverride =
                    line.sapUnit !== undefined || line.packSize !== undefined || line.r22Unit !== undefined;
                  if (hasOverride) {
                    if (!line.sapUnit || !line.packSize)
                      throw new Error('Satuan kemasan SAP dan faktor konversi harus diisi bersamaan.');
                    const targetUnit = line.r22Unit ?? m.unit;
                    const changingR22Unit = targetUnit !== m.unit;
                    if (changingR22Unit) {
                      const [used] = await tx
                        .select({ id: movements.id })
                        .from(movements)
                        .where(eq(movements.materialId, m.id))
                        .limit(1);
                      if (used)
                        error = 'Satuan R22 terkunci setelah transaksi pertama. Muat ulang baris material.';
                    }
                    if (!error) {
                      const targetDecimalAllowed = changingR22Unit
                        ? allowsDecimals(targetUnit)
                        : m.decimalAllowed;
                      resolved = {
                        quantity: sapToR22(line.sapQuantity, {
                          unit: targetUnit,
                          sapUnit: line.sapUnit,
                          packSize: line.packSize,
                          decimalAllowed: targetDecimalAllowed,
                        }),
                        sapUnit: line.sapUnit,
                        sapQuantity: line.sapQuantity,
                        packSize: line.packSize,
                        unit: targetUnit,
                        updateMasterUnit: changingR22Unit,
                        decimalAllowed: targetDecimalAllowed,
                      };
                    }
                  } else if (!m.conversionReviewed)
                    error =
                      'Konversi lama perlu ditinjau admin; gunakan satuan R22 atau isi konversi kemasan.';
                  else
                    resolved = {
                      quantity: sapToR22(line.sapQuantity, m),
                      sapUnit: m.sapUnit,
                      sapQuantity: line.sapQuantity,
                      packSize: m.packSize || '1.000000',
                      unit: m.unit,
                      updateMasterUnit: false,
                      decimalAllowed: m.decimalAllowed,
                    };
                } else {
                  resolved = {
                    quantity: validateStockQuantity(line.quantity!, m.decimalAllowed),
                    sapUnit: null,
                    sapQuantity: null,
                    packSize: null,
                    unit: m.unit,
                    updateMasterUnit: false,
                    decimalAllowed: m.decimalAllowed,
                  };
                }
              } catch (e) {
                throw new AppError(400, `Baris ${idx + 1} (${m.mmid}): ${(e as Error).message}`);
              }
            }
            const q = resolved.quantity;
            if (!error && type === 'consume' && decimalUnits(q) > decimalUnits(i!.quantity))
              error = 'Stok tidak mencukupi.';
            if (!error && type !== 'consume')
              try {
                decimalString(decimalUnits(i?.quantity || '0') + decimalUnits(q));
              } catch {
                throw new AppError(400, `Baris ${idx + 1}: saldo melampaui kapasitas.`);
              }

            converted.push(resolved);
            if (error) {
              conflicts.push({
                lineNo: idx + 1,
                materialId: m.id,
                mmid: m.mmid,
                available: i?.quantity || '0.000000',
                requested: q,
                error,
              });
            }
          }

          if (conflicts.length) throw new DocumentConflict(conflicts);

          const now = new Date(Date.now()),
            year = new Date(now.getTime() + 7 * 3600000).getUTCFullYear();
          const number = await nextSequenceNumber(
            tx,
            type,
            { consume: 'CO', return: 'RO', picklist: 'PL' }[type],
            year,
          );
          const extracted = normalizeHec(input.functionalLocation?.split(/\s/)[0] || '');
          const doc: typeof documents.$inferInsert = {
            id: randomUUID(),
            number,
            type,
            locationId: location.id,
            locationName: location.name,
            hec: type === 'picklist' ? (HEC_PATTERN.test(extracted) ? extracted : '') : input.hec,
            wo: input.wo,
            note: type === 'picklist' ? input.woDescription : input.note,
            channel: input.requester ? 'cashier' : 'self',
            requesterName: input.requester?.name || actor.name,
            requesterNik: input.requester?.nik || '',
            sourceRef: input.sourceRef || '',
            reservationNo: input.reservationNo || '',
            equipmentNo: input.equipmentNo || '',
            functionalLocation: input.functionalLocation || '',
            costCenter: input.costCenter || '',
            requiredDate: input.requiredDate || null,
            lineCount: input.lines.length,
            actorId: actor.id,
            actorName: actor.name,
            createdAt: now,
          };
          await tx.insert(documents).values(doc);

          for (const [idx, line] of input.lines.entries()) {
            const m = lockedMaterials.get(line.materialId)!,
              resolved = converted[idx],
              q = resolved.quantity;
            let i = stocks.get(line.materialId);
            const base = {
              materialId: m.id,
              locationId: location.id,
              mmid: m.mmid,
              description: m.description,
              commonName: m.commonName,
              unit: resolved.unit,
              locationName: location.name,
              packs: null,
              packSize: null,
              reference: doc.reservationNo || doc.sourceRef || '',
              wo: doc.wo || '',
              job: doc.hec || '',
              reason: '',
              actorId: actor.id,
              actorName: actor.name,
              createdAt: now,
              documentId: doc.id,
            };
            if (resolved.updateMasterUnit) {
              await tx
                .update(materials)
                .set({
                  unit: resolved.unit,
                  sapUnit: resolved.sapUnit!,
                  packSize: resolved.packSize,
                  decimalAllowed: resolved.decimalAllowed,
                  conversionReviewed: true,
                  version: m.version + 1,
                  updatedAt: now,
                })
                .where(eq(materials.id, m.id));
              await tx.insert(audit).values(
                entry(actor, 'material.saved', m.id, {
                  source: 'picklist-first-unit',
                  documentId: doc.id,
                  unit: resolved.unit,
                  sapUnit: resolved.sapUnit,
                  packSize: resolved.packSize,
                  decimalAllowed: resolved.decimalAllowed,
                }),
              );
            }
            if (!i) {
              i = {
                id: randomUUID(),
                materialId: m.id,
                locationId: location.id,
                rack: '',
                quantity: '0.000000',
                initialized: true,
                active: true,
                version: 1,
              };
              await tx.insert(inventory).values(i);
              outboxItems.push({ entityType: 'material', entityId: m.id, op: 'upsert' });
              const openingId = randomUUID();
              await tx.insert(movements).values({
                ...base,
                id: openingId,
                inventoryId: i.id,
                type: 'opening',
                quantity: '0.000000',
                balanceAfter: '0.000000',
                reason: `Auto-daftar dari picklist ${number}`,
              });
              await tx.insert(audit).values(
                entry(actor, 'stock.opening', openingId, {
                  documentId: doc.id,
                  inventoryId: i.id,
                  quantity: '0.000000',
                  balanceAfter: '0.000000',
                }),
              );
            }
            const delta = type === 'consume' ? -decimalUnits(q) : decimalUnits(q),
              after = decimalString(decimalUnits(i.quantity) + delta),
              moveId = randomUUID();
            await tx
              .update(inventory)
              .set({ quantity: after, version: i.version + 1 })
              .where(eq(inventory.id, i.id));
            const kind = type === 'consume' ? 'issue' : type === 'picklist' ? 'receipt' : 'return';
            await tx.insert(movements).values({
              ...base,
              id: moveId,
              inventoryId: i.id,
              type: kind,
              lineNo: idx + 1,
              quantity: decimalString(delta),
              balanceAfter: after,
              sapUnit: resolved.sapUnit,
              sapQuantity: resolved.sapQuantity,
              packSize: resolved.packSize,
            });
            await tx.insert(audit).values(
              entry(actor, `stock.${kind}`, moveId, {
                documentId: doc.id,
                inventoryId: i.id,
                before: i.quantity,
                quantity: decimalString(delta),
                balanceAfter: after,
                ...(resolved.sapQuantity
                  ? {
                      sapUnit: resolved.sapUnit,
                      sapQuantity: resolved.sapQuantity,
                      packSize: resolved.packSize,
                    }
                  : {}),
              }),
            );
          }
          await tx
            .insert(idempotency)
            .values({ id: randomUUID(), actorId: actor.id, key: key!, hash, documentId: doc.id });
          await tx
            .insert(audit)
            .values(entry(actor, `document.${type}`, doc.id, { ...doc, lines: input.lines.length }));
          outboxItems.push({ entityType: 'document', entityId: doc.id, op: 'upsert' });
          await enqueueConsumablesSearch(tx, outboxItems);
          const prior =
            type === 'picklist' && doc.reservationNo
              ? await rows<StockDocument>(
                  tx,
                  sql`SELECT ${docCols} FROM stock_documents d WHERE d.type='picklist' AND d.reservation_no=${doc.reservationNo} AND d.id<>${doc.id} AND ${scope(actor, sql`d.location_id`)} ORDER BY d.created_at DESC,d.id DESC LIMIT 50`,
                )
              : [];
          return { ...(await readResult(tx, doc.id)), replayed: false, previousDocuments: prior };
        });
        created = true;
        return result;
      } catch (e) {
        if (code(e) === '23505') {
          const value = await replay(db());
          if (value) return value;
        }
        if (!retryableStockError(e)) throw e;
      }
  } finally {
    if (created) scheduleConsumablesSearchFlush();
  }
  throw new AppError(503, 'Transaksi sedang sibuk. Coba kirim ulang dengan data yang sama.');
}
export async function documentDetail(actor: Identity, id: string) {
  const [item] = await rows<StockDocument>(
    db(),
    sql`SELECT ${docCols} FROM stock_documents d WHERE d.id=${id} AND ${scope(actor, sql`d.location_id`)}`,
  );
  if (!item) throw new AppError(404, 'Dokumen tidak ditemukan.');
  return readResult(db(), id);
}
export function dateConditions(p: URLSearchParams, column: ReturnType<typeof sql>) {
  return ['from', 'to'].flatMap((k) => {
    const v = p.get(k);
    if (!v) return [];
    const checked = date.safeParse(v);
    if (!checked.success) throw new AppError(400, 'Tanggal tidak valid.');
    const d = new Date(v + 'T00:00:00+07:00');
    return [k === 'from' ? sql`${column}>=${d}` : sql`${column}<${new Date(d.getTime() + 86400000)}`];
  });
}
export async function listDocuments(actor: Identity, p: URLSearchParams) {
  const q = (p.get('q') || '').trim();
  if (q.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  const baseConditions = [scope(actor, sql`d.location_id`), ...dateConditions(p, sql`d.created_at`)];
  if (p.get('type')) {
    if (!Object.hasOwn(schemas, p.get('type')!)) throw new AppError(400, 'Jenis dokumen tidak valid.');
    baseConditions.push(sql`d.type=${p.get('type')}`);
  }
  if (p.get('reservationNo')) baseConditions.push(sql`d.reservation_no=${p.get('reservationNo')}`);

  if (q) {
    const parseWibBoundary = (key: 'from' | 'to', plusDay = false) => {
      const v = p.get(key);
      if (!v) return null;
      return new Date(v + 'T00:00:00+07:00').getTime() + (plusDay ? 86_400_000 : 0);
    };
    const ids = await searchDocumentIdsViaMeili(actor, q, {
      type: p.get('type'),
      reservationNo: p.get('reservationNo'),
      fromMs: parseWibBoundary('from'),
      toMs: parseWibBoundary('to', true),
    });
    if (ids !== null) {
      return pageByRankedIds<StockDocument>(
        sql`SELECT ${docCols} FROM stock_documents d`,
        baseConditions,
        sql`d.id`,
        ids,
        p,
      );
    }
  }

  const conditions = [
    ...baseConditions,
    ...search(q, [
      sql`d.number`,
      sql`d.hec`,
      sql`d.wo`,
      sql`d.cost_center`,
      sql`d.reservation_no`,
      sql`d.requester_name`,
      sql`d.actor_name`,
      sql`d.note`,
    ]),
  ];
  return page<StockDocument>(
    sql`SELECT ${docCols},d.created_at AS "cursorSort" FROM stock_documents d`,
    conditions,
    sql`d.created_at`,
    sql`d.id`,
    p,
    true,
  );
}
export async function searchMaterials(actor: Identity, p: URLSearchParams, catalog = false) {
  const location = R22_ROOM_ID;
  requireStock(actor, catalog ? 'receive' : 'read');
  const q = (p.get('q') || '').trim();
  if (!q) return { items: [] };
  if (q.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  const escaped = q.replace(/[\\%_]/g, '\\$&');
  const [l] = await db().select().from(locations).where(eq(locations.id, location));
  if (!l?.active) throw AppError.technical(409, 'Konfigurasi R22 belum tersedia.');

  const meiliIds = await searchMaterialIdsViaMeili(q, {
    inStockOnly: !catalog,
    includeInactive: false,
    limit: 24,
  });
  if (meiliIds !== null) {
    if (!meiliIds.length) return { items: [] };
    const idList = sql.join(
      meiliIds.map((id) => sql`${id}`),
      sql`,`,
    );
    const baseConditions = [sql`m.active`, sql`m.id IN (${idList})`];
    if (!catalog) baseConditions.push(sql`i.active`);
    return {
      items: (
        await rows<MaterialSearchResult>(
          db(),
          sql`SELECT ${matCols},i.id AS "inventoryId",COALESCE(i.rack,'') AS rack,
            COALESCE(i.quantity,0::numeric(18,6)) AS quantity,COALESCE(i.initialized,false) AS initialized,
            COALESCE(i.active,false) AS "inventoryActive"
            FROM materials m LEFT JOIN inventory i ON i.material_id=m.id AND i.location_id=${location}
            WHERE ${sql.join(baseConditions, sql` AND `)}
            ORDER BY array_position(ARRAY[${idList}]::text[], m.id::text) ASC
            LIMIT 8`,
        )
      ).map(normalize),
    };
  }

  const conditions = [sql`m.active`, ...materialSearch(q)];
  if (!catalog) conditions.push(sql`i.active`);
  return {
    items: (
      await rows<MaterialSearchResult>(
        db(),
        sql`SELECT ${matCols},i.id AS "inventoryId",COALESCE(i.rack,'') AS rack,
          COALESCE(i.quantity,0::numeric(18,6)) AS quantity,COALESCE(i.initialized,false) AS initialized,
          COALESCE(i.active,false) AS "inventoryActive"
          FROM materials m LEFT JOIN inventory i ON i.material_id=m.id AND i.location_id=${location}
          WHERE ${sql.join(conditions, sql` AND `)}
          ORDER BY CASE WHEN m.mmid=${q} THEN 0 WHEN m.mmid LIKE ${escaped + '%'} THEN 1
            WHEN m.common_name LIKE ${'%' + escaped + '%'} OR m.aliases LIKE ${'%' + escaped + '%'} THEN 2 ELSE 3 END,
            m.mmid,m.id LIMIT 8`,
      )
    ).map(normalize),
  };
}
export async function hecSuggestions(actor: Identity, q: string) {
  if (q.length > 200) throw new AppError(400, 'Pencarian maksimal 200 karakter.');
  return {
    items: (
      await rows<{ hec: string }>(
        db(),
        sql`SELECT d.hec FROM stock_documents d WHERE ${scope(actor, sql`d.location_id`)} AND d.hec<>'' AND d.hec LIKE ${normalizeHec(q).replace(/[\\%_]/g, '\\$&') + '%'} GROUP BY d.hec ORDER BY MAX(d.created_at) DESC,d.hec LIMIT 8`,
      )
    ).map((v) => v.hec),
  };
}
