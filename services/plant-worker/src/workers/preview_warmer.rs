// Persistent page-1 preview warmer backed by PostgreSQL preview_warm_jobs + drawings-renderer.
use std::time::Duration;

use plant_common::middleware::service_token::TOKEN_HEADER;
use serde::Serialize;
use sqlx::{PgPool, Row};
use tokio_util::sync::CancellationToken;

use crate::workers::backoff_secs;

const WARMER_BACKOFF: [i64; 5] = [10, 30, 90, 300, 900];
const MAX_ATTEMPTS: i32 = 5;

#[derive(Debug, PartialEq, Eq)]
pub enum WarmOutcome {
    Warmed,
    Retryable(String),
    PermanentDrop(String),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct EnsurePayload<'a> {
    storage_key: &'a str,
}

pub fn warmer_backoff_seconds(attempt: i32) -> i64 {
    backoff_secs(attempt, &WARMER_BACKOFF)
}

pub async fn warm_one_via_renderer(
    http: &reqwest::Client,
    renderer_base: &str,
    service_token: &str,
    sha256: &str,
    storage_key: &str,
) -> WarmOutcome {
    let base = renderer_base.trim_end_matches('/');
    let ensure_url = format!("{base}/internal/documents/{sha256}/ensure");
    let ensure_res = http
        .post(&ensure_url)
        .header(TOKEN_HEADER, service_token)
        .timeout(Duration::from_secs(15))
        .json(&EnsurePayload { storage_key })
        .send()
        .await;

    match ensure_res {
        Ok(resp) => {
            let status = resp.status();
            let _ = resp.bytes().await;
            if status == reqwest::StatusCode::OK || status == reqwest::StatusCode::CREATED {
                // Document is present in renderer cache.
            } else if status == reqwest::StatusCode::BAD_REQUEST
                || status == reqwest::StatusCode::NOT_FOUND
                || status == reqwest::StatusCode::PAYLOAD_TOO_LARGE
                || status == reqwest::StatusCode::UNPROCESSABLE_ENTITY
            {
                return WarmOutcome::PermanentDrop(format!("ensure HTTP {status}"));
            } else {
                return WarmOutcome::Retryable(format!("ensure HTTP {status}"));
            }
        }
        Err(err) => return WarmOutcome::Retryable(format!("ensure request error: {err}")),
    }

    let preview_url = format!("{base}/internal/documents/{sha256}/pages/1/preview");
    let preview_res = http
        .get(&preview_url)
        .header(TOKEN_HEADER, service_token)
        .timeout(Duration::from_secs(20))
        .send()
        .await;

    match preview_res {
        Ok(resp) => {
            let status = resp.status();
            let _ = resp.bytes().await;
            if status == reqwest::StatusCode::OK {
                WarmOutcome::Warmed
            } else if status == reqwest::StatusCode::BAD_REQUEST
                || status == reqwest::StatusCode::NOT_FOUND
                || status == reqwest::StatusCode::UNPROCESSABLE_ENTITY
            {
                WarmOutcome::PermanentDrop(format!("preview HTTP {status}"))
            } else {
                WarmOutcome::Retryable(format!("preview HTTP {status}"))
            }
        }
        Err(err) => WarmOutcome::Retryable(format!("preview request error: {err}")),
    }
}

