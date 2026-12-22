import {
  requestStatusLabels,
  stockDocumentLabels,
  type RequestStatus,
  type StockDocument,
} from '@plant/contracts';

export type QuickSearchDrawingItem = {
  id: string;
  number: string | null;
  title: string | null;
  hac: string;
  otherHacs?: string[];
  disciplineName?: string | null;
  releasedRevisionNo?: string | null;
  currentRevisionNo?: string | null;
  hasReleased?: boolean;
  workStatus?: string | null;
};

export type QuickSearchMaterialItem = {
  id: string;
  mmid: string;
  description: string;
  commonName?: string | null;
  aliases?: string | null;
  category?: string | null;
  rack?: string | null;
  inStock?: boolean;
};

export type QuickSearchDrawingRequestItem = {
  id: string;
  number: string;
  hac: string;
  description?: string | null;
  status?: string | null;
  requesterName?: string | null;
};

export type QuickSearchStockDocumentItem = Pick<
  StockDocument,
  'id' | 'number' | 'type' | 'hec' | 'requesterName' | 'lineCount'
> & {
  wo?: string | null;
  reservationNo?: string | null;
  costCenter?: string | null;
  note?: string | null;
};

const groupPriority = new Map(
  [
    'Drawing',
    'Material',
    'Equipment',
    'Aset udara tekan',
    'Drawing Request',
    'Transaksi material',
    'Penggantian bag',
    'Halaman',
    'Drawing Control',
    'Consumable Room',
    'Compressed Air Supply',
  ].map((group, index) => [group, index]),
);

export function splitQuickSearchLabel(label: string, code?: string): { code: string | null; rest: string } {
  if (code && label.startsWith(code)) {
    return { code, rest: label.slice(code.length) };
  }
  return { code: null, rest: label };
}

export function dedupeQuickSearchItems<T extends { group: string; href: string; label: string }>(
  items: readonly T[],
): T[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = JSON.stringify([item.group, item.href, item.label]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function sortQuickSearchResults<T extends { group: string }>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      (groupPriority.get(a.group) ?? groupPriority.size) - (groupPriority.get(b.group) ?? groupPriority.size),
  );
}

export type QuickSearchScopeId = 'drawing' | 'request' | 'material' | 'equipment' | 'page';

export type QuickSearchScopeAccess = {
  drawings: boolean;
  requests?: boolean;
  materials: boolean;
  equipment: boolean;
  compressedAir?: boolean;
};

export type QuickSearchScopeDef = {
  id: QuickSearchScopeId;
  prefix: string;
  aliases: readonly string[];
  label: string;
  icon: 'drawing' | 'drawingRequest' | 'handTruck' | 'bagFilter' | 'air' | 'grid';
  description: string;
  placeholder: string;
  mobilePlaceholder: string;
  emptyTitle: string;
  emptyExample: string;
};

