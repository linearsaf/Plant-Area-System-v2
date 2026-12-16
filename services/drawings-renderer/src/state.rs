use std::sync::Arc;

use plant_common::middleware::service_token::HasServiceToken;
use tokio::sync::Semaphore;

use crate::config::Config;
use crate::services::cache::Cache;
use crate::services::pdf::PdfEngine;
use crate::services::storage::OriginStorage;

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub cache: Arc<Cache>,
    pub worker: Arc<dyn PdfEngine>,
    /// Optional read-only origin storage for cache-miss PDF streaming without Node PUT.
    pub storage: Option<Arc<dyn OriginStorage>>,
    /// WebP encoding and stamp-slot analysis run off the PDFium thread, bounded by semaphore.
    pub encoders: Arc<Semaphore>,
    /// High-memory image decode/resize jobs are bounded independently from PDF tile encoding.
    pub image_slots: Arc<Semaphore>,
    /// PDF validation, raster recompression, qpdf linearization, and QR vector stamping semaphore.
    pub pdf_pipeline_slots: Arc<Semaphore>,
    /// Shared heavy-media semaphore bounding simultaneous image decode + PDF pipeline RAM inside 384m.
    pub heavy_media_slots: Arc<Semaphore>,
}

impl HasServiceToken for AppState {
    fn service_token(&self) -> &str {
        &self.config.service_token
    }
}
