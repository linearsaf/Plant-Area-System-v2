use std::time::Duration;

use axum::{
    Json,
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};
use bytes::BytesMut;
use futures_util::StreamExt;

use plant_common::errors::AppError;

use crate::models::excel::{ExportWorkbookRequest, ParseExcelQuery};
use crate::services::excel_export;
use crate::services::excel_parse::{self, ParseLimits};
use crate::state::AppState;

const XLSX_MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

pub(crate) async fn read_limited_body(
    headers: &HeaderMap,
    body: Body,
    max: usize,
    too_large_msg: &'static str,
) -> Result<Vec<u8>, AppError> {
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<usize>().ok());
    if declared.is_some_and(|n| n > max) {
        return Err(AppError::payload_too_large(too_large_msg));
    }

    let capacity = declared.unwrap_or(0).min(max);
    let mut buf = BytesMut::with_capacity(capacity);
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| {
            if AppError::is_body_limit_error(&err) {
                AppError::payload_too_large(too_large_msg)
            } else {
                AppError::bad_request("Body terputus.")
            }
        })?;
        if buf.len().saturating_add(chunk.len()) > max {
            return Err(AppError::payload_too_large(too_large_msg));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf.to_vec())
}

pub async fn export_compressed_air(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, AppError> {
    let raw = read_limited_body(
        &headers,
        body,
        state.config.max_export_json_bytes,
        "Payload export terlalu besar.",
    )
    .await?;
    let payload: ExportWorkbookRequest = serde_json::from_slice(&raw)
        .map_err(|_| AppError::bad_request("Payload JSON export tidak valid."))?;

    let wait = Duration::from_millis(state.config.excel_queue_timeout_ms);
    let permit = tokio::time::timeout(wait, state.excel_slots.clone().acquire_owned())
        .await
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?;

    let max_rows = state.config.max_export_rows;
    let xlsx = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        excel_export::build_workbook(&payload, max_rows)
    })
    .await
    .map_err(|_| AppError::internal("Gagal memproses workbook Excel."))??;

    let mut response = xlsx.into_response();
    let res_headers = response.headers_mut();
    res_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(XLSX_MIME));
    res_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

pub async fn parse_excel(
    State(state): State<AppState>,
    Query(query): Query<ParseExcelQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, AppError> {
    let raw = read_limited_body(
        &headers,
        body,
        state.config.max_parse_bytes,
        "File Excel terlalu besar.",
    )
    .await?;
    if raw.is_empty() {
        return Err(AppError::file_invalid("File spreadsheet kosong."));
    }

    let wait = Duration::from_millis(state.config.excel_queue_timeout_ms);
    let permit = tokio::time::timeout(wait, state.excel_slots.clone().acquire_owned())
        .await
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?;

    let limits = ParseLimits {
        max_rows: state.config.max_parse_rows,
        max_cols: state.config.max_parse_cols,
        max_uncompressed_bytes: state.config.max_parse_uncompressed_bytes,
    };
    let parsed = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        excel_parse::parse_spreadsheet(raw, query.sheet.as_deref(), &limits)
    })
    .await
    .map_err(|_| AppError::internal("Gagal membaca file spreadsheet."))??;

    Ok(([(header::CACHE_CONTROL, "no-store")], Json(parsed)).into_response())
}
