//! Bag Filter YOLO Admin Workbench & Smart-Cascade actions matching `packages/bag-core/src/yolo.ts`.

use std::collections::HashSet;

use chrono::{DateTime, SecondsFormat, TimeZone, Utc};
use plant_common::errors::AppError;
use plant_common::yolo::{
    YoloColType, YoloImpactPreview, YoloTableMeta, YoloTablePage, YoloTableSpec, YoloUtilityMeta,
    YoloUtilityResult, browse_workbench_table, col, delete_workbench_rows_conn,
    list_workbench_tables, update_workbench_row_conn,
};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::writes::{BAG_BRANDS, BagActor};

fn format_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "bag filter yolo query failed");
    AppError::internal("Gagal menjalankan operasi YOLO Bag Filter.")
}

fn normalize_batch_ids(raw: Option<&Value>, max: usize) -> Result<Vec<String>, AppError> {
    let arr = raw
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= max)
        .ok_or_else(|| AppError::bad_request(format!("Pilih 1 sampai {max} batch.")))?;
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 36)
            .ok_or_else(|| AppError::bad_request("ID batch tidak valid."))?;
        if seen.insert(s.to_string()) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

fn validate_installation_date(raw: &str, now: DateTime<Utc>) -> Option<DateTime<Utc>> {
    let dt = DateTime::parse_from_rfc3339(raw.trim())
        .ok()?
        .with_timezone(&Utc);
    let min_dt = Utc.with_ymd_and_hms(2000, 1, 1, 0, 0, 0).single()?;
    if dt < min_dt || dt > now {
        return None;
    }
    Some(dt)
}

async fn insert_bag_audit(
    conn: &mut PgConnection,
    batch_id: Option<&str>,
    equipment_code: &str,
    actor: &BagActor<'_>,
    action: &str,
    details: &Value,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
    sqlx::query(
        r#"
        INSERT INTO bag_audit (id, batch_id, equipment_code, actor_id, actor_name, action, details, created_at)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        "#,
    )
    .bind(Uuid::new_v4().to_string())
    .bind(batch_id)
    .bind(equipment_code)
    .bind(actor.id)
    .bind(actor.name)
    .bind(action)
    .bind(details.to_string())
    .bind(now)
    .execute(&mut *conn)
    .await
    .map_err(db_err)?;
    Ok(())
}

