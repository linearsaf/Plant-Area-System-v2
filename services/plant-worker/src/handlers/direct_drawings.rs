// Direct Nginx Strangler public GET handlers for Drawing Control (DB/Meilisearch-backed).
use axum::{
    Json,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, header},
    response::{IntoResponse, Response},
};
use chrono::Utc;
use plant_common::errors::AppError;
use plant_drawings::models::{DirectoryPersonDto, PeopleResponseDto, TaskCountDto, TaskListDto};
use plant_drawings::reads::{DrawingListParams, MeiliQueryCtx, RequestListParams, can_draw};
use serde::Deserialize;

use crate::services::auth::{drawings_role, fetch_identity};
use crate::state::AppState;

const SERVED_BY_HEADER: HeaderName = HeaderName::from_static("x-plant-served-by");
const SERVED_BY_VALUE: HeaderValue = HeaderValue::from_static("plant-worker");

fn with_direct_headers<T: serde::Serialize>(value: T) -> Response {
    let mut res = ([(header::CACHE_CONTROL, "no-store")], Json(value)).into_response();
    res.headers_mut().insert(SERVED_BY_HEADER, SERVED_BY_VALUE);
    res
}

fn require_drawings_pool(state: &AppState) -> Result<&sqlx::PgPool, AppError> {
    state.db.drawings.as_ref().ok_or_else(|| {
        AppError::unavailable(
            "Database Drawing Control worker belum dikonfigurasi.",
            "DRAWINGS_DB_UNAVAILABLE",
        )
    })
}

fn require_drawings_role(actor: &crate::models::auth::Identity) -> Result<&str, AppError> {
    drawings_role(actor)
        .ok_or_else(|| AppError::forbidden("Akses Drawing Control belum diberikan.", "FORBIDDEN"))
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
