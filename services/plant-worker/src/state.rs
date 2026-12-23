use std::sync::{Arc, Mutex};

use plant_common::middleware::service_token::HasServiceToken;
use tokio::sync::Semaphore;

use crate::config::Config;
use crate::db::DbPools;
use crate::services::global_search::SearchCircuitBreaker;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Arc<DbPools>,
    pub http: reqwest::Client,
    /// Bounds concurrent password hashing/verification (scrypt uses 32 MiB/call; default 2).
    pub auth_hash_slots: Arc<Semaphore>,
    /// Bounds concurrent spreadsheet CPU/memory work inside the container budget.
    pub excel_slots: Arc<Semaphore>,
    /// Bounds concurrent Typst PDF compilations independently from Excel export/parse jobs.
    pub pdf_slots: Arc<Semaphore>,
    /// Protects global search from repeated slow Meilisearch timeouts (3 failures -> open 15s).
    pub search_breaker: Arc<Mutex<SearchCircuitBreaker>>,
}

impl HasServiceToken for AppState {
    fn service_token(&self) -> &str {
        &self.config.service_token
    }
}
