use std::time::Duration;

use axum::{
    Json,
    extract::State,
    http::{StatusCode, header},
    response::IntoResponse,
};

use crate::models::common::HealthResponse;
use crate::state::AppState;

pub async fn live() -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(HealthResponse { ok: true }),
    )
}

pub async fn ready(State(state): State<AppState>) -> impl IntoResponse {
    match state.db.check_ready(Duration::from_secs(2)).await {
        Ok(()) => (
            StatusCode::OK,
            [(header::CACHE_CONTROL, "no-store")],
            Json(HealthResponse { ok: true }),
        ),
        Err(reason) => {
            tracing::warn!(reason, "plant-worker readiness check failed");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                [(header::CACHE_CONTROL, "no-store")],
                Json(HealthResponse { ok: false }),
            )
        }
    }
}
