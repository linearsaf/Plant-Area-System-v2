import { canConsume, canDraw, requestScopes, type Identity } from '@plant/contracts';
import {
  SEARCH_INDEXES,
  consumablesDocumentFilter,
  consumablesMaterialFilter,
  drawingRequestsVisibilityFilter,
  drawingsVisibilityFilter,
  type MultiSearchQuery,
} from '@plant/search-core';

export function buildGlobalSearchQueries(actor: Identity, q: string): MultiSearchQuery[] {
  const term = q.trim();
  if (term.length < 2) return [];

  const queries: MultiSearchQuery[] = [];
  if (canConsume(actor, 'read')) {
    queries.push({
      indexUid: SEARCH_INDEXES.materials,
      q: term,
      filter: consumablesMaterialFilter({ includeInactive: false }),
      limit: 8,
      attributesToRetrieve: [
        'id',
        'mmid',
        'description',
        'commonName',
        'aliases',
        'category',
        'rack',
        'inStock',
      ],
    });
    queries.push({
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
    });
  }

  if (canDraw(actor, 'read')) {
    queries.push({
      indexUid: SEARCH_INDEXES.drawings,
      q: term,
      filter: drawingsVisibilityFilter(actor, { tab: 'discovery' }),
      limit: 8,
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
    });
    if (requestScopes(actor).length > 0) {
      const reqFilter = drawingRequestsVisibilityFilter(actor, { scope: 'discovery' });
      queries.push({
        indexUid: SEARCH_INDEXES.drawingRequests,
        q: term,
        ...(reqFilter ? { filter: reqFilter } : {}),
        limit: 5,
        attributesToRetrieve: ['id', 'number', 'hac', 'description', 'status', 'requesterName'],
      });
    }
  }

  return queries;
}
