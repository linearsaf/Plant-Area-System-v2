//! Exhaustive Drawing Control approval state machine, validation helpers, idempotency,
//! audit logging, notifications, and batch search outbox matching `packages/contracts/src/drawings-*.ts`
//! and `packages/drawings-core/src/{support,notifications}.ts`.
use std::collections::{BTreeMap, HashSet};

use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::models::StampPlacementDto;
use crate::reads::{
    PermValue, can_draw, can_see_drawing, can_see_wip, drawings_permission, is_uuid,
};

pub const IMAGE_MAX_PER_ITEM: usize = 10;
pub const MAX_OTHER_HACS: usize = 60;

#[derive(Clone, Copy)]
pub struct DrawingActor<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub role: &'a str,
}

#[derive(Clone, Debug)]
pub struct ReplayOutcome {
    pub status: u16,
    pub body: Value,
    pub replayed: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RevisionStatus {
    Draft,
    WaitingCheck,
    CheckRejected,
    WaitingApproval1,
    Approval1Rejected,
    WaitingApproval2,
    Approval2Rejected,
    Completed,
    Obsolete,
    Cancelled,
}

impl RevisionStatus {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "draft" => Some(Self::Draft),
            "waiting_check" => Some(Self::WaitingCheck),
            "check_rejected" => Some(Self::CheckRejected),
            "waiting_approval_1" => Some(Self::WaitingApproval1),
            "approval_1_rejected" => Some(Self::Approval1Rejected),
            "waiting_approval_2" => Some(Self::WaitingApproval2),
            "approval_2_rejected" => Some(Self::Approval2Rejected),
            "completed" => Some(Self::Completed),
            "obsolete" => Some(Self::Obsolete),
            "cancelled" => Some(Self::Cancelled),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::WaitingCheck => "waiting_check",
            Self::CheckRejected => "check_rejected",
            Self::WaitingApproval1 => "waiting_approval_1",
            Self::Approval1Rejected => "approval_1_rejected",
            Self::WaitingApproval2 => "waiting_approval_2",
            Self::Approval2Rejected => "approval_2_rejected",
            Self::Completed => "completed",
            Self::Obsolete => "obsolete",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn is_editable(self) -> bool {
        matches!(
            self,
            Self::Draft | Self::CheckRejected | Self::Approval1Rejected | Self::Approval2Rejected
        )
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WorkflowAction {
    Submit,
    CheckApprove,
    CheckReject,
    L1Approve,
    L1Reject,
    L2Approve,
    L2Reject,
    Cancel,
}

/// Exhaustive state machine transition check matching `packages/contracts/src/drawings-workflow.ts`.
pub fn next_status(
    from: RevisionStatus,
    action: WorkflowAction,
    has_l2: bool,
) -> Result<RevisionStatus, AppError> {
    let to = match (from, action) {
        (
            RevisionStatus::Draft
            | RevisionStatus::CheckRejected
            | RevisionStatus::Approval1Rejected
            | RevisionStatus::Approval2Rejected,
            WorkflowAction::Submit,
        ) => Some(RevisionStatus::WaitingCheck),
        (RevisionStatus::WaitingCheck, WorkflowAction::CheckApprove) => {
            Some(RevisionStatus::WaitingApproval1)
        }
        (RevisionStatus::WaitingCheck, WorkflowAction::CheckReject) => {
            Some(RevisionStatus::CheckRejected)
        }
        (RevisionStatus::WaitingApproval1, WorkflowAction::L1Approve) => Some(if has_l2 {
            RevisionStatus::WaitingApproval2
        } else {
            RevisionStatus::Completed
        }),
        (RevisionStatus::WaitingApproval1, WorkflowAction::L1Reject) => {
            Some(RevisionStatus::Approval1Rejected)
        }
        (RevisionStatus::WaitingApproval2, WorkflowAction::L2Approve) => {
            Some(RevisionStatus::Completed)
        }
        (RevisionStatus::WaitingApproval2, WorkflowAction::L2Reject) => {
            Some(RevisionStatus::Approval2Rejected)
        }
        (
            RevisionStatus::Draft
            | RevisionStatus::CheckRejected
            | RevisionStatus::Approval1Rejected
            | RevisionStatus::Approval2Rejected,
            WorkflowAction::Cancel,
        ) => Some(RevisionStatus::Cancelled),
        _ => None,
    };
    to.ok_or_else(|| {
        AppError::conflict_code(
            "Status revisi sudah berubah atau aksi ini tidak berlaku.",
            "INVALID_TRANSITION",
        )
    })
}

/// Computes the next revision number matching `nextRevisionNo` in `@plant/contracts`.
pub fn next_revision_no(current: &str) -> String {
    let value = current.trim();
    if !value.is_empty()
        && value.len() <= 19
        && value.bytes().all(|b| b.is_ascii_digit())
        && let Ok(n) = value.parse::<u128>()
    {
        return (n + 1).to_string();
    }
    let bytes = value.as_bytes();
    if bytes.len() == 1 && (matches!(bytes[0], b'A'..=b'Y' | b'a'..=b'y')) {
        return ((bytes[0] + 1) as char).to_string();
    }
    if let Some((prefix, suffix)) = value.rsplit_once('-')
        && !suffix.is_empty()
        && suffix.len() <= 6
        && suffix.bytes().all(|b| b.is_ascii_digit())
        && let Ok(n) = suffix.parse::<u64>()
    {
        let joined = format!("{prefix}-{}", n + 1);
        return joined.chars().take(20).collect();
    }
    let clipped: String = value.chars().take(18).collect();
    format!("{clipped}-1").chars().take(20).collect()
}

pub fn normalize_hac(value: &str) -> String {
    let upper = value.trim().to_ascii_uppercase();
    upper
        .strip_prefix("TQ.")
        .unwrap_or(&upper)
        .trim()
        .to_string()
}

pub fn clean_other_hacs(primary: &str, list: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for h in list {
        if !h.is_empty() && h != primary && seen.insert(h.as_str()) {
            out.push(h.clone());
        }
    }
    out
}

pub fn is_revision_no(value: &str) -> bool {
    let b = value.as_bytes();
    (1..=20).contains(&b.len())
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || *c == b'.' || *c == b'-')
}

pub fn is_idempotency_key(value: &str) -> bool {
    let b = value.as_bytes();
    (8..=128).contains(&b.len())
        && b.iter()
            .all(|c| c.is_ascii_alphanumeric() || matches!(*c, b'.' | b'_' | b':' | b'-'))
}

pub fn approval_level_label(level: i32) -> &'static str {
    match level {
        0 => "Draft Review",
        1 => "Technical Check",
        2 => "Approval",
        _ => "Approval",
    }
}

pub fn is_approver_role_for_level(level: i32, role: &str) -> bool {
    match level {
        1 => matches!(role, "approver" | "admin"),
        2 => matches!(role, "head" | "admin"),
        _ => false,
    }
}

pub fn maker_ids<'a>(
    owner_id: &'a str,
    created_by_id: &'a str,
    submitted_by_id: Option<&'a str>,
) -> HashSet<&'a str> {
    let mut set = HashSet::with_capacity(3);
    if !owner_id.is_empty() {
        set.insert(owner_id);
    }
    if !created_by_id.is_empty() {
        set.insert(created_by_id);
    }
    if let Some(sub) = submitted_by_id
        && !sub.is_empty()
    {
        set.insert(sub);
    }
    set
}

