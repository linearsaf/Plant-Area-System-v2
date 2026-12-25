//! Operator CLI logic for Consumable Room R22 (`reconcile`, `import`).
use std::collections::{HashMap, HashSet};

use chrono::{NaiveDate, Utc};
use plant_common::errors::AppError;
use serde::Serialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::ledger::allows_decimals;
use crate::models::ReconciliationDiffDto;
use crate::reads::reconcile;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CatalogRow {
    pub mmid: String,
    pub description: String,
    pub common_name: String,
    pub unit: String,
    pub mrp_type: String,
    pub critical: bool,
    pub source_date: String,
    pub category: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ParsedCatalog {
    pub batch: String,
    pub checksum: String,
    pub rows: Vec<CatalogRow>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CatalogImportResult {
    pub batch: String,
    pub count: usize,
    pub inserted: usize,
    pub replayed: bool,
    pub applied: bool,
}

pub fn sanitize_ops_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("postgresql://")
        || lower.contains("postgres://")
        || lower.contains("password")
        || lower.contains("secret")
    {
        return "Operasi gagal; periksa file/koneksi (detail sensitif tidak dicatat).".to_string();
    }
    raw.chars().take(240).collect()
}

pub async fn reconcile_stock_ledger(pool: &PgPool) -> Result<Vec<ReconciliationDiffDto>, AppError> {
    reconcile(pool).await.map(|r| r.items)
}

fn is_valid_batch(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 100
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

fn is_valid_iso_date(s: &str) -> bool {
    s.len() == 10 && NaiveDate::parse_from_str(s, "%Y-%m-%d").is_ok()
}

pub fn parse_catalog(contents: &str) -> Result<ParsedCatalog, AppError> {
    let val: Value = serde_json::from_str(contents)
        .map_err(|_| AppError::bad_request("JSON katalog tidak valid."))?;
    let Some(obj) = val.as_object() else {
        return Err(AppError::bad_request("Format katalog tidak sesuai."));
    };
    let Some(batch) = obj.get("batch").and_then(Value::as_str) else {
        return Err(AppError::bad_request("Format katalog tidak sesuai."));
    };
    let Some(raw_rows) = obj.get("rows").and_then(Value::as_array) else {
        return Err(AppError::bad_request("Format katalog tidak sesuai."));
    };
    if !is_valid_batch(batch) || raw_rows.is_empty() || raw_rows.len() > 100_000 {
        return Err(AppError::bad_request("Format katalog tidak sesuai."));
    }

    let mut seen: HashSet<String> = HashSet::new();
    let mut rows = Vec::with_capacity(raw_rows.len());
    for (idx, item) in raw_rows.iter().enumerate() {
        let row_no = idx + 1;
        let Some(arr) = item.as_array() else {
            return Err(AppError::bad_request(format!(
                "Baris {row_no}: diperlukan 10 kolom."
            )));
        };
        if arr.len() != 10 {
            return Err(AppError::bad_request(format!(
                "Baris {row_no}: diperlukan 10 kolom."
            )));
        }
        let invalid = || AppError::bad_request(format!("Baris {row_no}: data master tidak valid."));

        let mmid = arr[0].as_str().ok_or_else(invalid)?;
        let description = arr[1].as_str().ok_or_else(invalid)?;
        let common_name = arr[2].as_str().ok_or_else(invalid)?;
        let unit = arr[3].as_str().ok_or_else(invalid)?;
        let mrp_type = arr[4].as_str().ok_or_else(invalid)?;
        let critical_num = arr[5].as_i64().ok_or_else(invalid)?;
        let source_date = arr[6].as_str().ok_or_else(invalid)?;
        let old_stock = arr[7].as_f64().ok_or_else(invalid)?;
        let old_value = arr[8].as_f64().ok_or_else(invalid)?;
        let category = arr[9].as_str().ok_or_else(invalid)?;

        if mmid.trim().is_empty()
            || mmid.len() > 80
            || description.trim().is_empty()
            || description.len() > 160
            || common_name.len() > 160
            || unit.trim().is_empty()
            || unit.len() > 30
            || mrp_type.len() > 30
            || category.trim().is_empty()
            || category.len() > 100
            || !(critical_num == 0 || critical_num == 1)
            || !is_valid_iso_date(source_date)
            || !old_stock.is_finite()
            || !old_value.is_finite()
        {
            return Err(invalid());
        }

        let key = mmid.trim().to_ascii_uppercase();
        if !seen.insert(key) {
            return Err(AppError::bad_request(format!(
                "Kode duplikat pada baris {row_no}."
            )));
        }

        rows.push(CatalogRow {
            mmid: mmid.trim().to_string(),
            description: description.trim().to_string(),
            common_name: common_name.trim().to_string(),
            unit: unit.trim().to_string(),
            mrp_type: mrp_type.trim().to_string(),
            critical: critical_num == 1,
            source_date: source_date.to_string(),
            category: category.trim().to_string(),
        });
    }

    let checksum = hex::encode(Sha256::digest(contents.as_bytes()));
    Ok(ParsedCatalog {
        batch: batch.to_string(),
        checksum,
        rows,
    })
}

pub async fn import_catalog(
    pool: &PgPool,
    contents: &str,
    apply: bool,
) -> Result<CatalogImportResult, AppError> {
    let data = parse_catalog(contents)?;
    let mut tx = pool.begin().await.map_err(|_| {
        AppError::unavailable(
            "Impor belum dapat diverifikasi. Periksa koneksi database.",
            "DB_UNAVAILABLE",
        )
    })?;

    sqlx::query("LOCK TABLE materials IN SHARE ROW EXCLUSIVE MODE")
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mengunci tabel materials."))?;

    let old = sqlx::query("SELECT checksum FROM catalog_imports WHERE id = $1 FOR UPDATE")
        .bind(&data.batch)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memeriksa batch impor sebelumnya."))?;

    if let Some(row) = old {
        let existing_checksum: String = row
            .try_get("checksum")
            .map_err(|_| AppError::internal("Skema catalog_imports tidak sesuai."))?;
        if existing_checksum != data.checksum {
            return Err(AppError::conflict_code(
                "Batch impor yang sama memiliki checksum berbeda.",
                "IMPORT_CONFLICT",
            ));
        }
        tx.commit().await.ok();
        return Ok(CatalogImportResult {
            batch: data.batch,
            count: data.rows.len(),
            inserted: 0,
            replayed: true,
            applied: false,
        });
    }

    let existing_rows = sqlx::query(
        "SELECT mmid, description, common_name, unit, mrp_type, critical, source_date, category FROM materials",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal membaca master material."))?;

    let mut by_code: HashMap<String, CatalogRow> = HashMap::with_capacity(existing_rows.len());
    for r in existing_rows {
        let row = CatalogRow {
            mmid: r.try_get("mmid").unwrap_or_default(),
            description: r.try_get("description").unwrap_or_default(),
            common_name: r.try_get("common_name").unwrap_or_default(),
            unit: r.try_get("unit").unwrap_or_default(),
            mrp_type: r.try_get("mrp_type").unwrap_or_default(),
            critical: r.try_get("critical").unwrap_or(false),
            source_date: r.try_get("source_date").unwrap_or_default(),
            category: r.try_get("category").unwrap_or_default(),
        };
        by_code.insert(row.mmid.to_ascii_uppercase(), row);
    }

    let mut new_rows: Vec<&CatalogRow> = Vec::new();
    for m in &data.rows {
        if let Some(cur) = by_code.get(&m.mmid.to_ascii_uppercase()) {
            if cur != m {
                return Err(AppError::conflict_code(
                    format!(
                        "Konflik master pada MMID {}; tidak ada data diubah.",
                        m.mmid
                    ),
                    "MATERIAL_CONFLICT",
                ));
            }
        } else {
            new_rows.push(m);
        }
    }

    let inserted = new_rows.len();
    if apply {
        let now = Utc::now();
        for m in new_rows {
            let id = Uuid::new_v4().to_string();
            let decimal_allowed = allows_decimals(&m.unit);
            sqlx::query(
                "INSERT INTO materials \
                 (id, mmid, description, common_name, unit, sap_unit, mrp_type, critical, source_date, \
                  category, decimal_allowed, source_batch, pack_size, version, active, created_at, updated_at) \
                 VALUES ($1,$2,$3,$4,$5,$5,$6,$7,$8,$9,$10,$11,NULL,1,true,$12,$12)",
            )
            .bind(&id)
            .bind(&m.mmid)
            .bind(&m.description)
            .bind(&m.common_name)
            .bind(&m.unit)
            .bind(&m.mrp_type)
            .bind(m.critical)
            .bind(&m.source_date)
            .bind(&m.category)
            .bind(decimal_allowed)
            .bind(&data.batch)
            .bind(now)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal menyimpan master material baru."))?;
        }

        sqlx::query(
            "INSERT INTO catalog_imports (id, checksum, row_count, created_at) VALUES ($1,$2,$3,$4)",
        )
        .bind(&data.batch)
        .bind(&data.checksum)
        .bind(data.rows.len() as i32)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mencatat batch catalog_imports."))?;

        let details = json!({
            "checksum": data.checksum,
            "count": data.rows.len(),
            "inserted": inserted,
        })
        .to_string();
        sqlx::query(
            "INSERT INTO consumables_audit (id, actor_id, actor_name, action, target_id, details, created_at) \
             VALUES ($1,'system:catalog-import','Catalog import','catalog.imported',$2,$3,$4)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&data.batch)
        .bind(details)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mencatat audit impor."))?;
    }

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal commit transaksi impor."))?;

    Ok(CatalogImportResult {
        batch: data.batch,
        count: data.rows.len(),
        inserted,
        replayed: false,
        applied: apply,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_import_validates_schema_duplicates_and_normalizes_fields() {
        let valid = json!({
            "batch": "r22-2026-01",
            "rows": [
                [" 00012 ", " Bearing 6205 ", " Laher ", " PCS ", " PD ", 1, "2026-01-15", 10, 50000, " Mechanical "]
            ]
        })
        .to_string();
        let parsed = parse_catalog(&valid).unwrap();
        assert_eq!(parsed.batch, "r22-2026-01");
        assert_eq!(parsed.checksum.len(), 64);
        assert_eq!(parsed.rows.len(), 1);
        assert_eq!(parsed.rows[0].mmid, "00012");
        assert_eq!(parsed.rows[0].description, "Bearing 6205");
        assert_eq!(parsed.rows[0].common_name, "Laher");
        assert!(parsed.rows[0].critical);

        let dup = json!({
            "batch": "r22-dup",
            "rows": [
                ["00012", "A", "", "PCS", "PD", 0, "2026-01-15", 0, 0, "Cat"],
                ["00012", "B", "", "PCS", "PD", 0, "2026-01-15", 0, 0, "Cat"]
            ]
        })
        .to_string();
        assert!(parse_catalog(&dup).is_err());

        let bad_date = json!({
            "batch": "r22-date",
            "rows": [["00012", "A", "", "PCS", "PD", 0, "2026-02-30", 0, 0, "Cat"]]
        })
        .to_string();
        assert!(parse_catalog(&bad_date).is_err());
    }

    #[test]
    fn consumables_ops_errors_hide_connection_credentials() {
        let raw = "postgres://plant_consumables:topsecret@postgres:5432/plant_consumables";
        let sanitized = sanitize_ops_error(raw);
        assert!(!sanitized.contains("topsecret"));
        assert!(!sanitized.contains("postgres://"));
    }
}
