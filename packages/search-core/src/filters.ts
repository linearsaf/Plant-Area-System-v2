import {
  AppError,
  R22_ROOM_ID,
  canConsume,
  canDraw,
  canSeeWip,
  drawingsRole,
  requestScopes,
  type Identity,
  type LibraryTab,
  type RequestScope,
} from '@plant/contracts';

export function quoteMeiliString(value: string): string {
  const escaped = value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return `"${escaped}"`;
}

export function joinMeiliFilters(parts: Array<string | null | undefined | false>): string | undefined {
  const clean = parts.filter((p): p is string => typeof p === 'string' && p.length > 0);
  if (!clean.length) return undefined;
  return clean.join(' AND ');
}

export function consumablesMaterialFilter(
  opts: {
    includeInactive?: boolean;
    category?: string | null;
    inStockOnly?: boolean;
    masterOnly?: boolean;
    criticalOnly?: boolean;
  } = {},
): string | undefined {
  const parts: Array<string | undefined> = [];
  if (opts.inStockOnly) {
    parts.push('inStock = true');
    if (!opts.includeInactive) parts.push('inventoryActive = true');
  } else if (opts.masterOnly) {
    parts.push('inStock = false');
    if (!opts.includeInactive) parts.push('active = true');
  } else if (!opts.includeInactive) {
    parts.push('active = true');
  }
  if (opts.category) {
    parts.push(`category = ${quoteMeiliString(opts.category)}`);
  }
  if (opts.criticalOnly) {
    parts.push('critical = true');
  }
  return joinMeiliFilters(parts);
}

export function consumablesDocumentFilter(
  actor: Identity,
  opts: {
    type?: string | null;
    reservationNo?: string | null;
    fromMs?: number | null;
    toMs?: number | null;
  } = {},
): string {
  if (!canConsume(actor, 'read')) throw new AppError(403, 'Akses Consumable Room belum diberikan.');
  const parts: string[] = [`locationId = ${quoteMeiliString(R22_ROOM_ID)}`];
  if (opts.type) parts.push(`type = ${quoteMeiliString(opts.type)}`);
  if (opts.reservationNo) parts.push(`reservationNo = ${quoteMeiliString(opts.reservationNo)}`);
  if (typeof opts.fromMs === 'number' && Number.isFinite(opts.fromMs)) {
    parts.push(`createdAtMs >= ${Math.floor(opts.fromMs)}`);
  }
  if (typeof opts.toMs === 'number' && Number.isFinite(opts.toMs)) {
    parts.push(`createdAtMs < ${Math.floor(opts.toMs)}`);
  }
  return parts.join(' AND ');
}

export function drawingsVisibilityFilter(
  actor: Identity,
  opts: {
    tab?: LibraryTab | 'discovery';
    disciplineId?: string | null;
    ownerId?: string | null;
    ownerName?: string | null;
    workStatus?: string | null;
    revisionNo?: string | null;
    fromMs?: number | null;
    toMs?: number | null;
  } = {},
): string {
  if (!canDraw(actor, 'read')) throw new AppError(403, 'Akses Drawing Control belum diberikan.');
  const canAllWip = canSeeWip(actor, { ownerId: '' });
  const canOwnWip = !canAllWip && canSeeWip(actor, { ownerId: actor.id });
  const tab = opts.tab ?? 'discovery';
  const parts: string[] = [];

  if (tab === 'discovery') {
    parts.push('voided = false');
    if (canOwnWip) {
      parts.push(`(hasReleased = true OR ownerId = ${quoteMeiliString(actor.id)})`);
    } else if (!canAllWip) {
      parts.push('hasReleased = true');
    }
    return parts.join(' AND ');
  }

  if (tab === 'released') {
    parts.push('voided = false', 'hasReleased = true');
  } else if (tab === 'wip') {
    if (!canAllWip && !canOwnWip) {
      throw new AppError(403, 'Anda tidak dapat melihat drawing dalam proses.');
    }
    parts.push('voided = false', 'hasWip = true');
    if (canOwnWip) parts.push(`ownerId = ${quoteMeiliString(actor.id)}`);
  } else if (tab === 'void') {
    if (drawingsRole(actor) !== 'admin') {
      throw new AppError(403, 'Hanya Admin yang dapat melihat drawing dibatalkan.');
    }
    parts.push('voided = true');
  }

  if (opts.disciplineId) parts.push(`disciplineId = ${quoteMeiliString(opts.disciplineId)}`);
  if (opts.ownerId) parts.push(`ownerId = ${quoteMeiliString(opts.ownerId)}`);
  if (opts.ownerName) parts.push(`ownerName = ${quoteMeiliString(opts.ownerName)}`);
  if (opts.workStatus) parts.push(`workStatus = ${quoteMeiliString(opts.workStatus)}`);
  if (opts.revisionNo) {
    parts.push(
      tab === 'released'
        ? `releasedRevisionNo = ${quoteMeiliString(opts.revisionNo)}`
        : `currentRevisionNo = ${quoteMeiliString(opts.revisionNo)}`,
    );
  }
  const timeField = tab === 'released' ? 'releasedAtMs' : 'updatedAtMs';
  if (typeof opts.fromMs === 'number' && Number.isFinite(opts.fromMs)) {
    parts.push(`${timeField} >= ${Math.floor(opts.fromMs)}`);
  }
  if (typeof opts.toMs === 'number' && Number.isFinite(opts.toMs)) {
    parts.push(`${timeField} < ${Math.floor(opts.toMs)}`);
  }
  return parts.join(' AND ');
}

export function drawingRequestsVisibilityFilter(
  actor: Identity,
  opts: { scope?: RequestScope | 'discovery'; status?: string | null } = {},
): string | null {
  const scopes = requestScopes(actor);
  if (!scopes.length) throw new AppError(403, 'Akses Drawing Request tidak tersedia.');

  const parts: string[] = [];
  const requestedScope = opts.scope ?? 'discovery';

  if (requestedScope === 'discovery') {
    if (!scopes.includes('all')) {
      if (scopes.includes('assigned')) {
        parts.push(
          `(requesterId = ${quoteMeiliString(actor.id)} OR drafterId = ${quoteMeiliString(actor.id)})`,
        );
      } else {
        parts.push(`requesterId = ${quoteMeiliString(actor.id)}`);
      }
    }
  } else {
    if (!scopes.includes(requestedScope)) {
      throw new AppError(403, 'Cakupan request ini tidak tersedia untuk role Anda.');
    }
    if (requestedScope === 'mine') {
      parts.push(`requesterId = ${quoteMeiliString(actor.id)}`);
    } else if (requestedScope === 'assigned') {
      parts.push(`drafterId = ${quoteMeiliString(actor.id)}`);
    }
  }

  if (opts.status) parts.push(`status = ${quoteMeiliString(opts.status)}`);
  return parts.length ? parts.join(' AND ') : null;
}

export function encodeSearchCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ mode: 'search', offset })).toString('base64url');
}

export function decodeSearchCursor(raw: string | null): number | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as {
      mode?: unknown;
      offset?: unknown;
    };
    if (
      parsed.mode === 'search' &&
      typeof parsed.offset === 'number' &&
      Number.isInteger(parsed.offset) &&
      parsed.offset >= 0 &&
      parsed.offset <= 10_000
    ) {
      return parsed.offset;
    }
    return null;
  } catch {
    return null;
  }
}
