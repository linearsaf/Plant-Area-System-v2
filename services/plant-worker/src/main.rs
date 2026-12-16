// plant-worker: internal spreadsheet, Typst PDF receipt, and PostgreSQL background worker.
mod config;
mod db;
mod handlers;
mod models;
mod routes;
mod services;
mod state;
mod workers;

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use plant_common::healthcheck::{run_healthcheck, shutdown_signal};
use plant_common::telemetry::init_tracing;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use crate::db::DbPools;
use crate::services::global_search::SearchCircuitBreaker;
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
            eprintln!("plant-worker: {message}");
            std::process::exit(2);
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(config.tokio_worker_threads)
        .enable_all()
        .build()
        .expect("tokio runtime");
    if let Err(message) = runtime.block_on(serve(config)) {
        eprintln!("plant-worker: {message}");
        std::process::exit(1);
    }
}

async fn serve(config: config::Config) -> Result<(), String> {
    let port = config.port;
    let db = Arc::new(DbPools::from_config(&config)?);
    let http = reqwest::Client::builder()
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client gagal diinisialisasi: {e}"))?;
    let excel_slots = Arc::new(Semaphore::new(config.excel_concurrency));
    let pdf_slots = Arc::new(Semaphore::new(config.pdf_report_concurrency));
    let search_breaker = Arc::new(Mutex::new(SearchCircuitBreaker::new(
        3,
        Duration::from_secs(15),
    )));
    let state = AppState {
        config: Arc::new(config),
        db: db.clone(),
        http,
        excel_slots,
        pdf_slots,
        search_breaker,
    };

    let shutdown = CancellationToken::new();
    let worker_handles = workers::spawn_background_workers(&state, shutdown.clone());
    tracing::info!(
        port,
        drawings_db = state.db.drawings.is_some(),
        consumables_db = state.db.consumables.is_some(),
        compressed_air_db = state.db.compressed_air.is_some(),
        bag_filter_db = state.db.bag_filter.is_some(),
        background_workers = worker_handles.len(),
        "plant-worker ready"
    );

    let app = routes::router(state);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
        .await
        .map_err(|e| format!("port {port} tidak dapat dibuka: {e}"))?;

    let signal = async move {
        shutdown_signal().await;
        shutdown.cancel();
    };
    let serve_result = axum::serve(listener, app)
        .with_graceful_shutdown(signal)
        .await
        .map_err(|e| e.to_string());

    // Wait briefly for background loops to drain current batch cleanly before closing pools.
    let _ = tokio::time::timeout(Duration::from_secs(10), async {
        for handle in worker_handles {
            let _ = handle.await;
        }
    })
    .await;
    db.close().await;

    serve_result
}
