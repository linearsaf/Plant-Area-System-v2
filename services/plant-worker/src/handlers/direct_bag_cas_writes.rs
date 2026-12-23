//! Direct Nginx Strangler mutating handlers for Bag Filter & Compressed Air Supply
//! (Phase 6C), plus unified in-process CSV/XLSX import staging (`POST /compressed-air/api/imports`)
//! and `GET /compressed-air/api/imports/{id}`.
use std::future::Future;
use std::time::Duration;

use axum::{
    Json,
    body::Bytes,
    extract::{Path, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use plant_bag::models::EQUIPMENT_CODES;
use plant_bag::writes::BagActor;
use plant_cas::imports as cas_imports;
use plant_cas::legacy_import::sheet_to_csv;
use plant_cas::writes_inspection;
use plant_cas::writes_master;
use plant_cas::writes_support::{CasActor, write_denied_audit};
use plant_common::errors::AppError;
use plant_common::origin::verify_origin;
use serde_json::Value;

use crate::services::auth::{bag_mutation_scope, cas_access, fetch_identity};
use crate::services::excel_parse::{ParseLimits, parse_spreadsheet};
use crate::state::AppState;

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");
const BAG_CANCEL_MAX_BYTES: usize = 8_000;
const CAS_IMPORT_MAX_JSON_BYTES: usize = 7_400_000;

fn with_direct_status<T: serde::Serialize>(status: StatusCode, value: T) -> Response {
    let mut res = (status, [(header::CACHE_CONTROL, "no-store")], Json(value)).into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    res
}

fn parse_json_body(bytes: &[u8]) -> Result<Value, AppError> {
    serde_json::from_slice(bytes).map_err(|_| AppError::bad_request("JSON tidak valid."))
}

fn idempotency_key_header(headers: &HeaderMap) -> Option<&str> {
    headers.get("idempotency-key").and_then(|v| v.to_str().ok())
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

// ===========================================================================
// Bag Filter Writes
// ===========================================================================

/// `POST /bag-filter/api/equipment/{code}/batches`
pub async fn bag_create_replacement(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(code): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let identity = fetch_identity(&state, &headers).await?;
    if !EQUIPMENT_CODES.contains(&code.as_str()) {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    bag_mutation_scope(&identity, "write", &code)?;
    let pool = require_bag_pool(&state)?;
    let payload = parse_json_body(&body)?;
    let actor = BagActor {
        id: &identity.id,
        name: &identity.name,
    };
    let result = plant_bag::writes::create_replacement(
        pool,
        &actor,
        &code,
        payload,
        idempotency_key_header(&headers),
        Utc::now(),
    )
    .await?;
    let status = if result.replayed {
        StatusCode::OK
    } else {
        StatusCode::CREATED
    };
    Ok(with_direct_status(status, result))
}

/// `POST /bag-filter/api/equipment/{code}/batches/{id}/cancel`
pub async fn bag_cancel_replacement(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((code, id)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let identity = fetch_identity(&state, &headers).await?;
    if !EQUIPMENT_CODES.contains(&code.as_str()) {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    bag_mutation_scope(&identity, "cancel", &code)?;
    if body.len() > BAG_CANCEL_MAX_BYTES {
        return Err(AppError::payload_too_large("Payload terlalu besar."));
    }
    let pool = require_bag_pool(&state)?;
    let payload = parse_json_body(&body)?;
    let actor = BagActor {
        id: &identity.id,
        name: &identity.name,
    };
    let result = plant_bag::writes::cancel_replacement(
        pool,
        &actor,
        &code,
        &id,
        payload,
        idempotency_key_header(&headers),
        Utc::now(),
    )
    .await?;
    Ok(with_direct_status(StatusCode::OK, result))
}

// ===========================================================================
// Compressed Air Supply: Import Detail (GET) & All 19 Mutations (POST/PATCH)
// ===========================================================================

/// `GET /compressed-air/api/imports/{id}`
pub async fn cas_import_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let identity = fetch_identity(&state, &headers).await?;
    let (role, areas) = cas_access(&identity)?;
    let pool = require_cas_pool(&state)?;
    let actor = CasActor {
        id: &identity.id,
        name: &identity.name,
        role: &role,
        areas: &areas,
    };
    let result = cas_imports::import_detail(pool, &actor, &id).await?;
    Ok(with_direct_status(StatusCode::OK, result))
}

struct CasMutationCtx {
    pool: sqlx::PgPool,
    actor_id: String,
    actor_name: String,
    role: String,
    areas: Vec<String>,
    payload: Value,
    key: Option<String>,
}

impl CasMutationCtx {
    fn actor(&self) -> CasActor<'_> {
        CasActor {
            id: &self.actor_id,
            name: &self.actor_name,
            role: &self.role,
            areas: &self.areas,
        }
    }
}

/// Runs a CAS mutation with CSRF verification, live session lookup, CAS-AU-001 denied audit
/// (`403`/`404`), and `X-Plant-Served-By: plant-worker` response headers.
async fn run_cas_mutation<F, Fut>(
    state: &AppState,
    headers: &HeaderMap,
    method: &str,
    subpath: &str,
    body: &Bytes,
    f: F,
) -> Result<Response, AppError>
where
    F: FnOnce(CasMutationCtx) -> Fut,
    Fut: Future<Output = Result<(u16, Value), AppError>>,
{
    verify_origin(headers, state.config.public_origin.as_deref())?;
    let identity = fetch_identity(state, headers).await?;
    let pool = require_cas_pool(state)?;

    let outcome: Result<(u16, Value), AppError> = async {
        let (role, areas) = cas_access(&identity)?;
        let payload = parse_json_body(body)?;
        let ctx = CasMutationCtx {
            pool: pool.clone(),
            actor_id: identity.id.clone(),
            actor_name: identity.name.clone(),
            role,
            areas,
            payload,
            key: idempotency_key_header(headers).map(ToString::to_string),
        };
        f(ctx).await
    }
    .await;

    match outcome {
        Ok((code, value)) => {
            let status = StatusCode::from_u16(code).unwrap_or(StatusCode::OK);
            Ok(with_direct_status(status, value))
        }
        Err(err) => {
            let (status, code) = err.status_and_code();
            if status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND {
                write_denied_audit(
                    pool,
                    &identity.id,
                    &identity.name,
                    method,
                    subpath,
                    status.as_u16(),
                    code,
                )
                .await;
            }
            Err(err)
        }
    }
}

/// `POST /compressed-air/api/inspections/{area}/{date}/draft`
pub async fn cas_save_draft(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((area, date)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("inspections/{area}/{date}/draft");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                writes_inspection::save_draft(&ctx.pool, &ctx.actor(), &area, &date, &ctx.payload)
                    .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/inspections/{area}/{date}/discard`
pub async fn cas_discard_draft(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((area, date)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("inspections/{area}/{date}/discard");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res = writes_inspection::discard_draft(
                &ctx.pool,
                &ctx.actor(),
                &area,
                &date,
                &ctx.payload,
            )
            .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/inspections/{area}/{date}/submit`
pub async fn cas_submit_inspection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((area, date)): Path<(String, String)>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("inspections/{area}/{date}/submit");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let outcome = writes_inspection::submit_inspection(
                &ctx.pool,
                &ctx.actor(),
                &area,
                &date,
                &ctx.payload,
                ctx.key.as_deref(),
            )
            .await?;
            Ok(outcome.into_response_pair())
        },
    )
    .await
}

/// `POST /compressed-air/api/sessions/{id}/corrections`
pub async fn cas_correct_inspection(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(session_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("sessions/{session_id}/corrections");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let outcome = writes_inspection::correct_inspection(
                &ctx.pool,
                &ctx.actor(),
                &session_id,
                &ctx.payload,
                ctx.key.as_deref(),
            )
            .await?;
            Ok(outcome.into_response_pair())
        },
    )
    .await
}

/// `POST /compressed-air/api/breakdowns/{id}/updates`
pub async fn cas_add_breakdown_update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(breakdown_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("breakdowns/{breakdown_id}/updates");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let outcome = writes_inspection::add_breakdown_update(
                &ctx.pool,
                &ctx.actor(),
                &breakdown_id,
                &ctx.payload,
                ctx.key.as_deref(),
            )
            .await?;
            Ok(outcome.into_response_pair())
        },
    )
    .await
}

