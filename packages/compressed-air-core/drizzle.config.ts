import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: './packages/compressed-air-core/src/schema.ts',
  out: './packages/compressed-air-core/migrations',
  dialect: 'mysql',
  dbCredentials: { url: process.env.COMPRESSED_AIR_MIGRATION_DATABASE_URL || '' },
});
