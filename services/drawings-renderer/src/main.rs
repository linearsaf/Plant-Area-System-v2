// drawings-renderer: internal PDF preview, tile, and QR sidecar for Drawing Control.
mod config;
mod errors;
mod handlers;
mod middleware;
mod models;
mod routes;
mod services;
mod state;

use std::net::SocketAddr;
use std::sync::Arc;
use std::time::Duration;

use plant_common::healthcheck::{run_healthcheck, shutdown_signal};
use plant_common::telemetry::init_tracing;
use tokio::sync::Semaphore;

use crate::config::StorageConfig;
use crate::services::cache::Cache;
use crate::services::pdf::{PdfEngine, PdfWorker};
use crate::services::storage::{ObjectStoreOrigin, OriginStorage};
use crate::state::AppState;

fn main() {
    if std::env::args().any(|a| a == "--healthcheck") {
        std::process::exit(run_healthcheck());
    }
    init_tracing();
    let config = match config::Config::from_env() {
        Ok(c) => c,
        Err(message) => {
            // Never echo values: the message names the variable only.
            eprintln!("drawings-renderer: {message}");
            std::process::exit(2);
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(config.tokio_worker_threads)
        .enable_all()
        .build()
        .expect("tokio runtime");
    if let Err(message) = runtime.block_on(serve(config)) {
        eprintln!("drawings-renderer: {message}");
        std::process::exit(1);
    }
}

async fn serve(config: config::Config) -> Result<(), String> {
    let cache = Cache::open(
        config.cache_dir.clone(),
        config.pdf_cache_max_bytes,
        config.tile_cache_max_bytes,
        config.memory_cache_max_bytes,
        Duration::from_secs(config.eviction_min_interval_secs),
    )
    .await
    .map_err(|e| format!("CACHE_DIR tidak dapat dipakai: {e}"))?;
    let worker: Arc<dyn PdfEngine> = Arc::new(PdfWorker::start(&config.pdfium_lib_path)?);
    let storage: Option<Arc<dyn OriginStorage>> = match config.storage.as_ref() {
        Some(cfg) => Some(Arc::new(ObjectStoreOrigin::from_config(cfg)?)),
        None => None,
    };
    let storage_mode = match config.storage.as_ref() {
        Some(StorageConfig::Fs { .. }) => "fs",
        Some(StorageConfig::S3 { .. }) => "s3",
        None => "disabled",
    };
    let cache = Arc::new(cache);
    // Trim a cache left over the limits by an earlier run or a smaller configuration.
    cache.schedule_eviction();
    let port = config.port;
    let encoders = Arc::new(Semaphore::new(config.encoder_concurrency));
    let image_slots = Arc::new(Semaphore::new(config.image_concurrency));
    let pdf_pipeline_slots = Arc::new(Semaphore::new(config.pdf_pipeline_concurrency));
    let heavy_media_slots = Arc::new(Semaphore::new(config.heavy_media_concurrency));
    let state = AppState {
        config: Arc::new(config),
        cache,
        worker: worker.clone(),
        storage,
        encoders,
        image_slots,
        pdf_pipeline_slots,
        heavy_media_slots,
    };
    let app = routes::router(state);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
        .await
        .map_err(|e| format!("port {port} tidak dapat dibuka: {e}"))?;
    tracing::info!(port, storage_mode, "drawings-renderer ready");
    let serve_result = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|e| e.to_string());
    let _ = tokio::task::spawn_blocking(move || worker.shutdown()).await;
    serve_result
}