async fn claim_next_job(pool: &PgPool) -> Result<Option<(i64, String, String, i32)>, sqlx::Error> {
    let row = sqlx::query(
        r#"
        WITH picked AS (
          SELECT id
          FROM preview_warm_jobs
          WHERE next_attempt_at <= NOW()
          ORDER BY next_attempt_at ASC, id ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE preview_warm_jobs j
        SET next_attempt_at = NOW() + INTERVAL '60 seconds'
        FROM picked
        WHERE j.id = picked.id
        RETURNING j.id, j.sha256, j.storage_key, j.attempts
        "#,
    )
    .fetch_optional(pool)
    .await?;

    let Some(row) = row else {
        return Ok(None);
    };
    Ok(Some((
        row.try_get("id")?,
        row.try_get("sha256")?,
        row.try_get("storage_key")?,
        row.try_get("attempts")?,
    )))
}

async fn delete_job(pool: &PgPool, id: i64) -> Result<(), sqlx::Error> {
    sqlx::query("DELETE FROM preview_warm_jobs WHERE id = $1")
        .bind(id)
        .execute(pool)
        .await?;
    Ok(())
}

async fn retry_job(
    pool: &PgPool,
    id: i64,
    backoff_seconds: i64,
    error: &str,
) -> Result<(), sqlx::Error> {
    let truncated: String = error.chars().take(500).collect();
    sqlx::query(
        r#"
        UPDATE preview_warm_jobs
        SET attempts = attempts + 1,
            next_attempt_at = NOW() + ($2 * INTERVAL '1 second'),
            last_error = $3
        WHERE id = $1
        "#,
    )
    .bind(id)
    .bind(backoff_seconds)
    .bind(truncated)
    .execute(pool)
    .await?;
    Ok(())
}

pub async fn run_preview_warmer_loop(
    pool: PgPool,
    http: reqwest::Client,
    renderer_base: String,
    service_token: String,
    poll_interval: Duration,
    pace_delay: Duration,
    shutdown: CancellationToken,
) {
    tracing::info!("preview warmer worker started");
    loop {
        if shutdown.is_cancelled() {
            break;
        }
        let next = match claim_next_job(&pool).await {
            Ok(job) => job,
            Err(err) => {
                tracing::warn!(error = %err, "preview warmer claim_next_job failed");
                None
            }
        };

        let Some((id, sha256, storage_key, attempts)) = next else {
            tokio::select! {
                () = shutdown.cancelled() => break,
                () = tokio::time::sleep(poll_interval) => {}
            }
            continue;
        };

        match warm_one_via_renderer(&http, &renderer_base, &service_token, &sha256, &storage_key)
            .await
        {
            WarmOutcome::Warmed => {
                if let Err(err) = delete_job(&pool, id).await {
                    tracing::warn!(id, error = %err, "preview warmer delete failed");
                } else {
                    tracing::debug!(id, sha256, "preview warmed");
                }
            }
            WarmOutcome::PermanentDrop(reason) => {
                tracing::warn!(id, sha256, %reason, "preview warm dropped permanently");
                let _ = delete_job(&pool, id).await;
            }
            WarmOutcome::Retryable(reason) => {
                let next_attempt = attempts.saturating_add(1);
                if next_attempt >= MAX_ATTEMPTS {
                    tracing::warn!(
                        id,
                        sha256,
                        attempts = next_attempt,
                        %reason,
                        "preview warm exceeded max retries"
                    );
                    let _ = delete_job(&pool, id).await;
                } else {
                    let backoff = warmer_backoff_seconds(next_attempt);
                    tracing::warn!(id, sha256, next_attempt, backoff, %reason, "preview warm retry scheduled");
                    let _ = retry_job(&pool, id, backoff, &reason).await;
                }
            }
        }

        if !pace_delay.is_zero() {
            tokio::select! {
                () = shutdown.cancelled() => break,
                () = tokio::time::sleep(pace_delay) => {}
            }
        }
    }
    tracing::info!("preview warmer worker stopped");
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;
    use std::sync::{Arc, Mutex};

    use axum::{
        Json, Router,
        extract::{Path, State},
        http::{HeaderMap, StatusCode},
        routing::{get, post},
    };
    use serde::Deserialize;
    use tokio::net::TcpListener;

    #[derive(Clone)]
    struct MockRenderer {
        calls: Arc<Mutex<Vec<String>>>,
        ensure_override: Arc<Mutex<Option<StatusCode>>>,
        preview_override: Arc<Mutex<Option<StatusCode>>>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct EnsureReq {
        storage_key: String,
    }

    #[tokio::test]
    async fn warms_over_twenty_items_without_dropping_and_handles_retry_or_drop_statuses() {
        let state = MockRenderer {
            calls: Arc::new(Mutex::new(Vec::new())),
            ensure_override: Arc::new(Mutex::new(None)),
            preview_override: Arc::new(Mutex::new(None)),
        };

        async fn ensure_ep(
            State(st): State<MockRenderer>,
            headers: HeaderMap,
            Path(sha): Path<String>,
            Json(body): Json<EnsureReq>,
        ) -> StatusCode {
            if headers.get(TOKEN_HEADER).and_then(|v| v.to_str().ok()) != Some("tok") {
                return StatusCode::UNAUTHORIZED;
            }
            st.calls
                .lock()
                .unwrap()
                .push(format!("ensure:{sha}:{}", body.storage_key));
            if let Some(code) = *st.ensure_override.lock().unwrap() {
                return code;
            }
            StatusCode::CREATED
        }

        async fn preview_ep(
            State(st): State<MockRenderer>,
            Path(sha): Path<String>,
        ) -> (StatusCode, &'static str) {
            st.calls.lock().unwrap().push(format!("preview:{sha}"));
            if let Some(code) = *st.preview_override.lock().unwrap() {
                return (code, "");
            }
            (StatusCode::OK, "RIFF")
        }

        let app = Router::new()
            .route("/internal/documents/{sha}/ensure", post(ensure_ep))
            .route("/internal/documents/{sha}/pages/1/preview", get(preview_ep))
            .with_state(state.clone());

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await });

        let http = reqwest::Client::new();
        let base = format!("http://{addr}");

        // 1. Drain a batch of 25 queued items (> 20 in-memory cap) sequentially without drops.
        let mut queue: VecDeque<(String, String)> = (0..25)
            .map(|i| {
                (
                    format!("{i:064x}"),
                    format!("files/2026/{i:08x}-0000-4000-8000-000000000000.pdf"),
                )
            })
            .collect();
        let mut warmed = 0;
        while let Some((sha, key)) = queue.pop_front() {
            assert_eq!(
                warm_one_via_renderer(&http, &base, "tok", &sha, &key).await,
                WarmOutcome::Warmed
            );
            warmed += 1;
        }
        assert_eq!(warmed, 25);
        assert_eq!(state.calls.lock().unwrap().len(), 50);

        // 2. 503 or 501 from ensure -> Retryable, 404/422 -> PermanentDrop.
        *state.ensure_override.lock().unwrap() = Some(StatusCode::SERVICE_UNAVAILABLE);
        assert!(matches!(
            warm_one_via_renderer(&http, &base, "tok", &"a".repeat(64), "files/2026/a.pdf").await,
            WarmOutcome::Retryable(_)
        ));
        *state.ensure_override.lock().unwrap() = Some(StatusCode::NOT_IMPLEMENTED);
        assert!(matches!(
            warm_one_via_renderer(&http, &base, "tok", &"a".repeat(64), "files/2026/a.pdf").await,
            WarmOutcome::Retryable(_)
        ));
        *state.ensure_override.lock().unwrap() = Some(StatusCode::NOT_FOUND);
        assert!(matches!(
            warm_one_via_renderer(&http, &base, "tok", &"a".repeat(64), "files/2026/a.pdf").await,
            WarmOutcome::PermanentDrop(_)
        ));

        // 3. 503 on preview -> Retryable; 422 on preview -> PermanentDrop.
        *state.ensure_override.lock().unwrap() = None;
        *state.preview_override.lock().unwrap() = Some(StatusCode::SERVICE_UNAVAILABLE);
        assert!(matches!(
            warm_one_via_renderer(&http, &base, "tok", &"b".repeat(64), "files/2026/b.pdf").await,
            WarmOutcome::Retryable(_)
        ));
        *state.preview_override.lock().unwrap() = Some(StatusCode::UNPROCESSABLE_ENTITY);
        assert!(matches!(
            warm_one_via_renderer(&http, &base, "tok", &"b".repeat(64), "files/2026/b.pdf").await,
            WarmOutcome::PermanentDrop(_)
        ));

        assert_eq!(warmer_backoff_seconds(1), 10);
        assert_eq!(warmer_backoff_seconds(5), 900);

        server.abort();
    }
}
