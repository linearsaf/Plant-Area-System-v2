//! Shared write helpers for Compressed Air Supply: RBAC, area locking, idempotency,
//! audit logging (including CAS-AU-001 denied mutation audit), and strict JSON parsing.
use std::collections::BTreeMap;

use chrono::{DateTime, Duration, NaiveDate, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::catalog::{can_cas, is_uuid, parse_date_param};

#[derive(Clone, Debug)]
pub struct CasActor<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub role: &'a str,
    pub areas: &'a [String],
}

impl<'a> CasActor<'a> {
    pub fn can_area(&self, area_id: &str) -> bool {
        self.areas.iter().any(|a| a == area_id)
    }
}

pub const NO_ACCESS: &str = "Akses Compressed Air Supply belum diberikan.";
pub const UNKNOWN_KEY_MSG: &str = "Data berisi isian yang tidak dikenal.";

pub fn require_cas(actor: &CasActor<'_>, action: &str) -> Result<(), AppError> {
    if !can_cas(actor.role, "read") {
        return Err(AppError::forbidden(NO_ACCESS, "FORBIDDEN"));
    }
    if !can_cas(actor.role, action) {
        return Err(AppError::forbidden(
            "Role Anda tidak mengizinkan tindakan ini.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

pub fn require_area(actor: &CasActor<'_>, area_id: &str, label: &str) -> Result<(), AppError> {
    if !actor.can_area(area_id) {
        return Err(AppError::not_found(format!("{label} tidak ditemukan.")));
    }
    Ok(())
}

pub fn db_write_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "cas write failed");
    AppError::internal("Gagal menyimpan data Compressed Air Supply.")
}

pub fn is_duplicate(err: &sqlx::Error, constraint: &str) -> bool {
    match err {
        sqlx::Error::Database(db) => {
            db.code().as_deref() == Some("23505") && db.constraint() == Some(constraint)
        }
        _ => false,
    }
}

pub fn version_conflict() -> AppError {
    AppError::conflict_code(
        "Data sudah diubah pengguna lain. Muat ulang lalu coba lagi.",
        "VERSION_CONFLICT",
    )
}

pub async fn lock_cas_areas(conn: &mut PgConnection, area_ids: &[String]) -> Result<(), AppError> {
    if area_ids.is_empty() {
        return Ok(());
    }
    let mut sorted: Vec<String> = area_ids.to_vec();
    sorted.sort();
    sorted.dedup();
    sqlx::query("SELECT id FROM cas_areas WHERE id = ANY($1) ORDER BY id ASC FOR UPDATE")
        .bind(&sorted)
        .fetch_all(conn)
        .await
        .map_err(db_write_err)?;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
pub async fn write_audit(
    conn: &mut PgConnection,
    actor_id: &str,
    actor_name: &str,
    action: &str,
    target_type: &str,
    target_id: &str,
    area_id: Option<&str>,
    details: &Value,
    at: DateTime<Utc>,
) -> Result<(), AppError> {
    let details_json = serde_json::to_string(details).unwrap_or_else(|_| "{}".to_string());
    sqlx::query(
        "INSERT INTO cas_audit (id, actor_id, actor_name, action, target_type, target_id, area_id, details, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(actor_id)
    .bind(actor_name)
    .bind(action)
    .bind(target_type)
    .bind(target_id)
    .bind(area_id)
    .bind(details_json)
    .bind(at)
    .execute(conn)
    .await
    .map_err(db_write_err)?;
    Ok(())
}

/// CAS-AU-001: audit denied mutations (403/404). Failure to write audit never alters the response.
pub async fn write_denied_audit(
    pool: &PgPool,
    actor_id: &str,
    actor_name: &str,
    method: &str,
    path: &str,
    status: u16,
    code: &str,
) {
    let target_id = path.split('/').find(|seg| is_uuid(seg)).unwrap_or(actor_id);
    let details = json!({
        "method": method,
        "path": path,
        "status": status,
        "code": code,
    });
    let details_json = serde_json::to_string(&details).unwrap_or_else(|_| "{}".to_string());
    let _ = sqlx::query(
        "INSERT INTO cas_audit (id, actor_id, actor_name, action, target_type, target_id, area_id, details, created_at) \
         VALUES ($1, $2, $3, 'mutation.denied', 'request', $4, NULL, $5, $6)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(actor_id)
    .bind(actor_name)
    .bind(target_id)
    .bind(details_json)
    .bind(Utc::now())
    .execute(pool)
    .await;
}

pub fn validate_idempotency_key(key: Option<&str>) -> Result<&str, AppError> {
    let Some(k) = key else {
        return Err(AppError::bad_request_code(
            "Idempotency-Key wajib, 8–128 karakter [A-Za-z0-9._:-].",
            "IDEMPOTENCY_KEY",
        ));
    };
    let valid = (8..=128).contains(&k.len())
        && k.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b':' | b'-'));
    if !valid {
        return Err(AppError::bad_request_code(
            "Idempotency-Key wajib, 8–128 karakter [A-Za-z0-9._:-].",
            "IDEMPOTENCY_KEY",
        ));
    }
    Ok(k)
}

pub fn canonical_json(value: &Value) -> String {
    match value {
        Value::Object(map) => {
            let sorted: BTreeMap<&str, Value> = map
                .iter()
                .map(|(k, v)| (k.as_str(), normalize_value(v)))
                .collect();
            serde_json::to_string(&sorted).unwrap_or_else(|_| "{}".to_string())
        }
        other => {
            serde_json::to_string(&normalize_value(other)).unwrap_or_else(|_| "null".to_string())
        }
    }
}

fn normalize_value(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut sorted: Vec<(&String, &Value)> = map.iter().collect();
            sorted.sort_by(|a, b| a.0.cmp(b.0));
            let mut out = Map::with_capacity(map.len());
            for (k, v) in sorted {
                out.insert(k.clone(), normalize_value(v));
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(normalize_value).collect()),
        other => other.clone(),
    }
}

pub fn idempotency_hash(action: &str, payload: &Value) -> String {
    let canonical = canonical_json(&json!({ "payload": payload }));
    let mut hasher = Sha256::new();
    hasher.update(action.as_bytes());
    hasher.update([0u8]);
    hasher.update(canonical.as_bytes());
    hex::encode(hasher.finalize())
}

#[derive(Clone, Debug)]
pub struct IdempotentOutcome {
    pub status: u16,
    pub body: Value,
    pub replayed: bool,
}

impl IdempotentOutcome {
    pub fn into_response_pair(self) -> (u16, Value) {
        let http_status = if self.replayed { 200 } else { self.status };
        let mut body = self.body;
        if let Some(obj) = body.as_object_mut() {
            obj.insert("replayed".to_string(), Value::Bool(self.replayed));
        }
        (http_status, body)
    }
}

pub async fn check_idempotency_replay(
    pool: &PgPool,
    actor_id: &str,
    key: &str,
    action: &str,
    hash: &str,
) -> Result<Option<IdempotentOutcome>, AppError> {
    let row = sqlx::query(
        "SELECT payload_hash, action, status, response FROM cas_idempotency \
         WHERE actor_id = $1 AND request_key = $2",
    )
    .bind(actor_id)
    .bind(key)
    .fetch_optional(pool)
    .await
    .map_err(db_write_err)?;

    let Some(row) = row else {
        return Ok(None);
    };
    let old_hash: String = row.try_get("payload_hash").map_err(db_write_err)?;
    let old_action: String = row.try_get("action").map_err(db_write_err)?;
    if old_hash.trim() != hash || old_action != action {
        return Err(AppError::conflict_code(
            "Idempotency-Key sudah dipakai untuk permintaan berbeda.",
            "IDEMPOTENCY_CONFLICT",
        ));
    }
    let status: i32 = row.try_get("status").map_err(db_write_err)?;
    let response_str: String = row.try_get("response").map_err(db_write_err)?;
    let body: Value = serde_json::from_str(&response_str)
        .map_err(|_| AppError::internal("Gagal membaca respons idempotensi."))?;
    Ok(Some(IdempotentOutcome {
        status: u16::try_from(status).unwrap_or(200),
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
    at: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    let response_json = serde_json::to_string(body).unwrap_or_else(|_| "{}".to_string());
    sqlx::query(
        "INSERT INTO cas_idempotency \
         (id, actor_id, request_key, payload_hash, action, target_id, status, response, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(actor_id)
    .bind(key)
    .bind(hash)
    .bind(action)
    .bind(target_id)
    .bind(i32::from(status))
    .bind(response_json)
    .bind(at)
    .execute(conn)
    .await?;
    Ok(())
}

/// Marker error code when a racing insert hit `cas_idempotency_actor_key_uq`.
pub const IDEMPOTENCY_RACE_CODE: &str = "__IDEMPOTENCY_RACE__";

/// Any `409 Conflict` from a mutating transaction (e.g. `VERSION_CONFLICT`, `SESSION_SUBMITTED`,
/// `WATCH_DUPLICATE`, `WATCH_CLOSED`, `BREAKDOWN_SOLVED`, or `IDEMPOTENCY_RACE_CODE`) may have
/// been caused by a racing duplicate with the same `Idempotency-Key`.
pub fn is_replayable_conflict(err: &AppError) -> bool {
    err.status_and_code().0.as_u16() == 409
}

pub async fn resolve_idempotent_race(
    pool: &PgPool,
    err: AppError,
    actor_id: &str,
    key: &str,
    action: &str,
    hash: &str,
) -> Result<IdempotentOutcome, AppError> {
    let (_, err_code) = err.status_and_code();
    if is_replayable_conflict(&err)
        && let Some(replayed) = check_idempotency_replay(pool, actor_id, key, action, hash).await?
    {
        return Ok(replayed);
    }
    if err_code == IDEMPOTENCY_RACE_CODE {
        return Err(AppError::conflict_code(
            "Permintaan dengan Idempotency-Key ini sedang diproses.",
            "IDEMPOTENCY_CONFLICT",
        ));
    }
    Err(err)
}

pub fn validation_err(message: impl Into<String>) -> AppError {
    AppError::bad_request_code(message, "VALIDATION")
}

pub fn as_strict_object<'a>(
    raw: &'a Value,
    allowed: &[&str],
) -> Result<&'a Map<String, Value>, AppError> {
    let obj = raw
        .as_object()
        .ok_or_else(|| validation_err("Data tidak valid."))?;
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(validation_err(UNKNOWN_KEY_MSG));
        }
    }
    Ok(obj)
}

pub fn req_trimmed_str(
    obj: &Map<String, Value>,
    key: &str,
    min: usize,
    max: usize,
    min_msg: &str,
    label: &str,
) -> Result<String, AppError> {
    let Some(val) = obj.get(key) else {
        return Err(validation_err(min_msg));
    };
    let Some(raw) = val.as_str() else {
        return Err(validation_err(format!("Isian {label} tidak valid.")));
    };
    let trimmed = raw.trim();
    let len = trimmed.chars().count();
    if len < min {
        return Err(validation_err(min_msg));
    }
    if len > max {
        return Err(validation_err(format!("Isian {label} terlalu panjang.")));
    }
    Ok(trimmed.to_string())
}

/// Optional nullable trimmed string: returns `None` when omitted, null, or blank after trim.
pub fn opt_trimmed_str(
    obj: &Map<String, Value>,
    key: &str,
    max: usize,
    label: &str,
) -> Result<Option<String>, AppError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.chars().count() > max {
                return Err(validation_err(format!("Isian {label} terlalu panjang.")));
            }
            if trimmed.is_empty() {
                Ok(None)
            } else {
                Ok(Some(trimmed.to_string()))
            }
        }
        Some(_) => Err(validation_err(format!("Isian {label} tidak valid."))),
    }
}

