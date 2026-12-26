// Direct Nginx Strangler public GET and mutating handlers for Consumable Room R22.
use std::time::Duration;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use plant_common::errors::AppError;
use plant_common::origin::verify_origin;
use plant_consumables::reads::{
    DocumentListParams, InventoryListParams, MaterialListParams, MeiliQueryCtx, MovementListParams,
    can_consume, cost_center_label, format_material_display, format_quantity_id,
};
use plant_consumables::writes::{StockActor, WriteError};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::models::pdf::{
    ConsumablesChannel, ConsumablesDocumentPdfRequest, ConsumablesDocumentType,
    ConsumablesPdfDocument, ConsumablesPdfLine,
};
use crate::services::auth::{consumables_role, fetch_identity};
use crate::services::pdf_report;
use crate::state::AppState;

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");
const PDF_MIME: &str = "application/pdf";

fn with_direct_headers<T: serde::Serialize>(value: T) -> Response {
    with_direct_status(StatusCode::OK, value)
}

fn with_direct_status<T: serde::Serialize>(status: StatusCode, value: T) -> Response {
    let mut res = (status, [(header::CACHE_CONTROL, "no-store")], Json(value)).into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    res
}

fn parse_json_body(bytes: &Bytes) -> Result<Value, AppError> {
    serde_json::from_slice(bytes).map_err(|_| AppError::bad_request("JSON tidak valid."))
}

fn idempotency_key_header(headers: &HeaderMap) -> Option<&str> {
    headers.get("idempotency-key").and_then(|v| v.to_str().ok())
}

fn map_write_err(err: WriteError) -> Result<Response, AppError> {
    match err {
        WriteError::App(e) => Err(e),
        WriteError::DocumentConflict(lines) => Ok(with_direct_status(
            StatusCode::CONFLICT,
            json!({
                "error": "Ada baris yang perlu ditinjau. Saldo belum diubah.",
                "code": "STOCK_LINE_CONFLICT",
                "lines": lines,
            }),
        )),
    }
}

fn require_consumables_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.consumables.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Consumables worker belum dikonfigurasi.",
            "CONSUMABLES_DB_UNAVAILABLE",
        )
    })
}

fn percent_decode_lower(raw: &str) -> String {
    let bytes = raw.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hi = (bytes[i + 1] as char).to_digit(16);
            let lo = (bytes[i + 2] as char).to_digit(16);
            if let (Some(h), Some(l)) = (hi, lo) {
                out.push(((h << 4) | l) as u8);
                i += 3;
                continue;
            }
        }
        out.push(if bytes[i] == b'+' { b' ' } else { bytes[i] });
        i += 1;
    }
    String::from_utf8_lossy(&out).to_ascii_lowercase()
}

fn reject_location_query(uri: &Uri) -> Result<(), AppError> {
    if let Some(q) = uri.query() {
        for pair in q.split('&') {
            let key = pair.split('=').next().unwrap_or("");
            if percent_decode_lower(key).contains("location") {
                return Err(AppError::bad_request(
                    "Filter lokasi tidak digunakan pada R22.",
                ));
            }
        }
    }
    Ok(())
}

fn meili_ctx(state: &AppState) -> MeiliQueryCtx<'_> {
    MeiliQueryCtx {
        http: &state.http,
        url: state.config.meilisearch_url.as_deref(),
        key: state.config.meilisearch_master_key.as_deref(),
        breaker: &state.search_breaker,
    }
}

fn parse_opt_i64(raw: Option<&str>, bad_msg: &str) -> Result<Option<i64>, AppError> {
    match raw.filter(|s| !s.is_empty()) {
        Some(v) => v
            .parse::<i64>()
            .map(Some)
            .map_err(|_| AppError::bad_request(bad_msg)),
        None => Ok(None),
    }
}

pub async fn locations_gone(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    let mut res = (
        StatusCode::GONE,
        [(header::CACHE_CONTROL, "no-store")],
        Json(json!({ "error": "Pengelolaan lokasi tidak digunakan. R22 memakai satu stok." })),
    )
        .into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    Ok(res)
}

#[derive(Deserialize)]
pub struct QueryText {
    pub q: Option<String>,
}

