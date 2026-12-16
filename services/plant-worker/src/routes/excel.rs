use axum::{Router, middleware, routing::post};
use tower_http::limit::RequestBodyLimitLayer;

use plant_common::middleware::service_token::require_token;

use crate::handlers::excel;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    let export_route = Router::new()
        .route(
            "/internal/excel/compressed-air/export",
            post(excel::export_compressed_air),
        )
        .layer(RequestBodyLimitLayer::new(
            state.config.max_export_json_bytes,
        ));

    let parse_route = Router::new()
        .route("/internal/excel/parse", post(excel::parse_excel))
        .layer(RequestBodyLimitLayer::new(state.config.max_parse_bytes));

    Router::new()
        .merge(export_route)
        .merge(parse_route)
        .route_layer(middleware::from_fn_with_state(
            state,
            require_token::<AppState>,
        ))
}
