# Native Rust Authentication Replacing Better Auth and Retiring `apps/auth`

We replace `better-auth` and the standalone `apps/auth` Next.js container with a native Rust `plant-auth` crate inside `plant-worker`, while moving the two authentication UI pages (`/auth/login` and `/auth/change-password`) into `apps/portal`. Existing user password hashes remain 100% compatible via Better Auth's `scrypt` verification (`NFKC`-normalized password, 32-byte UTF-8 hex salt string, `N=16384, r=16, p=1, dkLen=64`) with transparent lazy upgrade to `argon2id` on successful login or password change, and all session tokens switch via a one-time maintenance session reset to 32-byte random opaque tokens stored only as lowercase hex SHA-256 hashes with a fixed 8-hour TTL and zero-TTL (`0 ms`) PostgreSQL verification.

## Considered Options

- **Keep `apps/auth` + `better-auth` and only move domain backends to Rust**: Rejected because `better-auth` leaves a separate-transaction race window between `login_attempts` lock checks and credential verification, keeps an extra `512m` Node.js container and auth DB pool running solely for two login forms, and adds an internal HTTP hop on every `/_verify_*` subrequest.
- **Accept both Better Auth signed cookies and new Rust opaque tokens during transition**: Rejected because maintaining dual cookie/signature verification adds security surface and complexity that is unnecessary for an internal plant CMMS where a brief maintenance window can cleanly reset active sessions once.
- **Short-TTL (1–5s) in-memory session cache in `plant-worker`**: Rejected because instant revocation on logout, password reset, user deactivation, and grant revocation is a hard security invariant, and an indexed local PostgreSQL lookup by `sessions.token` hash completes in under 1 ms.

## Consequences

- `login_attempts` lock check, password verification (`spawn_blocking`, bounded by `AUTH_HASH_CONCURRENCY=2` to cap `scrypt` 32 MiB/call RAM spikes), `users.active` check, `sessions` insert, and `auth_audit` insert run inside one atomic PostgreSQL transaction.
- Storing lowercase hex SHA-256 hashes in `sessions.token` stays safe under the existing `public.plant_ci` case-insensitive collation while preserving the `UNIQUE` index.
- Production drops from 12 to 11 runtime containers at the end of Phase 4, reclaiming `512m` RAM and eliminating Node.js auth DB connections.
- Phase 4 deployment requires a scheduled maintenance window that truncates `plant_auth.sessions` once; users sign back in with their existing passwords without any password reset.
