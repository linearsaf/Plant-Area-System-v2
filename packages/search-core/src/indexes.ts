import type { Meilisearch, Settings } from 'meilisearch';
import {
  ALL_SEARCH_INDEXES,
  INDEX_LOCKED_FILTERABLE,
  INDEX_LOCKED_SORTABLE,
  RANKING_PRESETS,
  SEARCH_INDEXES,
  defaultSearchSettings,
  type SearchIndexName,
  type SearchSettingsConfig,
} from './settings-schema';
import { compileSynonymsToMeiliMap } from './synonyms';

export function buildMeiliIndexSettings(
  index: SearchIndexName,
  config: SearchSettingsConfig = defaultSearchSettings(),
): Settings {
  const synonymsList =
    index === SEARCH_INDEXES.materials
      ? config.synonyms.materials
      : index === SEARCH_INDEXES.drawings
        ? config.synonyms.drawings
        : [];

  return {
    searchableAttributes: [...config.searchableAttributes[index]],
    // Locked in code to protect RBAC and visibility filters.
    filterableAttributes: [...INDEX_LOCKED_FILTERABLE[index]],
    sortableAttributes: [...INDEX_LOCKED_SORTABLE[index]],
    rankingRules: [...RANKING_PRESETS[config.rankingPreset]],
    stopWords: [...config.stopWords],
    separatorTokens: [...config.separatorTokens],
    nonSeparatorTokens: [...config.nonSeparatorTokens],
    dictionary: [...config.dictionary],
    synonyms: compileSynonymsToMeiliMap(synonymsList),
    typoTolerance: {
      enabled: config.typoTolerance.enabled,
      disableOnNumbers: config.typoTolerance.disableOnNumbers,
      minWordSizeForTypos: {
        oneTypo: config.typoTolerance.minWordSizeForTypos.oneTypo,
        twoTypos: config.typoTolerance.minWordSizeForTypos.twoTypos,
      },
      disableOnWords: config.typoTolerance.disableOnWords.map((w) => w.toLowerCase()),
      disableOnAttributes: [...config.typoTolerance.disableOnAttributes[index]],
    },
    proximityPrecision: config.proximityPrecision,
    prefixSearch: config.prefixSearch,
    searchCutoffMs: config.searchCutoffMs,
    pagination: {
      maxTotalHits: config.maxTotalHits,
    },
  };
}

export async function applySettingsToIndexes(
  client: Meilisearch,
  config: SearchSettingsConfig = defaultSearchSettings(),
  indexes: readonly SearchIndexName[] = ALL_SEARCH_INDEXES,
): Promise<void> {
  for (const name of indexes) {
    const exists = await client
      .getIndex(name)
      .then(() => true)
      .catch(() => false);
    if (!exists) {
      await client.createIndex(name, { primaryKey: 'id' }).waitTask();
    }
    await client.index(name).updateSettings(buildMeiliIndexSettings(name, config)).waitTask();
  }
}

export async function ensureIndexesConfigured(
  client: Meilisearch,
  config: SearchSettingsConfig = defaultSearchSettings(),
): Promise<void> {
  await applySettingsToIndexes(client, config, ALL_SEARCH_INDEXES);
}

export async function reindexAtomic<T extends Record<string, unknown>>(
  client: Meilisearch,
  indexName: SearchIndexName,
  docs: T[],
  config: SearchSettingsConfig = defaultSearchSettings(),
  batchSize = 500,
): Promise<{ indexed: number }> {
  const staging = `${indexName}__staging_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    await client.createIndex(staging, { primaryKey: 'id' }).waitTask();
    const stagingIndex = client.index<T>(staging);
    await stagingIndex.updateSettings(buildMeiliIndexSettings(indexName, config)).waitTask();

    if (docs.length > 0) {
      const batches = stagingIndex.addDocumentsInBatches(docs, batchSize);
      for (const batch of batches) {
        await batch.waitTask();
      }
    }

    const targetExists = await client
      .getIndex(indexName)
      .then(() => true)
      .catch(() => false);

    if (targetExists) {
      await client.swapIndexes([{ indexes: [indexName, staging], rename: false }]).waitTask();
      await client.deleteIndexIfExists(staging);
    } else {
      await client.swapIndexes([{ indexes: [staging, indexName], rename: true }]).waitTask();
    }

    return { indexed: docs.length };
  } catch (err) {
    await client.deleteIndexIfExists(staging).catch(() => false);
    throw err;
  }
}