/// Optional nullable raw string (not trimmed, matching Zod `z.string().max(n).nullable().optional()`).
pub fn opt_raw_str(
    obj: &Map<String, Value>,
    key: &str,
    max: usize,
    label: &str,
) -> Result<Option<String>, AppError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            if s.chars().count() > max {
                return Err(validation_err(format!("Isian {label} terlalu panjang.")));
            }
            Ok(Some(s.clone()))
        }
        Some(_) => Err(validation_err(format!("Isian {label} tidak valid."))),
    }
}

/// Tri-state optional trimmed string: `None` = key absent, `Some(None)` = null/blank, `Some(Some(s))` = non-empty.
pub fn tristate_trimmed_str(
    obj: &Map<String, Value>,
    key: &str,
    max: usize,
    label: &str,
) -> Result<Option<Option<String>>, AppError> {
    let Some(val) = obj.get(key) else {
        return Ok(None);
    };
    match val {
        Value::Null => Ok(Some(None)),
        Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.chars().count() > max {
                return Err(validation_err(format!("Isian {label} terlalu panjang.")));
            }
            if trimmed.is_empty() {
                Ok(Some(None))
            } else {
                Ok(Some(Some(trimmed.to_string())))
            }
        }
        _ => Err(validation_err(format!("Isian {label} tidak valid."))),
    }
}

