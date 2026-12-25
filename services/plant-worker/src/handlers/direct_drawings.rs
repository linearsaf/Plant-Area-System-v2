// Direct Nginx Strangler public GET, binary, upload, internal verify, and mutating handlers for Drawing Control.
use axum::{
    Json,
    body::{Body, Bytes},
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use futures_util::StreamExt;
use plant_common::errors::AppError;
use plant_common::origin::verify_origin;
use plant_drawings::files::{
    IMAGE_MAX_BYTES, RangeParse, StageUploadInput, TempFileGuard, UploadKind, content_disposition,
    file_name_from_header, matches_etag, parse_range, require_content_type, require_upload,
};
use plant_drawings::models::{DirectoryPersonDto, PeopleResponseDto, TaskCountDto, TaskListDto};
use plant_drawings::reads::{DrawingListParams, MeiliQueryCtx, RequestListParams, can_draw};
use plant_drawings::renderer_client::{RendererTarget, parse_renderer_target, renderer_etag};
use plant_drawings::storage::DrawingsStorage;
use plant_drawings::workflow::{DrawingActor, ReplayOutcome};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

use crate::services::auth::{drawings_role, fetch_identity};
use crate::state::AppState;

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");

fn with_direct_headers<T: serde::Serialize>(value: T) -> Response {
    with_direct_status(StatusCode::OK, value)
}

fn with_direct_status<T: serde::Serialize>(status: StatusCode, value: T) -> Response {
    let mut res = (status, [(header::CACHE_CONTROL, "no-store")], Json(value)).into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    res
}

fn with_replay_outcome(outcome: ReplayOutcome) -> Response {
    let status = if outcome.replayed {
        StatusCode::OK
    } else {
        StatusCode::from_u16(outcome.status).unwrap_or(StatusCode::OK)
    };
    let mut body = outcome.body;
    if let Some(obj) = body.as_object_mut() {
        obj.insert("replayed".to_string(), json!(outcome.replayed));
    }
    with_direct_status(status, body)
}

fn parse_json_body(bytes: &Bytes) -> Result<Value, AppError> {
    serde_json::from_slice(bytes).map_err(|_| AppError::bad_request("JSON tidak valid."))
}

fn idempotency_key_header(headers: &HeaderMap) -> Option<&str> {
    headers.get("idempotency-key").and_then(|v| v.to_str().ok())
}

fn require_drawings_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.drawings.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Drawing Control worker belum dikonfigurasi.",
            "DRAWINGS_DB_UNAVAILABLE",
        )
    })
}

fn require_drawings_storage(state: &AppState) -> Result<&DrawingsStorage, AppError> {
    state.drawings_storage.as_deref().ok_or_else(|| {
        AppError::unavailable(
            "Penyimpanan file Drawing Control worker belum dikonfigurasi.",
            "STORAGE_UNAVAILABLE",
        )
    })
}

fn require_drawings_role(actor: &crate::models::auth::Identity) -> Result<&str, AppError> {
    drawings_role(actor)
        .ok_or_else(|| AppError::forbidden("Akses Drawing Control belum diberikan.", "FORBIDDEN"))
}

struct WriteContext {
    actor: crate::models::auth::Identity,
    role: String,
}

async fn prepare_write_json<'a>(
    state: &'a AppState,
    headers: &HeaderMap,
    raw: &Bytes,
) -> Result<(WriteContext, Value, &'a sqlx::PgPool), AppError> {
    verify_origin(headers, state.config.public_origin.as_deref())?;
    let actor = fetch_identity(state, headers).await?;
    let role = require_drawings_role(&actor)?.to_string();
    let pool = require_drawings_pool(state)?;
    let body = parse_json_body(raw)?;
    Ok((WriteContext { actor, role }, body, pool))
}

impl WriteContext {
    fn drawing_actor(&self) -> DrawingActor<'_> {
        DrawingActor {
            id: &self.actor.id,
            name: &self.actor.name,
            role: &self.role,
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn serve_stored_file(
    headers: &HeaderMap,
    storage: &DrawingsStorage,
    storage_key: &str,
    size: u64,
    sha256: &str,
    mime: &str,
    disposition: &str,
    name: &str,
) -> Result<Response, AppError> {
    let etag = format!("\"{sha256}\"");
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());
    if !headers.contains_key(header::RANGE) && matches_etag(if_none_match, &etag) {
        let mut res = StatusCode::NOT_MODIFIED.into_response();
        let h = res.headers_mut();
        if let Ok(v) = HeaderValue::from_str(&etag) {
            h.insert(header::ETAG, v);
        }
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-cache, no-transform"),
        );
        h.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        h.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
        return Ok(res);
    }

