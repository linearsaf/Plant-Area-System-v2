import { sql, type SQL } from 'drizzle-orm';
import { customType, type AnyPgColumn } from 'drizzle-orm/pg-core';

// Match the source's case- and accent-insensitive comparisons. PostgreSQL 18
// supports LIKE with this collation. Use a deterministic collation for regexes.
const collation = 'COLLATE "public"."plant_ci"';

export const varchar = customType<{
  data: string;
  config: { length: number };
  configRequired: true;
}>({
  dataType: ({ length }) => 'varchar(' + length + ') ' + collation,
});

export const text = customType<{ data: string }>({
  dataType: () => 'text ' + collation,
});

// Deterministic, byte-wise comparison for folded search text (see plant_fold in the consumables migrations).
export const textC = customType<{ data: string }>({
  dataType: () => 'text COLLATE "C"',
});

// IDs, keys, hashes and tokens: byte-wise comparison keeps joins, hashing and B-tree deduplication cheap.
export const key = customType<{
  data: string;
  config: { length: number };
  configRequired: true;
}>({
  dataType: ({ length }) => 'varchar(' + length + ') COLLATE "C"',
});

/** CHECK body for a fixed value list from @plant/contracts; a new value then shows up as a Drizzle migration. */
export const oneOf = (column: AnyPgColumn, values: readonly string[]): SQL =>
  // Values are compile-time constants, never user input.
  sql`${column} IN (${sql.raw(values.map((v) => `'${v}'`).join(','))})`;
