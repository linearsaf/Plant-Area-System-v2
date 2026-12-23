//! Master data & Watchlist write operations for Compressed Air Supply:
//! Watchlist (create/update/close), Equipment (create/update/retire),
//! Thresholds (create), Relationships (link/end), and Meter Events (create).
//! Matches `packages/compressed-air-core/src/{watchlist,master}.ts`.
use chrono::{DateTime, Duration, NaiveDate, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::catalog::{
    area_label, cas_area, decimal_canonical, is_cas_area_id, is_uuid, iso, iso_opt,
    threshold_param_def, wib_date, wib_date_str, wib_day_range,
};
use crate::writes_support::{
    CasActor, IDEMPOTENCY_RACE_CODE, IdempotentOutcome, applies_on, as_strict_object,
    check_idempotency_replay, db_write_err, idempotency_hash, insert_idempotency, is_duplicate,
    lock_cas_areas, normalize_finding, normalize_sec, opt_date_field, opt_raw_str, opt_trimmed_str,
    parse_cas_decimal, past_time, req_date_field, req_nonneg_i32, req_pos_i32, req_trimmed_str,
    require_area, require_cas, resolve_idempotent_race, tristate_trimmed_str,
    validate_idempotency_key, validation_err, version_conflict, write_audit,
};

const WATCH_PARAMS: &[(&str, &[&str])] = &[
    ("pressure", &["vessel"]),
    ("output_c", &["compressor"]),
    ("element_outlet_c", &["compressor"]),
    ("running_hours", &["compressor"]),
    ("outlet_c", &["dryer"]),
    ("pdp_c", &["dryer"]),
    ("condensate", &["compressor", "dryer"]),
    ("other", &["compressor", "dryer", "vessel"]),
];

fn watch_param_kinds(parameter: &str) -> Option<&'static [&'static str]> {
    WATCH_PARAMS
        .iter()
        .find(|(p, _)| *p == parameter)
        .map(|(_, kinds)| *kinds)
}

fn watch_open_key(equipment_id: &str, parameter: &str, finding: &str) -> String {
    let mut h = Sha256::new();
    h.update(equipment_id.as_bytes());
    h.update([0u8]);
    h.update(parameter.as_bytes());
    h.update([0u8]);
    h.update(normalize_finding(finding).as_bytes());
    hex::encode(h.finalize())
}

struct WatchRow {
    id: String,
    equipment_id: String,
    area_id: String,
    parameter: String,
    finding: String,
    started_at: DateTime<Utc>,
    pic: String,
    recommended_action: Option<String>,
    condition: Option<String>,
    status: String,
    closed_at: Option<DateTime<Utc>>,
    close_reason: Option<String>,
    closed_by_name: Option<String>,
    source_ref: Option<String>,
    created_by_name: String,
    version: i32,
    updated_at: DateTime<Utc>,
}

impl WatchRow {
    fn from_row(r: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: r.try_get("id")?,
            equipment_id: r.try_get("equipment_id")?,
            area_id: r.try_get("area_id")?,
            parameter: r.try_get("parameter")?,
            finding: r.try_get("finding")?,
            started_at: r.try_get("started_at")?,
            pic: r.try_get("pic")?,
            recommended_action: r.try_get("recommended_action")?,
            condition: r.try_get("current_condition")?,
            status: r.try_get("status")?,
            closed_at: r.try_get("closed_at")?,
            close_reason: r.try_get("close_reason")?,
            closed_by_name: r.try_get("closed_by_name")?,
            source_ref: r.try_get("source_ref")?,
            created_by_name: r.try_get("created_by_name")?,
            version: r.try_get("version")?,
            updated_at: r.try_get("updated_at")?,
        })
    }

    fn to_view(&self, sec: &str) -> Value {
        let closed = self.closed_at.is_some();
        json!({
            "id": self.id,
            "equipmentId": self.equipment_id,
            "sec": sec,
            "areaId": self.area_id,
            "parameter": self.parameter,
            "finding": self.finding,
            "startedAt": iso(self.started_at),
            "pic": self.pic,
            "recommendedAction": self.recommended_action,
            "condition": self.condition,
            "status": if closed { "closed" } else { "open" },
            "closedAt": if closed { iso_opt(self.closed_at) } else { None },
            "closeReason": if closed { self.close_reason.clone() } else { None },
            "closedByName": if closed { self.closed_by_name.clone() } else { None },
            "sourceRef": self.source_ref,
            "createdByName": self.created_by_name,
            "version": self.version,
            "updatedAt": iso(self.updated_at),
        })
    }
}

fn watch_closed_error() -> AppError {
    AppError::conflict_code("Item Watchlist sudah ditutup.", "WATCH_CLOSED")
}

async fn find_watch_item(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
) -> Result<(WatchRow, String), AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Item Watchlist tidak ditemukan."));
    }
    let row = sqlx::query(
        "SELECT w.id, w.equipment_id, w.area_id, w.parameter, w.finding, w.started_at, \
                w.pic, w.recommended_action, w.current_condition, w.status, w.closed_at, \
                w.close_reason, w.closed_by_name, w.source_ref, w.created_by_name, w.version, \
                w.updated_at, e.display_sec \
         FROM cas_watchlist w \
         INNER JOIN cas_equipment e ON e.id = w.equipment_id \
         WHERE w.id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_write_err)?;
    let Some(row) = row else {
        return Err(AppError::not_found("Item Watchlist tidak ditemukan."));
    };
    let item = WatchRow::from_row(&row).map_err(db_write_err)?;
    let sec: String = row.try_get("display_sec").map_err(db_write_err)?;
    require_area(actor, &item.area_id, "Item Watchlist")?;
    Ok((item, sec))
}

