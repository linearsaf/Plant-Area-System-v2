use axum::Router;
use axum::routing::{get, post};
use tower_http::limit::RequestBodyLimitLayer;

use crate::handlers::admin_search;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/admin/search/status", get(admin_search::status))
        .route(
            "/api/admin/search/settings",
            get(admin_search::get_settings).put(admin_search::put_settings),
        )
        .route(
            "/api/admin/search/settings/reset",
            post(admin_search::post_settings_reset),
        )
        .route("/api/admin/search/flush", post(admin_search::post_flush))
        .route(
            "/api/admin/search/reindex",
            post(admin_search::post_reindex),
        )
        .route("/api/admin/search/test", post(admin_search::post_test))
        .layer(RequestBodyLimitLayer::new(256 * 1024))
}
