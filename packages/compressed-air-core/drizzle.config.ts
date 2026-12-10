import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: './packages/compressed-air-core/src/schema.ts',
  out: './packages/compressed-air-core/postgres-migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.COMPRESSED_AIR_DATABASE_URL || '' },
});
