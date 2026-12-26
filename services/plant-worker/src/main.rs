// plant-worker: native Rust auth, sqlx migrator, spreadsheet, Typst PDF, analytics & background worker.
mod config;
mod db;
mod handlers;
mod models;
mod ops;
mod routes;
mod services;
mod state;
mod workers;

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use plant_common::healthcheck::{run_healthcheck, shutdown_signal};
use plant_common::pg::build_lazy_pool;
use plant_common::telemetry::init_tracing;
use tokio::sync::Semaphore;
use tokio_util::sync::CancellationToken;

use crate::db::DbPools;
use crate::services::global_search::SearchCircuitBreaker;
use crate::state::AppState;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) == Some("parse-spreadsheet") {
        std::process::exit(services::excel_parse::run_spreadsheet_child(&args[2..]));
    }
    if args.iter().any(|a| a == "--healthcheck") {
        std::process::exit(run_healthcheck());
    }
    if args.get(1).map(String::as_str) == Some("migrate") {
        let seed = args.iter().any(|a| a == "--seed");
        std::process::exit(run_migrate_cli(seed));
    }
    if args.get(1).map(String::as_str) == Some("bootstrap") {
        std::process::exit(run_bootstrap_cli());
    }
    if args.get(1).map(String::as_str) == Some("ops") {
        std::process::exit(ops::run(&args[2..]));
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

fn run_migrate_cli(seed: bool) -> i32 {
    let target_url = match std::env::var("PLANT_POSTGRES_TARGET_URL") {
        Ok(v) if !v.trim().is_empty() => v,
        _ => {
            eprintln!(
                "{}",
                serde_json::json!({
                    "event": "postgres.baseline.failed",
                    "stage": "config",
                    "reason": "PLANT_POSTGRES_TARGET_URL wajib diisi."
                })
            );
            return 1;
        }
    };
    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("migrate runtime");
    match rt.block_on(plant_auth::migrator::run_all_migrations(&target_url, seed)) {
        Ok(()) => 0,
        Err(reason) => {
            eprintln!(
                "{}",
                serde_json::json!({
                    "event": "postgres.baseline.failed",
                    "stage": "migrate",
                    "reason": reason
                })
            );
            1
        }
    }
}

fn run_bootstrap_cli() -> i32 {
    let auth_url = match std::env::var("AUTH_DATABASE_URL") {
        Ok(v) if !v.trim().is_empty() => v,
        _ => {
            eprintln!("plant-worker bootstrap: AUTH_DATABASE_URL wajib diisi.");
            return 1;
        }
    };
    let email = std::env::var("BOOTSTRAP_EMAIL").unwrap_or_default();
    let name = std::env::var("BOOTSTRAP_NAME").unwrap_or_else(|_| "Admin Portal".to_string());
    let password = std::env::var("BOOTSTRAP_PASSWORD").unwrap_or_default();

    let rt = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .expect("bootstrap runtime");
    rt.block_on(async move {
        let pool = match build_lazy_pool(&auth_url, "AUTH_DATABASE_URL", 2) {
            Ok(p) => p,
            Err(e) => {
                eprintln!("plant-worker bootstrap: {e}");
                return 1;
            }
        };
        let res = plant_auth::db::bootstrap_admin(&pool, &email, &name, &password).await;
        pool.close().await;
        match res {
            Ok(msg) => {
                println!("{msg}");
                0
            }
            Err(err) => {
                eprintln!("plant-worker bootstrap: {err}");
                1
            }
        }
    })
}

async fn serve(config: config::Config) -> Result<(), String> {
    let port = config.port;
    let db = Arc::new(DbPools::from_config(&config)?);
    let http = reqwest::Client::builder()
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP client gagal diinisialisasi: {e}"))?;
    let drawings_storage = match config.drawings_storage_config()? {
        Some(storage_cfg) => Some(Arc::new(
            plant_drawings::storage::DrawingsStorage::from_config(&storage_cfg)
                .map_err(|e| format!("Drawings storage gagal diinisialisasi: {e}"))?,
        )),
        None => None,
    };
    let drawings_renderer = plant_drawings::renderer_client::RendererClient::new(
        http.clone(),
        config.drawings_renderer_url.clone(),
        config.service_token.clone(),
        config.drawings_rust_direct_storage,
    );
    let auth_hash_slots = Arc::new(Semaphore::new(config.auth_hash_concurrency));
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
        drawings_storage,
        drawings_renderer,
        auth_hash_slots,
        excel_slots,
        pdf_slots,
        search_breaker,
    };

    let shutdown = CancellationToken::new();
    let worker_handles = workers::spawn_background_workers(&state, shutdown.clone());
    tracing::info!(
        port,
        auth_db = state.db.auth.is_some(),
        drawings_db = state.db.drawings.is_some(),
        drawings_storage = state.drawings_storage.is_some(),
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
