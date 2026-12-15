use std::sync::Arc;

use plant_common::middleware::service_token::HasServiceToken;
use tokio::sync::Semaphore;

use crate::config::Config;
use crate::services::cache::Cache;
use crate::services::pdf::PdfEngine;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub cache: Arc<Cache>,
    pub worker: Arc<dyn PdfEngine>,
    /// WebP encoding and stamp-slot analysis run off the PDFium thread, bounded by semaphore.
    pub encoders: Arc<Semaphore>,
    /// High-memory image decode/resize jobs are bounded independently from PDF tile encoding.
    pub image_slots: Arc<Semaphore>,
}

impl HasServiceToken for AppState {
    fn service_token(&self) -> &str {
        &self.config.service_token
    }
}
