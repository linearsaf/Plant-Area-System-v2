//! Transactional Consumable Room R22 write operations (`save_material`, `save_inventory`,
//! `post_movement`, and `create_document`) matching `packages/consumables-core/src/{index,documents}.ts`.
use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Datelike, NaiveDate, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::ledger::{
    allows_decimals, canonical_json, decimal_from_units, decimal_string, decimal_units, is_hec,
    is_idempotency_key, normalize_aliases, sap_to_r22, sha256_hex, units_from_decimal,
    validate_count_quantity, validate_stock_quantity,
};
use crate::models::{
    DocumentWriteResultDto, MovementDto, MovementWriteResultDto, SavedIdDto, StockDocumentDto,
    StockLineConflictDto,
};
use crate::reads::{
    DOC_SELECT_COLS, MOVE_SELECT_COLS, R22_ROOM_ID, can_consume, document_from_row, is_record_id,
    movement_from_row, normalize_hec, wib_offset,
};

pub struct StockActor<'a> {
    pub id: &'a str,
    pub name: &'a str,
    pub role: &'a str,
}

#[derive(Debug)]
pub enum WriteError {
    App(AppError),
    DocumentConflict(Vec<StockLineConflictDto>),
}

impl From<AppError> for WriteError {
    fn from(err: AppError) -> Self {
        Self::App(err)
    }
}

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "consumables write failed");
    AppError::internal("Gagal menyimpan data Consumable Room R22.")
}

fn pg_code(err: &sqlx::Error) -> Option<&str> {
    match err {
        sqlx::Error::Database(db) => db.code().map(|c| match c.as_ref() {
            "23505" => "23505",
            "40001" => "40001",
            "40P01" => "40P01",
            "55P03" => "55P03",
            _ => "",
        }),
        _ => None,
    }
}

fn is_retryable_pg(err: &sqlx::Error) -> bool {
    matches!(pg_code(err), Some("40001" | "40P01" | "55P03"))
}

fn is_unique_violation(err: &sqlx::Error) -> bool {
    pg_code(err) == Some("23505")
}

fn require_stock(actor: &StockActor<'_>, action: &str) -> Result<(), AppError> {
    if !can_consume(actor.role, action) {
        return Err(AppError::forbidden(
            "Akses Consumable Room belum diberikan.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

fn as_strict_object<'a>(
    raw: &'a Value,
    allowed: &[&str],
) -> Result<&'a Map<String, Value>, AppError> {
    let obj = raw
        .as_object()
        .ok_or_else(|| AppError::bad_request("Input tidak valid."))?;
    for key in obj.keys() {
        if !allowed.contains(&key.as_str()) {
            return Err(AppError::bad_request(format!(
                "Field tidak dikenal: {key}."
            )));
        }
    }
    Ok(obj)
}

fn req_trimmed_str(
    obj: &Map<String, Value>,
    key: &str,
    min: usize,
    max: usize,
    msg: &str,
) -> Result<String, AppError> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .map(str::trim)
        .ok_or_else(|| AppError::bad_request(msg))?;
    let len = s.chars().count();
    if len < min || len > max {
        return Err(AppError::bad_request(msg));
    }
    Ok(s.to_string())
}

fn opt_trimmed_str(
    obj: &Map<String, Value>,
    key: &str,
    max: usize,
    msg: &str,
) -> Result<String, AppError> {
    match obj.get(key) {
        None => Ok(String::new()),
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .ok_or_else(|| AppError::bad_request(msg))?;
            if s.chars().count() > max {
                return Err(AppError::bad_request(msg));
            }
            Ok(s.to_string())
        }
    }
}

fn opt_nonempty_trimmed_str(
    obj: &Map<String, Value>,
    key: &str,
    max: usize,
    msg: &str,
) -> Result<Option<String>, AppError> {
    match obj.get(key) {
        None => Ok(None),
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .ok_or_else(|| AppError::bad_request(msg))?;
            let len = s.chars().count();
            if len == 0 || len > max {
                return Err(AppError::bad_request(msg));
            }
            Ok(Some(s.to_string()))
        }
    }
}

fn opt_bool(obj: &Map<String, Value>, key: &str, msg: &str) -> Result<Option<bool>, AppError> {
    match obj.get(key) {
        None => Ok(None),
        Some(v) => v
            .as_bool()
            .map(Some)
            .ok_or_else(|| AppError::bad_request(msg)),
    }
}

fn opt_pos_i32(obj: &Map<String, Value>, key: &str, msg: &str) -> Result<Option<i32>, AppError> {
    match obj.get(key) {
        None => Ok(None),
        Some(v) => v
            .as_i64()
            .and_then(|n| i32::try_from(n).ok())
            .filter(|n| *n >= 1)
            .map(Some)
            .ok_or_else(|| AppError::bad_request(msg)),
    }
}

fn req_pos_i32(obj: &Map<String, Value>, key: &str, msg: &str) -> Result<i32, AppError> {
    opt_pos_i32(obj, key, msg)?.ok_or_else(|| AppError::bad_request(msg))
}

fn req_record_id(obj: &Map<String, Value>, key: &str) -> Result<String, AppError> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("ID tidak valid."))?;
    if !is_record_id(s) {
        return Err(AppError::bad_request("ID tidak valid."));
    }
    Ok(s.to_string())
}

fn req_amount(obj: &Map<String, Value>, key: &str) -> Result<String, AppError> {
    let s = obj
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Jumlah tidak valid."))?;
    let units = decimal_units(s, false).map_err(AppError::bad_request)?;
    decimal_string(units).map_err(AppError::bad_request)
}

fn req_positive(obj: &Map<String, Value>, key: &str) -> Result<String, AppError> {
    let formatted = req_amount(obj, key)?;
    let units = decimal_units(&formatted, false).map_err(AppError::bad_request)?;
    if units <= 0 {
        return Err(AppError::bad_request("Jumlah harus lebih besar dari nol."));
    }
    Ok(formatted)
}

fn opt_nullable_positive(obj: &Map<String, Value>, key: &str) -> Result<Option<String>, AppError> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::bad_request("Jumlah tidak valid."))?;
            let units = decimal_units(s, false).map_err(AppError::bad_request)?;
            if units <= 0 {
                return Err(AppError::bad_request("Jumlah harus lebih besar dari nol."));
            }
            decimal_string(units)
                .map(Some)
                .map_err(AppError::bad_request)
        }
    }
}