async fn lock_open_watch(
    conn: &mut PgConnection,
    id: &str,
    expected_version: i32,
) -> Result<WatchRow, AppError> {
    let row = sqlx::query(
        "SELECT id, equipment_id, area_id, parameter, finding, started_at, \
                pic, recommended_action, current_condition, status, closed_at, \
                close_reason, closed_by_name, source_ref, created_by_name, version, updated_at \
         FROM cas_watchlist WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(db_write_err)?;
    let Some(row) = row else {
        return Err(watch_closed_error());
    };
    let locked = WatchRow::from_row(&row).map_err(db_write_err)?;
    if locked.status != "open" {
        return Err(watch_closed_error());
    }
    if locked.version != expected_version {
        return Err(version_conflict());
    }
    Ok(locked)
}

/// `POST /compressed-air/api/watchlist`
pub async fn create_watch(
    pool: &PgPool,
    actor: &CasActor<'_>,
    input: &Value,
    key: Option<&str>,
) -> Result<IdempotentOutcome, AppError> {
    require_cas(actor, "watch")?;
    let obj = as_strict_object(
        input,
        &[
            "equipmentId",
            "parameter",
            "finding",
            "startedAt",
            "pic",
            "recommendedAction",
            "condition",
            "sourceRef",
        ],
    )?;
    let equipment_id = req_trimmed_str(
        obj,
        "equipmentId",
        1,
        36,
        "Isian equipmentId tidak valid.",
        "equipmentId",
    )?;
    let parameter = obj
        .get("parameter")
        .and_then(Value::as_str)
        .filter(|p| watch_param_kinds(p).is_some())
        .ok_or_else(|| validation_err("Isian parameter tidak valid."))?
        .to_string();
    let finding = req_trimmed_str(obj, "finding", 1, 500, "Temuan wajib diisi.", "finding")?;
    let started_at_raw = opt_raw_str(obj, "startedAt", 40, "startedAt")?;
    let pic = req_trimmed_str(obj, "pic", 1, 100, "PIC wajib diisi.", "pic")?;
    let recommended_action = opt_trimmed_str(obj, "recommendedAction", 500, "recommendedAction")?;
    let condition = opt_trimmed_str(obj, "condition", 500, "condition")?;
    let source_ref = opt_raw_str(obj, "sourceRef", 36, "sourceRef")?.filter(|s| !s.is_empty());

    let unit_row = if is_uuid(&equipment_id) {
        sqlx::query("SELECT id, area_id, display_sec, kind FROM cas_equipment WHERE id = $1")
            .bind(&equipment_id)
            .fetch_optional(pool)
            .await
            .map_err(db_write_err)?
    } else {
        None
    };
    let Some(unit_row) = unit_row else {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    };
    let area_id: String = unit_row.try_get("area_id").map_err(db_write_err)?;
    let display_sec: String = unit_row.try_get("display_sec").map_err(db_write_err)?;
    let kind: String = unit_row.try_get("kind").map_err(db_write_err)?;
    require_area(actor, &area_id, "Aset")?;
    let allowed_kinds = watch_param_kinds(&parameter).unwrap();
    if !allowed_kinds.contains(&kind.as_str()) {
        return Err(AppError::bad_request(
            "Parameter tidak berlaku untuk jenis aset ini.",
        ));
    }

    let now = Utc::now();
    let started_at = past_time(started_at_raw.as_deref(), "Waktu mulai", now)?;

    let key = validate_idempotency_key(key)?;
    let hash = idempotency_hash("watch.create", input);
    if let Some(replayed) =
        check_idempotency_replay(pool, actor.id, key, "watch.create", &hash).await?
    {
        return Ok(replayed);
    }

    let res = create_watch_tx(
        pool,
        actor,
        &equipment_id,
        &area_id,
        &display_sec,
        &parameter,
        &finding,
        started_at,
        &pic,
        recommended_action.as_deref(),
        condition.as_deref(),
        source_ref.as_deref(),
        now,
        key,
        &hash,
    )
    .await;
    match res {
        Ok(o) => Ok(o),
        Err(e) => resolve_idempotent_race(pool, e, actor.id, key, "watch.create", &hash).await,
    }
}

#[allow(clippy::too_many_arguments)]
async fn create_watch_tx(
    pool: &PgPool,
    actor: &CasActor<'_>,
    equipment_id: &str,
    area_id: &str,
    display_sec: &str,
    parameter: &str,
    finding: &str,
    started_at: DateTime<Utc>,
    pic: &str,
    recommended_action: Option<&str>,
    condition: Option<&str>,
    source_ref: Option<&str>,
    now: DateTime<Utc>,
    key: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    if let Some(src) = source_ref {
        lock_cas_areas(&mut tx, &[area_id.to_string()]).await?;
        let found: Option<String> = sqlx::query_scalar(
            "SELECT r.id FROM cas_readings r \
             INNER JOIN cas_sessions s ON s.id = r.session_id \
             WHERE r.id = $1 AND r.equipment_id = $2 AND s.status = 'submitted'",
        )
        .bind(src)
        .bind(equipment_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_write_err)?;
        if found.is_none() {
            return Err(AppError::not_found(
                "Bacaan sumber Watchlist tidak ditemukan.",
            ));
        }
    }

    let id = Uuid::new_v4().to_string();
    let open_key = watch_open_key(equipment_id, parameter, finding);
    let ins = sqlx::query(
        "INSERT INTO cas_watchlist \
         (id, equipment_id, area_id, parameter, finding, started_at, pic, recommended_action, \
          current_condition, status, source_ref, open_key, created_by_id, created_by_name, \
          version, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'open', $10, $11, $12, $13, 1, $14, $14)",
    )
    .bind(&id)
    .bind(equipment_id)
    .bind(area_id)
    .bind(parameter)
    .bind(finding)
    .bind(started_at)
    .bind(pic)
    .bind(recommended_action)
    .bind(condition)
    .bind(source_ref)
    .bind(&open_key)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *tx)
    .await;
    if let Err(e) = ins {
        if is_duplicate(&e, "cas_watchlist_open_uq") {
            return Err(AppError::conflict_code(
                "Temuan yang sama masih terbuka di Watchlist.",
                "WATCH_DUPLICATE",
            ));
        }
        return Err(db_write_err(e));
    }

    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "watch.created",
        "watchlist",
        &id,
        Some(area_id),
        &json!({
            "sec": display_sec,
            "parameter": parameter,
            "finding": finding,
            "pic": pic,
            "sourceRef": source_ref,
        }),
        now,
    )
    .await?;

    let item = WatchRow {
        id: id.clone(),
        equipment_id: equipment_id.to_string(),
        area_id: area_id.to_string(),
        parameter: parameter.to_string(),
        finding: finding.to_string(),
        started_at,
        pic: pic.to_string(),
        recommended_action: recommended_action.map(ToString::to_string),
        condition: condition.map(ToString::to_string),
        status: "open".to_string(),
        closed_at: None,
        close_reason: None,
        closed_by_name: None,
        source_ref: source_ref.map(ToString::to_string),
        created_by_name: actor.name.to_string(),
        version: 1,
        updated_at: now,
    };
    let body = json!({ "item": item.to_view(display_sec) });
    if let Err(e) = insert_idempotency(
        &mut tx,
        actor.id,
        key,
        hash,
        "watch.create",
        &id,
        201,
        &body,
        now,
    )
    .await
    {
        if is_duplicate(&e, "cas_idempotency_actor_key_uq") {
            return Err(AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE));
        }
        return Err(db_write_err(e));
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(IdempotentOutcome {
        status: 201,
        body,
        replayed: false,
    })
}

