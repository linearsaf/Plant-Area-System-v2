//! Transactional Bag Filter writes (`create_replacement` and `cancel_replacement`)
//! matching `packages/bag-core/src/{index,cancellation}.ts`.
use std::collections::HashSet;

use chrono::{DateTime, SecondsFormat, TimeZone, Utc};
use plant_common::errors::AppError;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::models::{
    BatchCancellationDto, CancelReplacementResultDto, CreateReplacementResultDto, EQUIPMENT_CODES,
    build_equipment_config, valid_position,
};

pub const BAG_BRANDS: [&str; 4] = [
    "Intensiv filter (Original)",
    "Filtras",
    "Cipta Medya",
    "Other",
];

const SIDES: [&str; 6] = ["Utara", "Selatan", "A", "B", "Timur", "Barat"];

#[derive(Clone, Debug)]
pub struct BagActor<'a> {
    pub id: &'a str,
    pub name: &'a str,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CanonicalPosition {
    side: String,
    compartment: i32,
    column: i32,
    row: i32,
}

impl CanonicalPosition {
    fn key(&self) -> String {
        format!(
            "{}-{}-{}-{}",
            self.side, self.compartment, self.column, self.row
        )
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CanonicalReplacement {
    equipment_code: String,
    positions: Vec<CanonicalPosition>,
    installed_at: String,
    reason: String,
    wo: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    brand: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct CanonicalCancellation<'a> {
    equipment_code: &'a str,
    batch_id: &'a str,
    reason: &'a str,
}

fn format_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "bag filter write failed");
    AppError::internal("Gagal menyimpan data Bag Filter.")
}

fn is_unique_violation(err: &sqlx::Error) -> bool {
    matches!(err, sqlx::Error::Database(db) if db.code().as_deref() == Some("23505"))
}

fn validate_idempotency_key(key: Option<&str>) -> Result<&str, AppError> {
    let valid = key.filter(|k| {
        let b = k.as_bytes();
        (8..=128).contains(&b.len())
            && b.iter()
                .all(|c| c.is_ascii_alphanumeric() || matches!(*c, b'.' | b'_' | b':' | b'-'))
    });
    valid.ok_or_else(|| AppError::bad_request("Idempotency-Key diperlukan (8–128 karakter)."))
}

fn sha256_hex(input: &str) -> String {
    hex::encode(Sha256::digest(input.as_bytes()))
}

fn parse_int_in_range(v: &Value, min: i64, max: i64) -> Option<i32> {
    let n = v.as_i64()?;
    if n < min || n > max {
        return None;
    }
    i32::try_from(n).ok()
}