async fn insert_audit(
    conn: &mut PgConnection,
    actor: &StockActor<'_>,
    action: &str,
    target_id: &str,
    details: &Value,
    now: DateTime<Utc>,
) -> Result<(), sqlx::Error> {
    sqlx::query(
        r#"
        INSERT INTO consumables_audit (id, actor_id, actor_name, action, target_id, details, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        "#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(actor.id)
    .bind(actor.name)
    .bind(action)
    .bind(target_id)
    .bind(details.to_string())
    .bind(now)
    .execute(conn)
    .await?;
    Ok(())
}

fn opt_decimal_from_str(opt: Option<&String>) -> Result<Option<Decimal>, AppError> {
    match opt {
        None => Ok(None),
        Some(s) => {
            let units = decimal_units(s, false).map_err(AppError::bad_request)?;
            decimal_from_units(units)
                .map(Some)
                .map_err(AppError::bad_request)
        }
    }
}

fn is_iso_ymd(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[..4]
            .iter()
            .chain(&b[5..7])
            .chain(&b[8..10])
            .all(u8::is_ascii_digit)
}

async fn enqueue_outbox(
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

/// `POST /consumables/api/materials` (create) and `PATCH /consumables/api/materials/{id}` (update).
pub async fn save_material(
    pool: &PgPool,
    actor: &StockActor<'_>,
    raw_body: Value,
    id_opt: Option<&str>,
) -> Result<SavedIdDto, AppError> {
    require_stock(
        actor,
        if id_opt.is_some() {
            "manage"
        } else {
            "receive"
        },
    )?;
    let obj = as_strict_object(
        &raw_body,
        &[
            "mmid",
            "description",
            "commonName",
            "unit",
            "sapUnit",
            "aliases",
            "decimalAllowed",
            "category",
            "mrpType",
            "critical",
            "packSize",
            "active",
            "version",
        ],
    )?;

    let mmid = req_trimmed_str(
        obj,
        "mmid",
        1,
        80,
        "SAP/MMID wajib diisi (maks 80 karakter).",
    )?;
    let description = req_trimmed_str(
        obj,
        "description",
        1,
        160,
        "Deskripsi material wajib diisi (maks 160 karakter).",
    )?;
    let common_name = opt_trimmed_str(obj, "commonName", 160, "Nama umum maksimal 160 karakter.")?;
    let unit = req_trimmed_str(
        obj,
        "unit",
        1,
        30,
        "Satuan R22 wajib diisi (maks 30 karakter).",
    )?;
    let sap_unit_opt =
        opt_nonempty_trimmed_str(obj, "sapUnit", 30, "Satuan SAP wajib 1–30 karakter.")?;
    let aliases_opt = match obj.get("aliases") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::bad_request("Alias tidak valid."))?;
            Some(normalize_aliases(s).map_err(AppError::bad_request)?)
        }
    };
    let decimal_allowed_opt = opt_bool(obj, "decimalAllowed", "decimalAllowed harus boolean.")?;
    let category = opt_trimmed_str(obj, "category", 100, "Kategori maksimal 100 karakter.")?;
    let mrp_type = opt_trimmed_str(obj, "mrpType", 30, "MRP Type maksimal 30 karakter.")?;
    let critical = opt_bool(obj, "critical", "critical harus boolean.")?.unwrap_or(false);
    let pack_size = opt_nullable_positive(obj, "packSize")?;
    let active = opt_bool(obj, "active", "active harus boolean.")?.unwrap_or(true);
    let version_opt = opt_pos_i32(obj, "version", "Versi tidak valid.")?;

    let pack_size_dec = opt_decimal_from_str(pack_size.as_ref())?;
    let now = Utc::now();

    let mut tx = pool.begin().await.map_err(db_err)?;
    let saved_id = match id_opt {
        None => {
            if !active {
                return Err(AppError::bad_request("Material baru harus aktif."));
            }
            let sap_unit = sap_unit_opt.unwrap_or_else(|| unit.clone());
            if !sap_unit.eq_ignore_ascii_case(&unit) && pack_size.is_none() {
                return Err(AppError::bad_request(
                    "Faktor konversi SAP wajib diisi jika Satuan SAP berbeda dari Satuan R22.",
                ));
            }
            let aliases = aliases_opt.unwrap_or_default();
            let decimal_allowed = decimal_allowed_opt.unwrap_or_else(|| allows_decimals(&unit));
            let new_id = Uuid::new_v4().to_string();
            let ins = sqlx::query(
                r#"
                INSERT INTO materials (
                    id, mmid, description, common_name, unit, sap_unit, aliases,
                    decimal_allowed, conversion_reviewed, category, mrp_type, critical,
                    pack_size, active, version, created_at, updated_at
                )
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true,$9,$10,$11,$12,$13,1,$14,$14)
                "#,
            )
            .bind(&new_id)
            .bind(&mmid)
            .bind(&description)
            .bind(&common_name)
            .bind(&unit)
            .bind(&sap_unit)
            .bind(&aliases)
            .bind(decimal_allowed)
            .bind(&category)
            .bind(&mrp_type)
            .bind(critical)
            .bind(pack_size_dec)
            .bind(active)
            .bind(now)
            .execute(&mut *tx)
            .await;
            if let Err(err) = ins {
                if is_unique_violation(&err) {
                    return Err(AppError::conflict("SAP/MMID sudah terdaftar."));
                }
                return Err(db_err(err));
            }
            let audit_payload = json!({
                "mmid": mmid,
                "description": description,
                "commonName": common_name,
                "unit": unit,
                "sapUnit": sap_unit,
                "aliases": aliases,
                "decimalAllowed": decimal_allowed,
                "conversionReviewed": true,
                "category": category,
                "mrpType": mrp_type,
                "critical": critical,
                "packSize": pack_size,
                "active": active,
            });
            insert_audit(
                &mut tx,
                actor,
                "material.saved",
                &new_id,
                &audit_payload,
                now,
            )
            .await
            .map_err(db_err)?;
            new_id
        }
        Some(id) => {
            if !is_record_id(id) {
                return Err(AppError::not_found("Material tidak ditemukan."));
            }
            let old = sqlx::query(
                r#"
                SELECT mmid, unit, sap_unit, aliases, decimal_allowed, conversion_reviewed, version
                FROM materials
                WHERE id = $1
                FOR UPDATE
                "#,
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_err)?
            .ok_or_else(|| AppError::not_found("Material tidak ditemukan."))?;

            let old_mmid: String = old.try_get("mmid").map_err(db_err)?;
            let old_unit: String = old.try_get("unit").map_err(db_err)?;
            let old_sap_unit: String = old.try_get("sap_unit").map_err(db_err)?;
            let old_aliases: String = old.try_get("aliases").map_err(db_err)?;
            let old_decimal_allowed: bool = old.try_get("decimal_allowed").map_err(db_err)?;
            let old_conv_reviewed: bool = old.try_get("conversion_reviewed").map_err(db_err)?;
            let old_version: i32 = old.try_get("version").map_err(db_err)?;

            if version_opt != Some(old_version) {
                return Err(AppError::conflict(
                    "Master berubah. Muat ulang sebelum menyimpan.",
                ));
            }
            if mmid != old_mmid {
                return Err(AppError::bad_request("SAP/MMID tidak dapat diubah."));
            }
            if unit != old_unit {
                let used =
                    sqlx::query("SELECT id FROM stock_movements WHERE material_id = $1 LIMIT 1")
                        .bind(id)
                        .fetch_optional(&mut *tx)
                        .await
                        .map_err(db_err)?;
                if used.is_some() {
                    return Err(AppError::conflict(
                        "Satuan dikunci setelah transaksi pertama.",
                    ));
                }
            }
            if !active {
                let stock = sqlx::query(
                    "SELECT id FROM inventory WHERE material_id = $1 AND quantity > 0 LIMIT 1",
                )
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(db_err)?;
                if stock.is_some() {
                    return Err(AppError::conflict("Material masih memiliki saldo."));
                }
            }

            let effective_sap_unit = sap_unit_opt.clone().unwrap_or(old_sap_unit);
            if !effective_sap_unit.eq_ignore_ascii_case(&unit) && pack_size.is_none() {
                return Err(AppError::bad_request(
                    "Faktor konversi SAP wajib diisi jika Satuan SAP berbeda dari Satuan R22.",
                ));
            }
            let effective_aliases = aliases_opt.unwrap_or(old_aliases);
            let effective_decimal = decimal_allowed_opt.unwrap_or(old_decimal_allowed);
            let effective_conv_reviewed = if sap_unit_opt.is_none() {
                old_conv_reviewed
            } else {
                true
            };

            let upd = sqlx::query(
                r#"
                UPDATE materials
                SET description = $2,
                    common_name = $3,
                    unit = $4,
                    sap_unit = $5,
                    aliases = $6,
                    decimal_allowed = $7,
                    conversion_reviewed = $8,
                    category = $9,
                    mrp_type = $10,
                    critical = $11,
                    pack_size = $12,
                    active = $13,
                    version = $14,
                    updated_at = $15
                WHERE id = $1
                "#,
            )
            .bind(id)
            .bind(&description)
            .bind(&common_name)
            .bind(&unit)
            .bind(&effective_sap_unit)
            .bind(&effective_aliases)
            .bind(effective_decimal)
            .bind(effective_conv_reviewed)
            .bind(&category)
            .bind(&mrp_type)
            .bind(critical)
            .bind(pack_size_dec)
            .bind(active)
            .bind(old_version + 1)
            .bind(now)
            .execute(&mut *tx)
            .await;
            if let Err(err) = upd {
                if is_unique_violation(&err) {
                    return Err(AppError::conflict("SAP/MMID sudah terdaftar."));
                }
                return Err(db_err(err));
            }
            let audit_payload = json!({
                "mmid": mmid,
                "description": description,
                "commonName": common_name,
                "unit": unit,
                "sapUnit": effective_sap_unit,
                "aliases": effective_aliases,
                "decimalAllowed": effective_decimal,
                "conversionReviewed": effective_conv_reviewed,
                "category": category,
                "mrpType": mrp_type,
                "critical": critical,
                "packSize": pack_size,
                "active": active,
                "version": old_version,
            });
            insert_audit(&mut tx, actor, "material.saved", id, &audit_payload, now)
                .await
                .map_err(db_err)?;
            id.to_string()
        }
    };

    enqueue_outbox(&mut tx, &[("material", &saved_id, "upsert")])
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;
    Ok(SavedIdDto { id: saved_id })
}

/// `POST /consumables/api/inventory` (create) and `PATCH /consumables/api/inventory/{id}` (update).
pub async fn save_inventory(
    pool: &PgPool,
    actor: &StockActor<'_>,
    raw_body: Value,
    id_opt: Option<&str>,
) -> Result<SavedIdDto, AppError> {
    require_stock(actor, "manage")?;
    let obj = as_strict_object(&raw_body, &["materialId", "rack", "active", "version"])?;
    let material_id = req_record_id(obj, "materialId")?;
    let rack = opt_trimmed_str(obj, "rack", 100, "Rak maksimal 100 karakter.")?;
    let active = opt_bool(obj, "active", "active harus boolean.")?.unwrap_or(true);
    let version_opt = opt_pos_i32(obj, "version", "Versi tidak valid.")?;
    let now = Utc::now();

    let mut tx = pool.begin().await.map_err(db_err)?;
    let loc_row = sqlx::query("SELECT active FROM locations WHERE id = $1 FOR UPDATE")
        .bind(R22_ROOM_ID)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_err)?;
    let mat_row = sqlx::query("SELECT active FROM materials WHERE id = $1 FOR UPDATE")
        .bind(&material_id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_err)?;

    let (Some(l), Some(m)) = (loc_row, mat_row) else {
        return Err(AppError::not_found(
            "Material atau konfigurasi R22 tidak ditemukan.",
        ));
    };
    let loc_active: bool = l.try_get("active").map_err(db_err)?;
    let mat_active: bool = m.try_get("active").map_err(db_err)?;
    if !loc_active || !mat_active {
        return Err(AppError::conflict(
            "Material atau konfigurasi R22 tidak aktif.",
        ));
    }

    let saved_id = match id_opt {
        None => {
            if !active {
                return Err(AppError::bad_request("Daftar stok baru harus aktif."));
            }
            let new_id = Uuid::new_v4().to_string();
            let ins = sqlx::query(
                r#"
                INSERT INTO inventory (id, material_id, location_id, rack, active, version)
                VALUES ($1, $2, $3, $4, $5, 1)
                "#,
            )
            .bind(&new_id)
            .bind(&material_id)
            .bind(R22_ROOM_ID)
            .bind(&rack)
            .bind(active)
            .execute(&mut *tx)
            .await;
            if let Err(err) = ins {
                if is_unique_violation(&err) {
                    return Err(AppError::conflict(
                        "Material sudah terdaftar dalam stok R22.",
                    ));
                }
                return Err(db_err(err));
            }
            new_id
        }
        Some(id) => {
            if !is_record_id(id) {
                return Err(AppError::not_found("Daftar stok tidak ditemukan."));
            }
            let old = sqlx::query(
                r#"
                SELECT material_id, location_id, quantity, version
                FROM inventory
                WHERE id = $1
                FOR UPDATE
                "#,
            )
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_err)?
            .ok_or_else(|| AppError::not_found("Daftar stok tidak ditemukan."))?;

            let old_mat: String = old.try_get("material_id").map_err(db_err)?;
            let old_loc: String = old.try_get("location_id").map_err(db_err)?;
            let old_qty: Decimal = old.try_get("quantity").map_err(db_err)?;
            let old_ver: i32 = old.try_get("version").map_err(db_err)?;

            if old_mat != material_id || old_loc != R22_ROOM_ID {
                return Err(AppError::bad_request(
                    "Identitas daftar stok tidak dapat diubah.",
                ));
            }
            if version_opt != Some(old_ver) {
                return Err(AppError::conflict("Stok berubah. Muat ulang."));
            }
            let old_units = units_from_decimal(old_qty).map_err(AppError::bad_request)?;
            if !active && old_units > 0 {
                return Err(AppError::conflict("Material masih memiliki saldo."));
            }
            sqlx::query("UPDATE inventory SET rack = $2, active = $3, version = $4 WHERE id = $1")
                .bind(id)
                .bind(&rack)
                .bind(active)
                .bind(old_ver + 1)
                .execute(&mut *tx)
                .await
                .map_err(db_err)?;
            id.to_string()
        }
    };

    let audit_payload = json!({
        "materialId": material_id,
        "locationId": R22_ROOM_ID,
        "rack": rack,
        "active": active,
        "version": version_opt,
    });
    insert_audit(
        &mut tx,
        actor,
        "inventory.saved",
        &saved_id,
        &audit_payload,
        now,
    )
    .await
    .map_err(db_err)?;
    enqueue_outbox(&mut tx, &[("material", &material_id, "upsert")])
        .await
        .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;
    Ok(SavedIdDto { id: saved_id })
}

