# Retire TypeScript Core Packages and Unify Production Ops & Integration Tests in Rust

We retire all six TypeScript backend packages (`packages/{auth,bag,consumables,drawings,compressed-air,search}-core`), all Node.js ORM/database/storage/media dependencies (`drizzle-orm`, `drizzle-kit`, `pg`, `mysql2`, `@aws-sdk/client-s3`, `meilisearch`, `sharp`, `@cantoo/pdf-lib`), and the production `plant-tools` Node.js ops image in favor of Rust `plant-worker` (`plant-worker ops ...` subcommands + Rust integration tests against PostgreSQL 18.7, Meilisearch, and S3). After this retirement, Node.js/TypeScript exists strictly for the five stateless Next.js UI shells (`apps/*`), shared UI/contracts/SSR helpers (`packages/{ui,contracts,server}`), and Playwright E2E/browser verification.

## Considered Options

- **Keep `packages/*-core` solely for ops scripts and Node integration tests**: Rejected because retaining ~22,000 lines of unused TypeScript backend code alongside Rust duplicates every schema, RBAC rule, and query; worse, CI's `tests/integration/*.test.ts` continued testing retired TypeScript code instead of the production Rust binary.
- **Keep `pg` in root `devDependencies` for E2E fixture setup and dev scripts**: Rejected because E2E setup should exercise the live `plant-worker` HTTP APIs (avoiding hash/schema drift such as Better Auth `scrypt` vs Rust `argon2id`), and occasional low-level SQL resets/assertions in local dev or test scripts can invoke `docker exec -T postgres psql` without maintaining a Node PostgreSQL client stack.
- **Delete Compose services `drawings-ops` and `search-ops` completely**: Rejected in favor of keeping both service names under `profiles: [ops]` while switching their `image` from `plant-tools` to `plant-worker`, preserving operator mental models and `compose.drawings-s3.yaml` overrides while eliminating the production `plant-tools` image.

## Consequences

- `apps/*`, `packages/*`, and root `package.json` carry **zero** `pg`, `drizzle-orm`, `drizzle-kit`, `mysql2`, `@aws-sdk/client-s3`, `meilisearch`, `sharp`, or `@cantoo/pdf-lib` dependencies; CI no longer boots a `mysql:8.4` legacy container.
- All production operational commands (`drawings reconcile`, `drawings storage-copy`, `drawings import-legacy`, `search reindex`, `consumables reconcile`, `consumables import`) ship inside the single zero-OpenSSL `plant-worker` binary and are documented in `.agents/skills/tq-cmms-ops`.
- Critical backend invariants (row-level locking, concurrency, transactional rollback, S3 conditional PUT/readback, Meilisearch zero-downtime `swapIndexes`, Drizzle→`sqlx` adoption bridge, and `scrypt`→`argon2id` lazy upgrade + rate limiter) are verified directly against the production Rust code in `services/plant-worker/tests/`.
- `packages/server` drops `./postgres` and `./postgres-schema` exports and becomes a pure stateless SSR helper; `services/migrations/` becomes the sole source of truth for all PostgreSQL DDL.
