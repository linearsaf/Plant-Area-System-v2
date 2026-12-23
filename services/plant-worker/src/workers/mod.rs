pub mod housekeeping;
pub mod preview_warmer;
pub mod search_outbox;

use plant_common::errors::AppError;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::state::AppState;

/// Validates a logical PDF storage key matching `packages/drawings-core/src/storage.ts`
/// (`files/<4-digit-year>/<36-char-lower-hex-or-hyphen-uuid>.pdf`).
pub fn validate_pdf_storage_key(raw: &str) -> Result<(), AppError> {
    if raw.is_empty()
        || raw.starts_with('/')
        || raw.ends_with('/')
        || raw.contains('\\')
        || raw.contains("..")
        || raw.bytes().any(|b| !b.is_ascii() || b < 0x20 || b == 0x7f)
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    let mut parts = raw.split('/');
    let (Some(prefix), Some(year), Some(filename), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(AppError::bad_request("Storage key tidak valid."));
    };

    if prefix != "files"
        || year.len() != 4
        || !year.bytes().all(|b| b.is_ascii_digit())
        || !filename.ends_with(".pdf")
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    let stem = &filename[..filename.len() - 4];
    if stem.len() != 36
        || !stem
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    Ok(())
}

pub fn backoff_secs(attempt: i32, table: &[i64]) -> i64 {
    let idx = usize::try_from(attempt.saturating_sub(1)).unwrap_or(0);
    table
        .get(idx)
        .copied()
        .unwrap_or_else(|| table.last().copied().unwrap_or(300))
}

/// Spawns configured background loops; skips gracefully when required DB pool/URLs are unset.
pub fn spawn_background_workers(
    state: &AppState,
    shutdown: CancellationToken,
) -> Vec<JoinHandle<()>> {
    let mut handles = Vec::new();
    let cfg = &state.config;

    if cfg.worker_search_outbox_enabled
        && let Some(meili_url) = cfg.meilisearch_url.as_ref()
    {
        let client = search_outbox::MeiliSyncClient::new(
            state.http.clone(),
            meili_url.clone(),
            cfg.meilisearch_master_key.clone(),
        );
        if let Some(pool) = state.db.drawings.clone() {
            let c = client.clone();
            let poll = std::time::Duration::from_millis(cfg.search_outbox_poll_ms);
            let batch = cfg.search_outbox_batch_size;
            let tok = shutdown.clone();
            handles.push(tokio::spawn(async move {
                search_outbox::run_drawings_outbox_loop(pool, c, poll, batch, tok).await;
            }));
        }
        if let Some(pool) = state.db.consumables.clone() {
            let poll = std::time::Duration::from_millis(cfg.search_outbox_poll_ms);
            let batch = cfg.search_outbox_batch_size;
            let tok = shutdown.clone();
            handles.push(tokio::spawn(async move {
                search_outbox::run_consumables_outbox_loop(pool, client, poll, batch, tok).await;
            }));
        }
    }

    if cfg.worker_preview_warmer_enabled
        && let (Some(pool), Some(renderer_url)) =
            (state.db.drawings.clone(), cfg.drawings_renderer_url.clone())
    {
        let http = state.http.clone();
        let service_token = cfg.service_token.clone();
        let poll = std::time::Duration::from_millis(cfg.preview_warmer_poll_ms);
        let pace = std::time::Duration::from_millis(cfg.preview_warmer_pace_ms);
        let tok = shutdown.clone();
        handles.push(tokio::spawn(async move {
            preview_warmer::run_preview_warmer_loop(
                pool,
                http,
                renderer_url,
                service_token,
                poll,
                pace,
                tok,
            )
            .await;
        }));
    }

    if cfg.worker_housekeeping_enabled {
        let interval = std::time::Duration::from_secs(cfg.housekeeping_interval_secs);
        let jitter_secs = cfg.housekeeping_jitter_secs;
        let limit = cfg.housekeeping_batch_limit;
        if let (Some(pool), Some(storage)) =
            (state.db.drawings.clone(), state.drawings_storage.clone())
        {
            handles.push(tokio::spawn(async move {
                housekeeping::run_direct_housekeeping_loop(
                    pool,
                    storage,
                    interval,
                    jitter_secs,
                    limit,
                    shutdown,
                )
                .await;
            }));
        } else if let Some(drawings_url) = cfg.drawings_internal_url.clone() {
            let http = state.http.clone();
            let service_token = cfg.service_token.clone();
            handles.push(tokio::spawn(async move {
                housekeeping::run_housekeeping_loop(
                    http,
                    drawings_url,
                    service_token,
                    interval,
                    jitter_secs,
                    limit,
                    shutdown,
                )
                .await;
            }));
        }
    }

    handles
}