async fn read_movement_by_id(
    conn: &mut PgConnection,
    id: &str,
) -> Result<MovementDto, sqlx::Error> {
    let q = format!("SELECT {MOVE_SELECT_COLS} FROM stock_movements v WHERE v.id = $1 LIMIT 1");
    let row = sqlx::query(&q).bind(id).fetch_one(conn).await?;
    movement_from_row(&row)
}

async fn replay_movement(
    conn: &mut PgConnection,
    actor_id: &str,
    key: &str,
    hash: &str,
    lock: bool,
) -> Result<Option<MovementWriteResultDto>, AppError> {
    let q = if lock {
        "SELECT payload_hash, movement_id FROM stock_idempotency WHERE actor_id = $1 AND request_key = $2 FOR UPDATE"
    } else {
        "SELECT payload_hash, movement_id FROM stock_idempotency WHERE actor_id = $1 AND request_key = $2"
    };
    let Some(row) = sqlx::query(q)
        .bind(actor_id)
        .bind(key)
        .fetch_optional(&mut *conn)
        .await
        .map_err(db_err)?
    else {
        return Ok(None);
    };
    let old_hash: String = row.try_get("payload_hash").map_err(db_err)?;
    let mov_id: Option<String> = row.try_get("movement_id").map_err(db_err)?;
    if old_hash != hash {
        return Err(AppError::conflict(
            "Key sudah digunakan untuk payload berbeda.",
        ));
    }
    let Some(mid) = mov_id else {
        return Err(AppError::conflict("Key digunakan untuk dokumen."));
    };
    let movement = read_movement_by_id(conn, &mid).await.map_err(db_err)?;
    Ok(Some(MovementWriteResultDto {
        movement,
        replayed: true,
    }))
}

/// `POST /consumables/api/opening-balances` and `POST /consumables/api/adjustments`.
pub async fn post_movement(
    pool: &PgPool,
    actor: &StockActor<'_>,
    kind: &str,
    raw_body: Value,
    idempotency_key: Option<&str>,
) -> Result<MovementWriteResultDto, AppError> {
    if !matches!(kind, "opening" | "adjustment") {
        return Err(AppError::bad_request("Jenis transaksi tidak valid."));
    }
    require_stock(actor, "manage")?;
    let obj = as_strict_object(
        &raw_body,
        &["materialId", "quantity", "reason", "expectedVersion"],
    )?;
    let material_id = req_record_id(obj, "materialId")?;
    let quantity_str = req_amount(obj, "quantity")?;
    let reason = req_trimmed_str(
        obj,
        "reason",
        1,
        500,
        "Alasan wajib diisi (maks 500 karakter).",
    )?;
    let expected_version = req_pos_i32(obj, "expectedVersion", "expectedVersion tidak valid.")?;

    let key = idempotency_key
        .filter(|k| is_idempotency_key(k))
        .ok_or_else(|| AppError::bad_request("Idempotency-Key wajib, 8–128 karakter."))?;

    let canonical_payload = json!({
        "expectedVersion": expected_version,
        "kind": kind,
        "locationId": R22_ROOM_ID,
        "materialId": material_id,
        "quantity": quantity_str,
        "reason": reason,
    });
    let hash = sha256_hex(&canonical_json(&canonical_payload));

    {
        let mut conn = pool.acquire().await.map_err(db_err)?;
        if let Some(prev) = replay_movement(&mut conn, actor.id, key, &hash, false).await? {
            return Ok(prev);
        }
    }

    for _attempt in 0..3 {
        let mut tx = pool.begin().await.map_err(db_err)?;
        let tx_res: Result<MovementWriteResultDto, Result<AppError, sqlx::Error>> = async {
            let loc = sqlx::query("SELECT id, name, active FROM locations WHERE id = $1 FOR UPDATE")
                .bind(R22_ROOM_ID)
                .fetch_optional(&mut *tx)
                .await
                .map_err(Err)?;
            let mat = sqlx::query(
                "SELECT id, mmid, description, unit, decimal_allowed, active FROM materials WHERE id = $1 FOR UPDATE",
            )
            .bind(&material_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(Err)?;
            let inv = sqlx::query(
                "SELECT id, quantity, initialized, active, version FROM inventory WHERE material_id = $1 AND location_id = $2 FOR UPDATE",
            )
            .bind(&material_id)
            .bind(R22_ROOM_ID)
            .fetch_optional(&mut *tx)
            .await
            .map_err(Err)?;

            if let Some(prev) = replay_movement(&mut tx, actor.id, key, &hash, true)
                .await
                .map_err(Ok)?
            {
                return Ok(prev);
            }

            let (Some(l), Some(m), Some(i)) = (loc, mat, inv) else {
                return Err(Ok(AppError::not_found(
                    "Material belum terdaftar dalam stok R22.",
                )));
            };
            let loc_active: bool = l.try_get("active").map_err(Err)?;
            let mat_active: bool = m.try_get("active").map_err(Err)?;
            let inv_active: bool = i.try_get("active").map_err(Err)?;
            if !loc_active || !mat_active || !inv_active {
                return Err(Ok(AppError::conflict(
                    "Material atau konfigurasi stok tidak aktif.",
                )));
            }
            let initialized: bool = i.try_get("initialized").map_err(Err)?;
            if kind != "opening" && !initialized {
                return Err(Ok(AppError::conflict(
                    "Konfirmasikan saldo awal terlebih dahulu.",
                )));
            }
            if kind == "opening" && initialized {
                return Err(Ok(AppError::conflict("Saldo awal sudah dicatat.")));
            }
            let inv_version: i32 = i.try_get("version").map_err(Err)?;
            if expected_version != inv_version {
                return Err(Ok(AppError::conflict(
                    "Saldo berubah. Muat ulang sebelum menghitung selisih.",
                )));
            }

            let inv_id: String = i.try_get("id").map_err(Err)?;
            let inv_qty: Decimal = i.try_get("quantity").map_err(Err)?;
            let before_units = units_from_decimal(inv_qty)
                .map_err(|e| Ok(AppError::bad_request(e)))?;
            let before_str = decimal_string(before_units).map_err(|e| Ok(AppError::bad_request(e)))?;

            let decimal_allowed: bool = m.try_get("decimal_allowed").map_err(Err)?;
            let target_str = validate_count_quantity(&quantity_str, decimal_allowed)
                .map_err(|e| Ok(AppError::bad_request(e)))?;
            let target_units =
                decimal_units(&target_str, false).map_err(|e| Ok(AppError::bad_request(e)))?;
            let delta = target_units - before_units;
            let after_units = before_units + delta;
            if after_units < 0 {
                return Err(Ok(AppError::conflict("Stok tidak mencukupi.")));
            }
            if kind == "adjustment" && delta == 0 {
                return Err(Ok(AppError::bad_request("Jumlah fisik sama dengan saldo.")));
            }
            let qty_str = decimal_string(delta).map_err(|e| Ok(AppError::bad_request(e)))?;
            let after_str = decimal_string(after_units).map_err(|e| Ok(AppError::bad_request(e)))?;
            let qty_dec = decimal_from_units(delta).map_err(|e| Ok(AppError::bad_request(e)))?;
            let after_dec =
                decimal_from_units(after_units).map_err(|e| Ok(AppError::bad_request(e)))?;

            let move_id = Uuid::new_v4().to_string();
            let now = Utc::now();
            let loc_name: String = l.try_get("name").map_err(Err)?;
            let mmid: String = m.try_get("mmid").map_err(Err)?;
            let description: String = m.try_get("description").map_err(Err)?;
            let unit: String = m.try_get("unit").map_err(Err)?;

            sqlx::query(
                "UPDATE inventory SET quantity = $2, initialized = true, version = $3 WHERE id = $1",
            )
            .bind(&inv_id)
            .bind(after_dec)
            .bind(inv_version + 1)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            sqlx::query(
                r#"
                INSERT INTO stock_movements (
                    id, inventory_id, material_id, location_id, mmid, description, unit,
                    location_name, type, quantity, balance_after, packs, pack_size,
                    reference, wo, job, reason, actor_id, actor_name, created_at
                )
                VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,NULL,NULL,'','','',$12,$13,$14,$15)
                "#,
            )
            .bind(&move_id)
            .bind(&inv_id)
            .bind(&material_id)
            .bind(R22_ROOM_ID)
            .bind(&mmid)
            .bind(&description)
            .bind(&unit)
            .bind(&loc_name)
            .bind(kind)
            .bind(qty_dec)
            .bind(after_dec)
            .bind(&reason)
            .bind(actor.id)
            .bind(actor.name)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            sqlx::query(
                r#"
                INSERT INTO stock_idempotency (id, actor_id, request_key, payload_hash, movement_id)
                VALUES ($1, $2, $3, $4, $5)
                "#,
            )
            .bind(Uuid::new_v4().to_string())
            .bind(actor.id)
            .bind(key)
            .bind(&hash)
            .bind(&move_id)
            .execute(&mut *tx)
            .await
            .map_err(Err)?;

            insert_audit(
                &mut tx,
                actor,
                &format!("stock.{kind}"),
                &move_id,
                &json!({
                    "inventoryId": inv_id,
                    "before": before_str,
                    "quantity": qty_str,
                    "balanceAfter": after_str,
                }),
                now,
            )
            .await
            .map_err(Err)?;

            let movement = read_movement_by_id(&mut tx, &move_id)
                .await
                .map_err(Err)?;
            Ok(MovementWriteResultDto {
                movement,
                replayed: false,
            })
        }
        .await;

        match tx_res {
            Ok(res) => {
                if let Err(err) = tx.commit().await {
                    if is_unique_violation(&err) {
                        let mut conn = pool.acquire().await.map_err(db_err)?;
                        if let Some(prev) =
                            replay_movement(&mut conn, actor.id, key, &hash, false).await?
                        {
                            return Ok(prev);
                        }
                    }
                    if is_retryable_pg(&err) {
                        continue;
                    }
                    return Err(db_err(err));
                }
                return Ok(res);
            }
            Err(Ok(app_err)) => return Err(app_err),
            Err(Err(sql_err)) => {
                drop(tx);
                if is_unique_violation(&sql_err) {
                    let mut conn = pool.acquire().await.map_err(db_err)?;
                    if let Some(prev) =
                        replay_movement(&mut conn, actor.id, key, &hash, false).await?
                    {
                        return Ok(prev);
                    }
                }
                if is_retryable_pg(&sql_err) {
                    continue;
                }
                return Err(db_err(sql_err));
            }
        }
    }

    Err(AppError::unavailable(
        "Transaksi sibuk. Coba lagi dengan key yang sama.",
        "WORKER_BUSY",
    ))
}

