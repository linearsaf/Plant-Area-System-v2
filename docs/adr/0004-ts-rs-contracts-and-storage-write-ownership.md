# Generated TypeScript Contracts (`ts-rs`) and Storage Write Ownership in `plant-worker`

We use `ts-rs` to export Rust API request/response DTOs into `packages/contracts/src/generated/` with a mandatory CI drift check, making Rust the single source of truth for wire contracts as the frontend prepares for a future SPA transition. In Phase 6B, write ownership of Drawing Control file storage (`object_store` with `fs` and `s3` drivers) transfers from the `drawings` Next.js container to `plant-worker`, removing storage volumes and S3 write credentials from Next.js while keeping `drawings-renderer` strictly read-only (`:ro` / `GetObject`).

## Considered Options

- **Hand-maintain TypeScript interfaces in `@plant/contracts` alongside Rust structs**: Rejected because migrating ~150+ endpoints across Phase 4–6 without automated contract generation invites silent camelCase, nullable, or decimal-string drift between Rust JSON responses and React components.
- **OpenAPI (`utoipa`) + codegen pipeline**: Rejected as heavier than needed for an internal monorepo where `ts-rs` exports direct TypeScript types during `cargo test` with minimal compile-time overhead and zero extra Node codegen toolchain.
- **Keep Drawing Control storage writes in Next.js or grant write access to `drawings-renderer`**: Rejected because keeping writes in Next.js prevents retiring Node backend dependencies and forces HTTP housekeeping callbacks, while granting writes to `drawings-renderer` violates the PDFium sandbox boundary defined in ADR 0001.

## Consequences

- CI runs `cargo test --workspace --locked` followed by `git diff --exit-code packages/contracts/src/generated` so any Rust DTO change without updated generated types fails fast.
- Once Phase 6B completes, `plant-worker` executes `staged-files` housekeeping directly against `plant_drawings` and `object_store`, retiring the internal HTTP callback `/drawings/internal/housekeeping/staged-files` and removing `@aws-sdk/client-s3` from `apps/drawings`.
- All remaining Next.js apps become thin UI shells with zero direct PostgreSQL, Drizzle, or object storage dependencies by the end of Phase 6D.
