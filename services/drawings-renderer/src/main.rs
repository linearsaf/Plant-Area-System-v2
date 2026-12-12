// drawings-renderer: internal PDF preview/tile sidecar for the Drawing Database.
// See docs/DRAWING-RUST-TILE-VIEWER-PRD.md §5.
mod auth;
mod cache;
mod config;
mod pdf;
mod pyramid;
mod qr;
mod routes;
mod slot;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::Semaphore;

fn main() {
    if std::env::args().any(|a| a == "--healthcheck") {
        std::process::exit(healthcheck());
    }
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env().unwrap_or_else(|_| "info".into()),
        )
        .with_target(false)
        .init();
    let config = match config::Config::from_env() {
        Ok(c) => c,
        Err(message) => {
            // Never echo values: the message names the variable only.
            eprintln!("drawings-renderer: {message}");
            std::process::exit(2);
        }
    };
    let runtime = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(2)
        .enable_all()
        .build()
        .expect("tokio runtime");
    if let Err(message) = runtime.block_on(serve(config)) {
        eprintln!("drawings-renderer: {message}");
        std::process::exit(1);
    }
}

async fn serve(config: config::Config) -> Result<(), String> {
    let cache = cache::Cache::new(
        config.cache_dir.clone(),
        config.pdf_cache_max_bytes,
        config.tile_cache_max_bytes,
    )
    .map_err(|e| format!("CACHE_DIR tidak dapat dipakai: {e}"))?;
    let worker = pdf::PdfWorker::start(&config.pdfium_lib_path)?;
    let cache = Arc::new(cache);
    // Trim a cache left over the limits by an earlier run or a smaller configuration.
    cache.schedule_eviction();
    let port = config.port;
    let state = routes::AppState {
        config: Arc::new(config),
        cache,
        worker,
        encoders: Arc::new(Semaphore::new(2)),
    };
    let app = routes::router(state).layer(tower_http::trace::TraceLayer::new_for_http());
    let listener = tokio::net::TcpListener::bind(SocketAddr::from(([0, 0, 0, 0], port)))
        .await
        .map_err(|e| format!("port {port} tidak dapat dibuka: {e}"))?;
    tracing::info!(port, "drawings-renderer ready");
    axum::serve(listener, app)
        .with_graceful_shutdown(shutdown())
        .await
        .map_err(|e| e.to_string())
}

async fn shutdown() {
    let interrupt = tokio::signal::ctrl_c();
    #[cfg(unix)]
    {
        let mut term = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
            .expect("SIGTERM handler");
        tokio::select! { _ = interrupt => {}, _ = term.recv() => {} }
    }
    #[cfg(not(unix))]
    let _ = interrupt.await;
}

/// `--healthcheck`: GET /health/ready on loopback without curl/wget in the image. Exit 0 = healthy.
fn healthcheck() -> i32 {
    let port: u16 = std::env::var("PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8080);
    let attempt = || -> std::io::Result<bool> {
        let mut stream =
            TcpStream::connect_timeout(&SocketAddr::from(([127, 0, 0, 1], port)), Duration::from_secs(3))?;
        stream.set_read_timeout(Some(Duration::from_secs(5)))?;
        stream.write_all(b"GET /health/ready HTTP/1.0\r\nHost: localhost\r\n\r\n")?;
        let mut head = [0u8; 12];
        stream.read_exact(&mut head)?;
        Ok(head.starts_with(b"HTTP/1.") && &head[9..12] == b"200")
    };
    if attempt().unwrap_or(false) { 0 } else { 1 }
}
