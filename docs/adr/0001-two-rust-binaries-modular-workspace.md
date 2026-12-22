# Two Rust Binaries in One Modular Cargo Workspace

We keep exactly two deployed Rust binaries and containers — `drawings-renderer` and `plant-worker` — while expanding Rust to own 100% of the application backend through domain library crates (`services/crates/plant-{common,auth,bag,cas,consumables,drawings}`) inside a single Cargo workspace. `drawings-renderer` remains a strictly isolated media/PDF sandbox with zero PostgreSQL credentials and read-only (`:ro` / `GetObject`) origin storage access, while `plant-worker` keeps its existing Docker service and container name (`tq-cmms-plant-worker-1`) and hosts all database-backed APIs, background workers, and migrations.

## Considered Options

- **Split into 5–6 per-domain Rust microservices**: Rejected because the production VPS runs on a shared 5 vCPU / 8.7 GB RAM host with PostgreSQL `max_connections=80`. Separate binaries multiply idle memory, connection pools, Docker build layers, and operational scripts without giving independent scaling benefits on a single host.
- **Collapse into a single Rust binary**: Rejected because PDFium (`libpdfium.so`), raster image decoding, and `qpdf` process untrusted CAD/PDF inputs and carry native memory-safety and OOM risks. Keeping `drawings-renderer` separate guarantees a PDFium crash or OOM cannot reach PostgreSQL credentials or write-enabled storage.
- **Rename `plant-worker` to `plant-api`**: Rejected to avoid churn across VPS systemd health checks, `tq-cmms-ops` monitoring scripts, and Compose release tags while the internal Cargo workspace already separates domain boundaries cleanly.

## Consequences

- `drawings-renderer` stays under a hard `384m` memory ceiling and never depends on `sqlx`.
- `plant-worker` grows from `256m / 0.75 CPU` to `384m / 1.25 CPU` in Phase 4 (funded by the `512m` freed when retiring `apps/auth`) and owns all PostgreSQL pools in a single bounded budget (`<= 16` connections total across 5 databases).
- Every domain crate can be tested and evolved independently while shipping as one lean, zero-OpenSSL (`tls-rustls`) release binary.