/// `POST /compressed-air/api/watchlist/{id}/updates`
pub async fn add_watch_update(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
    key: Option<&str>,
) -> Result<IdempotentOutcome, AppError> {
    require_cas(actor, "watch")?;
    let (item, sec) = find_watch_item(pool, actor, id).await?;
    let obj = as_strict_object(input, &["note", "condition", "expectedVersion"])?;
    let note = req_trimmed_str(obj, "note", 1, 1000, "Catatan wajib diisi.", "note")?;
    let condition_patch = tristate_trimmed_str(obj, "condition", 500, "condition")?;
    let expected_version = req_nonneg_i32(obj, "expectedVersion")?;

    let key = validate_idempotency_key(key)?;
    let mut payload_for_hash = input.clone();
    if let Some(m) = payload_for_hash.as_object_mut() {
        m.insert("id".to_string(), Value::String(id.to_string()));
    }
    let hash = idempotency_hash("watch.update", &payload_for_hash);
    if let Some(replayed) =
        check_idempotency_replay(pool, actor.id, key, "watch.update", &hash).await?
    {
        return Ok(replayed);
    }

    let res = add_watch_update_tx(
        pool,
        actor,
        &item.id,
        &sec,
        &note,
        &condition_patch,
        expected_version,
        key,
        &hash,
    )
    .await;
    match res {
        Ok(o) => Ok(o),
        Err(e) => resolve_idempotent_race(pool, e, actor.id, key, "watch.update", &hash).await,
    }
}

#[allow(clippy::too_many_arguments)]
async fn add_watch_update_tx(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    sec: &str,
    note: &str,
    condition_patch: &Option<Option<String>>,
    expected_version: i32,
    key: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let locked = lock_open_watch(&mut tx, id, expected_version).await?;
    let now = Utc::now();
    let update_id = Uuid::new_v4().to_string();
    let update_cond = condition_patch.as_ref().and_then(|c| c.as_deref());
    let next_cond = match condition_patch {
        None => locked.condition.clone(),
        Some(c) => c.clone(),
    };
    let next_version = locked.version + 1;

    sqlx::query(
        "INSERT INTO cas_watchlist_updates (id, watchlist_id, note, current_condition, actor_id, actor_name, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(&update_id)
    .bind(&locked.id)
    .bind(note)
    .bind(update_cond)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    sqlx::query(
        "UPDATE cas_watchlist SET current_condition = $1, version = $2, updated_at = $3 WHERE id = $4",
    )
    .bind(&next_cond)
    .bind(next_version)
    .bind(now)
    .bind(&locked.id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "watch.updated",
        "watchlist",
        &locked.id,
        Some(&locked.area_id),
        &json!({
            "note": note,
            "before": { "condition": locked.condition },
            "after": { "condition": next_cond },
        }),
        now,
    )
    .await?;

    let mut next = locked;
    next.condition = next_cond;
    next.version = next_version;
    next.updated_at = now;
    let body = json!({
        "item": next.to_view(sec),
        "update": {
            "id": update_id,
            "note": note,
            "condition": update_cond,
            "actorName": actor.name,
            "createdAt": iso(now),
        },
    });
    if let Err(e) = insert_idempotency(
        &mut tx,
        actor.id,
        key,
        hash,
        "watch.update",
        &update_id,
        201,
        &body,
        now,
    )
    .await
    {
        if is_duplicate(&e, "cas_idempotency_actor_key_uq") {
            return Err(AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE));
        }
        return Err(db_write_err(e));
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(IdempotentOutcome {
        status: 201,
        body,
        replayed: false,
    })
}

/// `POST /compressed-air/api/watchlist/{id}/close`
pub async fn close_watch(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
    key: Option<&str>,
) -> Result<IdempotentOutcome, AppError> {
    require_cas(actor, "watch")?;
    let (item, sec) = find_watch_item(pool, actor, id).await?;
    let obj = as_strict_object(input, &["reason", "closedAt", "expectedVersion"])?;
    let reason = req_trimmed_str(
        obj,
        "reason",
        1,
        500,
        "Alasan penutupan wajib diisi.",
        "reason",
    )?;
    let closed_at_raw = opt_raw_str(obj, "closedAt", 40, "closedAt")?;
    let expected_version = req_nonneg_i32(obj, "expectedVersion")?;

    let closed_at = past_time(closed_at_raw.as_deref(), "Waktu tutup", Utc::now())?;
    if closed_at < item.started_at {
        return Err(AppError::bad_request(
            "Waktu tutup tidak boleh sebelum waktu mulai.",
        ));
    }

    let key = validate_idempotency_key(key)?;
    let mut payload_for_hash = input.clone();
    if let Some(m) = payload_for_hash.as_object_mut() {
        m.insert("id".to_string(), Value::String(id.to_string()));
    }
    let hash = idempotency_hash("watch.close", &payload_for_hash);
    if let Some(replayed) =
        check_idempotency_replay(pool, actor.id, key, "watch.close", &hash).await?
    {
        return Ok(replayed);
    }

    let res = close_watch_tx(
        pool,
        actor,
        &item.id,
        &sec,
        &reason,
        closed_at,
        expected_version,
        key,
        &hash,
    )
    .await;
    match res {
        Ok(o) => Ok(o),
        Err(e) => resolve_idempotent_race(pool, e, actor.id, key, "watch.close", &hash).await,
    }
}

#[allow(clippy::too_many_arguments)]
async fn close_watch_tx(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    sec: &str,
    reason: &str,
    closed_at: DateTime<Utc>,
    expected_version: i32,
    key: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let locked = lock_open_watch(&mut tx, id, expected_version).await?;
    let now = Utc::now();
    let next_version = locked.version + 1;

    sqlx::query(
        "UPDATE cas_watchlist \
         SET status = 'closed', closed_at = $1, close_reason = $2, closed_by_id = $3, \
             closed_by_name = $4, open_key = NULL, version = $5, updated_at = $6 \
         WHERE id = $7",
    )
    .bind(closed_at)
    .bind(reason)
    .bind(actor.id)
    .bind(actor.name)
    .bind(next_version)
    .bind(now)
    .bind(&locked.id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "watch.closed",
        "watchlist",
        &locked.id,
        Some(&locked.area_id),
        &json!({ "reason": reason, "closedAt": iso(closed_at) }),
        now,
    )
    .await?;

    let mut next = locked;
    next.status = "closed".to_string();
    next.closed_at = Some(closed_at);
    next.close_reason = Some(reason.to_string());
    next.closed_by_name = Some(actor.name.to_string());
    next.version = next_version;
    next.updated_at = now;
    let body = json!({ "item": next.to_view(sec) });
    if let Err(e) = insert_idempotency(
        &mut tx,
        actor.id,
        key,
        hash,
        "watch.close",
        id,
        200,
        &body,
        now,
    )
    .await
    {
        if is_duplicate(&e, "cas_idempotency_actor_key_uq") {
            return Err(AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE));
        }
        return Err(db_write_err(e));
    }
    tx.commit().await.map_err(db_write_err)?;
    Ok(IdempotentOutcome {
        status: 200,
        body,
        replayed: false,
    })
}

