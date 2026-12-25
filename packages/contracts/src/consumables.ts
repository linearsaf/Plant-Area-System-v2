import type { Identity } from './index';

// Storage compatibility only. R22 is a single stock pool, never a user-selected scope.
export const R22_ROOM_ID = '00000000-0000-4000-8000-000000000022';

export const consumablesRoles = ['viewer', 'operator', 'storekeeper', 'admin'] as const;
export type ConsumablesRole = (typeof consumablesRoles)[number];
export type ConsumablesGrant = { appId: 'consumables'; role: ConsumablesRole };
export type StockAction = 'read' | 'issue' | 'return' | 'receive' | 'onbehalf' | 'manage' | 'audit';
export function canConsume(actor: Identity, action: StockAction) {
  if (!['read', 'issue', 'return', 'receive', 'onbehalf', 'manage', 'audit'].includes(action)) return false;
  if (actor.mustChangePassword) return false;
  const g = actor.grants.find((v) => v.appId === 'consumables');
  if (!g || !consumablesRoles.includes(g.role)) return false;
  if (g.role === 'admin') return true;
  if (action === 'read') return true;
  if (action === 'issue' || action === 'return') return g.role === 'operator' || g.role === 'storekeeper';
  return (action === 'receive' || action === 'onbehalf') && g.role === 'storekeeper';
}
const SCALE = 1_000_000n;
const MAX = 999_999_999_999_999_999n;
export function decimalUnits(value: unknown, signed = false): bigint {
  if (
    typeof value !== 'string' ||
    !(signed ? /^-?\d{1,12}(\.\d{1,6})?$/ : /^\d{1,12}(\.\d{1,6})?$/).test(value)
  )
    throw new Error('Jumlah harus berupa desimal, maksimal 12 digit dan 6 angka pecahan.');
  const negative = value.startsWith('-');
  const [whole, fraction = ''] = value.replace('-', '').split('.');
  const units = BigInt(whole) * SCALE + BigInt(fraction.padEnd(6, '0'));
  if (units > MAX) throw new Error('Jumlah melampaui kapasitas.');
  return negative ? -units : units;
}
export function decimalString(units: bigint): string {
  if (units > MAX || units < -MAX) throw new Error('Jumlah melampaui kapasitas.');
  const n = units < 0 ? -units : units;
  return `${units < 0 ? '-' : ''}${n / SCALE}.${String(n % SCALE).padStart(6, '0')}`;
}
export function localDecimal(value: string) {
  return value.trim().replace(',', '.');
}
export function formatQuantity(value: string): string {
  const [whole, fraction] = decimalString(decimalUnits(value, true)).split('.');
  return (
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') +
    (fraction.replace(/0+$/, '') ? ',' + fraction.replace(/0+$/, '') : '')
  );
}
export type Material = {
  id: string;
  mmid: string;
  description: string;
  commonName: string;
  unit: string;
  sapUnit: string;
  aliases: string;
  decimalAllowed: boolean;
  conversionReviewed: boolean;
  unitLocked?: boolean;
  inStock?: boolean;
  category: string;
  mrpType: string;
  critical: boolean;
  packSize: string | null;
  active: boolean;
  version: number;
  sourceBatch: string | null;
  sourceDate: string | null;
};
export type InventoryItem = Material & {
  inventoryId: string;
  rack: string;
  quantity: string;
  initialized: boolean;
  inventoryActive: boolean;
  inventoryVersion: number;
};
export type InventoryCounts = {
  all: number;
  available: number;
  empty: number;
  uncounted: number;
  critical: number;
};
export const inventorySorts = ['mmid_asc', 'name_asc', 'qty_asc', 'qty_desc'] as const;
export type InventorySort = (typeof inventorySorts)[number];
export function cleanMaterialText(value: string | null | undefined): string {
  return (
    value
      ?.trim()
      .replace(/^komponen\s*\/\s*material\s*:\s*/i, '')
      .trim() || ''
  );
}
export function formatMaterialDisplay(material: {
  commonName?: string | null;
  description?: string | null;
}): { title: string; spec: string } {
  const common = cleanMaterialText(material.commonName);
  const desc = cleanMaterialText(material.description);
  const title = common || desc;
  const normalize = (s: string) => s.replace(/\s+/g, ' ').toLowerCase();
  if (!common || !desc || normalize(common) === normalize(desc)) {
    return { title, spec: '' };
  }
  return { title, spec: desc };
}
export type StockAvailabilityStatus = {
  code: 'inactive' | 'uncounted' | 'critical' | 'empty' | 'available';
  label: 'Nonaktif' | 'Belum dihitung' | 'Kritis stok nol' | 'Stok nol' | 'Tersedia';
  tone: 'neutral' | 'orange' | 'danger' | 'success';
};
export function resolveStockStatus(
  item: Pick<InventoryItem, 'active' | 'inventoryActive' | 'initialized' | 'quantity' | 'critical'>,
): StockAvailabilityStatus {
  if (!item.active || !item.inventoryActive) {
    return { code: 'inactive', label: 'Nonaktif', tone: 'neutral' };
  }
  if (!item.initialized) {
    return { code: 'uncounted', label: 'Belum dihitung', tone: 'orange' };
  }
  if (decimalUnits(item.quantity) === 0n) {
    return item.critical
      ? { code: 'critical', label: 'Kritis stok nol', tone: 'danger' }
      : { code: 'empty', label: 'Stok nol', tone: 'orange' };
  }
  return { code: 'available', label: 'Tersedia', tone: 'success' };
}
export const movementTypes = ['opening', 'receipt', 'issue', 'return', 'adjustment'] as const;
export type Movement = {
  id: string;
  materialId: string;
  mmid: string;
  description: string;
  unit: string;
  type: (typeof movementTypes)[number];
  documentId?: string | null;
  lineNo?: number | null;
  commonName?: string | null;
  sapUnit?: string | null;
  sapQuantity?: string | null;
  quantity: string;
  balanceAfter: string;
  packs: number | null;
  packSize: string | null;
  reference: string;
  wo: string;
  job: string;
  reason: string;
  actorId: string;
  actorName: string;
  createdAt: string;
};

