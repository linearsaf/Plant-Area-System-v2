import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: './packages/drawings-core/src/postgres-schema.ts',
  out: './packages/drawings-core/postgres-migrations',
  dialect: 'postgresql',
  dbCredentials: { url: process.env.DRAWINGS_DATABASE_URL || '' },
});