pub fn can_edit_drawing(
    actor: &DrawingActor<'_>,
    owner_id: &str,
    voided: bool,
    current_status: Option<&str>,
) -> bool {
    if voided {
        return false;
    }
    let Some(st) = current_status.and_then(RevisionStatus::parse) else {
        return false;
    };
    if !st.is_editable() {
        return false;
    }
    match drawings_permission(actor.role, "drawing.edit_submit") {
        PermValue::True => true,
        PermValue::Own => owner_id == actor.id,
        _ => false,
    }
}

pub fn can_void_drawing(
    actor: &DrawingActor<'_>,
    owner_id: &str,
    voided: bool,
    released: bool,
    ever_submitted: bool,
) -> bool {
    if voided {
        return false;
    }
    match drawings_permission(actor.role, "drawing.void") {
        PermValue::True => true,
        PermValue::OwnUnsubmitted => owner_id == actor.id && !ever_submitted && !released,
        _ => false,
    }
}

pub fn can_correct_drawing(actor: &DrawingActor<'_>, voided: bool, released: bool) -> bool {
    !voided && released && actor.role == "admin"
}

pub fn canonical_json(value: &Value) -> String {
    fn sort_val(v: &Value) -> Value {
        match v {
            Value::Array(arr) => Value::Array(arr.iter().map(sort_val).collect()),
            Value::Object(map) => {
                let ordered: BTreeMap<&String, Value> =
                    map.iter().map(|(k, val)| (k, sort_val(val))).collect();
                let mut out = serde_json::Map::with_capacity(ordered.len());
                for (k, val) in ordered {
                    out.insert(k.clone(), val);
                }
                Value::Object(out)
            }
            other => other.clone(),
        }
    }
    serde_json::to_string(&sort_val(value)).unwrap_or_default()
}