    let range_hdr = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let cd = content_disposition(disposition, name);
    let make_base = |status: StatusCode, len: u64, content_range: Option<String>, body: Body| {
        let mut res = Response::new(body);
        *res.status_mut() = status;
        let h = res.headers_mut();
        if let Ok(v) = HeaderValue::from_str(mime) {
            h.insert(header::CONTENT_TYPE, v);
        }
        if let Ok(v) = HeaderValue::from_str(&len.to_string()) {
            h.insert(header::CONTENT_LENGTH, v);
        }
        if let Ok(v) = HeaderValue::from_str(&etag) {
            h.insert(header::ETAG, v);
        }
        if let Ok(v) = HeaderValue::from_str(&cd) {
            h.insert(header::CONTENT_DISPOSITION, v);
        }
        if let Some(cr) = content_range
            && let Ok(v) = HeaderValue::from_str(&cr)
        {
            h.insert(header::CONTENT_RANGE, v);
        }
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static("private, no-cache, no-transform"),
        );
        h.insert(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
        h.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        h.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
        res
    };

    match parse_range(range_hdr, size) {
        RangeParse::Invalid => {
            let mut res = StatusCode::RANGE_NOT_SATISFIABLE.into_response();
            let h = res.headers_mut();
            if let Ok(v) = HeaderValue::from_str(&format!("bytes */{size}")) {
                h.insert(header::CONTENT_RANGE, v);
            }
            h.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
            Ok(res)
        }
        RangeParse::Single(start, end) => {
            let stored = storage.get_stream(storage_key, Some((start, end))).await?;
            let len = end - start + 1;
            Ok(make_base(
                StatusCode::PARTIAL_CONTENT,
                len,
                Some(format!("bytes {start}-{end}/{size}")),
                Body::from_stream(stored.stream),
            ))
        }
        RangeParse::None => {
            let stored = storage.get_stream(storage_key, None).await?;
            Ok(make_base(
                StatusCode::OK,
                size,
                None,
                Body::from_stream(stored.stream),
            ))
        }
    }
}

fn meili_ctx(state: &AppState) -> MeiliQueryCtx<'_> {
    MeiliQueryCtx {
        http: &state.http,
        url: state.config.meilisearch_url.as_deref(),
        key: state.config.meilisearch_master_key.as_deref(),
        breaker: &state.search_breaker,
    }
}

/// Fetches active Drawing Control directory in-process from `plant_auth` (zero HTTP hop).
async fn fetch_drawings_directory(state: &AppState) -> Result<Vec<DirectoryPersonDto>, AppError> {
    let auth_pool = state.db.auth.as_ref().ok_or_else(|| {
        AppError::unavailable("Database Auth belum dikonfigurasi.", "AUTH_DB_UNAVAILABLE")
    })?;
    let rows = plant_auth::db::app_directory(auth_pool, "drawings").await?;
    Ok(rows
        .into_iter()
        .map(|p| DirectoryPersonDto {
            id: p.id,
            name: p.name,
            position: p.position,
            role: p.role,
        })
        .collect())
}

async fn people_or_none(state: &AppState) -> Option<Vec<DirectoryPersonDto>> {
    fetch_drawings_directory(state).await.ok()
}

pub async fn me(State(state): State<AppState>, headers: HeaderMap) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    Ok(with_direct_headers(plant_drawings::reads::me_payload(
        &actor.id,
        &actor.name,
        role,
    )))
}

#[derive(Deserialize)]
pub struct BriefingQuery {
    pub briefing: Option<String>,
}

