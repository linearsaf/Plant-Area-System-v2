//! Native Rust Portal Admin Search endpoints (`/api/admin/search/*`).
//! Replaces `apps/portal/app/api/admin/search/*` with zero internal HTTP fan-out.
use std::collections::BTreeMap;
use std::time::Duration;

use axum::Json;
use axum::body::Bytes;
use axum::extract::State;
use axum::http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use plant_auth::db::identity_for_cookie;
use plant_auth::models::Identity;
use plant_auth::search_settings::{
    SearchActor, default_search_settings, get_search_settings, record_search_reindex_audit,
    reset_search_settings, save_search_settings,
};
use plant_common::errors::AppError;
use plant_common::origin::verify_origin;
use plant_common::search::{
    ALL_SEARCH_INDEXES, IDX_DRAWING_REQUESTS, IDX_DRAWINGS, IDX_MATERIALS, IDX_STOCK_DOCUMENTS,
};
use serde_json::{Value, json};
use tokio_util::sync::CancellationToken;

use crate::state::AppState;
use crate::workers::search_outbox::{
    MeiliIndexStat, MeiliSyncClient, OutboxStats, flush_consumables_outbox_now,
    flush_drawings_outbox_now, outbox_stats, reindex_consumables, reindex_drawings,
};

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");

fn json_no_store(status: StatusCode, body: Value) -> Response {
    (
        status,
        [
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (SERVED_BY_HEADER, SERVED_BY_VALUE),
        ],
        Json(body),
    )
        .into_response()
}

async fn require_portal_admin(state: &AppState, headers: &HeaderMap) -> Result<Identity, AppError> {
    let pool = state.db.auth.as_ref().ok_or_else(|| {
        AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
    })?;
    let cookie = headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let actor = identity_for_cookie(pool, &state.config.auth_config(), cookie, false).await?;
    if !actor.portal_admin || actor.must_change_password {
        return Err(AppError::forbidden(
            "Akses admin sistem diperlukan.",
            "FORBIDDEN",
        ));
    }
    Ok(actor)
}

fn to_search_actor(actor: &Identity) -> SearchActor {
    SearchActor {
        id: actor.id.clone(),
        name: actor.name.clone(),
        portal_admin: actor.portal_admin,
        must_change_password: actor.must_change_password,
    }
}

fn meili_client(state: &AppState) -> Option<MeiliSyncClient> {
    state.config.meilisearch_url.as_ref().map(|url| {
        MeiliSyncClient::new(
            state.http.clone(),
            url.clone(),
            state.config.meilisearch_master_key.clone(),
        )
    })
}

/// `GET /api/admin/search/status`
pub async fn status(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    require_portal_admin(&state, &headers).await?;
    let auth_pool = state.db.auth.as_ref().unwrap();

    let stored = get_search_settings(auth_pool).await.unwrap_or_else(|_| {
        plant_auth::search_settings::StoredSearchSettings {
            config: default_search_settings(),
            version: 0,
            updated_at: None,
            updated_by_name: None,
        }
    });

    let fallback_outbox = || OutboxStats {
        pending: -1,
        failed: 0,
        oldest_created_at: None,
    };
    let consumables_outbox = match state.db.consumables.as_ref() {
        Some(p) => outbox_stats(p).await.unwrap_or_else(|_| fallback_outbox()),
        None => fallback_outbox(),
    };
    let drawings_outbox = match state.db.drawings.as_ref() {
        Some(p) => outbox_stats(p).await.unwrap_or_else(|_| fallback_outbox()),
        None => fallback_outbox(),
    };

    let mut indexes: BTreeMap<String, MeiliIndexStat> = ALL_SEARCH_INDEXES
        .iter()
        .map(|name| ((*name).to_string(), MeiliIndexStat::default()))
        .collect();

    let mut engine_mode = if state.config.meilisearch_url.is_some() {
        "fallback"
    } else {
        "disabled"
    };
    let mut version: Option<String> = None;
    let mut database_size: u64 = 0;
    let mut active_tasks: u64 = 0;
    let mut failed_tasks: u64 = 0;

    if let Some(client) = meili_client(&state) {
        let t = Duration::from_millis(2500);
        if let (Ok(ver), Ok(stats), Ok(running), Ok(failed)) = tokio::join!(
            client.get_version(t),
            client.get_stats(t),
            client.get_task_total("enqueued,processing", t),
            client.get_task_total("failed", t),
        ) {
            engine_mode = "active";
            version = Some(ver);
            database_size = stats.database_size;
            active_tasks = running;
            failed_tasks = failed;
            for name in ALL_SEARCH_INDEXES {
                if let Some(entry) = stats.indexes.get(name) {
                    indexes.insert(name.to_string(), entry.clone());
                }
            }
        }
    }

    let circuit_open = state
        .search_breaker
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .is_open();

    Ok(json_no_store(
        StatusCode::OK,
        json!({
            "engineMode": engine_mode,
            "circuitOpen": circuit_open,
            "meilisearch": {
                "version": version,
                "databaseSize": database_size,
                "activeTasks": active_tasks,
                "failedTasks": failed_tasks,
                "indexes": indexes,
            },
            "outbox": {
                "consumables": consumables_outbox,
                "drawings": drawings_outbox,
            },
            "settings": stored,
        }),
    ))
}

