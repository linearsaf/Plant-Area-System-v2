use std::collections::{BTreeMap, HashMap, HashSet};

use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use chrono::{
    DateTime, Datelike, Duration as ChronoDuration, FixedOffset, NaiveDate, SecondsFormat,
    TimeZone, Timelike, Utc,
};
use plant_common::errors::AppError;
pub use plant_common::search::MeiliQueryCtx;
use plant_common::search::{
    DrawingsFilterOpts, DrawingsFilterTab, IDX_DRAWING_REQUESTS, IDX_DRAWINGS,
    decode_search_cursor, drawing_requests_visibility_filter, drawings_visibility_filter,
    encode_search_cursor, meili_search_ids,
};
use serde_json::{Value, json};
use sqlx::{PgConnection, PgPool, Postgres, QueryBuilder, Row};

use crate::models::{
    ActionableNotificationsDto, ApprovalActionViewDto, ApprovalStepDto, DirectoryPersonDto,
    DiscoveryDrawingDto, DiscoveryRequestDto, DrawingDetailDto, DrawingListItemDto,
    DrawingOwnersDto, DrawingPageDto, DrawingPermissionsDto, DrawingVoidedDto, DrawingWorkflowDto,
    DrawingsAuditItemDto, DrawingsAuditPageDto, DrawingsDashboardDto, DrawingsDashboardQuarterDto,
    DrawingsDashboardRecentDto, DrawingsDiscoveryDto, DrawingsMastersDto, DrawingsMeDto,
    DrawingsNavItemDto, DrawingsPortalTrendDto, DrawingsTaskOverviewDto, DrawingsTrendSeriesDto,
    HacSuggestionsDto, MasterItemDto, NamedAttachmentDto, NotificationItemDto, NotificationPageDto,
    PersonRefDto, RequestCanDto, RequestDetailDto, RequestDrawingBriefDto, RequestListItemDto,
    RequestPageDto, RevisionSummaryDto, StampPlacementDto, TaskCompletedCountsDto, TaskItemDto,
    TaskWaitingItemDto, TimelineEntryDto, TimelinePageDto, WorkflowAvailabilityDto,
};

const WIB_SECS: i32 = 7 * 3_600;
const PAGE: usize = 50;
const REQUEST_TASK_LIMIT: usize = 200;

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "drawings query failed");
    AppError::internal("Gagal membaca data Drawing Control.")
}

pub(crate) fn wib_offset() -> FixedOffset {
    FixedOffset::east_opt(WIB_SECS).expect("valid UTC+7")
}

pub(crate) fn iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(crate) fn iso_opt(dt: Option<DateTime<Utc>>) -> Option<String> {
    dt.map(iso)
}

pub(crate) fn is_uuid(value: &str) -> bool {
    value.len() == 36
        && value
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f' | b'-'))
}

fn like_escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn wib_day_start_str(value: &str, label: &str) -> Result<DateTime<Utc>, AppError> {
    if value.len() != 10 {
        return Err(AppError::bad_request(format!("{label} harus YYYY-MM-DD.")));
    }
    let date = NaiveDate::parse_from_str(value, "%Y-%m-%d")
        .map_err(|_| AppError::bad_request(format!("{label} tidak valid.")))?;
    let local = date.and_hms_opt(0, 0, 0).expect("valid midnight");
    Ok(wib_offset()
        .from_local_datetime(&local)
        .unwrap()
        .with_timezone(&Utc))
}

fn year_start_wib(year: i32) -> DateTime<Utc> {
    let local = NaiveDate::from_ymd_opt(year, 1, 1)
        .expect("valid year")
        .and_hms_opt(0, 0, 0)
        .expect("valid midnight");
    wib_offset()
        .from_local_datetime(&local)
        .unwrap()
        .with_timezone(&Utc)
}

fn format_int_id(n: usize) -> String {
    let s = n.to_string();
    let mut out = String::with_capacity(s.len() + s.len() / 3);
    let len = s.len();
    for (idx, ch) in s.chars().enumerate() {
        if idx > 0 && (len - idx).is_multiple_of(3) {
            out.push('.');
        }
        out.push(ch);
    }
    out
}

fn format_wib_medium_short(dt: DateTime<Utc>) -> String {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "Mei", "Jun", "Jul", "Agu", "Sep", "Okt", "Nov", "Des",
    ];
    let local = dt.with_timezone(&wib_offset());
    let mon = MONTHS[(local.month() - 1) as usize];
    format!(
        "{} {mon} {}, {:02}.{:02}",
        local.day(),
        local.year(),
        local.hour(),
        local.minute()
    )
}

fn encode_cursor(at: Option<DateTime<Utc>>, id: &str) -> String {
    let prefix = at.map(iso).unwrap_or_default();
    URL_SAFE_NO_PAD.encode(format!("{prefix}|{id}").as_bytes())
}

fn decode_cursor(value: Option<&str>) -> Result<Option<(DateTime<Utc>, String)>, AppError> {
    let Some(raw) = value.filter(|v| !v.is_empty()) else {
        return Ok(None);
    };
    let bytes = URL_SAFE_NO_PAD
        .decode(raw)
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let text =
        String::from_utf8(bytes).map_err(|_| AppError::bad_request("Cursor tidak valid."))?;
    let (at_raw, id) = text
        .split_once('|')
        .ok_or_else(|| AppError::bad_request("Cursor tidak valid."))?;
    if !is_uuid(id) {
        return Err(AppError::bad_request("Cursor tidak valid."));
    }
    let at = DateTime::parse_from_rfc3339(at_raw)
        .map_err(|_| AppError::bad_request("Cursor tidak valid."))?
        .with_timezone(&Utc);
    Ok(Some((at, id.to_string())))
}

#[derive(Debug, PartialEq, Eq)]
enum FallbackCursor {
    Keyset(Option<(DateTime<Utc>, String)>),
    SearchOffset(usize),
}

fn decode_fallback_cursor(raw: Option<&str>, q: &str) -> Result<FallbackCursor, AppError> {
    if !q.is_empty()
        && let Some(offset) = decode_search_cursor(raw)
    {
        return Ok(FallbackCursor::SearchOffset(offset));
    }
    Ok(FallbackCursor::Keyset(decode_cursor(raw)?))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PermValue {
    False,
    True,
    Own,
    OwnUnsubmitted,
    Assigned,
}

pub fn drawings_permission(role: &str, action: &str) -> PermValue {
    use PermValue::*;
    match action {
        "final.read" | "read" => {
            if matches!(
                role,
                "viewer" | "drafter" | "leader" | "approver" | "head" | "admin"
            ) {
                True
            } else {
                False
            }
        }
        "wip.read" => match role {
            "drafter" => Own,
            "leader" | "approver" | "head" | "admin" => True,
            _ => False,
        },
        "request.create" => match role {
            "viewer" | "approver" | "head" | "admin" => True,
            _ => False,
        },
        "request.review" => match role {
            "leader" | "admin" => True,
            _ => False,
        },
        "request.drafter_decision" => match role {
            "drafter" => Assigned,
            _ => False,
        },
        "drawing.create" => match role {
            "drafter" | "admin" => True,
            _ => False,
        },
        "drawing.edit_submit" | "revision.create" | "revision.cancel" => match role {
            "drafter" => Own,
            "admin" => True,
            _ => False,
        },
        "revision.check"
        | "revision.reassign_approver"
        | "drawing.legacy_upload"
        | "drawing.transfer_owner" => match role {
            "leader" | "admin" => True,
            _ => False,
        },
        "revision.approve_l1" => match role {
            "approver" | "admin" => Assigned,
            _ => False,
        },
        "revision.approve_l2" => match role {
            "head" | "admin" => Assigned,
            _ => False,
        },
        "drawing.void" => match role {
            "drafter" => OwnUnsubmitted,
            "admin" => True,
            _ => False,
        },
        "admin.manage" => match role {
            "admin" => True,
            _ => False,
        },
        "tasks" => match role {
            "drafter" | "leader" | "approver" | "head" | "admin" => True,
            _ => False,
        },
        _ => False,
    }
}

pub fn can_draw(role: &str, action: &str) -> bool {
    drawings_permission(role, action) != PermValue::False
}

pub fn drawings_navigation(role: &str) -> Vec<DrawingsNavItemDto> {
    const ITEMS: &[(&str, &str, &str, &str)] = &[
        ("library", "Drawing Library", "/library", "final.read"),
        ("tasks", "Tugas saya", "/tasks", "tasks"),
        ("requests", "Drawing Request", "/requests", "final.read"),
        ("new", "Buat drawing", "/new", "drawing.create"),
        (
            "legacy",
            "Unggah Legacy",
            "/legacy",
            "drawing.legacy_upload",
        ),
        ("manage", "Pengelolaan", "/manage", "admin.manage"),
        ("audit", "Audit", "/audit", "admin.manage"),
    ];
    ITEMS
        .iter()
        .filter(|(_, _, _, action)| can_draw(role, action))
        .map(|(key, label, path, _)| DrawingsNavItemDto {
            key: (*key).to_string(),
            label: (*label).to_string(),
            href: format!("/drawings{path}"),
        })
        .collect()
}

pub fn me_payload(actor_id: &str, actor_name: &str, role: &str) -> DrawingsMeDto {
    DrawingsMeDto {
        id: actor_id.to_string(),
        name: actor_name.to_string(),
        role: role.to_string(),
        navigation: drawings_navigation(role),
    }
}

pub(crate) fn can_see_wip(actor_id: &str, role: &str, owner_id: &str) -> bool {
    match drawings_permission(role, "wip.read") {
        PermValue::True => true,
        PermValue::Own => owner_id == actor_id,
        _ => false,
    }
}

pub(crate) fn can_see_drawing(
    actor_id: &str,
    role: &str,
    owner_id: &str,
    voided: bool,
    released: bool,
) -> bool {
    if !can_draw(role, "read") {
        return false;
    }
    if voided {
        return role == "admin";
    }
    released || can_see_wip(actor_id, role, owner_id)
}

pub(crate) fn can_see_revision(
    actor_id: &str,
    role: &str,
    owner_id: &str,
    voided: bool,
    released_revision_id: Option<&str>,
    revision_id: &str,
) -> bool {
    if !can_see_drawing(
        actor_id,
        role,
        owner_id,
        voided,
        released_revision_id.is_some(),
    ) {
        return false;
    }
    can_see_wip(actor_id, role, owner_id) || released_revision_id == Some(revision_id)
}

pub(crate) fn can_see_request(
    actor_id: &str,
    role: &str,
    requester_id: &str,
    drafter_id: Option<&str>,
) -> bool {
    if !can_draw(role, "read") {
        return false;
    }
    if matches!(role, "leader" | "admin") {
        return true;
    }
    requester_id == actor_id || (role == "drafter" && drafter_id == Some(actor_id))
}

/// Confirm visibility against the current database state for hits from an asynchronous index.
pub async fn global_search_visible_ids(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    drawing_ids: &[&str],
    request_ids: &[&str],
) -> Result<(HashSet<String>, HashSet<String>), AppError> {
    let rows: Vec<(bool, String, String, Option<String>)> = sqlx::query_as(
        "SELECT false, id, owner_id, released_revision_id
         FROM drawings WHERE id = ANY($1) AND voided_at IS NULL
         UNION ALL
         SELECT true, id, requester_id, drafter_id
         FROM drawing_requests WHERE id = ANY($2)",
    )
    .bind(drawing_ids)
    .bind(request_ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let mut drawings = HashSet::new();
    let mut requests = HashSet::new();
    for (is_request, id, owner_id, related_id) in rows {
        if is_request {
            if can_see_request(actor_id, role, &owner_id, related_id.as_deref()) {
                requests.insert(id);
            }
        } else if can_see_drawing(actor_id, role, &owner_id, false, related_id.is_some()) {
            drawings.insert(id);
        }
    }
    Ok((drawings, requests))
}

pub(crate) fn is_editable_status(status: &str) -> bool {
    matches!(
        status,
        "draft" | "check_rejected" | "approval_1_rejected" | "approval_2_rejected"
    )
}

fn compute_drawing_permissions(
    actor_id: &str,
    role: &str,
    owner_id: &str,
    voided: bool,
    released: bool,
    ever_submitted: bool,
    current_status: Option<&str>,
) -> DrawingPermissionsDto {
    let own = owner_id == actor_id;
    let editable = !voided && current_status.is_some_and(is_editable_status);
    let edit = editable
        && match drawings_permission(role, "drawing.edit_submit") {
            PermValue::True => true,
            PermValue::Own => own,
            _ => false,
        };
    let void = !voided
        && match drawings_permission(role, "drawing.void") {
            PermValue::True => true,
            PermValue::OwnUnsubmitted => own && !ever_submitted && !released,
            _ => false,
        };
    let see_wip = can_see_wip(actor_id, role, owner_id);
    DrawingPermissionsDto {
        edit,
        correct: !voided && released && role == "admin",
        void,
        transfer_owner: !voided && can_draw(role, "drawing.transfer_owner"),
        see_wip,
        timeline: see_wip,
    }
}

fn request_scopes(role: &str) -> Vec<&'static str> {
    let mut scopes = Vec::new();
    if can_draw(role, "request.create") {
        scopes.push("mine");
    }
    if role == "drafter" {
        scopes.push("assigned");
    }
    if matches!(role, "leader" | "admin") {
        scopes.push("all");
    }
    scopes
}

fn revision_status_label(status: &str) -> &'static str {
    match status {
        "draft" => "Draft",
        "waiting_check" => "Menunggu Draft Review",
        "check_rejected" => "Draft Review ditolak",
        "waiting_approval_1" => "Menunggu Technical Check",
        "approval_1_rejected" => "Technical Check ditolak",
        "waiting_approval_2" => "Menunggu Approval",
        "approval_2_rejected" => "Approval ditolak",
        "completed" => "Released",
        "obsolete" => "Obsolete",
        "cancelled" => "Dibatalkan",
        _ => "Draft",
    }
}

fn revision_status_tone(status: &str) -> &'static str {
    if status == "completed" {
        "final"
    } else if status.ends_with("_rejected") {
        "attention"
    } else if status.starts_with("waiting_") {
        "waiting"
    } else if matches!(status, "obsolete" | "cancelled") {
        "muted"
    } else {
        "neutral"
    }
}

fn request_status_label(status: &str) -> &'static str {
    match status {
        "pending_review" => "Menunggu review",
        "review_rejected" => "Ditolak Drafting SPV",
        "waiting_drafter_acceptance" => "Menunggu Drafter",
        "drafter_rejected" => "Ditolak Drafter",
        "in_progress" => "Sedang dikerjakan",
        "closed" => "Selesai",
        _ => "Menunggu review",
    }
}

fn request_status_tone(status: &str) -> &'static str {
    match status {
        "review_rejected" | "drafter_rejected" => "attention",
        "pending_review" | "waiting_drafter_acceptance" => "waiting",
        "closed" => "final",
        _ => "neutral",
    }
}