pub fn idempotency_hash(action: &str, payload: &Value) -> String {
    use sha2::{Digest, Sha256};
    let wrapped = json!({ "payload": payload });
    let mut hasher = Sha256::new();
    hasher.update(action.as_bytes());
    hasher.update(b"\0");
    hasher.update(canonical_json(&wrapped).as_bytes());
    hex::encode(hasher.finalize())
}

pub fn validate_idempotency_key(key: Option<&str>) -> Result<&str, AppError> {
    key.filter(|k| is_idempotency_key(k)).ok_or_else(|| {
        AppError::bad_request_code(
            "Idempotency-Key wajib, 8–128 karakter [A-Za-z0-9._:-].",
            "IDEMPOTENCY_KEY",
        )
    })
}

pub fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "drawings write failed");
    AppError::internal("Gagal menyimpan data Drawing Control.")
}

pub fn pg_unique_constraint(err: &sqlx::Error) -> Option<&str> {
    match err {
        sqlx::Error::Database(db) if db.code().as_deref() == Some("23505") => db.constraint(),
        _ => None,
    }
}

pub fn is_unique_violation(err: &sqlx::Error) -> bool {
    matches!(err, sqlx::Error::Database(db) if db.code().as_deref() == Some("23505"))
}

pub fn map_drawing_conflict(err: sqlx::Error) -> AppError {
    match pg_unique_constraint(&err) {
        Some("drawings_number_active_uq") => AppError::conflict_code(
            "Drawing No. sudah dipakai drawing lain yang aktif.",
            "DUPLICATE_NUMBER",
        ),
        Some("drawing_revisions_no_uq") => AppError::conflict_code(
            "Nomor revisi sudah dipakai pada drawing ini.",
            "DUPLICATE_REVISION",
        ),
        _ => db_err(err),
    }
}

pub async fn check_idempotency_replay(
    pool: &PgPool,
    actor_id: &str,
    key: &str,
    action: &str,
    hash: &str,
) -> Result<Option<ReplayOutcome>, AppError> {
    let row = sqlx::query(
        r#"
        SELECT payload_hash, action, status, response
        FROM drawing_idempotency
        WHERE actor_id = $1 AND request_key = $2
        LIMIT 1
        "#,
    )
    .bind(actor_id)
    .bind(key)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    let Some(r) = row else {
        return Ok(None);
    };
    let old_hash: String = r.try_get("payload_hash").map_err(db_err)?;
    let old_action: String = r.try_get("action").map_err(db_err)?;
    let status: i32 = r.try_get("status").map_err(db_err)?;
    let response_str: String = r.try_get("response").map_err(db_err)?;

    if old_hash != hash || old_action != action {
        return Err(AppError::conflict_code(
            "Idempotency-Key sudah dipakai untuk permintaan berbeda.",
            "IDEMPOTENCY_CONFLICT",
        ));
    }
    let body: Value = serde_json::from_str(&response_str)
        .map_err(|_| AppError::internal("Data replay idempotency tidak valid."))?;
    Ok(Some(ReplayOutcome {
        status: status.clamp(200, 599) as u16,
        body,
        replayed: true,
    }))
}

