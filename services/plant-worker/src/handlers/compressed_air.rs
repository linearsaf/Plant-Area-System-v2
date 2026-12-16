use std::time::Duration;

use axum::{
    Json,
    extract::State,
    http::{HeaderName, HeaderValue, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use plant_common::errors::AppError;

use crate::models::compressed_air::{DirectExportRequest, PressureMarginsRequest, TrendsRequest};
use crate::services::compressed_air_analytics::{
    query_direct_export_workbook, query_pressure_margins, query_trends,
};
use crate::services::excel_export;
use crate::state::AppState;

const XLSX_MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const HDR_EXPORT_ROWS: &str = "x-plant-export-rows";

fn require_cas_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.compressed_air.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Compressed Air worker belum dikonfigurasi.",
            "CAS_DB_UNAVAILABLE",
        )
    })
}

pub async fn trends(
    State(state): State<AppState>,
    Json(req): Json<TrendsRequest>,
) -> Result<Response, AppError> {
    let pool = require_cas_pool(&state)?;
    let res = query_trends(pool, &req, Utc::now()).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(res)).into_response())
}

pub async fn pressure_margins(
    State(state): State<AppState>,
    Json(req): Json<PressureMarginsRequest>,
) -> Result<Response, AppError> {
    let pool = require_cas_pool(&state)?;
    let res = query_pressure_margins(pool, &req, Utc::now()).await?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(res)).into_response())
}

pub async fn direct_export(
    State(state): State<AppState>,
    Json(req): Json<DirectExportRequest>,
) -> Result<Response, AppError> {
    let pool = require_cas_pool(&state)?;
    let wait = Duration::from_millis(state.config.excel_queue_timeout_ms);
    let permit = tokio::time::timeout(wait, state.excel_slots.clone().acquire_owned())
        .await
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?;

    let max_rows = state.config.max_export_rows;
    let (workbook_req, row_count) =
        query_direct_export_workbook(pool, &req, max_rows, Utc::now(), None).await?;
    let xlsx = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        excel_export::build_workbook(&workbook_req, max_rows)
    })
    .await
    .map_err(|_| AppError::internal("Gagal memproses workbook Excel."))??;

    let mut response = xlsx.into_response();
    let res_headers = response.headers_mut();
    res_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(XLSX_MIME));
    res_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    if let Ok(v) = HeaderValue::from_str(&row_count.to_string()) {
        res_headers.insert(HeaderName::from_static(HDR_EXPORT_ROWS), v);
    }
    Ok(response)
}