fn is_approver_role(level: i32, role: &str) -> bool {
    match level {
        1 => matches!(role, "approver" | "admin"),
        2 => matches!(role, "head" | "admin"),
        _ => false,
    }
}

fn is_inactive_assignee(
    people: Option<&[DirectoryPersonDto]>,
    assignee_id: &str,
    level: i32,
) -> bool {
    let Some(list) = people else {
        return false;
    };
    !list
        .iter()
        .any(|p| p.id == assignee_id && is_approver_role(level, &p.role))
}

fn maker_ids(
    owner_id: &str,
    created_by_id: &str,
    submitted_by_id: Option<&str>,
) -> HashSet<String> {
    let mut set = HashSet::new();
    set.insert(owner_id.to_string());
    set.insert(created_by_id.to_string());
    if let Some(sub) = submitted_by_id
        && !sub.is_empty()
    {
        set.insert(sub.to_string());
    }
    set
}

fn valid_revision_status(s: &str) -> bool {
    matches!(
        s,
        "draft"
            | "waiting_check"
            | "check_rejected"
            | "waiting_approval_1"
            | "approval_1_rejected"
            | "waiting_approval_2"
            | "approval_2_rejected"
            | "completed"
            | "obsolete"
            | "cancelled"
    )
}

fn valid_request_status(s: &str) -> bool {
    matches!(
        s,
        "pending_review"
            | "review_rejected"
            | "waiting_drafter_acceptance"
            | "drafter_rejected"
            | "in_progress"
            | "closed"
    )
}

async fn other_hacs_of(
    pool: &PgPool,
    ids: &[String],
) -> Result<HashMap<String, Vec<String>>, AppError> {
    let mut map: HashMap<String, Vec<String>> = HashMap::new();
    if ids.is_empty() {
        return Ok(map);
    }
    let rows = sqlx::query(
        r#"
        SELECT drawing_id, hac
        FROM drawing_hacs
        WHERE drawing_id = ANY($1)
        ORDER BY drawing_id ASC, position ASC
        "#,
    )
    .bind(ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    for r in rows {
        let did: String = r.try_get("drawing_id").map_err(db_err)?;
        let hac: String = r.try_get("hac").map_err(db_err)?;
        map.entry(did).or_default().push(hac);
    }
    Ok(map)
}

pub async fn list_masters(pool: &PgPool) -> Result<DrawingsMastersDto, AppError> {
    let rows = sqlx::query(
        r#"
        SELECT id, name, active, sort_order, version
        FROM disciplines
        ORDER BY sort_order ASC, name ASC
        "#,
    )
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let disciplines = rows
        .into_iter()
        .map(|r| {
            Ok(MasterItemDto {
                id: r.try_get("id")?,
                name: r.try_get("name")?,
                active: r.try_get("active")?,
                sort_order: r.try_get("sort_order")?,
                version: r.try_get("version")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;
    Ok(DrawingsMastersDto { disciplines })
}

pub async fn library_owners(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
) -> Result<DrawingOwnersDto, AppError> {
    let mut qb = QueryBuilder::<Postgres>::new("SELECT DISTINCT owner_name FROM drawings");
    if role != "admin" {
        let wip = drawings_permission(role, "wip.read");
        qb.push(" WHERE (");
        qb.push("(released_revision_id IS NOT NULL AND voided_at IS NULL)");
        if wip == PermValue::True {
            qb.push(" OR voided_at IS NULL");
        } else if wip == PermValue::Own {
            qb.push(" OR (voided_at IS NULL AND owner_id = ");
            qb.push_bind(actor_id);
            qb.push(")");
        }
        qb.push(")");
    }
    qb.push(" ORDER BY owner_name ASC");
    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let names = rows
        .into_iter()
        .map(|r| r.try_get("owner_name"))
        .collect::<Result<Vec<String>, _>>()
        .map_err(db_err)?;
    Ok(DrawingOwnersDto { names })
}

pub async fn hac_suggestions(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    q: &str,
) -> Result<HacSuggestionsDto, AppError> {
    let upper = q.trim().to_uppercase();
    let stripped = upper.strip_prefix("TQ.").unwrap_or(&upper);
    let prefix: String = stripped.chars().take(40).collect();
    let see_all = drawings_permission(role, "wip.read") == PermValue::True;

    let mut qb1 =
        QueryBuilder::<Postgres>::new("SELECT DISTINCT hac FROM drawings WHERE voided_at IS NULL");
    if !prefix.is_empty() {
        qb1.push(" AND plant_fold(hac) COLLATE \"C\" LIKE plant_fold(");
        qb1.push_bind(format!("{}%", like_escape(&prefix)));
        qb1.push(")");
    }
    if !see_all {
        qb1.push(" AND (released_revision_id IS NOT NULL OR owner_id = ");
        qb1.push_bind(actor_id);
        qb1.push(")");
    }
    qb1.push(" ORDER BY hac ASC LIMIT 10");

    let mut qb2 = QueryBuilder::<Postgres>::new(
        "SELECT DISTINCT dh.hac FROM drawing_hacs dh INNER JOIN drawings d ON d.id = dh.drawing_id WHERE d.voided_at IS NULL",
    );
    if !prefix.is_empty() {
        qb2.push(" AND dh.hac_search LIKE plant_fold(");
        qb2.push_bind(format!("{}%", like_escape(&prefix)));
        qb2.push(")");
    }
    if !see_all {
        qb2.push(" AND (d.released_revision_id IS NOT NULL OR d.owner_id = ");
        qb2.push_bind(actor_id);
        qb2.push(")");
    }
    qb2.push(" ORDER BY dh.hac ASC LIMIT 10");

    let (r1, r2) = tokio::try_join!(
        async { qb1.build().fetch_all(pool).await.map_err(db_err) },
        async { qb2.build().fetch_all(pool).await.map_err(db_err) }
    )?;

    let mut set = HashSet::new();
    for r in r1.into_iter().chain(r2) {
        let h: String = r.try_get("hac").map_err(db_err)?;
        set.insert(h);
    }
    let mut items: Vec<String> = set.into_iter().collect();
    items.sort();
    items.truncate(10);
    Ok(HacSuggestionsDto { items })
}

pub async fn notification_page(
    pool: &PgPool,
    actor_id: &str,
    filter: Option<&str>,
    cursor_raw: Option<&str>,
    limit_raw: Option<i64>,
    default_limit: usize,
    include_unread: bool,
) -> Result<NotificationPageDto, AppError> {
    let filter_str = filter.filter(|s| !s.is_empty()).unwrap_or("all");
    if filter_str != "all" && filter_str != "unread" {
        return Err(AppError::bad_request("Filter tidak dikenal."));
    }
    let cursor = decode_cursor(cursor_raw)?;
    let limit = limit_raw
        .filter(|&v| v > 0)
        .map(|v| (v as usize).clamp(1, 50))
        .unwrap_or(default_limit);

    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT id, kind, title, body, href, read_at, created_at FROM drawing_notifications WHERE recipient_id = ",
    );
    qb.push_bind(actor_id);
    if filter_str == "unread" {
        qb.push(" AND read_at IS NULL");
    }
    if let Some((cat, ref cid)) = cursor {
        qb.push(" AND (created_at, id) < (");
        qb.push_bind(cat);
        qb.push(", ");
        qb.push_bind(cid.clone());
        qb.push(")");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind((limit + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > limit;
    let slice = &rows[..rows.len().min(limit)];

    let mut items = Vec::with_capacity(slice.len());
    let mut next_cursor = None;
    for (idx, r) in slice.iter().enumerate() {
        let id: String = r.try_get("id").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        let read_at: Option<DateTime<Utc>> = r.try_get("read_at").map_err(db_err)?;
        if idx + 1 == limit && has_more {
            next_cursor = Some(encode_cursor(Some(created_at), &id));
        }
        items.push(NotificationItemDto {
            id,
            kind: r.try_get("kind").map_err(db_err)?,
            title: r.try_get("title").map_err(db_err)?,
            body: r.try_get("body").map_err(db_err)?,
            href: r.try_get("href").map_err(db_err)?,
            read: read_at.is_some(),
            created_at: iso(created_at),
        });
    }

    let unread = if include_unread {
        let count: i64 = sqlx::query_scalar(
            "SELECT COUNT(*)::bigint FROM drawing_notifications WHERE recipient_id = $1 AND read_at IS NULL",
        )
        .bind(actor_id)
        .fetch_one(pool)
        .await
        .map_err(db_err)?;
        Some(count.max(0) as usize)
    } else {
        None
    };

    Ok(NotificationPageDto {
        items,
        next_cursor,
        unread,
    })
}

pub struct DrawingListParams<'a> {
    pub tab: Option<&'a str>,
    pub q: Option<&'a str>,
    pub status: Option<&'a str>,
    pub discipline_id: Option<&'a str>,
    pub owner_id: Option<&'a str>,
    pub drawn_by: Option<&'a str>,
    pub revision: Option<&'a str>,
    pub from: Option<&'a str>,
    pub to: Option<&'a str>,
    pub cursor: Option<&'a str>,
}

struct ParsedDrawingFilters {
    q: String,
    status: Option<String>,
    discipline_id: Option<String>,
    owner_id: Option<String>,
    drawn_by: Option<String>,
    revision: Option<String>,
    from_dt: Option<DateTime<Utc>>,
    to_dt: Option<DateTime<Utc>>,
}

fn parse_drawing_filters(params: &DrawingListParams<'_>) -> Result<ParsedDrawingFilters, AppError> {
    let q: String = params.q.unwrap_or("").trim().chars().take(100).collect();
    let status = match params.status.filter(|s| !s.is_empty()) {
        Some(st) => {
            if !valid_revision_status(st) {
                return Err(AppError::bad_request("Status tidak dikenal."));
            }
            Some(st.to_string())
        }
        None => None,
    };
    let discipline_id = match params.discipline_id.filter(|s| !s.is_empty()) {
        Some(v) => {
            if !is_uuid(v) {
                return Err(AppError::bad_request("Filter disciplineId tidak valid."));
            }
            Some(v.to_string())
        }
        None => None,
    };
    let owner_id = match params.owner_id.filter(|s| !s.is_empty()) {
        Some(v) => {
            if !is_uuid(v) {
                return Err(AppError::bad_request("Filter ownerId tidak valid."));
            }
            Some(v.to_string())
        }
        None => None,
    };
    let drawn_by = params
        .drawn_by
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(100).collect());
    let revision = params
        .revision
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(20).collect());
    let from_dt = match params.from.filter(|s| !s.is_empty()) {
        Some(f) => Some(wib_day_start_str(f, "Tanggal awal")?),
        None => None,
    };
    let to_dt = match params.to.filter(|s| !s.is_empty()) {
        Some(t) => Some(wib_day_start_str(t, "Tanggal akhir")? + ChronoDuration::days(1)),
        None => None,
    };
    Ok(ParsedDrawingFilters {
        q,
        status,
        discipline_id,
        owner_id,
        drawn_by,
        revision,
        from_dt,
        to_dt,
    })
}

fn push_library_where(
    qb: &mut QueryBuilder<'_, Postgres>,
    actor_id: &str,
    role: &str,
    tab: &str,
    f: &ParsedDrawingFilters,
    include_query: bool,
) {
    qb.push(" WHERE 1=1");
    match tab {
        "released" => {
            qb.push(" AND d.released_revision_id IS NOT NULL AND d.voided_at IS NULL AND d.released_at IS NOT NULL");
        }
        "wip" => {
            qb.push(" AND d.voided_at IS NULL AND (d.released_revision_id IS NULL OR d.current_revision_id <> d.released_revision_id)");
            if drawings_permission(role, "wip.read") == PermValue::Own {
                qb.push(" AND d.owner_id = ");
                qb.push_bind(actor_id.to_string());
            }
        }
        "void" => {
            qb.push(" AND d.voided_at IS NOT NULL");
        }
        _ => {}
    }
    if include_query && !f.q.is_empty() {
        let pattern = format!("%{}%", like_escape(&f.q));
        qb.push(" AND (d.search_text LIKE plant_fold(");
        qb.push_bind(pattern.clone());
        qb.push(") OR EXISTS (SELECT 1 FROM drawing_hacs dh WHERE dh.drawing_id = d.id AND dh.hac_search LIKE plant_fold(");
        qb.push_bind(pattern);
        qb.push(")))");
    }
    if let Some(ref st) = f.status {
        qb.push(" AND r.status = ");
        qb.push_bind(st.clone());
    }
    if let Some(ref did) = f.discipline_id {
        qb.push(" AND d.discipline_id = ");
        qb.push_bind(did.clone());
    }
    if let Some(ref oid) = f.owner_id {
        qb.push(" AND d.owner_id = ");
        qb.push_bind(oid.clone());
    }
    if let Some(ref db_name) = f.drawn_by {
        qb.push(" AND d.owner_name = ");
        qb.push_bind(db_name.clone());
    }
    if let Some(ref rev) = f.revision {
        qb.push(" AND r.revision_no = ");
        qb.push_bind(rev.clone());
    }
    let sort_col = if tab == "released" {
        "d.released_at"
    } else {
        "d.updated_at"
    };
    if let Some(from) = f.from_dt {
        qb.push(" AND ");
        qb.push(sort_col);
        qb.push(" >= ");
        qb.push_bind(from);
    }
    if let Some(to) = f.to_dt {
        qb.push(" AND ");
        qb.push(sort_col);
        qb.push(" < ");
        qb.push_bind(to);
    }
}

async fn count_library_tab(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    tab: &str,
    f: &ParsedDrawingFilters,
) -> Result<usize, AppError> {
    let join_col = if tab == "released" {
        "d.released_revision_id"
    } else {
        "d.current_revision_id"
    };
    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT COUNT(*)::bigint AS n FROM drawings d INNER JOIN drawing_revisions r ON r.id = ",
    );
    qb.push(join_col);
    push_library_where(&mut qb, actor_id, role, tab, f, true);
    let row = qb.build().fetch_one(pool).await.map_err(db_err)?;
    Ok(row.try_get::<i64, _>("n").map_err(db_err)?.max(0) as usize)
}

fn visible_library_tabs(role: &str) -> Vec<&'static str> {
    let mut tabs = vec!["released"];
    if drawings_permission(role, "wip.read") != PermValue::False {
        tabs.push("wip");
    }
    if role == "admin" {
        tabs.push("void");
    }
    tabs
}

fn tab_to_meili(tab: &str) -> DrawingsFilterTab {
    match tab {
        "wip" => DrawingsFilterTab::Wip,
        "void" => DrawingsFilterTab::Void,
        _ => DrawingsFilterTab::Released,
    }
}

async fn map_drawing_list_rows(
    pool: &PgPool,
    rows: &[sqlx::postgres::PgRow],
) -> Result<Vec<DrawingListItemDto>, AppError> {
    let ids: Vec<String> = rows
        .iter()
        .map(|r| r.try_get("id"))
        .collect::<Result<_, _>>()
        .map_err(db_err)?;
    let others = other_hacs_of(pool, &ids).await?;
    let mut items = Vec::with_capacity(rows.len());
    for r in rows {
        let id: String = r.try_get("id").map_err(db_err)?;
        let released_rev: Option<String> = r.try_get("released_revision_id").map_err(db_err)?;
        let current_rev: Option<String> = r.try_get("current_revision_id").map_err(db_err)?;
        let voided_at: Option<DateTime<Utc>> = r.try_get("voided_at").map_err(db_err)?;
        let released_at: Option<DateTime<Utc>> = r.try_get("released_at").map_err(db_err)?;
        let updated_at: DateTime<Utc> = r.try_get("updated_at").map_err(db_err)?;
        items.push(DrawingListItemDto {
            other_hacs: others.get(&id).cloned().unwrap_or_default(),
            id,
            number: r.try_get("number").map_err(db_err)?,
            title: r.try_get("title").map_err(db_err)?,
            hac: r.try_get("hac").map_err(db_err)?,
            discipline: r.try_get("discipline").map_err(db_err)?,
            owner: PersonRefDto {
                id: r.try_get("owner_id").map_err(db_err)?,
                name: r.try_get("owner_name").map_err(db_err)?,
            },
            source: r.try_get("source").map_err(db_err)?,
            revision_id: r.try_get("revision_id").map_err(db_err)?,
            revision_no: r.try_get("revision_no").map_err(db_err)?,
            status: r.try_get("status").map_err(db_err)?,
            revising: released_rev.is_some() && current_rev != released_rev,
            voided: voided_at.is_some(),
            released_at: iso_opt(released_at),
            updated_at: iso(updated_at),
        });
    }
    Ok(items)
}

pub async fn list_drawings(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    actor_id: &str,
    role: &str,
    params: DrawingListParams<'_>,
) -> Result<DrawingPageDto, AppError> {
    let tab = params.tab.filter(|s| !s.is_empty()).unwrap_or("released");
    if !matches!(tab, "released" | "wip" | "void") {
        return Err(AppError::bad_request("Tab tidak dikenal."));
    }
    if tab == "wip" && drawings_permission(role, "wip.read") == PermValue::False {
        return Err(AppError::forbidden(
            "Anda tidak dapat melihat drawing dalam proses.",
            "FORBIDDEN",
        ));
    }
    if tab == "void" && role != "admin" {
        return Err(AppError::forbidden(
            "Hanya Admin yang dapat melihat drawing dibatalkan.",
            "FORBIDDEN",
        ));
    }
    let f = parse_drawing_filters(&params)?;
    let join_col = if tab == "released" {
        "d.released_revision_id"
    } else {
        "d.current_revision_id"
    };

    if !f.q.is_empty() {
        let meili_ids_for_tab = |target_tab: &str| {
            let filter_res = drawings_visibility_filter(
                actor_id,
                role,
                &DrawingsFilterOpts {
                    tab: Some(tab_to_meili(target_tab)),
                    discipline_id: f.discipline_id.as_deref(),
                    owner_id: f.owner_id.as_deref(),
                    owner_name: f.drawn_by.as_deref(),
                    work_status: if target_tab == "wip" {
                        f.status.as_deref()
                    } else {
                        None
                    },
                    revision_no: f.revision.as_deref(),
                    from_ms: f.from_dt.map(|d| d.timestamp_millis()),
                    to_ms: f.to_dt.map(|d| d.timestamp_millis()),
                },
            );
            let q_owned = f.q.clone();
            async move {
                let filter = filter_res?;
                meili_search_ids(
                    pool,
                    meili,
                    "drawing",
                    IDX_DRAWINGS,
                    &q_owned,
                    Some(filter),
                    500,
                )
                .await
            }
        };

        if let Some(meili_ids) = meili_ids_for_tab(tab).await? {
            let search_offset = decode_search_cursor(params.cursor);
            let offset = search_offset.unwrap_or(0);
            let candidate_ids: Vec<String> = meili_ids
                .iter()
                .skip(offset)
                .take(PAGE + 20)
                .cloned()
                .collect();

            let rows = if candidate_ids.is_empty() {
                Vec::new()
            } else {
                let mut qb = QueryBuilder::<Postgres>::new(
                    r#"SELECT d.id, d.number, d.title, d.hac, disc.name AS discipline,
                              d.owner_id, d.owner_name, d.source, d.released_revision_id,
                              d.current_revision_id, d.voided_at, d.released_at, d.updated_at,
                              r.id AS revision_id, r.revision_no, r.status
                       FROM drawings d
                       LEFT JOIN disciplines disc ON disc.id = d.discipline_id
                       INNER JOIN drawing_revisions r ON r.id = "#,
                );
                qb.push(join_col);
                push_library_where(&mut qb, actor_id, role, tab, &f, false);
                qb.push(" AND d.id = ANY(");
                qb.push_bind(candidate_ids.clone());
                qb.push(")");
                qb.build().fetch_all(pool).await.map_err(db_err)?
            };

            let rank: HashMap<&str, usize> = candidate_ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            let mut indexed_rows: Vec<(usize, sqlx::postgres::PgRow)> = rows
                .into_iter()
                .map(|r| {
                    let id = r.try_get::<String, _>("id").unwrap_or_default();
                    let pos = rank.get(id.as_str()).copied().unwrap_or(9999);
                    (pos, r)
                })
                .collect();
            indexed_rows.sort_by_key(|(pos, _)| *pos);
            let page_rows: Vec<sqlx::postgres::PgRow> = indexed_rows
                .into_iter()
                .take(PAGE)
                .map(|(_, r)| r)
                .collect();

            let counts = if search_offset.is_none() {
                let mut map = BTreeMap::new();
                for t in visible_library_tabs(role) {
                    if t == tab {
                        map.insert(t.to_string(), meili_ids.len());
                    } else if let Some(other_ids) = meili_ids_for_tab(t).await? {
                        map.insert(t.to_string(), other_ids.len());
                    } else {
                        map.insert(
                            t.to_string(),
                            count_library_tab(pool, actor_id, role, t, &f).await?,
                        );
                    }
                }
                Some(map)
            } else {
                None
            };

            let items = map_drawing_list_rows(pool, &page_rows).await?;
            return Ok(DrawingPageDto {
                items,
                next_cursor: if meili_ids.len() > offset + PAGE {
                    Some(encode_search_cursor(offset + PAGE))
                } else {
                    None
                },
                counts,
            });
        }
    }

    let cursor = decode_fallback_cursor(params.cursor, &f.q)?;
    let sort_col = if tab == "released" {
        "d.released_at"
    } else {
        "d.updated_at"
    };
    let mut qb = QueryBuilder::<Postgres>::new(
        r#"SELECT d.id, d.number, d.title, d.hac, disc.name AS discipline,
                  d.owner_id, d.owner_name, d.source, d.released_revision_id,
                  d.current_revision_id, d.voided_at, d.released_at, d.updated_at,
                  r.id AS revision_id, r.revision_no, r.status
           FROM drawings d
           LEFT JOIN disciplines disc ON disc.id = d.discipline_id
           INNER JOIN drawing_revisions r ON r.id = "#,
    );
    qb.push(join_col);
    push_library_where(&mut qb, actor_id, role, tab, &f, true);
    if let FallbackCursor::Keyset(Some((cat, ref cid))) = cursor {
        qb.push(" AND (");
        qb.push(sort_col);
        qb.push(", d.id) < (");
        qb.push_bind(cat);
        qb.push(", ");
        qb.push_bind(cid.clone());
        qb.push(")");
    }
    qb.push(" ORDER BY ");
    qb.push(sort_col);
    qb.push(" DESC, d.id DESC LIMIT ");
    qb.push_bind((PAGE + 1) as i64);
    if let FallbackCursor::SearchOffset(offset) = cursor {
        qb.push(" OFFSET ");
        qb.push_bind(offset as i64);
    }

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > PAGE;
    let slice = &rows[..rows.len().min(PAGE)];

    let counts = if matches!(cursor, FallbackCursor::Keyset(None)) {
        let mut map = BTreeMap::new();
        for t in visible_library_tabs(role) {
            map.insert(
                t.to_string(),
                count_library_tab(pool, actor_id, role, t, &f).await?,
            );
        }
        Some(map)
    } else {
        None
    };

    let items = map_drawing_list_rows(pool, slice).await?;
    let next_cursor = if has_more {
        match cursor {
            FallbackCursor::SearchOffset(offset) => Some(encode_search_cursor(offset + PAGE)),
            FallbackCursor::Keyset(_) => slice.last().and_then(|r| {
                let id = r.try_get::<String, _>("id").ok()?;
                let ts = if tab == "released" {
                    r.try_get::<Option<DateTime<Utc>>, _>("released_at")
                        .ok()
                        .flatten()
                } else {
                    r.try_get::<DateTime<Utc>, _>("updated_at").ok()
                };
                Some(encode_cursor(ts, &id))
            }),
        }
    } else {
        None
    };

    Ok(DrawingPageDto {
        items,
        next_cursor,
        counts,
    })
}

#[derive(Clone, Debug)]
struct RevisionRow {
    id: String,
    revision_no: String,
    status: String,
    cycle: i32,
    working_file_id: Option<String>,
    issued_file_id: Option<String>,
    verify_token: Option<String>,
    stamp_x: Option<f64>,
    stamp_y: Option<f64>,
    stamp_scale: Option<String>,
    change_note: String,
    created_by_id: String,
    created_by_name: String,
    submitted_by_id: Option<String>,
    submitted_at: Option<DateTime<Utc>>,
    completed_at: Option<DateTime<Utc>>,
    obsolete_at: Option<DateTime<Utc>>,
    cancelled_at: Option<DateTime<Utc>>,
    cancel_reason: Option<String>,
    created_at: DateTime<Utc>,
}

impl RevisionRow {
    fn from_row(r: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: r.try_get("id")?,
            revision_no: r.try_get("revision_no")?,
            status: r.try_get("status")?,
            cycle: r.try_get("cycle")?,
            working_file_id: r.try_get("working_file_id")?,
            issued_file_id: r.try_get("issued_file_id")?,
            verify_token: r.try_get("verify_token")?,
            stamp_x: r.try_get("stamp_x")?,
            stamp_y: r.try_get("stamp_y")?,
            stamp_scale: r.try_get("stamp_scale")?,
            change_note: r.try_get("change_note")?,
            created_by_id: r.try_get("created_by_id")?,
            created_by_name: r.try_get("created_by_name")?,
            submitted_by_id: r.try_get("submitted_by_id")?,
            submitted_at: r.try_get("submitted_at")?,
            completed_at: r.try_get("completed_at")?,
            obsolete_at: r.try_get("obsolete_at")?,
            cancelled_at: r.try_get("cancelled_at")?,
            cancel_reason: r.try_get("cancel_reason")?,
            created_at: r.try_get("created_at")?,
        })
    }

    fn stamp_placement(&self) -> Option<StampPlacementDto> {
        let (Some(x), Some(y), Some(scale)) =
            (self.stamp_x, self.stamp_y, self.stamp_scale.as_deref())
        else {
            return None;
        };
        if !matches!(scale, "sm" | "md" | "lg") {
            return None;
        }
        Some(StampPlacementDto {
            x,
            y,
            scale: scale.to_string(),
        })
    }
}

