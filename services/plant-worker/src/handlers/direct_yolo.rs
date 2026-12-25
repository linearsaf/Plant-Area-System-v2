//! Unified Rust YOLO Admin Workbench & Smart-Cascade handlers for Bag Filter, Consumables, and Drawings.
//!
//! Security gate (fail-closed):
//! 1. All mutating calls validate `Origin` (`verify_origin`).
//! 2. All calls resolve live full `Identity` (0 ms TTL) and require BOTH `actor.yolo_admin == Some(true)`
//!    AND `is_yolo_admin(&actor, &YOLO_ADMIN_EMAILS)` (active `portal_admin`, `!must_change_password`,
//!    exact email allowlist match).
//! 3. All mutating calls require explicit `x-plant-yolo: 1` header (`403 YOLO_MODE_REQUIRED`).

use std::collections::HashMap;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use plant_auth::models::{Identity as FullIdentity, is_yolo_admin};
use plant_bag::writes::BagActor;
use plant_bag::yolo as bag_yolo;
use plant_common::errors::AppError;
use plant_common::origin::verify_origin;
use plant_common::yolo::{YOLO_FORBIDDEN_MSG, optional_yolo_flag, require_yolo_header};
use plant_consumables::writes::StockActor;
use plant_consumables::yolo as cons_yolo;
use plant_drawings::models::DirectoryPersonDto;
use plant_drawings::workflow::DrawingActor;
use plant_drawings::yolo as drw_yolo;
use serde_json::{Map, Value, json};
use sqlx::PgPool;

use crate::services::auth::fetch_full_identity;
use crate::state::AppState;

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");

fn yolo_json<T: serde::Serialize>(value: T) -> Response {
    let mut res = (
        StatusCode::OK,
        [(header::CACHE_CONTROL, "no-store")],
        Json(value),
    )
        .into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    res
}

fn parse_json_obj(bytes: &Bytes) -> Result<Map<String, Value>, AppError> {
    let val: Value =
        serde_json::from_slice(bytes).map_err(|_| AppError::bad_request("JSON tidak valid."))?;
    val.as_object()
        .cloned()
        .ok_or_else(|| AppError::bad_request("JSON tidak valid."))
}

fn require_yolo_actor(state: &AppState, actor: &FullIdentity) -> Result<(), AppError> {
    let cfg = state.config.auth_config();
    if actor.yolo_admin != Some(true) || !is_yolo_admin(actor, &cfg.yolo_admin_emails) {
        return Err(AppError::forbidden(YOLO_FORBIDDEN_MSG, "FORBIDDEN"));
    }
    Ok(())
}

async fn yolo_read_actor(state: &AppState, headers: &HeaderMap) -> Result<FullIdentity, AppError> {
    let actor = fetch_full_identity(state, headers).await?;
    require_yolo_actor(state, &actor)?;
    Ok(actor)
}

async fn yolo_write_actor(state: &AppState, headers: &HeaderMap) -> Result<FullIdentity, AppError> {
    verify_origin(headers, state.config.public_origin.as_deref())?;
    let actor = fetch_full_identity(state, headers).await?;
    require_yolo_actor(state, &actor)?;
    require_yolo_header(headers)?;
    Ok(actor)
}

fn parse_browse_params(query: &HashMap<String, String>) -> (&str, i64, i64) {
    let q = query.get("q").map(String::as_str).unwrap_or("");
    let page = query
        .get("page")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(1);
    let page_size = query
        .get("pageSize")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(25);
    (q, page, page_size)
}

fn bag_pool(state: &AppState) -> Result<&PgPool, AppError> {
    state.db.bag_filter.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Bag Filter worker belum dikonfigurasi.",
            "BAG_DB_UNAVAILABLE",
        )
    })
}

fn consumables_pool(state: &AppState) -> Result<&PgPool, AppError> {
    state.db.consumables.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Consumables worker belum dikonfigurasi.",
            "CONSUMABLES_DB_UNAVAILABLE",
        )
    })
}

fn drawings_pool(state: &AppState) -> Result<&PgPool, AppError> {
    state.db.drawings.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Drawing Control worker belum dikonfigurasi.",
            "DRAWINGS_DB_UNAVAILABLE",
        )
    })
}

async fn fetch_drawings_directory(state: &AppState) -> Option<Vec<DirectoryPersonDto>> {
    if let Some(auth_pool) = state.db.auth.as_ref() {
        return plant_auth::db::app_directory(auth_pool, "drawings")
            .await
            .ok()
            .map(|list| {
                list.into_iter()
                    .map(|p| DirectoryPersonDto {
                        id: p.id,
                        name: p.name,
                        position: p.position,
                        role: p.role,
                    })
                    .collect()
            });
    }
    None
}