export const R22_COST_CENTERS = [
  { code: '10410', description: 'TQ-RME Limestone' },
  { code: '10430', description: 'TQ-RME Clay' },
  { code: '10440', description: 'TQ-Clay for Sale' },
  { code: '20410', description: 'TQ-RMP Limestone Clay Mix' },
  { code: '29400', description: 'TQ-Quarry Transportation of Limestone' },
  { code: '30410', description: 'TQ1-Raw Meal Preparation' },
  { code: '30420', description: 'TQ2-Raw Meal Preparation' },
  { code: '40410', description: 'TQ1-Clinker Production' },
  { code: '40420', description: 'TQ2-Clinker Production' },
  { code: '50410', description: 'TQ1-Cement Grinding' },
  { code: '50420', description: 'TQ2-Cement Grinding' },
  { code: '60400', description: 'TQ-Packhouse' },
  { code: '60460', description: 'TQ-Jetty' },
  { code: '73005', description: 'TQ-Waterway Distribution' },
  { code: '91035', description: 'TQ-Community Relations (Tuban)' },
  { code: 'C0400', description: 'TQ-Production Management / Plant Mgt' },
  { code: 'C0402', description: 'TQ-Process Engineering / Plant Mgt' },
  { code: 'D0400', description: 'TQ-Plant Admin Services/GPS' },
  { code: 'D0401', description: 'TQ-Environment & Quality' },
  { code: 'D0402', description: 'TQ-Occupational Healthy Safety' },
  { code: 'F0400', description: 'TQ-Parts & Supplies Management' },
  { code: 'G0420', description: 'TQ-Mechanical/Plant Maintenance&Worksho' },
  { code: 'G0430', description: 'TQ-Electrical/Plant Maintenance-Worksho' },
  { code: 'G0440', description: 'TQ-Reliability/Plnt Maintenance-Worksho' },
  { code: 'H0400', description: 'TQ-Laboratory/Quality Control Lab.' },
  { code: 'J0400', description: 'TQ-Inbound Transport From Jetty to Stora' },
  { code: 'K0410', description: 'TQ1-Gypsum, Additive Prep. & Handling' },
  { code: 'K0420', description: 'TQ2-Gypsum, Additive Prep. & Handling' },
  { code: 'L0410', description: 'TQ1-Traditional Fuel Prep & Handling' },
  { code: 'L0420', description: 'TQ2-Traditional Fuel Prep & Handling' },
  { code: 'M0400', description: 'TQ-Compress Air-Pum' },
  { code: 'V0410', description: 'TQ1-Alt Fuel CO-Processing' },
  { code: 'V0411', description: 'TQ1-Alt Fuel Storage & Handling' },
  { code: 'V0420', description: 'TQ2-Alt Fuel CO-Processing' },
  { code: 'V0421', description: 'TQ2-Alt Fuel Storage & Handling' },
  { code: 'X0401', description: 'TQ1-Corrective Preparation & Handling.' },
  { code: 'X0402', description: 'TQ2-Corrective Preparation & Handling.' },
  { code: 'X0403', description: 'TQ1-Alt Raw Mat CO-Processing' },
  { code: 'X0404', description: 'TQ2-Alt Raw Mat CO-Processing' },
  { code: 'X0405', description: 'TQ1-Alt Raw Mat Storage & handling' },
  { code: 'X0406', description: 'TQ2-Alt Raw Mat Storage & handling' },
  { code: '10450', description: 'TQ-Limestone for Sale' },
  { code: '10451', description: 'TQ-Dolomite for Sale' },
] as const;
export type R22CostCenter = (typeof R22_COST_CENTERS)[number];
export function costCenterLabel(code: string | null | undefined): string {
  const v = (code || '').trim();
  if (!v) return '';
  const found = R22_COST_CENTERS.find((item) => item.code === v);
  return found ? `${found.code} · ${found.description}` : v;
}
export const HEC_PATTERN = /^[A-Z0-9]{3}-[A-Z0-9]{3}$/;
export function normalizeHec(value: string) {
  return value.trim().toUpperCase().replace(/^TQ\./, '');
}
export const R22_LOCAL_MMID_PREFIX = 'R22-LOC-';
export function formatNextLocalMmid(existingMmids: Iterable<string>): string {
  let max = 0;
  for (const raw of existingMmids) {
    const match = /^R22-LOC-(\d+)$/i.exec(raw.trim());
    if (!match) continue;
    const n = Number(match[1]);
    if (Number.isSafeInteger(n) && n > max) max = n;
  }
  return `${R22_LOCAL_MMID_PREFIX}${String(max + 1).padStart(4, '0')}`;
}
export const COUNT_UNITS = [
  'EA',
  'PC',
  'PCS',
  'KALENG',
  'KLG',
  'SET',
  'BH',
  'BUAH',
  'UNIT',
  'ROL',
  'ROLL',
  'CAN',
  'TBE',
  'TUBE',
  'BTL',
  'BOTOL',
  'BOX',
  'DUS',
  'LUSIN',
  'KODI',
  'GROS',
  'RIM',
  'BAL',
  'PAK',
  'PACK',
  'PAIL',
  'DRUM',
  'SAK',
  'ZAK',
  'LBR',
  'LEMBAR',
] as const;
export const R22_SAP_UNIT_PRESETS = [
  { code: 'BOX', label: 'Box / Kotak' },
  { code: 'DUS', label: 'Dus / Karton' },
  { code: 'LUSIN', label: 'Lusin (12)' },
  { code: 'KODI', label: 'Kodi (20)' },
  { code: 'GROS', label: 'Gros (144)' },
  { code: 'RIM', label: 'Rim (500)' },
  { code: 'BAL', label: 'Bal' },
  { code: 'PACK', label: 'Pack' },
  { code: 'PAIL', label: 'Pail' },
  { code: 'DRUM', label: 'Drum' },
  { code: 'SAK', label: 'Sak' },
  { code: 'SET', label: 'Set' },
  { code: 'ROL', label: 'Roll' },
  { code: 'EA', label: 'Each (EA)' },
  { code: 'PCS', label: 'Pieces (PCS)' },
  { code: 'KALENG', label: 'Kaleng' },
  { code: 'KG', label: 'Kilogram (KG)' },
  { code: 'L', label: 'Liter (L)' },
  { code: 'M', label: 'Meter (M)' },
] as const;
export const R22_SAP_UNIT_CHIPS = ['BOX', 'DUS', 'LUSIN', 'KODI', 'GROS', 'RIM', 'BAL', 'EA', 'PCS'] as const;
export const R22_RETAIL_UNIT_PRESETS = [
  { code: 'EA', label: 'Each (EA)' },
  { code: 'PCS', label: 'Pieces (PCS)' },
  { code: 'KALENG', label: 'Kaleng' },
  { code: 'BTL', label: 'Botol' },
  { code: 'TBE', label: 'Tube' },
  { code: 'SET', label: 'Set' },
  { code: 'ROL', label: 'Roll' },
  { code: 'LBR', label: 'Lembar' },
  { code: 'KG', label: 'Kilogram (KG)' },
  { code: 'L', label: 'Liter (L)' },
  { code: 'M', label: 'Meter (M)' },
] as const;
export const R22_RETAIL_UNIT_CHIPS = ['EA', 'PCS', 'KALENG', 'KG', 'L', 'M'] as const;
export const R22_STANDARD_UNIT_FACTORS = {
  LUSIN: '12',
  KODI: '20',
  GROS: '144',
  RIM: '500',
} as const;
export function standardUnitFactor(sapUnit: string, r22Unit: string): string | null {
  const sap = sapUnit.trim().toUpperCase();
  const r22 = r22Unit.trim().toUpperCase();
  if (!sap || !r22 || sap === r22 || allowsDecimals(r22)) return null;
  return R22_STANDARD_UNIT_FACTORS[sap as keyof typeof R22_STANDARD_UNIT_FACTORS] ?? null;
}
export function allowsDecimals(unit: string) {
  return !(COUNT_UNITS as readonly string[]).includes(unit.trim().toUpperCase());
}
export function normalizeAliases(value: string) {
  const result: string[] = [];
  for (const raw of value.split(',')) {
    const alias = raw.trim();
    if (!alias) continue;
    if (alias.length > 40) throw Error('Setiap alias maksimal 40 karakter.');
    if (!result.some((v) => v.toLocaleLowerCase() === alias.toLocaleLowerCase())) result.push(alias);
  }
  if (result.length > 10) throw Error('Maksimal 10 alias per material.');
  return result.join(', ');
}
export function validateCountQuantity(value: string, decimalAllowed: boolean) {
  const units = decimalUnits(value);
  if (!decimalAllowed && units % SCALE !== 0n) throw Error('Material ini hanya menerima jumlah bulat.');
  return decimalString(units);
}
export function validateStockQuantity(value: string, decimalAllowed: boolean) {
  const units = decimalUnits(value);
  if (units <= 0n) throw Error('Jumlah harus lebih besar dari nol.');
  if (!decimalAllowed && units % SCALE !== 0n) throw Error('Material ini hanya menerima jumlah bulat.');
  return decimalString(units);
}
export function sapToR22(
  value: string,
  material: Pick<Material, 'unit' | 'sapUnit' | 'packSize' | 'decimalAllowed'>,
) {
  const input = decimalUnits(value);
  if (input <= 0n) throw Error('Jumlah SAP harus lebih besar dari nol.');
  const factor =
    material.packSize ??
    (material.sapUnit.trim().toUpperCase() === material.unit.trim().toUpperCase() ? '1' : null);
  if (!factor) throw Error('Konversi SAP belum diatur. Gunakan input satuan R22 atau hubungi admin.');
  const product = input * decimalUnits(factor);
  if (product % SCALE !== 0n)
    throw Error('Hasil konversi melebihi enam desimal. Gunakan satuan R22 atau perbaiki konversi.');
  return validateStockQuantity(decimalString(product / SCALE), material.decimalAllowed);
}
export const stockDocumentLabels = {
  consume: 'Consume Order',
  return: 'Return Order',
  picklist: 'Penerimaan Picklist',
} as const;
export type StockDocumentType = keyof typeof stockDocumentLabels;
export const stockDocumentChannels = ['self', 'cashier'] as const;
export type StockDocument = {
  id: string;
  number: string;
  type: StockDocumentType;
  hec: string;
  wo: string;
  note: string;
  channel: (typeof stockDocumentChannels)[number];
  requesterName: string;
  requesterNik: string;
  sourceRef: string;
  reservationNo: string;
  equipmentNo: string;
  functionalLocation: string;
  costCenter: string;
  requiredDate: string | null;
  lineCount: number;
  actorId: string;
  actorName: string;
  createdAt: string;
};
export type StockDocumentLine = Movement & { documentId: string; lineNo: number };
export type DocumentResult = {
  document: StockDocument;
  lines: StockDocumentLine[];
  replayed?: boolean;
  previousDocuments?: StockDocument[];
};
export type StockLineConflict = {
  lineNo: number;
  materialId: string;
  mmid: string;
  available: string;
  requested: string;
  error: string;
};
export type MaterialSearchResult = Material & {
  inventoryId: string | null;
  rack: string;
  quantity: string;
  initialized: boolean;
  inventoryActive: boolean;
};
export function canonicalDocumentPayload(value: Record<string, unknown>): string {
  const canonical = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(canonical);
    if (v && typeof v === 'object')
      return Object.fromEntries(
        Object.entries(v)
          .filter(([, x]) => x !== undefined)
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([k, x]) => [k, canonical(x)]),
      );
    return v;
  };
  return JSON.stringify(canonical(value));
}
export type StockDashboard = {
  operational: number;
  available: number;
  empty: number;
  criticalEmpty: number;
  uncounted: number;
  year: number;
  currentYear: number;
  series: {
    quarter: number;
    opening: number;
    consume: number;
    return: number;
    picklist: number;
    adjustment: number;
  }[];
  legacyMovementCount: number;
  recent: StockDocument[];
};