pub async fn portal_summary(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<BriefingQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let people = people_or_none(&state).await;
    let res = plant_drawings::reads::portal_summary(
        pool,
        &actor.id,
        role,
        people.as_deref(),
        query.briefing.as_deref() == Some("1"),
        Utc::now(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn portal_trend(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::portal_trend(pool, Utc::now()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct YearQuery {
    pub year: Option<String>,
}

pub async fn dashboard(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<YearQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let year = match query.year.as_deref() {
        Some(raw) => Some(
            raw.parse::<i32>()
                .map_err(|_| AppError::bad_request("Tahun tidak valid."))?,
        ),
        None => None,
    };
    let pool = require_drawings_pool(&state)?;
    let people = people_or_none(&state).await;
    let res = plant_drawings::reads::dashboard(
        pool,
        &actor.id,
        role,
        year,
        people.as_deref(),
        Utc::now(),
    )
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
    Query(query): Query<CursorQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::notification_page(
        pool,
        &actor.id,
        None,
        query.cursor.as_deref(),
        None,
        12,
        false,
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
    Query(query): Query<DiscoveryQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let limit = query
        .limit
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| v.floor() as i64);
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::discovery(
        pool,
        &meili_ctx(&state),
        &actor.id,
        role,
        query.q.as_deref().unwrap_or(""),
        query.scope.as_deref(),
        limit,
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct NotificationsQuery {
    pub filter: Option<String>,
    pub cursor: Option<String>,
    pub limit: Option<String>,
}

pub async fn notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<NotificationsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    require_drawings_role(&actor)?;
    let limit = query
        .limit
        .as_deref()
        .filter(|s| !s.is_empty())
        .and_then(|s| s.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .map(|v| v.trunc() as i64);
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::notification_page(
        pool,
        &actor.id,
        query.filter.as_deref(),
        query.cursor.as_deref(),
        limit,
        50,
        true,
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct ActionableQuery {
    pub summary: Option<String>,
}

pub async fn actionable_notifications(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<ActionableQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let people = if can_draw(role, "tasks") {
        people_or_none(&state).await
    } else {
        None
    };
    let res = plant_drawings::reads::actionable_notifications(
        pool,
        &actor.id,
        role,
        people.as_deref(),
        query.summary.as_deref() == Some("1"),
    )
    .await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct RequestsQuery {
    pub scope: Option<String>,
    pub status: Option<String>,
    pub q: Option<String>,
    pub cursor: Option<String>,
}

pub async fn list_requests(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<RequestsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::list_requests(
        pool,
        &meili_ctx(&state),
        &actor.id,
        role,
        RequestListParams {
            scope: query.scope.as_deref(),
            status: query.status.as_deref(),
            q: query.q.as_deref(),
            cursor: query.cursor.as_deref(),
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn request_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::request_detail(pool, &actor.id, role, &id).await?;
    Ok(with_direct_headers(res))
}

pub async fn masters(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::list_masters(pool).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DrawingsQuery {
    pub tab: Option<String>,
    pub q: Option<String>,
    pub status: Option<String>,
    pub discipline_id: Option<String>,
    pub owner_id: Option<String>,
    pub drawn_by: Option<String>,
    pub revision: Option<String>,
    pub from: Option<String>,
    pub to: Option<String>,
    pub cursor: Option<String>,
}

pub async fn list_drawings(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<DrawingsQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::list_drawings(
        pool,
        &meili_ctx(&state),
        &actor.id,
        role,
        DrawingListParams {
            tab: query.tab.as_deref(),
            q: query.q.as_deref(),
            status: query.status.as_deref(),
            discipline_id: query.discipline_id.as_deref(),
            owner_id: query.owner_id.as_deref(),
            drawn_by: query.drawn_by.as_deref(),
            revision: query.revision.as_deref(),
            from: query.from.as_deref(),
            to: query.to.as_deref(),
            cursor: query.cursor.as_deref(),
        },
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn drawing_detail(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let people = people_or_none(&state).await;
    let res = plant_drawings::reads::drawing_detail(pool, &actor.id, role, &id, people.as_deref())
        .await?;
    Ok(with_direct_headers(res))
}

pub async fn drawing_timeline(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<CursorQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::drawing_timeline(
        pool,
        &actor.id,
        role,
        &id,
        query.cursor.as_deref(),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn drawing_owners(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::library_owners(pool, &actor.id, role).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct QueryText {
    pub q: Option<String>,
}

pub async fn hac_suggestions(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<QueryText>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::hac_suggestions(
        pool,
        &actor.id,
        role,
        query.q.as_deref().unwrap_or(""),
    )
    .await?;
    Ok(with_direct_headers(res))
}

pub async fn audit_list(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<CursorQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    if !can_draw(role, "admin.manage") {
        return Err(AppError::forbidden(
            "Audit hanya untuk Admin Drawing Control.",
            "FORBIDDEN",
        ));
    }
    let pool = require_drawings_pool(&state)?;
    let res = plant_drawings::reads::audit_list(pool, query.cursor.as_deref()).await?;
    Ok(with_direct_headers(res))
}

#[derive(Deserialize)]
pub struct PeopleQuery {
    #[serde(rename = "for")]
    pub purpose: Option<String>,
    pub revision: Option<String>,
}

pub async fn people(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<PeopleQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let purpose = query.purpose.as_deref().unwrap_or("");
    let filtered = match purpose {
        "legacy-owner" if can_draw(role, "drawing.legacy_upload") => {
            fetch_drawings_directory(&state)
                .await?
                .into_iter()
                .filter(|p| p.role == "drafter")
                .collect()
        }
        "approver-l1" | "approver-l2" => {
            let dir = fetch_drawings_directory(&state).await?;
            let pool = require_drawings_pool(&state)?;
            let level = if purpose == "approver-l1" { 1 } else { 2 };
            plant_drawings::reads::approver_candidates(
                pool,
                &actor.id,
                role,
                query.revision.as_deref().unwrap_or(""),
                level,
                &dir,
            )
            .await?
        }
        "drafter" if can_draw(role, "request.review") => fetch_drawings_directory(&state)
            .await?
            .into_iter()
            .filter(|p| p.role == "drafter")
            .collect(),
        "owner" if can_draw(role, "drawing.transfer_owner") => fetch_drawings_directory(&state)
            .await?
            .into_iter()
            .filter(|p| matches!(p.role.as_str(), "drafter" | "admin"))
            .collect(),
        _ => {
            return Err(AppError::forbidden(
                "Daftar pengguna tidak tersedia untuk keperluan ini.",
                "FORBIDDEN",
            ));
        }
    };
    Ok(with_direct_headers(PeopleResponseDto { people: filtered }))
}

pub async fn tasks(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let people = people_or_none(&state).await;
    let items = plant_drawings::reads::list_tasks(pool, &actor.id, role, people.as_deref()).await?;
    Ok(with_direct_headers(TaskListDto { items }))
}

pub async fn tasks_overview(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let people = people_or_none(&state).await;
    let res =
        plant_drawings::reads::task_overview(pool, &actor.id, role, people.as_deref(), Utc::now())
            .await?;
    Ok(with_direct_headers(res))
}

pub async fn tasks_count(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let people = people_or_none(&state).await;
    let items = plant_drawings::reads::list_tasks(pool, &actor.id, role, people.as_deref()).await?;
    Ok(with_direct_headers(TaskCountDto { count: items.len() }))
}

// ---------- Phase 6B: Binary serving, renderer proxy, streaming upload, QR verify, & writes ----------

#[derive(Deserialize)]
pub struct ImageVariantQuery {
    pub variant: Option<String>,
}

#[derive(Deserialize)]
pub struct RevisionFileQuery {
    pub intent: Option<String>,
}

#[derive(Deserialize)]
pub struct RendererPagesQuery {
    pub z: Option<String>,
    pub x: Option<String>,
    pub y: Option<String>,
    pub v: Option<String>,
}

#[derive(Deserialize)]
pub struct StampSlotQuery {
    pub scale: Option<String>,
    pub mode: Option<String>,
}

#[derive(Deserialize)]
pub struct UploadQuery {
    pub kind: Option<String>,
}

/// `GET /drawings/api/uploads/{id}/file`
pub async fn upload_file_preview(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<ImageVariantQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let storage = require_drawings_storage(&state)?;
    let file = plant_drawings::files::staged_file_for_owner(pool, &actor.id, &id).await?;
    if file.kind == "image" {
        let thumb = query.variant.as_deref() == Some("thumb");
        let (key, size, sha, mime) = file.select_image_variant(thumb);
        return serve_stored_file(
            &headers,
            storage,
            &key,
            size,
            &sha,
            &mime,
            "inline",
            &file.original_name,
        )
        .await;
    }
    serve_stored_file(
        &headers,
        storage,
        &file.storage_key,
        file.size,
        &file.sha256,
        &file.mime,
        "inline",
        &file.original_name,
    )
    .await
}

/// `GET /drawings/api/attachments/{id}`
pub async fn attachment_file(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<ImageVariantQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let storage = require_drawings_storage(&state)?;
    let file =
        plant_drawings::files::attachment_or_request_image(pool, &actor.id, role, &id).await?;
    let thumb = query.variant.as_deref() == Some("thumb");
    let (key, size, sha, mime) = file.select_image_variant(thumb);
    serve_stored_file(
        &headers,
        storage,
        &key,
        size,
        &sha,
        &mime,
        "inline",
        &file.original_name,
    )
    .await
}

/// `GET /drawings/api/revisions/{id}/file`
pub async fn revision_file_download(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<RevisionFileQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let storage = require_drawings_storage(&state)?;
    let intent = query.intent.as_deref().unwrap_or("view");
    let disposition = if intent == "download" {
        "attachment"
    } else {
        "inline"
    };
    let range = headers.get(header::RANGE).and_then(|v| v.to_str().ok());
    let should_audit = range.is_none_or(|r| r.starts_with("bytes=0-"));
    let (file, name) = plant_drawings::files::revision_file(
        pool,
        &actor.id,
        &actor.name,
        role,
        &id,
        intent,
        should_audit,
    )
    .await?;
    serve_stored_file(
        &headers,
        storage,
        &file.storage_key,
        file.size,
        &file.sha256,
        &file.mime,
        disposition,
        &name,
    )
    .await
}

async fn serve_revision_pages_inner(
    state: &AppState,
    headers: &HeaderMap,
    revision_id: &str,
    rest: Option<&str>,
    query: &RendererPagesQuery,
) -> Result<Response, AppError> {
    let actor = fetch_identity(state, headers).await?;
    let role = require_drawings_role(&actor)?;
    let target = parse_renderer_target(
        rest,
        query.z.as_deref(),
        query.x.as_deref(),
        query.y.as_deref(),
    )?;
    let pool = require_drawings_pool(state)?;
    let storage = require_drawings_storage(state)?;
    let (file, _) = plant_drawings::files::revision_file(
        pool,
        &actor.id,
        &actor.name,
        role,
        revision_id,
        "view",
        false,
    )
    .await?;
    if file.kind != "pdf" {
        return Err(AppError::not_found("File revisi bukan PDF."));
    }

    let etag = renderer_etag(&file.sha256, &target);
    let versioned_image = query.v.as_deref().is_some_and(|v| !v.is_empty())
        && !matches!(target, RendererTarget::Pages);
    let cache_control = if versioned_image {
        "private, max-age=3600, no-transform"
    } else {
        "private, no-cache, no-transform"
    };
    let pdf_bytes_header = HeaderName::from_static("x-drawing-pdf-bytes");
    let if_none_match = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok());
    if matches_etag(if_none_match, &etag) {
        let mut res = StatusCode::NOT_MODIFIED.into_response();
        let h = res.headers_mut();
        if let Ok(v) = HeaderValue::from_str(&etag) {
            h.insert(header::ETAG, v);
        }
        h.insert(
            header::CACHE_CONTROL,
            HeaderValue::from_static(cache_control),
        );
        h.insert(
            header::X_CONTENT_TYPE_OPTIONS,
            HeaderValue::from_static("nosniff"),
        );
        if matches!(target, RendererTarget::Pages)
            && let Ok(v) = HeaderValue::from_str(&file.size.to_string())
        {
            h.insert(pdf_bytes_header, v);
        }
        h.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
        return Ok(res);
    }

    let proxied = state
        .drawings_renderer
        .proxy_renderer(&file.as_renderer_ref(), storage, &target)
        .await?;
    let mut res = Response::new(Body::from_stream(proxied.stream));
    *res.status_mut() = StatusCode::OK;
    let h = res.headers_mut();
    h.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(proxied.content_type),
    );
    if let Some(len) = proxied.content_length
        && let Ok(v) = HeaderValue::from_str(&len.to_string())
    {
        h.insert(header::CONTENT_LENGTH, v);
    }
    if let Ok(v) = HeaderValue::from_str(&etag) {
        h.insert(header::ETAG, v);
    }
    h.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(cache_control),
    );
    h.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    if matches!(target, RendererTarget::Pages)
        && let Ok(v) = HeaderValue::from_str(&file.size.to_string())
    {
        h.insert(pdf_bytes_header, v);
    }
    h.insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    Ok(res)
}

/// `GET /drawings/api/revisions/{id}/pages`
pub async fn revision_pages_root(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<RendererPagesQuery>,
) -> Result<Response, AppError> {
    serve_revision_pages_inner(&state, &headers, &id, None, &query).await
}

/// `GET /drawings/api/revisions/{id}/pages/{*rest}`
pub async fn revision_pages_rest(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path((id, rest)): Path<(String, String)>,
    Query(query): Query<RendererPagesQuery>,
) -> Result<Response, AppError> {
    serve_revision_pages_inner(&state, &headers, &id, Some(&rest), &query).await
}

/// `GET /drawings/api/uploads/{id}/stamp-slot`
pub async fn upload_stamp_slot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<StampSlotQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let storage = require_drawings_storage(&state)?;
    let scale = query.scale.as_deref().unwrap_or("md");
    let search = query.mode.as_deref() != Some("default");
    let dactor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role,
    };
    let res = plant_drawings::writes_approval::suggest_stamp_placement_for_file(
        pool,
        storage,
        &state.drawings_renderer,
        &dactor,
        "upload",
        &id,
        scale,
        search,
    )
    .await?;
    Ok(with_direct_headers(res))
}

/// `GET /drawings/api/revisions/{id}/stamp-slot`
pub async fn revision_stamp_slot(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    Query(query): Query<StampSlotQuery>,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let storage = require_drawings_storage(&state)?;
    let scale = query.scale.as_deref().unwrap_or("md");
    let search = query.mode.as_deref() != Some("default");
    let dactor = DrawingActor {
        id: &actor.id,
        name: &actor.name,
        role,
    };
    let res = plant_drawings::writes_approval::suggest_stamp_placement_for_file(
        pool,
        storage,
        &state.drawings_renderer,
        &dactor,
        "revision",
        &id,
        scale,
        search,
    )
    .await?;
    Ok(with_direct_headers(res))
}

/// `GET /drawings/internal/verify/{token}` (protected by `x-plant-service-token`, consumed by SSR page)
pub async fn internal_verify_drawing(
    State(state): State<AppState>,
    Path(token): Path<String>,
) -> Result<Response, AppError> {
    let pool = require_drawings_pool(&state)?;
    let Some(data) = plant_drawings::verify::get_public_verification(pool, &token).await? else {
        return Err(AppError::not_found("Dokumen tidak ditemukan."));
    };
    Ok(with_direct_headers(data))
}

/// `POST /drawings/api/uploads?kind=pdf|image` (streaming binary body, no full-file RAM buffering)
pub async fn upload_staged(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(query): Query<UploadQuery>,
    body: Body,
) -> Result<Response, AppError> {
    verify_origin(&headers, state.config.public_origin.as_deref())?;
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let kind = require_upload(role, query.kind.as_deref().unwrap_or(""))?;
    let declared_type = require_content_type(
        kind,
        headers
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok()),
    )?;
    let name = file_name_from_header(
        headers.get("x-file-name").and_then(|v| v.to_str().ok()),
        kind,
    )?;
    let pool = require_drawings_pool(&state)?;
    let storage = require_drawings_storage(&state)?;

    let max_bytes = match kind {
        UploadKind::Pdf => state.config.drawings_max_pdf_bytes(),
        UploadKind::Image => IMAGE_MAX_BYTES,
    };
    let too_large = || {
        let mb = max_bytes / (1024 * 1024);
        AppError::payload_too_large(format!("File terlalu besar. Batas {mb} MB."))
    };

    if let Some(cl) = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok())
        && cl > max_bytes
    {
        return Err(too_large());
    }

    let temp_guard = TempFileGuard::new(
        std::env::temp_dir().join(format!("plant-upload-{}.bin", Uuid::new_v4())),
    );
    let mut file = tokio::fs::File::create(temp_guard.path())
        .await
        .map_err(|_| {
            AppError::unavailable(
                "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                "STORAGE_UNAVAILABLE",
            )
        })?;

    let mut stream = body.into_data_stream();
    let mut hasher = Sha256::new();
    let mut head = Vec::with_capacity(16);
    let mut raw_size: u64 = 0;

    let stream_res: Result<(), AppError> = async {
        while let Some(chunk_res) = stream.next().await {
            let chunk =
                chunk_res.map_err(|_| AppError::bad_request("Gagal membaca isi unggahan."))?;
            raw_size = raw_size.saturating_add(chunk.len() as u64);
            if raw_size > max_bytes {
                return Err(too_large());
            }
            hasher.update(&chunk);
            if head.len() < 16 {
                let take = (16 - head.len()).min(chunk.len());
                head.extend_from_slice(&chunk[..take]);
            }
            file.write_all(&chunk).await.map_err(|_| {
                AppError::unavailable(
                    "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                    "STORAGE_UNAVAILABLE",
                )
            })?;
        }
        file.flush().await.map_err(|_| {
            AppError::unavailable(
                "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                "STORAGE_UNAVAILABLE",
            )
        })?;
        Ok(())
    }
    .await;
    drop(file);

    stream_res?;
    if raw_size == 0 {
        return Err(AppError::file_invalid("File kosong."));
    }

    let raw_sha256 = hex::encode(hasher.finalize());
    let staged = plant_drawings::files::stage_upload(
        pool,
        storage,
        &state.drawings_renderer,
        StageUploadInput {
            actor_id: &actor.id,
            actor_name: &actor.name,
            kind,
            name,
            declared_type,
            temp_path: temp_guard.path(),
            raw_size,
            raw_sha256,
            head,
            compress_pdf: state.config.drawings_pdf_compression,
        },
    )
    .await?;

    Ok(with_direct_status(StatusCode::CREATED, staged))
}

/// `POST /drawings/api/drawings`
pub async fn create_drawing(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_drawings::create_drawing(
        pool,
        &ctx.drawing_actor(),
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/drawings/legacy`
pub async fn create_legacy_drawing(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let people = fetch_drawings_directory(&state).await?;
    let res = plant_drawings::writes_drawings::create_legacy_drawing(
        pool,
        &ctx.drawing_actor(),
        body,
        idempotency_key_header(&headers),
        &people,
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `PATCH /drawings/api/drawings/{id}`
pub async fn update_drawing(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let storage = require_drawings_storage(&state)?;
    let res = plant_drawings::writes_drawings::update_drawing(
        pool,
        storage,
        &ctx.drawing_actor(),
        &id,
        body,
    )
    .await?;
    Ok(with_direct_headers(res))
}

/// `POST /drawings/api/drawings/{id}/void`
pub async fn void_drawing(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_drawings::void_drawing(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/drawings/{id}/owner`
pub async fn transfer_owner(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let people = fetch_drawings_directory(&state).await?;
    let res = plant_drawings::writes_drawings::transfer_owner(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
        &people,
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/drawings/{id}/revisions`
pub async fn create_revision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_approval::create_revision(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/revisions/{id}/submit`
pub async fn submit_revision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_approval::submit_revision(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/revisions/{id}/check`
pub async fn check_revision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let storage = require_drawings_storage(&state)?;
    let people = fetch_drawings_directory(&state).await?;
    let res = plant_drawings::writes_approval::check_revision(
        pool,
        storage,
        &state.drawings_renderer,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
        &people,
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/revisions/{id}/approve-l1`
pub async fn approve_l1(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let storage = require_drawings_storage(&state)?;
    let res = plant_drawings::writes_approval::decide_approval(
        pool,
        storage,
        &state.drawings_renderer,
        state.config.public_origin.as_deref(),
        state.config.drawings_pdf_compression,
        &ctx.drawing_actor(),
        1,
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/revisions/{id}/approve-l2`
pub async fn approve_l2(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let storage = require_drawings_storage(&state)?;
    let res = plant_drawings::writes_approval::decide_approval(
        pool,
        storage,
        &state.drawings_renderer,
        state.config.public_origin.as_deref(),
        state.config.drawings_pdf_compression,
        &ctx.drawing_actor(),
        2,
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/revisions/{id}/cancel`
pub async fn cancel_revision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_approval::cancel_revision(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `PATCH /drawings/api/revisions/{id}/approval-plan`
pub async fn update_approval_plan(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let people = fetch_drawings_directory(&state).await?;
    let res = plant_drawings::writes_approval::update_approval_plan(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        &people,
    )
    .await?;
    Ok(with_direct_headers(res))
}

/// `POST /drawings/api/requests`
pub async fn create_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_drawings::create_request(
        pool,
        &ctx.drawing_actor(),
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/requests/{id}/review`
pub async fn review_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let people = fetch_drawings_directory(&state).await?;
    let res = plant_drawings::writes_drawings::review_request(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
        &people,
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/requests/{id}/drafter-decision`
pub async fn drafter_decision(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_drawings::drafter_decision(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/requests/{id}/cancel`
pub async fn cancel_request(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_drawings::cancel_request(
        pool,
        &ctx.drawing_actor(),
        &id,
        body,
        idempotency_key_header(&headers),
    )
    .await?;
    Ok(with_replay_outcome(res))
}

/// `POST /drawings/api/notifications/read`
pub async fn mark_notifications_read(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res =
        plant_drawings::writes_drawings::mark_notifications_read(pool, &ctx.drawing_actor(), body)
            .await?;
    Ok(with_direct_headers(res))
}

/// `POST /drawings/api/masters/disciplines`
pub async fn create_discipline(
    State(state): State<AppState>,
    headers: HeaderMap,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res = plant_drawings::writes_drawings::create_discipline(pool, &ctx.drawing_actor(), body)
        .await?;
    Ok(with_direct_status(StatusCode::CREATED, res))
}

/// `PATCH /drawings/api/masters/disciplines/{id}`
pub async fn update_discipline(
    State(state): State<AppState>,
    headers: HeaderMap,
    Path(id): Path<String>,
    raw: Bytes,
) -> Result<Response, AppError> {
    let (ctx, body, pool) = prepare_write_json(&state, &headers, &raw).await?;
    let res =
        plant_drawings::writes_drawings::update_discipline(pool, &ctx.drawing_actor(), &id, body)
            .await?;
    Ok(with_direct_headers(res))
}

/// `GET /drawings/api/revisions/{id}/context` — SSR viewer context (Phase 6D).
pub async fn revision_context(
    State(state): State<AppState>,
    Path(id): Path<String>,
    headers: HeaderMap,
) -> Result<Response, AppError> {
    let actor = fetch_identity(&state, &headers).await?;
    let role = require_drawings_role(&actor)?;
    let pool = require_drawings_pool(&state)?;
    let data = plant_drawings::reads::revision_context(pool, &actor.id, role, &id).await?;
    Ok(with_direct_headers(data))
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use plant_drawings::storage::{DrawingsStorageConfig, make_storage_key};

    #[tokio::test]
    async fn serve_stored_file_returns_206_when_range_and_if_none_match_both_present() {
        let dir = std::env::temp_dir().join(format!("plant-serve-{}", Uuid::new_v4()));
        let storage =
            DrawingsStorage::from_config(&DrawingsStorageConfig::Fs { root: dir.clone() }).unwrap();
        let src = dir.join("doc.pdf");
        tokio::fs::write(&src, b"%PDF-1.4 sample content")
            .await
            .unwrap();
        let id = Uuid::new_v4().to_string();
        let key = make_storage_key(&id, "pdf", Utc::now()).unwrap();
        let sha = "b".repeat(64);
        storage
            .put_file(&key, &src, 23, "application/pdf", &sha)
            .await
            .unwrap();

        // 1. Matching If-None-Match without Range -> 304 Not Modified.
        let mut h304 = HeaderMap::new();
        h304.insert(
            header::IF_NONE_MATCH,
            HeaderValue::from_str(&format!("\"{sha}\"")).unwrap(),
        );
        let r304 = serve_stored_file(
            &h304,
            &storage,
            &key,
            23,
            &sha,
            "application/pdf",
            "inline",
            "doc.pdf",
        )
        .await
        .unwrap();
        assert_eq!(r304.status(), StatusCode::NOT_MODIFIED);

        // 2. Matching If-None-Match WITH Range -> 206 Partial Content (never 304).
        let mut h206 = HeaderMap::new();
        h206.insert(
            header::IF_NONE_MATCH,
            HeaderValue::from_str(&format!("\"{sha}\"")).unwrap(),
        );
        h206.insert(header::RANGE, HeaderValue::from_static("bytes=0-4"));
        let r206 = serve_stored_file(
            &h206,
            &storage,
            &key,
            23,
            &sha,
            "application/pdf",
            "inline",
            "doc.pdf",
        )
        .await
        .unwrap();
        assert_eq!(r206.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            r206.headers().get(header::CONTENT_RANGE).unwrap(),
            "bytes 0-4/23"
        );
        let body = r206.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"%PDF-");

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