// ===========================================================================
// Bag Filter YOLO (`/bag-filter/api/yolo/*`)
// ===========================================================================

pub async fn bag_yolo_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let tables = bag_yolo::bag_yolo_list_tables(pool).await?;
    Ok(yolo_json(json!({ "tables": tables })))
}

pub async fn bag_yolo_utilities(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    Ok(yolo_json(
        json!({ "utilities": bag_yolo::bag_yolo_utilities() }),
    ))
}

pub async fn bag_yolo_browse_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let (q, page, page_size) = parse_browse_params(&query);
    let data = bag_yolo::bag_yolo_browse_table(pool, &table, q, page, page_size).await?;
    Ok(yolo_json(data))
}

pub async fn bag_yolo_update_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let key = obj.get("key").unwrap_or(&Value::Null);
    let patch = obj.get("patch").unwrap_or(&Value::Null);
    let bag_actor = BagActor {
        id: &actor.id,
        name: &actor.name,
    };
    let res = bag_yolo::bag_yolo_update_table_row(pool, &bag_actor, &table, key, patch).await?;
    Ok(yolo_json(res))
}

pub async fn bag_yolo_delete_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let keys = obj.get("keys").unwrap_or(&Value::Null);
    let bag_actor = BagActor {
        id: &actor.id,
        name: &actor.name,
    };
    let res = bag_yolo::bag_yolo_delete_table_rows(pool, &bag_actor, &table, keys).await?;
    Ok(yolo_json(res))
}

pub async fn bag_yolo_run_utility(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let bag_actor = BagActor {
        id: &actor.id,
        name: &actor.name,
    };
    let res = bag_yolo::bag_yolo_run_utility(pool, &bag_actor, &id).await?;
    Ok(yolo_json(res))
}

pub async fn bag_yolo_preview_delete_batches(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = bag_yolo::yolo_preview_delete_batches(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn bag_yolo_delete_batches(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let bag_actor = BagActor {
        id: &actor.id,
        name: &actor.name,
    };
    let res = bag_yolo::yolo_delete_batches(pool, &bag_actor, obj.get("ids"), false).await?;
    Ok(yolo_json(res))
}

pub async fn bag_yolo_update_batch(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let bag_actor = BagActor {
        id: &actor.id,
        name: &actor.name,
    };
    let res = bag_yolo::yolo_update_batch(pool, &bag_actor, &id, &obj).await?;
    Ok(yolo_json(res))
}

pub async fn bag_yolo_uncancel_batch(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = bag_pool(&state)?;
    let bag_actor = BagActor {
        id: &actor.id,
        name: &actor.name,
    };
    let res = bag_yolo::yolo_uncancel_batch(pool, &bag_actor, &id).await?;
    Ok(yolo_json(res))
}

// ===========================================================================
// Consumables YOLO (`/consumables/api/yolo/*`)
// ===========================================================================

pub async fn consumables_yolo_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let tables = cons_yolo::consumables_yolo_list_tables(pool).await?;
    Ok(yolo_json(json!({ "tables": tables })))
}

pub async fn consumables_yolo_utilities(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    Ok(yolo_json(
        json!({ "utilities": cons_yolo::consumables_yolo_utilities() }),
    ))
}

pub async fn consumables_yolo_browse_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let (q, page, page_size) = parse_browse_params(&query);
    let data = cons_yolo::consumables_yolo_browse_table(pool, &table, q, page, page_size).await?;
    Ok(yolo_json(data))
}

