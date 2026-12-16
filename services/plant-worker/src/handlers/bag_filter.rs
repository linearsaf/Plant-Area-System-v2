use axum::{
    Json,
    extract::State,
    http::header,
    response::{IntoResponse, Response},
};
use chrono::Utc;
use plant_common::errors::AppError;

use crate::models::bag_filter::{BagDashboardRequest, BagPortalSummaryRequest, BagSnapshotRequest};
use crate::services::bag_filter_analytics::{
    query_dashboard, query_portal_summary, query_snapshot,
};
use crate::state::AppState;

fn require_bag_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.bag_filter.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Bag Filter worker belum dikonfigurasi.",
            "BAG_DB_UNAVAILABLE",
        )
    })
}

pub async fn snapshot(
    State(state): State<AppState>,
    Json(req): Json<BagSnapshotRequest>,
) -> Result<Response, AppError> {
    let pool = require_bag_pool(&state)?;
    let res = query_snapshot(pool, &req, Utc::now().timestamp_millis()).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(res)).into_response())
}

pub async fn dashboard(
    State(state): State<AppState>,
    Json(req): Json<BagDashboardRequest>,
) -> Result<Response, AppError> {
    let pool = require_bag_pool(&state)?;
    let res = query_dashboard(pool, &req, Utc::now().timestamp_millis()).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(res)).into_response())
}

pub async fn portal_summary(
    State(state): State<AppState>,
    Json(req): Json<BagPortalSummaryRequest>,
) -> Result<Response, AppError> {
    let pool = require_bag_pool(&state)?;
    let res = query_portal_summary(pool, &req, Utc::now().timestamp_millis()).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(res)).into_response())
}