struct ParsedRequester {
    name: String,
    nik: String,
}

struct ParsedDocLine {
    material_id: String,
    quantity: Option<String>,
    sap_quantity: Option<String>,
    material_version: Option<i32>,
    sap_unit: Option<String>,
    pack_size: Option<String>,
    r22_unit: Option<String>,
}

struct ParsedDocumentInput {
    hec: String,
    wo: String,
    note: String,
    requester: Option<ParsedRequester>,
    source_ref: String,
    reservation_no: String,
    wo_description: String,
    equipment_no: String,
    functional_location: String,
    cost_center: String,
    required_date: Option<NaiveDate>,
    lines: Vec<ParsedDocLine>,
    canonical_value: Value,
}

fn parse_requester(obj: &Map<String, Value>) -> Result<Option<ParsedRequester>, AppError> {
    match obj.get("requester") {
        None => Ok(None),
        Some(v) => {
            let req_obj = as_strict_object(v, &["name", "nik"])?;
            let name = req_trimmed_str(req_obj, "name", 1, 100, "Nama peminta wajib diisi.")?;
            let nik = opt_trimmed_str(req_obj, "nik", 30, "NIK maksimal 30 karakter.")?;
            Ok(Some(ParsedRequester { name, nik }))
        }
    }
}

fn parse_document_input(doc_type: &str, raw_body: &Value) -> Result<ParsedDocumentInput, AppError> {
    match doc_type {
        "consume" | "return" => {
            let allowed: &[&str] = if doc_type == "return" {
                &["hec", "wo", "note", "requester", "sourceRef", "lines"]
            } else {
                &["hec", "wo", "note", "requester", "lines"]
            };
            let obj = as_strict_object(raw_body, allowed)?;
            let hec_raw = obj.get("hec").and_then(Value::as_str).ok_or_else(|| {
                AppError::bad_request("HAC/SAC wajib dengan format XXX-XXX, contoh 452-BU1.")
            })?;
            let hec = normalize_hec(hec_raw);
            if !is_hec(&hec) {
                return Err(AppError::bad_request(
                    "HAC/SAC wajib dengan format XXX-XXX, contoh 452-BU1.",
                ));
            }
            let wo = opt_trimmed_str(obj, "wo", 100, "Nomor WO maksimal 100 karakter.")?;
            let note = opt_trimmed_str(obj, "note", 500, "Keterangan maksimal 500 karakter.")?;
            let requester = parse_requester(obj)?;
            let source_ref = if doc_type == "return" {
                opt_trimmed_str(
                    obj,
                    "sourceRef",
                    100,
                    "Referensi asal maksimal 100 karakter.",
                )?
            } else {
                String::new()
            };

            let raw_lines = obj
                .get("lines")
                .and_then(Value::as_array)
                .ok_or_else(|| AppError::bad_request("Daftar item wajib diisi."))?;
            if raw_lines.is_empty() || raw_lines.len() > 50 {
                return Err(AppError::bad_request("Jumlah baris harus 1–50."));
            }
            let mut lines = Vec::with_capacity(raw_lines.len());
            let mut canonical_lines = Vec::with_capacity(raw_lines.len());
            for item in raw_lines {
                let lo = as_strict_object(item, &["materialId", "quantity"])?;
                let material_id = req_record_id(lo, "materialId")?;
                let quantity = req_positive(lo, "quantity")?;
                canonical_lines.push(json!({ "materialId": material_id, "quantity": quantity }));
                lines.push(ParsedDocLine {
                    material_id,
                    quantity: Some(quantity),
                    sap_quantity: None,
                    material_version: None,
                    sap_unit: None,
                    pack_size: None,
                    r22_unit: None,
                });
            }

            let mut canon = Map::new();
            canon.insert("type".into(), json!(doc_type));
            canon.insert("locationId".into(), json!(R22_ROOM_ID));
            canon.insert("hec".into(), json!(hec));
            canon.insert("wo".into(), json!(wo));
            canon.insert("note".into(), json!(note));
            if let Some(ref rq) = requester {
                canon.insert(
                    "requester".into(),
                    json!({ "name": rq.name, "nik": rq.nik }),
                );
            }
            if doc_type == "return" {
                canon.insert("sourceRef".into(), json!(source_ref));
            }
            canon.insert("lines".into(), Value::Array(canonical_lines));

            Ok(ParsedDocumentInput {
                hec,
                wo,
                note,
                requester,
                source_ref,
                reservation_no: String::new(),
                wo_description: String::new(),
                equipment_no: String::new(),
                functional_location: String::new(),
                cost_center: String::new(),
                required_date: None,
                lines,
                canonical_value: Value::Object(canon),
            })
        }
        "picklist" => {
            let obj = as_strict_object(
                raw_body,
                &[
                    "reservationNo",
                    "wo",
                    "woDescription",
                    "equipmentNo",
                    "functionalLocation",
                    "costCenter",
                    "requiredDate",
                    "lines",
                ],
            )?;
            let reservation_no = opt_trimmed_str(
                obj,
                "reservationNo",
                30,
                "Nomor reservasi maksimal 30 karakter.",
            )?;
            let wo = req_trimmed_str(
                obj,
                "wo",
                1,
                100,
                "Nomor WO wajib diisi (maks 100 karakter).",
            )?;
            let wo_description = opt_trimmed_str(
                obj,
                "woDescription",
                500,
                "Deskripsi WO maksimal 500 karakter.",
            )?;
            let equipment_no = opt_trimmed_str(
                obj,
                "equipmentNo",
                100,
                "Nomor equipment maksimal 100 karakter.",
            )?;
            let functional_location = opt_trimmed_str(
                obj,
                "functionalLocation",
                100,
                "Lokasi fungsional maksimal 100 karakter.",
            )?;
            let cost_center =
                req_trimmed_str(obj, "costCenter", 1, 40, "Cost Center wajib diisi.")?;
            let (required_date, required_date_str) = match obj.get("requiredDate") {
                None => (None, None),
                Some(v) => {
                    let s = v
                        .as_str()
                        .ok_or_else(|| AppError::bad_request("Tanggal tidak valid."))?;
                    if !is_iso_ymd(s) {
                        return Err(AppError::bad_request("Tanggal tidak valid."));
                    }
                    let d = NaiveDate::parse_from_str(s, "%Y-%m-%d")
                        .map_err(|_| AppError::bad_request("Tanggal tidak valid."))?;
                    (Some(d), Some(s.to_string()))
                }
            };

            let raw_lines = obj
                .get("lines")
                .and_then(Value::as_array)
                .ok_or_else(|| AppError::bad_request("Daftar item wajib diisi."))?;
            if raw_lines.is_empty() || raw_lines.len() > 100 {
                return Err(AppError::bad_request("Jumlah baris harus 1–100."));
            }

            let mut lines = Vec::with_capacity(raw_lines.len());
            let mut canonical_lines = Vec::with_capacity(raw_lines.len());
            for item in raw_lines {
                let lo = item
                    .as_object()
                    .ok_or_else(|| AppError::bad_request("Baris item tidak valid."))?;
                if lo.contains_key("sapQuantity") {
                    let lo = as_strict_object(
                        item,
                        &[
                            "materialId",
                            "sapQuantity",
                            "materialVersion",
                            "sapUnit",
                            "packSize",
                            "r22Unit",
                        ],
                    )?;
                    let material_id = req_record_id(lo, "materialId")?;
                    let sap_quantity = req_positive(lo, "sapQuantity")?;
                    let material_version =
                        opt_pos_i32(lo, "materialVersion", "materialVersion tidak valid.")?;
                    let sap_unit = opt_nonempty_trimmed_str(
                        lo,
                        "sapUnit",
                        30,
                        "Satuan SAP wajib 1–30 karakter.",
                    )?;
                    let pack_size = match lo.get("packSize") {
                        None => None,
                        Some(_) => Some(req_positive(lo, "packSize")?),
                    };
                    let r22_unit = opt_nonempty_trimmed_str(
                        lo,
                        "r22Unit",
                        30,
                        "Satuan R22 wajib 1–30 karakter.",
                    )?;

                    let mut cl = Map::new();
                    cl.insert("materialId".into(), json!(material_id));
                    cl.insert("sapQuantity".into(), json!(sap_quantity));
                    if let Some(mv) = material_version {
                        cl.insert("materialVersion".into(), json!(mv));
                    }
                    if let Some(ref su) = sap_unit {
                        cl.insert("sapUnit".into(), json!(su));
                    }
                    if let Some(ref ps) = pack_size {
                        cl.insert("packSize".into(), json!(ps));
                    }
                    if let Some(ref ru) = r22_unit {
                        cl.insert("r22Unit".into(), json!(ru));
                    }
                    canonical_lines.push(Value::Object(cl));
                    lines.push(ParsedDocLine {
                        material_id,
                        quantity: None,
                        sap_quantity: Some(sap_quantity),
                        material_version,
                        sap_unit,
                        pack_size,
                        r22_unit,
                    });
                } else {
                    let lo =
                        as_strict_object(item, &["materialId", "quantity", "materialVersion"])?;
                    let material_id = req_record_id(lo, "materialId")?;
                    let quantity = req_positive(lo, "quantity")?;
                    let material_version =
                        opt_pos_i32(lo, "materialVersion", "materialVersion tidak valid.")?;
                    let mut cl = Map::new();
                    cl.insert("materialId".into(), json!(material_id));
                    cl.insert("quantity".into(), json!(quantity));
                    if let Some(mv) = material_version {
                        cl.insert("materialVersion".into(), json!(mv));
                    }
                    canonical_lines.push(Value::Object(cl));
                    lines.push(ParsedDocLine {
                        material_id,
                        quantity: Some(quantity),
                        sap_quantity: None,
                        material_version,
                        sap_unit: None,
                        pack_size: None,
                        r22_unit: None,
                    });
                }
            }

            let mut canon = Map::new();
            canon.insert("type".into(), json!("picklist"));
            canon.insert("locationId".into(), json!(R22_ROOM_ID));
            canon.insert("reservationNo".into(), json!(reservation_no));
            canon.insert("wo".into(), json!(wo));
            canon.insert("woDescription".into(), json!(wo_description));
            canon.insert("equipmentNo".into(), json!(equipment_no));
            canon.insert("functionalLocation".into(), json!(functional_location));
            canon.insert("costCenter".into(), json!(cost_center));
            if let Some(ref rd) = required_date_str {
                canon.insert("requiredDate".into(), json!(rd));
            }
            canon.insert("lines".into(), Value::Array(canonical_lines));

            Ok(ParsedDocumentInput {
                hec: String::new(),
                wo,
                note: String::new(),
                requester: None,
                source_ref: String::new(),
                reservation_no,
                wo_description,
                equipment_no,
                functional_location,
                cost_center,
                required_date,
                lines,
                canonical_value: Value::Object(canon),
            })
        }
        _ => Err(AppError::bad_request("Jenis dokumen tidak valid.")),
    }
}

