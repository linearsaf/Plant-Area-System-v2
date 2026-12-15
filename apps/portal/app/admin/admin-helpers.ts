import {
  appCatalog,
  bagRoles,
  consumablesRoles,
  drawingsRoles,
  drawingsRoleLabels,
  drawingsRoleDescriptions,
  casRoles,
  casRoleLabels,
  casRoleDescriptions,
  type CasAreaId,
  type CasRole,
  type BagRole,
  type ConsumablesRole,
  type DrawingsRole,
  type EquipmentCode,
  type Grant,
} from '@plant/contracts';

import type { SearchIndexName, SearchSettingsConfig } from '@plant/search-core';

export type ManagedUser = {
  id: string;
  name: string;
  email: string;
  position: string;
  active: boolean;
  portalAdmin: boolean;
  mustChangePassword: boolean;
  grants: Grant[];
};

export type ManagedApplication = {
  id: string;
  name: string;
  status: string;
  path?: string | null;
};

export type AuditEvent = {
  id: string;
  actorId: string;
  actorName: string;
  action: string;
  targetId: string;
  details: string;
  createdAt: string;
};

export type AdminTab = 'users' | 'applications' | 'audit' | 'search' | 'yolo';

export type SearchStatusResponse = {
  engineMode: 'active' | 'fallback' | 'disabled';
  circuitOpen: boolean;
  meilisearch: {
    version: string | null;
    databaseSize: number;
    activeTasks: number;
    failedTasks: number;
    indexes: Record<string, { numberOfDocuments: number; isIndexing: boolean }>;
  };
  outbox: {
    consumables: { pending: number; failed: number; oldestCreatedAt: string | null };
    drawings: { pending: number; failed: number; oldestCreatedAt: string | null };
  };
  settings: {
    config: SearchSettingsConfig;
    version: number;
    updatedAt: string | null;
    updatedByName: string | null;
  };
};

export type SearchSandboxResponse = {
  index: SearchIndexName;
  q: string;
  processingTimeMs: number;
  estimatedTotalHits: number;
  hits: Array<Record<string, unknown>>;
};
export type UserStatusFilter = 'all' | 'active' | 'inactive' | 'admin' | 'no-access' | 'must-change';
export type UserAppFilter = 'all' | 'bag-filter' | 'consumables' | 'drawings' | 'compressed-air' | 'none';
export type AuditScope = 'admin' | 'login' | 'all';

export type AccessDraft = {
  bagRole: BagRole | '';
  bagEquipment: EquipmentCode[];
  consumablesRole: ConsumablesRole | '';
  drawingsRole: DrawingsRole | '';
  casRole: CasRole | '';
  /** `'all'` = semua area, termasuk area yang ditambahkan nanti. */
  casAreas: CasAreaId[] | 'all';
};

export const RELEASED_APP_IDS = ['bag-filter', 'consumables', 'drawings', 'compressed-air'] as const;
export type ReleasedAppId = (typeof RELEASED_APP_IDS)[number];

export const BAG_ROLE_LABELS: Record<BagRole, string> = {
  viewer: 'Viewer',
  operator: 'Operator',
  admin: 'Admin aplikasi',
};

export const BAG_ROLE_DESCRIPTIONS: Record<BagRole, string> = {
  viewer: 'Membaca peta umur bag, ringkasan, dan riwayat equipment dalam cakupan.',
  operator: 'Mencatat penggantian bag dan membaca data equipment dalam cakupan.',
  admin: 'Hak operator ditambah audit Bag Filter dan pembatalan catatan penggantian dalam cakupan.',
};

export const CONSUMABLES_ROLE_LABELS: Record<ConsumablesRole, string> = {
  viewer: 'Viewer',
  operator: 'Client (self-service)',
  storekeeper: 'R22 Cashier',
  admin: 'Admin',
};

export const CONSUMABLES_ROLE_DESCRIPTIONS: Record<ConsumablesRole, string> = {
  viewer: 'Membaca stok R22, dokumen, dan riwayat transaksi.',
  operator: 'Mencatat Consume Order dan Return Order sendiri.',
  storekeeper: 'Menerima Picklist SAP, mendaftarkan master baru, dan mencatat order atas nama client.',
  admin: 'Seluruh hak operasional ditambah saldo awal, koreksi stok, master material, dan audit.',
};

