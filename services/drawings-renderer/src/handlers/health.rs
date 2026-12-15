use axum::{
    Json,
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
};

use crate::models::common::HealthResponse;
use crate::state::AppState;

pub async fn live() -> Json<HealthResponse> {
    Json(HealthResponse { ok: true })
}

pub async fn ready(State(state): State<AppState>) -> Response {
    if state.worker.is_alive() && state.cache.writable().await {
        Json(HealthResponse { ok: true }).into_response()
    } else {
        (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(HealthResponse { ok: false }),
        )
            .into_response()
    }
}
