import { z } from 'zod';

export const synonymEntrySchema = z
  .object({
    terms: z
      .array(z.string().trim().min(1).max(64))
      .min(2, 'Grup sinonim minimal memiliki 2 istilah.')
      .max(12, 'Maksimal 12 istilah per grup sinonim.'),
    bidirectional: z.boolean().default(true),
  })
  .strict();

export type SynonymEntry = z.infer<typeof synonymEntrySchema>;

export const DEFAULT_MATERIAL_SYNONYMS: SynonymEntry[] = [
  { terms: ['bearing', 'laher', 'laker'], bidirectional: true },
  { terms: ['bolt', 'baut'], bidirectional: true },
  { terms: ['nut', 'mur'], bidirectional: true },
  { terms: ['washer', 'ring'], bidirectional: true },
  { terms: ['gasket', 'packing', 'paking'], bidirectional: true },
  { terms: ['seal', 'sil'], bidirectional: true },
  { terms: ['hose', 'selang'], bidirectional: true },
  { terms: ['valve', 'katup', 'kran'], bidirectional: true },
  { terms: ['belt', 'fanbelt', 'vbelt', 'v-belt'], bidirectional: true },
  { terms: ['grease', 'gemuk', 'stempet'], bidirectional: true },
  { terms: ['pipe', 'pipa'], bidirectional: true },
  { terms: ['cable', 'kabel'], bidirectional: true },
];

export const DEFAULT_DRAWINGS_SYNONYMS: SynonymEntry[] = [
  { terms: ['bagfilter', 'bag filter', 'dust collector'], bidirectional: true },
  { terms: ['compressor', 'kompresor'], bidirectional: true },
  { terms: ['dryer', 'air dryer', 'pengering'], bidirectional: true },
  { terms: ['vessel', 'pressure vessel', 'tangki'], bidirectional: true },
  { terms: ['piping', 'perpipaan', 'pipa'], bidirectional: true },
  { terms: ['wiring', 'pengkabelan', 'diagram kabel'], bidirectional: true },
  { terms: ['p&id', 'pid'], bidirectional: true },
];

export const SEARCH_INDEXES = {
  materials: 'consumables_materials',
  stockDocuments: 'consumables_documents',
  drawings: 'drawings',
  drawingRequests: 'drawings_requests',
} as const;

export type SearchIndexName = (typeof SEARCH_INDEXES)[keyof typeof SEARCH_INDEXES];
export const ALL_SEARCH_INDEXES: readonly SearchIndexName[] = Object.values(SEARCH_INDEXES);

/** Whitelisted searchable attributes in default priority order per index. */
export const INDEX_SEARCHABLE_WHITELIST: Record<SearchIndexName, readonly string[]> = {
  [SEARCH_INDEXES.materials]: ['mmid', 'commonName', 'aliases', 'description', 'category', 'rack'],
  [SEARCH_INDEXES.stockDocuments]: [
    'number',
    'wo',
    'hec',
    'reservationNo',
    'costCenter',
    'requesterName',
    'actorName',
    'note',
  ],
  [SEARCH_INDEXES.drawings]: [
    'number',
    'hac',
    'otherHacs',
    'title',
    'description',
    'disciplineName',
    'ownerName',
  ],
  [SEARCH_INDEXES.drawingRequests]: [
    'number',
    'hac',
    'description',
    'purpose',
    'requesterName',
    'drafterName',
  ],
};

/** Code-like attributes where strict matching is recommended by default. */
export const INDEX_CODE_ATTRIBUTES: Record<SearchIndexName, readonly string[]> = {
  [SEARCH_INDEXES.materials]: ['mmid', 'rack'],
  [SEARCH_INDEXES.stockDocuments]: ['number', 'wo', 'hec', 'reservationNo', 'costCenter'],
  [SEARCH_INDEXES.drawings]: ['number', 'hac', 'otherHacs'],
  [SEARCH_INDEXES.drawingRequests]: ['number', 'hac'],
};