pub async fn consumables_yolo_update_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let key = obj.get("key").unwrap_or(&Value::Null);
    let patch = obj.get("patch").unwrap_or(&Value::Null);
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = cons_yolo::consumables_yolo_update_table_row(pool, &stock_actor, &table, key, patch)
        .await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_delete_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let keys = obj.get("keys").unwrap_or(&Value::Null);
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res =
        cons_yolo::consumables_yolo_delete_table_rows(pool, &stock_actor, &table, keys).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_run_utility(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let res = cons_yolo::consumables_yolo_run_utility(pool, &id).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_preview_delete_materials(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = cons_yolo::yolo_preview_delete_materials(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_delete_materials(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = cons_yolo::yolo_delete_materials(pool, &stock_actor, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_force_update_material(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = cons_yolo::yolo_force_update_material(pool, &stock_actor, &id, &obj).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_preview_delete_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = cons_yolo::yolo_preview_delete_inventory(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_delete_inventory(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = cons_yolo::yolo_delete_inventory(pool, &stock_actor, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_override_balance(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = cons_yolo::yolo_override_balance(pool, &stock_actor, &obj).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_preview_delete_documents(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = cons_yolo::yolo_preview_delete_documents(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_delete_documents(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let force_clamp_zero = optional_yolo_flag(obj.get("forceClampZero"))?;
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res =
        cons_yolo::yolo_delete_documents(pool, &stock_actor, obj.get("ids"), force_clamp_zero)
            .await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_preview_delete_movements(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = cons_yolo::yolo_preview_delete_movements(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn consumables_yolo_delete_movements(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = consumables_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let force_clamp_zero = optional_yolo_flag(obj.get("forceClampZero"))?;
    let stock_actor = StockActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res =
        cons_yolo::yolo_delete_movements(pool, &stock_actor, obj.get("ids"), force_clamp_zero)
            .await?;
    Ok(yolo_json(res))
}

// ===========================================================================
// Drawing Control YOLO (`/drawings/api/yolo/*`)
// ===========================================================================

pub async fn drawings_yolo_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let tables = drw_yolo::drawings_yolo_list_tables(pool).await?;
    Ok(yolo_json(json!({ "tables": tables })))
}

pub async fn drawings_yolo_utilities(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    Ok(yolo_json(
        json!({ "utilities": drw_yolo::drawings_yolo_utilities() }),
    ))
}

pub async fn drawings_yolo_browse_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_read_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let (q, page, page_size) = parse_browse_params(&query);
    let data = drw_yolo::drawings_yolo_browse_table(pool, &table, q, page, page_size).await?;
    Ok(yolo_json(data))
}

pub async fn drawings_yolo_update_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let key = obj.get("key").unwrap_or(&Value::Null);
    let patch = obj.get("patch").unwrap_or(&Value::Null);
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res =
        drw_yolo::drawings_yolo_update_table_row(pool, &drw_actor, &table, key, patch).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_delete_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let keys = obj.get("keys").unwrap_or(&Value::Null);
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = drw_yolo::drawings_yolo_delete_table_rows(pool, &drw_actor, &table, keys).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_run_utility(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = drw_yolo::drawings_yolo_run_utility(
        pool,
        state.drawings_storage.as_deref(),
        &drw_actor,
        &id,
    )
    .await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_preview_delete_drawings(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = drw_yolo::yolo_preview_delete_drawings(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_delete_drawings(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = drw_yolo::yolo_delete_drawings(
        pool,
        state.drawings_storage.as_deref(),
        &drw_actor,
        obj.get("ids"),
    )
    .await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_force_update_drawing(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let directory = fetch_drawings_directory(&state).await;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res =
        drw_yolo::yolo_force_update_drawing(pool, &drw_actor, &id, &obj, directory.as_deref())
            .await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_preview_delete_revision(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let res = drw_yolo::yolo_preview_delete_revision(pool, &id).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_delete_revision(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res =
        drw_yolo::yolo_delete_revision(pool, state.drawings_storage.as_deref(), &drw_actor, &id)
            .await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_preview_delete_requests(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = drw_yolo::yolo_preview_delete_requests(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_delete_requests(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = drw_yolo::yolo_delete_requests(
        pool,
        state.drawings_storage.as_deref(),
        &drw_actor,
        obj.get("ids"),
    )
    .await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_preview_delete_disciplines(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let _actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let res = drw_yolo::yolo_preview_delete_disciplines(pool, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_delete_disciplines(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = parse_json_obj(&body)?;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = drw_yolo::yolo_delete_disciplines(pool, &drw_actor, obj.get("ids")).await?;
    Ok(yolo_json(res))
}

pub async fn drawings_yolo_purge_files(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    let actor = yolo_write_actor(&state, &headers).await?;
    let pool = drawings_pool(&state)?;
    let obj = if body.is_empty() {
        Map::new()
    } else {
        parse_json_obj(&body)?
    };
    let include_all_staged = optional_yolo_flag(obj.get("includeAllStaged"))?;
    let drw_actor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role: "admin",
    };
    let res = drw_yolo::yolo_purge_orphan_files(
        pool,
        state.drawings_storage.as_deref(),
        &drw_actor,
        include_all_staged,
    )
    .await?;
    Ok(yolo_json(res))
}