fn parse_canonical_replacement(
    input: &Value,
    now: DateTime<Utc>,
) -> Result<(CanonicalReplacement, DateTime<Utc>), AppError> {
    let obj = input
        .as_object()
        .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
    for key in obj.keys() {
        if !matches!(
            key.as_str(),
            "equipmentCode" | "positions" | "installedAt" | "reason" | "wo" | "brand"
        ) {
            return Err(AppError::bad_request("Penggantian tidak valid."));
        }
    }

    let equipment_code = obj
        .get("equipmentCode")
        .and_then(Value::as_str)
        .filter(|c| EQUIPMENT_CODES.contains(c))
        .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?
        .to_string();
    let eq = build_equipment_config(&equipment_code)
        .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;

    let pos_arr = obj
        .get("positions")
        .and_then(Value::as_array)
        .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
    if pos_arr.is_empty() || pos_arr.len() > 500 {
        return Err(AppError::bad_request("Penggantian tidak valid."));
    }

    let mut positions = Vec::with_capacity(pos_arr.len());
    for raw_pos in pos_arr {
        let p = raw_pos
            .as_object()
            .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
        for k in p.keys() {
            if !matches!(k.as_str(), "side" | "compartment" | "column" | "row") {
                return Err(AppError::bad_request("Penggantian tidak valid."));
            }
        }
        let side = p
            .get("side")
            .and_then(Value::as_str)
            .filter(|s| SIDES.contains(s))
            .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?
            .to_string();
        let compartment = p
            .get("compartment")
            .and_then(|v| parse_int_in_range(v, 1, 15))
            .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
        let column = p
            .get("column")
            .and_then(|v| parse_int_in_range(v, 1, 8))
            .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
        let row = p
            .get("row")
            .and_then(|v| parse_int_in_range(v, 1, 17))
            .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
        positions.push(CanonicalPosition {
            side,
            compartment,
            column,
            row,
        });
    }

    let installed_raw = obj
        .get("installedAt")
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
    let installed_dt = DateTime::parse_from_rfc3339(installed_raw)
        .map(|d| d.with_timezone(&Utc))
        .map_err(|_| AppError::bad_request("Penggantian tidak valid."))?;

    let reason = obj
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 500)
        .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?
        .to_string();

    let wo = match obj.get("wo") {
        None => String::new(),
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
            if s.chars().count() > 100 {
                return Err(AppError::bad_request("Penggantian tidak valid."));
            }
            s.to_string()
        }
    };

    let brand = match obj.get("brand") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .filter(|b| BAG_BRANDS.contains(b))
                .ok_or_else(|| AppError::bad_request("Penggantian tidak valid."))?;
            Some(s.to_string())
        }
    };

    // Coordinate & uniqueness checks matching `replacementSchema.superRefine`.
    let mut seen = HashSet::with_capacity(positions.len());
    for p in &positions {
        if !valid_position(&eq, &p.side, p.compartment, p.column, p.row) {
            return Err(AppError::bad_request("Koordinat di luar equipment."));
        }
        if !seen.insert(p.key()) {
            return Err(AppError::bad_request("Posisi tidak boleh duplikat."));
        }
    }

    // Installation date bounds: >= 2000-01-01T00:00:00Z and <= now + 60s.
    let min_dt = Utc.with_ymd_and_hms(2000, 1, 1, 0, 0, 0).unwrap();
    let max_dt = now + chrono::Duration::seconds(60);
    if installed_dt < min_dt || installed_dt > max_dt {
        return Err(AppError::bad_request(
            "Tanggal pemasangan harus sejak 2000 dan tidak melebihi waktu sekarang.",
        ));
    }

    positions.sort_by_key(|a| a.key());

    let canonical = CanonicalReplacement {
        equipment_code,
        positions,
        installed_at: format_iso(installed_dt),
        reason,
        wo,
        brand,
    };
    Ok((canonical, installed_dt))
}

fn check_replacement_replay(
    batch_id: String,
    position_count: i32,
    stored_hash: &str,
    expected_hash: &str,
    cancelled: bool,
) -> Result<CreateReplacementResultDto, AppError> {
    if stored_hash != expected_hash {
        return Err(AppError::conflict(
            "Idempotency-Key sudah digunakan untuk data berbeda.",
        ));
    }
    if cancelled {
        return Err(AppError::conflict_code(
            "Catatan penggantian ini sudah dibatalkan. Buat catatan baru bila diperlukan.",
            "BATCH_CANCELLED",
        ));
    }
    Ok(CreateReplacementResultDto {
        batch_id,
        count: position_count,
        replayed: true,
    })
}