// ---------------------------------------------------------------------------
// Master Equipment
// ---------------------------------------------------------------------------

#[derive(Clone, Debug)]
struct EquipmentRow {
    id: String,
    area_id: String,
    display_sec: String,
    kind: String,
    name: Option<String>,
    manufacturer: Option<String>,
    model: Option<String>,
    serial: Option<String>,
    installed_on: Option<NaiveDate>,
    commissioned_on: Option<NaiveDate>,
    specs: Option<String>,
    host_asset_id: Option<String>,
    effective_from: NaiveDate,
    retired_on: Option<NaiveDate>,
    version: i32,
}

impl EquipmentRow {
    fn from_row(r: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: r.try_get("id")?,
            area_id: r.try_get("area_id")?,
            display_sec: r.try_get("display_sec")?,
            kind: r.try_get("kind")?,
            name: r.try_get("name")?,
            manufacturer: r.try_get("manufacturer")?,
            model: r.try_get("model")?,
            serial: r.try_get("serial")?,
            installed_on: r.try_get("installed_on")?,
            commissioned_on: r.try_get("commissioned_on")?,
            specs: r.try_get("specs")?,
            host_asset_id: r.try_get("host_asset_id")?,
            effective_from: r.try_get("effective_from")?,
            retired_on: r.try_get("retired_on")?,
            version: r.try_get("version")?,
        })
    }

    fn to_view(&self) -> Value {
        json!({
            "id": self.id,
            "areaId": self.area_id,
            "areaLabel": area_label(&self.area_id),
            "sec": self.display_sec,
            "kind": self.kind,
            "name": self.name,
            "manufacturer": self.manufacturer,
            "model": self.model,
            "serial": self.serial,
            "installedOn": self.installed_on.map(|d| d.format("%Y-%m-%d").to_string()),
            "commissionedOn": self.commissioned_on.map(|d| d.format("%Y-%m-%d").to_string()),
            "specs": self.specs,
            "hostAssetId": self.host_asset_id,
            "effectiveFrom": self.effective_from.format("%Y-%m-%d").to_string(),
            "retiredOn": self.retired_on.map(|d| d.format("%Y-%m-%d").to_string()),
            "version": self.version,
        })
    }
}

struct EquipmentMetadata {
    name: Option<String>,
    manufacturer: Option<String>,
    model: Option<String>,
    serial: Option<String>,
    installed_on: Option<NaiveDate>,
    commissioned_on: Option<NaiveDate>,
    specs: Option<String>,
    host_asset_id: Option<String>,
}

fn parse_metadata(obj: &Map<String, Value>) -> Result<EquipmentMetadata, AppError> {
    Ok(EquipmentMetadata {
        name: opt_trimmed_str(obj, "name", 120, "name")?,
        manufacturer: opt_trimmed_str(obj, "manufacturer", 120, "manufacturer")?,
        model: opt_trimmed_str(obj, "model", 120, "model")?,
        serial: opt_trimmed_str(obj, "serial", 120, "serial")?,
        installed_on: opt_date_field(obj, "installedOn", "Tanggal")?,
        commissioned_on: opt_date_field(obj, "commissionedOn", "Tanggal")?,
        specs: opt_trimmed_str(obj, "specs", 2000, "specs")?,
        host_asset_id: opt_trimmed_str(obj, "hostAssetId", 64, "hostAssetId")?,
    })
}

/// Validates `^[A-Za-z0-9]{2,6}-(CX|CP|AY|PV)\d{1,3}$` (case-insensitive) and returns equipment kind.
fn parse_sec_kind(sec: &str) -> Option<&'static str> {
    let trimmed = sec.trim();
    let (prefix, suffix) = trimmed.split_once('-')?;
    if !(2..=6).contains(&prefix.len()) || !prefix.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return None;
    }
    if suffix.len() < 3 || suffix.len() > 5 {
        return None;
    }
    let code = suffix[..2].to_ascii_uppercase();
    let digits = &suffix[2..];
    if !(1..=3).contains(&digits.len()) || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    match code.as_str() {
        "CX" | "CP" => Some("compressor"),
        "AY" => Some("dryer"),
        "PV" => Some("vessel"),
        _ => None,
    }
}

async fn unit_in_scope(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
) -> Result<EquipmentRow, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }
    let row = sqlx::query(
        "SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial, \
                installed_on, commissioned_on, specs, host_asset_id, effective_from, retired_on, version \
         FROM cas_equipment WHERE id = $1",
    )
    .bind(id)
    .fetch_optional(pool)
    .await
    .map_err(db_write_err)?;
    let Some(row) = row else {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    };
    let unit = EquipmentRow::from_row(&row).map_err(db_write_err)?;
    require_area(actor, &unit.area_id, "Aset")?;
    Ok(unit)
}