export function quickSearchTips(access: QuickSearchScopeAccess): QuickSearchScopeDef[] {
  const tips: QuickSearchScopeDef[] = [];
  if (access.drawings) {
    tips.push({
      id: 'drawing',
      prefix: 'drawing:',
      aliases: ['dwg:'],
      label: 'Drawing',
      icon: 'drawing',
      description: 'Cari nomor, judul, atau SAC/HAC drawing',
      placeholder: 'Ketik nomor, judul, atau SAC/HAC drawing…',
      mobilePlaceholder: 'Nomor, judul, atau SAC/HAC…',
      emptyTitle: 'Mencari khusus di Drawing',
      emptyExample: 'Contoh: DWG-001, 561-BF1, atau judul drawing',
    });
    if (access.requests ?? true) {
      tips.push({
        id: 'request',
        prefix: 'request:',
        aliases: ['drq:'],
        label: 'Request',
        icon: 'drawingRequest',
        description: 'Cari tiket Drawing Request',
        placeholder: 'Ketik nomor tiket, HAC/SAC, atau deskripsi request…',
        mobilePlaceholder: 'Nomor tiket atau HAC/SAC…',
        emptyTitle: 'Mencari khusus di Drawing Request',
        emptyExample: 'Contoh: DRQ-2026, 421-BF1, atau deskripsi tiket',
      });
    }
  }
  if (access.materials) {
    tips.push({
      id: 'material',
      prefix: 'material:',
      aliases: ['mat:', 'mmid:'],
      label: 'Material',
      icon: 'handTruck',
      description: 'Cari MMID atau nama material di ruang stok R22',
      placeholder: 'Ketik MMID atau nama material R22…',
      mobilePlaceholder: 'MMID atau nama material…',
      emptyTitle: 'Mencari khusus di Material',
      emptyExample: 'Contoh: 1000234, bearing 6309, atau katup selenoid',
    });
  }
  if (access.equipment || access.compressedAir) {
    const hasBoth = access.equipment && !!access.compressedAir;
    tips.push({
      id: 'equipment',
      prefix: 'equipment:',
      aliases: ['eq:'],
      label: 'Equipment',
      icon: access.equipment ? 'bagFilter' : 'air',
      description: hasBoth
        ? 'Cari unit Bag Filter atau area Compressed Air'
        : access.equipment
          ? 'Cari unit Bag Filter'
          : 'Cari area atau aset Compressed Air',
      placeholder: hasBoth
        ? 'Ketik kode unit Bag Filter atau area/SEC Compressed Air…'
        : access.equipment
          ? 'Ketik kode unit Bag Filter…'
          : 'Ketik nama area atau kode SEC Compressed Air…',
      mobilePlaceholder: hasBoth
        ? 'Kode unit atau area/SEC…'
        : access.equipment
          ? 'Kode unit Bag Filter…'
          : 'Area atau kode SEC…',
      emptyTitle: 'Mencari khusus di Equipment',
      emptyExample: hasBoth
        ? 'Contoh: 561-BF1, L61-BF1, RMK1, atau D31-CX01'
        : access.equipment
          ? 'Contoh: 561-BF1, 421-BF1, atau L61-BF1'
          : 'Contoh: RMK1, FMD1, atau D31-CX01',
    });
  }
  tips.push({
    id: 'page',
    prefix: 'halaman:',
    aliases: ['page:'],
    label: 'Halaman',
    icon: 'grid',
    description: 'Lompat cepat ke menu atau halaman aplikasi',
    placeholder: 'Ketik nama menu atau halaman aplikasi…',
    mobilePlaceholder: 'Nama menu atau halaman…',
    emptyTitle: 'Mencari khusus di Halaman',
    emptyExample: 'Contoh: Profil saya, Riwayat, atau nama menu',
  });
  return tips;
}

export function parseQuickSearchPrefix(
  rawInput: string,
  allowedTips: readonly QuickSearchScopeDef[],
): { scope: QuickSearchScopeDef; rest: string } | null {
  const match = rawInput.match(/^\s*([a-zA-Z]+):\s(.*)$/);
  if (!match) return null;
  const token = `${match[1].toLowerCase()}:`;
  const scope = allowedTips.find((tip) => tip.prefix === token || tip.aliases.includes(token));
  if (!scope) return null;
  return { scope, rest: match[2] };
}