/// `POST /compressed-air/api/equipment`
pub async fn cas_create_equipment(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        "equipment",
        &body,
        |ctx| async move {
            let res =
                writes_master::create_equipment(&ctx.pool, &ctx.actor(), &ctx.payload).await?;
            Ok((201, res))
        },
    )
    .await
}

/// `PATCH /compressed-air/api/equipment/{id}`
pub async fn cas_update_equipment(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(eq_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("equipment/{eq_id}");
    run_cas_mutation(
        &state,
        &headers,
        "PATCH",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                writes_master::update_equipment(&ctx.pool, &ctx.actor(), &eq_id, &ctx.payload)
                    .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/equipment/{id}/retire`
pub async fn cas_retire_equipment(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(eq_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("equipment/{eq_id}/retire");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                writes_master::retire_equipment(&ctx.pool, &ctx.actor(), &eq_id, &ctx.payload)
                    .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/watchlist`
pub async fn cas_create_watch(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        "watchlist",
        &body,
        |ctx| async move {
            let outcome = writes_master::create_watch(
                &ctx.pool,
                &ctx.actor(),
                &ctx.payload,
                ctx.key.as_deref(),
            )
            .await?;
            Ok(outcome.into_response_pair())
        },
    )
    .await
}

/// `POST /compressed-air/api/watchlist/{id}/updates`
pub async fn cas_add_watch_update(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(watch_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("watchlist/{watch_id}/updates");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let outcome = writes_master::add_watch_update(
                &ctx.pool,
                &ctx.actor(),
                &watch_id,
                &ctx.payload,
                ctx.key.as_deref(),
            )
            .await?;
            Ok(outcome.into_response_pair())
        },
    )
    .await
}

/// `POST /compressed-air/api/watchlist/{id}/close`
pub async fn cas_close_watch(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(watch_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("watchlist/{watch_id}/close");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let outcome = writes_master::close_watch(
                &ctx.pool,
                &ctx.actor(),
                &watch_id,
                &ctx.payload,
                ctx.key.as_deref(),
            )
            .await?;
            Ok(outcome.into_response_pair())
        },
    )
    .await
}

