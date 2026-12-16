use axum::{Router, middleware, routing::post};
use tower_http::limit::RequestBodyLimitLayer;

use plant_common::middleware::service_token::require_token;

use crate::handlers::jobs;
use crate::state::AppState;

const MAX_JOB_JSON_BYTES: usize = 16 * 1024;

pub fn router(state: AppState) -> Router<AppState> {
    let route = Router::new()
        .route(
            "/internal/jobs/preview-warm",
            post(jobs::enqueue_preview_warm),
        )
        .layer(RequestBodyLimitLayer::new(MAX_JOB_JSON_BYTES));

    route.route_layer(middleware::from_fn_with_state(
        state,
        require_token::<AppState>,
    ))
}
