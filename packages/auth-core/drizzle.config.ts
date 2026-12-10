import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  dialect: 'postgresql',
  schema: './packages/auth-core/src/postgres-schema.ts',
  out: './packages/auth-core/postgres-migrations',
  dbCredentials: { url: process.env.AUTH_DATABASE_URL! },
});
