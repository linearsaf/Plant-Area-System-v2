use axum::{Router, routing::get};

use crate::handlers::direct;
use crate::state::AppState;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/search", get(direct::global_search))
        .route(
            "/bag-filter/api/equipment/{code}/state",
            get(direct::bag_equipment_state),
        )
        .route("/bag-filter/api/dashboard", get(direct::bag_dashboard))
        .route(
            "/bag-filter/api/portal-summary",
            get(direct::bag_portal_summary),
        )
        .route("/compressed-air/api/trends", get(direct::cas_trends))
        .route(
            "/compressed-air/api/pressure-margins",
            get(direct::cas_pressure_margins),
        )
        .route("/compressed-air/api/export/{kind}", get(direct::cas_export))
}