async fn read_document_result(
    conn: &mut PgConnection,
    doc_id: &str,
) -> Result<(StockDocumentDto, Vec<MovementDto>), sqlx::Error> {
    let doc_q = format!("SELECT {DOC_SELECT_COLS} FROM stock_documents d WHERE d.id = $1 LIMIT 1");
    let doc_row = sqlx::query(&doc_q)
        .bind(doc_id)
        .fetch_one(&mut *conn)
        .await?;
    let document = document_from_row(&doc_row)?;

    let lines_q = format!(
        "SELECT {MOVE_SELECT_COLS} FROM stock_movements v WHERE v.document_id = $1 AND v.line_no IS NOT NULL ORDER BY v.line_no ASC"
    );
    let line_rows = sqlx::query(&lines_q)
        .bind(doc_id)
        .fetch_all(&mut *conn)
        .await?;
    let lines = line_rows
        .iter()
        .map(movement_from_row)
        .collect::<Result<Vec<_>, _>>()?;
    Ok((document, lines))
}

async fn replay_document(
    conn: &mut PgConnection,
    actor_id: &str,
    key: &str,
    hash: &str,
    lock: bool,
) -> Result<Option<DocumentWriteResultDto>, AppError> {
    let q = if lock {
        "SELECT payload_hash, document_id FROM stock_idempotency WHERE actor_id = $1 AND request_key = $2 FOR UPDATE"
    } else {
        "SELECT payload_hash, document_id FROM stock_idempotency WHERE actor_id = $1 AND request_key = $2"
    };
    let Some(row) = sqlx::query(q)
        .bind(actor_id)
        .bind(key)
        .fetch_optional(&mut *conn)
        .await
        .map_err(db_err)?
    else {
        return Ok(None);
    };
    let old_hash: String = row.try_get("payload_hash").map_err(db_err)?;
    let doc_id: Option<String> = row.try_get("document_id").map_err(db_err)?;
    if old_hash != hash {
        return Err(AppError::conflict(
            "Key sudah digunakan untuk payload berbeda.",
        ));
    }
    let Some(did) = doc_id else {
        return Err(AppError::conflict(
            "Key sudah digunakan untuk payload berbeda.",
        ));
    };
    let (document, lines) = read_document_result(conn, &did).await.map_err(db_err)?;
    Ok(Some(DocumentWriteResultDto {
        document,
        lines,
        replayed: true,
        previous_documents: None,
    }))
}

async fn next_sequence_number(
    conn: &mut PgConnection,
    doc_type: &str,
    prefix: &str,
    year: i32,
) -> Result<String, Result<AppError, sqlx::Error>> {
    let seq: Option<i32> = sqlx::query_scalar(
        r#"
        INSERT INTO stock_document_sequences (type, year, last_value)
        VALUES ($1, $2, 1)
        ON CONFLICT (type, year) DO UPDATE
          SET last_value = stock_document_sequences.last_value + 1
          WHERE stock_document_sequences.last_value < 999999
        RETURNING last_value
        "#,
    )
    .bind(doc_type)
    .bind(year)
    .fetch_optional(conn)
    .await
    .map_err(Err)?;
    let Some(val) = seq else {
        return Err(Ok(AppError::conflict(
            "Kapasitas nomor dokumen tahun ini telah tercapai.",
        )));
    };
    Ok(format!("R22-{prefix}-{year}-{val:06}"))
}

struct LockedMat {
    id: String,
    mmid: String,
    description: String,
    common_name: String,
    unit: String,
    sap_unit: String,
    pack_size: Option<String>,
    decimal_allowed: bool,
    conversion_reviewed: bool,
    active: bool,
    version: i32,
}

struct LockedInv {
    id: String,
    quantity_units: i128,
    quantity_str: String,
    initialized: bool,
    active: bool,
    version: i32,
}

struct ResolvedLine {
    quantity_str: String,
    quantity_units: i128,
    sap_unit: Option<String>,
    sap_quantity: Option<String>,
    pack_size: Option<String>,
    unit: String,
    update_master_unit: bool,
    decimal_allowed: bool,
}

enum TxFail {
    Write(WriteError),
    Sql(sqlx::Error),
}

