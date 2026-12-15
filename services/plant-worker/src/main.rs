// plant-worker: internal spreadsheet export and parsing worker (no DB or PDFium dependencies).
mod config;
mod handlers;
mod models;
mod routes;
mod services;
mod state;

use std::net::SocketAddr;
use std::sync::Arc;

use plant_common::healthcheck::{run_healthcheck, shutdown_signal};
use plant_common::telemetry::init_tracing;
use tokio::sync::Semaphore;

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
    let excel_slots = Arc::new(Semaphore::new(config.excel_concurrency));
    let state = AppState {
        config: Arc::new(config),
        excel_slots,
    };
    let app = routes::router(state);
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
        .await
        .map_err(|e| format!("port {port} tidak dapat dibuka: {e}"))?;
    tracing::info!(port, "plant-worker ready");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
        .map_err(|e| e.to_string())
}