pub async fn search(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<QueryText>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::search_materials(
        pool,
        &meili_ctx(&state),
        query.q.as_deref().unwrap_or(""),
        false,
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn catalog_search(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<QueryText>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = consumables_role(&actor)?;
    if !can_consume(&role, "receive") {
        return Err(AppError::forbidden(
            "Akses Consumable Room belum diberikan.",
            "FORBIDDEN",
        ));
    }
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::search_materials(
        pool,
        &meili_ctx(&state),
        query.q.as_deref().unwrap_or(""),
        true,
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn hec_suggestions(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<QueryText>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res =
        plant_consumables::reads::hec_suggestions(pool, query.q.as_deref().unwrap_or("")).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentsQuery {
    pub q: Option<String>,
    #[serde(rename = "type")]
    pub doc_type: Option<String>,
    pub reservation_no: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

pub async fn list_documents(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<DocumentsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let limit = parse_opt_i64(query.limit.as_deref(), "Limit harus 1–50.")?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::list_documents(
        pool,
        &meili_ctx(&state),
        DocumentListParams {
            q: query.q.as_deref(),
            doc_type: query.doc_type.as_deref(),
            reservation_no: query.reservation_no.as_deref(),
            from: query.from.as_deref(),
            to: query.to.as_deref(),
            cursor: query.cursor.as_deref(),
            limit,
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn document_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::document_detail(pool, &id).await?;
    Ok(with_direct_headers(res))
}

pub async fn document_pdf(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let detail = plant_consumables::reads::document_detail(pool, &id).await?;

    let d = &detail.document;
    let doc_type = match d.r#type.as_str() {
        "consume" => ConsumablesDocumentType::Consume,
        "return" => ConsumablesDocumentType::Return,
        "picklist" => ConsumablesDocumentType::Picklist,
        _ => return Err(AppError::bad_request("Jenis dokumen tidak valid.")),
    };
    let channel = match d.channel.as_str() {
        "cashier" => ConsumablesChannel::Cashier,
        _ => ConsumablesChannel::SelfService,
    };
    let hec_or_location = if !d.hec.is_empty() {
        d.hec.clone()
    } else {
        d.functional_location.clone()
    };

    let payload = ConsumablesDocumentPdfRequest {
        document: ConsumablesPdfDocument {
            number: d.number.clone(),
            doc_type,
            created_at: d.created_at.clone(),
            hec_or_location,
            wo: d.wo.clone(),
            note: d.note.clone(),
            requester_name: d.requester_name.clone(),
            requester_nik: d.requester_nik.clone(),
            actor_name: d.actor_name.clone(),
            channel,
            source_ref: d.source_ref.clone(),
            reservation_no: d.reservation_no.clone(),
            equipment_no: d.equipment_no.clone(),
            cost_center_label: cost_center_label(&d.cost_center),
            functional_location: d.functional_location.clone(),
            required_date: d.required_date.clone().unwrap_or_default(),
        },
        lines: detail
            .lines
            .iter()
            .map(|l| {
                let (primary_name, spec) =
                    format_material_display(l.common_name.as_deref(), &l.description);
                let has_sap = l.sap_quantity.as_deref().is_some_and(|s| !s.is_empty())
                    && l.sap_unit.as_deref().is_some_and(|s| !s.is_empty());
                ConsumablesPdfLine {
                    line_no: l.line_no.unwrap_or(1).max(1) as u32,
                    mmid: l.mmid.clone(),
                    primary_name,
                    description: spec,
                    quantity_display: format_quantity_id(l.quantity.trim_start_matches('-')),
                    unit: l.unit.clone(),
                    sap_quantity_display: if has_sap {
                        l.sap_quantity.as_deref().map(format_quantity_id)
                    } else {
                        None
                    },
                    sap_unit: if has_sap { l.sap_unit.clone() } else { None },
                    pack_size_display: if has_sap {
                        l.pack_size.as_deref().map(format_quantity_id)
                    } else {
                        None
                    },
                }
            })
            .collect(),
    };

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
    res_headers.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    Ok(response)
}

pub async fn categories(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::list_categories(pool).await?;
    Ok(with_direct_headers(res))
}

pub async fn next_local_mmid(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = consumables_role(&actor)?;
    if !can_consume(&role, "receive") {
        return Err(AppError::forbidden(
            "Akses Consumable Room belum diberikan.",
            "FORBIDDEN",
        ));
    }
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::next_local_mmid(pool).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct MaterialsQuery {
    pub q: Option<String>,
    pub category: Option<String>,
    pub active: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

pub async fn list_materials(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<MaterialsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let limit = parse_opt_i64(query.limit.as_deref(), "Limit harus 1–50.")?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::list_materials(
        pool,
        &meili_ctx(&state),
        MaterialListParams {
            q: query.q.as_deref(),
            category: query.category.as_deref(),
            active: query.active.as_deref(),
            cursor: query.cursor.as_deref(),
            limit,
            master_only: false,
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn material_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::material_detail(pool, &id).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InventoryQuery {
    pub q: Option<String>,
    pub material_id: Option<String>,
    pub category: Option<String>,
    pub active: Option<String>,
    pub availability: Option<String>,
    pub sort: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<String>,
    pub include_counts: Option<bool>,
}

pub async fn list_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<InventoryQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let limit = parse_opt_i64(query.limit.as_deref(), "Limit harus 1–50.")?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::list_inventory(
        pool,
        &meili_ctx(&state),
        InventoryListParams {
            q: query.q.as_deref(),
            material_id: query.material_id.as_deref(),
            category: query.category.as_deref(),
            active: query.active.as_deref(),
            availability: query.availability.as_deref(),
            sort: query.sort.as_deref(),
            cursor: query.cursor.as_deref(),
            limit,
            include_counts: query.include_counts.unwrap_or(true),
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MovementsQuery {
    pub q: Option<String>,
    pub material_id: Option<String>,
    pub document_id: Option<String>,
    #[serde(rename = "type")]
    pub move_type: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

pub async fn list_movements(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<MovementsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let limit = parse_opt_i64(query.limit.as_deref(), "Limit harus 1–50.")?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::list_movements(
        pool,
        MovementListParams {
            q: query.q.as_deref(),
            material_id: query.material_id.as_deref(),
            document_id: query.document_id.as_deref(),
            move_type: query.move_type.as_deref(),
            from: query.from.as_deref(),
            to: query.to.as_deref(),
            cursor: query.cursor.as_deref(),
            limit,
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn movement_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::movement_detail(pool, &id).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct AuditQuery {
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

pub async fn audit_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<AuditQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = consumables_role(&actor)?;
    if !can_consume(&role, "audit") {
        return Err(AppError::forbidden(
            "Akses Consumable Room belum diberikan.",
            "FORBIDDEN",
        ));
    }
    reject_location_query(&uri)?;
    let limit = parse_opt_i64(query.limit.as_deref(), "Limit harus 1–50.")?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::audit_list(pool, query.cursor.as_deref(), limit).await?;
    Ok(with_direct_headers(res))
}

pub async fn reconciliation(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = consumables_role(&actor)?;
    if !can_consume(&role, "audit") {
        return Err(AppError::forbidden(
            "Akses Consumable Room belum diberikan.",
            "FORBIDDEN",
        ));
    }
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::reconcile(pool).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct BriefingQuery {
    pub briefing: Option<String>,
}

pub async fn portal_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<BriefingQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::stock_portal_summary(
        pool,
        &meili_ctx(&state),
        &role,
        query.briefing.as_deref() == Some("1"),
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn portal_trend(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::stock_portal_trend(pool, Utc::now()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct YearQuery {
    pub year: Option<String>,
}

pub async fn dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<YearQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let year = match query.year.as_deref() {
        Some(raw) => Some(
            raw.parse::<i32>()
                .map_err(|_| AppError::bad_request("Tahun tidak valid."))?,
        ),
        None => None,
    };
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::stock_dashboard(pool, &meili_ctx(&state), year, Utc::now())
        .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CursorQuery {
    pub cursor: Option<String>,
}

pub async fn activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<CursorQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::list_documents(
        pool,
        &meili_ctx(&state),
        DocumentListParams {
            q: None,
            doc_type: None,
            reservation_no: None,
            from: None,
            to: None,
            cursor: query.cursor.as_deref(),
            limit: Some(12),
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct DiscoveryQuery {
    pub q: Option<String>,
    pub scope: Option<String>,
    pub limit: Option<String>,
}

pub async fn discovery(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: Uri,
    Query(query): Query<DiscoveryQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = consumables_role(&actor)?;
    reject_location_query(&uri)?;
    let limit = query
        .limit
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| v.floor() as i64);
    let pool = require_consumables_pool(&state)?;
    let res = plant_consumables::reads::discovery(
        pool,
        &meili_ctx(&state),
        &role,
        query.q.as_deref().unwrap_or(""),
        query.scope.as_deref(),
        limit,
    )
    .await?;
    Ok(with_direct_headers(res))
}

// --- Phase 6A: Mutating Consumable Room R22 handlers ---

async fn prepare_write_json<'a>(
    state: &'a AppState,
    headers: &HeaderMap,
    body: &Bytes,
) -> Result<
    (
        crate::models::auth::Identity,
        String,
        &'a sqlx::PgPool,
        Value,
    ),
    AppError,
> {
    verify_origin(headers, state.config.public_origin.as_deref())?;
    let identity = fetch_identity(state, headers).await?;
    let role = consumables_role(&identity)?;
    let pool = require_consumables_pool(state)?;
    let raw = parse_json_body(body)?;
    Ok((identity, role, pool, raw))
}

async fn gone_write(
    state: &AppState,
    headers: &HeaderMap,
    message: &str,
) -> Result<Response, AppError> {
    verify_origin(headers, state.config.public_origin.as_deref())?;
    let actor = fetch_identity(state, headers).await?;
    consumables_role(&actor)?;
    Ok(with_direct_status(
        StatusCode::GONE,
        json!({ "error": message }),
    ))
}

pub async fn locations_gone_write(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    gone_write(
        &state,
        &headers,
        "Pengelolaan lokasi tidak digunakan. R22 memakai satu stok.",
    )
    .await
}

pub async fn legacy_moves_gone(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    gone_write(
        &state,
        &headers,
        "Gunakan /consume-orders atau /picklist-receipts.",
    )
    .await
}

async fn handle_create_document(
    state: AppState,
    headers: HeaderMap,
    body: Bytes,
    doc_type: &str,
) -> Result<Response, AppError> {
    let (identity, role, pool, raw) = prepare_write_json(&state, &headers, &body).await?;
    let actor = StockActor {
        id: &identity.id,
        name: &identity.name,
        role: &role,
    };
    match plant_consumables::writes::create_document(
        pool,
        &actor,
        doc_type,
        raw,
        idempotency_key_header(&headers),
    )
    .await
    {
        Ok(res) => Ok(with_direct_status(
            if res.replayed {
                StatusCode::OK
            } else {
                StatusCode::CREATED
            },
            res,
        )),
        Err(err) => map_write_err(err),
    }
}

pub async fn create_consume_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_create_document(state, headers, body, "consume").await
}

pub async fn create_return_order(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_create_document(state, headers, body, "return").await
}

pub async fn create_picklist_receipt(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_create_document(state, headers, body, "picklist").await
}

async fn handle_post_movement(
    state: AppState,
    headers: HeaderMap,
    body: Bytes,
    kind: &str,
) -> Result<Response, AppError> {
    let (identity, role, pool, raw) = prepare_write_json(&state, &headers, &body).await?;
    let actor = StockActor {
        id: &identity.id,
        name: &identity.name,
        role: &role,
    };
    let res = plant_consumables::writes::post_movement(
        pool,
        &actor,
        kind,
        raw,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_direct_status(
        if res.replayed {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        },
        res,
    ))
}

pub async fn create_opening_balance(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_post_movement(state, headers, body, "opening").await
}

pub async fn create_adjustment(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_post_movement(state, headers, body, "adjustment").await
}

async fn handle_save_material(
    state: AppState,
    headers: HeaderMap,
    id: Option<&str>,
    body: Bytes,
) -> Result<Response, AppError> {
    let (identity, role, pool, raw) = prepare_write_json(&state, &headers, &body).await?;
    let actor = StockActor {
        id: &identity.id,
        name: &identity.name,
        role: &role,
    };
    let res = plant_consumables::writes::save_material(pool, &actor, raw, id).await?;
    Ok(with_direct_status(
        if id.is_some() {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        },
        res,
    ))
}

pub async fn create_material(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_save_material(state, headers, None, body).await
}

pub async fn update_material(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_save_material(state, headers, Some(&id), body).await
}

async fn handle_save_inventory(
    state: AppState,
    headers: HeaderMap,
    id: Option<&str>,
    body: Bytes,
) -> Result<Response, AppError> {
    let (identity, role, pool, raw) = prepare_write_json(&state, &headers, &body).await?;
    let actor = StockActor {
        id: &identity.id,
        name: &identity.name,
        role: &role,
    };
    let res = plant_consumables::writes::save_inventory(pool, &actor, raw, id).await?;
    Ok(with_direct_status(
        if id.is_some() {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        },
        res,
    ))
}

pub async fn create_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_save_inventory(state, headers, None, body).await
}

pub async fn update_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    handle_save_inventory(state, headers, Some(&id), body).await
}