#[allow(clippy::too_many_arguments)]
pub async fn insert_idempotency(
    conn: &mut PgConnection,
    actor_id: &str,
    key: &str,
    hash: &str,
    action: &str,
    target_id: &str,
    status: u16,
    body: &Value,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO drawing_idempotency (id, actor_id, request_key, payload_hash, action, target_id, status, response, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        "#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(actor_id)
    .bind(key)
    .bind(hash)
    .bind(action)
    .bind(target_id)
    .bind(i32::from(status))
    .bind(body.to_string())
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn write_audit(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    action: &str,
    target_type: &str,
    target_id: &str,
    details: &Value,
    drawing_id: Option<&str>,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO drawing_audit (id, actor_id, actor_name, action, target_type, target_id, drawing_id, details, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        "#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(actor.id)
    .bind(actor.name)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(drawing_id)
    .bind(details.to_string())
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn notify_tx(
    conn: &mut PgConnection,
    actor_id: &str,
    recipient_id: &str,
    kind: &str,
    title: &str,
    body: &str,
    href: &str,
    source_key: &str,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    if recipient_id.is_empty() || recipient_id == actor_id {
        return Ok(());
    }
    let clip = |s: &str, max: usize| s.chars().take(max).collect::<String>();
    sqlx::query(
        r#"
        INSERT INTO drawing_notifications (id, recipient_id, kind, title, body, href, source_key, created_at)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        ON CONFLICT (source_key) DO NOTHING
        "#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(recipient_id)
    .bind(kind)
    .bind(clip(title, 200))
    .bind(clip(body, 500))
    .bind(clip(href, 300))
    .bind(clip(source_key, 191))
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

pub async fn enqueue_outbox_batch(
    conn: &mut PgConnection,
    items: &[(&str, &str, &str)],
) -> Result<(), sqlx::Error> {
    if items.is_empty() {
        return Ok(());
    }
    let entity_types: Vec<&str> = items.iter().map(|i| i.0).collect();
    let entity_ids: Vec<&str> = items.iter().map(|i| i.1).collect();
    let ops: Vec<&str> = items.iter().map(|i| i.2).collect();
    sqlx::query(
        "INSERT INTO search_outbox (entity_type, entity_id, op) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[])",
    )
    .bind(&entity_types)
    .bind(&entity_ids)
    .bind(&ops)
    .execute(conn)
    .await?;
    Ok(())
}

pub struct LockedDrawing {
    pub id: String,
    pub number: Option<String>,
    pub title: Option<String>,
    pub hac: String,
    pub discipline_id: Option<String>,
    pub description: String,
    pub owner_id: String,
    pub owner_name: String,
    pub current_revision_id: Option<String>,
    pub released_revision_id: Option<String>,
    pub ever_submitted: bool,
    pub request_id: Option<String>,
    pub voided_at: Option<DateTime<Utc>>,
    pub version: i32,
}

pub async fn lock_drawing(
    conn: &mut PgConnection,
    actor: &DrawingActor<'_>,
    drawing_id: &str,
    expected_version: Option<i32>,
    require_wip: bool,
) -> Result<LockedDrawing, Result<AppError, sqlx::Error>> {
    if !is_uuid(drawing_id) {
        return Err(Ok(AppError::not_found("Drawing tidak ditemukan.")));
    }
    let row = sqlx::query(
        r#"
        SELECT id, number, title, hac, discipline_id, description, owner_id, owner_name,
               current_revision_id, released_revision_id, ever_submitted, request_id, voided_at, version
        FROM drawings
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(drawing_id)
    .fetch_optional(conn)
    .await
    .map_err(Err)?;

    let Some(r) = row else {
        return Err(Ok(AppError::not_found("Drawing tidak ditemukan.")));
    };
    let d = LockedDrawing {
        id: r.try_get("id").map_err(Err)?,
        number: r.try_get("number").map_err(Err)?,
        title: r.try_get("title").map_err(Err)?,
        hac: r.try_get("hac").map_err(Err)?,
        discipline_id: r.try_get("discipline_id").map_err(Err)?,
        description: r.try_get("description").map_err(Err)?,
        owner_id: r.try_get("owner_id").map_err(Err)?,
        owner_name: r.try_get("owner_name").map_err(Err)?,
        current_revision_id: r.try_get("current_revision_id").map_err(Err)?,
        released_revision_id: r.try_get("released_revision_id").map_err(Err)?,
        ever_submitted: r.try_get("ever_submitted").map_err(Err)?,
        request_id: r.try_get("request_id").map_err(Err)?,
        voided_at: r.try_get("voided_at").map_err(Err)?,
        version: r.try_get("version").map_err(Err)?,
    };

    let visible = can_see_drawing(
        actor.id,
        actor.role,
        &d.owner_id,
        d.voided_at.is_some(),
        d.released_revision_id.is_some(),
    ) && (!require_wip || can_see_wip(actor.id, actor.role, &d.owner_id));
    if !visible {
        return Err(Ok(AppError::not_found("Drawing tidak ditemukan.")));
    }
    if let Some(ev) = expected_version
        && d.version != ev
    {
        return Err(Ok(AppError::conflict_code(
            "Data sudah diubah pengguna lain. Muat ulang lalu coba lagi.",
            "VERSION_CONFLICT",
        )));
    }
    Ok(d)
}

pub async fn require_active_discipline(
    conn: &mut PgConnection,
    discipline_id: &str,
) -> Result<(), Result<AppError, sqlx::Error>> {
    let row = sqlx::query("SELECT name, active FROM disciplines WHERE id = $1 FOR SHARE")
        .bind(discipline_id)
        .fetch_optional(conn)
        .await
        .map_err(Err)?;
    let Some(r) = row else {
        return Err(Ok(AppError::bad_request_code(
            "Discipline tidak ditemukan.",
            "VALIDATION",
        )));
    };
    let active: bool = r.try_get("active").map_err(Err)?;
    let name: String = r.try_get("name").map_err(Err)?;
    if !active {
        return Err(Ok(AppError::bad_request_code(
            format!("Discipline {name} sudah nonaktif dan tidak dapat dipilih."),
            "VALIDATION",
        )));
    }
    Ok(())
}

// --- Strict JSON parsing helpers matching Zod schemas in @plant/contracts ---

pub fn as_strict_object<'a>(
    raw: &'a Value,
    allowed: &[&str],
) -> Result<&'a Map<String, Value>, AppError> {
    let obj = raw
        .as_object()
        .ok_or_else(|| AppError::bad_request_code("Isian tidak valid.", "VALIDATION"))?;
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(AppError::bad_request_code(
                "Data berisi isian yang tidak dikenal.",
                "VALIDATION",
            ));
        }
    }
    Ok(obj)
}

pub fn req_trimmed(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
    min: usize,
    max: usize,
) -> Result<String, AppError> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| AppError::bad_request_code(format!("{label} wajib diisi."), "VALIDATION"))?;
    let len = s.chars().count();
    if len < min {
        return Err(AppError::bad_request_code(
            format!("{label} wajib diisi."),
            "VALIDATION",
        ));
    }
    if len > max {
        return Err(AppError::bad_request_code(
            format!("{label} maksimal {max} karakter."),
            "VALIDATION",
        ));
    }
    Ok(s.to_string())
}

pub fn opt_trimmed_default(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
    max: usize,
) -> Result<String, AppError> {
    match obj.get(key) {
        None => Ok(String::new()),
        Some(v) => {
            let s = v.as_str().map(str::trim).ok_or_else(|| {
                AppError::bad_request_code(format!("{label} tidak valid."), "VALIDATION")
            })?;
            if s.chars().count() > max {
                return Err(AppError::bad_request_code(
                    format!("{label} maksimal {max} karakter."),
                    "VALIDATION",
                ));
            }
            Ok(s.to_string())
        }
    }
}

pub fn opt_trimmed_present(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
    min: usize,
    max: usize,
) -> Result<Option<String>, AppError> {
    if !obj.contains_key(key) {
        return Ok(None);
    }
    req_trimmed(obj, key, label, min, max).map(Some)
}

pub fn req_hac(obj: &Map<String, Value>, key: &str) -> Result<String, AppError> {
    let raw = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request_code("HAC/SAC wajib diisi.", "VALIDATION"))?;
    let norm = normalize_hac(raw);
    let len = norm.chars().count();
    if len == 0 {
        return Err(AppError::bad_request_code(
            "HAC/SAC wajib diisi.",
            "VALIDATION",
        ));
    }
    if len > 40 {
        return Err(AppError::bad_request_code(
            "HAC/SAC maksimal 40 karakter.",
            "VALIDATION",
        ));
    }
    Ok(norm)
}

