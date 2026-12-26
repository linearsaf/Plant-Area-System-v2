// Scheduled cleanup of expired auth rows and staged drawing files.
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use chrono::Utc;
use plant_drawings::storage::DrawingsStorage;
use sqlx::PgPool;
use tokio_util::sync::CancellationToken;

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

pub async fn run_auth_housekeeping_loop(
    pool: PgPool,
    interval: Duration,
    jitter_secs: u64,
    shutdown: CancellationToken,
) {
    let mut delay = interval.min(Duration::from_secs(60)) + jitter_duration(jitter_secs);
    loop {
        tokio::select! {
            biased;
            () = shutdown.cancelled() => break,
            () = tokio::time::sleep(delay) => {}
        }
        match plant_auth::db::cleanup_expired_auth_rows(&pool, Utc::now(), 500).await {
            Ok((sessions, login_attempts)) if sessions > 0 || login_attempts > 0 => {
                tracing::info!(sessions, login_attempts, "expired auth rows removed");
            }
            Ok(_) => {}
            Err(err) => tracing::warn!(error = %err, "auth housekeeping failed"),
        }
        delay = interval + jitter_duration(jitter_secs);
    }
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

    #[test]
    fn jitter_duration_respects_bounds() {
        assert_eq!(jitter_duration(0), Duration::ZERO);
        assert!(jitter_duration(120) <= Duration::from_secs(120));
    }
}
