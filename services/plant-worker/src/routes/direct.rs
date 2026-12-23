use axum::{
    Router,
    routing::{get, patch, post},
};
use tower_http::limit::RequestBodyLimitLayer;

use crate::handlers::{direct, direct_consumables, direct_drawings};
use crate::state::AppState;

const DIRECT_JSON_BODY_LIMIT: usize = 256 * 1024;

pub fn router() -> Router<AppState> {
    Router::new()
        .route("/api/search", get(direct::global_search))
        .route("/bag-filter/api/equipment", get(direct::bag_equipment_list))
        .route(
            "/bag-filter/api/equipment/{code}/state",
            get(direct::bag_equipment_state),
        )
        .route(
            "/bag-filter/api/equipment/{code}/batches",
            get(direct::bag_equipment_batches),
        )
        .route(
            "/bag-filter/api/equipment/{code}/positions",
            get(direct::bag_equipment_positions),
        )
        .route("/bag-filter/api/dashboard", get(direct::bag_dashboard))
        .route(
            "/bag-filter/api/portal-summary",
            get(direct::bag_portal_summary),
        )
        .route(
            "/bag-filter/api/portal-trend",
            get(direct::bag_portal_trend),
        )
        .route("/bag-filter/api/activity", get(direct::bag_activity))
        .route("/bag-filter/api/discovery", get(direct::bag_discovery))
        .route("/bag-filter/api/audit", get(direct::bag_audit))
        .route("/compressed-air/api/me", get(direct::cas_me))
        .route(
            "/compressed-air/api/portal-summary",
            get(direct::cas_portal_summary),
        )
        .route(
            "/compressed-air/api/portal-trend",
            get(direct::cas_portal_trend),
        )
        .route("/compressed-air/api/activity", get(direct::cas_activity))
        .route("/compressed-air/api/discovery", get(direct::cas_discovery))
        .route("/compressed-air/api/audit", get(direct::cas_audit))
        .route("/compressed-air/api/areas", get(direct::cas_areas))
        .route(
            "/compressed-air/api/areas/{id}/detail",
            get(direct::cas_area_detail),
        )
        .route(
            "/compressed-air/api/inspections/{area}/{date}",
            get(direct::cas_inspection_context),
        )
        .route(
            "/compressed-air/api/sessions/{id}/revisions",
            get(direct::cas_session_revisions),
        )
        .route(
            "/compressed-air/api/breakdowns",
            get(direct::cas_breakdowns_list),
        )
        .route(
            "/compressed-air/api/breakdowns/{id}",
            get(direct::cas_breakdown_detail),
        )
        .route(
            "/compressed-air/api/equipment",
            get(direct::cas_equipment_list),
        )
        .route(
            "/compressed-air/api/equipment/{id}/detail",
            get(direct::cas_equipment_detail),
        )
        .route("/compressed-air/api/dashboard", get(direct::cas_dashboard))
        .route("/compressed-air/api/trends", get(direct::cas_trends))
        .route(
            "/compressed-air/api/pressure-margins",
            get(direct::cas_pressure_margins),
        )
        .route("/compressed-air/api/watchlist", get(direct::cas_watchlist))
        .route(
            "/compressed-air/api/watchlist/{id}",
            get(direct::cas_watch_detail),
        )
        .route(
            "/compressed-air/api/thresholds",
            get(direct::cas_thresholds),
        )
        .route("/compressed-air/api/history", get(direct::cas_history))
        .route("/compressed-air/api/imports", get(direct::cas_imports_list))
        .route("/compressed-air/api/export/{kind}", get(direct::cas_export))
        .route(
            "/consumables/api/locations",
            get(direct_consumables::locations_gone)
                .post(direct_consumables::locations_gone_write)
                .patch(direct_consumables::locations_gone_write),
        )
        .route(
            "/consumables/api/locations/{*rest}",
            get(direct_consumables::locations_gone)
                .post(direct_consumables::locations_gone_write)
                .patch(direct_consumables::locations_gone_write),
        )
        .route(
            "/consumables/api/issues",
            post(direct_consumables::legacy_moves_gone),
        )
        .route(
            "/consumables/api/receipts",
            post(direct_consumables::legacy_moves_gone),
        )
        .route(
            "/consumables/api/consume-orders",
            post(direct_consumables::create_consume_order),
        )
        .route(
            "/consumables/api/return-orders",
            post(direct_consumables::create_return_order),
        )
        .route(
            "/consumables/api/picklist-receipts",
            post(direct_consumables::create_picklist_receipt),
        )
        .route(
            "/consumables/api/opening-balances",
            post(direct_consumables::create_opening_balance),
        )
        .route(
            "/consumables/api/adjustments",
            post(direct_consumables::create_adjustment),
        )
        .route("/consumables/api/search", get(direct_consumables::search))
        .route(
            "/consumables/api/catalog-search",
            get(direct_consumables::catalog_search),
        )
        .route(
            "/consumables/api/hec-suggestions",
            get(direct_consumables::hec_suggestions),
        )
        .route(
            "/consumables/api/documents",
            get(direct_consumables::list_documents),
        )
        .route(
            "/consumables/api/documents/{id}",
            get(direct_consumables::document_detail),
        )
        .route(
            "/consumables/api/documents/{id}/pdf",
            get(direct_consumables::document_pdf),
        )
        .route(
            "/consumables/api/categories",
            get(direct_consumables::categories),
        )
        .route(
            "/consumables/api/next-local-mmid",
            get(direct_consumables::next_local_mmid),
        )
        .route(
            "/consumables/api/materials",
            get(direct_consumables::list_materials).post(direct_consumables::create_material),
        )
        .route(
            "/consumables/api/materials/{id}",
            get(direct_consumables::material_detail).patch(direct_consumables::update_material),
        )
        .route(
            "/consumables/api/inventory",
            get(direct_consumables::list_inventory).post(direct_consumables::create_inventory),
        )
        .route(
            "/consumables/api/inventory/{id}",
            patch(direct_consumables::update_inventory),
        )
        .route(
            "/consumables/api/movements",
            get(direct_consumables::list_movements),
        )
        .route(
            "/consumables/api/movements/{id}",
            get(direct_consumables::movement_detail),
        )
        .route(
            "/consumables/api/audit",
            get(direct_consumables::audit_list),
        )
        .route(
            "/consumables/api/reconciliation",
            get(direct_consumables::reconciliation),
        )
        .route(
            "/consumables/api/portal-summary",
            get(direct_consumables::portal_summary),
        )
        .route(
            "/consumables/api/portal-trend",
            get(direct_consumables::portal_trend),
        )
        .route(
            "/consumables/api/dashboard",
            get(direct_consumables::dashboard),
        )
        .route(
            "/consumables/api/activity",
            get(direct_consumables::activity),
        )
        .route(
            "/consumables/api/discovery",
            get(direct_consumables::discovery),
        )
        .route("/drawings/api/me", get(direct_drawings::me))
        .route(
            "/drawings/api/portal-summary",
            get(direct_drawings::portal_summary),
        )
        .route(
            "/drawings/api/portal-trend",
            get(direct_drawings::portal_trend),
        )
        .route("/drawings/api/dashboard", get(direct_drawings::dashboard))
        .route("/drawings/api/activity", get(direct_drawings::activity))
        .route("/drawings/api/discovery", get(direct_drawings::discovery))
        .route(
            "/drawings/api/notifications",
            get(direct_drawings::notifications),
        )
        .route(
            "/drawings/api/notifications/actionable",
            get(direct_drawings::actionable_notifications),
        )
        .route(
            "/drawings/api/requests",
            get(direct_drawings::list_requests),
        )
        .route(
            "/drawings/api/requests/{id}",
            get(direct_drawings::request_detail),
        )
        .route("/drawings/api/masters", get(direct_drawings::masters))
        .route(
            "/drawings/api/drawings",
            get(direct_drawings::list_drawings),
        )
        .route(
            "/drawings/api/drawings/{id}",
            get(direct_drawings::drawing_detail),
        )
        .route(
            "/drawings/api/drawings/{id}/timeline",
            get(direct_drawings::drawing_timeline),
        )
        .route(
            "/drawings/api/drawing-owners",
            get(direct_drawings::drawing_owners),
        )
        .route(
            "/drawings/api/hac-suggestions",
            get(direct_drawings::hac_suggestions),
        )
        .route("/drawings/api/audit", get(direct_drawings::audit_list))
        .route("/drawings/api/people", get(direct_drawings::people))
        .route("/drawings/api/tasks", get(direct_drawings::tasks))
        .route(
            "/drawings/api/tasks/overview",
            get(direct_drawings::tasks_overview),
        )
        .route(
            "/drawings/api/tasks/count",
            get(direct_drawings::tasks_count),
        )
        .layer(RequestBodyLimitLayer::new(DIRECT_JSON_BODY_LIMIT))
}