pub fn parse_other_hacs(
    obj: &Map<String, Value>,
    key: &str,
) -> Result<Option<Vec<String>>, AppError> {
    let Some(val) = obj.get(key) else {
        return Ok(None);
    };
    let arr = val
        .as_array()
        .ok_or_else(|| AppError::bad_request_code("HAC/SAC lain tidak valid.", "VALIDATION"))?;
    if arr.len() > MAX_OTHER_HACS {
        return Err(AppError::bad_request_code(
            format!("HAC/SAC lain maksimal {MAX_OTHER_HACS}."),
            "VALIDATION",
        ));
    }
    let mut out = Vec::with_capacity(arr.len());
    let mut seen = HashSet::new();
    for item in arr {
        let s = item
            .as_str()
            .ok_or_else(|| AppError::bad_request_code("HAC/SAC wajib diisi.", "VALIDATION"))?;
        let norm = normalize_hac(s);
        let len = norm.chars().count();
        if len == 0 {
            return Err(AppError::bad_request_code(
                "HAC/SAC wajib diisi.",
                "VALIDATION",
            ));
        }
        if len > 40 {
            return Err(AppError::bad_request_code(
                "HAC/SAC maksimal 40 karakter.",
                "VALIDATION",
            ));
        }
        if seen.insert(norm.clone()) {
            out.push(norm);
        }
    }
    Ok(Some(out))
}