async fn resolve_document_lines(
    tx: &mut PgConnection,
    doc_type: &str,
    loc_active: bool,
    lines: &[ParsedDocLine],
    locked_mats: &HashMap<String, LockedMat>,
    stocks: &HashMap<String, LockedInv>,
) -> Result<Vec<ResolvedLine>, TxFail> {
    let mut resolved_lines: Vec<ResolvedLine> = Vec::with_capacity(lines.len());
    let mut conflicts: Vec<StockLineConflictDto> = Vec::new();

    for (idx, line) in lines.iter().enumerate() {
        let m = locked_mats
            .get(&line.material_id)
            .expect("material locked above");
        let inv = stocks.get(&line.material_id);
        let mut err_msg = String::new();

        let default_qty = line
            .quantity
            .as_deref()
            .or(line.sap_quantity.as_deref())
            .unwrap_or("0");
        let mut resolved = ResolvedLine {
            quantity_str: default_qty.to_string(),
            quantity_units: 0,
            sap_unit: None,
            sap_quantity: None,
            pack_size: None,
            unit: m.unit.clone(),
            update_master_unit: false,
            decimal_allowed: m.decimal_allowed,
        };

        if !loc_active || !m.active || inv.is_some_and(|i| !i.active) {
            err_msg = "Material atau daftar stok tidak aktif.".to_string();
        } else if inv.is_none() && doc_type != "picklist" {
            err_msg = "Material belum terdaftar dalam stok R22.".to_string();
        } else if inv.is_some_and(|i| !i.initialized) {
            err_msg = "Belum dihitung. Admin perlu mengonfirmasi saldo awal.".to_string();
        } else if let Some(mv) = line.material_version
            && mv != m.version
        {
            err_msg =
                "Konfigurasi material berubah. Hapus baris dan pilih ulang material.".to_string();
        }

        if err_msg.is_empty() {
            if let Some(ref sap_qty) = line.sap_quantity {
                let has_override =
                    line.sap_unit.is_some() || line.pack_size.is_some() || line.r22_unit.is_some();
                if has_override {
                    let (Some(su), Some(ps)) =
                        (line.sap_unit.as_deref(), line.pack_size.as_deref())
                    else {
                        return Err(TxFail::Write(
                            AppError::bad_request(format!(
                                "Baris {} ({}): Satuan kemasan SAP dan faktor konversi harus diisi bersamaan.",
                                idx + 1,
                                m.mmid
                            ))
                            .into(),
                        ));
                    };
                    let target_unit = line.r22_unit.as_deref().unwrap_or(&m.unit);
                    let changing_r22_unit = target_unit != m.unit;
                    if changing_r22_unit {
                        let used = sqlx::query(
                            "SELECT id FROM stock_movements WHERE material_id = $1 LIMIT 1",
                        )
                        .bind(&m.id)
                        .fetch_optional(&mut *tx)
                        .await
                        .map_err(TxFail::Sql)?;
                        if used.is_some() {
                            err_msg = "Satuan R22 terkunci setelah transaksi pertama. Muat ulang baris material.".to_string();
                        }
                    }
                    if err_msg.is_empty() {
                        let target_dec = if changing_r22_unit {
                            allows_decimals(target_unit)
                        } else {
                            m.decimal_allowed
                        };
                        let q_str = sap_to_r22(sap_qty, target_unit, su, Some(ps), target_dec)
                            .map_err(|e| {
                                TxFail::Write(
                                    AppError::bad_request(format!(
                                        "Baris {} ({}): {e}",
                                        idx + 1,
                                        m.mmid
                                    ))
                                    .into(),
                                )
                            })?;
                        let q_units = decimal_units(&q_str, false)
                            .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                        resolved = ResolvedLine {
                            quantity_str: q_str,
                            quantity_units: q_units,
                            sap_unit: Some(su.to_string()),
                            sap_quantity: Some(sap_qty.clone()),
                            pack_size: Some(ps.to_string()),
                            unit: target_unit.to_string(),
                            update_master_unit: changing_r22_unit,
                            decimal_allowed: target_dec,
                        };
                    }
                } else if !m.conversion_reviewed {
                    err_msg = "Konversi lama perlu ditinjau admin; gunakan satuan R22 atau isi konversi kemasan.".to_string();
                } else {
                    let q_str = sap_to_r22(
                        sap_qty,
                        &m.unit,
                        &m.sap_unit,
                        m.pack_size.as_deref(),
                        m.decimal_allowed,
                    )
                    .map_err(|e| {
                        TxFail::Write(
                            AppError::bad_request(format!("Baris {} ({}): {e}", idx + 1, m.mmid))
                                .into(),
                        )
                    })?;
                    let q_units = decimal_units(&q_str, false)
                        .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                    resolved = ResolvedLine {
                        quantity_str: q_str,
                        quantity_units: q_units,
                        sap_unit: Some(m.sap_unit.clone()),
                        sap_quantity: Some(sap_qty.clone()),
                        pack_size: Some(
                            m.pack_size
                                .clone()
                                .unwrap_or_else(|| "1.000000".to_string()),
                        ),
                        unit: m.unit.clone(),
                        update_master_unit: false,
                        decimal_allowed: m.decimal_allowed,
                    };
                }
            } else if let Some(ref qty) = line.quantity {
                let q_str = validate_stock_quantity(qty, m.decimal_allowed).map_err(|e| {
                    TxFail::Write(
                        AppError::bad_request(format!("Baris {} ({}): {e}", idx + 1, m.mmid))
                            .into(),
                    )
                })?;
                let q_units = decimal_units(&q_str, false)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                resolved = ResolvedLine {
                    quantity_str: q_str,
                    quantity_units: q_units,
                    sap_unit: None,
                    sap_quantity: None,
                    pack_size: None,
                    unit: m.unit.clone(),
                    update_master_unit: false,
                    decimal_allowed: m.decimal_allowed,
                };
            }
        }

        if err_msg.is_empty() && doc_type == "consume" {
            let avail_units = inv.map(|i| i.quantity_units).unwrap_or(0);
            if resolved.quantity_units > avail_units {
                err_msg = "Stok tidak mencukupi.".to_string();
            }
        }
        if err_msg.is_empty() && doc_type != "consume" {
            let cur_units = inv.map(|i| i.quantity_units).unwrap_or(0);
            let sum = cur_units.checked_add(resolved.quantity_units);
            if sum.is_none_or(|s| decimal_string(s).is_err()) {
                return Err(TxFail::Write(
                    AppError::bad_request(format!("Baris {}: saldo melampaui kapasitas.", idx + 1))
                        .into(),
                ));
            }
        }

        if !err_msg.is_empty() {
            conflicts.push(StockLineConflictDto {
                line_no: idx + 1,
                material_id: m.id.clone(),
                mmid: m.mmid.clone(),
                available: inv
                    .map(|i| i.quantity_str.clone())
                    .unwrap_or_else(|| "0.000000".to_string()),
                requested: resolved.quantity_str.clone(),
                error: err_msg,
            });
        }
        resolved_lines.push(resolved);
    }

    if !conflicts.is_empty() {
        return Err(TxFail::Write(WriteError::DocumentConflict(conflicts)));
    }
    Ok(resolved_lines)
}