export function quickSearchScope(access: {
  drawings: boolean;
  materials: boolean;
  equipment: boolean;
  compressedAir?: boolean;
}) {
  const equipment = access.equipment || access.compressedAir;
  const equipmentLabel = access.equipment ? 'kode equipment' : 'kode SEC';
  const list = (items: string[]) => {
    if (items.length <= 1) return items[0];
    const separator = items.length > 2 ? ', atau ' : ' atau ';
    return `${items.slice(0, -1).join(', ')}${separator}${items.at(-1)}`;
  };
  const categories = [
    ...(access.drawings
      ? access.materials || equipment
        ? ['drawing']
        : ['nomor drawing', 'judul', 'HAC']
      : []),
    ...(access.materials ? ['MMID material'] : []),
    ...(equipment ? [equipmentLabel] : []),
    'halaman',
  ];
  const examples = [
    ...(access.drawings ? ['nomor atau judul drawing', 'SAC/HAC'] : []),
    ...(access.materials ? ['MMID material'] : []),
    ...(equipment ? [equipmentLabel] : []),
    'nama halaman',
  ];
  const mobileCategories = [
    ...(access.drawings ? ['drawing'] : []),
    ...(access.materials ? ['MMID'] : []),
    ...(equipment
      ? [access.drawings && access.materials ? 'aset' : access.equipment ? 'equipment' : 'SEC']
      : []),
  ];
  if (mobileCategories.length < 2) mobileCategories.push('halaman');
  return {
    placeholder: `Cari ${list(categories)}…`,
    mobilePlaceholder: `Cari ${mobileCategories.join(', ')}…`,
    description: list(examples).replace(/^./, (letter) => letter.toUpperCase()),
    examples: list(examples),
  };
}

export function queryTokens(query: string): string[] {
  const unique = new Set<string>();
  for (const part of query.trim().toLowerCase().split(/\s+/)) {
    if (part.length >= 2) unique.add(part);
  }
  return [...unique].sort((a, b) => b.length - a.length);
}

