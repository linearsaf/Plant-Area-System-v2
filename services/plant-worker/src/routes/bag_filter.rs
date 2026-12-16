use axum::{Router, middleware, routing::post};
use tower_http::limit::RequestBodyLimitLayer;

use plant_common::middleware::service_token::require_token;

use crate::handlers::bag_filter;
use crate::state::AppState;

const MAX_BAG_JSON_BYTES: usize = 64 * 1024;

pub fn router(state: AppState) -> Router<AppState> {
    let route = Router::new()
        .route("/internal/bag-filter/snapshot", post(bag_filter::snapshot))
        .route(
            "/internal/bag-filter/dashboard",
            post(bag_filter::dashboard),
        )
        .route(
            "/internal/bag-filter/portal-summary",
            post(bag_filter::portal_summary),
        )
        .layer(RequestBodyLimitLayer::new(MAX_BAG_JSON_BYTES));

    route.route_layer(middleware::from_fn_with_state(
        state,
        require_token::<AppState>,
    ))
}
