use std::collections::HashMap;

use axum::Json;
use axum::extract::{Path, Query, State};
use axum::http::{HeaderMap, HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};
use plant_auth::db;
use plant_auth::models::can_access_app;
use plant_auth::search_settings::{self, SearchActor};
use plant_auth::session::{
    build_session_clear_cookie, build_session_set_cookie, login_redirect_path, password_change_path,
};
use plant_auth::yolo;
use plant_common::errors::AppError;
use plant_common::origin::verify_origin;
use serde_json::{Map, Value, json};
use sqlx::PgPool;

use crate::state::AppState;

const SERVED_BY_HEADER: &str = "x-plant-served-by";
const SERVED_BY_VALUE: &str = "plant-worker";

fn auth_pool(state: &AppState) -> Result<&PgPool, AppError> {
    state.db.auth.as_ref().ok_or_else(|| {
        AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
    })
}

fn cookie_header(headers: &HeaderMap) -> &str {
    headers
        .get(header::COOKIE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
}

fn require_yolo_header(headers: &HeaderMap) -> Result<(), AppError> {
    if headers.get("x-plant-yolo").and_then(|v| v.to_str().ok()) != Some("1") {
        return Err(AppError::forbidden(
            "Aktifkan YOLO-MODE pada menu akun terlebih dahulu.",
            "YOLO_MODE_REQUIRED",
        ));
    }
    Ok(())
}

fn json_no_store(status: StatusCode, body: Value) -> Response {
    (
        status,
        [
            (header::CACHE_CONTROL, HeaderValue::from_static("no-store")),
            (
                header::HeaderName::from_static(SERVED_BY_HEADER),
                HeaderValue::from_static(SERVED_BY_VALUE),
            ),
        ],
        Json(body),
    )
        .into_response()
}

fn json_object(value: Value) -> Result<Map<String, Value>, AppError> {
    value
        .as_object()
        .cloned()
        .ok_or_else(|| AppError::bad_request("JSON tidak valid."))
}

// ---------------------------------------------------------------------------
// Internal Auth endpoints (protected by X-Plant-Service-Token)
// ---------------------------------------------------------------------------

/// `GET /auth/internal/verify` — Nginx `auth_request` subrequest.
pub async fn internal_verify(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let original_uri = headers.get("x-original-uri").and_then(|v| v.to_str().ok());

    let identity = match db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await {
        Ok(id) => id,
        Err(AppError::Forbidden {
            code: "PASSWORD_CHANGE_REQUIRED",
            ..
        }) => {
            let redirect = password_change_path(original_uri);
            let mut res = StatusCode::UNAUTHORIZED.into_response();
            if let Ok(val) = HeaderValue::from_str(&redirect) {
                res.headers_mut().insert("x-auth-redirect", val);
            }
            return Ok(res);
        }
        Err(AppError::Unauthenticated { .. }) => {
            let redirect = login_redirect_path(original_uri);
            let mut res = StatusCode::UNAUTHORIZED.into_response();
            if let Ok(val) = HeaderValue::from_str(&redirect) {
                res.headers_mut().insert("x-auth-redirect", val);
            }
            return Ok(res);
        }
        Err(e) => return Err(e),
    };

    let app = headers
        .get("x-plant-app")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !matches!(
        app,
        "portal" | "bag-filter" | "consumables" | "drawings" | "compressed-air"
    ) {
        return Err(AppError::forbidden("Aplikasi tidak dikenal.", "FORBIDDEN"));
    }
    if !can_access_app(&identity, app) {
        let msg = match app {
            "compressed-air" => "Akses Compressed Air Supply belum diberikan.",
            "consumables" => "Akses Consumable Room belum diberikan.",
            "drawings" => "Akses Drawing Control belum diberikan.",
            "bag-filter" => "Akses Bag Filter belum diberikan.",
            _ => "Akses aplikasi belum diberikan.",
        };
        return Err(AppError::forbidden(msg, "FORBIDDEN"));
    }

    Ok((
        StatusCode::NO_CONTENT,
        [(header::CACHE_CONTROL, HeaderValue::from_static("no-store"))],
    )
        .into_response())
}

/// `GET /auth/internal/session?allowPasswordChange=1`
pub async fn internal_session(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let allow_pwd_change = query.get("allowPasswordChange").map(String::as_str) == Some("1");
    let identity =
        db::identity_for_cookie(pool, &cfg, cookie_header(&headers), allow_pwd_change).await?;
    Ok(json_no_store(
        StatusCode::OK,
        json!({ "identity": identity }),
    ))
}

/// `GET /auth/internal/directory?app=drawings`
pub async fn internal_directory(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let app = query.get("app").map(String::as_str).unwrap_or("");
    if app != "drawings" {
        return Err(AppError::bad_request("Parameter app tidak valid."));
    }
    let people = db::app_directory(pool, app).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "people": people })))
}

/// `GET /auth/internal/search-settings`
pub async fn internal_get_search_settings(
    State(state): State<AppState>,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let stored = search_settings::get_search_settings(pool).await?;
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(stored).unwrap_or(Value::Null),
    ))
}