pub fn req_pos_i32(obj: &Map<String, Value>, key: &str) -> Result<i32, AppError> {
    let Some(val) = obj.get(key) else {
        return Err(validation_err(format!("Isian {key} tidak valid.")));
    };
    let n = val
        .as_i64()
        .ok_or_else(|| validation_err(format!("Isian {key} tidak valid.")))?;
    if n <= 0 || n > i64::from(i32::MAX) {
        return Err(validation_err(format!("Isian {key} tidak valid.")));
    }
    Ok(n as i32)
}

pub fn opt_pos_i32_nullable(obj: &Map<String, Value>, key: &str) -> Result<Option<i32>, AppError> {
    let Some(val) = obj.get(key) else {
        return Err(validation_err(format!("Isian {key} tidak valid.")));
    };
    if val.is_null() {
        return Ok(None);
    }
    let n = val
        .as_i64()
        .ok_or_else(|| validation_err(format!("Isian {key} tidak valid.")))?;
    if n <= 0 || n > i64::from(i32::MAX) {
        return Err(validation_err(format!("Isian {key} tidak valid.")));
    }
    Ok(Some(n as i32))
}

pub fn req_nonneg_i32(obj: &Map<String, Value>, key: &str) -> Result<i32, AppError> {
    let Some(val) = obj.get(key) else {
        return Err(validation_err(format!("Isian {key} tidak valid.")));
    };
    let n = val
        .as_i64()
        .ok_or_else(|| validation_err(format!("Isian {key} tidak valid.")))?;
    if n < 0 || n > i64::from(i32::MAX) {
        return Err(validation_err(format!("Isian {key} tidak valid.")));
    }
    Ok(n as i32)
}