async fn lock_unit(
    conn: &mut PgConnection,
    actor: &CasActor<'_>,
    id: &str,
    expected_version: i32,
) -> Result<EquipmentRow, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    }
    let row = sqlx::query(
        "SELECT id, area_id, display_sec, kind, name, manufacturer, model, serial, \
                installed_on, commissioned_on, specs, host_asset_id, effective_from, retired_on, version \
         FROM cas_equipment WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(conn)
    .await
    .map_err(db_write_err)?;
    let Some(row) = row else {
        return Err(AppError::not_found("Aset tidak ditemukan."));
    };
    let unit = EquipmentRow::from_row(&row).map_err(db_write_err)?;
    require_area(actor, &unit.area_id, "Aset")?;
    if unit.version != expected_version {
        return Err(version_conflict());
    }
    Ok(unit)
}

async fn require_vessel_window(
    conn: &mut PgConnection,
    area_id: &str,
    from: NaiveDate,
    until: Option<NaiveDate>,
    exclude_id: Option<&str>,
) -> Result<(), AppError> {
    let overlap: Option<String> = sqlx::query_scalar(
        "SELECT id FROM cas_equipment \
         WHERE area_id = $1 AND kind = 'vessel' \
           AND (retired_on IS NULL OR retired_on > $2) \
           AND ($3::date IS NULL OR effective_from < $3) \
           AND ($4::varchar IS NULL OR id <> $4) \
         LIMIT 1",
    )
    .bind(area_id)
    .bind(from)
    .bind(until)
    .bind(exclude_id)
    .fetch_optional(conn)
    .await
    .map_err(db_write_err)?;
    if overlap.is_some() {
        return Err(AppError::conflict_code(
            "Tanggal berlaku pressure vessel bertumpang tindih dengan aset lain di area ini.",
            "VESSEL_OVERLAP",
        ));
    }
    Ok(())
}

async fn protect_reading_dates(
    conn: &mut PgConnection,
    equipment_id: &str,
    before: Option<NaiveDate>,
    from_or_after: Option<NaiveDate>,
) -> Result<(), AppError> {
    let found: Option<String> = sqlx::query_scalar(
        "SELECT r.id FROM cas_readings r \
         INNER JOIN cas_sessions s ON s.id = r.session_id \
         WHERE r.equipment_id = $1 AND s.status = 'submitted' \
           AND (($2::date IS NOT NULL AND s.business_date < $2) \
             OR ($3::date IS NOT NULL AND s.business_date >= $3)) \
         LIMIT 1",
    )
    .bind(equipment_id)
    .bind(before)
    .bind(from_or_after)
    .fetch_optional(conn)
    .await
    .map_err(db_write_err)?;
    if found.is_some() {
        return Err(AppError::conflict_code(
            "Perubahan tanggal akan mengeluarkan bacaan inspeksi yang sudah terkirim dari riwayat aset.",
            "EQUIPMENT_READING_DATES",
        ));
    }
    Ok(())
}

/// `POST /compressed-air/api/equipment`
pub async fn create_equipment(
    pool: &PgPool,
    actor: &CasActor<'_>,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(
        input,
        &[
            "areaId",
            "sec",
            "effectiveFrom",
            "name",
            "manufacturer",
            "model",
            "serial",
            "installedOn",
            "commissionedOn",
            "specs",
            "hostAssetId",
        ],
    )?;
    let area_id = obj
        .get("areaId")
        .and_then(Value::as_str)
        .ok_or_else(|| validation_err("Isian areaId tidak valid."))?
        .to_string();
    let sec_raw = obj
        .get("sec")
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| {
            validation_err("Format SEC harus seperti D31-CX1, D38-CP3 atau D31-PV10.")
        })?;
    let kind = parse_sec_kind(sec_raw).ok_or_else(|| {
        validation_err("Format SEC harus seperti D31-CX1, D38-CP3 atau D31-PV10.")
    })?;
    let effective_from = req_date_field(obj, "effectiveFrom", "Tanggal berlaku")?;
    let meta = parse_metadata(obj)?;

    if !is_cas_area_id(&area_id) {
        return Err(AppError::not_found("Area tidak ditemukan."));
    }
    require_area(actor, &area_id, "Area")?;
    let area_def =
        cas_area(&area_id).ok_or_else(|| AppError::not_found("Area tidak ditemukan."))?;
    if kind == "dryer" && !area_def.has_dryers {
        return Err(AppError::bad_request("Area ini tidak memiliki air dryer."));
    }

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    lock_cas_areas(&mut tx, std::slice::from_ref(&area_id)).await?;
    if kind == "vessel" {
        require_vessel_window(&mut tx, &area_id, effective_from, None, None).await?;
    }
    let top: Option<i32> =
        sqlx::query_scalar("SELECT MAX(sort_order) FROM cas_equipment WHERE area_id = $1")
            .bind(&area_id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_write_err)?;
    let now = Utc::now();
    let id = Uuid::new_v4().to_string();
    let sec_norm = normalize_sec(sec_raw);
    let ins = sqlx::query(
        "INSERT INTO cas_equipment \
         (id, area_id, sec, display_sec, kind, name, manufacturer, model, serial, \
          installed_on, commissioned_on, specs, host_asset_id, effective_from, retired_on, \
          sort_order, version, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, NULL, $15, 1, $16, $16)",
    )
    .bind(&id)
    .bind(&area_id)
    .bind(&sec_norm)
    .bind(sec_raw)
    .bind(kind)
    .bind(&meta.name)
    .bind(&meta.manufacturer)
    .bind(&meta.model)
    .bind(&meta.serial)
    .bind(meta.installed_on)
    .bind(meta.commissioned_on)
    .bind(&meta.specs)
    .bind(&meta.host_asset_id)
    .bind(effective_from)
    .bind(top.unwrap_or(0) + 1)
    .bind(now)
    .execute(&mut *tx)
    .await;
    if let Err(e) = ins {
        if is_duplicate(&e, "cas_equipment_sec_uq") {
            return Err(AppError::conflict_code(
                format!("SEC {sec_raw} sudah terdaftar."),
                "CONFLICT",
            ));
        }
        return Err(db_write_err(e));
    }

    let created = EquipmentRow {
        id: id.clone(),
        area_id: area_id.clone(),
        display_sec: sec_raw.to_string(),
        kind: kind.to_string(),
        name: meta.name,
        manufacturer: meta.manufacturer,
        model: meta.model,
        serial: meta.serial,
        installed_on: meta.installed_on,
        commissioned_on: meta.commissioned_on,
        specs: meta.specs,
        host_asset_id: meta.host_asset_id,
        effective_from,
        retired_on: None,
        version: 1,
    };
    let view = created.to_view();
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "equipment.created",
        "equipment",
        &id,
        Some(&area_id),
        &json!({ "after": view }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;
    Ok(json!({ "equipment": view }))
}

