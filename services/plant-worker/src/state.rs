use std::sync::Arc;

use plant_common::middleware::service_token::HasServiceToken;
use tokio::sync::Semaphore;

use crate::config::Config;
use crate::db::DbPools;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub db: Arc<DbPools>,
    pub http: reqwest::Client,
    /// Bounds concurrent spreadsheet CPU/memory work inside the 256 MB container budget.
    pub excel_slots: Arc<Semaphore>,
    /// Bounds concurrent Typst PDF compilations independently from Excel export/parse jobs.
    pub pdf_slots: Arc<Semaphore>,
}

impl HasServiceToken for AppState {
    fn service_token(&self) -> &str {
        &self.config.service_token
    }
}
