//! Consumables Room R22 YOLO Admin Workbench & Smart-Cascade actions matching `packages/consumables-core/src/yolo.ts`.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use plant_common::yolo::{
    YoloColType, YoloImpactPreview, YoloTableMeta, YoloTablePage, YoloTableSpec, YoloUtilityMeta,
    YoloUtilityResult, browse_workbench_table, col, delete_workbench_rows_conn,
    list_workbench_tables, pg_error_code, update_workbench_row_conn,
};
use rust_decimal::Decimal;
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::ledger::{
    allows_decimals, decimal_from_units, decimal_string, decimal_units, normalize_aliases,
    units_from_decimal, validate_count_quantity,
};
use crate::reads::{R22_ROOM_ID, is_record_id, reconcile};
use crate::writes::StockActor;

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "consumables yolo query failed");
    AppError::internal("Gagal menjalankan operasi YOLO Consumables.")
}

fn ledger_err(msg: String) -> AppError {
    tracing::error!(error = %msg, "consumables yolo ledger decimal error");
    AppError::internal("Gagal menghitung saldo ledger.")
}

fn normalize_ids(raw: Option<&Value>, max: usize) -> Result<Vec<String>, AppError> {
    let arr = raw
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= max)
        .ok_or_else(|| AppError::bad_request(format!("Pilih 1 sampai {max} item.")))?;
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .filter(|s| is_record_id(s))
            .ok_or_else(|| AppError::bad_request("ID tidak valid."))?;
        if seen.insert(s.to_string()) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

async fn insert_audit(
    conn: &mut PgConnection,
    actor: &StockActor<'_>,
    action: &str,
    target_id: &str,
    details: &Value,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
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
    .execute(&mut *conn)
    .await
    .map_err(db_err)?;
    Ok(())
}