/// `POST /compressed-air/api/thresholds`
pub async fn cas_create_threshold(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        "thresholds",
        &body,
        |ctx| async move {
            let res =
                writes_master::create_threshold(&ctx.pool, &ctx.actor(), &ctx.payload).await?;
            Ok((201, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/equipment/{id}/relationships`
pub async fn cas_link_dryer(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(compressor_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("equipment/{compressor_id}/relationships");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                writes_master::link_dryer(&ctx.pool, &ctx.actor(), &compressor_id, &ctx.payload)
                    .await?;
            Ok((201, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/relationships/{id}/end`
pub async fn cas_end_relationship(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(rel_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("relationships/{rel_id}/end");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                writes_master::end_relationship(&ctx.pool, &ctx.actor(), &rel_id, &ctx.payload)
                    .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/equipment/{id}/meter-events`
pub async fn cas_create_meter_event(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(eq_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("equipment/{eq_id}/meter-events");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                writes_master::create_meter_event(&ctx.pool, &ctx.actor(), &eq_id, &ctx.payload)
                    .await?;
            Ok((201, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/imports`
/// Unified direct CSV/XLSX import: offloads JSON/base64 decode and `.xlsx`/`.xls` parsing
/// (`calamine` + `excel_slots`) to `spawn_blocking`, eliminating both Tokio blocking and HTTP hops.
pub async fn cas_stage_import(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let identity = fetch_identity(&state, &headers).await?;
    let pool = require_cas_pool(&state)?;

    let outcome: Result<Value, AppError> = async {
        let (role, areas) = cas_access(&identity)?;
        let actor = CasActor {
            id: &identity.id,
            name: &identity.name,
            role: &role,
            areas: &areas,
        };
        cas_imports::require_importer(&actor)?;
        if body.len() > CAS_IMPORT_MAX_JSON_BYTES {
            return Err(AppError::payload_too_large(
                "File impor terlalu besar. Batas 5 MB.",
            ));
        }

        let (filename, raw_bytes) = tokio::task::spawn_blocking(move || {
            let payload = parse_json_body(&body)?;
            cas_imports::decode_stage_input(&payload)
        })
        .await
        .map_err(|_| AppError::internal("Task decoding file impor terhenti."))??;

        let csv_content = if cas_imports::is_spreadsheet_bytes(&raw_bytes) {
            let permit = tokio::time::timeout(
                Duration::from_millis(state.config.excel_queue_timeout_ms),
                state.excel_slots.clone().acquire_owned(),
            )
            .await
            .map_err(|_| {
                AppError::unavailable(
                    "Antrean parsing spreadsheet sedang penuh. Coba lagi sebentar.",
                    "WORKER_BUSY",
                )
            })?
            .map_err(|_| AppError::internal("Antrean spreadsheet tidak tersedia."))?;

            let limits = ParseLimits {
                max_rows: state.config.max_parse_rows,
                max_cols: state.config.max_parse_cols,
                max_uncompressed_bytes: state.config.max_parse_uncompressed_bytes,
            };
            let bytes_for_parse = raw_bytes.clone();
            let parsed_res = tokio::task::spawn_blocking(move || {
                let _permit = permit;
                let parsed = parse_spreadsheet(bytes_for_parse, None, &limits)?;
                Ok::<String, AppError>(sheet_to_csv(&parsed.headers, &parsed.rows))
            })
            .await
            .map_err(|_| AppError::internal("Task parsing spreadsheet terhenti."))?;

            match parsed_res {
                Ok(csv) => csv,
                Err(err) => {
                    let (st, _) = err.status_and_code();
                    if st == StatusCode::UNPROCESSABLE_ENTITY || st == StatusCode::BAD_REQUEST {
                        return Err(AppError::bad_request_code(
                            err.to_string(),
                            "IMPORT_INVALID",
                        ));
                    }
                    if st == StatusCode::PAYLOAD_TOO_LARGE {
                        return Err(AppError::payload_too_large(err.to_string()));
                    }
                    return Err(err);
                }
            }
        } else {
            let bytes_for_utf8 = raw_bytes.clone();
            tokio::task::spawn_blocking(move || {
                String::from_utf8(bytes_for_utf8).map_err(|_| {
                    AppError::bad_request_code(
                        "File harus CSV UTF-8 atau Excel (.xlsx/.xls).",
                        "IMPORT_INVALID",
                    )
                })
            })
            .await
            .map_err(|_| AppError::internal("Task decoding CSV terhenti."))??
        };

        cas_imports::stage_import_csv(pool, &actor, &filename, raw_bytes, csv_content).await
    }
    .await;

    match outcome {
        Ok(value) => Ok(with_direct_status(StatusCode::CREATED, value)),
        Err(err) => {
            let (status, code) = err.status_and_code();
            if status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND {
                write_denied_audit(
                    pool,
                    &identity.id,
                    &identity.name,
                    "POST",
                    "imports",
                    status.as_u16(),
                    code,
                )
                .await;
            }
            Err(err)
        }
    }
}

/// `POST /compressed-air/api/imports/{id}/commit`
pub async fn cas_commit_import(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(batch_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("imports/{batch_id}/commit");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res = cas_imports::commit_import(&ctx.pool, &ctx.actor(), &batch_id, &ctx.payload)
                .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/imports/{id}/rollback`
pub async fn cas_rollback_import(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(batch_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("imports/{batch_id}/rollback");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res =
                cas_imports::rollback_import(&ctx.pool, &ctx.actor(), &batch_id, &ctx.payload)
                    .await?;
            Ok((200, res))
        },
    )
    .await
}

/// `POST /compressed-air/api/imports/{id}/discard`
pub async fn cas_discard_import(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(batch_id): Path<String>,
    body: Bytes,
) -> Result<Response, AppError> {
    let subpath = format!("imports/{batch_id}/discard");
    run_cas_mutation(
        &state,
        &headers,
        "POST",
        &subpath,
        &body,
        |ctx| async move {
            let res = cas_imports::discard_import(&ctx.pool, &ctx.actor(), &batch_id, &ctx.payload)
                .await?;
            Ok((200, res))
        },
    )
    .await
}