fn parse_search_actor(body: &Map<String, Value>) -> Result<SearchActor, AppError> {
    let raw = body
        .get("actor")
        .ok_or_else(|| AppError::bad_request("Identitas actor diperlukan."))?;
    serde_json::from_value(raw.clone())
        .map_err(|_| AppError::bad_request("Identitas actor tidak valid."))
}

/// `PUT /auth/internal/search-settings`
pub async fn internal_put_search_settings(
    State(state): State<AppState>,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let body = json_object(raw)?;
    let actor = parse_search_actor(&body)?;
    let expected_version = match body.get("expectedVersion") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let n = v
                .as_i64()
                .and_then(|n| i32::try_from(n).ok())
                .filter(|n| *n >= 0)
                .ok_or_else(|| AppError::bad_request("Versi pengaturan tidak valid."))?;
            Some(n)
        }
    };
    let config = body
        .get("config")
        .cloned()
        .ok_or_else(|| AppError::bad_request("Pengaturan pencarian tidak valid."))?;
    let stored =
        search_settings::save_search_settings(pool, &actor, expected_version, config).await?;
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(stored).unwrap_or(Value::Null),
    ))
}

/// `POST /auth/internal/search-settings`
pub async fn internal_post_search_settings(
    State(state): State<AppState>,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let body = json_object(raw)?;
    let actor = parse_search_actor(&body)?;
    let action = body.get("action").and_then(Value::as_str).unwrap_or("");
    match action {
        "reset" => {
            let expected_version = body
                .get("expectedVersion")
                .and_then(Value::as_i64)
                .and_then(|n| i32::try_from(n).ok());
            let stored =
                search_settings::reset_search_settings(pool, &actor, expected_version).await?;
            Ok(json_no_store(
                StatusCode::OK,
                serde_json::to_value(stored).unwrap_or(Value::Null),
            ))
        }
        "audit-reindex" => {
            let target = body.get("target").and_then(Value::as_str).unwrap_or("all");
            let counts = body.get("counts").cloned().unwrap_or_else(|| json!({}));
            search_settings::record_search_reindex_audit(pool, &actor, target, counts).await?;
            Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
        }
        _ => Err(AppError::bad_request("Aksi tidak dikenal.")),
    }
}

// ---------------------------------------------------------------------------
// Public Auth API endpoints (`/auth/api/*`)
// ---------------------------------------------------------------------------

/// `POST /auth/api/sign-in/email`
pub async fn sign_in_email(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let body = json_object(raw)?;
    let email = body.get("email").and_then(Value::as_str).unwrap_or("");
    let password = body
        .get("password")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Email atau password tidak valid."))?;
    let real_ip = headers.get("x-real-ip").and_then(|v| v.to_str().ok());
    let user_agent = headers
        .get(header::USER_AGENT)
        .and_then(|v| v.to_str().ok());

    let raw_token = db::login(
        pool,
        &state.auth_hash_slots,
        email,
        password,
        real_ip,
        user_agent,
    )
    .await?;

    let cfg = state.config.auth_config();
    let cookie = build_session_set_cookie(&raw_token, cfg.secure_cookies);
    let mut res = json_no_store(StatusCode::OK, json!({ "ok": true }));
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().append(header::SET_COOKIE, val);
    }
    Ok(res)
}

/// `POST /auth/api/sign-out`
pub async fn sign_out(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    db::logout(pool, cookie_header(&headers)).await?;
    let cfg = state.config.auth_config();
    let cookie = build_session_clear_cookie(cfg.secure_cookies);
    let mut res = json_no_store(StatusCode::OK, json!({ "ok": true }));
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().append(header::SET_COOKIE, val);
    }
    Ok(res)
}

pub async fn auth_api_not_found() -> Response {
    json_no_store(
        StatusCode::NOT_FOUND,
        json!({ "error": "Endpoint tidak tersedia." }),
    )
}

// ---------------------------------------------------------------------------
// Management & Account endpoints (`/auth/manage/*`)
// ---------------------------------------------------------------------------

pub async fn manage_me(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), true).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "identity": actor })))
}

pub async fn manage_profile(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    db::update_profile(pool, &actor, &body).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_change_password(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), true).await?;
    let body = json_object(raw)?;
    db::change_password(
        pool,
        &state.auth_hash_slots,
        &actor,
        body.get("currentPassword"),
        body.get("newPassword"),
    )
    .await?;
    let cookie = build_session_clear_cookie(cfg.secure_cookies);
    let mut res = json_no_store(StatusCode::OK, json!({ "ok": true }));
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        res.headers_mut().append(header::SET_COOKIE, val);
    }
    Ok(res)
}

pub async fn manage_list_users(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let users = db::list_users(pool, &actor).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "users": users })))
}

pub async fn manage_create_user(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    let id = db::create_user(pool, &state.auth_hash_slots, &cfg, &actor, &body).await?;
    Ok(json_no_store(StatusCode::CREATED, json!({ "id": id })))
}

