// Scheduled staged-file cleanup: runs directly in-process via `plant_drawings::files::cleanup_staged_files`
// when Drawings DB + RW storage are mounted, or falls back to the legacy HTTP callback otherwise.
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::Utc;
use plant_common::middleware::service_token::TOKEN_HEADER;
use plant_drawings::storage::DrawingsStorage;
use serde::{Deserialize, Serialize};
use sqlx::PgPool;
use tokio_util::sync::CancellationToken;

#[derive(Serialize)]
struct CleanupRequest {
    limit: u32,
}

#[derive(Deserialize)]
struct CleanupResponse {
    removed: u64,
}

pub async fn trigger_staged_cleanup(
    http: &reqwest::Client,
    drawings_internal_url: &str,
    service_token: &str,
    limit: u32,
) -> Result<u64, String> {
    let base = drawings_internal_url.trim_end_matches('/');
    let url = format!("{base}/drawings/internal/housekeeping/staged-files");
    let resp = http
        .post(&url)
        .header(TOKEN_HEADER, service_token)
        .timeout(Duration::from_secs(30))
        .json(&CleanupRequest { limit })
        .send()
        .await
        .map_err(|e| format!("housekeeping HTTP error: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("housekeeping HTTP {}", resp.status()));
    }
    let body: CleanupResponse = resp
        .json()
        .await
        .map_err(|e| format!("housekeeping JSON invalid: {e}"))?;
    Ok(body.removed)
}

fn jitter_duration(max_jitter_secs: u64) -> Duration {
    if max_jitter_secs == 0 {
        return Duration::ZERO;
    }
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos() as u64)
        .unwrap_or(0);
    Duration::from_secs(nanos % (max_jitter_secs + 1))
}

pub async fn run_housekeeping_loop(
    http: reqwest::Client,
    drawings_internal_url: String,
    service_token: String,
    interval: Duration,
    jitter_secs: u64,
    limit: u32,
    shutdown: CancellationToken,
) {
    tracing::info!(
        interval_secs = interval.as_secs(),
        limit,
        "housekeeping scheduler started"
    );
    // Delay slightly on startup so the drawings app container completes initialization first.
    let initial_delay = interval.min(Duration::from_secs(60)) + jitter_duration(jitter_secs);
    tokio::select! {
        () = shutdown.cancelled() => {
            tracing::info!("housekeeping scheduler stopped");
            return;
        }
        () = tokio::time::sleep(initial_delay) => {}
    }

    loop {
        if shutdown.is_cancelled() {
            break;
        }
        match trigger_staged_cleanup(&http, &drawings_internal_url, &service_token, limit).await {
            Ok(removed) => {
                if removed > 0 {
                    tracing::info!(removed, "staged drawings cleanup removed stale files");
                } else {
                    tracing::debug!("staged drawings cleanup completed (0 stale files)");
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, "staged drawings cleanup failed");
            }
        }
        let sleep_for = interval + jitter_duration(jitter_secs);
        tokio::select! {
            () = shutdown.cancelled() => break,
            () = tokio::time::sleep(sleep_for) => {}
        }
    }
    tracing::info!("housekeeping scheduler stopped");
}

pub async fn run_direct_housekeeping_loop(
    pool: PgPool,
    storage: Arc<DrawingsStorage>,
    interval: Duration,
    jitter_secs: u64,
    limit: u32,
    shutdown: CancellationToken,
) {
    tracing::info!(
        interval_secs = interval.as_secs(),
        limit,
        mode = "direct",
        "housekeeping scheduler started"
    );
    let initial_delay = interval.min(Duration::from_secs(60)) + jitter_duration(jitter_secs);
    tokio::select! {
        () = shutdown.cancelled() => {
            tracing::info!("housekeeping scheduler stopped");
            return;
        }
        () = tokio::time::sleep(initial_delay) => {}
    }

    loop {
        if shutdown.is_cancelled() {
            break;
        }
        match plant_drawings::files::cleanup_staged_files(
            &pool,
            &storage,
            Utc::now(),
            i64::from(limit),
        )
        .await
        {
            Ok(removed) => {
                if removed > 0 {
                    tracing::info!(
                        removed,
                        mode = "direct",
                        "staged drawings cleanup removed stale files"
                    );
                } else {
                    tracing::debug!(
                        mode = "direct",
                        "staged drawings cleanup completed (0 stale files)"
                    );
                }
            }
            Err(err) => {
                tracing::warn!(error = %err, mode = "direct", "staged drawings cleanup failed");
            }
        }
        let sleep_for = interval + jitter_duration(jitter_secs);
        tokio::select! {
            () = shutdown.cancelled() => break,
            () = tokio::time::sleep(sleep_for) => {}
        }
    }
    tracing::info!("housekeeping scheduler stopped");
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{Json, Router, extract::State, http::HeaderMap, http::StatusCode, routing::post};
    use serde::Deserialize;
    use std::sync::{
        Arc,
        atomic::{AtomicU32, Ordering},
    };
    use tokio::net::TcpListener;

    use crate::workers::validate_pdf_storage_key;

    #[test]
    fn validates_pdf_storage_keys_against_traversal_and_bad_formats() {
        assert!(
            validate_pdf_storage_key("files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf").is_ok()
        );
        for bad in [
            "",
            "../secret.pdf",
            "/etc/passwd",
            r"files\2026\01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.webp",
            "files/2026/UPPER-0000-0000-0000-000000000000.pdf",
        ] {
            assert!(validate_pdf_storage_key(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn triggers_internal_cleanup_endpoint_and_exits_cleanly_on_shutdown() {
        #[derive(Deserialize)]
        struct Body {
            limit: u32,
        }

        let last_limit = Arc::new(AtomicU32::new(0));
        async fn cleanup_ep(
            State(st): State<Arc<AtomicU32>>,
            headers: HeaderMap,
            Json(body): Json<Body>,
        ) -> Result<Json<serde_json::Value>, StatusCode> {
            if headers.get(TOKEN_HEADER).and_then(|v| v.to_str().ok()) != Some("tok-clean") {
                return Err(StatusCode::UNAUTHORIZED);
            }
            st.store(body.limit, Ordering::SeqCst);
            Ok(Json(serde_json::json!({ "ok": true, "removed": 3 })))
        }

        let app = Router::new()
            .route(
                "/drawings/internal/housekeeping/staged-files",
                post(cleanup_ep),
            )
            .with_state(last_limit.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await });

        let http = reqwest::Client::new();
        let removed = trigger_staged_cleanup(&http, &format!("http://{addr}"), "tok-clean", 50)
            .await
            .unwrap();
        assert_eq!(removed, 3);
        assert_eq!(last_limit.load(Ordering::SeqCst), 50);

        let tok = CancellationToken::new();
        let loop_task = tokio::spawn(run_housekeeping_loop(
            http,
            format!("http://{addr}"),
            "tok-clean".into(),
            Duration::from_secs(3600),
            0,
            50,
            tok.clone(),
        ));
        tokio::time::sleep(Duration::from_millis(20)).await;
        tok.cancel();
        tokio::time::timeout(Duration::from_secs(1), loop_task)
            .await
            .expect("housekeeping loop stops promptly on cancel")
            .unwrap();

        server.abort();
    }
}