pub fn req_uuid(obj: &Map<String, Value>, key: &str) -> Result<String, AppError> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request_code("ID tidak valid.", "VALIDATION"))?;
    if !is_uuid(s) {
        return Err(AppError::bad_request_code("ID tidak valid.", "VALIDATION"));
    }
    Ok(s.to_string())
}

pub fn opt_uuid(obj: &Map<String, Value>, key: &str) -> Result<Option<String>, AppError> {
    match obj.get(key) {
        None => Ok(None),
        Some(_) => req_uuid(obj, key).map(Some),
    }
}

pub fn opt_nullable_uuid(
    obj: &Map<String, Value>,
    key: &str,
) -> Result<Option<Option<String>>, AppError> {
    match obj.get(key) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(_) => req_uuid(obj, key).map(|id| Some(Some(id))),
    }
}

pub fn parse_uuid_array(
    obj: &Map<String, Value>,
    key: &str,
    max: usize,
    max_msg: &str,
) -> Result<Vec<String>, AppError> {
    let Some(val) = obj.get(key) else {
        return Ok(Vec::new());
    };
    let arr = val
        .as_array()
        .ok_or_else(|| AppError::bad_request_code("Daftar ID tidak valid.", "VALIDATION"))?;
    if arr.len() > max {
        return Err(AppError::bad_request_code(max_msg, "VALIDATION"));
    }
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .filter(|v| is_uuid(v))
            .ok_or_else(|| AppError::bad_request_code("ID tidak valid.", "VALIDATION"))?;
        out.push(s.to_string());
    }
    Ok(out)
}

pub fn req_version(obj: &Map<String, Value>, key: &str) -> Result<i32, AppError> {
    obj.get(key)
        .and_then(Value::as_i64)
        .and_then(|n| i32::try_from(n).ok())
        .filter(|&n| n >= 1)
        .ok_or_else(|| AppError::bad_request_code("Versi tidak valid.", "VALIDATION"))
}

pub fn req_revision_no(obj: &Map<String, Value>, key: &str) -> Result<String, AppError> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| {
            AppError::bad_request_code(
                "Nomor revisi 1–20 karakter: huruf, angka, titik atau tanda hubung.",
                "VALIDATION",
            )
        })?;
    if !is_revision_no(s) {
        return Err(AppError::bad_request_code(
            "Nomor revisi 1–20 karakter: huruf, angka, titik atau tanda hubung.",
            "VALIDATION",
        ));
    }
    Ok(s.to_string())
}

