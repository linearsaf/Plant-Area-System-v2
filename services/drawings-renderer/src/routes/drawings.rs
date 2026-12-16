use axum::{
    Router, middleware,
    routing::{get, head, post},
};
use tower_http::limit::RequestBodyLimitLayer;

use crate::handlers::{media, pdf_pipeline, render};
use crate::middleware::service_token::require_token;
use crate::state::AppState;

pub fn router(state: AppState) -> Router<AppState> {
    let upload = Router::new()
        .route(
            "/internal/documents/{sha256}",
            head(render::head_document).put(render::put_document),
        )
        .route("/internal/pdf/process", post(pdf_pipeline::process_pdf))
        .route("/internal/pdf/stamp", post(pdf_pipeline::stamp_pdf))
        .layer(RequestBodyLimitLayer::new(
            state.config.max_pdf_bytes as usize,
        ));

    let image_upload = Router::new()
        .route("/internal/images/optimize", post(media::optimize_image))
        .layer(RequestBodyLimitLayer::new(
            state.config.max_image_bytes as usize,
        ));

    let standard = Router::new()
        .route(
            "/internal/documents/{sha256}/ensure",
            post(render::ensure_document),
        )
        .route("/internal/documents/{sha256}/pages", get(render::pages))
        .route(
            "/internal/documents/{sha256}/pages/{page}/preview",
            get(render::preview),
        )
        .route(
            "/internal/documents/{sha256}/pages/{page}/tile",
            get(render::tile),
        )
        .route(
            "/internal/documents/{sha256}/pages/1/stamp-slot",
            get(render::stamp_slot),
        )
        .route("/internal/qr", post(media::qr_matrix))
        .layer(RequestBodyLimitLayer::new(state.config.max_json_body_bytes));

    Router::new()
        .merge(upload)
        .merge(image_upload)
        .merge(standard)
        .route_layer(middleware::from_fn_with_state(
            state,
            require_token::<AppState>,
        ))
}
