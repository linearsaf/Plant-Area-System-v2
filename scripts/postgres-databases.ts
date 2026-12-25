// Database metadata list used by scripts/test-operations.ts (zero pg / drizzle-orm deps).
export type DatabaseMeta = {
  name: string;
  core: string;
};

export const postgresOnlyTables = new Set(['search_outbox', 'search_settings', 'preview_warm_jobs']);

export function isPostgresOnlyTable(name: string): boolean {
  return postgresOnlyTables.has(name);
}

export const databases: readonly DatabaseMeta[] = [
  { name: 'plant_auth', core: 'auth-core' },
  { name: 'plant_bag_filter', core: 'bag-core' },
  { name: 'plant_consumables', core: 'consumables-core' },
  { name: 'plant_drawings', core: 'drawings-core' },
  { name: 'plant_compressed_air', core: 'compressed-air-core' },
];
