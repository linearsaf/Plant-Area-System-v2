// Direct Nginx Strangler public handlers (authenticated via auth/internal/session + RBAC).
// Mounted in dev via scripts/dev.ts; every response adds X-Plant-Served-By: plant-worker.
use std::time::Duration;

use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, header},
    response::{IntoResponse, Response},
};
use chrono::{DateTime, Duration as ChronoDuration, Utc};
use plant_common::errors::AppError;
use serde::Deserialize;
use serde_json::json;

use crate::db::compressed_air::insert_export_audit;
use crate::models::bag_filter::{BagDashboardRequest, BagPortalSummaryRequest, BagSnapshotRequest};
use crate::models::compressed_air::{DirectExportRequest, PressureMarginsRequest, TrendsRequest};
use crate::services::auth::{
    CAS_AREA_IDS, bag_audit_scope, bag_read_scope, cas_access, cas_area_scope, fetch_identity,
};
use crate::services::bag_filter_analytics::{
    build_equipment_config, query_dashboard, query_portal_summary, query_snapshot, wib_year,
};
use crate::services::compressed_air_analytics::{
    area_label, kind_label, parse_date, query_direct_export_workbook, query_pressure_margins,
    query_trends, select_export_units, status_label, validate_date_range, wib_date_of,
    wib_day_range,
};
use crate::services::excel_export;
use crate::services::global_search::execute_global_search_scoped;
use crate::state::AppState;

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");
const XLSX_MIME: &str = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

fn with_direct_headers<T: serde::Serialize>(value: T) -> Response {
    let mut res = ([(header::CACHE_CONTROL, "no-store")], Json(value)).into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    res
}

fn require_bag_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.bag_filter.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Bag Filter worker belum dikonfigurasi.",
            "BAG_DB_UNAVAILABLE",
        )
    })
}

fn require_cas_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.compressed_air.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Compressed Air worker belum dikonfigurasi.",
            "CAS_DB_UNAVAILABLE",
        )
    })
}

fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

fn non_empty(value: Option<&str>) -> Option<&str> {
    value.filter(|v| !v.is_empty())
}