export const BAG_ROLE_OPTIONS = bagRoles.map((value) => ({
  value,
  label: BAG_ROLE_LABELS[value],
  description: BAG_ROLE_DESCRIPTIONS[value],
}));

export const CONSUMABLES_ROLE_OPTIONS = consumablesRoles.map((value) => ({
  value,
  label: CONSUMABLES_ROLE_LABELS[value],
  description: CONSUMABLES_ROLE_DESCRIPTIONS[value],
}));

export const DRAWINGS_ROLE_OPTIONS = drawingsRoles.map((value) => ({
  value,
  label: drawingsRoleLabels[value],
  description: drawingsRoleDescriptions[value],
}));

export const CAS_ROLE_OPTIONS = casRoles.map((value) => ({
  value,
  label: casRoleLabels[value],
  description: casRoleDescriptions[value],
}));

const sameAreas = (a: CasAreaId[] | 'all', b: CasAreaId[] | 'all') =>
  a === 'all' || b === 'all' ? a === b : [...a].sort().join(',') === [...b].sort().join(',');

async function parseAdminJson<T>(response: Response, fallbackError: string): Promise<T> {
  const contentType = response.headers.get('content-type') || '';
  if (!contentType.includes('application/json')) {
    throw new Error(response.ok ? fallbackError : 'Layanan sementara tidak tersedia. Coba lagi.');
  }
  let data: Record<string, unknown>;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    throw new Error('Layanan sementara tidak tersedia. Coba lagi.');
  }
  if (!response.ok) {
    throw new Error(typeof data.error === 'string' && data.error ? data.error : fallbackError);
  }
  return data as T;
}

export async function adminGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, { cache: 'no-store', signal });
  return parseAdminJson<T>(response, 'Gagal memuat data.');
}

export async function adminPost<T = { ok: boolean }>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseAdminJson<T>(response, 'Gagal menyimpan.');
}

export async function adminPut<T = { ok: boolean }>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return parseAdminJson<T>(response, 'Gagal menyimpan.');
}

export async function adminYoloGet<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    cache: 'no-store',
    signal,
    headers: { 'X-Plant-Yolo': '1' },
  });
  return parseAdminJson<T>(response, 'Gagal memuat data YOLO.');
}

export async function adminYoloPost<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Plant-Yolo': '1' },
    body: JSON.stringify(body),
  });
  return parseAdminJson<T>(response, 'Operasi YOLO gagal.');
}