pub const BAG_WORKBENCH_TABLES: &[YoloTableSpec] = &[
    YoloTableSpec {
        name: "replacement_batches",
        label: "Batch Penggantian (replacement_batches)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "equipment_code",
            "wo",
            "brand",
            "reason",
            "actor_name",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "equipment_code",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "actor_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "actor_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "installed_at",
                YoloColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "reason",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(500),
            ),
            col(
                "wo",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "brand",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(40),
            ),
            col(
                "position_count",
                YoloColType::Int,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "created_at",
                YoloColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "installations",
        label: "Koordinat Terpasang (installations)",
        primary_key: &["id"],
        default_sort_col: "id",
        default_sort_asc: false,
        search_columns: &["batch_id", "equipment_code", "side"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::BigIntStr, false, true, true, false, None),
            col(
                "batch_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "equipment_code",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col("side", YoloColType::Str, false, false, true, false, None),
            col(
                "compartment",
                YoloColType::Int,
                false,
                false,
                true,
                false,
                None,
            ),
            col("col", YoloColType::Int, false, false, true, false, None),
            col("row_no", YoloColType::Int, false, false, true, false, None),
            col(
                "installed_at",
                YoloColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "batch_cancellations",
        label: "Pembatalan Batch (batch_cancellations)",
        primary_key: &["batch_id"],
        default_sort_col: "cancelled_at",
        default_sort_asc: false,
        search_columns: &["batch_id", "reason", "actor_name"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("batch_id", YoloColType::Str, false, true, true, false, None),
            col(
                "reason",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(500),
            ),
            col(
                "actor_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "actor_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "cancelled_at",
                YoloColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "bag_audit",
        label: "Audit Bag Filter (bag_audit)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "batch_id",
            "equipment_code",
            "actor_name",
            "action",
            "details",
        ],
        read_only: false,
        is_audit: true,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "batch_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "equipment_code",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(16),
            ),
            col(
                "actor_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "actor_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "action",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(64),
            ),
            col(
                "details",
                YoloColType::Text,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "created_at",
                YoloColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "equipment",
        label: "Master Equipment (equipment)",
        primary_key: &["code"],
        default_sort_col: "code",
        default_sort_asc: true,
        search_columns: &["code"],
        read_only: true,
        is_audit: false,
        columns: &[
            col("code", YoloColType::Str, false, true, true, false, None),
            col(
                "per_side",
                YoloColType::Int,
                false,
                false,
                true,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "coordinates",
        label: "Peta Koordinat (coordinates)",
        primary_key: &["equipment_code", "side", "compartment", "col", "row_no"],
        default_sort_col: "equipment_code",
        default_sort_asc: true,
        search_columns: &["equipment_code", "side"],
        read_only: true,
        is_audit: false,
        columns: &[
            col(
                "equipment_code",
                YoloColType::Str,
                false,
                true,
                true,
                false,
                None,
            ),
            col("side", YoloColType::Str, false, true, true, false, None),
            col(
                "compartment",
                YoloColType::Int,
                false,
                true,
                true,
                false,
                None,
            ),
            col("col", YoloColType::Int, false, true, true, false, None),
            col("row_no", YoloColType::Int, false, true, true, false, None),
        ],
    },
    YoloTableSpec {
        name: "data_migrations",
        label: "Migrasi Data (data_migrations)",
        primary_key: &["id"],
        default_sort_col: "completed_at",
        default_sort_asc: false,
        search_columns: &["id"],
        read_only: true,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "completed_at",
                YoloColType::DateTime,
                false,
                false,
                true,
                false,
                None,
            ),
        ],
    },
];

pub fn bag_yolo_utilities() -> Vec<YoloUtilityMeta> {
    vec![YoloUtilityMeta {
        id: "delete-all-cancelled-batches".into(),
        label: "Hapus permanen seluruh batch yang sudah dibatalkan".into(),
        description: "Membersihkan seluruh replacement_batches yang memiliki catatan di batch_cancellations beserta baris installations-nya.".into(),
        destructive: Some(true),
        require_typed: Some(true),
    }]
}

pub async fn yolo_preview_delete_batches(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_batch_ids(raw_ids, 50)?;
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, equipment_code FROM replacement_batches WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    if rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian batch tidak ditemukan."));
    }

    let (inst_cnt,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM installations WHERE batch_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(db_err)?;
    let (cancel_cnt,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM batch_cancellations WHERE batch_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(db_err)?;

    let mut eq_seen = HashSet::new();
    let mut equipment_list = Vec::new();
    for (_, code) in &rows {
        if eq_seen.insert(code.as_str()) {
            equipment_list.push(code.as_str());
        }
    }

    let mut impacts = vec![
        format!(
            "{} batch pada equipment {}",
            rows.len(),
            equipment_list.join(", ")
        ),
        format!("{inst_cnt} baris koordinat pemasangan (installations)"),
    ];
    if cancel_cnt > 0 {
        impacts.push(format!(
            "{cancel_cnt} catatan pembatalan (batch_cancellations)"
        ));
    }

    Ok(YoloImpactPreview {
        target_count: rows.len(),
        summary: format!(
            "Menghapus permanen {} batch penggantian bag dan mengembalikan peta bag ke pemasangan sebelumnya.",
            rows.len()
        ),
        impacts,
        warnings: None,
        heavy_cascade: rows.len() >= 2 || inst_cnt > 0,
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_batches(
    pool: &PgPool,
    actor: &BagActor<'_>,
    raw_ids: Option<&Value>,
    cancelled_only: bool,
) -> Result<Value, AppError> {
    let ids = normalize_batch_ids(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct BatchRow {
        id: String,
        equipment_code: String,
        actor_id: String,
        actor_name: String,
        installed_at: DateTime<Utc>,
        reason: String,
        wo: String,
        brand: Option<String>,
        position_count: i32,
        created_at: DateTime<Utc>,
    }

    let mut batch_rows: Vec<BatchRow> = sqlx::query_as(
        r#"
        SELECT id, equipment_code, actor_id, actor_name, installed_at, reason, wo, brand, position_count, created_at
        FROM replacement_batches
        WHERE id = ANY($1)
        ORDER BY id ASC
        FOR UPDATE
        "#,
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;

    if cancelled_only {
        let cancelled: Vec<(String,)> = sqlx::query_as(
            "SELECT batch_id FROM batch_cancellations WHERE batch_id = ANY($1) FOR UPDATE",
        )
        .bind(&ids)
        .fetch_all(&mut *tx)
        .await
        .map_err(db_err)?;
        let cancelled_set: HashSet<&str> = cancelled.iter().map(|(id,)| id.as_str()).collect();
        batch_rows.retain(|row| cancelled_set.contains(row.id.as_str()));
        if batch_rows.is_empty() {
            tx.commit().await.map_err(db_err)?;
            return Ok(json!({ "deletedCount": 0, "deletedInstallations": 0 }));
        }
    } else if batch_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian batch tidak ditemukan."));
    }

    let locked_ids: Vec<String> = batch_rows.iter().map(|r| r.id.clone()).collect();

    let inst_rows: Vec<(i64,)> =
        sqlx::query_as("SELECT id FROM installations WHERE batch_id = ANY($1) FOR UPDATE")
            .bind(&locked_ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;

    sqlx::query("DELETE FROM batch_cancellations WHERE batch_id = ANY($1)")
        .bind(&locked_ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM installations WHERE batch_id = ANY($1)")
        .bind(&locked_ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM replacement_batches WHERE id = ANY($1)")
        .bind(&locked_ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let now = Utc::now();
    for b in &batch_rows {
        let snapshot = json!({
            "id": b.id,
            "equipmentCode": b.equipment_code,
            "actorId": b.actor_id,
            "actorName": b.actor_name,
            "installedAt": format_iso(b.installed_at),
            "reason": b.reason,
            "wo": b.wo,
            "brand": b.brand,
            "positionCount": b.position_count,
            "createdAt": format_iso(b.created_at),
        });
        insert_bag_audit(
            &mut tx,
            None,
            &b.equipment_code,
            actor,
            "yolo.batch.deleted",
            &json!({
                "deletedBatchId": b.id,
                "count": b.position_count,
                "wo": b.wo,
                "brand": b.brand,
                "reason": b.reason,
                "installedAt": format_iso(b.installed_at),
                "snapshot": snapshot,
            }),
            now,
        )
        .await?;
    }

    tx.commit().await.map_err(db_err)?;
    Ok(json!({
        "deletedCount": batch_rows.len(),
        "deletedInstallations": inst_rows.len(),
    }))
}

pub async fn yolo_update_batch(
    pool: &PgPool,
    actor: &BagActor<'_>,
    id: &str,
    body: &Map<String, Value>,
) -> Result<Value, AppError> {
    if id.is_empty() || id.len() > 36 {
        return Err(AppError::bad_request("ID batch tidak valid."));
    }
    for key in body.keys() {
        if !matches!(key.as_str(), "installedAt" | "wo" | "brand" | "reason") {
            return Err(AppError::bad_request(format!("Field tidak dikenal: {key}")));
        }
    }

    let now = Utc::now();
    let mut new_installed_at: Option<DateTime<Utc>> = None;
    let mut new_wo: Option<String> = None;
    let mut new_brand: Option<Option<String>> = None;
    let mut new_reason: Option<String> = None;

    if let Some(v) = body.get("installedAt") {
        let s = v.as_str().ok_or_else(|| {
            AppError::bad_request(
                "Tanggal pemasangan harus sejak 2000 dan tidak melebihi waktu sekarang.",
            )
        })?;
        let dt = validate_installation_date(s, now).ok_or_else(|| {
            AppError::bad_request(
                "Tanggal pemasangan harus sejak 2000 dan tidak melebihi waktu sekarang.",
            )
        })?;
        new_installed_at = Some(dt);
    }
    if let Some(v) = body.get("wo") {
        let s = v
            .as_str()
            .map(str::trim)
            .filter(|s| s.chars().count() <= 100)
            .ok_or_else(|| AppError::bad_request("WO maksimal 100 karakter."))?;
        new_wo = Some(s.to_string());
    }
    if let Some(v) = body.get("brand") {
        if v.is_null() {
            new_brand = Some(None);
        } else {
            let s = v
                .as_str()
                .filter(|s| BAG_BRANDS.contains(s))
                .ok_or_else(|| AppError::bad_request("Brand tidak valid."))?;
            new_brand = Some(Some(s.to_string()));
        }
    }
    if let Some(v) = body.get("reason") {
        let s = v
            .as_str()
            .map(str::trim)
            .filter(|s| {
                let len = s.chars().count();
                (1..=500).contains(&len)
            })
            .ok_or_else(|| AppError::bad_request("Alasan harus 1–500 karakter."))?;
        new_reason = Some(s.to_string());
    }

    if new_installed_at.is_none() && new_wo.is_none() && new_brand.is_none() && new_reason.is_none()
    {
        return Err(AppError::bad_request("Tidak ada field yang diubah."));
    }

    let mut tx = pool.begin().await.map_err(db_err)?;
    let row = sqlx::query(
        r#"
        SELECT id, equipment_code, installed_at, wo, brand, reason, position_count
        FROM replacement_batches
        WHERE id = $1
        FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Batch tidak ditemukan."))?;

    let old_eq: String = row.try_get("equipment_code").map_err(db_err)?;
    let old_installed_at: DateTime<Utc> = row.try_get("installed_at").map_err(db_err)?;
    let old_wo: String = row.try_get("wo").map_err(db_err)?;
    let old_brand: Option<String> = row.try_get("brand").map_err(db_err)?;
    let old_reason: String = row.try_get("reason").map_err(db_err)?;
    let position_count: i32 = row.try_get("position_count").map_err(db_err)?;

    let next_installed_at = new_installed_at.unwrap_or(old_installed_at);
    let next_wo = new_wo.unwrap_or_else(|| old_wo.clone());
    let next_brand = new_brand.unwrap_or_else(|| old_brand.clone());
    let next_reason = new_reason.unwrap_or_else(|| old_reason.clone());

    sqlx::query(
        "UPDATE replacement_batches SET installed_at = $1, wo = $2, brand = $3, reason = $4 WHERE id = $5",
    )
    .bind(next_installed_at)
    .bind(&next_wo)
    .bind(&next_brand)
    .bind(&next_reason)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;

    if new_installed_at.is_some() {
        sqlx::query("UPDATE installations SET installed_at = $1 WHERE batch_id = $2")
            .bind(next_installed_at)
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }

    insert_bag_audit(
        &mut tx,
        Some(id),
        &old_eq,
        actor,
        "yolo.batch.updated",
        &json!({
            "count": position_count,
            "wo": next_wo,
            "brand": next_brand,
            "reason": next_reason,
            "before": {
                "installedAt": format_iso(old_installed_at),
                "wo": old_wo,
                "brand": old_brand,
                "reason": old_reason,
            },
            "after": {
                "installedAt": format_iso(next_installed_at),
                "wo": next_wo,
                "brand": next_brand,
                "reason": next_reason,
            },
        }),
        Utc::now(),
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({ "ok": true, "id": id }))
}

pub async fn yolo_uncancel_batch(
    pool: &PgPool,
    actor: &BagActor<'_>,
    id: &str,
) -> Result<Value, AppError> {
    if id.is_empty() || id.len() > 36 {
        return Err(AppError::bad_request("ID batch tidak valid."));
    }
    let mut tx = pool.begin().await.map_err(db_err)?;
    let b = sqlx::query(
        "SELECT id, equipment_code, position_count, wo, brand FROM replacement_batches WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Batch tidak ditemukan."))?;

    let cancel = sqlx::query(
        "SELECT batch_id, reason, actor_id, actor_name, cancelled_at FROM batch_cancellations WHERE batch_id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Batch ini tidak dalam status dibatalkan."))?;

    let eq_code: String = b.try_get("equipment_code").map_err(db_err)?;
    let pos_count: i32 = b.try_get("position_count").map_err(db_err)?;
    let wo: String = b.try_get("wo").map_err(db_err)?;
    let brand: Option<String> = b.try_get("brand").map_err(db_err)?;

    let cancel_reason: String = cancel.try_get("reason").map_err(db_err)?;
    let cancel_actor_id: String = cancel.try_get("actor_id").map_err(db_err)?;
    let cancel_actor_name: String = cancel.try_get("actor_name").map_err(db_err)?;
    let cancelled_at: DateTime<Utc> = cancel.try_get("cancelled_at").map_err(db_err)?;

    sqlx::query("DELETE FROM batch_cancellations WHERE batch_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    insert_bag_audit(
        &mut tx,
        Some(id),
        &eq_code,
        actor,
        "yolo.batch.uncancelled",
        &json!({
            "count": pos_count,
            "wo": wo,
            "brand": brand,
            "reason": format!("Pembatalan dicabut oleh YOLO (alasan lama: {cancel_reason})"),
            "previousCancellation": {
                "batchId": id,
                "reason": cancel_reason,
                "actorId": cancel_actor_id,
                "actorName": cancel_actor_name,
                "cancelledAt": format_iso(cancelled_at),
            },
        }),
        Utc::now(),
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({ "ok": true, "id": id }))
}

pub async fn bag_yolo_list_tables(pool: &PgPool) -> Result<Vec<YoloTableMeta>, AppError> {
    list_workbench_tables(pool, BAG_WORKBENCH_TABLES).await
}

pub async fn bag_yolo_browse_table(
    pool: &PgPool,
    table: &str,
    q: &str,
    page: i64,
    page_size: i64,
) -> Result<YoloTablePage, AppError> {
    browse_workbench_table(pool, BAG_WORKBENCH_TABLES, table, q, page, page_size).await
}

pub async fn bag_yolo_update_table_row(
    pool: &PgPool,
    actor: &BagActor<'_>,
    table: &str,
    key_val: &Value,
    patch_val: &Value,
) -> Result<Value, AppError> {
    let mut tx = pool.begin().await.map_err(db_err)?;
    let outcome =
        update_workbench_row_conn(&mut tx, BAG_WORKBENCH_TABLES, table, key_val, patch_val).await?;
    insert_bag_audit(
        &mut tx,
        None,
        "YOLO",
        actor,
        "yolo.table.updated",
        &json!({ "table": table, "key": key_val, "patch": patch_val }),
        Utc::now(),
    )
    .await?;
    tx.commit().await.map_err(db_err)?;
    Ok(outcome.to_response_json())
}

pub async fn bag_yolo_delete_table_rows(
    pool: &PgPool,
    actor: &BagActor<'_>,
    table: &str,
    keys_val: &Value,
) -> Result<Value, AppError> {
    let mut tx = pool.begin().await.map_err(db_err)?;
    let outcome =
        delete_workbench_rows_conn(&mut tx, BAG_WORKBENCH_TABLES, table, keys_val).await?;
    insert_bag_audit(
        &mut tx,
        None,
        "YOLO",
        actor,
        "yolo.table.deleted",
        &json!({ "table": table, "deletedCount": outcome.deleted_count, "keys": outcome.keys }),
        Utc::now(),
    )
    .await?;
    tx.commit().await.map_err(db_err)?;
    Ok(outcome.to_response_json())
}

pub async fn bag_yolo_run_utility(
    pool: &PgPool,
    actor: &BagActor<'_>,
    utility_id: &str,
) -> Result<YoloUtilityResult, AppError> {
    if utility_id == "delete-all-cancelled-batches" {
        let cancelled: Vec<(String,)> =
            sqlx::query_as("SELECT batch_id FROM batch_cancellations ORDER BY batch_id ASC")
                .fetch_all(pool)
                .await
                .map_err(db_err)?;
        if cancelled.is_empty() {
            return Ok(YoloUtilityResult {
                ok: true,
                summary: "Tidak ada batch berstatus batal.".into(),
                details: None,
            });
        }
        let ids: Vec<Value> = cancelled
            .into_iter()
            .map(|(id,)| Value::String(id))
            .collect();
        let mut total_deleted: u64 = 0;
        let mut total_inst: u64 = 0;
        for chunk in ids.chunks(50) {
            let chunk_val = Value::Array(chunk.to_vec());
            let res = yolo_delete_batches(pool, actor, Some(&chunk_val), true).await?;
            total_deleted += res.get("deletedCount").and_then(Value::as_u64).unwrap_or(0);
            total_inst += res
                .get("deletedInstallations")
                .and_then(Value::as_u64)
                .unwrap_or(0);
        }
        return Ok(YoloUtilityResult {
            ok: true,
            summary: format!(
                "Menghapus permanen {total_deleted} batch batal dan {total_inst} baris instalasi."
            ),
            details: None,
        });
    }
    Err(AppError::not_found("Utilitas tidak dikenal."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_installation_date_checks_lower_and_upper_bounds() {
        let now = Utc.with_ymd_and_hms(2026, 12, 24, 12, 0, 0).unwrap();
        assert!(validate_installation_date("1999-12-31T23:59:59Z", now).is_none());
        assert!(validate_installation_date("2000-01-01T00:00:00Z", now).is_some());
        assert!(validate_installation_date("2026-12-24T12:00:00Z", now).is_some());
        assert!(validate_installation_date("2026-12-24T12:00:01Z", now).is_none());
        assert!(validate_installation_date("not-a-date", now).is_none());
    }

    #[test]
    fn normalize_batch_ids_deduplicates_and_enforces_bounds() {
        assert!(normalize_batch_ids(None, 50).is_err());
        assert!(normalize_batch_ids(Some(&json!([])), 50).is_err());
        let too_many: Vec<Value> = (0..51).map(|i| json!(format!("id-{i}"))).collect();
        assert!(normalize_batch_ids(Some(&Value::Array(too_many)), 50).is_err());
        assert!(normalize_batch_ids(Some(&json!([""])), 50).is_err());
        assert!(normalize_batch_ids(Some(&json!(["a".repeat(37)])), 50).is_err());
        assert!(normalize_batch_ids(Some(&json!([123])), 50).is_err());

        let deduped = normalize_batch_ids(Some(&json!([" b-1 ", "b-2", "b-1"])), 50).unwrap();
        assert_eq!(deduped, vec!["b-1".to_string(), "b-2".to_string()]);
    }
}
