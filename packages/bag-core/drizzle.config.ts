import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  dialect: 'postgresql',
  schema: './packages/bag-core/src/postgres-schema.ts',
  out: './packages/bag-core/postgres-migrations',
  dbCredentials: { url: process.env.BAG_DATABASE_URL! },
});