/** Locked filterable attributes bound to server-side RBAC and domain filters. */
export const INDEX_LOCKED_FILTERABLE: Record<SearchIndexName, readonly string[]> = {
  [SEARCH_INDEXES.materials]: ['active', 'critical', 'category', 'inStock', 'inventoryActive'],
  [SEARCH_INDEXES.stockDocuments]: ['locationId', 'type', 'reservationNo', 'createdAtMs'],
  [SEARCH_INDEXES.drawings]: [
    'voided',
    'hasReleased',
    'hasWip',
    'ownerId',
    'ownerName',
    'disciplineId',
    'workStatus',
    'currentRevisionNo',
    'releasedRevisionNo',
    'releasedAtMs',
    'updatedAtMs',
  ],
  [SEARCH_INDEXES.drawingRequests]: ['status', 'requesterId', 'drafterId', 'updatedAtMs'],
};

/** Locked sortable attributes bound to domain pagination and sorting. */
export const INDEX_LOCKED_SORTABLE: Record<SearchIndexName, readonly string[]> = {
  [SEARCH_INDEXES.materials]: ['mmid'],
  [SEARCH_INDEXES.stockDocuments]: ['createdAtMs'],
  [SEARCH_INDEXES.drawings]: ['releasedAtMs', 'updatedAtMs'],
  [SEARCH_INDEXES.drawingRequests]: ['updatedAtMs'],
};

export const RANKING_PRESETS = {
  standard: ['words', 'typo', 'proximity', 'attribute', 'sort', 'exactness'],
  exactness: ['words', 'exactness', 'attribute', 'typo', 'proximity', 'sort'],
} as const;

export type RankingPreset = keyof typeof RANKING_PRESETS;

const tokenList = (maxItems: number, maxLen: number) =>
  z.array(z.string().trim().min(1).max(maxLen)).max(maxItems);

function searchableSchemaFor(index: SearchIndexName) {
  const allowed = new Set(INDEX_SEARCHABLE_WHITELIST[index]);
  return z
    .array(z.string())
    .min(1)
    .max(allowed.size)
    .refine(
      (list) => list.every((item) => allowed.has(item)) && new Set(list).size === list.length,
      `Daftar field searchable untuk ${index} tidak valid.`,
    );
}

const typoAttributesSchemaFor = (index: SearchIndexName) => {
  const allowed = new Set(INDEX_SEARCHABLE_WHITELIST[index]);
  return z
    .array(z.string())
    .max(allowed.size)
    .refine(
      (list) => list.every((item) => allowed.has(item)) && new Set(list).size === list.length,
      `Daftar disableOnAttributes untuk ${index} tidak valid.`,
    );
};

export const searchSettingsSchema = z
  .object({
    typoTolerance: z
      .object({
        enabled: z.boolean(),
        disableOnNumbers: z.boolean(),
        minWordSizeForTypos: z
          .object({
            oneTypo: z.number().int().min(3).max(10),
            twoTypos: z.number().int().min(6).max(20),
          })
          .refine((v) => v.twoTypos >= v.oneTypo, 'Batas 2 typo wajib >= batas 1 typo.'),
        disableOnWords: tokenList(100, 40),
        disableOnAttributes: z.object({
          [SEARCH_INDEXES.materials]: typoAttributesSchemaFor(SEARCH_INDEXES.materials),
          [SEARCH_INDEXES.stockDocuments]: typoAttributesSchemaFor(SEARCH_INDEXES.stockDocuments),
          [SEARCH_INDEXES.drawings]: typoAttributesSchemaFor(SEARCH_INDEXES.drawings),
          [SEARCH_INDEXES.drawingRequests]: typoAttributesSchemaFor(SEARCH_INDEXES.drawingRequests),
        }),
      })
      .strict(),
    synonyms: z
      .object({
        materials: z.array(synonymEntrySchema).max(250, 'Maksimal 250 grup sinonim untuk Consumables.'),
        drawings: z.array(synonymEntrySchema).max(250, 'Maksimal 250 grup sinonim untuk Drawings.'),
      })
      .strict(),
    searchableAttributes: z
      .object({
        [SEARCH_INDEXES.materials]: searchableSchemaFor(SEARCH_INDEXES.materials),
        [SEARCH_INDEXES.stockDocuments]: searchableSchemaFor(SEARCH_INDEXES.stockDocuments),
        [SEARCH_INDEXES.drawings]: searchableSchemaFor(SEARCH_INDEXES.drawings),
        [SEARCH_INDEXES.drawingRequests]: searchableSchemaFor(SEARCH_INDEXES.drawingRequests),
      })
      .strict(),
    stopWords: tokenList(100, 40),
    separatorTokens: tokenList(20, 8),
    nonSeparatorTokens: tokenList(20, 8),
    dictionary: tokenList(150, 64),
    proximityPrecision: z.enum(['byWord', 'byAttribute']),
    prefixSearch: z.enum(['indexingTime', 'disabled']),
    rankingPreset: z.enum(['standard', 'exactness']),
    searchCutoffMs: z.number().int().min(50).max(2000),
    queryTimeoutMs: z.number().int().min(200).max(3000),
    maxTotalHits: z.number().int().min(100).max(5000),
  })
  .strict();