/// `POST /consumables/api/{consume-orders,return-orders,picklist-receipts}`.
pub async fn create_document(
    pool: &PgPool,
    actor: &StockActor<'_>,
    doc_type: &str,
    raw_body: Value,
    idempotency_key: Option<&str>,
) -> Result<DocumentWriteResultDto, WriteError> {
    let action = match doc_type {
        "consume" => "issue",
        "return" => "return",
        "picklist" => "receive",
        _ => return Err(AppError::bad_request("Jenis dokumen tidak valid.").into()),
    };
    require_stock(actor, action)?;

    // Check impersonation before schema parsing, including explicitly supplied null.
    if raw_body
        .as_object()
        .is_some_and(|o| o.contains_key("requester"))
        && !can_consume(actor.role, "onbehalf")
    {
        return Err(AppError::forbidden(
            "Hanya R22 Cashier atau admin yang dapat mengisi peminta lain.",
            "FORBIDDEN",
        )
        .into());
    }

    let input = parse_document_input(doc_type, &raw_body)?;
    let key = idempotency_key
        .filter(|k| is_idempotency_key(k))
        .ok_or_else(|| AppError::bad_request("Idempotency-Key wajib, 8–128 karakter."))?;

    let mut seen_mats = HashSet::with_capacity(input.lines.len());
    for l in &input.lines {
        if !seen_mats.insert(l.material_id.as_str()) {
            return Err(AppError::bad_request("Material duplikat dalam dokumen.").into());
        }
    }

    let hash = sha256_hex(&canonical_json(&input.canonical_value));

    {
        let mut conn = pool.acquire().await.map_err(db_err)?;
        if let Some(prev) = replay_document(&mut conn, actor.id, key, &hash, false).await? {
            return Ok(prev);
        }
    }

    let mut unique_mat_ids: Vec<String> = input
        .lines
        .iter()
        .map(|l| l.material_id.clone())
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    unique_mat_ids.sort();

    for _attempt in 0..3 {
        let mut tx = pool.begin().await.map_err(db_err)?;
        let tx_res: Result<DocumentWriteResultDto, TxFail> = async {
            let loc_row = sqlx::query("SELECT id, name, active FROM locations WHERE id = $1 FOR UPDATE")
                .bind(R22_ROOM_ID)
                .fetch_optional(&mut *tx)
                .await
                .map_err(TxFail::Sql)?
                .ok_or_else(|| {
                    TxFail::Write(
                        AppError::not_found("Konfigurasi R22 belum tersedia. Jalankan migrasi.")
                            .into(),
                    )
                })?;
            let loc_id: String = loc_row.try_get("id").map_err(TxFail::Sql)?;
            let loc_name: String = loc_row.try_get("name").map_err(TxFail::Sql)?;
            let loc_active: bool = loc_row.try_get("active").map_err(TxFail::Sql)?;

            // Stable ascending lock order prevents deadlocks across concurrent multi-line orders.
            let mat_rows = sqlx::query(
                r#"
                SELECT id, mmid, description, common_name, unit, sap_unit, pack_size,
                       decimal_allowed, conversion_reviewed, active, version
                FROM materials
                WHERE id = ANY($1)
                ORDER BY id ASC
                FOR UPDATE
                "#,
            )
            .bind(&unique_mat_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(TxFail::Sql)?;

            let mut locked_mats: HashMap<String, LockedMat> =
                HashMap::with_capacity(mat_rows.len());
            for r in mat_rows {
                let ps_dec: Option<Decimal> = r.try_get("pack_size").map_err(TxFail::Sql)?;
                let m = LockedMat {
                    id: r.try_get("id").map_err(TxFail::Sql)?,
                    mmid: r.try_get("mmid").map_err(TxFail::Sql)?,
                    description: r.try_get("description").map_err(TxFail::Sql)?,
                    common_name: r.try_get("common_name").map_err(TxFail::Sql)?,
                    unit: r.try_get("unit").map_err(TxFail::Sql)?,
                    sap_unit: r.try_get("sap_unit").map_err(TxFail::Sql)?,
                    pack_size: ps_dec.map(|d| format!("{d:.6}")),
                    decimal_allowed: r.try_get("decimal_allowed").map_err(TxFail::Sql)?,
                    conversion_reviewed: r.try_get("conversion_reviewed").map_err(TxFail::Sql)?,
                    active: r.try_get("active").map_err(TxFail::Sql)?,
                    version: r.try_get("version").map_err(TxFail::Sql)?,
                };
                locked_mats.insert(m.id.clone(), m);
            }
            if locked_mats.len() != unique_mat_ids.len() {
                return Err(TxFail::Write(
                    AppError::not_found(
                        "MMID tidak ada pada master. Admin perlu menambahkan material.",
                    )
                    .into(),
                ));
            }

            let inv_rows = sqlx::query(
                r#"
                SELECT id, material_id, quantity, initialized, active, version
                FROM inventory
                WHERE location_id = $1 AND material_id = ANY($2)
                ORDER BY material_id ASC
                FOR UPDATE
                "#,
            )
            .bind(&loc_id)
            .bind(&unique_mat_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(TxFail::Sql)?;

            let mut stocks: HashMap<String, LockedInv> = HashMap::with_capacity(inv_rows.len());
            for r in inv_rows {
                let mid: String = r.try_get("material_id").map_err(TxFail::Sql)?;
                let q_dec: Decimal = r.try_get("quantity").map_err(TxFail::Sql)?;
                let q_units = units_from_decimal(q_dec)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                let q_str = decimal_string(q_units)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                stocks.insert(
                    mid,
                    LockedInv {
                        id: r.try_get("id").map_err(TxFail::Sql)?,
                        quantity_units: q_units,
                        quantity_str: q_str,
                        initialized: r.try_get("initialized").map_err(TxFail::Sql)?,
                        active: r.try_get("active").map_err(TxFail::Sql)?,
                        version: r.try_get("version").map_err(TxFail::Sql)?,
                    },
                );
            }

            if let Some(again) = replay_document(&mut tx, actor.id, key, &hash, true)
                .await
                .map_err(|e| TxFail::Write(e.into()))?
            {
                return Ok(again);
            }

            let resolved_lines = resolve_document_lines(
                &mut tx,
                doc_type,
                loc_active,
                &input.lines,
                &locked_mats,
                &stocks,
            )
            .await?;

            let now = Utc::now();
            let wib_year = now.with_timezone(&wib_offset()).year();
            let prefix = match doc_type {
                "consume" => "CO",
                "return" => "RO",
                _ => "PL",
            };
            let number = next_sequence_number(&mut tx, doc_type, prefix, wib_year)
                .await
                .map_err(|e| match e {
                    Ok(a) => TxFail::Write(a.into()),
                    Err(s) => TxFail::Sql(s),
                })?;

            let extracted_hec = normalize_hec(
                input
                    .functional_location
                    .split_whitespace()
                    .next()
                    .unwrap_or(""),
            );
            let doc_hec = if doc_type == "picklist" {
                if is_hec(&extracted_hec) {
                    extracted_hec
                } else {
                    String::new()
                }
            } else {
                input.hec.clone()
            };
            let doc_note = if doc_type == "picklist" {
                input.wo_description.clone()
            } else {
                input.note.clone()
            };
            let channel = if input.requester.is_some() {
                "cashier"
            } else {
                "self"
            };
            let requester_name = input
                .requester
                .as_ref()
                .map(|r| r.name.as_str())
                .unwrap_or(actor.name);
            let requester_nik = input
                .requester
                .as_ref()
                .map(|r| r.nik.as_str())
                .unwrap_or("");
            let doc_id = Uuid::new_v4().to_string();

            sqlx::query(
                r#"
                INSERT INTO stock_documents (
                    id, number, type, location_id, location_name, hec, wo, note, channel,
                    requester_name, requester_nik, source_ref, reservation_no, equipment_no,
                    functional_location, cost_center, required_date, line_count,
                    actor_id, actor_name, created_at
                )
                VALUES (
                    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21
                )
                "#,
            )
            .bind(&doc_id)
            .bind(&number)
            .bind(doc_type)
            .bind(&loc_id)
            .bind(&loc_name)
            .bind(&doc_hec)
            .bind(&input.wo)
            .bind(&doc_note)
            .bind(channel)
            .bind(requester_name)
            .bind(requester_nik)
            .bind(&input.source_ref)
            .bind(&input.reservation_no)
            .bind(&input.equipment_no)
            .bind(&input.functional_location)
            .bind(&input.cost_center)
            .bind(input.required_date)
            .bind(input.lines.len() as i32)
            .bind(actor.id)
            .bind(actor.name)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(TxFail::Sql)?;

            let mut outbox_mats: Vec<String> = Vec::new();
            let doc_ref = if !input.reservation_no.is_empty() {
                input.reservation_no.as_str()
            } else {
                input.source_ref.as_str()
            };

            for (idx, line) in input.lines.iter().enumerate() {
                let m = locked_mats
                    .get(&line.material_id)
                    .expect("material locked above");
                let resolved = &resolved_lines[idx];

                if resolved.update_master_unit {
                    let ps_dec = opt_decimal_from_str(resolved.pack_size.as_ref())
                        .map_err(|e| TxFail::Write(e.into()))?;
                    sqlx::query(
                        r#"
                        UPDATE materials
                        SET unit = $2,
                            sap_unit = $3,
                            pack_size = $4,
                            decimal_allowed = $5,
                            conversion_reviewed = true,
                            version = $6,
                            updated_at = $7
                        WHERE id = $1
                        "#,
                    )
                    .bind(&m.id)
                    .bind(&resolved.unit)
                    .bind(resolved.sap_unit.as_deref().unwrap_or(&m.sap_unit))
                    .bind(ps_dec)
                    .bind(resolved.decimal_allowed)
                    .bind(m.version + 1)
                    .bind(now)
                    .execute(&mut *tx)
                    .await
                    .map_err(TxFail::Sql)?;

                    insert_audit(
                        &mut tx,
                        actor,
                        "material.saved",
                        &m.id,
                        &json!({
                            "source": "picklist-first-unit",
                            "documentId": doc_id,
                            "unit": resolved.unit,
                            "sapUnit": resolved.sap_unit,
                            "packSize": resolved.pack_size,
                            "decimalAllowed": resolved.decimal_allowed,
                        }),
                        now,
                    )
                    .await
                    .map_err(TxFail::Sql)?;
                    outbox_mats.push(m.id.clone());
                }

                let inv = if let Some(existing) = stocks.remove(&line.material_id) {
                    existing
                } else {
                    let new_inv_id = Uuid::new_v4().to_string();
                    let zero_dec = Decimal::from_i128_with_scale(0, 6);
                    sqlx::query(
                        r#"
                        INSERT INTO inventory (id, material_id, location_id, rack, quantity, initialized, active, version)
                        VALUES ($1, $2, $3, '', $4, true, true, 1)
                        "#,
                    )
                    .bind(&new_inv_id)
                    .bind(&m.id)
                    .bind(&loc_id)
                    .bind(zero_dec)
                    .execute(&mut *tx)
                    .await
                    .map_err(TxFail::Sql)?;
                    if !outbox_mats.contains(&m.id) {
                        outbox_mats.push(m.id.clone());
                    }

                    let opening_id = Uuid::new_v4().to_string();
                    sqlx::query(
                        r#"
                        INSERT INTO stock_movements (
                            id, document_id, line_no, common_name, sap_unit, sap_quantity,
                            inventory_id, material_id, location_id, mmid, description, unit,
                            location_name, type, quantity, balance_after, packs, pack_size,
                            reference, wo, job, reason, actor_id, actor_name, created_at
                        )
                        VALUES (
                            $1,$2,NULL,$3,NULL,NULL,$4,$5,$6,$7,$8,$9,$10,'opening',
                            $11,$11,NULL,NULL,$12,$13,$14,$15,$16,$17,$18
                        )
                        "#,
                    )
                    .bind(&opening_id)
                    .bind(&doc_id)
                    .bind(&m.common_name)
                    .bind(&new_inv_id)
                    .bind(&m.id)
                    .bind(&loc_id)
                    .bind(&m.mmid)
                    .bind(&m.description)
                    .bind(&resolved.unit)
                    .bind(&loc_name)
                    .bind(zero_dec)
                    .bind(doc_ref)
                    .bind(&input.wo)
                    .bind(&doc_hec)
                    .bind(format!("Auto-daftar dari picklist {number}"))
                    .bind(actor.id)
                    .bind(actor.name)
                    .bind(now)
                    .execute(&mut *tx)
                    .await
                    .map_err(TxFail::Sql)?;

                    insert_audit(
                        &mut tx,
                        actor,
                        "stock.opening",
                        &opening_id,
                        &json!({
                            "documentId": doc_id,
                            "inventoryId": new_inv_id,
                            "quantity": "0.000000",
                            "balanceAfter": "0.000000",
                        }),
                        now,
                    )
                    .await
                    .map_err(TxFail::Sql)?;

                    LockedInv {
                        id: new_inv_id,
                        quantity_units: 0,
                        quantity_str: "0.000000".to_string(),
                        initialized: true,
                        active: true,
                        version: 1,
                    }
                };

                let delta = if doc_type == "consume" {
                    -resolved.quantity_units
                } else {
                    resolved.quantity_units
                };
                let after_units = inv.quantity_units + delta;
                let delta_str = decimal_string(delta)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                let after_str = decimal_string(after_units)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                let delta_dec = decimal_from_units(delta)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;
                let after_dec = decimal_from_units(after_units)
                    .map_err(|e| TxFail::Write(AppError::bad_request(e).into()))?;

                let sap_qty_dec = opt_decimal_from_str(resolved.sap_quantity.as_ref())
                    .map_err(|e| TxFail::Write(e.into()))?;
                let pack_size_dec = opt_decimal_from_str(resolved.pack_size.as_ref())
                    .map_err(|e| TxFail::Write(e.into()))?;

                sqlx::query("UPDATE inventory SET quantity = $2, version = $3 WHERE id = $1")
                    .bind(&inv.id)
                    .bind(after_dec)
                    .bind(inv.version + 1)
                    .execute(&mut *tx)
                    .await
                    .map_err(TxFail::Sql)?;

                let move_kind = match doc_type {
                    "consume" => "issue",
                    "picklist" => "receipt",
                    _ => "return",
                };
                let move_id = Uuid::new_v4().to_string();
                sqlx::query(
                    r#"
                    INSERT INTO stock_movements (
                        id, document_id, line_no, common_name, sap_unit, sap_quantity,
                        inventory_id, material_id, location_id, mmid, description, unit,
                        location_name, type, quantity, balance_after, packs, pack_size,
                        reference, wo, job, reason, actor_id, actor_name, created_at
                    )
                    VALUES (
                        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,NULL,$17,
                        $18,$19,$20,'',$21,$22,$23
                    )
                    "#,
                )
                .bind(&move_id)
                .bind(&doc_id)
                .bind((idx + 1) as i32)
                .bind(&m.common_name)
                .bind(&resolved.sap_unit)
                .bind(sap_qty_dec)
                .bind(&inv.id)
                .bind(&m.id)
                .bind(&loc_id)
                .bind(&m.mmid)
                .bind(&m.description)
                .bind(&resolved.unit)
                .bind(&loc_name)
                .bind(move_kind)
                .bind(delta_dec)
                .bind(after_dec)
                .bind(pack_size_dec)
                .bind(doc_ref)
                .bind(&input.wo)
                .bind(&doc_hec)
                .bind(actor.id)
                .bind(actor.name)
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(TxFail::Sql)?;

                let mut move_audit = json!({
                    "documentId": doc_id,
                    "inventoryId": inv.id,
                    "before": inv.quantity_str,
                    "quantity": delta_str,
                    "balanceAfter": after_str,
                });
                if resolved.sap_quantity.is_some()
                    && let Some(obj) = move_audit.as_object_mut()
                {
                    obj.insert("sapUnit".into(), json!(resolved.sap_unit));
                    obj.insert("sapQuantity".into(), json!(resolved.sap_quantity));
                    obj.insert("packSize".into(), json!(resolved.pack_size));
                }
                insert_audit(
                    &mut tx,
                    actor,
                    &format!("stock.{move_kind}"),
                    &move_id,
                    &move_audit,
                    now,
                )
                .await
                .map_err(TxFail::Sql)?;
            }

            sqlx::query(
                r#"
                INSERT INTO stock_idempotency (id, actor_id, request_key, payload_hash, document_id)
                VALUES ($1, $2, $3, $4, $5)
                "#,
            )
            .bind(Uuid::new_v4().to_string())
            .bind(actor.id)
            .bind(key)
            .bind(&hash)
            .bind(&doc_id)
            .execute(&mut *tx)
            .await
            .map_err(TxFail::Sql)?;

            insert_audit(
                &mut tx,
                actor,
                &format!("document.{doc_type}"),
                &doc_id,
                &json!({
                    "id": doc_id,
                    "number": number,
                    "type": doc_type,
                    "hec": doc_hec,
                    "wo": input.wo,
                    "note": doc_note,
                    "channel": channel,
                    "requesterName": requester_name,
                    "requesterNik": requester_nik,
                    "lineCount": input.lines.len(),
                    "lines": input.lines.len(),
                }),
                now,
            )
            .await
            .map_err(TxFail::Sql)?;

            let mut outbox_entries: Vec<(&str, &str, &str)> = outbox_mats
                .iter()
                .map(|mid| ("material", mid.as_str(), "upsert"))
                .collect();
            outbox_entries.push(("document", doc_id.as_str(), "upsert"));
            enqueue_outbox(&mut tx, &outbox_entries)
                .await
                .map_err(TxFail::Sql)?;

            let prior_docs: Vec<StockDocumentDto> =
                if doc_type == "picklist" && !input.reservation_no.is_empty() {
                    let q = format!(
                        r#"
                        SELECT {DOC_SELECT_COLS}
                        FROM stock_documents d
                        WHERE d.type = 'picklist'
                          AND d.reservation_no = $1
                          AND d.id <> $2
                          AND d.location_id = $3
                        ORDER BY d.created_at DESC, d.id DESC
                        LIMIT 50
                        "#
                    );
                    let rows = sqlx::query(&q)
                        .bind(&input.reservation_no)
                        .bind(&doc_id)
                        .bind(&loc_id)
                        .fetch_all(&mut *tx)
                        .await
                        .map_err(TxFail::Sql)?;
                    rows.iter()
                        .map(document_from_row)
                        .collect::<Result<Vec<_>, _>>()
                        .map_err(TxFail::Sql)?
                } else {
                    Vec::new()
                };

            let (document, lines) = read_document_result(&mut tx, &doc_id)
                .await
                .map_err(TxFail::Sql)?;
            Ok(DocumentWriteResultDto {
                document,
                lines,
                replayed: false,
                previous_documents: Some(prior_docs),
            })
        }
        .await;

        match tx_res {
            Ok(res) => {
                if let Err(err) = tx.commit().await {
                    if is_unique_violation(&err) {
                        let mut conn = pool.acquire().await.map_err(db_err)?;
                        if let Some(prev) =
                            replay_document(&mut conn, actor.id, key, &hash, false).await?
                        {
                            return Ok(prev);
                        }
                    }
                    if is_retryable_pg(&err) {
                        continue;
                    }
                    return Err(db_err(err).into());
                }
                return Ok(res);
            }
            Err(TxFail::Write(we)) => return Err(we),
            Err(TxFail::Sql(sql_err)) => {
                drop(tx);
                if is_unique_violation(&sql_err) {
                    let mut conn = pool.acquire().await.map_err(db_err)?;
                    if let Some(prev) =
                        replay_document(&mut conn, actor.id, key, &hash, false).await?
                    {
                        return Ok(prev);
                    }
                }
                if is_retryable_pg(&sql_err) {
                    continue;
                }
                return Err(db_err(sql_err).into());
            }
        }
    }

    Err(AppError::unavailable(
        "Transaksi sedang sibuk. Coba kirim ulang dengan data yang sama.",
        "WORKER_BUSY",
    )
    .into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_consume_and_picklist_payloads_strictly() {
        let ok_consume = json!({
            "hec": "tq.452-bu1",
            "wo": "WO-1",
            "lines": [{ "materialId": "mat-001", "quantity": "2" }]
        });
        let parsed = parse_document_input("consume", &ok_consume).unwrap();
        assert_eq!(parsed.hec, "452-BU1");
        assert_eq!(parsed.lines.len(), 1);
        assert_eq!(parsed.lines[0].quantity.as_deref(), Some("2.000000"));

        // Reject unknown extra key (.strict())
        let bad_extra = json!({
            "hec": "452-BU1",
            "extra": true,
            "lines": [{ "materialId": "mat-001", "quantity": "1" }]
        });
        assert!(parse_document_input("consume", &bad_extra).is_err());

        // Picklist with SAP override
        let ok_pick = json!({
            "wo": "WO-2",
            "costCenter": "G0420",
            "requiredDate": "2026-12-23",
            "lines": [{
                "materialId": "mat-001",
                "sapQuantity": "3",
                "sapUnit": "BOX",
                "packSize": "12",
                "r22Unit": "PCS"
            }]
        });
        let p = parse_document_input("picklist", &ok_pick).unwrap();
        assert_eq!(p.cost_center, "G0420");
        assert_eq!(p.lines[0].sap_quantity.as_deref(), Some("3.000000"));
        assert_eq!(p.lines[0].pack_size.as_deref(), Some("12.000000"));
    }

    #[test]
    fn required_date_rejects_malformed_and_invalid_calendar_dates() {
        for bad in [
            "2026-1-002",
            "2026- 1-02",
            "+2026-1-2 ",
            "2026-02-30",
            "2026/12/23",
            "26-12-2026",
            "",
        ] {
            let payload = json!({
                "wo": "WO-2",
                "costCenter": "G0420",
                "requiredDate": bad,
                "lines": [{ "materialId": "mat-001", "quantity": "1" }]
            });
            assert!(
                parse_document_input("picklist", &payload).is_err(),
                "expected error for requiredDate={bad:?}"
            );
        }
        assert!(is_iso_ymd("2026-12-23"));
        assert!(!is_iso_ymd("2026-1-002"));
        assert!(!is_iso_ymd("2026- 1-02"));
    }

    #[test]
    fn document_line_count_caps_and_rbac_matrix_are_enforced() {
        // 0 lines rejected
        let empty = json!({ "hec": "452-BU1", "lines": [] });
        assert!(parse_document_input("consume", &empty).is_err());

        // 51 consume lines rejected (max 50)
        let lines_51: Vec<Value> = (0..51)
            .map(|i| json!({ "materialId": format!("mat-{i:03}"), "quantity": "1" }))
            .collect();
        let over_consume = json!({ "hec": "452-BU1", "lines": lines_51 });
        assert!(parse_document_input("consume", &over_consume).is_err());

        // 101 picklist lines rejected (max 100)
        let lines_101: Vec<Value> = (0..101)
            .map(|i| json!({ "materialId": format!("mat-{i:03}"), "quantity": "1" }))
            .collect();
        let over_picklist = json!({ "wo": "WO-1", "costCenter": "G0420", "lines": lines_101 });
        assert!(parse_document_input("picklist", &over_picklist).is_err());

        // RBAC matrix across all 4 roles
        let viewer = StockActor {
            id: "u1",
            name: "V",
            role: "viewer",
        };
        let operator = StockActor {
            id: "u2",
            name: "O",
            role: "operator",
        };
        let storekeeper = StockActor {
            id: "u3",
            name: "S",
            role: "storekeeper",
        };
        let admin = StockActor {
            id: "u4",
            name: "A",
            role: "admin",
        };

        assert!(require_stock(&viewer, "read").is_ok());
        for action in ["issue", "return", "receive", "onbehalf", "manage", "audit"] {
            assert!(require_stock(&viewer, action).is_err(), "viewer {action}");
        }
        assert!(require_stock(&operator, "issue").is_ok());
        assert!(require_stock(&operator, "return").is_ok());
        for action in ["receive", "onbehalf", "manage", "audit"] {
            assert!(
                require_stock(&operator, action).is_err(),
                "operator {action}"
            );
        }
        for action in ["issue", "return", "receive", "onbehalf"] {
            assert!(
                require_stock(&storekeeper, action).is_ok(),
                "storekeeper {action}"
            );
        }
        for action in ["manage", "audit"] {
            assert!(
                require_stock(&storekeeper, action).is_err(),
                "storekeeper {action}"
            );
        }
        for action in [
            "read", "issue", "return", "receive", "onbehalf", "manage", "audit",
        ] {
            assert!(require_stock(&admin, action).is_ok(), "admin {action}");
        }
    }
}