export function truncateText(value: string, maxLength = 72): string {
  const clean = value.trim().replace(/\s+/g, ' ');
  if (clean.length <= maxLength) return clean;
  return `${clean.slice(0, maxLength - 1).trimEnd()}…`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function matchesAnyToken(text: string | null | undefined, tokens: readonly string[]): boolean {
  if (!text || !tokens.length) return false;
  const lower = text.toLowerCase();
  return tokens.some((token) => lower.includes(token));
}

export function highlightTextSegments(text: string, query: string): Array<{ text: string; match: boolean }> {
  if (!text) return [];
  const tokens = queryTokens(query);
  if (!tokens.length) return [{ text, match: false }];

  const regex = new RegExp(`(${tokens.map(escapeRegExp).join('|')})`, 'gi');
  const parts = text.split(regex);
  const out: Array<{ text: string; match: boolean }> = [];
  for (let i = 0; i < parts.length; i += 1) {
    const chunk = parts[i];
    if (!chunk) continue;
    out.push({ text: chunk, match: i % 2 === 1 });
  }
  return out;
}

export function formatDrawingCodes(
  hac: string,
  otherHacs: readonly string[] | undefined,
  query: string,
  maxVisible = 3,
): string {
  const seen = new Set<string>();
  const allCodes: string[] = [];
  for (const raw of [hac, ...(otherHacs ?? [])]) {
    const code = raw?.trim();
    if (!code) continue;
    const key = code.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    allCodes.push(code);
  }
  if (!allCodes.length) return '';

  const tokens = queryTokens(query);
  const matching = allCodes.filter((code) => matchesAnyToken(code, tokens));
  const rest = allCodes.filter((code) => !matchesAnyToken(code, tokens));
  const ordered = [...matching, ...rest];

  const visible = ordered.slice(0, Math.max(1, maxVisible));
  const hiddenCount = ordered.length - visible.length;
  return hiddenCount > 0 ? `${visible.join(', ')} +${hiddenCount} lainnya` : visible.join(', ');
}

export function buildDrawingSummary(
  d: QuickSearchDrawingItem,
  query: string,
): { label: string; detail: string } {
  const label = `${d.number || 'Draft'} · ${d.title || d.hac || 'Tanpa judul'}`;
  const codes = formatDrawingCodes(d.hac, d.otherHacs, query);
  const revLabel = d.releasedRevisionNo
    ? `Rev ${d.releasedRevisionNo}`
    : d.currentRevisionNo
      ? `Draft ${d.currentRevisionNo}`
      : d.hasReleased === false || d.workStatus === 'work_in_progress'
        ? 'Draft'
        : '';

  const detail = [codes ? `SAC/HAC: ${codes}` : '', d.disciplineName?.trim() || '', revLabel]
    .filter(Boolean)
    .join(' · ');

  return { label, detail };
}

export function buildMaterialSummary(
  m: QuickSearchMaterialItem,
  query: string,
): { label: string; detail: string } {
  const common = cleanMaterialName(m.commonName);
  const desc = cleanMaterialName(m.description);
  const mainTitle = common || desc;
  const label = mainTitle ? `${m.mmid} · ${mainTitle}` : m.mmid;
  const category = m.category?.trim() || '';
  const normalize = (value: string) => value.replace(/\s+/g, ' ').toLowerCase();

  if (!common || normalize(common) === normalize(desc)) {
    return { label, detail: category };
  }

  const tokens = queryTokens(query);
  const detailParts: string[] = [];
  if (desc) {
    detailParts.push(truncateText(desc, 72));
  }
  const aliases = cleanMaterialName(m.aliases);
  if (
    aliases &&
    normalize(aliases) !== normalize(common) &&
    normalize(aliases) !== normalize(desc) &&
    (matchesAnyToken(aliases, tokens) || detailParts.length === 0)
  ) {
    detailParts.push(`Alias: ${truncateText(aliases, 48)}`);
  }
  if (m.rack?.trim()) {
    detailParts.push(`Rak ${m.rack.trim()}`);
  }
  if (category) {
    detailParts.push(category);
  }

  return { label, detail: detailParts.join(' · ') };
}

function cleanMaterialName(value: string | null | undefined): string {
  return (
    value
      ?.trim()
      .replace(/^komponen\s*\/\s*material\s*:\s*/i, '')
      .trim() || ''
  );
}

export function buildStockDocumentSummary(
  doc: QuickSearchStockDocumentItem,
  query: string,
): { label: string; detail: string } {
  const typeLabel = stockDocumentLabels[doc.type] ?? doc.type;
  const label = `${doc.number || 'Dokumen'} · ${typeLabel} · ${doc.hec || 'R22'}`;

  const tokens = queryTokens(query);
  const candidates: Array<{ priority: boolean; text: string }> = [];
  if (doc.wo?.trim()) {
    const val = doc.wo.trim();
    candidates.push({ priority: matchesAnyToken(val, tokens), text: `WO ${val}` });
  }
  if (doc.reservationNo?.trim()) {
    const val = doc.reservationNo.trim();
    candidates.push({ priority: matchesAnyToken(val, tokens), text: `Res ${val}` });
  }
  if (doc.costCenter?.trim() && matchesAnyToken(doc.costCenter, tokens)) {
    candidates.push({ priority: true, text: `CC ${doc.costCenter.trim()}` });
  }

  candidates.sort((a, b) => Number(b.priority) - Number(a.priority));

  const detailParts = candidates.map((c) => c.text);
  if (doc.requesterName?.trim()) detailParts.push(doc.requesterName.trim());
  detailParts.push(`${doc.lineCount} item`);
  if (doc.note?.trim() && (matchesAnyToken(doc.note, tokens) || candidates.length === 0)) {
    detailParts.push(truncateText(doc.note, 56));
  }

  return { label, detail: detailParts.join(' · ') };
}

export function buildDrawingRequestSummary(r: QuickSearchDrawingRequestItem): {
  label: string;
  detail: string;
} {
  const label = `${r.number} · ${r.hac}`;
  const statusKey = r.status as RequestStatus | undefined;
  const statusLabel = statusKey && statusKey in requestStatusLabels ? requestStatusLabels[statusKey] : '';
  const detail = [r.description?.trim() ? truncateText(r.description, 72) : '', statusLabel]
    .filter(Boolean)
    .join(' · ');
  return { label, detail };
}