pub async fn manage_user_access(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    db::update_user_access(pool, &cfg, &actor, &id, &body).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_user_bag_grant(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    let grant = body.get("grant").unwrap_or(&Value::Null);
    db::set_bag_grant(pool, &cfg, &actor, &id, grant).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_user_app_grant(
    State(state): State<AppState>,
    Path((id, app_id)): Path<(String, String)>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    let grant = body.get("grant").unwrap_or(&Value::Null);
    db::set_app_grant(pool, &cfg, &actor, &id, &app_id, grant).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_user_reset_password(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    db::reset_password(
        pool,
        &state.auth_hash_slots,
        &cfg,
        &actor,
        &id,
        body.get("password"),
    )
    .await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_user_profile(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    db::update_user_profile(pool, &cfg, &actor, &id, &body).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_list_applications(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let applications = db::list_applications(pool, &actor).await?;
    Ok(json_no_store(
        StatusCode::OK,
        json!({ "applications": applications }),
    ))
}

pub async fn manage_set_application_status(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let body = json_object(raw)?;
    db::set_application_status(pool, &cfg, &actor, &id, body.get("status")).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "ok": true })))
}

pub async fn manage_audit(
    State(state): State<AppState>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let page = db::auth_audit(
        pool,
        &actor,
        query.get("scope").map(String::as_str),
        query.get("before").map(String::as_str),
        query.get("beforeId").map(String::as_str),
        query.get("targetId").map(String::as_str),
    )
    .await?;
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(page).unwrap_or(Value::Null),
    ))
}

// ---------------------------------------------------------------------------
// Auth YOLO Workbench endpoints (`/auth/manage/admin/yolo/*`)
// ---------------------------------------------------------------------------

pub async fn manage_yolo_tables(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let tables = yolo::auth_yolo_list_tables(pool, &cfg, &actor).await?;
    Ok(json_no_store(StatusCode::OK, json!({ "tables": tables })))
}

pub async fn manage_yolo_utilities(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    Ok(json_no_store(
        StatusCode::OK,
        json!({ "utilities": yolo::auth_yolo_utilities() }),
    ))
}

pub async fn manage_yolo_browse_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    let q = query.get("q").map(String::as_str).unwrap_or("");
    let page = query
        .get("page")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(1);
    let page_size = query
        .get("pageSize")
        .and_then(|s| s.parse::<i64>().ok())
        .unwrap_or(25);
    let result =
        yolo::auth_yolo_browse_table(pool, &cfg, &actor, &table, q, page, page_size).await?;
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(result).unwrap_or(Value::Null),
    ))
}

pub async fn manage_yolo_update_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let key = body.get("key").unwrap_or(&Value::Null);
    let patch = body.get("patch").unwrap_or(&Value::Null);
    let res = yolo::auth_yolo_update_table_row(pool, &cfg, &actor, &table, key, patch).await?;
    Ok(json_no_store(StatusCode::OK, res))
}

pub async fn manage_yolo_delete_table(
    State(state): State<AppState>,
    Path(table): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let keys = body.get("keys").unwrap_or(&Value::Null);
    let res = yolo::auth_yolo_delete_table_rows(pool, &cfg, &actor, &table, keys).await?;
    Ok(json_no_store(StatusCode::OK, res))
}

pub async fn manage_yolo_run_utility(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let res = yolo::auth_yolo_run_utility(pool, &cfg, &actor, &id).await?;
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(res).unwrap_or(Value::Null),
    ))
}

pub async fn manage_yolo_preview_delete_users(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let res = yolo::yolo_preview_delete_users(pool, &cfg, &actor, body.get("ids")).await?;
    Ok(json_no_store(
        StatusCode::OK,
        serde_json::to_value(res).unwrap_or(Value::Null),
    ))
}

pub async fn manage_yolo_delete_users(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let res = yolo::yolo_delete_users(pool, &cfg, &actor, body.get("ids")).await?;
    Ok(json_no_store(StatusCode::OK, res))
}

pub async fn manage_yolo_revoke_sessions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let res = yolo::yolo_revoke_user_sessions(pool, &cfg, &actor, body.get("ids")).await?;
    Ok(json_no_store(StatusCode::OK, res))
}

pub async fn manage_yolo_update_user(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let res = yolo::yolo_update_user(pool, &cfg, &actor, &id, &body).await?;
    Ok(json_no_store(StatusCode::OK, res))
}

pub async fn manage_yolo_clear_login_attempts(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(raw): Json<Value>,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let pool = auth_pool(&state)?;
    let cfg = state.config.auth_config();
    let actor = db::identity_for_cookie(pool, &cfg, cookie_header(&headers), false).await?;
    yolo::require_yolo_actor(&actor, &cfg)?;
    require_yolo_header(&headers)?;
    let body = json_object(raw)?;
    let key = body.get("key").and_then(Value::as_str);
    let res = yolo::yolo_clear_login_attempts(pool, &cfg, &actor, key).await?;
    Ok(json_no_store(StatusCode::OK, res))
}
