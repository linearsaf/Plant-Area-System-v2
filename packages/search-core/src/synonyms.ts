import type { SynonymEntry } from '@plant/contracts';

export {
  DEFAULT_DRAWINGS_SYNONYMS,
  DEFAULT_MATERIAL_SYNONYMS,
  synonymEntrySchema,
  type SynonymEntry,
} from '@plant/contracts';

/** Compiles UI synonym groups into Meilisearch's Record<string, string[]> map. */
export function compileSynonymsToMeiliMap(entries: readonly SynonymEntry[]): Record<string, string[]> {
  const result = new Map<string, Set<string>>();
  const addMapping = (from: string, targets: string[]) => {
    if (!targets.length) return;
    let bucket = result.get(from);
    if (!bucket) {
      bucket = new Set();
      result.set(from, bucket);
    }
    for (const t of targets) {
      if (t !== from) bucket.add(t);
    }
  };

  for (const entry of entries) {
    const clean = [...new Set(entry.terms.map((t) => t.trim().toLowerCase()).filter(Boolean))];
    if (clean.length < 2) continue;
    if (entry.bidirectional) {
      for (const source of clean) {
        addMapping(
          source,
          clean.filter((t) => t !== source),
        );
      }
    } else {
      const [source, ...targets] = clean;
      addMapping(source, targets);
    }
  }

  const out: Record<string, string[]> = {};
  for (const [k, set] of result) {
    if (set.size) out[k] = [...set];
  }
  return out;
}
