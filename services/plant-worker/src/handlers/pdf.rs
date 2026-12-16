use std::time::Duration;

use axum::{
    body::Body,
    extract::State,
    http::{HeaderMap, HeaderValue, header},
    response::{IntoResponse, Response},
};

use plant_common::errors::AppError;

use crate::handlers::excel::read_limited_body;
use crate::models::pdf::ConsumablesDocumentPdfRequest;
use crate::services::pdf_report;
use crate::state::AppState;

const PDF_MIME: &str = "application/pdf";

pub async fn consumables_document_pdf(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, AppError> {
    let raw = read_limited_body(
        &headers,
        body,
        state.config.max_pdf_report_json_bytes,
        "Payload dokumen PDF terlalu besar.",
    )
    .await?;

    let payload: ConsumablesDocumentPdfRequest = serde_json::from_slice(&raw)
        .map_err(|_| AppError::bad_request("Payload JSON dokumen PDF tidak valid."))?;

    let wait = Duration::from_millis(state.config.pdf_report_queue_timeout_ms);
    let permit = tokio::time::timeout(wait, state.pdf_slots.clone().acquire_owned())
        .await
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?;

    let timeout = Duration::from_millis(state.config.pdf_report_timeout_ms);
    let rendered =
        pdf_report::render_consumables_document_pdf(&payload, &state.config.typst_bin, timeout)
            .await;
    drop(permit);
    let (pdf, filename) = rendered?;

    let mut response = pdf.into_response();
    let res_headers = response.headers_mut();
    res_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(PDF_MIME));
    if let Ok(disp) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        res_headers.insert(header::CONTENT_DISPOSITION, disp);
    }
    res_headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    res_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}