/// `GET /api/admin/search/settings`
pub async fn get_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    require_portal_admin(&state, &headers).await?;
    let auth_pool = state.db.auth.as_ref().unwrap();
    let stored = get_search_settings(auth_pool).await.unwrap_or_else(|_| {
        plant_auth::search_settings::StoredSearchSettings {
            config: default_search_settings(),
            version: 0,
            updated_at: None,
            updated_by_name: None,
        }
    });
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(stored).unwrap_or(Value::Null),
    ))
}

fn parse_expected_version(obj: &serde_json::Map<String, Value>) -> Result<Option<i32>, AppError> {
    match obj.get("expectedVersion") {
        None | Some(Value::Null) => Ok(None),
        Some(v) => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|n| *n >= 0)
            .map(Some)
            .ok_or_else(|| AppError::bad_request("Versi pengaturan tidak valid.")),
    }
}

fn parse_optional_json_object(
    bytes: &Bytes,
) -> Result<Option<serde_json::Map<String, Value>>, AppError> {
    if bytes.iter().all(u8::is_ascii_whitespace) {
        return Ok(None);
    }
    let val: Value =
        serde_json::from_slice(bytes).map_err(|_| AppError::bad_request("JSON tidak valid."))?;
    let obj = val
        .as_object()
        .cloned()
        .ok_or_else(|| AppError::bad_request("JSON tidak valid."))?;
    Ok(Some(obj))
}

fn parse_reindex_target(
    obj: Option<&serde_json::Map<String, Value>>,
) -> Result<&'static str, AppError> {
    match obj.and_then(|o| o.get("target")) {
        None | Some(Value::Null) => Ok("all"),
        Some(v) => match v.as_str() {
            Some("all") => Ok("all"),
            Some(s) => ALL_SEARCH_INDEXES
                .iter()
                .copied()
                .find(|&idx| idx == s)
                .ok_or_else(|| AppError::bad_request("Target reindex tidak valid.")),
            None => Err(AppError::bad_request("Target reindex tidak valid.")),
        },
    }
}

/// `PUT /api/admin/search/settings`
pub async fn put_settings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let actor = require_portal_admin(&state, &headers).await?;
    let auth_pool = state.db.auth.as_ref().unwrap();
    let obj = raw
        .as_object()
        .ok_or_else(|| AppError::bad_request("JSON tidak valid."))?;
    let expected_version = parse_expected_version(obj)?;
    let config = obj
        .get("config")
        .cloned()
        .ok_or_else(|| AppError::bad_request("Konfigurasi pencarian tidak valid."))?;

    let saved = save_search_settings(
        auth_pool,
        &to_search_actor(&actor),
        expected_version,
        config,
    )
    .await?;

    let mut sync_status = "saved_only";
    if let Some(client) = meili_client(&state) {
        let shutdown = CancellationToken::new();
        if client
            .apply_settings_to_indexes(&saved.config, &ALL_SEARCH_INDEXES, &shutdown)
            .await
            .is_ok()
        {
            sync_status = "applied";
        }
    }

    let mut out = serde_json::to_value(&saved).unwrap_or_else(|_| json!({}));
    if let Some(map) = out.as_object_mut() {
        map.insert("syncStatus".into(), json!(sync_status));
    }
    Ok(json_no_store(StatusCode::OK, out))
}