async fn enqueue_outbox(
    conn: &mut PgConnection,
    entries: &[(&str, &str, &str)],
) -> Result<(), AppError> {
    if entries.is_empty() {
        return Ok(());
    }
    let entity_types: Vec<&str> = entries.iter().map(|e| e.0).collect();
    let entity_ids: Vec<&str> = entries.iter().map(|e| e.1).collect();
    let ops: Vec<&str> = entries.iter().map(|e| e.2).collect();
    sqlx::query(
        "INSERT INTO search_outbox (entity_type, entity_id, op) SELECT * FROM UNNEST($1::text[], $2::text[], $3::text[])",
    )
    .bind(&entity_types)
    .bind(&entity_ids)
    .bind(&ops)
    .execute(&mut *conn)
    .await
    .map_err(db_err)?;
    Ok(())
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct NegativeBalanceItem {
    inventory_id: String,
    material_id: String,
    mmid: String,
    computed_balance: String,
}

async fn simulate_inventory_balances(
    pool: &PgPool,
    inventory_ids: &[String],
    excluding_movement_ids: &HashSet<&str>,
) -> Result<Vec<NegativeBalanceItem>, AppError> {
    if inventory_ids.is_empty() {
        return Ok(Vec::new());
    }
    let inv_rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"
        SELECT i.id, i.material_id, m.mmid
        FROM inventory i
        JOIN materials m ON m.id = i.material_id
        WHERE i.id = ANY($1)
        "#,
    )
    .bind(inventory_ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let move_rows: Vec<(String, String, Decimal)> = sqlx::query_as(
        r#"
        SELECT id, inventory_id, quantity
        FROM stock_movements
        WHERE inventory_id = ANY($1)
        ORDER BY created_at ASC, id ASC
        "#,
    )
    .bind(inventory_ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut sum_by_inv: HashMap<&str, i128> = HashMap::new();
    for (id, inv_id, qty) in &move_rows {
        if excluding_movement_ids.contains(id.as_str()) {
            continue;
        }
        let units = units_from_decimal(*qty).map_err(ledger_err)?;
        *sum_by_inv.entry(inv_id.as_str()).or_insert(0) += units;
    }

    let mut negatives = Vec::new();
    for (inv_id, material_id, mmid) in inv_rows {
        let balance = *sum_by_inv.get(inv_id.as_str()).unwrap_or(&0);
        if balance < 0 {
            negatives.push(NegativeBalanceItem {
                inventory_id: inv_id,
                material_id,
                mmid,
                computed_balance: decimal_string(balance).map_err(ledger_err)?,
            });
        }
    }
    Ok(negatives)
}

async fn recalculate_inventory_ledger(
    conn: &mut PgConnection,
    actor: &StockActor<'_>,
    inventory_ids: &[String],
    force_clamp_zero: bool,
) -> Result<(Vec<NegativeBalanceItem>, usize), AppError> {
    if inventory_ids.is_empty() {
        return Ok((Vec::new(), 0));
    }

    #[derive(sqlx::FromRow)]
    struct InvJoin {
        id: String,
        material_id: String,
        quantity: Decimal,
        version: i32,
        location_id: String,
        location_name: String,
        description: String,
        common_name: String,
        unit: String,
        mmid: String,
    }

    let inv_rows: Vec<InvJoin> = sqlx::query_as(
        r#"
        SELECT i.id, i.material_id, i.quantity, i.version, i.location_id,
               l.name AS location_name, m.description, m.common_name, m.unit, m.mmid
        FROM inventory i
        JOIN materials m ON m.id = i.material_id
        JOIN locations l ON l.id = i.location_id
        WHERE i.id = ANY($1)
        FOR UPDATE OF i
        "#,
    )
    .bind(inventory_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct MoveRow {
        id: String,
        inventory_id: String,
        quantity: Decimal,
        balance_after: Decimal,
        created_at: DateTime<Utc>,
    }

    let move_rows: Vec<MoveRow> = sqlx::query_as(
        r#"
        SELECT id, inventory_id, quantity, balance_after, created_at
        FROM stock_movements
        WHERE inventory_id = ANY($1)
        ORDER BY created_at ASC, id ASC
        FOR UPDATE
        "#,
    )
    .bind(inventory_ids)
    .fetch_all(&mut *conn)
    .await
    .map_err(db_err)?;

    let mut grouped: HashMap<&str, Vec<&MoveRow>> = HashMap::new();
    for m in &move_rows {
        grouped.entry(m.inventory_id.as_str()).or_default().push(m);
    }

    let mut clamped_items = Vec::new();
    let mut negative_items = Vec::new();
    let mut updated_count = 0usize;

    for inv in &inv_rows {
        let list = grouped
            .get(inv.id.as_str())
            .map(Vec::as_slice)
            .unwrap_or(&[]);
        let mut running: i128 = 0;
        for m in list {
            running += units_from_decimal(m.quantity).map_err(ledger_err)?;
            let next_dec = decimal_from_units(running).map_err(ledger_err)?;
            if m.balance_after != next_dec {
                sqlx::query("UPDATE stock_movements SET balance_after = $1 WHERE id = $2")
                    .bind(next_dec)
                    .bind(&m.id)
                    .execute(&mut *conn)
                    .await
                    .map_err(db_err)?;
            }
        }
        if running < 0 {
            let info = NegativeBalanceItem {
                inventory_id: inv.id.clone(),
                material_id: inv.material_id.clone(),
                mmid: inv.mmid.clone(),
                computed_balance: decimal_string(running).map_err(ledger_err)?,
            };
            negative_items.push(info.clone());
            if !force_clamp_zero {
                continue;
            }
            clamped_items.push(info.clone());
            let adjustment_id = Uuid::new_v4().to_string();
            let adj_qty = decimal_from_units(-running).map_err(ledger_err)?;
            let adj_qty_str = decimal_string(-running).map_err(ledger_err)?;
            let last_ts = list
                .last()
                .map(|m| m.created_at + chrono::Duration::milliseconds(1))
                .unwrap_or_else(Utc::now);
            let adj_at = Utc::now().max(last_ts);

            sqlx::query(
                r#"
                INSERT INTO stock_movements (
                    id, inventory_id, material_id, location_id, mmid, description, common_name,
                    unit, location_name, type, quantity, balance_after, reference, wo, job, reason,
                    actor_id, actor_name, created_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, 'adjustment', $10, 0.000000, 'YOLO-CLAMP', '', '',
                    'Koreksi saldo negatif setelah penghapusan paksa', $11, $12, $13
                )
                "#,
            )
            .bind(&adjustment_id)
            .bind(&inv.id)
            .bind(&inv.material_id)
            .bind(&inv.location_id)
            .bind(&inv.mmid)
            .bind(&inv.description)
            .bind(&inv.common_name)
            .bind(&inv.unit)
            .bind(&inv.location_name)
            .bind(adj_qty)
            .bind(actor.id)
            .bind(actor.name)
            .bind(adj_at)
            .execute(&mut *conn)
            .await
            .map_err(db_err)?;

            insert_audit(
                conn,
                actor,
                "stock.adjustment",
                &adjustment_id,
                &json!({
                    "inventoryId": info.inventory_id,
                    "materialId": info.material_id,
                    "mmid": info.mmid,
                    "computedBalance": info.computed_balance,
                    "quantity": adj_qty_str,
                    "balanceAfter": "0.000000",
                    "reference": "YOLO-CLAMP",
                }),
                Utc::now(),
            )
            .await?;

            sqlx::query(
                "UPDATE inventory SET quantity = 0.000000, version = version + 1 WHERE id = $1",
            )
            .bind(&inv.id)
            .execute(&mut *conn)
            .await
            .map_err(db_err)?;
            updated_count += 1;
            continue;
        }

        let final_dec = decimal_from_units(running).map_err(ledger_err)?;
        if inv.quantity != final_dec {
            sqlx::query("UPDATE inventory SET quantity = $1, version = $2 WHERE id = $3")
                .bind(final_dec)
                .bind(inv.version + 1)
                .bind(&inv.id)
                .execute(&mut *conn)
                .await
                .map_err(db_err)?;
            updated_count += 1;
        }
    }

    if !negative_items.is_empty() && !force_clamp_zero {
        let preview = negative_items
            .iter()
            .map(|n| format!("{} ({})", n.mmid, n.computed_balance))
            .collect::<Vec<_>>()
            .join(", ");
        return Err(AppError::conflict_code(
            format!(
                "Saldo terhitung menjadi negatif untuk: {preview}. Centang opsi paksa untuk menjepit saldo ke 0."
            ),
            "NEGATIVE_BALANCE",
        ));
    }

    Ok((clamped_items, updated_count))
}

async fn trim_or_delete_documents(
    conn: &mut PgConnection,
    document_ids: &[String],
) -> Result<(usize, usize), AppError> {
    let mut seen = HashSet::new();
    let unique: Vec<&str> = document_ids
        .iter()
        .map(String::as_str)
        .filter(|s| !s.is_empty() && seen.insert(*s))
        .collect();

    let mut deleted_docs = 0usize;
    let mut updated_docs = 0usize;
    for doc_id in unique {
        let remaining: Vec<(String, Option<i32>, String, Decimal)> = sqlx::query_as(
            "SELECT id, line_no, type, quantity FROM stock_movements WHERE document_id = $1 FOR UPDATE",
        )
        .bind(doc_id)
        .fetch_all(&mut *conn)
        .await
        .map_err(db_err)?;

        let line_count = remaining.iter().filter(|r| r.1.is_some()).count();
        if line_count == 0 {
            if remaining
                .iter()
                .any(|(_, _, t, qty)| t != "opening" || units_from_decimal(*qty).unwrap_or(1) != 0)
            {
                return Err(AppError::conflict(
                    "Dokumen masih memiliki pergerakan stok tanpa nomor baris.",
                ));
            }
            if !remaining.is_empty() {
                let rem_ids: Vec<String> = remaining.iter().map(|r| r.0.clone()).collect();
                sqlx::query("DELETE FROM stock_idempotency WHERE movement_id = ANY($1)")
                    .bind(&rem_ids)
                    .execute(&mut *conn)
                    .await
                    .map_err(db_err)?;
                sqlx::query("DELETE FROM stock_movements WHERE document_id = $1")
                    .bind(doc_id)
                    .execute(&mut *conn)
                    .await
                    .map_err(db_err)?;
            }
            sqlx::query("DELETE FROM stock_idempotency WHERE document_id = $1")
                .bind(doc_id)
                .execute(&mut *conn)
                .await
                .map_err(db_err)?;
            sqlx::query("DELETE FROM stock_documents WHERE id = $1")
                .bind(doc_id)
                .execute(&mut *conn)
                .await
                .map_err(db_err)?;
            enqueue_outbox(conn, &[("document", doc_id, "delete")]).await?;
            deleted_docs += 1;
        } else {
            sqlx::query("UPDATE stock_documents SET line_count = $1 WHERE id = $2")
                .bind(line_count as i32)
                .bind(doc_id)
                .execute(&mut *conn)
                .await
                .map_err(db_err)?;
            enqueue_outbox(conn, &[("document", doc_id, "upsert")]).await?;
            updated_docs += 1;
        }
    }
    Ok((deleted_docs, updated_docs))
}

pub const CONSUMABLES_WORKBENCH_TABLES: &[YoloTableSpec] = &[
    YoloTableSpec {
        name: "materials",
        label: "Master Material (materials)",
        primary_key: &["id"],
        default_sort_col: "updated_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "mmid",
            "description",
            "common_name",
            "aliases",
            "category",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "mmid",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(80),
            ),
            col(
                "description",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(160),
            ),
            col(
                "common_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(160),
            ),
            col(
                "unit",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "sap_unit",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "aliases",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(500),
            ),
            col(
                "decimal_allowed",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "conversion_reviewed",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "category",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "mrp_type",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "critical",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "pack_size",
                YoloColType::Decimal,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "active",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "version",
                YoloColType::Int,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "source_batch",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "source_date",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(10),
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
            col(
                "updated_at",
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
        name: "inventory",
        label: "Stok R22 (inventory)",
        primary_key: &["id"],
        default_sort_col: "id",
        default_sort_asc: true,
        search_columns: &["id", "material_id", "rack"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "material_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "location_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "rack",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "quantity",
                YoloColType::Decimal,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "initialized",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "active",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "version",
                YoloColType::Int,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "stock_documents",
        label: "Dokumen Stok (stock_documents)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "number",
            "type",
            "hec",
            "wo",
            "requester_name",
            "cost_center",
            "reservation_no",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "number",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "type",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(16),
            ),
            col(
                "hec",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(20),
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
                "note",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(500),
            ),
            col(
                "channel",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(10),
            ),
            col(
                "requester_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "requester_nik",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "source_ref",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "reservation_no",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "equipment_no",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "functional_location",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "cost_center",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(40),
            ),
            col(
                "required_date",
                YoloColType::Date,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "line_count",
                YoloColType::Int,
                false,
                false,
                false,
                false,
                None,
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
        name: "stock_movements",
        label: "Ledger Stok (stock_movements)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "document_id",
            "mmid",
            "description",
            "type",
            "wo",
            "job",
            "reason",
            "actor_name",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "document_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                None,
            ),
            col("line_no", YoloColType::Int, true, false, false, false, None),
            col(
                "inventory_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "material_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "mmid",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(80),
            ),
            col(
                "description",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(160),
            ),
            col(
                "unit",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(30),
            ),
            col(
                "type",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(16),
            ),
            col(
                "quantity",
                YoloColType::Decimal,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "balance_after",
                YoloColType::Decimal,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "reference",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(200),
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
                "job",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(500),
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
                "actor_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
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
        name: "stock_document_sequences",
        label: "Sekuens Nomor Dokumen (stock_document_sequences)",
        primary_key: &["type", "year"],
        default_sort_col: "year",
        default_sort_asc: false,
        search_columns: &["type"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("type", YoloColType::Str, false, true, true, false, None),
            col("year", YoloColType::Int, false, true, true, false, None),
            col(
                "last_value",
                YoloColType::Int,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "stock_idempotency",
        label: "Idempotensi Stok (stock_idempotency)",
        primary_key: &["id"],
        default_sort_col: "id",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "actor_id",
            "request_key",
            "movement_id",
            "document_id",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "actor_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(64),
            ),
            col(
                "request_key",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(128),
            ),
            col(
                "payload_hash",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(64),
            ),
            col(
                "movement_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "document_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    YoloTableSpec {
        name: "catalog_imports",
        label: "Lock Impor Katalog (catalog_imports)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "checksum"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "checksum",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(64),
            ),
            col(
                "row_count",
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
        name: "consumables_audit",
        label: "Audit Consumables (consumables_audit)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "actor_name", "action", "target_id", "details"],
        read_only: false,
        is_audit: true,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "actor_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(64),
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
                "target_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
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
        name: "locations",
        label: "Ruang R22 (locations)",
        primary_key: &["id"],
        default_sort_col: "id",
        default_sort_asc: true,
        search_columns: &["id", "name"],
        read_only: true,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col("name", YoloColType::Str, false, false, true, false, None),
            col("active", YoloColType::Bool, false, false, true, false, None),
            col("version", YoloColType::Int, false, false, true, false, None),
            col(
                "created_at",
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

pub fn consumables_yolo_utilities() -> Vec<YoloUtilityMeta> {
    vec![
        YoloUtilityMeta {
            id: "reconcile-check".into(),
            label: "Cek rekonsiliasi saldo vs ledger".into(),
            description: "Memeriksa apakah ada selisih antara kolom inventory.quantity dan total SUM(stock_movements.quantity).".into(),
            destructive: None,
            require_typed: None,
        },
        YoloUtilityMeta {
            id: "reset-document-sequences".into(),
            label: "Sinkronkan sekuens nomor dokumen".into(),
            description: "Menyelaraskan stock_document_sequences ke nomor maksimum dokumen yang tersimpan per tipe dan tahun.".into(),
            destructive: Some(true),
            require_typed: None,
        },
        YoloUtilityMeta {
            id: "clear-idempotency".into(),
            label: "Bersihkan kunci idempotensi (stock_idempotency)".into(),
            description: "Menghapus seluruh cache replay Idempotency-Key transaksi R22.".into(),
            destructive: Some(true),
            require_typed: None,
        },
        YoloUtilityMeta {
            id: "clear-catalog-imports".into(),
            label: "Hapus lock impor CSV (catalog_imports)".into(),
            description: "Menghapus riwayat checksum impor katalog agar CSV yang sama dapat diimpor ulang bila diperlukan.".into(),
            destructive: Some(true),
            require_typed: None,
        },
    ]
}

pub async fn yolo_preview_delete_materials(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let mats: Vec<(String, String)> =
        sqlx::query_as("SELECT id, mmid FROM materials WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    if mats.len() != ids.len() {
        return Err(AppError::not_found("Sebagian material tidak ditemukan."));
    }

    let inv_rows: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM inventory WHERE material_id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    let move_rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, document_id FROM stock_movements WHERE material_id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;

    let affected_doc_ids: Vec<String> = {
        let mut s = HashSet::new();
        move_rows
            .iter()
            .filter_map(|(_, d)| d.clone())
            .filter(|d| s.insert(d.clone()))
            .collect()
    };

    let mut docs_deleted = 0usize;
    let mut docs_trimmed = 0usize;
    if !affected_doc_ids.is_empty() {
        let move_id_set: HashSet<&str> = move_rows.iter().map(|(id, _)| id.as_str()).collect();
        let all_doc_moves: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT id, document_id FROM stock_movements WHERE document_id = ANY($1) AND line_no IS NOT NULL",
        )
        .bind(&affected_doc_ids)
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
        for doc_id in &affected_doc_ids {
            let rem = all_doc_moves
                .iter()
                .filter(|(mid, did)| {
                    did.as_deref() == Some(doc_id.as_str()) && !move_id_set.contains(mid.as_str())
                })
                .count();
            if rem == 0 {
                docs_deleted += 1;
            } else {
                docs_trimmed += 1;
            }
        }
    }

    let preview_mmids: Vec<&str> = mats.iter().take(4).map(|(_, m)| m.as_str()).collect();
    let ellipsis = if mats.len() > 4 { "…" } else { "" };
    let mut impacts = vec![
        format!(
            "{} master material ({}{ellipsis})",
            mats.len(),
            preview_mmids.join(", ")
        ),
        format!("{} baris stok R22 (inventory)", inv_rows.len()),
        format!(
            "{} baris pergerakan stok (stock_movements)",
            move_rows.len()
        ),
    ];
    if docs_deleted > 0 {
        impacts.push(format!(
            "{docs_deleted} dokumen stok ikut terhapus karena tidak bersisa baris"
        ));
    }
    if docs_trimmed > 0 {
        impacts.push(format!(
            "{docs_trimmed} dokumen multi-baris akan diperbarui jumlah barisnya"
        ));
    }

    Ok(YoloImpactPreview {
        target_count: mats.len(),
        summary: format!(
            "Menghapus permanen {} master material beserta stok dan riwayatnya.",
            mats.len()
        ),
        impacts,
        warnings: None,
        heavy_cascade: mats.len() >= 2 || !move_rows.is_empty() || !inv_rows.is_empty(),
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_materials(
    pool: &PgPool,
    actor: &StockActor<'_>,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    let mats: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT id, mmid, description, unit FROM materials WHERE id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    if mats.len() != ids.len() {
        return Err(AppError::not_found("Sebagian material tidak ditemukan."));
    }

    let inv_rows: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM inventory WHERE material_id = ANY($1) FOR UPDATE")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;
    let move_rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, document_id FROM stock_movements WHERE material_id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;

    let move_ids: Vec<String> = move_rows.iter().map(|(id, _)| id.clone()).collect();
    if !move_ids.is_empty() {
        sqlx::query("DELETE FROM stock_idempotency WHERE movement_id = ANY($1)")
            .bind(&move_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        sqlx::query("DELETE FROM stock_movements WHERE id = ANY($1)")
            .bind(&move_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }

    let doc_ids: Vec<String> = move_rows.iter().filter_map(|(_, d)| d.clone()).collect();
    let (deleted_documents, updated_documents) =
        trim_or_delete_documents(&mut tx, &doc_ids).await?;

    if !inv_rows.is_empty() {
        let inv_ids: Vec<String> = inv_rows.iter().map(|(id,)| id.clone()).collect();
        sqlx::query("DELETE FROM inventory WHERE id = ANY($1)")
            .bind(&inv_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    sqlx::query("DELETE FROM materials WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let outbox_entries: Vec<(&str, &str, &str)> = ids
        .iter()
        .map(|id| ("material", id.as_str(), "delete"))
        .collect();
    enqueue_outbox(&mut tx, &outbox_entries).await?;

    insert_audit(
        &mut tx,
        actor,
        "yolo.material.deleted",
        &ids[0],
        &json!({
            "count": mats.len(),
            "materials": mats.iter().map(|(id, mmid, desc, unit)| json!({
                "id": id, "mmid": mmid, "description": desc, "unit": unit
            })).collect::<Vec<_>>(),
            "deletedInventoryCount": inv_rows.len(),
            "deletedMovementCount": move_ids.len(),
            "deletedDocuments": deleted_documents,
            "updatedDocuments": updated_documents,
        }),
        Utc::now(),
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({
        "deletedCount": mats.len(),
        "deletedInventoryCount": inv_rows.len(),
        "deletedMovementCount": move_ids.len(),
        "deletedDocuments": deleted_documents,
        "updatedDocuments": updated_documents,
    }))
}

pub async fn yolo_preview_delete_inventory(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let inv_rows: Vec<(String, String, String)> = sqlx::query_as(
        r#"
        SELECT i.id, i.material_id, m.mmid
        FROM inventory i
        JOIN materials m ON m.id = i.material_id
        WHERE i.id = ANY($1)
        "#,
    )
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    if inv_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian stok R22 tidak ditemukan."));
    }

    let move_rows: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, document_id FROM stock_movements WHERE inventory_id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    let affected_docs: HashSet<&str> = move_rows.iter().filter_map(|(_, d)| d.as_deref()).collect();

    let preview: Vec<&str> = inv_rows
        .iter()
        .take(4)
        .map(|(_, _, m)| m.as_str())
        .collect();
    let ellipsis = if inv_rows.len() > 4 { "…" } else { "" };
    let mut impacts = vec![
        format!(
            "{} baris stok R22 ({}{ellipsis})",
            inv_rows.len(),
            preview.join(", ")
        ),
        format!(
            "{} baris pergerakan stok (stock_movements)",
            move_rows.len()
        ),
    ];
    if !affected_docs.is_empty() {
        impacts.push(format!(
            "{} dokumen terkait dirapikan atau dihapus jika kosong",
            affected_docs.len()
        ));
    }

    Ok(YoloImpactPreview {
        target_count: inv_rows.len(),
        summary: format!(
            "Mengeluarkan {} item dari stok R22 (master material tetap dipertahankan).",
            inv_rows.len()
        ),
        impacts,
        warnings: None,
        heavy_cascade: inv_rows.len() >= 2 || !move_rows.is_empty(),
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_inventory(
    pool: &PgPool,
    actor: &StockActor<'_>,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    let inv_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, material_id FROM inventory WHERE id = ANY($1) FOR UPDATE")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;
    if inv_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian stok R22 tidak ditemukan."));
    }

    let move_rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, document_id FROM stock_movements WHERE inventory_id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    let move_ids: Vec<String> = move_rows.iter().map(|(id, _)| id.clone()).collect();
    if !move_ids.is_empty() {
        sqlx::query("DELETE FROM stock_idempotency WHERE movement_id = ANY($1)")
            .bind(&move_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        sqlx::query("DELETE FROM stock_movements WHERE id = ANY($1)")
            .bind(&move_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    let doc_ids: Vec<String> = move_rows.iter().filter_map(|(_, d)| d.clone()).collect();
    let (deleted_documents, updated_documents) =
        trim_or_delete_documents(&mut tx, &doc_ids).await?;

    sqlx::query("DELETE FROM inventory WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let outbox: Vec<(&str, &str, &str)> = inv_rows
        .iter()
        .map(|(_, mid)| ("material", mid.as_str(), "upsert"))
        .collect();
    enqueue_outbox(&mut tx, &outbox).await?;

    insert_audit(
        &mut tx,
        actor,
        "yolo.inventory.deleted",
        &ids[0],
        &json!({
            "count": inv_rows.len(),
            "inventoryIds": ids,
            "deletedMovementCount": move_ids.len(),
            "deletedDocuments": deleted_documents,
            "updatedDocuments": updated_documents,
        }),
        Utc::now(),
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({
        "deletedCount": inv_rows.len(),
        "deletedMovementCount": move_ids.len(),
        "deletedDocuments": deleted_documents,
        "updatedDocuments": updated_documents,
    }))
}

pub async fn yolo_force_update_material(
    pool: &PgPool,
    actor: &StockActor<'_>,
    id: &str,
    body: &Map<String, Value>,
) -> Result<Value, AppError> {
    if !is_record_id(id) {
        return Err(AppError::bad_request("ID tidak valid."));
    }
    const ALLOWED: &[&str] = &[
        "mmid",
        "description",
        "commonName",
        "aliases",
        "unit",
        "sapUnit",
        "decimalAllowed",
        "conversionReviewed",
        "category",
        "mrpType",
        "critical",
        "packSize",
        "active",
    ];
    for key in body.keys() {
        if !ALLOWED.contains(&key.as_str()) {
            return Err(AppError::bad_request(format!("Field tidak dikenal: {key}")));
        }
    }
    if body.is_empty() {
        return Err(AppError::bad_request("Tidak ada field yang diubah."));
    }

    let opt_str = |key: &str, min: usize, max: usize| -> Result<Option<String>, AppError> {
        let Some(v) = body.get(key) else {
            return Ok(None);
        };
        let s = v
            .as_str()
            .map(str::trim)
            .filter(|s| {
                let len = s.chars().count();
                len >= min && len <= max
            })
            .ok_or_else(|| AppError::bad_request(format!("Field {key} tidak valid.")))?;
        Ok(Some(s.to_string()))
    };
    let opt_bool = |key: &str| -> Result<Option<bool>, AppError> {
        let Some(v) = body.get(key) else {
            return Ok(None);
        };
        v.as_bool()
            .map(Some)
            .ok_or_else(|| AppError::bad_request(format!("Field {key} harus boolean.")))
    };

    let in_mmid = opt_str("mmid", 1, 80)?;
    let in_desc = opt_str("description", 1, 160)?;
    let in_common = opt_str("commonName", 0, 160)?;
    let in_aliases = match body.get("aliases") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| s.chars().count() <= 500)
                .ok_or_else(|| AppError::bad_request("Field aliases tidak valid."))?;
            Some(normalize_aliases(s).map_err(AppError::bad_request)?)
        }
    };
    let in_unit = opt_str("unit", 1, 30)?;
    let in_sap_unit = opt_str("sapUnit", 0, 30)?;
    let in_decimal = opt_bool("decimalAllowed")?;
    let in_reviewed = opt_bool("conversionReviewed")?;
    let in_category = opt_str("category", 0, 100)?;
    let in_mrp = opt_str("mrpType", 0, 30)?;
    let in_critical = opt_bool("critical")?;
    let in_active = opt_bool("active")?;
    let in_pack_size: Option<Option<Decimal>> = match body.get("packSize") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => {
            let s = v
                .as_str()
                .ok_or_else(|| AppError::bad_request("packSize tidak valid."))?;
            let units = decimal_units(s, false).map_err(AppError::bad_request)?;
            if units <= 0 {
                return Err(AppError::bad_request(
                    "packSize harus lebih besar dari nol.",
                ));
            }
            Some(Some(
                decimal_from_units(units).map_err(AppError::bad_request)?,
            ))
        }
    };

    let now = Utc::now();
    let mut tx = pool.begin().await.map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct MatRow {
        mmid: String,
        description: String,
        common_name: String,
        aliases: String,
        unit: String,
        sap_unit: String,
        decimal_allowed: bool,
        conversion_reviewed: bool,
        category: String,
        mrp_type: String,
        critical: bool,
        pack_size: Option<Decimal>,
        active: bool,
        version: i32,
    }

    let old: MatRow = sqlx::query_as(
        r#"
        SELECT mmid, description, common_name, aliases, unit, sap_unit, decimal_allowed,
               conversion_reviewed, category, mrp_type, critical, pack_size, active, version
        FROM materials WHERE id = $1 FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Material tidak ditemukan."))?;

    let next_mmid = in_mmid.unwrap_or_else(|| old.mmid.clone());
    let next_desc = in_desc.unwrap_or_else(|| old.description.clone());
    let next_common = in_common.unwrap_or_else(|| old.common_name.clone());
    let next_aliases = in_aliases.unwrap_or_else(|| old.aliases.clone());
    let unit_changed = in_unit.is_some();
    let next_unit = in_unit.unwrap_or_else(|| old.unit.clone());
    let raw_sap = in_sap_unit.unwrap_or_else(|| old.sap_unit.clone());
    let next_sap_unit = if raw_sap.is_empty() {
        next_unit.clone()
    } else {
        raw_sap
    };
    let next_decimal = match in_decimal {
        Some(b) => b,
        None if unit_changed => allows_decimals(&next_unit),
        None => old.decimal_allowed,
    };
    let next_reviewed = in_reviewed.unwrap_or(old.conversion_reviewed);
    let next_category = in_category.unwrap_or_else(|| old.category.clone());
    let next_mrp = in_mrp.unwrap_or_else(|| old.mrp_type.clone());
    let next_critical = in_critical.unwrap_or(old.critical);
    let next_pack_size = in_pack_size.unwrap_or(old.pack_size);
    let next_active = in_active.unwrap_or(old.active);
    let next_version = old.version + 1;

    let res = sqlx::query(
        r#"
        UPDATE materials
        SET mmid = $1, description = $2, common_name = $3, aliases = $4, unit = $5,
            sap_unit = $6, decimal_allowed = $7, conversion_reviewed = $8, category = $9,
            mrp_type = $10, critical = $11, pack_size = $12, active = $13, version = $14,
            updated_at = $15
        WHERE id = $16
        "#,
    )
    .bind(&next_mmid)
    .bind(&next_desc)
    .bind(&next_common)
    .bind(&next_aliases)
    .bind(&next_unit)
    .bind(&next_sap_unit)
    .bind(next_decimal)
    .bind(next_reviewed)
    .bind(&next_category)
    .bind(&next_mrp)
    .bind(next_critical)
    .bind(next_pack_size)
    .bind(next_active)
    .bind(next_version)
    .bind(now)
    .bind(id)
    .execute(&mut *tx)
    .await;

    if let Err(err) = res {
        if pg_error_code(&err).as_deref() == Some("23505") {
            return Err(AppError::conflict("MMID sudah dipakai material lain."));
        }
        return Err(db_err(err));
    }

    enqueue_outbox(&mut tx, &[("material", id, "upsert")]).await?;
    insert_audit(
        &mut tx,
        actor,
        "yolo.material.force_updated",
        id,
        &json!({
            "before": {
                "mmid": old.mmid,
                "description": old.description,
                "unit": old.unit,
                "sapUnit": old.sap_unit,
                "packSize": old.pack_size.map(|d| d.to_string()),
                "decimalAllowed": old.decimal_allowed,
                "active": old.active,
            },
            "after": {
                "mmid": next_mmid,
                "description": next_desc,
                "unit": next_unit,
                "sapUnit": next_sap_unit,
                "packSize": next_pack_size.map(|d| d.to_string()),
                "decimalAllowed": next_decimal,
                "active": next_active,
                "version": next_version,
            },
        }),
        now,
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({ "ok": true, "id": id, "version": next_version }))
}

pub async fn yolo_preview_delete_documents(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let docs: Vec<(String, String)> =
        sqlx::query_as("SELECT id, number FROM stock_documents WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    if docs.len() != ids.len() {
        return Err(AppError::not_found("Sebagian dokumen tidak ditemukan."));
    }

    let move_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, inventory_id FROM stock_movements WHERE document_id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;

    let inv_ids: Vec<String> = {
        let mut s = HashSet::new();
        move_rows
            .iter()
            .map(|(_, inv)| inv.clone())
            .filter(|inv| s.insert(inv.clone()))
            .collect()
    };
    let excl: HashSet<&str> = move_rows.iter().map(|(id, _)| id.as_str()).collect();
    let negatives = simulate_inventory_balances(pool, &inv_ids, &excl).await?;

    let warnings = if negatives.is_empty() {
        None
    } else {
        let list = negatives
            .iter()
            .map(|n| format!("{} ({})", n.mmid, n.computed_balance))
            .collect::<Vec<_>>()
            .join(", ");
        Some(vec![format!(
            "Saldo akhir menjadi negatif untuk: {list}. Default akan menolak kecuali Anda mencentang opsi paksa jepit ke 0."
        )])
    };

    let preview: Vec<&str> = docs.iter().take(4).map(|(_, n)| n.as_str()).collect();
    let ellipsis = if docs.len() > 4 { "…" } else { "" };

    Ok(YoloImpactPreview {
        target_count: docs.len(),
        summary: format!(
            "Menghapus permanen {} dokumen stok beserta {} baris pergerakannya dan menghitung ulang saldo R22.",
            docs.len(),
            move_rows.len()
        ),
        impacts: vec![
            format!("{} dokumen ({}{ellipsis})", docs.len(), preview.join(", ")),
            format!(
                "{} baris pergerakan stok (stock_movements)",
                move_rows.len()
            ),
            format!(
                "{} item stok R22 akan dihitung ulang saldonya",
                inv_ids.len()
            ),
        ],
        warnings,
        can_force_clamp_zero: Some(!negatives.is_empty()),
        heavy_cascade: docs.len() >= 2 || !move_rows.is_empty(),
        is_audit: None,
        details: None,
    })
}

pub async fn yolo_delete_documents(
    pool: &PgPool,
    actor: &StockActor<'_>,
    raw_ids: Option<&Value>,
    force_clamp_zero: bool,
) -> Result<Value, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    let docs: Vec<(String, String, String)> = sqlx::query_as(
        "SELECT id, number, type FROM stock_documents WHERE id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    if docs.len() != ids.len() {
        return Err(AppError::not_found("Sebagian dokumen tidak ditemukan."));
    }

    let move_rows: Vec<(String, String)> = sqlx::query_as(
        "SELECT id, inventory_id FROM stock_movements WHERE document_id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    let move_ids: Vec<String> = move_rows.iter().map(|(id, _)| id.clone()).collect();
    let inv_ids: Vec<String> = {
        let mut s = HashSet::new();
        move_rows
            .iter()
            .map(|(_, inv)| inv.clone())
            .filter(|inv| s.insert(inv.clone()))
            .collect()
    };

    sqlx::query("DELETE FROM stock_idempotency WHERE document_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    if !move_ids.is_empty() {
        sqlx::query("DELETE FROM stock_idempotency WHERE movement_id = ANY($1)")
            .bind(&move_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        sqlx::query("DELETE FROM stock_movements WHERE id = ANY($1)")
            .bind(&move_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    sqlx::query("DELETE FROM stock_documents WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let outbox: Vec<(&str, &str, &str)> = ids
        .iter()
        .map(|id| ("document", id.as_str(), "delete"))
        .collect();
    enqueue_outbox(&mut tx, &outbox).await?;

    let (clamped_items, updated_count) =
        recalculate_inventory_ledger(&mut tx, actor, &inv_ids, force_clamp_zero).await?;

    insert_audit(
        &mut tx,
        actor,
        "yolo.document.deleted",
        &ids[0],
        &json!({
            "count": docs.len(),
            "documents": docs.iter().map(|(id, num, typ)| json!({
                "id": id, "number": num, "type": typ
            })).collect::<Vec<_>>(),
            "deletedMovementCount": move_ids.len(),
            "forceClampZero": force_clamp_zero,
            "clampedItems": clamped_items,
        }),
        Utc::now(),
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({
        "deletedCount": docs.len(),
        "deletedMovementCount": move_ids.len(),
        "recalculatedCount": updated_count,
        "clampedItems": clamped_items,
    }))
}

pub async fn yolo_preview_delete_movements(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let move_rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "SELECT id, inventory_id, document_id FROM stock_movements WHERE id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    if move_rows.len() != ids.len() {
        return Err(AppError::not_found(
            "Sebagian baris pergerakan tidak ditemukan.",
        ));
    }

    let inv_ids: Vec<String> = {
        let mut s = HashSet::new();
        move_rows
            .iter()
            .map(|(_, inv, _)| inv.clone())
            .filter(|inv| s.insert(inv.clone()))
            .collect()
    };
    let excl: HashSet<&str> = ids.iter().map(String::as_str).collect();
    let negatives = simulate_inventory_balances(pool, &inv_ids, &excl).await?;

    let doc_ids: Vec<String> = {
        let mut s = HashSet::new();
        move_rows
            .iter()
            .filter_map(|(_, _, d)| d.clone())
            .filter(|d| s.insert(d.clone()))
            .collect()
    };
    let mut docs_deleted = 0usize;
    let mut docs_trimmed = 0usize;
    if !doc_ids.is_empty() {
        let siblings: Vec<(String, Option<String>)> = sqlx::query_as(
            "SELECT id, document_id FROM stock_movements WHERE document_id = ANY($1) AND line_no IS NOT NULL",
        )
        .bind(&doc_ids)
        .fetch_all(pool)
        .await
        .map_err(db_err)?;
        for d_id in &doc_ids {
            let rem = siblings
                .iter()
                .filter(|(mid, did)| {
                    did.as_deref() == Some(d_id.as_str()) && !excl.contains(mid.as_str())
                })
                .count();
            if rem == 0 {
                docs_deleted += 1;
            } else {
                docs_trimmed += 1;
            }
        }
    }

    let warnings = if negatives.is_empty() {
        None
    } else {
        let list = negatives
            .iter()
            .map(|n| format!("{} ({})", n.mmid, n.computed_balance))
            .collect::<Vec<_>>()
            .join(", ");
        Some(vec![format!(
            "Saldo akhir menjadi negatif untuk: {list}. Default akan menolak kecuali opsi paksa jepit ke 0 dicentang."
        )])
    };

    let mut impacts = vec![
        format!("{} baris stock_movements", move_rows.len()),
        format!("{} item stok R22 dihitung ulang saldonya", inv_ids.len()),
    ];
    if docs_deleted > 0 {
        impacts.push(format!(
            "{docs_deleted} dokumen ikut terhapus karena tidak bersisa baris"
        ));
    }
    if docs_trimmed > 0 {
        impacts.push(format!(
            "{docs_trimmed} dokumen multi-baris diperbarui lineCount-nya"
        ));
    }

    Ok(YoloImpactPreview {
        target_count: move_rows.len(),
        summary: format!(
            "Menghapus permanen {} baris pergerakan stok dan menghitung ulang saldo R22.",
            move_rows.len()
        ),
        impacts,
        warnings,
        can_force_clamp_zero: Some(!negatives.is_empty()),
        heavy_cascade: move_rows.len() >= 2 || docs_deleted > 0,
        is_audit: None,
        details: None,
    })
}

pub async fn yolo_delete_movements(
    pool: &PgPool,
    actor: &StockActor<'_>,
    raw_ids: Option<&Value>,
    force_clamp_zero: bool,
) -> Result<Value, AppError> {
    let ids = normalize_ids(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct MoveMeta {
        id: String,
        inventory_id: String,
        document_id: Option<String>,
        mmid: String,
        #[sqlx(rename = "type")]
        kind: String,
        quantity: Decimal,
    }
    let move_rows: Vec<MoveMeta> = sqlx::query_as(
        "SELECT id, inventory_id, document_id, mmid, type, quantity FROM stock_movements WHERE id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    if move_rows.len() != ids.len() {
        return Err(AppError::not_found(
            "Sebagian baris pergerakan tidak ditemukan.",
        ));
    }

    let inv_ids: Vec<String> = {
        let mut s = HashSet::new();
        move_rows
            .iter()
            .map(|m| m.inventory_id.clone())
            .filter(|inv| s.insert(inv.clone()))
            .collect()
    };
    let doc_ids: Vec<String> = move_rows
        .iter()
        .filter_map(|m| m.document_id.clone())
        .collect();

    sqlx::query("DELETE FROM stock_idempotency WHERE movement_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM stock_movements WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let (deleted_documents, updated_documents) =
        trim_or_delete_documents(&mut tx, &doc_ids).await?;
    let (clamped_items, updated_count) =
        recalculate_inventory_ledger(&mut tx, actor, &inv_ids, force_clamp_zero).await?;

    insert_audit(
        &mut tx,
        actor,
        "yolo.movement.deleted",
        &ids[0],
        &json!({
            "count": move_rows.len(),
            "movements": move_rows.iter().map(|m| json!({
                "id": m.id,
                "mmid": m.mmid,
                "type": m.kind,
                "quantity": m.quantity.to_string(),
                "documentId": m.document_id,
            })).collect::<Vec<_>>(),
            "deletedDocuments": deleted_documents,
            "updatedDocuments": updated_documents,
            "forceClampZero": force_clamp_zero,
            "clampedItems": clamped_items,
        }),
        Utc::now(),
    )
    .await?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({
        "deletedCount": move_rows.len(),
        "deletedDocuments": deleted_documents,
        "updatedDocuments": updated_documents,
        "recalculatedCount": updated_count,
        "clampedItems": clamped_items,
    }))
}

pub async fn yolo_override_balance(
    pool: &PgPool,
    actor: &StockActor<'_>,
    body: &Map<String, Value>,
) -> Result<Value, AppError> {
    for key in body.keys() {
        if !matches!(
            key.as_str(),
            "materialId" | "quantity" | "initialized" | "reason" | "mode"
        ) {
            return Err(AppError::bad_request(format!("Field tidak dikenal: {key}")));
        }
    }
    let material_id = body
        .get("materialId")
        .and_then(Value::as_str)
        .filter(|s| is_record_id(s))
        .ok_or_else(|| AppError::bad_request("ID material tidak valid."))?;
    let raw_qty = body
        .get("quantity")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::bad_request("Jumlah target tidak valid."))?;
    let initialized_opt = match body.get("initialized") {
        None => None,
        Some(v) => Some(
            v.as_bool()
                .ok_or_else(|| AppError::bad_request("initialized harus boolean."))?,
        ),
    };
    let reason = body
        .get("reason")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| {
            let len = s.chars().count();
            (1..=500).contains(&len)
        })
        .ok_or_else(|| AppError::bad_request("Alasan harus 1–500 karakter."))?;
    let mode = match body.get("mode") {
        None => "adjustment",
        Some(v) => match v.as_str() {
            Some("adjustment") => "adjustment",
            Some("raw") => "raw",
            _ => return Err(AppError::bad_request("Mode harus adjustment atau raw.")),
        },
    };

    let mut tx = pool.begin().await.map_err(db_err)?;
    let loc = sqlx::query("SELECT id, name FROM locations WHERE id = $1 FOR UPDATE")
        .bind(R22_ROOM_ID)
        .fetch_optional(&mut *tx)
        .await
        .map_err(db_err)?;
    let mat = sqlx::query(
        "SELECT id, mmid, description, common_name, unit, decimal_allowed FROM materials WHERE id = $1 FOR UPDATE",
    )
    .bind(material_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;
    let inv = sqlx::query(
        "SELECT id, quantity, initialized, version FROM inventory WHERE material_id = $1 FOR UPDATE",
    )
    .bind(material_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?;

    let (Some(loc), Some(mat), Some(inv)) = (loc, mat, inv) else {
        return Err(AppError::not_found(
            "Stok R22 untuk material ini tidak ditemukan.",
        ));
    };

    let loc_id: String = loc.try_get("id").map_err(db_err)?;
    let loc_name: String = loc.try_get("name").map_err(db_err)?;
    let mmid: String = mat.try_get("mmid").map_err(db_err)?;
    let description: String = mat.try_get("description").map_err(db_err)?;
    let common_name: String = mat.try_get("common_name").map_err(db_err)?;
    let unit: String = mat.try_get("unit").map_err(db_err)?;
    let decimal_allowed: bool = mat.try_get("decimal_allowed").map_err(db_err)?;

    let inv_id: String = inv.try_get("id").map_err(db_err)?;
    let inv_qty: Decimal = inv.try_get("quantity").map_err(db_err)?;
    let inv_init: bool = inv.try_get("initialized").map_err(db_err)?;
    let inv_ver: i32 = inv.try_get("version").map_err(db_err)?;

    let target_str =
        validate_count_quantity(raw_qty, decimal_allowed).map_err(AppError::bad_request)?;
    let before_units = units_from_decimal(inv_qty).map_err(ledger_err)?;
    let target_units = decimal_units(&target_str, false).map_err(AppError::bad_request)?;
    let target_dec = decimal_from_units(target_units).map_err(ledger_err)?;
    let next_init = initialized_opt.unwrap_or(true);
    let now = Utc::now();

    if mode == "adjustment" {
        let delta = target_units - before_units;
        if delta == 0 && next_init == inv_init {
            return Err(AppError::bad_request("Saldo target dan status sudah sama."));
        }
        if delta != 0 {
            let delta_dec = decimal_from_units(delta).map_err(ledger_err)?;
            sqlx::query(
                r#"
                INSERT INTO stock_movements (
                    id, inventory_id, material_id, location_id, mmid, description, common_name,
                    unit, location_name, type, quantity, balance_after, packs, pack_size,
                    reference, wo, job, reason, actor_id, actor_name, created_at
                ) VALUES (
                    $1, $2, $3, $4, $5, $6, $7, $8, $9, 'adjustment', $10, $11, NULL, NULL,
                    'YOLO-OVERRIDE', '', '', $12, $13, $14, $15
                )
                "#,
            )
            .bind(Uuid::new_v4().to_string())
            .bind(&inv_id)
            .bind(material_id)
            .bind(&loc_id)
            .bind(&mmid)
            .bind(&description)
            .bind(&common_name)
            .bind(&unit)
            .bind(&loc_name)
            .bind(delta_dec)
            .bind(target_dec)
            .bind(reason)
            .bind(actor.id)
            .bind(actor.name)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        }
        sqlx::query(
            "UPDATE inventory SET quantity = $1, initialized = $2, version = $3 WHERE id = $4",
        )
        .bind(target_dec)
        .bind(next_init)
        .bind(inv_ver + 1)
        .bind(&inv_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
        insert_audit(
            &mut tx,
            actor,
            "yolo.balance.overridden",
            &inv_id,
            &json!({
                "materialId": material_id,
                "mmid": mmid,
                "before": inv_qty.to_string(),
                "after": target_str,
                "initialized": next_init,
                "reason": reason,
            }),
            now,
        )
        .await?;
        tx.commit().await.map_err(db_err)?;
        return Ok(json!({
            "ok": true,
            "inventoryId": inv_id,
            "quantity": target_str,
            "mode": "adjustment",
        }));
    }

    sqlx::query("UPDATE inventory SET quantity = $1, initialized = $2, version = $3 WHERE id = $4")
        .bind(target_dec)
        .bind(next_init)
        .bind(inv_ver + 1)
        .bind(&inv_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    insert_audit(
        &mut tx,
        actor,
        "yolo.balance.raw_overridden",
        &inv_id,
        &json!({
            "materialId": material_id,
            "mmid": mmid,
            "before": inv_qty.to_string(),
            "after": target_str,
            "initialized": next_init,
            "reason": reason,
        }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_err)?;
    Ok(json!({
        "ok": true,
        "inventoryId": inv_id,
        "quantity": target_str,
        "mode": "raw",
    }))
}

pub async fn consumables_yolo_list_tables(pool: &PgPool) -> Result<Vec<YoloTableMeta>, AppError> {
    list_workbench_tables(pool, CONSUMABLES_WORKBENCH_TABLES).await
}

pub async fn consumables_yolo_browse_table(
    pool: &PgPool,
    table: &str,
    q: &str,
    page: i64,
    page_size: i64,
) -> Result<YoloTablePage, AppError> {
    browse_workbench_table(
        pool,
        CONSUMABLES_WORKBENCH_TABLES,
        table,
        q,
        page,
        page_size,
    )
    .await
}

pub async fn consumables_yolo_update_table_row(
    pool: &PgPool,
    actor: &StockActor<'_>,
    table: &str,
    key_val: &Value,
    patch_val: &Value,
) -> Result<Value, AppError> {
    let mut tx = pool.begin().await.map_err(db_err)?;
    let outcome = update_workbench_row_conn(
        &mut tx,
        CONSUMABLES_WORKBENCH_TABLES,
        table,
        key_val,
        patch_val,
    )
    .await?;

    if let Some(id) = outcome.key.get("id").and_then(Value::as_str) {
        match table {
            "materials" => {
                enqueue_outbox(&mut tx, &[("material", id, "upsert")]).await?;
            }
            "stock_documents" => {
                enqueue_outbox(&mut tx, &[("document", id, "upsert")]).await?;
            }
            "inventory" => {
                let row: Option<(String,)> =
                    sqlx::query_as("SELECT material_id FROM inventory WHERE id = $1")
                        .bind(id)
                        .fetch_optional(&mut *tx)
                        .await
                        .map_err(db_err)?;
                if let Some((mid,)) = row {
                    enqueue_outbox(&mut tx, &[("material", mid.as_str(), "upsert")]).await?;
                }
            }
            _ => {}
        }
    }

    insert_audit(
        &mut tx,
        actor,
        "yolo.table.updated",
        table,
        &json!({ "table": table, "key": key_val, "patch": patch_val }),
        Utc::now(),
    )
    .await?;
    tx.commit().await.map_err(db_err)?;
    Ok(outcome.to_response_json())
}

pub async fn consumables_yolo_delete_table_rows(
    pool: &PgPool,
    actor: &StockActor<'_>,
    table: &str,
    keys_val: &Value,
) -> Result<Value, AppError> {
    let mut tx = pool.begin().await.map_err(db_err)?;

    let inv_material_ids: Vec<String> = if table == "inventory" {
        let req_ids: Vec<String> = keys_val
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|k| k.get("id").and_then(Value::as_str).map(String::from))
            .collect();
        if req_ids.is_empty() {
            Vec::new()
        } else {
            sqlx::query_scalar("SELECT material_id FROM inventory WHERE id = ANY($1)")
                .bind(&req_ids)
                .fetch_all(&mut *tx)
                .await
                .map_err(db_err)?
        }
    } else {
        Vec::new()
    };

    let outcome =
        delete_workbench_rows_conn(&mut tx, CONSUMABLES_WORKBENCH_TABLES, table, keys_val).await?;

    let deleted_ids: Vec<&str> = outcome
        .keys
        .iter()
        .filter_map(|k| k.get("id").and_then(Value::as_str))
        .collect();
    match table {
        "materials" => {
            let entries: Vec<(&str, &str, &str)> = deleted_ids
                .iter()
                .map(|id| ("material", *id, "delete"))
                .collect();
            enqueue_outbox(&mut tx, &entries).await?;
        }
        "stock_documents" => {
            let entries: Vec<(&str, &str, &str)> = deleted_ids
                .iter()
                .map(|id| ("document", *id, "delete"))
                .collect();
            enqueue_outbox(&mut tx, &entries).await?;
        }
        "inventory" if !inv_material_ids.is_empty() => {
            let entries: Vec<(&str, &str, &str)> = inv_material_ids
                .iter()
                .map(|id| ("material", id.as_str(), "upsert"))
                .collect();
            enqueue_outbox(&mut tx, &entries).await?;
        }
        _ => {}
    }

    insert_audit(
        &mut tx,
        actor,
        "yolo.table.deleted",
        table,
        &json!({ "table": table, "deletedCount": outcome.deleted_count, "keys": outcome.keys }),
        Utc::now(),
    )
    .await?;
    tx.commit().await.map_err(db_err)?;
    Ok(outcome.to_response_json())
}

fn parse_doc_number_seq(number: &str) -> Option<(i32, i32)> {
    let rest = number.strip_prefix("R22-").unwrap_or(number);
    let mut parts = rest.split('-');
    let prefix = parts.next()?;
    if prefix.is_empty() || !prefix.bytes().all(|b| b.is_ascii_uppercase()) {
        return None;
    }
    let year_s = parts.next()?;
    let seq_s = parts.next()?;
    if parts.next().is_some() || year_s.len() != 4 || seq_s.is_empty() {
        return None;
    }
    let year = year_s.parse::<i32>().ok()?;
    let seq = seq_s.parse::<i32>().ok()?;
    Some((year, seq))
}

pub async fn consumables_yolo_run_utility(
    pool: &PgPool,
    utility_id: &str,
) -> Result<YoloUtilityResult, AppError> {
    match utility_id {
        "reconcile-check" => {
            let res = reconcile(pool).await?;
            let count = res.items.len();
            let preview: Vec<_> = res.items.into_iter().take(20).collect();
            let summary = if count > 0 {
                format!("Ditemukan {count} item dengan selisih saldo vs ledger.")
            } else {
                "Rekonsiliasi bersih: seluruh saldo R22 cocok dengan ledger.".into()
            };
            Ok(YoloUtilityResult {
                ok: true,
                summary,
                details: Some(json!({ "mismatchCount": count, "mismatches": preview })),
            })
        }
        "reset-document-sequences" => {
            let mut tx = pool.begin().await.map_err(db_err)?;
            let seqs: Vec<(String, i32, i32)> = sqlx::query_as(
                "SELECT type, year, last_value FROM stock_document_sequences FOR UPDATE",
            )
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;
            let docs: Vec<(String, String)> =
                sqlx::query_as("SELECT type, number FROM stock_documents")
                    .fetch_all(&mut *tx)
                    .await
                    .map_err(db_err)?;

            let mut max_by_key: HashMap<(String, i32), i32> = HashMap::new();
            for (doc_type, num) in docs {
                if let Some((year, seq)) = parse_doc_number_seq(&num) {
                    let entry = max_by_key.entry((doc_type, year)).or_insert(0);
                    if seq > *entry {
                        *entry = seq;
                    }
                }
            }

            let mut updated = 0usize;
            for (seq_type, year, last_val) in seqs {
                let next_val = *max_by_key.get(&(seq_type.clone(), year)).unwrap_or(&0);
                if last_val != next_val {
                    sqlx::query(
                        "UPDATE stock_document_sequences SET last_value = $1 WHERE type = $2 AND year = $3",
                    )
                    .bind(next_val)
                    .bind(&seq_type)
                    .bind(year)
                    .execute(&mut *tx)
                    .await
                    .map_err(db_err)?;
                    updated += 1;
                }
            }
            tx.commit().await.map_err(db_err)?;
            Ok(YoloUtilityResult {
                ok: true,
                summary: format!("Menyelaraskan {updated} sekuens nomor dokumen."),
                details: None,
            })
        }
        "clear-idempotency" => {
            let deleted = sqlx::query("DELETE FROM stock_idempotency")
                .execute(pool)
                .await
                .map_err(db_err)?
                .rows_affected();
            Ok(YoloUtilityResult {
                ok: true,
                summary: format!("Membersihkan {deleted} baris stock_idempotency."),
                details: None,
            })
        }
        "clear-catalog-imports" => {
            let deleted = sqlx::query("DELETE FROM catalog_imports")
                .execute(pool)
                .await
                .map_err(db_err)?
                .rows_affected();
            Ok(YoloUtilityResult {
                ok: true,
                summary: format!("Menghapus {deleted} baris lock catalog_imports."),
                details: None,
            })
        }
        _ => Err(AppError::not_found("Utilitas tidak dikenal.")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_doc_number_seq_handles_r22_and_legacy_formats() {
        assert_eq!(
            parse_doc_number_seq("R22-CO-2026-000123"),
            Some((2026, 123))
        );
        assert_eq!(parse_doc_number_seq("PK-2025-000007"), Some((2025, 7)));
        assert_eq!(parse_doc_number_seq("bad"), None);
    }
}
