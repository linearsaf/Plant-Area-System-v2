use std::sync::Arc;

use plant_common::middleware::service_token::HasServiceToken;
use tokio::sync::Semaphore;

use crate::config::Config;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    /// Bounds concurrent spreadsheet CPU/memory work inside the 256 MB container budget.
    pub excel_slots: Arc<Semaphore>,
}

impl HasServiceToken for AppState {
    fn service_token(&self) -> &str {
        &self.config.service_token
    }
}