export type SearchSettingsConfig = z.infer<typeof searchSettingsSchema>;

export function defaultSearchSettings(): SearchSettingsConfig {
  const cloneSynonyms = (items: SynonymEntry[]) =>
    items.map((item) => ({ terms: [...item.terms], bidirectional: item.bidirectional }));

  return {
    typoTolerance: {
      enabled: true,
      disableOnNumbers: true,
      minWordSizeForTypos: { oneTypo: 4, twoTypos: 8 },
      disableOnWords: ['r22', 'hac', 'sac', 'cas', 'bf'],
      disableOnAttributes: {
        [SEARCH_INDEXES.materials]: [...INDEX_CODE_ATTRIBUTES[SEARCH_INDEXES.materials]],
        [SEARCH_INDEXES.stockDocuments]: [...INDEX_CODE_ATTRIBUTES[SEARCH_INDEXES.stockDocuments]],
        [SEARCH_INDEXES.drawings]: [...INDEX_CODE_ATTRIBUTES[SEARCH_INDEXES.drawings]],
        [SEARCH_INDEXES.drawingRequests]: [...INDEX_CODE_ATTRIBUTES[SEARCH_INDEXES.drawingRequests]],
      },
    },
    synonyms: {
      materials: cloneSynonyms(DEFAULT_MATERIAL_SYNONYMS),
      drawings: cloneSynonyms(DEFAULT_DRAWINGS_SYNONYMS),
    },
    searchableAttributes: {
      [SEARCH_INDEXES.materials]: [...INDEX_SEARCHABLE_WHITELIST[SEARCH_INDEXES.materials]],
      [SEARCH_INDEXES.stockDocuments]: [...INDEX_SEARCHABLE_WHITELIST[SEARCH_INDEXES.stockDocuments]],
      [SEARCH_INDEXES.drawings]: [...INDEX_SEARCHABLE_WHITELIST[SEARCH_INDEXES.drawings]],
      [SEARCH_INDEXES.drawingRequests]: [...INDEX_SEARCHABLE_WHITELIST[SEARCH_INDEXES.drawingRequests]],
    },
    stopWords: ['dan', 'di', 'ke', 'dari', 'yang', 'untuk', 'pada', 'the', 'of', 'for', 'and', 'in'],
    separatorTokens: ['-', '/', '.', '_'],
    nonSeparatorTokens: ['+', '#'],
    dictionary: ['o-ring', 'v-belt', 'u-bolt', 'bag-filter'],
    proximityPrecision: 'byWord',
    prefixSearch: 'indexingTime',
    rankingPreset: 'standard',
    searchCutoffMs: 250,
    queryTimeoutMs: 800,
    maxTotalHits: 1000,
  };
}
