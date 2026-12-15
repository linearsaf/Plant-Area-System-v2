use axum::{Json, http::header, response::IntoResponse};

use crate::models::common::HealthResponse;

pub async fn live() -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(HealthResponse { ok: true }),
    )
}

pub async fn ready() -> impl IntoResponse {
    (
        [(header::CACHE_CONTROL, "no-store")],
        Json(HealthResponse { ok: true }),
    )
}
