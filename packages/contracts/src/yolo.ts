import type { Identity } from './index';

export type YoloDatabaseId = 'auth' | 'bag-filter' | 'consumables' | 'drawings';

export type YoloColumnType =
  'string' | 'text' | 'number' | 'decimal' | 'boolean' | 'datetime' | 'date' | 'json';

export type YoloColumnMeta = {
  name: string;
  label?: string;
  type: YoloColumnType;
  nullable: boolean;
  primaryKey?: boolean;
  readOnly?: boolean;
  masked?: boolean;
  generated?: boolean;
  maxLength?: number;
};

export type YoloTableMeta = {
  name: string;
  label: string;
  primaryKey: string[];
  readOnly?: boolean;
  isAudit?: boolean;
  rowCount: number;
  columns: YoloColumnMeta[];
};

export type YoloRowKey = Record<string, string | number>;

export type YoloImpactPreview = {
  targetCount: number;
  summary: string;
  impacts: string[];
  warnings?: string[];
  heavyCascade: boolean;
  isAudit?: boolean;
  canForceClampZero?: boolean;
  details?: Record<string, unknown>;
};

export type YoloTablePage = {
  table: YoloTableMeta;
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
};

export type YoloUtilityMeta = {
  id: string;
  label: string;
  description: string;
  destructive?: boolean;
  requireTyped?: boolean;
};

export type YoloUtilityResult = {
  ok: true;
  summary: string;
  details?: Record<string, unknown>;
};

/**
 * Parses `YOLO_ADMIN_EMAILS` strictly (fail-closed).
 * - Empty/whitespace returns `[]` (disabled for all users).
 * - Wildcards `*` or `all` are rejected.
 * - Only valid email-shaped entries are retained, lowercased and deduplicated.
 */
export function parseYoloAdmins(raw?: string): string[] {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return [];
  const seen = new Set<string>();
  for (const part of trimmed.split(',')) {
    const entry = part.trim().toLowerCase();
    if (!entry || entry === '*' || entry === 'all') continue;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(entry)) continue;
    seen.add(entry);
  }
  return [...seen];
}

export function isYoloAdmin(
  identity: Pick<Identity, 'email' | 'portalAdmin' | 'mustChangePassword'>,
  rawAllowlist?: string,
): boolean {
  if (!identity.portalAdmin || identity.mustChangePassword) return false;
  const allowed = parseYoloAdmins(rawAllowlist);
  if (!allowed.length) return false;
  return allowed.includes(identity.email.trim().toLowerCase());
}

export function isYoloEmail(email: string, rawAllowlist?: string): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return parseYoloAdmins(rawAllowlist).includes(normalized);
}

/**
 * Only active YOLO admins may create or modify accounts whose email is in `YOLO_ADMIN_EMAILS`.
 * Non-YOLO portal admins are blocked from resetting their password, changing access/grants,
 * or editing their profile so they cannot lock out or take over a YOLO account.
 */
export function canManageYoloTarget(
  actor: Pick<Identity, 'email' | 'portalAdmin' | 'mustChangePassword'>,
  targetEmail: string,
  rawAllowlist?: string,
): boolean {
  if (!isYoloEmail(targetEmail, rawAllowlist)) return true;
  return isYoloAdmin(actor, rawAllowlist);
}

export function requiresTypedYoloConfirmation(opts: {
  count?: number;
  heavyCascade?: boolean;
  isAudit?: boolean;
}): boolean {
  return Boolean((opts.count ?? 0) >= 2 || opts.heavyCascade || opts.isAudit);
}

/**
 * Parses a yes|no environment flag strictly (fail-closed).
 * Only `'yes'` (case-insensitive, trimmed) enables the flag; `'no'`, empty, or anything else is `false`.
 */
export function parseYesNoFlag(raw?: string): boolean {
  return raw?.trim().toLowerCase() === 'yes';
}

/**
 * Determines who can toggle active/disabled status of released applications in Portal Admin.
 * - Requires an active portalAdmin with `!mustChangePassword`.
 * - When `ALLOW_PORTAL_ADMIN_APP_STATUS=yes`, all active portalAdmins are permitted.
 * - Otherwise (default `no`), falls back to `YOLO_ADMIN_EMAILS`.
 */
export function canManageApplicationStatus(
  identity: Pick<Identity, 'email' | 'portalAdmin' | 'mustChangePassword'>,
  options?: { yoloAdminEmails?: string; allowPortalAdmin?: string },
): boolean {
  if (!identity.portalAdmin || identity.mustChangePassword) return false;
  if (parseYesNoFlag(options?.allowPortalAdmin)) return true;
  return isYoloAdmin(identity, options?.yoloAdminEmails);
}
