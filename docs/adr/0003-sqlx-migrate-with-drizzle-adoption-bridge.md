# Switching Schema Migrations to `sqlx::migrate!` with an Automatic Drizzle Adoption Bridge

Starting in Phase 4, we move ownership of all PostgreSQL schema migrations from Drizzle (`scripts/postgres-baseline.ts`) to `sqlx::migrate!` compiled into `plant-worker migrate [--seed]`, relocating all 16 SQL files to `services/migrations/{auth,bag_filter,compressed_air,consumables,drawings}/`. Because `drizzle.__drizzle_migrations` records `(id, hash, created_at)` (SHA-256 of SQL text, with no version column) whereas `sqlx` expects `_sqlx_migrations(version BIGINT, description TEXT, installed_on TIMESTAMPTZ, success BOOLEAN, checksum BYTEA, execution_time BIGINT)` with SHA-384 checksums, `plant-worker migrate` includes an idempotent adoption bridge that matches applied Drizzle rows by SQL SHA-256 hash whenever `_sqlx_migrations` is empty on an initialized database and seeds `_sqlx_migrations` with the exact embedded `sqlx` versions and SHA-384 checksums before running pending migrations.

## Considered Options

- **Keep Drizzle migrator in Node.js until the end of Phase 6**: Rejected because keeping Node.js/Drizzle solely for the `migrate` job blocks removing `drizzle-orm`, `pg`, and the Node migrate container image (`768m` VPS budget) and splits schema ownership away from the Rust code executing every query.
- **Manual one-off SQL script on VPS to bootstrap `_sqlx_migrations`**: Rejected because manual checksum seeding is error-prone across staging, developer machines, CI, and production restore drills.

## Consequences

- `drizzle.__drizzle_migrations` is left untouched as an audit trail; existing schemas are never re-applied or mutated during adoption.
- All `sqlx` queries across the workspace stay runtime-checked (`sqlx::query` / `sqlx::query_as`) with explicit integration/parity tests so `docker build --target builder` remains deterministic without a live PostgreSQL instance.
- CI must test both migration paths on every PR: (1) fresh empty PostgreSQL 18.7 bootstrap + `--seed`, and (2) upgrade of a database previously initialized by Drizzle (`drizzle.__drizzle_migrations`) followed by an idempotent second run.
