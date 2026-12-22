import { AppError, canConsume, canDraw, requestScopes, type Identity } from '@plant/contracts';
import {
  SEARCH_INDEXES,
  consumablesDocumentFilter,
  consumablesMaterialFilter,
  drawingRequestsVisibilityFilter,
  drawingsVisibilityFilter,
  type MultiSearchQuery,
} from '@plant/search-core';

export type GlobalSearchScope = 'drawing' | 'request' | 'material';
export type GlobalSearchQueryKind = 'materials' | 'masterMaterials' | 'documents' | 'drawings' | 'requests';

export function parseGlobalSearchScope(raw: string | null): GlobalSearchScope | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return undefined;
  if (trimmed === 'drawing' || trimmed === 'request' || trimmed === 'material') return trimmed;
  throw new AppError(400, 'Scope pencarian tidak valid.');
}

export function clampSearchLimit(raw: string | null | number | undefined, fallback: number): number {
  const num = typeof raw === 'number' ? raw : raw != null && raw !== '' ? Number(raw) : Number.NaN;
  if (!Number.isFinite(num)) return Math.max(1, Math.min(15, fallback));
  return Math.max(1, Math.min(15, Math.floor(num)));
}

const MATERIAL_ATTRIBUTES = [
  'id',
  'mmid',
  'description',
  'commonName',
  'aliases',
  'category',
  'rack',
  'inStock',
];

export function buildGlobalSearchPlan(
  actor: Identity,
  q: string,
  options?: { scope?: GlobalSearchScope; limit?: number },
): Array<{ kind: GlobalSearchQueryKind; query: MultiSearchQuery }> {
  const term = q.trim();
  if (term.length < 2) return [];

  const scope = options?.scope;
  const scopedLimit = clampSearchLimit(options?.limit, scope ? 15 : 8);
  const plan: Array<{ kind: GlobalSearchQueryKind; query: MultiSearchQuery }> = [];

  if (canConsume(actor, 'read') && (!scope || scope === 'material')) {
    if (scope === 'material') {
      plan.push({
        kind: 'materials',
        query: {
          indexUid: SEARCH_INDEXES.materials,
          q: term,
          filter: consumablesMaterialFilter({ inStockOnly: true, includeInactive: false }),
          limit: scopedLimit,
          attributesToRetrieve: MATERIAL_ATTRIBUTES,
        },
      });
      if (canConsume(actor, 'manage')) {
        plan.push({
          kind: 'masterMaterials',
          query: {
            indexUid: SEARCH_INDEXES.materials,
            q: term,
            filter: consumablesMaterialFilter({ masterOnly: true, includeInactive: false }),
            limit: Math.min(scopedLimit, 10),
            attributesToRetrieve: MATERIAL_ATTRIBUTES,
          },
        });
      }
    } else {
      plan.push({
        kind: 'materials',
        query: {
          indexUid: SEARCH_INDEXES.materials,
          q: term,
          filter: consumablesMaterialFilter({ includeInactive: false }),
          limit: 8,
          attributesToRetrieve: MATERIAL_ATTRIBUTES,
        },
      });
      plan.push({
        kind: 'documents',
        query: {
          indexUid: SEARCH_INDEXES.stockDocuments,
          q: term,
          filter: consumablesDocumentFilter(actor),
          limit: 8,
          attributesToRetrieve: [
            'id',
            'number',
            'type',
            'hec',
            'wo',
            'reservationNo',
            'costCenter',
            'requesterName',
            'actorName',
            'note',
            'lineCount',
          ],
        },
      });
    }
  }

  if (canDraw(actor, 'read') && (!scope || scope === 'drawing' || scope === 'request')) {
    if (!scope || scope === 'drawing') {
      plan.push({
        kind: 'drawings',
        query: {
          indexUid: SEARCH_INDEXES.drawings,
          q: term,
          filter: drawingsVisibilityFilter(actor, { tab: 'discovery' }),
          limit: scope === 'drawing' ? scopedLimit : 8,
          attributesToRetrieve: [
            'id',
            'number',
            'title',
            'hac',
            'otherHacs',
            'disciplineName',
            'releasedRevisionNo',
            'currentRevisionNo',
            'hasReleased',
            'workStatus',
          ],
        },
      });
    }
    if ((!scope || scope === 'request') && requestScopes(actor).length > 0) {
      const reqFilter = drawingRequestsVisibilityFilter(actor, { scope: 'discovery' });
      plan.push({
        kind: 'requests',
        query: {
          indexUid: SEARCH_INDEXES.drawingRequests,
          q: term,
          ...(reqFilter ? { filter: reqFilter } : {}),
          limit: scope === 'request' ? scopedLimit : 5,
          attributesToRetrieve: ['id', 'number', 'hac', 'description', 'status', 'requesterName'],
        },
      });
    }
  }

  return plan;
}

export function buildGlobalSearchQueries(
  actor: Identity,
  q: string,
  options?: { scope?: GlobalSearchScope; limit?: number },
): MultiSearchQuery[] {
  return buildGlobalSearchPlan(actor, q, options).map((entry) => entry.query);
}