pub async fn drawing_detail(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    id: &str,
    people: Option<&[DirectoryPersonDto]>,
) -> Result<DrawingDetailDto, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Drawing tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT id, number, title, hac, discipline_id, description, owner_id, owner_name,
               uploader_id, uploader_name, source, legacy_note, current_revision_id,
               released_revision_id, ever_submitted, voided_at, void_reason, voided_by_id,
               voided_by_name, version, created_at, updated_at
        FROM drawings
        WHERE id = $1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Drawing tidak ditemukan."))?;

    let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
    let voided_at: Option<DateTime<Utc>> = row.try_get("voided_at").map_err(db_err)?;
    let released_rev_id: Option<String> = row.try_get("released_revision_id").map_err(db_err)?;
    let current_rev_id: Option<String> = row.try_get("current_revision_id").map_err(db_err)?;
    let ever_submitted: bool = row.try_get("ever_submitted").map_err(db_err)?;
    if !can_see_drawing(
        actor_id,
        role,
        &owner_id,
        voided_at.is_some(),
        released_rev_id.is_some(),
    ) {
        return Err(AppError::not_found("Drawing tidak ditemukan."));
    }

    let see_wip = can_see_wip(actor_id, role, &owner_id);
    let discipline_id: Option<String> = row.try_get("discipline_id").map_err(db_err)?;

    let id_slice = [id.to_string()];
    let (discipline_name, rev_rows, other_hacs_map) = tokio::try_join!(
        async {
            if let Some(ref did) = discipline_id {
                sqlx::query_scalar::<_, String>(
                    "SELECT name FROM disciplines WHERE id = $1 LIMIT 1",
                )
                .bind(did)
                .fetch_optional(pool)
                .await
                .map_err(db_err)
            } else {
                Ok(None)
            }
        },
        async {
            sqlx::query(
                r#"
                SELECT id, revision_no, status, cycle, working_file_id, issued_file_id,
                       verify_token, stamp_x, stamp_y, stamp_scale, change_note,
                       created_by_id, created_by_name, submitted_by_id, submitted_at,
                       completed_at, obsolete_at, cancelled_at, cancel_reason,
                       created_at, updated_at
                FROM drawing_revisions
                WHERE drawing_id = $1
                ORDER BY created_at DESC, id DESC
                "#,
            )
            .bind(id)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        other_hacs_of(pool, &id_slice)
    )?;

    let all_revs: Vec<RevisionRow> = rev_rows
        .iter()
        .map(RevisionRow::from_row)
        .collect::<Result<_, _>>()
        .map_err(db_err)?;
    let visible_revs: Vec<&RevisionRow> = if see_wip {
        all_revs.iter().collect()
    } else {
        all_revs
            .iter()
            .filter(|r| released_rev_id.as_deref() == Some(r.id.as_str()))
            .collect()
    };
    let current_rev = current_rev_id
        .as_deref()
        .and_then(|cid| all_revs.iter().find(|r| r.id == cid));

    let file_ids: Vec<String> = visible_revs
        .iter()
        .filter_map(|r| {
            r.issued_file_id
                .clone()
                .or_else(|| r.working_file_id.clone())
        })
        .collect();
    let file_rows = if file_ids.is_empty() {
        Vec::new()
    } else {
        sqlx::query("SELECT id, original_name, page_count FROM drawing_files WHERE id = ANY($1)")
            .bind(&file_ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?
    };
    let mut files_by_id: HashMap<String, (String, Option<i32>)> = HashMap::new();
    for fr in file_rows {
        files_by_id.insert(
            fr.try_get("id").map_err(db_err)?,
            (
                fr.try_get("original_name").map_err(db_err)?,
                fr.try_get("page_count").map_err(db_err)?,
            ),
        );
    }

    let mut rev_summaries: HashMap<String, RevisionSummaryDto> = HashMap::new();
    for r in &visible_revs {
        let fid = r.issued_file_id.as_deref().or(r.working_file_id.as_deref());
        let file = fid.and_then(|k| files_by_id.get(k));
        rev_summaries.insert(
            r.id.clone(),
            RevisionSummaryDto {
                id: r.id.clone(),
                revision_no: r.revision_no.clone(),
                status: r.status.clone(),
                cycle: r.cycle,
                stamp_placement: r.stamp_placement(),
                verify_token: r.verify_token.clone(),
                change_note: r.change_note.clone(),
                has_file: file.is_some(),
                file_name: file.map(|(n, _)| n.clone()),
                page_count: file.and_then(|(_, pc)| *pc),
                created_by: PersonRefDto {
                    id: r.created_by_id.clone(),
                    name: r.created_by_name.clone(),
                },
                submitted_at: iso_opt(r.submitted_at),
                completed_at: iso_opt(r.completed_at),
                obsolete_at: iso_opt(r.obsolete_at),
                cancelled_at: iso_opt(r.cancelled_at),
                cancel_reason: r.cancel_reason.clone(),
                created_at: iso(r.created_at),
            },
        );
    }

    let permissions = compute_drawing_permissions(
        actor_id,
        role,
        &owner_id,
        voided_at.is_some(),
        released_rev_id.is_some(),
        ever_submitted,
        current_rev.map(|r| r.status.as_str()),
    );

    let workflow = if !permissions.see_wip {
        DrawingWorkflowDto {
            steps: Vec::new(),
            actions: Vec::new(),
            available: WorkflowAvailabilityDto {
                submit: false,
                check: false,
                approve_l1: false,
                approve_l2: false,
                reassign: false,
                new_revision: false,
                cancel_revision: false,
                maker_blocked: false,
            },
        }
    } else {
        let (plan_rows, action_rows) = tokio::try_join!(
            async {
                if let Some(rev) = current_rev {
                    sqlx::query(
                        r#"
                        SELECT level, assignee_id, assignee_name, assigned_by_id, assigned_by_name, assigned_at
                        FROM revision_approval_steps
                        WHERE revision_id = $1
                        ORDER BY level ASC
                        "#,
                    )
                    .bind(&rev.id)
                    .fetch_all(pool)
                    .await
                    .map_err(db_err)
                } else {
                    Ok(Vec::new())
                }
            },
            async {
                sqlx::query(
                    r#"
                    SELECT id, revision_id, cycle, level, decision, note, actor_id, actor_name,
                           actor_role, created_at
                    FROM approval_actions
                    WHERE drawing_id = $1
                    ORDER BY created_at DESC
                    "#,
                )
                .bind(id)
                .fetch_all(pool)
                .await
                .map_err(db_err)
            }
        )?;

        let action_ids: Vec<String> = action_rows
            .iter()
            .map(|r| r.try_get("id"))
            .collect::<Result<_, _>>()
            .map_err(db_err)?;
        let att_rows = if action_ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query(
                r#"
                SELECT id, original_name, parent_id
                FROM drawing_files
                WHERE parent_type = 'action' AND parent_id = ANY($1) AND status = 'attached'
                "#,
            )
            .bind(&action_ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?
        };
        let mut att_by_action: HashMap<String, Vec<NamedAttachmentDto>> = HashMap::new();
        for ar in att_rows {
            if let Some(pid) = ar
                .try_get::<Option<String>, _>("parent_id")
                .map_err(db_err)?
            {
                att_by_action
                    .entry(pid)
                    .or_default()
                    .push(NamedAttachmentDto {
                        id: ar.try_get("id").map_err(db_err)?,
                        name: ar.try_get("original_name").map_err(db_err)?,
                    });
            }
        }

        let mut actions = Vec::with_capacity(action_rows.len());
        let mut decided_levels: HashSet<i32> = HashSet::new();
        for ar in action_rows {
            let aid: String = ar.try_get("id").map_err(db_err)?;
            let rev_id: String = ar.try_get("revision_id").map_err(db_err)?;
            let cycle: i32 = ar.try_get("cycle").map_err(db_err)?;
            let level: i32 = ar.try_get("level").map_err(db_err)?;
            if let Some(cur) = current_rev
                && rev_id == cur.id
                && cycle == cur.cycle
            {
                decided_levels.insert(level);
            }
            actions.push(ApprovalActionViewDto {
                attachments: att_by_action.remove(&aid).unwrap_or_default(),
                id: aid,
                revision_id: rev_id,
                cycle,
                level,
                decision: ar.try_get("decision").map_err(db_err)?,
                note: ar.try_get("note").map_err(db_err)?,
                actor: PersonRefDto {
                    id: ar.try_get("actor_id").map_err(db_err)?,
                    name: ar.try_get("actor_name").map_err(db_err)?,
                },
                actor_role: ar.try_get("actor_role").map_err(db_err)?,
                created_at: iso(ar
                    .try_get::<DateTime<Utc>, _>("created_at")
                    .map_err(db_err)?),
            });
        }

        let mut steps_view = Vec::with_capacity(plan_rows.len());
        let mut l1_assignee: Option<String> = None;
        let mut l2_assignee: Option<String> = None;
        for sr in plan_rows {
            let level: i32 = sr.try_get("level").map_err(db_err)?;
            let assignee_id: String = sr.try_get("assignee_id").map_err(db_err)?;
            if level == 1 {
                l1_assignee = Some(assignee_id.clone());
            } else if level == 2 {
                l2_assignee = Some(assignee_id.clone());
            }
            steps_view.push(ApprovalStepDto {
                level,
                inactive: is_inactive_assignee(people, &assignee_id, level),
                decided: decided_levels.contains(&level),
                assignee: PersonRefDto {
                    id: assignee_id,
                    name: sr.try_get("assignee_name").map_err(db_err)?,
                },
                assigned_by: PersonRefDto {
                    id: sr.try_get("assigned_by_id").map_err(db_err)?,
                    name: sr.try_get("assigned_by_name").map_err(db_err)?,
                },
                assigned_at: iso(sr
                    .try_get::<DateTime<Utc>, _>("assigned_at")
                    .map_err(db_err)?),
            });
        }

        let maker = current_rev.is_some_and(|r| {
            maker_ids(&owner_id, &r.created_by_id, r.submitted_by_id.as_deref()).contains(actor_id)
        });
        let status = current_rev.map(|r| r.status.as_str());
        let is_working = current_rev.is_some_and(|r| released_rev_id.as_deref() != Some(&r.id))
            && voided_at.is_none();
        let owner_or_admin = |act: &str| match drawings_permission(role, act) {
            PermValue::True => true,
            PermValue::Own => owner_id == actor_id,
            _ => false,
        };
        let decider = (status == Some("waiting_check") && can_draw(role, "revision.check"))
            || (status == Some("waiting_approval_1") && l1_assignee.as_deref() == Some(actor_id))
            || (status == Some("waiting_approval_2") && l2_assignee.as_deref() == Some(actor_id));

        DrawingWorkflowDto {
            steps: steps_view,
            actions,
            available: WorkflowAvailabilityDto {
                submit: is_working && permissions.edit && status.is_some_and(is_editable_status),
                check: is_working
                    && status == Some("waiting_check")
                    && can_draw(role, "revision.check")
                    && !maker,
                approve_l1: is_working
                    && status == Some("waiting_approval_1")
                    && l1_assignee.as_deref() == Some(actor_id)
                    && can_draw(role, "revision.approve_l1")
                    && !maker,
                approve_l2: is_working
                    && status == Some("waiting_approval_2")
                    && l2_assignee.as_deref() == Some(actor_id)
                    && can_draw(role, "revision.approve_l2")
                    && !maker,
                reassign: is_working
                    && matches!(status, Some("waiting_approval_1" | "waiting_approval_2"))
                    && can_draw(role, "revision.reassign_approver"),
                new_revision: voided_at.is_none()
                    && released_rev_id.is_some()
                    && current_rev_id == released_rev_id
                    && owner_or_admin("revision.create"),
                cancel_revision: is_working
                    && released_rev_id.is_some()
                    && status.is_some_and(is_editable_status)
                    && owner_or_admin("revision.cancel"),
                maker_blocked: is_working && maker && decider,
            },
        }
    };

    let voided = voided_at.map(|at| DrawingVoidedDto {
        at: iso(at),
        reason: row
            .try_get::<Option<String>, _>("void_reason")
            .ok()
            .flatten()
            .unwrap_or_default(),
        by: PersonRefDto {
            id: row
                .try_get::<Option<String>, _>("voided_by_id")
                .ok()
                .flatten()
                .unwrap_or_default(),
            name: row
                .try_get::<Option<String>, _>("voided_by_name")
                .ok()
                .flatten()
                .unwrap_or_default(),
        },
    });

    let released = released_rev_id
        .as_deref()
        .and_then(|rid| rev_summaries.get(rid).cloned());
    let current = if see_wip {
        current_rev_id
            .as_deref()
            .and_then(|cid| rev_summaries.get(cid).cloned())
    } else {
        None
    };
    let revisions_list = visible_revs
        .iter()
        .filter_map(|r| rev_summaries.get(&r.id).cloned())
        .collect();

    Ok(DrawingDetailDto {
        id: row.try_get("id").map_err(db_err)?,
        number: row.try_get("number").map_err(db_err)?,
        title: row.try_get("title").map_err(db_err)?,
        hac: row.try_get("hac").map_err(db_err)?,
        other_hacs: other_hacs_map.get(id).cloned().unwrap_or_default(),
        discipline_id,
        discipline: discipline_name,
        description: row.try_get("description").map_err(db_err)?,
        owner: PersonRefDto {
            id: owner_id,
            name: row.try_get("owner_name").map_err(db_err)?,
        },
        uploaded_by: PersonRefDto {
            id: row.try_get("uploader_id").map_err(db_err)?,
            name: row.try_get("uploader_name").map_err(db_err)?,
        },
        source: row.try_get("source").map_err(db_err)?,
        legacy_note: row.try_get("legacy_note").map_err(db_err)?,
        version: row.try_get("version").map_err(db_err)?,
        voided,
        released,
        current,
        revising: released_rev_id.is_some() && current_rev_id != released_rev_id,
        revisions: revisions_list,
        permissions,
        workflow,
        created_at: iso(row
            .try_get::<DateTime<Utc>, _>("created_at")
            .map_err(db_err)?),
        updated_at: iso(row
            .try_get::<DateTime<Utc>, _>("updated_at")
            .map_err(db_err)?),
    })
}

pub async fn drawing_timeline(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    id: &str,
    cursor_raw: Option<&str>,
) -> Result<TimelinePageDto, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Drawing tidak ditemukan."));
    }
    let row = sqlx::query(
        "SELECT owner_id, voided_at, released_revision_id FROM drawings WHERE id = $1 LIMIT 1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Drawing tidak ditemukan."))?;
    let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
    let voided = row
        .try_get::<Option<DateTime<Utc>>, _>("voided_at")
        .map_err(db_err)?
        .is_some();
    let released = row
        .try_get::<Option<String>, _>("released_revision_id")
        .map_err(db_err)?
        .is_some();
    if !can_see_drawing(actor_id, role, &owner_id, voided, released) {
        return Err(AppError::not_found("Drawing tidak ditemukan."));
    }
    if !can_see_wip(actor_id, role, &owner_id) {
        return Err(AppError::forbidden(
            "Jejak aktivitas tidak tersedia untuk role Anda.",
            "FORBIDDEN",
        ));
    }

    let cursor = decode_cursor(cursor_raw)?;
    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT id, action, actor_id, actor_name, details, created_at FROM drawing_audit WHERE drawing_id = ",
    );
    qb.push_bind(id);
    if let Some((cat, ref cid)) = cursor {
        qb.push(" AND (created_at, id) < (");
        qb.push_bind(cat);
        qb.push(", ");
        qb.push_bind(cid.clone());
        qb.push(")");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind((PAGE + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > PAGE;
    let slice = &rows[..rows.len().min(PAGE)];
    let mut items = Vec::with_capacity(slice.len());
    let mut next_cursor = None;
    for (idx, r) in slice.iter().enumerate() {
        let rid: String = r.try_get("id").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        if idx + 1 == PAGE && has_more {
            next_cursor = Some(encode_cursor(Some(created_at), &rid));
        }
        let details_raw: String = r.try_get("details").map_err(db_err)?;
        items.push(TimelineEntryDto {
            id: rid,
            action: r.try_get("action").map_err(db_err)?,
            actor: PersonRefDto {
                id: r.try_get("actor_id").map_err(db_err)?,
                name: r.try_get("actor_name").map_err(db_err)?,
            },
            details: serde_json::from_str(&details_raw).unwrap_or_else(|_| json!({})),
            created_at: iso(created_at),
        });
    }
    Ok(TimelinePageDto { items, next_cursor })
}

pub async fn audit_list(
    pool: &PgPool,
    cursor_raw: Option<&str>,
) -> Result<DrawingsAuditPageDto, AppError> {
    let cursor = decode_cursor(cursor_raw)?;
    let mut qb = QueryBuilder::<Postgres>::new(
        "SELECT id, action, actor_id, actor_name, details, created_at, target_type, target_id, drawing_id FROM drawing_audit WHERE 1=1",
    );
    if let Some((cat, ref cid)) = cursor {
        qb.push(" AND (created_at, id) < (");
        qb.push_bind(cat);
        qb.push(", ");
        qb.push_bind(cid.clone());
        qb.push(")");
    }
    qb.push(" ORDER BY created_at DESC, id DESC LIMIT ");
    qb.push_bind((PAGE + 1) as i64);

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > PAGE;
    let slice = &rows[..rows.len().min(PAGE)];
    let mut items = Vec::with_capacity(slice.len());
    let mut next_cursor = None;
    for (idx, r) in slice.iter().enumerate() {
        let rid: String = r.try_get("id").map_err(db_err)?;
        let created_at: DateTime<Utc> = r.try_get("created_at").map_err(db_err)?;
        if idx + 1 == PAGE && has_more {
            next_cursor = Some(encode_cursor(Some(created_at), &rid));
        }
        let details_raw: String = r.try_get("details").map_err(db_err)?;
        items.push(DrawingsAuditItemDto {
            id: rid,
            action: r.try_get("action").map_err(db_err)?,
            actor: PersonRefDto {
                id: r.try_get("actor_id").map_err(db_err)?,
                name: r.try_get("actor_name").map_err(db_err)?,
            },
            details: serde_json::from_str(&details_raw).unwrap_or_else(|_| json!({})),
            created_at: iso(created_at),
            target_type: r.try_get("target_type").map_err(db_err)?,
            target_id: r.try_get("target_id").map_err(db_err)?,
            drawing_id: r.try_get("drawing_id").map_err(db_err)?,
        });
    }
    Ok(DrawingsAuditPageDto { items, next_cursor })
}

fn request_item_from_row(r: &sqlx::postgres::PgRow) -> Result<RequestListItemDto, sqlx::Error> {
    let drafter_id: Option<String> = r.try_get("drafter_id")?;
    let drafter_name: Option<String> = r.try_get("drafter_name")?;
    Ok(RequestListItemDto {
        id: r.try_get("id")?,
        number: r.try_get("number")?,
        hac: r.try_get("hac")?,
        description: r.try_get("description")?,
        status: r.try_get("status")?,
        requester: PersonRefDto {
            id: r.try_get("requester_id")?,
            name: r.try_get("requester_name")?,
        },
        drafter: drafter_id.map(|id| PersonRefDto {
            id,
            name: drafter_name.unwrap_or_default(),
        }),
        drawing_id: r.try_get("drawing_id")?,
        updated_at: iso(r.try_get::<DateTime<Utc>, _>("updated_at")?),
        created_at: iso(r.try_get::<DateTime<Utc>, _>("created_at")?),
    })
}

pub struct RequestListParams<'a> {
    pub scope: Option<&'a str>,
    pub status: Option<&'a str>,
    pub q: Option<&'a str>,
    pub cursor: Option<&'a str>,
}

pub async fn list_requests(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    actor_id: &str,
    role: &str,
    params: RequestListParams<'_>,
) -> Result<RequestPageDto, AppError> {
    let scopes = request_scopes(role);
    if scopes.is_empty() {
        return Err(AppError::forbidden(
            "Akses Drawing Request tidak tersedia.",
            "FORBIDDEN",
        ));
    }
    let scope = params
        .scope
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| *scopes.last().unwrap());
    if !scopes.contains(&scope) {
        return Err(AppError::forbidden(
            "Cakupan request ini tidak tersedia untuk role Anda.",
            "FORBIDDEN",
        ));
    }
    let status = params.status.filter(|s| !s.is_empty());
    if let Some(st) = status
        && !valid_request_status(st)
    {
        return Err(AppError::bad_request("Status tidak dikenal."));
    }
    let q: String = params.q.unwrap_or("").trim().chars().take(40).collect();
    let scopes_out: Vec<String> = scopes.iter().map(|s| (*s).to_string()).collect();

    if !q.is_empty() {
        let filter = drawing_requests_visibility_filter(actor_id, role, Some(scope), status)?;
        if let Some(meili_ids) = meili_search_ids(
            pool,
            meili,
            "request",
            IDX_DRAWING_REQUESTS,
            &q,
            filter,
            500,
        )
        .await?
        {
            if meili_ids.is_empty() {
                return Ok(RequestPageDto {
                    scope: scope.to_string(),
                    scopes: scopes_out,
                    items: Vec::new(),
                    next_cursor: None,
                });
            }
            let offset = decode_search_cursor(params.cursor).unwrap_or(0);
            let candidate_ids: Vec<String> =
                meili_ids.iter().skip(offset).take(55).cloned().collect();
            if candidate_ids.is_empty() {
                return Ok(RequestPageDto {
                    scope: scope.to_string(),
                    scopes: scopes_out,
                    items: Vec::new(),
                    next_cursor: None,
                });
            }
            let mut qb = QueryBuilder::<Postgres>::new(
                r#"SELECT id, number, hac, description, status, requester_id, requester_name,
                          drafter_id, drafter_name, drawing_id, updated_at, created_at
                   FROM drawing_requests WHERE id = ANY("#,
            );
            qb.push_bind(candidate_ids.clone());
            qb.push(")");
            if scope == "mine" {
                qb.push(" AND requester_id = ");
                qb.push_bind(actor_id);
            } else if scope == "assigned" {
                qb.push(" AND drafter_id = ");
                qb.push_bind(actor_id);
            }
            if let Some(st) = status {
                qb.push(" AND status = ");
                qb.push_bind(st);
            }
            let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
            let rank: HashMap<&str, usize> = candidate_ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            let mut items: Vec<(usize, RequestListItemDto)> = Vec::new();
            for r in &rows {
                let req_id: String = r.try_get("requester_id").map_err(db_err)?;
                let d_id: Option<String> = r.try_get("drafter_id").map_err(db_err)?;
                if !can_see_request(actor_id, role, &req_id, d_id.as_deref()) {
                    continue;
                }
                let item = request_item_from_row(r).map_err(db_err)?;
                let pos = rank.get(item.id.as_str()).copied().unwrap_or(9999);
                items.push((pos, item));
            }
            items.sort_by_key(|(pos, _)| *pos);
            let page_items: Vec<RequestListItemDto> =
                items.into_iter().take(PAGE).map(|(_, it)| it).collect();
            return Ok(RequestPageDto {
                scope: scope.to_string(),
                scopes: scopes_out,
                items: page_items,
                next_cursor: if meili_ids.len() > offset + PAGE {
                    Some(encode_search_cursor(offset + PAGE))
                } else {
                    None
                },
            });
        }
    }

    let cursor = decode_fallback_cursor(params.cursor, &q)?;
    let mut qb = QueryBuilder::<Postgres>::new(
        r#"SELECT id, number, hac, description, status, requester_id, requester_name,
                  drafter_id, drafter_name, drawing_id, updated_at, created_at
           FROM drawing_requests WHERE 1=1"#,
    );
    if scope == "mine" {
        qb.push(" AND requester_id = ");
        qb.push_bind(actor_id);
    } else if scope == "assigned" {
        qb.push(" AND drafter_id = ");
        qb.push_bind(actor_id);
    }
    if let Some(st) = status {
        qb.push(" AND status = ");
        qb.push_bind(st);
    }
    if !q.is_empty() {
        qb.push(" AND (number LIKE ");
        qb.push_bind(format!("%{}%", like_escape(&q)));
        qb.push(" ESCAPE '\\' OR hac LIKE ");
        qb.push_bind(format!("%{}%", like_escape(&q.to_uppercase())));
        qb.push(" ESCAPE '\\')");
    }
    if let FallbackCursor::Keyset(Some((cat, ref cid))) = cursor {
        qb.push(" AND (updated_at, id) < (");
        qb.push_bind(cat);
        qb.push(", ");
        qb.push_bind(cid.clone());
        qb.push(")");
    }
    qb.push(" ORDER BY updated_at DESC, id DESC LIMIT 51");
    if let FallbackCursor::SearchOffset(offset) = cursor {
        qb.push(" OFFSET ");
        qb.push_bind(offset as i64);
    }

    let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
    let has_more = rows.len() > PAGE;
    let slice = &rows[..rows.len().min(PAGE)];
    let mut items = Vec::with_capacity(slice.len());
    for r in slice {
        let req_id: String = r.try_get("requester_id").map_err(db_err)?;
        let d_id: Option<String> = r.try_get("drafter_id").map_err(db_err)?;
        if can_see_request(actor_id, role, &req_id, d_id.as_deref()) {
            items.push(request_item_from_row(r).map_err(db_err)?);
        }
    }
    let next_cursor = if has_more {
        match cursor {
            FallbackCursor::SearchOffset(offset) => Some(encode_search_cursor(offset + PAGE)),
            FallbackCursor::Keyset(_) => slice.last().and_then(|r| {
                let id = r.try_get::<String, _>("id").ok()?;
                let ts = r.try_get::<DateTime<Utc>, _>("updated_at").ok()?;
                Some(encode_cursor(Some(ts), &id))
            }),
        }
    } else {
        None
    };

    Ok(RequestPageDto {
        scope: scope.to_string(),
        scopes: scopes_out,
        items,
        next_cursor,
    })
}

pub async fn request_detail(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    id: &str,
) -> Result<RequestDetailDto, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Request tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT id, number, hac, description, purpose, status, requester_id, requester_name,
               reviewer_id, reviewer_name, review_note, drafter_id, drafter_name, drafter_note,
               drawing_id, close_reason, closed_at, version, updated_at, created_at
        FROM drawing_requests
        WHERE id = $1
        LIMIT 1
        "#,
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Request tidak ditemukan."))?;

    let req_id: String = row.try_get("requester_id").map_err(db_err)?;
    let drafter_id: Option<String> = row.try_get("drafter_id").map_err(db_err)?;
    if !can_see_request(actor_id, role, &req_id, drafter_id.as_deref()) {
        return Err(AppError::not_found("Request tidak ditemukan."));
    }

    let drawing_id: Option<String> = row.try_get("drawing_id").map_err(db_err)?;
    let (img_rows, drawing_row) = tokio::try_join!(
        async {
            sqlx::query(
                r#"
                SELECT id, original_name
                FROM drawing_files
                WHERE parent_type = 'request' AND parent_id = $1 AND status = 'attached'
                "#,
            )
            .bind(id)
            .fetch_all(pool)
            .await
            .map_err(db_err)
        },
        async {
            if let Some(ref did) = drawing_id {
                sqlx::query(
                    r#"
                    SELECT d.id, d.number, d.title, d.voided_at, r.status AS rev_status
                    FROM drawings d
                    LEFT JOIN drawing_revisions r ON r.id = d.current_revision_id
                    WHERE d.id = $1
                    LIMIT 1
                    "#,
                )
                .bind(did)
                .fetch_optional(pool)
                .await
                .map_err(db_err)
            } else {
                Ok(None)
            }
        }
    )?;

    let images = img_rows
        .into_iter()
        .map(|r| {
            Ok(NamedAttachmentDto {
                id: r.try_get("id")?,
                name: r.try_get("original_name")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)?;

    let drawing = match drawing_row {
        Some(dr) => {
            let voided = dr
                .try_get::<Option<DateTime<Utc>>, _>("voided_at")
                .map_err(db_err)?
                .is_some();
            let rev_status: Option<String> = dr.try_get("rev_status").map_err(db_err)?;
            Some(RequestDrawingBriefDto {
                id: dr.try_get("id").map_err(db_err)?,
                number: dr.try_get("number").map_err(db_err)?,
                title: dr.try_get("title").map_err(db_err)?,
                status: if voided {
                    Some("void".to_string())
                } else {
                    rev_status
                },
            })
        }
        None => None,
    };

    let item = request_item_from_row(&row).map_err(db_err)?;
    let status = item.status.as_str();
    let reviewer_id: Option<String> = row.try_get("reviewer_id").map_err(db_err)?;
    let reviewer_name: Option<String> = row.try_get("reviewer_name").map_err(db_err)?;
    let closed_at: Option<DateTime<Utc>> = row.try_get("closed_at").map_err(db_err)?;

    Ok(RequestDetailDto {
        can: RequestCanDto {
            cancel: req_id == actor_id && status == "pending_review",
            review: can_draw(role, "request.review")
                && matches!(status, "pending_review" | "drafter_rejected"),
            drafter_decision: role == "drafter"
                && drafter_id.as_deref() == Some(actor_id)
                && status == "waiting_drafter_acceptance",
        },
        item,
        purpose: row.try_get("purpose").map_err(db_err)?,
        reviewer: reviewer_id.map(|id| PersonRefDto {
            id,
            name: reviewer_name.unwrap_or_default(),
        }),
        review_note: row.try_get("review_note").map_err(db_err)?,
        drafter_note: row.try_get("drafter_note").map_err(db_err)?,
        close_reason: row.try_get("close_reason").map_err(db_err)?,
        closed_at: iso_opt(closed_at),
        version: row.try_get("version").map_err(db_err)?,
        images,
        drawing,
    })
}

pub async fn approver_candidates(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    revision_id: &str,
    level: i32,
    people: &[DirectoryPersonDto],
) -> Result<Vec<DirectoryPersonDto>, AppError> {
    if !can_draw(role, "revision.check") && !can_draw(role, "revision.reassign_approver") {
        return Err(AppError::forbidden(
            "Daftar approver tidak tersedia untuk role Anda.",
            "FORBIDDEN",
        ));
    }
    if !is_uuid(revision_id) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT d.owner_id, d.voided_at, d.released_revision_id,
               r.created_by_id, r.submitted_by_id
        FROM drawing_revisions r
        INNER JOIN drawings d ON d.id = r.drawing_id
        WHERE r.id = $1
        LIMIT 1
        "#,
    )
    .bind(revision_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Revisi tidak ditemukan."))?;

    let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
    let voided = row
        .try_get::<Option<DateTime<Utc>>, _>("voided_at")
        .map_err(db_err)?
        .is_some();
    let released = row
        .try_get::<Option<String>, _>("released_revision_id")
        .map_err(db_err)?
        .is_some();
    if !can_see_drawing(actor_id, role, &owner_id, voided, released) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let created_by_id: String = row.try_get("created_by_id").map_err(db_err)?;
    let submitted_by_id: Option<String> = row.try_get("submitted_by_id").map_err(db_err)?;
    let makers = maker_ids(&owner_id, &created_by_id, submitted_by_id.as_deref());
    Ok(people
        .iter()
        .filter(|p| is_approver_role(level, &p.role) && !makers.contains(&p.id))
        .cloned()
        .collect())
}

struct TaskEntry {
    task: TaskItemDto,
    notification_keys: Vec<String>,
}

fn task_order(kind: &str) -> u8 {
    match kind {
        "inactive_approver" => 0,
        "rejected" => 1,
        "approval_l2" => 2,
        "approval_l1" => 3,
        "waiting_check" => 4,
        "request_review" => 5,
        "request_assignment" => 6,
        _ => 7,
    }
}

fn rejection_level(status: &str) -> i32 {
    match status {
        "check_rejected" => 0,
        "approval_1_rejected" => 1,
        "approval_2_rejected" => 2,
        _ => -1,
    }
}

fn sort_task_entries(entries: &mut [TaskEntry]) {
    entries.sort_by(|a, b| {
        task_order(&a.task.kind)
            .cmp(&task_order(&b.task.kind))
            .then_with(|| rejection_level(&b.task.status).cmp(&rejection_level(&a.task.status)))
            .then_with(|| b.task.updated_at.cmp(&a.task.updated_at))
    });
}

async fn collect_task_entries(
    conn: &mut PgConnection,
    actor_id: &str,
    role: &str,
    people: Option<&[DirectoryPersonDto]>,
) -> Result<(Vec<TaskEntry>, bool), AppError> {
    if !can_draw(role, "tasks") {
        return Ok((Vec::new(), false));
    }

    let wip_rows = sqlx::query(
        r#"
        SELECT d.id AS drawing_id, d.number, d.title, d.owner_id, d.owner_name,
               r.id AS revision_id, r.revision_no, r.status, r.cycle,
               r.created_by_id, r.submitted_by_id, r.updated_at
        FROM drawings d
        INNER JOIN drawing_revisions r ON r.id = d.current_revision_id
        WHERE d.voided_at IS NULL
          AND (d.released_revision_id IS NULL OR d.current_revision_id <> d.released_revision_id)
        "#,
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(db_err)?;

    let rev_ids: Vec<String> = wip_rows
        .iter()
        .map(|r| r.try_get("revision_id"))
        .collect::<Result<_, _>>()
        .map_err(db_err)?;

    struct StepRow {
        id: String,
        revision_id: String,
        level: i32,
        assignee_id: String,
    }
    let mut by_rev: HashMap<String, Vec<StepRow>> = HashMap::new();
    if !rev_ids.is_empty() {
        let step_rows = sqlx::query(
            "SELECT id, revision_id, level, assignee_id FROM revision_approval_steps WHERE revision_id = ANY($1)",
        )
        .bind(&rev_ids)
        .fetch_all(&mut *conn)
        .await
        .map_err(db_err)?;
        for sr in step_rows {
            let s = StepRow {
                id: sr.try_get("id").map_err(db_err)?,
                revision_id: sr.try_get("revision_id").map_err(db_err)?,
                level: sr.try_get("level").map_err(db_err)?,
                assignee_id: sr.try_get("assignee_id").map_err(db_err)?,
            };
            by_rev.entry(s.revision_id.clone()).or_default().push(s);
        }
    }

    let mut entries = Vec::new();
    let edit_perm = drawings_permission(role, "drawing.edit_submit");
    let can_check = can_draw(role, "revision.check");
    let can_reassign = can_draw(role, "revision.reassign_approver");
    let can_l1 = can_draw(role, "revision.approve_l1");
    let can_l2 = can_draw(role, "revision.approve_l2");

    for row in &wip_rows {
        let drawing_id: String = row.try_get("drawing_id").map_err(db_err)?;
        let number: Option<String> = row.try_get("number").map_err(db_err)?;
        let title: Option<String> = row.try_get("title").map_err(db_err)?;
        let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
        let owner_name: String = row.try_get("owner_name").map_err(db_err)?;
        let revision_id: String = row.try_get("revision_id").map_err(db_err)?;
        let revision_no: String = row.try_get("revision_no").map_err(db_err)?;
        let status: String = row.try_get("status").map_err(db_err)?;
        let cycle: i32 = row.try_get("cycle").map_err(db_err)?;
        let created_by_id: String = row.try_get("created_by_id").map_err(db_err)?;
        let submitted_by_id: Option<String> = row.try_get("submitted_by_id").map_err(db_err)?;
        let updated_at: DateTime<Utc> = row.try_get("updated_at").map_err(db_err)?;
        let updated_iso = iso(updated_at);

        let push = |entries: &mut Vec<TaskEntry>,
                    kind: &str,
                    keys: Vec<String>,
                    detail: Option<String>| {
            let href = if matches!(kind, "rejected" | "draft" | "inactive_approver") {
                format!("/drawings/library/{drawing_id}")
            } else {
                format!("/drawings/library/{drawing_id}/review")
            };
            entries.push(TaskEntry {
                task: TaskItemDto {
                    kind: kind.to_string(),
                    key: format!("{kind}-{revision_id}"),
                    drawing_id: Some(drawing_id.clone()),
                    revision_id: Some(revision_id.clone()),
                    request_id: None,
                    number: number.clone(),
                    title: title.clone(),
                    revision_no: Some(revision_no.clone()),
                    status: status.clone(),
                    status_label: revision_status_label(&status).to_string(),
                    tone: revision_status_tone(&status).to_string(),
                    owner: owner_name.clone(),
                    detail,
                    updated_at: updated_iso.clone(),
                    href,
                },
                notification_keys: keys,
            });
        };

        let own = matches!(edit_perm, PermValue::True | PermValue::Own) && owner_id == actor_id;
        let rej = rejection_level(&status);
        if own && is_editable_status(&status) {
            let kind = if status == "draft" {
                "draft"
            } else {
                "rejected"
            };
            let keys = if rej >= 0 {
                vec![format!("revision:{revision_id}:c{cycle}:l{rej}:rejected")]
            } else {
                Vec::new()
            };
            push(&mut entries, kind, keys, None);
        }

        let maker =
            maker_ids(&owner_id, &created_by_id, submitted_by_id.as_deref()).contains(actor_id);
        if status == "waiting_check" && can_check && !maker {
            push(&mut entries, "waiting_check", Vec::new(), None);
        }

        let rev_plan = by_rev.get(&revision_id).map(Vec::as_slice).unwrap_or(&[]);
        let level = match status.as_str() {
            "waiting_approval_1" => 1,
            "waiting_approval_2" => 2,
            _ => 0,
        };
        if level > 0 {
            if let Some(step) = rev_plan.iter().find(|s| s.level == level)
                && step.assignee_id == actor_id
                && !maker
                && ((level == 1 && can_l1) || (level == 2 && can_l2))
            {
                let mut keys = Vec::new();
                if level == 2 {
                    keys.push(format!("step:{}:c{cycle}:ready", step.id));
                }
                keys.push(format!("step:{}:c{cycle}:assigned", step.id));
                keys.push(format!(
                    "revision:{revision_id}:c{cycle}:l{level}:assigned:{actor_id}"
                ));
                let kind = if level == 1 {
                    "approval_l1"
                } else {
                    "approval_l2"
                };
                push(&mut entries, kind, keys, None);
            }
            if can_reassign {
                let mut inactive_levels: Vec<i32> = rev_plan
                    .iter()
                    .filter(|s| {
                        s.level >= level && is_inactive_assignee(people, &s.assignee_id, s.level)
                    })
                    .map(|s| s.level)
                    .collect();
                inactive_levels.sort_unstable();
                if !inactive_levels.is_empty() {
                    let detail = if inactive_levels.contains(&1) && inactive_levels.contains(&2) {
                        "Engineer (Checker) & Approver tidak aktif"
                    } else if inactive_levels.contains(&1) {
                        "Engineer (Checker) tidak aktif"
                    } else {
                        "Approver tidak aktif"
                    };
                    push(
                        &mut entries,
                        "inactive_approver",
                        Vec::new(),
                        Some(detail.to_string()),
                    );
                }
            }
        }
    }

    let review = can_draw(role, "request.review");
    let mut requests_truncated = false;
    if review || role == "drafter" {
        let mut rqb = QueryBuilder::<Postgres>::new(
            r#"SELECT id, number, description, status, requester_name, version, updated_at
               FROM drawing_requests WHERE ("#,
        );
        if review {
            rqb.push("status IN ('pending_review', 'drafter_rejected')");
        }
        if role == "drafter" {
            if review {
                rqb.push(" OR ");
            }
            rqb.push("(status = 'waiting_drafter_acceptance' AND drafter_id = ");
            rqb.push_bind(actor_id);
            rqb.push(")");
        }
        rqb.push(") ORDER BY updated_at DESC LIMIT ");
        rqb.push_bind((REQUEST_TASK_LIMIT + 1) as i64);

        let req_rows = rqb.build().fetch_all(&mut *conn).await.map_err(db_err)?;
        requests_truncated = req_rows.len() > REQUEST_TASK_LIMIT;
        for rr in req_rows.iter().take(REQUEST_TASK_LIMIT) {
            let rid: String = rr.try_get("id").map_err(db_err)?;
            let number: String = rr.try_get("number").map_err(db_err)?;
            let desc: String = rr.try_get("description").map_err(db_err)?;
            let status: String = rr.try_get("status").map_err(db_err)?;
            let requester_name: String = rr.try_get("requester_name").map_err(db_err)?;
            let version: i32 = rr.try_get("version").map_err(db_err)?;
            let updated_at: DateTime<Utc> = rr.try_get("updated_at").map_err(db_err)?;
            let assigned = status == "waiting_drafter_acceptance";
            let title: String = desc.chars().take(120).collect();
            let keys = if assigned {
                vec![format!("request:{rid}:assigned:{actor_id}:v{version}")]
            } else {
                Vec::new()
            };
            entries.push(TaskEntry {
                task: TaskItemDto {
                    kind: if assigned {
                        "request_assignment".to_string()
                    } else {
                        "request_review".to_string()
                    },
                    key: format!("request-{rid}"),
                    drawing_id: None,
                    revision_id: None,
                    request_id: Some(rid.clone()),
                    number: Some(number),
                    title: Some(title),
                    revision_no: None,
                    status_label: request_status_label(&status).to_string(),
                    tone: request_status_tone(&status).to_string(),
                    status,
                    owner: requester_name,
                    detail: None,
                    updated_at: iso(updated_at),
                    href: format!("/drawings/requests/{rid}"),
                },
                notification_keys: keys,
            });
        }
    }

    Ok((entries, requests_truncated))
}

pub async fn list_tasks(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    people: Option<&[DirectoryPersonDto]>,
) -> Result<Vec<TaskItemDto>, AppError> {
    if !can_draw(role, "tasks") {
        return Ok(Vec::new());
    }
    let mut conn = pool.acquire().await.map_err(db_err)?;
    let (mut entries, _) = collect_task_entries(&mut conn, actor_id, role, people).await?;
    sort_task_entries(&mut entries);
    Ok(entries.into_iter().map(|e| e.task).collect())
}

pub async fn actionable_notifications(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    people: Option<&[DirectoryPersonDto]>,
    summary: bool,
) -> Result<ActionableNotificationsDto, AppError> {
    if !can_draw(role, "tasks") {
        return Ok(ActionableNotificationsDto {
            unread: 0,
            task_count: 0,
            items: if summary { None } else { Some(Vec::new()) },
        });
    }
    let mut tx = pool.begin().await.map_err(db_err)?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let (mut entries, _) = collect_task_entries(&mut tx, actor_id, role, people).await?;
    if !summary {
        sort_task_entries(&mut entries);
    }
    let task_count = entries.len();
    let keys: Vec<String> = entries
        .iter()
        .flat_map(|e| e.notification_keys.iter().cloned())
        .collect();

    let mut items = Vec::new();
    if !keys.is_empty() {
        let rows = sqlx::query(
            r#"
            SELECT id, kind, title, body, href, source_key, read_at, created_at
            FROM drawing_notifications
            WHERE recipient_id = $1 AND source_key = ANY($2)
            "#,
        )
        .bind(actor_id)
        .bind(&keys)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_err)?;

        let mut by_key: HashMap<String, NotificationItemDto> = HashMap::new();
        for r in rows {
            let sk: String = r.try_get("source_key").map_err(db_err)?;
            let read_at: Option<DateTime<Utc>> = r.try_get("read_at").map_err(db_err)?;
            by_key.insert(
                sk,
                NotificationItemDto {
                    id: r.try_get("id").map_err(db_err)?,
                    kind: r.try_get("kind").map_err(db_err)?,
                    title: r.try_get("title").map_err(db_err)?,
                    body: r.try_get("body").map_err(db_err)?,
                    href: r.try_get("href").map_err(db_err)?,
                    read: read_at.is_some(),
                    created_at: iso(r
                        .try_get::<DateTime<Utc>, _>("created_at")
                        .map_err(db_err)?),
                },
            );
        }
        for e in &entries {
            for k in &e.notification_keys {
                if let Some(n) = by_key.get(k) {
                    items.push(n.clone());
                    break;
                }
            }
        }
    }
    tx.commit().await.map_err(db_err)?;

    let unread = items.iter().filter(|i| !i.read).count();
    Ok(ActionableNotificationsDto {
        unread,
        task_count,
        items: if summary { None } else { Some(items) },
    })
}

pub async fn task_overview(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    people: Option<&[DirectoryPersonDto]>,
    now: DateTime<Utc>,
) -> Result<DrawingsTaskOverviewDto, AppError> {
    if !can_draw(role, "tasks") {
        return Err(AppError::forbidden(
            "Anda tidak memiliki akses untuk halaman ini.",
            "FORBIDDEN",
        ));
    }
    let local = now.with_timezone(&wib_offset()).date_naive();
    let month_start_naive =
        NaiveDate::from_ymd_opt(local.year(), local.month(), 1).expect("valid 1st");
    let month_start = wib_offset()
        .from_local_datetime(&month_start_naive.and_hms_opt(0, 0, 0).unwrap())
        .unwrap()
        .with_timezone(&Utc);
    let days_from_mon = local.weekday().num_days_from_monday() as i64;
    let week_monday = local - ChronoDuration::days(days_from_mon);
    let week_start = wib_offset()
        .from_local_datetime(&week_monday.and_hms_opt(0, 0, 0).unwrap())
        .unwrap()
        .with_timezone(&Utc);
    let effective_week_start = if week_start < month_start {
        month_start
    } else {
        week_start
    };
    let can_track_waiting = can_draw(role, "drawing.edit_submit");

    let mut tx = pool.begin().await.map_err(db_err)?;
    sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let (mut entries, requests_truncated) =
        collect_task_entries(&mut tx, actor_id, role, people).await?;
    sort_task_entries(&mut entries);
    let items: Vec<TaskItemDto> = entries.into_iter().map(|e| e.task).collect();

    let (waiting, waiting_total) = if can_track_waiting {
        let w_rows = sqlx::query(
            r#"
            SELECT d.id, d.number, d.title, r.revision_no, r.status, r.updated_at
            FROM drawings d
            INNER JOIN drawing_revisions r ON r.id = d.current_revision_id
            WHERE d.owner_id = $1
              AND d.voided_at IS NULL
              AND r.status IN ('waiting_check', 'waiting_approval_1', 'waiting_approval_2')
            ORDER BY r.updated_at DESC, d.id DESC
            LIMIT 5
            "#,
        )
        .bind(actor_id)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_err)?;
        let total: i64 = sqlx::query_scalar(
            r#"
            SELECT COUNT(*)::bigint
            FROM drawings d
            INNER JOIN drawing_revisions r ON r.id = d.current_revision_id
            WHERE d.owner_id = $1
              AND d.voided_at IS NULL
              AND r.status IN ('waiting_check', 'waiting_approval_1', 'waiting_approval_2')
            "#,
        )
        .bind(actor_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_err)?;
        let list = w_rows
            .into_iter()
            .map(|r| {
                Ok(TaskWaitingItemDto {
                    id: r.try_get("id")?,
                    number: r.try_get("number")?,
                    title: r.try_get("title")?,
                    revision_no: r.try_get("revision_no")?,
                    status: r.try_get("status")?,
                    updated_at: iso(r.try_get::<DateTime<Utc>, _>("updated_at")?),
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()
            .map_err(db_err)?;
        (list, total.max(0) as usize)
    } else {
        (Vec::new(), 0)
    };

    const COMPLETED_ACTIONS: &[&str] = &[
        "revision.submitted",
        "revision.check_approved",
        "revision.check_rejected",
        "revision.l1_approved",
        "revision.l1_rejected",
        "revision.l2_approved",
        "revision.l2_rejected",
        "revision.approval_plan_changed",
        "request.assigned",
        "request.review_rejected",
        "request.accepted",
        "request.drafter_rejected",
    ];
    let actions_vec: Vec<String> = COMPLETED_ACTIONS.iter().map(|s| (*s).to_string()).collect();
    let comp_row = sqlx::query(
        r#"
        SELECT
          COUNT(*) FILTER (WHERE created_at >= $3)::bigint AS month,
          COUNT(*) FILTER (WHERE created_at >= $4)::bigint AS week
        FROM drawing_audit
        WHERE actor_id = $1
          AND action = ANY($2)
          AND created_at >= $3
          AND created_at < $5
        "#,
    )
    .bind(actor_id)
    .bind(&actions_vec)
    .bind(month_start)
    .bind(effective_week_start)
    .bind(now)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_err)?;

    let completed = TaskCompletedCountsDto {
        month: comp_row.try_get::<i64, _>("month").map_err(db_err)?.max(0) as usize,
        week: comp_row.try_get::<i64, _>("week").map_err(db_err)?.max(0) as usize,
    };

    tx.commit().await.map_err(db_err)?;

    Ok(DrawingsTaskOverviewDto {
        items,
        completed,
        waiting,
        waiting_total,
        directory_unavailable: can_draw(role, "revision.reassign_approver") && people.is_none(),
        requests_truncated,
    })
}

struct DrawingCounts {
    final_count: usize,
    in_progress: Option<usize>,
    rejected: Option<usize>,
}

async fn drawing_counts(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
) -> Result<DrawingCounts, AppError> {
    let final_c: i64 = sqlx::query_scalar(
        "SELECT COUNT(*)::bigint FROM drawings WHERE voided_at IS NULL AND released_revision_id IS NOT NULL",
    )
    .fetch_one(pool)
    .await
    .map_err(db_err)?;

    let wip = drawings_permission(role, "wip.read");
    if wip == PermValue::False {
        return Ok(DrawingCounts {
            final_count: final_c.max(0) as usize,
            in_progress: None,
            rejected: None,
        });
    }
    let mut qb = QueryBuilder::<Postgres>::new(
        r#"SELECT COUNT(*)::bigint AS total,
                  COUNT(*) FILTER (WHERE r.status LIKE '%\_rejected')::bigint AS rejected
           FROM drawings d
           INNER JOIN drawing_revisions r ON r.id = d.current_revision_id
           WHERE d.voided_at IS NULL
             AND (d.released_revision_id IS NULL OR d.current_revision_id <> d.released_revision_id)"#,
    );
    if wip == PermValue::Own {
        qb.push(" AND d.owner_id = ");
        qb.push_bind(actor_id);
    }
    let row = qb.build().fetch_one(pool).await.map_err(db_err)?;
    Ok(DrawingCounts {
        final_count: final_c.max(0) as usize,
        in_progress: Some(row.try_get::<i64, _>("total").map_err(db_err)?.max(0) as usize),
        rejected: Some(row.try_get::<i64, _>("rejected").map_err(db_err)?.max(0) as usize),
    })
}

async fn fetch_releases(
    pool: &PgPool,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
) -> Result<Vec<(DateTime<Utc>, bool)>, AppError> {
    let rows = sqlx::query(
        r#"
        SELECT r.completed_at, (d.source = 'legacy' AND r.cycle = 0) AS legacy
        FROM drawing_revisions r
        INNER JOIN drawings d ON d.id = r.drawing_id
        WHERE d.voided_at IS NULL
          AND r.completed_at IS NOT NULL
          AND r.completed_at >= $1
          AND r.completed_at < $2
        "#,
    )
    .bind(from)
    .bind(to)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    rows.into_iter()
        .map(|r| Ok((r.try_get("completed_at")?, r.try_get("legacy")?)))
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)
}

struct RecentRelease {
    id: String,
    number: Option<String>,
    title: Option<String>,
    source: String,
    released_at: DateTime<Utc>,
    revision_no: String,
    cycle: i32,
}

async fn fetch_recent_releases(pool: &PgPool, limit: i64) -> Result<Vec<RecentRelease>, AppError> {
    let rows = sqlx::query(
        r#"
        SELECT d.id, d.number, d.title, d.source, d.released_at, r.revision_no, r.cycle
        FROM drawings d
        INNER JOIN drawing_revisions r ON r.id = d.released_revision_id
        WHERE d.voided_at IS NULL
          AND d.released_revision_id IS NOT NULL
          AND d.released_at IS NOT NULL
        ORDER BY d.released_at DESC, d.id DESC
        LIMIT $1
        "#,
    )
    .bind(limit)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    rows.into_iter()
        .map(|r| {
            Ok(RecentRelease {
                id: r.try_get("id")?,
                number: r.try_get("number")?,
                title: r.try_get("title")?,
                source: r.try_get("source")?,
                released_at: r.try_get("released_at")?,
                revision_no: r.try_get("revision_no")?,
                cycle: r.try_get("cycle")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_err)
}

pub async fn dashboard(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    year_opt: Option<i32>,
    people: Option<&[DirectoryPersonDto]>,
    now: DateTime<Utc>,
) -> Result<DrawingsDashboardDto, AppError> {
    let current_year = now.with_timezone(&wib_offset()).year();
    let year = year_opt.unwrap_or(current_year);
    if year < 2000 || year > current_year {
        return Err(AppError::bad_request("Tahun tidak valid."));
    }
    let (c, rels, recent, tasks) = tokio::try_join!(
        drawing_counts(pool, actor_id, role),
        fetch_releases(pool, year_start_wib(year), year_start_wib(year + 1)),
        fetch_recent_releases(pool, 6),
        list_tasks(pool, actor_id, role, people)
    )?;

    let mut series: Vec<DrawingsDashboardQuarterDto> = (1..=4)
        .map(|q| DrawingsDashboardQuarterDto {
            quarter: q,
            released: 0,
            legacy: 0,
        })
        .collect();
    for (completed_at, legacy) in rels {
        let month0 = completed_at.with_timezone(&wib_offset()).month0() as usize;
        if let Some(slot) = series.get_mut(month0 / 3) {
            if legacy {
                slot.legacy += 1;
            } else {
                slot.released += 1;
            }
        }
    }
    let viewer_only = c.in_progress.is_none();
    let task_len = tasks.len();
    Ok(DrawingsDashboardDto {
        year,
        current_year,
        final_count: c.final_count,
        in_progress: c.in_progress,
        waiting: if viewer_only { None } else { Some(task_len) },
        rejected: c.rejected,
        series,
        recent: recent
            .into_iter()
            .map(|r| DrawingsDashboardRecentDto {
                id: r.id,
                number: r.number,
                title: r.title,
                revision_no: r.revision_no,
                released_at: iso(r.released_at),
                legacy: r.source == "legacy" && r.cycle == 0,
            })
            .collect(),
        tasks: task_len,
    })
}

struct WibWeek {
    start: String,
    start_at: DateTime<Utc>,
    end_at: DateTime<Utc>,
}

fn wib_week_starts(now: DateTime<Utc>, count: usize) -> Vec<WibWeek> {
    let local = now.with_timezone(&wib_offset()).date_naive();
    let days_from_monday = local.weekday().num_days_from_monday() as i64;
    let current_monday = local - ChronoDuration::days(days_from_monday);
    (0..count)
        .map(|i| {
            let weeks_ago = (count - 1 - i) as i64;
            let monday = current_monday - ChronoDuration::days(weeks_ago * 7);
            let start_at = wib_offset()
                .from_local_datetime(&monday.and_hms_opt(0, 0, 0).unwrap())
                .unwrap()
                .with_timezone(&Utc);
            WibWeek {
                start: monday.format("%Y-%m-%d").to_string(),
                start_at,
                end_at: start_at + ChronoDuration::days(7),
            }
        })
        .collect()
}

pub async fn portal_summary(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    people: Option<&[DirectoryPersonDto]>,
    briefing: bool,
    now: DateTime<Utc>,
) -> Result<Value, AppError> {
    let weeks = if briefing {
        Vec::new()
    } else {
        wib_week_starts(now, 12)
    };
    let req_scopes = request_scopes(role);
    let has_mine_req = req_scopes.contains(&"mine");

    let (c, rels, recent, tasks, open_requests) = tokio::try_join!(
        drawing_counts(pool, actor_id, role),
        async {
            if let (Some(first), Some(last)) = (weeks.first(), weeks.last()) {
                let end = (now + ChronoDuration::seconds(60)).min(last.end_at);
                fetch_releases(pool, first.start_at, end).await
            } else {
                Ok(Vec::new())
            }
        },
        fetch_recent_releases(pool, 5),
        list_tasks(pool, actor_id, role, people),
        async {
            if has_mine_req {
                sqlx::query_scalar::<_, i64>(
                    r#"
                    SELECT COUNT(*)::bigint
                    FROM drawing_requests
                    WHERE requester_id = $1 AND status <> 'closed' AND status <> 'review_rejected'
                    "#,
                )
                .bind(actor_id)
                .fetch_one(pool)
                .await
                .map(|n| n.max(0) as usize)
                .map_err(db_err)
            } else {
                Ok(0)
            }
        }
    )?;

    let week_counts: Vec<Value> = weeks
        .iter()
        .map(|w| {
            let count = rels
                .iter()
                .filter(|(ts, _)| *ts >= w.start_at && *ts < w.end_at)
                .count();
            json!({ "start": w.start, "count": count })
        })
        .collect();

    let total = c.final_count + c.in_progress.unwrap_or(0);
    let mut metrics = Vec::new();
    if let Some(wip) = c.in_progress {
        metrics.push(json!({
            "key": "wip",
            "label": "Dalam proses",
            "value": wip,
            "href": "/drawings/library",
            "tone": "neutral",
        }));
        metrics.push(json!({
            "key": "tasks",
            "label": "Menunggu tindakan",
            "value": tasks.len(),
            "href": "/drawings/tasks",
            "tone": if !tasks.is_empty() { "warning" } else { "neutral" },
        }));
    } else if has_mine_req {
        metrics.push(json!({
            "key": "requests",
            "label": "Request aktif",
            "value": open_requests,
            "href": "/drawings/requests",
        }));
    }

    let group = json!({
        "key": "drawings",
        "label": "Drawing perlu tindakan",
        "unit": "drawing",
    });
    let mut attention = Vec::new();
    if let Some(rej) = c.rejected
        && rej > 0
    {
        attention.push(json!({
            "key": "rejected",
            "group": group,
            "label": "Revisi ditolak perlu diperbaiki",
            "value": rej,
            "severity": "warning",
            "href": "/drawings/tasks",
            "context": "Revisi ditolak dalam cakupan Anda",
            "actionLabel": "Buka Tugas saya",
        }));
    }
    if !tasks.is_empty() {
        attention.push(json!({
            "key": "my-tasks",
            "group": { "key": "drawing-tasks", "label": "Tugas saya", "unit": "tugas" },
            "label": "Tugas menunggu tindakan Anda",
            "value": tasks.len(),
            "severity": "personal",
            "href": "/drawings/tasks",
            "context": "Antrean Drawing Control sesuai peran Anda",
            "actionLabel": "Buka Tugas saya",
        }));
    }
    let inactive = tasks
        .iter()
        .filter(|t| t.kind == "inactive_approver")
        .count();
    if inactive > 0 {
        attention.push(json!({
            "key": "inactive",
            "group": group,
            "label": "Engineer (Checker) / Approver tidak aktif",
            "value": inactive,
            "severity": "danger",
            "href": "/drawings/tasks",
            "context": "Penugasan pemeriksaan atau approval perlu diperbarui",
            "actionLabel": "Buka Tugas saya",
        }));
    }

    let caption = match c.in_progress {
        Some(wip) if wip > 0 => format!(
            "{} drawing sedang diproses dalam cakupan Anda",
            format_int_id(wip)
        ),
        _ if c.final_count == 0 => "Belum ada Released Drawing".to_string(),
        None => format!("{} Released Drawing berlaku", format_int_id(c.final_count)),
        Some(_) => "Tidak ada drawing dalam proses di cakupan Anda".to_string(),
    };

    let updated_at = recent
        .first()
        .map(|r| iso(r.released_at))
        .unwrap_or_else(|| iso(now));
    let health_caption = recent
        .first()
        .map(|r| format!("Rilis terakhir {}", format_wib_medium_short(r.released_at)))
        .unwrap_or_else(|| "Belum ada rilis".to_string());
    let can_tasks = can_draw(role, "tasks");
    let non_rej_wip = c
        .in_progress
        .map(|w| w.saturating_sub(c.rejected.unwrap_or(0)));

    let recent_json: Vec<Value> = recent
        .iter()
        .map(|r| {
            let title = r
                .title
                .as_deref()
                .filter(|s| !s.is_empty())
                .or(r.number.as_deref().filter(|s| !s.is_empty()))
                .unwrap_or("Drawing");
            let num = r.number.as_deref().unwrap_or("Drawing");
            json!({
                "id": r.id,
                "title": title,
                "meta": format!("{num} · Rev {}", r.revision_no),
                "at": iso(r.released_at),
                "href": format!("/drawings/library/{}", r.id),
            })
        })
        .collect();

    let mut payload = json!({
        "appId": "drawings",
        "updatedAt": updated_at,
        "headline": {
            "label": "Released Drawing",
            "value": c.final_count,
            "total": if total > 0 { total } else { c.final_count },
            "unit": "drawing",
            "caption": caption,
            "href": "/drawings/library",
        },
        "health": {
            "label": if can_tasks { "Tugas menunggu tindakan Anda" } else { "Tugas menunggu tindakan" },
            "value": if can_tasks { json!(tasks.len()) } else { Value::Null },
            "caption": health_caption,
            "metrics": [
                { "label": "Released", "value": c.final_count },
                { "label": "Dalam proses", "value": non_rej_wip },
                {
                    "label": "Ditolak",
                    "value": c.rejected,
                    "tone": if c.rejected.unwrap_or(0) > 0 { "warning" } else { "neutral" },
                },
            ],
        },
        "metrics": metrics.into_iter().take(2).collect::<Vec<_>>(),
        "attention": attention,
        "activity": { "unitSingular": "drawing", "weeks": week_counts },
        "recent": recent_json,
    });

    let action = if can_draw(role, "drawing.create") {
        Some(json!({ "label": "Buat drawing", "href": "/drawings/new", "icon": "plus" }))
    } else if can_draw(role, "request.create") {
        Some(
            json!({ "label": "Drawing Request", "href": "/drawings/requests/new", "icon": "drawing" }),
        )
    } else if can_tasks {
        Some(json!({
            "label": "Tugas saya",
            "href": "/drawings/tasks",
            "icon": "drawing",
            "context": format!("{} tugas", tasks.len()),
        }))
    } else {
        None
    };
    if let (Some(act), Some(obj)) = (action, payload.as_object_mut()) {
        obj.insert("action".into(), act);
    }
    Ok(payload)
}

pub async fn portal_trend(
    pool: &PgPool,
    now: DateTime<Utc>,
) -> Result<DrawingsPortalTrendDto, AppError> {
    let year = now.with_timezone(&wib_offset()).year();
    let dates: Vec<String> = [1, 4, 7, 10]
        .into_iter()
        .map(|m| format!("{year}-{m:02}-01"))
        .collect();
    let rels = fetch_releases(pool, year_start_wib(year), now).await?;
    let series = [
        (false, "released", "Released Drawing"),
        (true, "legacy", "Legacy Drawing"),
    ]
    .into_iter()
    .map(|(legacy, key, label)| {
        let values = (0..4usize)
            .map(|q| {
                rels.iter()
                    .filter(|(ts, is_leg)| {
                        *is_leg == legacy
                            && (ts.with_timezone(&wib_offset()).month0() as usize / 3) == q
                    })
                    .count()
            })
            .collect();
        DrawingsTrendSeriesDto {
            key: key.to_string(),
            label: label.to_string(),
            values,
        }
    })
    .collect();
    Ok(DrawingsPortalTrendDto {
        dates,
        unit: "drawing".to_string(),
        series,
    })
}

pub async fn discovery(
    pool: &PgPool,
    meili: &MeiliQueryCtx<'_>,
    actor_id: &str,
    role: &str,
    q: &str,
    scope_raw: Option<&str>,
    limit_raw: Option<i64>,
) -> Result<DrawingsDiscoveryDto, AppError> {
    let scope_filter = match scope_raw.filter(|s| !s.is_empty()) {
        Some("drawing") => Some("drawing"),
        Some("request") => Some("request"),
        Some(_) => return Err(AppError::bad_request("Scope pencarian tidak valid.")),
        None => None,
    };
    let term: String = q.trim().chars().take(60).collect();
    if term.chars().count() < 2 {
        return Ok(DrawingsDiscoveryDto {
            drawings: Vec::new(),
            requests: Vec::new(),
        });
    }
    let clamped = limit_raw
        .map(|v| v.clamp(1, 15) as usize)
        .unwrap_or(if scope_filter.is_some() { 15 } else { 8 });
    let scopes = request_scopes(role);
    let include_drawings = scope_filter.is_none() || scope_filter == Some("drawing");
    let include_requests =
        (scope_filter.is_none() || scope_filter == Some("request")) && !scopes.is_empty();
    let req_limit = if scope_filter == Some("request") {
        clamped
    } else {
        5
    };

    let meili_drawings = if include_drawings {
        let filter = drawings_visibility_filter(
            actor_id,
            role,
            &DrawingsFilterOpts {
                tab: Some(DrawingsFilterTab::Discovery),
                ..Default::default()
            },
        )?;
        meili_search_ids(
            pool,
            meili,
            "drawing",
            IDX_DRAWINGS,
            &term,
            Some(filter),
            clamped,
        )
        .await?
    } else {
        Some(Vec::new())
    };
    let meili_requests = if include_requests {
        let filter = drawing_requests_visibility_filter(actor_id, role, Some("discovery"), None)?;
        meili_search_ids(
            pool,
            meili,
            "request",
            IDX_DRAWING_REQUESTS,
            &term,
            filter,
            req_limit,
        )
        .await?
    } else {
        Some(Vec::new())
    };

    let wip = drawings_permission(role, "wip.read");
    let found_drawings = if !include_drawings {
        Vec::new()
    } else if let Some(ids) = meili_drawings {
        if ids.is_empty() {
            Vec::new()
        } else {
            let mut qb = QueryBuilder::<Postgres>::new(
                r#"SELECT d.id, d.number, d.title, d.hac, disc.name AS discipline_name,
                          d.work_status, (d.released_revision_id IS NOT NULL) AS has_released
                   FROM drawings d
                   LEFT JOIN disciplines disc ON disc.id = d.discipline_id
                   WHERE d.voided_at IS NULL AND d.id = ANY("#,
            );
            qb.push_bind(ids.clone());
            qb.push(")");
            if wip == PermValue::Own {
                qb.push(" AND (d.released_revision_id IS NOT NULL OR d.owner_id = ");
                qb.push_bind(actor_id);
                qb.push(")");
            } else if wip == PermValue::False {
                qb.push(" AND d.released_revision_id IS NOT NULL");
            }
            let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
            let rank: HashMap<&str, usize> = ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            let mut list: Vec<(usize, DiscoveryDrawingDto)> = rows
                .into_iter()
                .map(|r| {
                    let id: String = r.try_get("id")?;
                    let pos = rank.get(id.as_str()).copied().unwrap_or(9999);
                    Ok((
                        pos,
                        DiscoveryDrawingDto {
                            id,
                            number: r.try_get("number")?,
                            title: r.try_get("title")?,
                            hac: r.try_get("hac")?,
                            discipline_name: r.try_get("discipline_name")?,
                            work_status: r.try_get("work_status")?,
                            has_released: r.try_get("has_released")?,
                            other_hacs: Vec::new(),
                        },
                    ))
                })
                .collect::<Result<Vec<_>, sqlx::Error>>()
                .map_err(db_err)?;
            list.sort_by_key(|(pos, _)| *pos);
            list.into_iter().map(|(_, d)| d).collect()
        }
    } else {
        let pattern = format!("%{}%", like_escape(&term));
        let mut qb = QueryBuilder::<Postgres>::new(
            r#"SELECT d.id, d.number, d.title, d.hac, disc.name AS discipline_name,
                      d.work_status, (d.released_revision_id IS NOT NULL) AS has_released
               FROM drawings d
               LEFT JOIN disciplines disc ON disc.id = d.discipline_id
               WHERE d.voided_at IS NULL
                 AND (d.search_text LIKE plant_fold("#,
        );
        qb.push_bind(pattern.clone());
        qb.push(") OR EXISTS (SELECT 1 FROM drawing_hacs dh WHERE dh.drawing_id = d.id AND dh.hac_search LIKE plant_fold(");
        qb.push_bind(pattern);
        qb.push(")))");
        if wip == PermValue::Own {
            qb.push(" AND (d.released_revision_id IS NOT NULL OR d.owner_id = ");
            qb.push_bind(actor_id);
            qb.push(")");
        } else if wip == PermValue::False {
            qb.push(" AND d.released_revision_id IS NOT NULL");
        }
        qb.push(" ORDER BY d.updated_at DESC LIMIT ");
        qb.push_bind(clamped as i64);
        let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
        rows.into_iter()
            .map(|r| {
                Ok(DiscoveryDrawingDto {
                    id: r.try_get("id")?,
                    number: r.try_get("number")?,
                    title: r.try_get("title")?,
                    hac: r.try_get("hac")?,
                    discipline_name: r.try_get("discipline_name")?,
                    work_status: r.try_get("work_status")?,
                    has_released: r.try_get("has_released")?,
                    other_hacs: Vec::new(),
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()
            .map_err(db_err)?
    };

    let drawing_ids: Vec<String> = found_drawings.iter().map(|d| d.id.clone()).collect();
    let other_map = other_hacs_of(pool, &drawing_ids).await?;
    let drawings_out: Vec<DiscoveryDrawingDto> = found_drawings
        .into_iter()
        .map(|mut d| {
            d.other_hacs = other_map.get(&d.id).cloned().unwrap_or_default();
            d
        })
        .collect();

    let requests_out = if !include_requests {
        Vec::new()
    } else if let Some(ids) = meili_requests {
        if ids.is_empty() {
            Vec::new()
        } else {
            let mut qb = QueryBuilder::<Postgres>::new(
                "SELECT id, number, hac, description, status, requester_name FROM drawing_requests WHERE id = ANY(",
            );
            qb.push_bind(ids.clone());
            qb.push(")");
            if !scopes.contains(&"all") {
                if scopes.contains(&"assigned") {
                    qb.push(" AND (requester_id = ");
                    qb.push_bind(actor_id);
                    qb.push(" OR drafter_id = ");
                    qb.push_bind(actor_id);
                    qb.push(")");
                } else {
                    qb.push(" AND requester_id = ");
                    qb.push_bind(actor_id);
                }
            }
            let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
            let rank: HashMap<&str, usize> = ids
                .iter()
                .enumerate()
                .map(|(i, id)| (id.as_str(), i))
                .collect();
            let mut list: Vec<(usize, DiscoveryRequestDto)> = rows
                .into_iter()
                .map(|r| {
                    let id: String = r.try_get("id")?;
                    let pos = rank.get(id.as_str()).copied().unwrap_or(9999);
                    Ok((
                        pos,
                        DiscoveryRequestDto {
                            id,
                            number: r.try_get("number")?,
                            hac: r.try_get("hac")?,
                            description: r.try_get("description")?,
                            status: r.try_get("status")?,
                            requester_name: r.try_get("requester_name")?,
                        },
                    ))
                })
                .collect::<Result<Vec<_>, sqlx::Error>>()
                .map_err(db_err)?;
            list.sort_by_key(|(pos, _)| *pos);
            list.into_iter().map(|(_, d)| d).collect()
        }
    } else {
        let pattern = format!("%{}%", like_escape(&term.to_uppercase()));
        let mut qb = QueryBuilder::<Postgres>::new(
            "SELECT id, number, hac, description, status, requester_name FROM drawing_requests WHERE number LIKE ",
        );
        qb.push_bind(pattern);
        if !scopes.contains(&"all") {
            if scopes.contains(&"assigned") {
                qb.push(" AND (requester_id = ");
                qb.push_bind(actor_id);
                qb.push(" OR drafter_id = ");
                qb.push_bind(actor_id);
                qb.push(")");
            } else {
                qb.push(" AND requester_id = ");
                qb.push_bind(actor_id);
            }
        }
        qb.push(" ORDER BY updated_at DESC LIMIT ");
        qb.push_bind(req_limit as i64);
        let rows = qb.build().fetch_all(pool).await.map_err(db_err)?;
        rows.into_iter()
            .map(|r| {
                Ok(DiscoveryRequestDto {
                    id: r.try_get("id")?,
                    number: r.try_get("number")?,
                    hac: r.try_get("hac")?,
                    description: r.try_get("description")?,
                    status: r.try_get("status")?,
                    requester_name: r.try_get("requester_name")?,
                })
            })
            .collect::<Result<Vec<_>, sqlx::Error>>()
            .map_err(db_err)?
    };

    Ok(DrawingsDiscoveryDto {
        drawings: drawings_out,
        requests: requests_out,
    })
}

/// Compact revision context for the full PDF viewer SSR page (`/drawings/view/[revisionId]`).
/// Uses the exact same visibility rules as `revision_file`.
pub async fn revision_context(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    revision_id: &str,
) -> Result<crate::models::RevisionContextDto, AppError> {
    if !can_draw(role, "read") {
        return Err(AppError::forbidden(
            "Akses Drawing Control belum diberikan.",
            "FORBIDDEN",
        ));
    }
    if !is_uuid(revision_id) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT r.drawing_id, r.revision_no, r.status, r.working_file_id, r.issued_file_id,
               d.number, d.title, d.owner_id, d.voided_at, d.released_revision_id
        FROM drawing_revisions r
        JOIN drawings d ON d.id = r.drawing_id
        WHERE r.id = $1
        "#,
    )
    .bind(revision_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    let Some(row) = row else {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    };
    let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
    let voided_at: Option<DateTime<Utc>> = row.try_get("voided_at").map_err(db_err)?;
    let released_rev_id: Option<String> = row.try_get("released_revision_id").map_err(db_err)?;
    if !can_see_revision(
        actor_id,
        role,
        &owner_id,
        voided_at.is_some(),
        released_rev_id.as_deref(),
        revision_id,
    ) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let issued_file_id: Option<String> = row.try_get("issued_file_id").map_err(db_err)?;
    let working_file_id: Option<String> = row.try_get("working_file_id").map_err(db_err)?;

    Ok(crate::models::RevisionContextDto {
        drawing_id: row.try_get("drawing_id").map_err(db_err)?,
        number: row.try_get("number").map_err(db_err)?,
        title: row.try_get("title").map_err(db_err)?,
        revision_no: row.try_get("revision_no").map_err(db_err)?,
        status: row.try_get("status").map_err(db_err)?,
        voided: voided_at.is_some(),
        has_file: issued_file_id.is_some() || working_file_id.is_some(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn standardized_labels_and_permissions_match_agents_md() {
        assert_eq!(
            revision_status_label("waiting_check"),
            "Menunggu Draft Review"
        );
        assert_eq!(
            revision_status_label("waiting_approval_1"),
            "Menunggu Technical Check"
        );
        assert_eq!(
            revision_status_label("waiting_approval_2"),
            "Menunggu Approval"
        );
        assert_eq!(revision_status_label("completed"), "Released");
        assert_eq!(
            request_status_label("review_rejected"),
            "Ditolak Drafting SPV"
        );

        let nav_drafter = drawings_navigation("drafter");
        assert!(nav_drafter.iter().any(|n| n.label == "Buat drawing"));
        assert!(!nav_drafter.iter().any(|n| n.label == "Unggah Legacy"));

        let nav_leader = drawings_navigation("leader");
        assert!(nav_leader.iter().any(|n| n.label == "Unggah Legacy"));
        assert!(!nav_leader.iter().any(|n| n.label == "Audit"));
    }

    #[test]
    fn cursor_and_wib_formatting_match_contracts() {
        let dt = DateTime::parse_from_rfc3339("2026-12-23T07:30:00.000Z")
            .unwrap()
            .with_timezone(&Utc);
        assert_eq!(format_wib_medium_short(dt), "23 Des 2026, 14.30");

        let id = "11111111-1111-1111-1111-111111111111";
        let cur = encode_cursor(Some(dt), id);
        let (parsed_dt, parsed_id) = decode_cursor(Some(&cur)).unwrap().unwrap();
        assert_eq!(parsed_dt, dt);
        assert_eq!(parsed_id, id);

        // Search offset cursor survives PG fallback when q is active, but fails when q is empty.
        let search_cur = encode_search_cursor(50);
        assert_eq!(
            decode_fallback_cursor(Some(&search_cur), "REQ_01").unwrap(),
            FallbackCursor::SearchOffset(50)
        );
        assert!(decode_fallback_cursor(Some(&search_cur), "").is_err());
        assert_eq!(
            decode_fallback_cursor(Some(&cur), "REQ_01").unwrap(),
            FallbackCursor::Keyset(Some((dt, id.to_string())))
        );
        assert!(decode_fallback_cursor(Some("bad!"), "REQ_01").is_err());

        // LIKE escaping protects wildcard chars in fallback request search.
        assert_eq!(like_escape("REQ_01%\\x"), "REQ\\_01\\%\\\\x");
    }
}