pub fn req_date_field(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<NaiveDate, AppError> {
    let Some(raw) = obj.get(key).and_then(Value::as_str) else {
        return Err(validation_err(format!("{label} harus YYYY-MM-DD.")));
    };
    parse_date_param(raw, label)
}

pub fn opt_date_field(
    obj: &Map<String, Value>,
    key: &str,
    label: &str,
) -> Result<Option<NaiveDate>, AppError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => {
            if s.is_empty() {
                return Err(validation_err(format!("{label} harus YYYY-MM-DD.")));
            }
            parse_date_param(s, label).map(Some)
        }
        Some(_) => Err(validation_err(format!("{label} harus YYYY-MM-DD."))),
    }
}

pub fn parse_iso_time(raw: &str, label: &str) -> Result<DateTime<Utc>, AppError> {
    DateTime::parse_from_rfc3339(raw.trim())
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|_| AppError::bad_request(format!("{label} tidak valid.")))
}

pub fn past_time(
    value: Option<&str>,
    label: &str,
    now: DateTime<Utc>,
) -> Result<DateTime<Utc>, AppError> {
    let Some(raw) = value.filter(|v| !v.trim().is_empty()) else {
        return Ok(now);
    };
    let time = parse_iso_time(raw, label)?;
    if time > now + Duration::seconds(60) {
        return Err(AppError::bad_request(format!("{label} belum berjalan.")));
    }
    Ok(time)
}

