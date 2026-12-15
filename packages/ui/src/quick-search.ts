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
  const common = m.commonName?.trim() || '';
  const desc = m.description?.trim() || '';
  const mainTitle = common || desc || m.mmid;
  const label = `${m.mmid} · ${mainTitle}`;

  const tokens = queryTokens(query);
  const detailParts: string[] = [];
  if (common && desc && common.toLowerCase() !== desc.toLowerCase()) {
    detailParts.push(truncateText(desc, 72));
  }
  const aliases = m.aliases?.trim();
  if (aliases && (matchesAnyToken(aliases, tokens) || detailParts.length === 0)) {
    detailParts.push(`Alias: ${truncateText(aliases, 48)}`);
  }
  if (m.rack?.trim()) {
    detailParts.push(`Rak ${m.rack.trim()}`);
  }
  if (m.category?.trim()) {
    detailParts.push(m.category.trim());
  }

  return { label, detail: detailParts.join(' · ') };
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