pub fn opt_nullable_stamp_placement(
    obj: &Map<String, Value>,
    key: &str,
) -> Result<Option<Option<StampPlacementDto>>, AppError> {
    match obj.get(key) {
        None => Ok(None),
        Some(Value::Null) => Ok(Some(None)),
        Some(v) => {
            let so = as_strict_object(v, &["x", "y", "scale"])?;
            let x = so
                .get("x")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && (0.0..=1.0).contains(n))
                .ok_or_else(|| {
                    AppError::bad_request_code("Posisi stamp tidak valid.", "VALIDATION")
                })?;
            let y = so
                .get("y")
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && (0.0..=1.0).contains(n))
                .ok_or_else(|| {
                    AppError::bad_request_code("Posisi stamp tidak valid.", "VALIDATION")
                })?;
            let scale = so
                .get("scale")
                .and_then(Value::as_str)
                .filter(|s| matches!(*s, "sm" | "md" | "lg"))
                .ok_or_else(|| {
                    AppError::bad_request_code("Ukuran stamp tidak valid.", "VALIDATION")
                })?;
            Ok(Some(Some(StampPlacementDto {
                x,
                y,
                scale: scale.to_string(),
            })))
        }
    }
}

pub fn require_draw_permission(
    actor: &DrawingActor<'_>,
    action: &str,
    msg: &str,
) -> Result<(), AppError> {
    if !can_draw(actor.role, action) {
        return Err(AppError::forbidden(msg, "FORBIDDEN"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exhaustive_approval_state_machine_matches_contracts() {
        use RevisionStatus::*;
        use WorkflowAction::*;

        for editable in [Draft, CheckRejected, Approval1Rejected, Approval2Rejected] {
            assert_eq!(next_status(editable, Submit, false).unwrap(), WaitingCheck);
            assert_eq!(next_status(editable, Cancel, false).unwrap(), Cancelled);
            assert!(next_status(editable, CheckApprove, false).is_err());
        }
        assert_eq!(
            next_status(WaitingCheck, CheckApprove, false).unwrap(),
            WaitingApproval1
        );
        assert_eq!(
            next_status(WaitingCheck, CheckReject, false).unwrap(),
            CheckRejected
        );
        assert_eq!(
            next_status(WaitingApproval1, L1Approve, true).unwrap(),
            WaitingApproval2
        );
        assert_eq!(
            next_status(WaitingApproval1, L1Approve, false).unwrap(),
            Completed
        );
        assert_eq!(
            next_status(WaitingApproval1, L1Reject, true).unwrap(),
            Approval1Rejected
        );
        assert_eq!(
            next_status(WaitingApproval2, L2Approve, true).unwrap(),
            Completed
        );
        assert_eq!(
            next_status(WaitingApproval2, L2Reject, true).unwrap(),
            Approval2Rejected
        );
        for terminal in [Completed, Obsolete, Cancelled] {
            assert!(next_status(terminal, Submit, false).is_err());
            assert!(next_status(terminal, Cancel, false).is_err());
        }
    }

    #[test]
    fn next_revision_hac_and_maker_helpers_match_ts() {
        assert_eq!(next_revision_no("0"), "1");
        assert_eq!(next_revision_no("9"), "10");
        assert_eq!(next_revision_no("A"), "B");
        assert_eq!(next_revision_no("Z"), "Z-1");
        assert_eq!(next_revision_no("RevA-2"), "RevA-3");

        assert_eq!(normalize_hac(" tq.452-bu1 "), "452-BU1");
        assert_eq!(
            clean_other_hacs(
                "452-BU1",
                &[
                    "452-BU1".into(),
                    "452-BU2".into(),
                    "452-BU2".into(),
                    "561-BF1".into()
                ]
            ),
            vec!["452-BU2".to_string(), "561-BF1".to_string()]
        );

        let m = maker_ids("owner-1", "creator-2", Some("sub-3"));
        assert!(m.contains("owner-1") && m.contains("creator-2") && m.contains("sub-3"));
        assert!(!m.contains("checker-4"));
    }
}