/// Parses a CAS decimal string (`^-?\d{1,7}(\.\d{1,3})?$` with comma accepted) into normalized `Decimal`.
pub fn parse_cas_decimal(value: &str) -> Option<Decimal> {
    let text = value.trim().replace(',', ".");
    if text.is_empty() {
        return None;
    }
    let rest = text.strip_prefix('-').unwrap_or(&text);
    let mut parts = rest.split('.');
    let int_part = parts.next()?;
    let frac_part = parts.next();
    if parts.next().is_some() {
        return None;
    }
    if int_part.is_empty() || int_part.len() > 7 || !int_part.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    if let Some(frac) = frac_part
        && (frac.is_empty() || frac.len() > 3 || !frac.bytes().all(|b| b.is_ascii_digit()))
    {
        return None;
    }
    let dec = text.parse::<Decimal>().ok()?;
    let norm = dec.normalize();
    if norm.is_zero() {
        Some(Decimal::ZERO)
    } else {
        Some(norm)
    }
}

pub fn parse_cas_decimal_opt(value: Option<&str>) -> Option<Decimal> {
    value.and_then(parse_cas_decimal)
}

pub fn normalize_sec(value: &str) -> String {
    value
        .trim()
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect()
}

pub fn normalize_finding(value: &str) -> String {
    value
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase()
}

pub fn applies_on(
    effective_from: NaiveDate,
    retired_on: Option<NaiveDate>,
    date: NaiveDate,
) -> bool {
    effective_from <= date && retired_on.is_none_or(|r| r > date)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_json_is_key_order_independent() {
        let a = json!({ "b": 1, "a": { "d": 2, "c": 3 } });
        let b = json!({ "a": { "c": 3, "d": 2 }, "b": 1 });
        assert_eq!(canonical_json(&a), canonical_json(&b));
        assert_eq!(
            idempotency_hash("watch.create", &a),
            idempotency_hash("watch.create", &b)
        );
    }

    #[test]
    fn idempotency_key_validation() {
        assert!(validate_idempotency_key(None).is_err());
        assert!(validate_idempotency_key(Some("short")).is_err());
        assert!(validate_idempotency_key(Some("bad key space")).is_err());
        assert!(validate_idempotency_key(Some("cas-submit:2026-12-23_01")).is_ok());
    }

    #[test]
    fn decimal_and_normalization_helpers() {
        assert_eq!(parse_cas_decimal(" 8,30 ").unwrap().to_string(), "8.3");
        assert_eq!(parse_cas_decimal("-0.000").unwrap().to_string(), "0");
        assert!(parse_cas_decimal("1.2345").is_none());
        assert!(parse_cas_decimal("abc").is_none());
        assert_eq!(normalize_sec(" d31 - cx 01 "), "D31-CX01");
        assert_eq!(
            normalize_finding("  Oli   Bocor \n Parah "),
            "oli bocor parah"
        );
    }

    #[test]
    fn replayable_conflict_covers_watchlist_and_breakdown_races() {
        for err in [
            AppError::conflict_code("dup", "WATCH_DUPLICATE"),
            AppError::conflict_code("closed", "WATCH_CLOSED"),
            AppError::conflict_code("solved", "BREAKDOWN_SOLVED"),
            AppError::conflict_code("submitted", "SESSION_SUBMITTED"),
            version_conflict(),
            AppError::conflict_code("race", IDEMPOTENCY_RACE_CODE),
        ] {
            assert!(is_replayable_conflict(&err));
        }
        assert!(!is_replayable_conflict(&AppError::bad_request("bad")));
        assert!(!is_replayable_conflict(&AppError::forbidden(
            "no",
            "FORBIDDEN"
        )));
        assert!(!is_replayable_conflict(&AppError::not_found("missing")));
    }
}