/// `POST /bag-filter/api/equipment/{code}/batches`
pub async fn create_replacement(
    pool: &PgPool,
    actor: &BagActor<'_>,
    path_code: &str,
    raw: Value,
    idempotency_key: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CreateReplacementResultDto, AppError> {
    if build_equipment_config(path_code).is_none() {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    let key = validate_idempotency_key(idempotency_key)?;
    if raw.get("equipmentCode").and_then(Value::as_str) != Some(path_code) {
        return Err(AppError::bad_request("Equipment tidak sesuai alamat."));
    }
    let (value, installed_dt) = parse_canonical_replacement(&raw, now)?;
    let canonical_json =
        serde_json::to_string(&value).map_err(|_| AppError::internal("Serialisasi gagal."))?;
    let hash = sha256_hex(&canonical_json);

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<CreateReplacementResultDto, Result<AppError, sqlx::Error>> = async {
        let existing = sqlx::query(
            r#"
            SELECT b.id, b.position_count, b.request_hash,
                   (c.batch_id IS NOT NULL) AS cancelled
            FROM replacement_batches b
            LEFT JOIN batch_cancellations c ON c.batch_id = b.id
            WHERE b.actor_id = $1 AND b.idempotency_key = $2
            LIMIT 1
            "#,
        )
        .bind(actor.id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(Err)?;

        if let Some(row) = existing {
            let batch_id: String = row.try_get("id").map_err(Err)?;
            let count: i32 = row.try_get("position_count").map_err(Err)?;
            let stored_hash: String = row.try_get("request_hash").map_err(Err)?;
            let cancelled: bool = row.try_get("cancelled").map_err(Err)?;
            return check_replacement_replay(batch_id, count, &stored_hash, &hash, cancelled)
                .map_err(Ok);
        }

        let Some(ref brand) = value.brand else {
            return Err(Ok(AppError::bad_request("Brand/Pabrikan wajib dipilih.")));
        };

        let id = Uuid::new_v4().to_string();
        let pos_count = value.positions.len() as i32;

        sqlx::query(
            r#"
            INSERT INTO replacement_batches (
                id, equipment_code, actor_id, actor_name, installed_at,
                reason, wo, brand, created_at, idempotency_key, request_hash, position_count
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
            "#,
        )
        .bind(&id)
        .bind(&value.equipment_code)
        .bind(actor.id)
        .bind(actor.name)
        .bind(installed_dt)
        .bind(&value.reason)
        .bind(&value.wo)
        .bind(brand)
        .bind(now)
        .bind(key)
        .bind(&hash)
        .bind(pos_count)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        let batch_ids: Vec<&str> = vec![id.as_str(); value.positions.len()];
        let eq_codes: Vec<&str> = vec![value.equipment_code.as_str(); value.positions.len()];
        let sides: Vec<&str> = value.positions.iter().map(|p| p.side.as_str()).collect();
        let compartments: Vec<i32> = value.positions.iter().map(|p| p.compartment).collect();
        let cols: Vec<i32> = value.positions.iter().map(|p| p.column).collect();
        let rows: Vec<i32> = value.positions.iter().map(|p| p.row).collect();
        let times: Vec<DateTime<Utc>> = vec![installed_dt; value.positions.len()];

        sqlx::query(
            r#"
            INSERT INTO installations (
                batch_id, equipment_code, side, compartment, col, row_no, installed_at
            )
            SELECT * FROM UNNEST(
                $1::text[], $2::text[], $3::text[], $4::int4[], $5::int4[], $6::int4[], $7::timestamptz[]
            )
            "#,
        )
        .bind(&batch_ids)
        .bind(&eq_codes)
        .bind(&sides)
        .bind(&compartments)
        .bind(&cols)
        .bind(&rows)
        .bind(&times)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        let audit_details = json!({
            "count": pos_count,
            "wo": value.wo,
            "brand": brand,
        });
        sqlx::query(
            r#"
            INSERT INTO bag_audit (id, batch_id, equipment_code, actor_id, actor_name, action, details, created_at)
            VALUES ($1,$2,$3,$4,$5,'bag.batch_created',$6,$7)
            "#,
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&id)
        .bind(&value.equipment_code)
        .bind(actor.id)
        .bind(actor.name)
        .bind(audit_details.to_string())
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        Ok(CreateReplacementResultDto {
            batch_id: id,
            count: pos_count,
            replayed: false,
        })
    }
    .await;

    match tx_res {
        Ok(result) => {
            if let Err(err) = tx.commit().await {
                if is_unique_violation(&err)
                    && let Some(row) = fetch_replacement_by_key(pool, actor.id, key).await?
                {
                    return check_replacement_replay(row.0, row.1, &row.2, &hash, row.3);
                }
                return Err(db_err(err));
            }
            Ok(result)
        }
        Err(Ok(app_err)) => Err(app_err),
        Err(Err(sql_err)) => {
            drop(tx);
            if is_unique_violation(&sql_err)
                && let Some(row) = fetch_replacement_by_key(pool, actor.id, key).await?
            {
                return check_replacement_replay(row.0, row.1, &row.2, &hash, row.3);
            }
            Err(db_err(sql_err))
        }
    }
}

async fn fetch_replacement_by_key(
    pool: &PgPool,
    actor_id: &str,
    key: &str,
) -> Result<Option<(String, i32, String, bool)>, AppError> {
    let row = sqlx::query(
        r#"
        SELECT b.id, b.position_count, b.request_hash,
               (c.batch_id IS NOT NULL) AS cancelled
        FROM replacement_batches b
        LEFT JOIN batch_cancellations c ON c.batch_id = b.id
        WHERE b.actor_id = $1 AND b.idempotency_key = $2
        LIMIT 1
        "#,
    )
    .bind(actor_id)
    .bind(key)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    match row {
        Some(r) => Ok(Some((
            r.try_get("id").map_err(db_err)?,
            r.try_get("position_count").map_err(db_err)?,
            r.try_get("request_hash").map_err(db_err)?,
            r.try_get("cancelled").map_err(db_err)?,
        ))),
        None => Ok(None),
    }
}

#[allow(clippy::too_many_arguments)]
fn check_cancel_replay(
    batch_id: String,
    reason: String,
    actor_id: String,
    actor_name: String,
    cancelled_at: DateTime<Utc>,
    stored_hash: &str,
    expected_hash: &str,
    replayed: bool,
) -> Result<CancelReplacementResultDto, AppError> {
    if stored_hash != expected_hash {
        return Err(AppError::conflict(
            "Idempotency-Key sudah digunakan untuk data berbeda.",
        ));
    }
    Ok(CancelReplacementResultDto {
        batch_id,
        status: "cancelled".to_string(),
        cancellation: BatchCancellationDto {
            reason,
            actor_id,
            actor_name,
            cancelled_at: format_iso(cancelled_at),
        },
        replayed,
    })
}

/// `POST /bag-filter/api/equipment/{code}/batches/{batch_id}/cancel`
pub async fn cancel_replacement(
    pool: &PgPool,
    actor: &BagActor<'_>,
    code: &str,
    batch_id: &str,
    raw: Value,
    idempotency_key: Option<&str>,
    now: DateTime<Utc>,
) -> Result<CancelReplacementResultDto, AppError> {
    if build_equipment_config(code).is_none() {
        return Err(AppError::not_found("Equipment tidak ditemukan."));
    }
    let key = validate_idempotency_key(idempotency_key)?;
    let obj = raw.as_object().ok_or_else(|| {
        AppError::bad_request("Alasan pembatalan wajib diisi, maksimal 500 karakter.")
    })?;
    if obj.len() != 1 || !obj.contains_key("reason") {
        return Err(AppError::bad_request(
            "Alasan pembatalan wajib diisi, maksimal 500 karakter.",
        ));
    }
    let reason = obj
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.chars().count() <= 500)
        .ok_or_else(|| {
            AppError::bad_request("Alasan pembatalan wajib diisi, maksimal 500 karakter.")
        })?
        .to_string();

    let canonical_json = serde_json::to_string(&CanonicalCancellation {
        equipment_code: code,
        batch_id,
        reason: &reason,
    })
    .map_err(|_| AppError::internal("Serialisasi gagal."))?;
    let hash = sha256_hex(&canonical_json);

    let mut tx = pool.begin().await.map_err(db_err)?;
    let tx_res: Result<CancelReplacementResultDto, Result<AppError, sqlx::Error>> = async {
        let batch_row = sqlx::query(
            r#"
            SELECT position_count, wo, brand
            FROM replacement_batches
            WHERE id = $1 AND equipment_code = $2
            FOR UPDATE
            "#,
        )
        .bind(batch_id)
        .bind(code)
        .fetch_optional(&mut *tx)
        .await
        .map_err(Err)?;
        let Some(batch) = batch_row else {
            return Err(Ok(AppError::not_found(
                "Catatan tidak ditemukan pada equipment ini.",
            )));
        };
        let position_count: i32 = batch.try_get("position_count").map_err(Err)?;
        let wo: String = batch.try_get("wo").map_err(Err)?;
        let brand: Option<String> = batch.try_get("brand").map_err(Err)?;

        let replayed_row = sqlx::query(
            r#"
            SELECT batch_id, reason, actor_id, actor_name, cancelled_at, request_hash
            FROM batch_cancellations
            WHERE actor_id = $1 AND idempotency_key = $2
            LIMIT 1
            "#,
        )
        .bind(actor.id)
        .bind(key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(Err)?;
        if let Some(r) = replayed_row {
            return check_cancel_replay(
                r.try_get("batch_id").map_err(Err)?,
                r.try_get("reason").map_err(Err)?,
                r.try_get("actor_id").map_err(Err)?,
                r.try_get("actor_name").map_err(Err)?,
                r.try_get("cancelled_at").map_err(Err)?,
                &r.try_get::<String, _>("request_hash").map_err(Err)?,
                &hash,
                true,
            )
            .map_err(Ok);
        }

        let already_cancelled: Option<String> = sqlx::query_scalar(
            "SELECT batch_id FROM batch_cancellations WHERE batch_id = $1 LIMIT 1",
        )
        .bind(batch_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(Err)?;
        if already_cancelled.is_some() {
            return Err(Ok(AppError::conflict_code(
                "Catatan sudah dibatalkan. Muat ulang riwayat.",
                "BATCH_ALREADY_CANCELLED",
            )));
        }

        sqlx::query(
            r#"
            INSERT INTO batch_cancellations (
                batch_id, reason, actor_id, actor_name, cancelled_at, idempotency_key, request_hash
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7)
            "#,
        )
        .bind(batch_id)
        .bind(&reason)
        .bind(actor.id)
        .bind(actor.name)
        .bind(now)
        .bind(key)
        .bind(&hash)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        let details = json!({
            "count": position_count,
            "wo": wo,
            "brand": brand,
            "reason": reason,
        });
        sqlx::query(
            r#"
            INSERT INTO bag_audit (id, batch_id, equipment_code, actor_id, actor_name, action, details, created_at)
            VALUES ($1,$2,$3,$4,$5,'bag.batch_cancelled',$6,$7)
            "#,
        )
        .bind(Uuid::new_v4().to_string())
        .bind(batch_id)
        .bind(code)
        .bind(actor.id)
        .bind(actor.name)
        .bind(details.to_string())
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(Err)?;

        check_cancel_replay(
            batch_id.to_string(),
            reason,
            actor.id.to_string(),
            actor.name.to_string(),
            now,
            &hash,
            &hash,
            false,
        )
        .map_err(Ok)
    }
    .await;

    match tx_res {
        Ok(result) => {
            if let Err(err) = tx.commit().await {
                if is_unique_violation(&err)
                    && let Some(row) = fetch_cancel_by_key(pool, actor.id, key).await?
                {
                    return check_cancel_replay(
                        row.0, row.1, row.2, row.3, row.4, &row.5, &hash, true,
                    );
                }
                return Err(db_err(err));
            }
            Ok(result)
        }
        Err(Ok(app_err)) => Err(app_err),
        Err(Err(sql_err)) => {
            drop(tx);
            if is_unique_violation(&sql_err)
                && let Some(row) = fetch_cancel_by_key(pool, actor.id, key).await?
            {
                return check_cancel_replay(row.0, row.1, row.2, row.3, row.4, &row.5, &hash, true);
            }
            Err(db_err(sql_err))
        }
    }
}

async fn fetch_cancel_by_key(
    pool: &PgPool,
    actor_id: &str,
    key: &str,
) -> Result<Option<(String, String, String, String, DateTime<Utc>, String)>, AppError> {
    let row = sqlx::query(
        r#"
        SELECT batch_id, reason, actor_id, actor_name, cancelled_at, request_hash
        FROM batch_cancellations
        WHERE actor_id = $1 AND idempotency_key = $2
        LIMIT 1
        "#,
    )
    .bind(actor_id)
    .bind(key)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;

    match row {
        Some(r) => Ok(Some((
            r.try_get("batch_id").map_err(db_err)?,
            r.try_get("reason").map_err(db_err)?,
            r.try_get("actor_id").map_err(db_err)?,
            r.try_get("actor_name").map_err(db_err)?,
            r.try_get("cancelled_at").map_err(db_err)?,
            r.try_get("request_hash").map_err(db_err)?,
        ))),
        None => Ok(None),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn canonical_replacement_sorts_positions_and_validates_bounds() {
        let now = Utc.with_ymd_and_hms(2026, 12, 23, 12, 0, 0).unwrap();
        let input = json!({
            "equipmentCode": "561-BF1",
            "positions": [
                { "side": "Utara", "compartment": 2, "column": 1, "row": 5 },
                { "side": "Selatan", "compartment": 1, "column": 1, "row": 1 }
            ],
            "installedAt": "2026-12-23T10:00:00+07:00",
            "reason": "  Bag robek  ",
            "wo": " WO-100 ",
            "brand": "Filtras"
        });
        let (c, dt) = parse_canonical_replacement(&input, now).unwrap();
        assert_eq!(c.installed_at, "2026-12-23T03:00:00.000Z");
        assert_eq!(dt, Utc.with_ymd_and_hms(2026, 12, 23, 3, 0, 0).unwrap());
        assert_eq!(c.positions[0].side, "Selatan");
        assert_eq!(c.positions[1].side, "Utara");
        assert_eq!(c.reason, "Bag robek");
        assert_eq!(c.wo, "WO-100");
        assert_eq!(c.brand.as_deref(), Some("Filtras"));
    }

    #[test]
    fn rejects_invalid_coordinates_duplicates_and_future_dates() {
        let now = Utc.with_ymd_and_hms(2026, 12, 23, 12, 0, 0).unwrap();

        // Out-of-range side for 561-BF1 (only Utara/Selatan valid)
        let bad_side = json!({
            "equipmentCode": "561-BF1",
            "positions": [{ "side": "A", "compartment": 1, "column": 1, "row": 1 }],
            "installedAt": "2026-12-23T03:00:00Z",
            "reason": "Test",
            "brand": "Filtras"
        });
        assert!(parse_canonical_replacement(&bad_side, now).is_err());

        // Duplicate positions
        let dup = json!({
            "equipmentCode": "561-BF1",
            "positions": [
                { "side": "Utara", "compartment": 1, "column": 1, "row": 1 },
                { "side": "Utara", "compartment": 1, "column": 1, "row": 1 }
            ],
            "installedAt": "2026-12-23T03:00:00Z",
            "reason": "Test",
            "brand": "Filtras"
        });
        assert!(parse_canonical_replacement(&dup, now).is_err());

        // Future timestamp (> now + 60s)
        let future = json!({
            "equipmentCode": "561-BF1",
            "positions": [{ "side": "Utara", "compartment": 1, "column": 1, "row": 1 }],
            "installedAt": "2026-12-23T12:05:00Z",
            "reason": "Test",
            "brand": "Filtras"
        });
        assert!(parse_canonical_replacement(&future, now).is_err());

        // Unknown extra key (strict)
        let extra = json!({
            "equipmentCode": "561-BF1",
            "positions": [{ "side": "Utara", "compartment": 1, "column": 1, "row": 1 }],
            "installedAt": "2026-12-23T03:00:00Z",
            "reason": "Test",
            "brand": "Filtras",
            "extra": 1
        });
        assert!(parse_canonical_replacement(&extra, now).is_err());
    }
}