/// `POST /api/admin/search/settings/reset`
pub async fn post_settings_reset(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let actor = require_portal_admin(&state, &headers).await?;
    let auth_pool = state.db.auth.as_ref().unwrap();
    let expected_version = match parse_optional_json_object(&body)? {
        Some(ref obj) => parse_expected_version(obj)?,
        None => None,
    };

    let saved =
        reset_search_settings(auth_pool, &to_search_actor(&actor), expected_version).await?;

    let mut sync_status = "saved_only";
    if let Some(client) = meili_client(&state) {
        let shutdown = CancellationToken::new();
        if client
            .apply_settings_to_indexes(&saved.config, &ALL_SEARCH_INDEXES, &shutdown)
            .await
            .is_ok()
        {
            sync_status = "applied";
        }
    }

    let mut out = serde_json::to_value(&saved).unwrap_or_else(|_| json!({}));
    if let Some(map) = out.as_object_mut() {
        map.insert("syncStatus".into(), json!(sync_status));
    }
    Ok(json_no_store(StatusCode::OK, out))
}

/// `POST /api/admin/search/flush`
pub async fn post_flush(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    require_portal_admin(&state, &headers).await?;
    let Some(client) = meili_client(&state) else {
        return Ok(json_no_store(
            StatusCode::OK,
            json!({ "ok": true, "flushed": { "consumables": 0, "drawings": 0 } }),
        ));
    };

    let consumables_pool =
        state.db.consumables.as_ref().ok_or_else(|| {
            AppError::unavailable("Database Consumables tidak tersedia.", "DB_ERROR")
        })?;
    let drawings_pool =
        state.db.drawings.as_ref().ok_or_else(|| {
            AppError::unavailable("Database Drawings tidak tersedia.", "DB_ERROR")
        })?;

    let (c_res, d_res) = tokio::join!(
        flush_consumables_outbox_now(consumables_pool, &client),
        flush_drawings_outbox_now(drawings_pool, &client),
    );
    Ok(json_no_store(
        StatusCode::OK,
        json!({
            "ok": true,
            "flushed": {
                "consumables": c_res?,
                "drawings": d_res?,
            },
        }),
    ))
}

/// `POST /api/admin/search/reindex`
pub async fn post_reindex(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let actor = require_portal_admin(&state, &headers).await?;
    let auth_pool = state.db.auth.as_ref().unwrap();
    let obj = parse_optional_json_object(&body)?;
    let target = parse_reindex_target(obj.as_ref())?;
    let client = meili_client(&state).ok_or_else(|| {
        AppError::unavailable("Meilisearch belum dikonfigurasi.", "SEARCH_UNAVAILABLE")
    })?;

    let stored = get_search_settings(auth_pool).await.unwrap_or_else(|_| {
        plant_auth::search_settings::StoredSearchSettings {
            config: default_search_settings(),
            version: 0,
            updated_at: None,
            updated_by_name: None,
        }
    });

    let (c_target, d_target) = match target {
        "all" => (Some("all"), Some("all")),
        IDX_MATERIALS => (Some("materials"), None),
        IDX_STOCK_DOCUMENTS => (Some("documents"), None),
        IDX_DRAWINGS => (None, Some("drawings")),
        IDX_DRAWING_REQUESTS => (None, Some("requests")),
        _ => (None, None),
    };

    let mut counts = serde_json::Map::new();
    match (c_target, d_target) {
        (Some(ct), Some(dt)) => {
            let c_pool = state.db.consumables.as_ref().ok_or_else(|| {
                AppError::unavailable("Database Consumables tidak tersedia.", "DB_ERROR")
            })?;
            let d_pool = state.db.drawings.as_ref().ok_or_else(|| {
                AppError::unavailable("Database Drawings tidak tersedia.", "DB_ERROR")
            })?;
            let (c_counts, d_counts) = tokio::try_join!(
                reindex_consumables(c_pool, &client, ct, &stored.config),
                reindex_drawings(d_pool, &client, dt, &stored.config),
            )?;
            for (k, v) in c_counts.into_iter().chain(d_counts) {
                counts.insert(k, json!(v));
            }
        }
        (Some(ct), None) => {
            let pool = state.db.consumables.as_ref().ok_or_else(|| {
                AppError::unavailable("Database Consumables tidak tersedia.", "DB_ERROR")
            })?;
            for (k, v) in reindex_consumables(pool, &client, ct, &stored.config).await? {
                counts.insert(k, json!(v));
            }
        }
        (None, Some(dt)) => {
            let pool = state.db.drawings.as_ref().ok_or_else(|| {
                AppError::unavailable("Database Drawings tidak tersedia.", "DB_ERROR")
            })?;
            for (k, v) in reindex_drawings(pool, &client, dt, &stored.config).await? {
                counts.insert(k, json!(v));
            }
        }
        (None, None) => {}
    }

    let counts_val = Value::Object(counts);
    let _ = record_search_reindex_audit(
        auth_pool,
        &to_search_actor(&actor),
        target,
        counts_val.clone(),
    )
    .await;

    Ok(json_no_store(
        StatusCode::OK,
        json!({ "ok": true, "target": target, "counts": counts_val }),
    ))
}