export async function adminYoloPatch<T = Record<string, unknown>>(path: string, body: unknown): Promise<T> {
  const response = await fetch(`/api/admin/${path}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', 'X-Plant-Yolo': '1' },
    body: JSON.stringify(body),
  });
  return parseAdminJson<T>(response, 'Operasi YOLO gagal.');
}

export function appDisplayName(appId: string, applications?: readonly ManagedApplication[]): string {
  const fromCatalog = appCatalog.find((a) => a.id === appId);
  if (fromCatalog) return fromCatalog.name;
  const fromApps = applications?.find((a) => a.id === appId);
  return fromApps?.name || appId;
}

const SHORT_APP_NAMES: Record<ReleasedAppId, string> = {
  'bag-filter': 'Bag Filter',
  consumables: 'R22',
  drawings: 'Drawing',
  'compressed-air': 'CAS',
};

export type GrantSummaryItem = {
  appId: ReleasedAppId;
  shortAppName: string;
  roleLabel: string;
  detail: string;
  disabled: boolean;
};

export function summarizeUserGrants(
  user: ManagedUser,
  appStatusMap: Record<string, string> = {},
): GrantSummaryItem[] {
  const items: GrantSummaryItem[] = [];
  const bf = user.grants.find((g) => g.appId === 'bag-filter');
  if (bf) {
    items.push({
      appId: 'bag-filter',
      shortAppName: SHORT_APP_NAMES['bag-filter'],
      roleLabel: BAG_ROLE_LABELS[bf.role] || bf.role,
      detail: `${bf.equipment.length} eq`,
      disabled: appStatusMap['bag-filter'] === 'disabled',
    });
  }
  const r22 = user.grants.find((g) => g.appId === 'consumables');
  if (r22) {
    items.push({
      appId: 'consumables',
      shortAppName: SHORT_APP_NAMES.consumables,
      roleLabel: CONSUMABLES_ROLE_LABELS[r22.role] || r22.role,
      detail: '',
      disabled: appStatusMap.consumables === 'disabled',
    });
  }
  const drw = user.grants.find((g) => g.appId === 'drawings');
  if (drw) {
    items.push({
      appId: 'drawings',
      shortAppName: SHORT_APP_NAMES.drawings,
      roleLabel: drawingsRoleLabels[drw.role] || drw.role,
      detail: '',
      disabled: appStatusMap.drawings === 'disabled',
    });
  }
  const cas = user.grants.find((g) => g.appId === 'compressed-air');
  if (cas) {
    items.push({
      appId: 'compressed-air',
      shortAppName: SHORT_APP_NAMES['compressed-air'],
      roleLabel: casRoleLabels[cas.role] || cas.role,
      detail: cas.areas === 'all' ? 'semua area' : `${cas.areas.length} area`,
      disabled: appStatusMap['compressed-air'] === 'disabled',
    });
  }
  return items;
}

export function draftFromUser(user: ManagedUser): AccessDraft {
  const bf = user.grants.find((g) => g.appId === 'bag-filter');
  const r22 = user.grants.find((g) => g.appId === 'consumables');
  const drw = user.grants.find((g) => g.appId === 'drawings');
  const cas = user.grants.find((g) => g.appId === 'compressed-air');
  return {
    bagRole: bf?.role ?? '',
    bagEquipment: bf ? [...bf.equipment].sort() : [],
    consumablesRole: r22?.role ?? '',
    drawingsRole: drw?.role ?? '',
    casRole: cas?.role ?? '',
    casAreas: cas ? (cas.areas === 'all' ? 'all' : [...cas.areas].sort()) : 'all',
  };
}

export type AccessDraftDiff = {
  changedApps: ReleasedAppId[];
  revokedApps: ReleasedAppId[];
  bagEquipmentError: string;
  casAreasError: string;
  isDirty: boolean;
  isValid: boolean;
};

export function diffAccessDraft(user: ManagedUser, draft: AccessDraft): AccessDraftDiff {
  const baseline = draftFromUser(user);
  const changedApps: ReleasedAppId[] = [];
  const revokedApps: ReleasedAppId[] = [];

  const bagSame =
    baseline.bagRole === draft.bagRole &&
    [...baseline.bagEquipment].sort().join(',') === [...draft.bagEquipment].sort().join(',');
  if (!bagSame) {
    changedApps.push('bag-filter');
    if (baseline.bagRole && !draft.bagRole) revokedApps.push('bag-filter');
  }

  if (baseline.consumablesRole !== draft.consumablesRole) {
    changedApps.push('consumables');
    if (baseline.consumablesRole && !draft.consumablesRole) revokedApps.push('consumables');
  }

  if (baseline.drawingsRole !== draft.drawingsRole) {
    changedApps.push('drawings');
    if (baseline.drawingsRole && !draft.drawingsRole) revokedApps.push('drawings');
  }

  if (
    baseline.casRole !== draft.casRole ||
    (draft.casRole && !sameAreas(baseline.casAreas, draft.casAreas))
  ) {
    changedApps.push('compressed-air');
    if (baseline.casRole && !draft.casRole) revokedApps.push('compressed-air');
  }

  const bagEquipmentError =
    draft.bagRole && draft.bagEquipment.length === 0
      ? 'Pilih minimal satu equipment untuk akses Bag Filter.'
      : '';
  const casAreasError =
    draft.casRole && draft.casAreas !== 'all' && draft.casAreas.length === 0
      ? 'Pilih minimal satu area untuk akses Compressed Air Supply.'
      : '';

  return {
    changedApps,
    revokedApps,
    bagEquipmentError,
    casAreasError,
    isDirty: changedApps.length > 0,
    isValid: !bagEquipmentError && !casAreasError,
  };
}

export function filterUsers(
  users: readonly ManagedUser[],
  {
    query = '',
    statusFilter = 'all',
    appFilter = 'all',
  }: {
    query?: string;
    statusFilter?: UserStatusFilter;
    appFilter?: UserAppFilter;
  },
): ManagedUser[] {
  const needle = query.trim().toLowerCase();
  return users.filter((u) => {
    if (statusFilter === 'active' && !u.active) return false;
    if (statusFilter === 'inactive' && u.active) return false;
    if (statusFilter === 'admin' && !u.portalAdmin) return false;
    if (statusFilter === 'no-access' && !(u.active && u.grants.length === 0)) return false;
    if (statusFilter === 'must-change' && !(u.active && u.mustChangePassword)) return false;

    if (appFilter === 'none' && u.grants.length > 0) return false;
    if (appFilter !== 'all' && appFilter !== 'none' && !u.grants.some((g) => g.appId === appFilter)) {
      return false;
    }

    if (!needle) return true;
    const grantSearch = u.grants
      .map((g) => {
        if (g.appId === 'bag-filter') {
          return `bag filter ${BAG_ROLE_LABELS[g.role]} ${g.role} ${g.equipment.join(' ')}`;
        }
        if (g.appId === 'consumables') {
          return `consumable room r22 ${CONSUMABLES_ROLE_LABELS[g.role]} ${g.role}`;
        }
        if (g.appId === 'compressed-air') {
          return `compressed air supply cas ${casRoleLabels[g.role]} ${g.role}`;
        }
        return `drawing database ${drawingsRoleLabels[g.role]} ${g.role}`;
      })
      .join(' ');
    const haystack = `${u.name} ${u.email} ${u.position} ${grantSearch}`.toLowerCase();
    return haystack.includes(needle);
  });
}

export type AdminKpis = {
  total: number;
  active: number;
  inactive: number;
  portalAdmins: number;
  noAccessActive: number;
  mustChangeActive: number;
};

export function computeAdminKpis(users: readonly ManagedUser[]): AdminKpis {
  let active = 0;
  let inactive = 0;
  let portalAdmins = 0;
  let noAccessActive = 0;
  let mustChangeActive = 0;
  for (const u of users) {
    if (u.active) {
      active++;
      if (u.grants.length === 0) noAccessActive++;
      if (u.mustChangePassword) mustChangeActive++;
    } else {
      inactive++;
    }
    if (u.portalAdmin) portalAdmins++;
  }
  return {
    total: users.length,
    active,
    inactive,
    portalAdmins,
    noAccessActive,
    mustChangeActive,
  };
}

const UPPER_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const LOWER_CHARS = 'abcdefghijkmnpqrstuvwxyz';
const DIGIT_CHARS = '23456789';
const SYMBOL_CHARS = '!@#$%&*-_';
const ALL_PASSWORD_CHARS = UPPER_CHARS + LOWER_CHARS + DIGIT_CHARS + SYMBOL_CHARS;

function randomIndex(max: number): number {
  const buf = new Uint32Array(1);
  const limit = Math.floor(0x1_0000_0000 / max) * max;
  while (true) {
    globalThis.crypto.getRandomValues(buf);
    if (buf[0] < limit) return buf[0] % max;
  }
}

export function generateTemporaryPassword(length = 16): string {
  const targetLength = Math.max(12, Math.min(128, Math.trunc(length)));
  const chars = [
    UPPER_CHARS[randomIndex(UPPER_CHARS.length)],
    LOWER_CHARS[randomIndex(LOWER_CHARS.length)],
    DIGIT_CHARS[randomIndex(DIGIT_CHARS.length)],
    SYMBOL_CHARS[randomIndex(SYMBOL_CHARS.length)],
  ];
  while (chars.length < targetLength) {
    chars.push(ALL_PASSWORD_CHARS[randomIndex(ALL_PASSWORD_CHARS.length)]);
  }
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomIndex(i + 1);
    const tmp = chars[i];
    chars[i] = chars[j];
    chars[j] = tmp;
  }
  return chars.join('');
}

export function buildCredentialCopyText(name: string, email: string, password: string): string {
  return [
    `Akun TQ-CMMS · ${name}`,
    `Email: ${email}`,
    `Password sementara: ${password}`,
    'Wajib mengganti password saat login pertama.',
  ].join('\n');
}

export const AUDIT_ACTION_LABELS: Record<string, string> = {
  'user.created': 'Membuat pengguna baru',
  'user.profile_updated': 'Memperbarui profil',
  'user.access_updated': 'Mengubah status & admin sistem',
  'grant.updated': 'Mengubah hak akses aplikasi',
  'user.password_reset': 'Mereset password sementara',
  'user.password_changed': 'Mengganti password sendiri',
  'application.status_updated': 'Mengubah status aplikasi',
  'session.login': 'Masuk ke TQ-CMMS',
  'bootstrap.created': 'Inisialisasi admin bootstrap',
  'yolo.user.deleted': 'Hapus pengguna permanen (YOLO)',
  'yolo.user.updated': 'Edit paksa pengguna (YOLO)',
  'yolo.sessions.revoked': 'Cabut sesi pengguna (YOLO)',
  'yolo.login_attempts.cleared': 'Reset lock login (YOLO)',
  'yolo.sessions.pruned': 'Bersihkan sesi kedaluwarsa (YOLO)',
  'yolo.table.updated': 'Edit baris Workbench (YOLO)',
  'yolo.table.deleted': 'Hapus baris Workbench (YOLO)',
};

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] || action;
}

export function formatAuditTarget(
  event: Pick<AuditEvent, 'action' | 'targetId'>,
  users: readonly ManagedUser[],
  applications: readonly ManagedApplication[] = [],
): string {
  if (event.action === 'application.status_updated') {
    return appDisplayName(event.targetId, applications);
  }
  const foundUser = users.find((u) => u.id === event.targetId);
  if (foundUser) return foundUser.name;
  return event.targetId;
}

export function roleLabelForApp(appId: string, role: string): string {
  if (appId === 'bag-filter' && role in BAG_ROLE_LABELS) return BAG_ROLE_LABELS[role as BagRole];
  if (appId === 'consumables' && role in CONSUMABLES_ROLE_LABELS)
    return CONSUMABLES_ROLE_LABELS[role as ConsumablesRole];
  if (appId === 'drawings' && role in drawingsRoleLabels) return drawingsRoleLabels[role as DrawingsRole];
  if (appId === 'compressed-air' && role in casRoleLabels) return casRoleLabels[role as CasRole];
  return role;
}

export function formatAuditDetails(
  event: Pick<AuditEvent, 'action' | 'details'>,
  applications: readonly ManagedApplication[] = [],
): string {
  let parsed: Record<string, unknown> | null = null;
  if (event.details) {
    try {
      const raw: unknown = JSON.parse(event.details);
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        parsed = raw as Record<string, unknown>;
      }
    } catch {
      return event.details;
    }
  }
  if (!parsed) return '';

  if (event.action === 'grant.updated') {
    const grant = parsed.grant as { appId?: unknown; role?: unknown; equipment?: unknown } | null | undefined;
    const appId =
      typeof parsed.appId === 'string'
        ? parsed.appId
        : grant && typeof grant.appId === 'string'
          ? grant.appId
          : 'bag-filter';
    const appName = appDisplayName(appId, applications);
    if (!grant) return `${appName}: akses dicabut`;
    const role = typeof grant.role === 'string' ? roleLabelForApp(appId, grant.role) : '';
    const eq =
      Array.isArray(grant.equipment) && grant.equipment.length ? ` (${grant.equipment.join(', ')})` : '';
    return `${appName}: ${role}${eq}`;
  }

  if (event.action === 'user.access_updated') {
    const activeText = typeof parsed.active === 'boolean' ? (parsed.active ? 'Aktif' : 'Nonaktif') : '';
    const adminText =
      typeof parsed.portalAdmin === 'boolean' ? `Admin sistem: ${parsed.portalAdmin ? 'Ya' : 'Tidak'}` : '';
    return [activeText ? `Status: ${activeText}` : '', adminText].filter(Boolean).join(' · ');
  }

  if (event.action === 'user.created') {
    return typeof parsed.email === 'string' && parsed.email ? `Email: ${parsed.email}` : '';
  }

  if (event.action === 'user.profile_updated') {
    const name = typeof parsed.name === 'string' ? parsed.name : '';
    const position = typeof parsed.position === 'string' ? parsed.position : '';
    if (!name && !position) return '';
    return position ? `${name} · ${position}` : name;
  }

  if (event.action === 'application.status_updated') {
    if (parsed.status === 'active') return 'Status: Aktif';
    if (parsed.status === 'disabled') return 'Status: Nonaktif';
    return typeof parsed.status === 'string' ? `Status: ${parsed.status}` : '';
  }

  if (event.action === 'user.password_reset') {
    return 'Sesi dicabut · Wajib ganti password';
  }
  if (event.action === 'user.password_changed') {
    return 'Password diperbarui pengguna';
  }
  if (event.action === 'session.login') {
    return 'Masuk ke TQ-CMMS';
  }

  const keys = Object.keys(parsed);
  if (!keys.length) return '';
  return JSON.stringify(parsed);
}