/// `PATCH /compressed-air/api/equipment/{id}`
pub async fn update_equipment(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(
        input,
        &[
            "expectedVersion",
            "effectiveFrom",
            "name",
            "manufacturer",
            "model",
            "serial",
            "installedOn",
            "commissionedOn",
            "specs",
            "hostAssetId",
        ],
    )?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;
    let effective_from = req_date_field(obj, "effectiveFrom", "Tanggal berlaku")?;
    let meta = parse_metadata(obj)?;

    let scope_unit = unit_in_scope(pool, actor, id).await?;
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    lock_cas_areas(&mut tx, std::slice::from_ref(&scope_unit.area_id)).await?;
    let row = lock_unit(&mut tx, actor, id, expected_version).await?;
    if let Some(retired) = row.retired_on
        && effective_from >= retired
    {
        return Err(AppError::bad_request(
            "Tanggal berlaku harus sebelum tanggal retire.",
        ));
    }
    if effective_from > row.effective_from {
        protect_reading_dates(&mut tx, id, Some(effective_from), None).await?;
    }
    if row.kind == "vessel" && effective_from != row.effective_from {
        require_vessel_window(
            &mut tx,
            &row.area_id,
            effective_from,
            row.retired_on,
            Some(id),
        )
        .await?;
    }
    let now = Utc::now();
    let next_version = row.version + 1;
    sqlx::query(
        "UPDATE cas_equipment \
         SET effective_from = $1, name = $2, manufacturer = $3, model = $4, serial = $5, \
             installed_on = $6, commissioned_on = $7, specs = $8, host_asset_id = $9, \
             version = $10, updated_at = $11 \
         WHERE id = $12",
    )
    .bind(effective_from)
    .bind(&meta.name)
    .bind(&meta.manufacturer)
    .bind(&meta.model)
    .bind(&meta.serial)
    .bind(meta.installed_on)
    .bind(meta.commissioned_on)
    .bind(&meta.specs)
    .bind(&meta.host_asset_id)
    .bind(next_version)
    .bind(now)
    .bind(&row.id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let before_view = row.to_view();
    let after = EquipmentRow {
        effective_from,
        name: meta.name,
        manufacturer: meta.manufacturer,
        model: meta.model,
        serial: meta.serial,
        installed_on: meta.installed_on,
        commissioned_on: meta.commissioned_on,
        specs: meta.specs,
        host_asset_id: meta.host_asset_id,
        version: next_version,
        ..row
    };
    let after_view = after.to_view();
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "equipment.updated",
        "equipment",
        &after.id,
        Some(&after.area_id),
        &json!({ "before": before_view, "after": after_view }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;
    Ok(json!({ "equipment": after_view }))
}

/// `POST /compressed-air/api/equipment/{id}/retire`
pub async fn retire_equipment(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(input, &["expectedVersion", "retiredOn"])?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;
    let retired_on = req_date_field(obj, "retiredOn", "Tanggal retire")?;

    let scope_unit = unit_in_scope(pool, actor, id).await?;
    let mut tx = pool.begin().await.map_err(db_write_err)?;
    lock_cas_areas(&mut tx, std::slice::from_ref(&scope_unit.area_id)).await?;
    let row = lock_unit(&mut tx, actor, id, expected_version).await?;
    if row.retired_on.is_some() {
        return Err(AppError::conflict_code("Aset sudah retired.", "CONFLICT"));
    }
    if retired_on <= row.effective_from {
        return Err(AppError::bad_request(
            "Tanggal retire harus setelah tanggal berlaku.",
        ));
    }
    let max_future = wib_date(Utc::now() + Duration::days(366));
    if retired_on > max_future {
        return Err(AppError::bad_request(
            "Tanggal retire terlalu jauh di masa depan.",
        ));
    }
    protect_reading_dates(&mut tx, id, None, Some(retired_on)).await?;
    let open_bd: Option<String> = sqlx::query_scalar(
        "SELECT id FROM cas_breakdowns WHERE equipment_id = $1 AND ended_at IS NULL LIMIT 1",
    )
    .bind(&row.id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_write_err)?;
    if open_bd.is_some() {
        return Err(AppError::conflict_code(
            "Selesaikan breakdown aktif aset ini sebelum retire.",
            "CONFLICT",
        ));
    }

    let now = Utc::now();
    let next_version = row.version + 1;
    sqlx::query(
        "UPDATE cas_equipment SET retired_on = $1, version = $2, updated_at = $3 WHERE id = $4",
    )
    .bind(retired_on)
    .bind(next_version)
    .bind(now)
    .bind(&row.id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let before_view = row.to_view();
    let after = EquipmentRow {
        retired_on: Some(retired_on),
        version: next_version,
        ..row
    };
    let after_view = after.to_view();
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "equipment.retired",
        "equipment",
        &after.id,
        Some(&after.area_id),
        &json!({ "before": before_view, "after": after_view }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;
    Ok(json!({ "equipment": after_view }))
}

// ---------------------------------------------------------------------------
// Thresholds
// ---------------------------------------------------------------------------

/// `POST /compressed-air/api/thresholds`
pub async fn create_threshold(
    pool: &PgPool,
    actor: &CasActor<'_>,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(
        input,
        &[
            "scopeType",
            "scopeId",
            "parameter",
            "value",
            "effectiveFrom",
            "approvedBy",
        ],
    )?;
    let scope_type = obj
        .get("scopeType")
        .and_then(Value::as_str)
        .filter(|s| *s == "area" || *s == "equipment")
        .ok_or_else(|| validation_err("Isian scopeType tidak valid."))?;
    let scope_id = req_trimmed_str(
        obj,
        "scopeId",
        1,
        36,
        "Isian scopeId tidak valid.",
        "scopeId",
    )?;
    let param_id = obj
        .get("parameter")
        .and_then(Value::as_str)
        .ok_or_else(|| validation_err("Isian parameter tidak valid."))?;
    let param = threshold_param_def(param_id)
        .ok_or_else(|| validation_err("Isian parameter tidak valid."))?;
    let value_str = opt_raw_str(obj, "value", 16, "value")?
        .ok_or_else(|| validation_err("Nilai threshold tidak valid."))?;
    let effective_from_date = req_date_field(obj, "effectiveFrom", "Tanggal")?;
    let approved_by = req_trimmed_str(
        obj,
        "approvedBy",
        1,
        100,
        "Pemberi persetujuan wajib diisi.",
        "approvedBy",
    )?;

    let (label, area_id) = if scope_type == "area" {
        require_area(actor, &scope_id, "Area")?;
        let def =
            cas_area(&scope_id).ok_or_else(|| AppError::not_found("Area tidak ditemukan."))?;
        if param.kind == "dryer" && !def.has_dryers {
            return Err(AppError::bad_request("Area ini tidak memiliki air dryer."));
        }
        (def.label.to_string(), def.id.to_string())
    } else {
        let unit = unit_in_scope(pool, actor, &scope_id).await?;
        if unit.kind != param.kind {
            return Err(AppError::bad_request(
                "Parameter tidak berlaku untuk jenis aset ini.",
            ));
        }
        (unit.display_sec, unit.area_id)
    };

    let dec = parse_cas_decimal(&value_str)
        .ok_or_else(|| AppError::bad_request("Nilai threshold tidak valid."))?;
    let value_canon = decimal_canonical(dec);
    let (effective_from, _) = wib_day_range(effective_from_date);

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let latest = sqlx::query(
        "SELECT value, effective_from FROM cas_thresholds \
         WHERE scope_type = $1 AND scope_id = $2 AND parameter = $3 \
         ORDER BY effective_from DESC LIMIT 1 FOR UPDATE",
    )
    .bind(scope_type)
    .bind(&scope_id)
    .bind(param.id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let before_audit = if let Some(ref l) = latest {
        let l_eff: DateTime<Utc> = l.try_get("effective_from").map_err(db_write_err)?;
        if l_eff >= effective_from {
            return Err(AppError::conflict_code(
                format!(
                    "Tanggal berlaku harus setelah versi terakhir ({}).",
                    wib_date_str(l_eff)
                ),
                "THRESHOLD_ORDER",
            ));
        }
        let l_val: Decimal = l.try_get("value").map_err(db_write_err)?;
        Some(json!({
            "value": decimal_canonical(l_val),
            "effectiveFrom": wib_date_str(l_eff),
        }))
    } else {
        None
    };

    let now = Utc::now();
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO cas_thresholds \
         (id, scope_type, scope_id, parameter, value, unit, effective_from, approved_by, created_by_id, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(&id)
    .bind(scope_type)
    .bind(&scope_id)
    .bind(param.id)
    .bind(dec)
    .bind(param.unit)
    .bind(effective_from)
    .bind(&approved_by)
    .bind(actor.id)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let eff_date_str = effective_from_date.format("%Y-%m-%d").to_string();
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "threshold.created",
        "threshold",
        &id,
        Some(&area_id),
        &json!({
            "scope": label,
            "parameter": param.id,
            "before": before_audit,
            "after": {
                "value": value_canon,
                "effectiveFrom": eff_date_str,
                "approvedBy": approved_by,
            },
        }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    Ok(json!({
        "threshold": {
            "id": id,
            "scopeType": scope_type,
            "scopeId": scope_id,
            "scopeLabel": label,
            "areaId": area_id,
            "parameter": param.id,
            "value": value_canon,
            "unit": param.unit,
            "effectiveFrom": eff_date_str,
            "approvedBy": approved_by,
            "current": effective_from <= now,
            "scheduled": effective_from > now,
        }
    }))
}

// ---------------------------------------------------------------------------
// Relationships
// ---------------------------------------------------------------------------

/// `POST /compressed-air/api/equipment/{id}/relationships`
pub async fn link_dryer(
    pool: &PgPool,
    actor: &CasActor<'_>,
    compressor_id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(input, &["dryerId", "effectiveFrom"])?;
    let dryer_id = req_trimmed_str(
        obj,
        "dryerId",
        1,
        36,
        "Isian dryerId tidak valid.",
        "dryerId",
    )?;
    let effective_from = req_date_field(obj, "effectiveFrom", "Tanggal")?;

    let compressor = unit_in_scope(pool, actor, compressor_id).await?;
    let dryer = unit_in_scope(pool, actor, &dryer_id).await?;
    if compressor.kind != "compressor" || dryer.kind != "dryer" {
        return Err(AppError::bad_request(
            "Relasi hanya antara kompresor dan air dryer.",
        ));
    }
    if compressor.area_id != dryer.area_id {
        return Err(AppError::bad_request(
            "Air dryer harus berada di area yang sama.",
        ));
    }
    if !applies_on(
        compressor.effective_from,
        compressor.retired_on,
        effective_from,
    ) || !applies_on(dryer.effective_from, dryer.retired_on, effective_from)
    {
        return Err(AppError::bad_request(
            "Kedua aset harus berlaku pada tanggal mulai relasi.",
        ));
    }

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let now = Utc::now();
    let id = Uuid::new_v4().to_string();
    let active_key = format!("{}:{}", compressor.id, dryer.id);
    let ins = sqlx::query(
        "INSERT INTO cas_relationships \
         (id, compressor_id, dryer_id, effective_from, ended_on, active_key, created_by_id, created_by_name, created_at) \
         VALUES ($1, $2, $3, $4, NULL, $5, $6, $7, $8)",
    )
    .bind(&id)
    .bind(&compressor.id)
    .bind(&dryer.id)
    .bind(effective_from)
    .bind(&active_key)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *tx)
    .await;
    if let Err(e) = ins {
        if is_duplicate(&e, "cas_relationships_active_uq") {
            return Err(AppError::conflict_code(
                format!(
                    "{} sudah terhubung dengan {}.",
                    compressor.display_sec, dryer.display_sec
                ),
                "CONFLICT",
            ));
        }
        return Err(db_write_err(e));
    }

    let eff_str = effective_from.format("%Y-%m-%d").to_string();
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "relationship.created",
        "relationship",
        &id,
        Some(&compressor.area_id),
        &json!({
            "compressor": compressor.display_sec,
            "dryer": dryer.display_sec,
            "effectiveFrom": eff_str,
        }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    Ok(json!({
        "relationship": {
            "id": id,
            "compressorId": compressor.id,
            "dryerId": dryer.id,
            "effectiveFrom": eff_str,
            "endedOn": null,
            "createdByName": actor.name,
        }
    }))
}

/// `POST /compressed-air/api/relationships/{id}/end`
pub async fn end_relationship(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(input, &["endedOn"])?;
    let ended_on = req_date_field(obj, "endedOn", "Tanggal")?;

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let row = if is_uuid(id) {
        sqlx::query(
            "SELECT id, compressor_id, dryer_id, effective_from, ended_on, created_by_name \
             FROM cas_relationships WHERE id = $1 FOR UPDATE",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_write_err)?
    } else {
        None
    };
    let Some(row) = row else {
        return Err(AppError::not_found("Relasi tidak ditemukan."));
    };
    let compressor_id: String = row.try_get("compressor_id").map_err(db_write_err)?;
    let dryer_id: String = row.try_get("dryer_id").map_err(db_write_err)?;
    let effective_from: NaiveDate = row.try_get("effective_from").map_err(db_write_err)?;
    let existing_ended: Option<NaiveDate> = row.try_get("ended_on").map_err(db_write_err)?;
    let created_by_name: String = row.try_get("created_by_name").map_err(db_write_err)?;

    let comp_row = sqlx::query("SELECT area_id, display_sec FROM cas_equipment WHERE id = $1")
        .bind(&compressor_id)
        .fetch_one(&mut *tx)
        .await
        .map_err(db_write_err)?;
    let area_id: String = comp_row.try_get("area_id").map_err(db_write_err)?;
    let comp_sec: String = comp_row.try_get("display_sec").map_err(db_write_err)?;
    require_area(actor, &area_id, "Relasi")?;

    if existing_ended.is_some() {
        return Err(AppError::conflict_code(
            "Relasi sudah diakhiri.",
            "CONFLICT",
        ));
    }
    if ended_on <= effective_from {
        return Err(AppError::bad_request(
            "Tanggal akhir harus setelah tanggal mulai relasi.",
        ));
    }

    sqlx::query("UPDATE cas_relationships SET ended_on = $1, active_key = NULL WHERE id = $2")
        .bind(ended_on)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;

    let ended_str = ended_on.format("%Y-%m-%d").to_string();
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "relationship.ended",
        "relationship",
        id,
        Some(&area_id),
        &json!({ "compressor": comp_sec, "endedOn": ended_str }),
        Utc::now(),
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    Ok(json!({
        "relationship": {
            "id": id,
            "compressorId": compressor_id,
            "dryerId": dryer_id,
            "effectiveFrom": effective_from.format("%Y-%m-%d").to_string(),
            "endedOn": ended_str,
            "createdByName": created_by_name,
        }
    }))
}

// ---------------------------------------------------------------------------
// Meter Events
// ---------------------------------------------------------------------------

/// `POST /compressed-air/api/equipment/{id}/meter-events`
pub async fn create_meter_event(
    pool: &PgPool,
    actor: &CasActor<'_>,
    equipment_id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_cas(actor, "manage")?;
    let obj = as_strict_object(
        input,
        &["type", "occurredAt", "meterBefore", "meterAfter", "notes"],
    )?;
    let event_type = obj
        .get("type")
        .and_then(Value::as_str)
        .filter(|t| matches!(*t, "reset" | "replacement" | "overhaul"))
        .ok_or_else(|| validation_err("Isian type tidak valid."))?;
    let occurred_at_raw = opt_raw_str(obj, "occurredAt", 40, "occurredAt")?
        .ok_or_else(|| validation_err("Waktu kejadian tidak valid."))?;
    let meter_before_raw = opt_raw_str(obj, "meterBefore", 16, "meterBefore")?;
    let meter_after_raw = opt_raw_str(obj, "meterAfter", 16, "meterAfter")?
        .ok_or_else(|| validation_err("Meter sesudah tidak valid."))?;
    let notes = req_trimmed_str(
        obj,
        "notes",
        1,
        500,
        "Bukti atau catatan wajib diisi.",
        "notes",
    )?;

    let unit = unit_in_scope(pool, actor, equipment_id).await?;
    if unit.kind != "compressor" {
        return Err(AppError::bad_request("Meter event hanya untuk kompresor."));
    }
    let occurred_at = past_time(Some(&occurred_at_raw), "Waktu kejadian", Utc::now())?;
    let after = parse_cas_decimal(&meter_after_raw)
        .filter(|d| !d.is_sign_negative())
        .ok_or_else(|| AppError::bad_request("Meter sesudah tidak valid."))?;
    let before = match meter_before_raw.as_deref().filter(|s| !s.is_empty()) {
        Some(raw) => Some(
            parse_cas_decimal(raw)
                .filter(|d| !d.is_sign_negative())
                .ok_or_else(|| AppError::bad_request("Meter sebelum tidak valid."))?,
        ),
        None => None,
    };

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let now = Utc::now();
    let id = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO cas_meter_events \
         (id, equipment_id, type, occurred_at, meter_before, meter_after, notes, created_by_id, created_by_name, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
    )
    .bind(&id)
    .bind(&unit.id)
    .bind(event_type)
    .bind(occurred_at)
    .bind(before)
    .bind(after)
    .bind(&notes)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let before_str = before.map(decimal_canonical);
    let after_str = decimal_canonical(after);
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "meter_event.created",
        "meter_event",
        &id,
        Some(&unit.area_id),
        &json!({
            "sec": unit.display_sec,
            "type": event_type,
            "occurredAt": iso(occurred_at),
            "meterBefore": before_str,
            "meterAfter": after_str,
            "notes": notes,
        }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    Ok(json!({
        "meterEvent": {
            "id": id,
            "type": event_type,
            "occurredAt": iso(occurred_at),
            "meterBefore": before_str,
            "meterAfter": after_str,
            "notes": notes,
            "createdByName": actor.name,
        }
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_sec_kind_matches_regex() {
        assert_eq!(parse_sec_kind("D31-CX1"), Some("compressor"));
        assert_eq!(parse_sec_kind("d38-cp04"), Some("compressor"));
        assert_eq!(parse_sec_kind("D31-AY10"), Some("dryer"));
        assert_eq!(parse_sec_kind("D31-PV100"), Some("vessel"));
        assert_eq!(parse_sec_kind("D31-XX1"), None);
        assert_eq!(parse_sec_kind("D-CX1"), None);
        assert_eq!(parse_sec_kind("D31-CX1000"), None);
    }

    #[test]
    fn watch_open_key_normalizes_finding() {
        assert_eq!(
            watch_open_key("eq-1", "output_c", "  Suhu   Tinggi "),
            watch_open_key("eq-1", "output_c", "suhu tinggi")
        );
    }
}