/// `POST /api/admin/search/test`
pub async fn post_test(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    require_portal_admin(&state, &headers).await?;
    let obj = raw
        .as_object()
        .ok_or_else(|| AppError::bad_request("JSON tidak valid."))?;
    let index = obj
        .get("index")
        .and_then(Value::as_str)
        .filter(|s| ALL_SEARCH_INDEXES.contains(s))
        .ok_or_else(|| AppError::bad_request("Indeks pencarian tidak valid."))?;
    let q = obj
        .get("q")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 200)
        .ok_or_else(|| AppError::bad_request("Kata kunci uji wajib 1–200 karakter."))?;
    let client = meili_client(&state).ok_or_else(|| {
        AppError::unavailable(
            "Meilisearch tidak aktif atau belum dikonfigurasi.",
            "SEARCH_UNAVAILABLE",
        )
    })?;

    let res = client
        .search_index(index, q, 5, Duration::from_secs(3))
        .await
        .map_err(|_| {
            AppError::unavailable(
                "Meilisearch sedang tidak dapat dijangkau atau indeks belum dibuat.",
                "SEARCH_UNAVAILABLE",
            )
        })?;

    Ok(json_no_store(
        StatusCode::OK,
        json!({
            "index": index,
            "q": q,
            "processingTimeMs": res.processing_time_ms,
            "estimatedTotalHits": res.estimated_total_hits.unwrap_or(res.hits.len()),
            "hits": res.hits,
        }),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_optional_bodies_expected_version_and_reindex_targets() {
        assert!(parse_optional_json_object(&Bytes::new()).unwrap().is_none());
        assert!(
            parse_optional_json_object(&Bytes::from_static(b"  \n "))
                .unwrap()
                .is_none()
        );
        assert!(parse_optional_json_object(&Bytes::from_static(b"{bad")).is_err());

        let empty_obj = serde_json::Map::new();
        assert_eq!(parse_expected_version(&empty_obj).unwrap(), None);
        let null_obj = json!({ "expectedVersion": null })
            .as_object()
            .unwrap()
            .clone();
        assert_eq!(parse_expected_version(&null_obj).unwrap(), None);
        let ok_obj = json!({ "expectedVersion": 3 }).as_object().unwrap().clone();
        assert_eq!(parse_expected_version(&ok_obj).unwrap(), Some(3));
        let bad_str = json!({ "expectedVersion": "abc" })
            .as_object()
            .unwrap()
            .clone();
        assert!(parse_expected_version(&bad_str).is_err());
        let bad_neg = json!({ "expectedVersion": -1 })
            .as_object()
            .unwrap()
            .clone();
        assert!(parse_expected_version(&bad_neg).is_err());

        assert_eq!(parse_reindex_target(None).unwrap(), "all");
        let idx_obj = json!({ "target": IDX_DRAWINGS })
            .as_object()
            .unwrap()
            .clone();
        assert_eq!(parse_reindex_target(Some(&idx_obj)).unwrap(), IDX_DRAWINGS);
        let bad_target = json!({ "target": "unknown_idx" })
            .as_object()
            .unwrap()
            .clone();
        assert!(parse_reindex_target(Some(&bad_target)).is_err());
    }
}
