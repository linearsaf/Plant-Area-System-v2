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
