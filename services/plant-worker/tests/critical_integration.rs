//! Critical backend integration tests executed directly against the real Docker test stack
//! (PostgreSQL 18.7 + Meilisearch + SeaweedFS S3 + drawings-renderer + plant-worker).
//!
//! Marked `#[ignore]` so offline `cargo test --workspace --locked` stays deterministic.
//! Run in CI / locally with:
//! `cargo test --locked -p plant-worker --test critical_integration -- --ignored --test-threads=1`

#[path = "critical/common.rs"]
mod common;

#[path = "critical/auth_migrate.rs"]
mod auth_migrate;

#[path = "critical/bag_concurrency.rs"]
mod bag_concurrency;

#[path = "critical/cas_concurrency.rs"]
mod cas_concurrency;

#[path = "critical/consumables_ledger.rs"]
mod consumables_ledger;

#[path = "critical/drawings_storage_workflow.rs"]
mod drawings_storage_workflow;

#[path = "critical/search_outbox_swap.rs"]
mod search_outbox_swap;
