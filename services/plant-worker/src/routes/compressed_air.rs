use axum::{Router, middleware, routing::post};
use tower_http::limit::RequestBodyLimitLayer;

use plant_common::middleware::service_token::require_token;

use crate::handlers::compressed_air;
use crate::state::AppState;

const MAX_CAS_JSON_BYTES: usize = 64 * 1024;

pub fn router(state: AppState) -> Router<AppState> {
    let route = Router::new()
        .route(
            "/internal/compressed-air/trends",
            post(compressed_air::trends),
        )
        .route(
            "/internal/compressed-air/pressure-margins",
            post(compressed_air::pressure_margins),
        )
        .route(
            "/internal/compressed-air/export",
            post(compressed_air::direct_export),
        )
        .layer(RequestBodyLimitLayer::new(MAX_CAS_JSON_BYTES));

    route.route_layer(middleware::from_fn_with_state(
        state,
        require_token::<AppState>,
    ))
}