fn parse_cas_date_range(
    from: Option<&str>,
    to: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(String, String), AppError> {
    let today = wib_date_of(now);
    let to_str = match non_empty(to) {
        Some(v) => v.to_string(),
        None => today.format("%Y-%m-%d").to_string(),
    };
    let to_date = parse_date(&to_str, "Tanggal akhir")?;
    let (to_start, _) = wib_day_range(to_date);
    let from_str = match non_empty(from) {
        Some(v) => v.to_string(),
        None => wib_date_of(to_start - ChronoDuration::days(29))
            .format("%Y-%m-%d")
            .to_string(),
    };
    let (from_norm, to_norm) = validate_date_range(&from_str, &to_str, now)?;
    Ok((
        from_norm.format("%Y-%m-%d").to_string(),
        to_norm.format("%Y-%m-%d").to_string(),
    ))
}

#[derive(Deserialize)]
pub struct SearchQuery {
    pub q: Option<String>,
    pub scope: Option<String>,
    pub limit: Option<usize>,
}

pub async fn global_search(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<SearchQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let res = execute_global_search_scoped(
        &state,
        &actor,
        query.q.as_deref().unwrap_or(""),
        query.scope.as_deref(),
        query.limit,
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn bag_equipment_state(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    if build_equipment_config(&code).is_none() {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    bag_read_scope(&actor, Some(&code))?;
    let pool = require_bag_pool(&state)?;
    let now_ms = Utc::now().timestamp_millis();
    let res = query_snapshot(pool, &BagSnapshotRequest { code, now_ms: None }, now_ms).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct BagDashboardQuery {
    pub year: Option<String>,
}

pub async fn bag_dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<BagDashboardQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (codes, _) = bag_read_scope(&actor, None)?;
    let now_ms = Utc::now().timestamp_millis();
    let current_year = wib_year(now_ms);
    let year = match query.year.as_deref() {
        Some(raw) => raw.parse::<i32>().map_err(|_| {
            AppError::bad_request(format!("Tahun harus antara 2000 dan {current_year}."))
        })?,
        None => current_year,
    };
    if year < 2000 || year > current_year {
        return Err(AppError::bad_request(format!(
            "Tahun harus antara 2000 dan {current_year}."
        )));
    }
    let pool = require_bag_pool(&state)?;
    let res = query_dashboard(
        pool,
        &BagDashboardRequest {
            codes,
            year,
            now_ms: None,
        },
        now_ms,
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct BagPortalSummaryQuery {
    pub briefing: Option<String>,
}

pub async fn bag_portal_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<BagPortalSummaryQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (codes, read_only) = bag_read_scope(&actor, None)?;
    let pool = require_bag_pool(&state)?;
    let now_ms = Utc::now().timestamp_millis();
    let res = query_portal_summary(
        pool,
        &BagPortalSummaryRequest {
            codes,
            read_only,
            briefing: query.briefing.as_deref() == Some("1"),
            now_ms: None,
        },
        now_ms,
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn bag_equipment_list(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (codes, _) = bag_read_scope(&actor, None)?;
    let equipment = plant_bag::models::catalog_for_codes(&codes);
    Ok(with_direct_headers(json!({ "equipment": equipment })))
}

#[derive(Deserialize)]
pub struct BagBatchesQuery {
    pub q: Option<String>,
    pub cursor: Option<String>,
}

pub async fn bag_equipment_batches(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Query(query): Query<BagBatchesQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    if plant_bag::models::build_equipment_config(&code).is_none() {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    bag_read_scope(&actor, Some(&code))?;
    let pool = require_bag_pool(&state)?;
    let res = plant_bag::reads::batch_history(
        pool,
        &code,
        query.q.as_deref().unwrap_or(""),
        query.cursor.as_deref(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct BagPositionsQuery {
    pub side: Option<String>,
    pub compartment: Option<String>,
    pub column: Option<String>,
    pub row: Option<String>,
    pub cursor: Option<String>,
}

pub async fn bag_equipment_positions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    Query(query): Query<BagPositionsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    if plant_bag::models::build_equipment_config(&code).is_none() {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    bag_read_scope(&actor, Some(&code))?;
    let side = query
        .side
        .as_deref()
        .ok_or_else(|| AppError::bad_request("Koordinat tidak valid."))?;
    let compartment: i32 = query
        .compartment
        .as_deref()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| AppError::bad_request("Koordinat tidak valid."))?;
    let column: i32 = query
        .column
        .as_deref()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| AppError::bad_request("Koordinat tidak valid."))?;
    let row: i32 = query
        .row
        .as_deref()
        .and_then(|s| s.parse().ok())
        .ok_or_else(|| AppError::bad_request("Koordinat tidak valid."))?;
    let pool = require_bag_pool(&state)?;
    let res = plant_bag::reads::position_history(
        pool,
        &code,
        side,
        compartment,
        column,
        row,
        query.cursor.as_deref(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct BagTrendQuery {
    pub metric: Option<String>,
    pub unit: Option<String>,
    pub range: Option<String>,
}

pub async fn bag_portal_trend(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<BagTrendQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (codes, _) = bag_read_scope(&actor, None)?;
    let pool = require_bag_pool(&state)?;
    let now = Utc::now();
    let res = if query.metric.as_deref() == Some("age") {
        plant_bag::reads::portal_age_trend(
            pool,
            &codes,
            query.unit.as_deref(),
            query.range.as_deref(),
            now,
        )
        .await?
    } else {
        plant_bag::reads::portal_trend(
            pool,
            &codes,
            query.unit.as_deref(),
            query.range.as_deref(),
            now,
        )
        .await?
    };
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CursorOnlyQuery {
    pub cursor: Option<String>,
}

pub async fn bag_activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CursorOnlyQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (codes, _) = bag_read_scope(&actor, None)?;
    let pool = require_bag_pool(&state)?;
    let res = plant_bag::reads::activity_page(pool, &codes, query.cursor.as_deref()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct QueryTextOnly {
    pub q: Option<String>,
}

pub async fn bag_discovery(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<QueryTextOnly>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (codes, _) = bag_read_scope(&actor, None)?;
    let pool = require_bag_pool(&state)?;
    let res = plant_bag::reads::discovery(pool, &codes, query.q.as_deref().unwrap_or("")).await?;
    Ok(with_direct_headers(res))
}

pub async fn bag_audit(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CursorOnlyQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let codes = bag_audit_scope(&actor)?;
    let pool = require_bag_pool(&state)?;
    let res = plant_bag::reads::audit_history(pool, &codes, query.cursor.as_deref()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasTrendsQuery {
    pub metric: Option<String>,
    pub scope: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub area_id: Option<String>,
    pub equipment_id: Option<String>,
}

pub async fn cas_trends(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasTrendsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let allowed_areas = cas_area_scope(&actor)?;
    let now = Utc::now();
    let (from, to) = parse_cas_date_range(query.from.as_deref(), query.to.as_deref(), now)?;
    let scope = non_empty(query.scope.as_deref())
        .unwrap_or("plant")
        .to_string();
    let equipment_id = non_empty(query.equipment_id.as_deref()).map(ToOwned::to_owned);
    if scope == "unit" && equipment_id.as_deref().is_none_or(|id| !is_uuid(id)) {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }
    let req = TrendsRequest {
        metric: query.metric.unwrap_or_default(),
        scope,
        from,
        to,
        allowed_areas,
        area_id: non_empty(query.area_id.as_deref()).map(ToOwned::to_owned),
        equipment_id,
    };
    let pool = require_cas_pool(&state)?;
    let res = query_trends(pool, &req, now).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CasMarginsQuery {
    pub from: Option<String>,
    pub to: Option<String>,
}

pub async fn cas_pressure_margins(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasMarginsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let allowed_areas = cas_area_scope(&actor)?;
    let now = Utc::now();
    let (from, to) = parse_cas_date_range(query.from.as_deref(), query.to.as_deref(), now)?;
    let pool = require_cas_pool(&state)?;
    let res = query_pressure_margins(
        pool,
        &PressureMarginsRequest {
            from,
            to,
            allowed_areas,
        },
        now,
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasExportQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub area_id: Option<String>,
    pub kind: Option<String>,
    pub equipment_id: Option<String>,
    pub status: Option<String>,
    pub metric: Option<String>,
    pub scope: Option<String>,
}

pub async fn cas_export(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(kind): Path<String>,
    Query(query): Query<CasExportQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let allowed_areas = cas_area_scope(&actor)?;
    if !matches!(
        kind.as_str(),
        "inspections" | "breakdowns" | "trend" | "watchlist"
    ) {
        return Err(AppError::not_found("Jenis export tidak dikenal."));
    }

    let now = Utc::now();
    let (from, to) = parse_cas_date_range(query.from.as_deref(), query.to.as_deref(), now)?;
    let area_id = non_empty(query.area_id.as_deref()).map(ToOwned::to_owned);
    if let Some(ref aid) = area_id
        && !allowed_areas.iter().any(|a| a == aid)
    {
        return Err(AppError::not_found("Area tidak ditemukan."));
    }

    let equipment_kind = non_empty(query.kind.as_deref()).map(ToOwned::to_owned);
    if let Some(ref ek) = equipment_kind
        && !matches!(ek.as_str(), "compressor" | "dryer" | "vessel")
    {
        return Err(AppError::bad_request("Jenis aset tidak dikenal."));
    }

    let status = non_empty(query.status.as_deref()).map(ToOwned::to_owned);
    if let Some(ref st) = status
        && !matches!(
            st.as_str(),
            "load" | "unload" | "standby" | "no-load" | "breakdown"
        )
    {
        return Err(AppError::bad_request("Status tidak dikenal."));
    }

    let equipment_id = non_empty(query.equipment_id.as_deref()).map(ToOwned::to_owned);
    if let Some(ref eq_id) = equipment_id
        && !is_uuid(eq_id)
    {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }

    let pool = require_cas_pool(&state)?;
    let wait = Duration::from_millis(state.config.excel_queue_timeout_ms);
    let permit = tokio::time::timeout(wait, state.excel_slots.clone().acquire_owned())
        .await
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?
        .map_err(|_| AppError::unavailable("Worker sedang sibuk.", "WORKER_BUSY"))?;

    let mut req = DirectExportRequest {
        kind: kind.clone(),
        from: from.clone(),
        to: to.clone(),
        allowed_areas,
        area_id: area_id.clone(),
        equipment_kind,
        equipment_id,
        status,
        metric: non_empty(query.metric.as_deref()).map(ToOwned::to_owned),
        scope: non_empty(query.scope.as_deref()).map(ToOwned::to_owned),
        actor_name: actor.name.clone(),
        filter_summary: String::new(),
    };
    // Trend resolves its own comparison roster. An explicit asset filter still needs validation.
    let selected_units = if kind != "trend" || req.equipment_id.is_some() {
        let from_date = parse_date(&from, "Tanggal awal")?;
        let to_date = parse_date(&to, "Tanggal akhir")?;
        Some(select_export_units(pool, &req, from_date, to_date).await?)
    } else {
        None
    };

    let mut filters = Vec::new();
    if let Some(ref aid) = area_id {
        filters.push(format!("Area {}", area_label(aid)));
    }
    if let Some(ref ek) = req.equipment_kind {
        filters.push(kind_label(ek).to_string());
    }
    if req.equipment_id.is_some()
        && let Some(first) = selected_units.as_ref().and_then(|units| units.first())
    {
        filters.push(first.display_sec.clone());
    }
    if let Some(ref st) = req.status
        && kind == "inspections"
    {
        filters.push(format!("Status {}", status_label(st)));
    }
    req.filter_summary = filters.join(", ");

    let max_rows = state.config.max_export_rows;
    let (workbook_req, row_count) =
        query_direct_export_workbook(pool, &req, max_rows, now, selected_units).await?;

    let xlsx = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        excel_export::build_workbook(&workbook_req, max_rows)
    })
    .await
    .map_err(|_| AppError::internal("Gagal memproses workbook Excel."))??;

    let audit_details = json!({
        "kind": kind,
        "from": from,
        "to": to,
        "filters": filters,
        "rows": row_count,
    })
    .to_string();
    insert_export_audit(
        pool,
        &actor.id,
        &actor.name,
        area_id.as_deref(),
        &audit_details,
        Utc::now(),
    )
    .await
    .map_err(|_| AppError::internal("Gagal mencatat audit export."))?;

    let filename = format!("cas-{kind}-{from}_{to}.xlsx");
    let mut response = xlsx.into_response();
    let res_headers = response.headers_mut();
    res_headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(XLSX_MIME));
    if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
        res_headers.insert(header::CONTENT_DISPOSITION, cd);
    }
    res_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    res_headers.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    Ok(response)
}

pub async fn cas_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, areas) = cas_access(&actor)?;
    Ok(with_direct_headers(plant_cas::reads::me_payload(
        &actor.id,
        &actor.name,
        &role,
        areas,
    )))
}

#[derive(Deserialize)]
pub struct CasBriefingQuery {
    pub briefing: Option<String>,
}

pub async fn cas_portal_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasBriefingQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::portal_summary(
        pool,
        &role,
        &scope,
        query.briefing.as_deref() == Some("1"),
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_portal_trend(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::portal_trend(pool, &scope, Utc::now()).await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_activity(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CursorOnlyQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::activity(pool, &scope, query.cursor.as_deref()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CasDiscoveryQuery {
    pub q: Option<String>,
    pub limit: Option<String>,
}

pub async fn cas_discovery(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasDiscoveryQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let limit = query
        .limit
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| v.floor() as i64);
    let pool = require_cas_pool(&state)?;
    let res =
        plant_cas::reads::discovery(pool, &scope, query.q.as_deref().unwrap_or(""), limit).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasAuditQuery {
    pub cursor: Option<String>,
    pub area_id: Option<String>,
    pub group: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
}

pub async fn cas_audit(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasAuditQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    if !plant_cas::catalog::can_cas(&role, "audit") {
        return Err(AppError::forbidden(
            "Role Anda tidak mengizinkan tindakan ini.",
            "FORBIDDEN",
        ));
    }
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::audit_history(
        pool,
        &scope,
        plant_cas::reads::AuditFilter {
            cursor: query.cursor.as_deref(),
            area_id: query.area_id.as_deref(),
            group: query.group.as_deref(),
            from: query.from.as_deref(),
            to: query.to.as_deref(),
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CasDateQuery {
    pub date: Option<String>,
}

pub async fn cas_areas(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasDateQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res =
        plant_cas::reads::areas_overview(pool, &scope, query.date.as_deref(), Utc::now()).await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_inspection_context(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((area, date)): Path<(String, String)>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::inspection_context(
        pool,
        &actor.id,
        &role,
        &scope,
        &area,
        &date,
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_session_revisions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::session_revisions(pool, &scope, &id).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CasBreakdownsQuery {
    pub area: Option<String>,
    pub status: Option<String>,
    pub kind: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cursor: Option<String>,
}

pub async fn cas_breakdowns_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasBreakdownsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::list_breakdowns(
        pool,
        &scope,
        plant_cas::reads::BreakdownFilter {
            area: query.area.as_deref(),
            status: query.status.as_deref(),
            kind: query.kind.as_deref(),
            from: query.from.as_deref(),
            to: query.to.as_deref(),
            cursor: query.cursor.as_deref(),
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_breakdown_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::breakdown_detail(pool, &role, &scope, &id).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct CasAreaOptQuery {
    pub area: Option<String>,
}

pub async fn cas_equipment_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasAreaOptQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::list_equipment(pool, &scope, query.area.as_deref()).await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasDateQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res =
        plant_cas::reads::plant_dashboard(pool, &scope, query.date.as_deref(), Utc::now()).await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_area_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<CasDateQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res =
        plant_cas::reads::area_detail(pool, &scope, &id, query.date.as_deref(), Utc::now()).await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_equipment_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<CasDateQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::equipment_detail(
        pool,
        &role,
        &scope,
        &id,
        query.date.as_deref(),
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasWatchlistQuery {
    pub date: Option<String>,
    pub area_id: Option<String>,
    pub status: Option<String>,
}

pub async fn cas_watchlist(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasWatchlistQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::watchlist_view(
        pool,
        &role,
        &scope,
        query.date.as_deref(),
        query.area_id.as_deref(),
        query.status.as_deref(),
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_watch_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::watch_detail(pool, &role, &scope, &id).await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_thresholds(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasAreaOptQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res =
        plant_cas::reads::list_thresholds(pool, &scope, query.area.as_deref(), Utc::now()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CasHistoryQuery {
    pub from: Option<String>,
    pub to: Option<String>,
    pub area_id: Option<String>,
    pub kind: Option<String>,
    pub status: Option<String>,
    pub equipment_id: Option<String>,
}

pub async fn cas_history(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CasHistoryQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let scope = cas_area_scope(&actor)?;
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::history_readings(
        pool,
        &scope,
        plant_cas::reads::HistoryFilter {
            from: query.from.as_deref(),
            to: query.to.as_deref(),
            area_id: query.area_id.as_deref(),
            kind: query.kind.as_deref(),
            status: query.status.as_deref(),
            equipment_id: query.equipment_id.as_deref(),
        },
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn cas_imports_list(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let (role, scope) = cas_access(&actor)?;
    if !plant_cas::catalog::can_cas(&role, "manage") || scope.len() != CAS_AREA_IDS.len() {
        return Err(AppError::forbidden(
            "Impor data lama memerlukan akses Admin untuk semua area.",
            "FORBIDDEN",
        ));
    }
    let pool = require_cas_pool(&state)?;
    let res = plant_cas::reads::list_imports(pool).await?;
    Ok(with_direct_headers(res))
}
