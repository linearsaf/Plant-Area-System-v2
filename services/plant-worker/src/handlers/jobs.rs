use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::IntoResponse,
};

use plant_common::errors::AppError;
use plant_common::middleware::service_token::valid_sha256;

use crate::models::jobs::{EnqueuePreviewWarmRequest, EnqueuePreviewWarmResponse};
use crate::state::AppState;
use crate::workers::validate_pdf_storage_key;

/// Persists a preview-warming job in PostgreSQL `preview_warm_jobs` (idempotent on `sha256`).
pub async fn enqueue_preview_warm(
    State(state): State<AppState>,
    Json(body): Json<EnqueuePreviewWarmRequest>,
) -> Result<impl IntoResponse, AppError> {
    if !valid_sha256(&body.sha256) {
        return Err(AppError::bad_request(
            "sha256 harus 64 karakter hex huruf kecil.",
        ));
    }
    validate_pdf_storage_key(&body.storage_key)?;

    if !state.config.worker_preview_warmer_enabled {
        return Err(AppError::unavailable(
            "Preview warmer sedang dinonaktifkan.",
            "WARMER_UNAVAILABLE",
        ));
    }
    let Some(pool) = state.db.drawings.as_ref() else {
        return Err(AppError::unavailable(
            "Database drawing worker belum dikonfigurasi.",
            "WARMER_UNAVAILABLE",
        ));
    };

    sqlx::query(
        r#"
        INSERT INTO preview_warm_jobs (sha256, storage_key)
        VALUES ($1, $2)
        ON CONFLICT (sha256) DO NOTHING
        "#,
    )
    .bind(&body.sha256)
    .bind(&body.storage_key)
    .execute(pool)
    .await
    .map_err(|err| {
        tracing::warn!(error = %err, "enqueue_preview_warm failed");
        AppError::unavailable(
            "Gagal menyimpan antrean warm preview.",
            "WARMER_UNAVAILABLE",
        )
    })?;

    Ok((
        StatusCode::ACCEPTED,
        [(header::CACHE_CONTROL, "no-store")],
        Json(EnqueuePreviewWarmResponse {
            ok: true,
            queued: true,
        }),
    ))
}
