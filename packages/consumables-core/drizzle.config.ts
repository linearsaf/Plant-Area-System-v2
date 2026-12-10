import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: './packages/consumables-core/src/postgres-schema.ts',
  out: './packages/consumables-core/postgres-migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.CONSUMABLES_DATABASE_URL || '' },
});
