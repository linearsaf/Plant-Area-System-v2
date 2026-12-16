use axum::{Router, middleware, routing::post};
use tower_http::limit::RequestBodyLimitLayer;

use plant_common::middleware::service_token::require_token;

use crate::handlers::pdf;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    let route = Router::new()
        .route(
            "/internal/pdf/consumables/document",
            post(pdf::consumables_document_pdf),
        )
        .layer(RequestBodyLimitLayer::new(
            state.config.max_pdf_report_json_bytes,
        ));

    route.route_layer(middleware::from_fn_with_state(
        state,
        require_token::<AppState>,
    ))
}
