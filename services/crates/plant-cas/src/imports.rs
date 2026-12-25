//! Staging, preview, commit, rollback, and discard for legacy Compressed Air Supply imports
//! (PRD CAS-MI-001/002). Matches `packages/compressed-air-core/src/imports.ts`.
use std::collections::{HashMap, HashSet};

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use chrono::{DateTime, NaiveDate, Utc};
use plant_common::errors::AppError;
use rust_decimal::Decimal;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgConnection, PgPool, Row};
use uuid::Uuid;

use crate::catalog::{CAS_AREAS, is_uuid, iso, iso_opt, wib_date, wib_day_range};
use crate::legacy_import::{
    LegacyContext, LegacyExistingEvent, LegacyLink, LegacyPlan, LegacyRow, LegacyUnit,
    plan_legacy_import, read_legacy_csv,
};
use crate::writes_support::{
    CasActor, as_strict_object, db_write_err, is_duplicate, lock_cas_areas, parse_cas_decimal_opt,
    req_pos_i32, req_trimmed_str, require_cas, validation_err, version_conflict, write_audit,
};

pub const MAX_IMPORT_BYTES: usize = 5 * 1024 * 1024;
const CHUNK: usize = 500;
const XLSX_MAGIC: &[u8; 4] = b"PK\x03\x04";
const XLS_MAGIC: &[u8; 8] = &[0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

pub fn is_spreadsheet_bytes(bytes: &[u8]) -> bool {
    bytes.starts_with(XLSX_MAGIC) || bytes.starts_with(XLS_MAGIC)
}

pub fn require_importer(actor: &CasActor<'_>) -> Result<(), AppError> {
    require_cas(actor, "manage")?;
    if actor.areas.len() != CAS_AREAS.len() {
        return Err(AppError::forbidden(
            "Impor data lama memerlukan akses Admin untuk semua area.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

/// Strictly validates `{ filename, content }` and decodes base64 (matching Node `Buffer.from(..., 'base64')`).
pub fn decode_stage_input(input: &Value) -> Result<(String, Vec<u8>), AppError> {
    let obj = as_strict_object(input, &["filename", "content"])?;
    let filename = req_trimmed_str(
        obj,
        "filename",
        1,
        200,
        "Nama file wajib diisi.",
        "filename",
    )?;
    let max_b64 = MAX_IMPORT_BYTES.div_ceil(3) * 4 + 4;
    let raw_content = obj
        .get("content")
        .and_then(Value::as_str)
        .ok_or_else(|| validation_err("File kosong."))?;
    if raw_content.is_empty() {
        return Err(validation_err("File kosong."));
    }
    if raw_content.len() > max_b64 {
        return Err(validation_err("Ukuran file maksimal 5 MB."));
    }
    // Strip ASCII whitespace (base64 lines) before standard decoding.
    let compact: String = raw_content
        .chars()
        .filter(|c| !c.is_ascii_whitespace())
        .collect();
    let bytes = STANDARD.decode(compact.as_bytes()).map_err(|_| {
        AppError::bad_request_code("Encoding base64 file tidak valid.", "IMPORT_INVALID")
    })?;
    if bytes.is_empty() {
        return Err(AppError::bad_request_code("File kosong.", "IMPORT_INVALID"));
    }
    if bytes.len() > MAX_IMPORT_BYTES {
        return Err(AppError::bad_request_code(
            "Ukuran file maksimal 5 MB.",
            "IMPORT_INVALID",
        ));
    }
    Ok((filename, bytes))
}

struct BatchRow {
    id: String,
    filename: String,
    sha256: String,
    content: String,
    status: String,
    summary: String,
    reason: Option<String>,
    created_by_name: String,
    created_at: DateTime<Utc>,
    committed_at: Option<DateTime<Utc>>,
    closed_at: Option<DateTime<Utc>>,
    version: i32,
}

impl BatchRow {
    fn from_row(r: &sqlx::postgres::PgRow) -> Result<Self, sqlx::Error> {
        Ok(Self {
            id: r.try_get("id")?,
            filename: r.try_get("filename")?,
            sha256: r.try_get::<String, _>("sha256")?.trim().to_string(),
            content: r.try_get("content")?,
            status: r.try_get("status")?,
            summary: r.try_get("summary")?,
            reason: r.try_get("reason")?,
            created_by_name: r.try_get("created_by_name")?,
            created_at: r.try_get("created_at")?,
            committed_at: r.try_get("committed_at")?,
            closed_at: r.try_get("closed_at")?,
            version: r.try_get("version")?,
        })
    }

    fn to_view(&self) -> Value {
        let summary_val: Value = serde_json::from_str::<Value>(&self.summary)
            .ok()
            .and_then(|v| v.get("summary").cloned())
            .unwrap_or(Value::Null);
        json!({
            "id": self.id,
            "filename": self.filename,
            "sha256": self.sha256,
            "status": self.status,
            "summary": summary_val,
            "reason": self.reason,
            "createdByName": self.created_by_name,
            "createdAt": iso(self.created_at),
            "committedAt": iso_opt(self.committed_at),
            "closedAt": iso_opt(self.closed_at),
            "version": self.version,
        })
    }
}

fn preview_of(plan: &LegacyPlan, unknown_columns: &[String]) -> Value {
    let mut quarantine = plan.quarantine.clone();
    quarantine.sort_by_key(|q| q.row_nos.first().copied().unwrap_or(0));
    let events: Vec<Value> = plan
        .runs
        .iter()
        .map(|r| {
            json!({
                "sec": r.sec,
                "areaId": r.area_id,
                "startedAt": iso(r.started_at),
                "endedAt": iso_opt(r.ended_at),
                "reason": r.reason,
                "pic": r.pic,
            })
        })
        .collect();
    json!({
        "summary": plan.summary,
        "unknownColumns": unknown_columns,
        "reconciliation": plan.reconciliation,
        "quarantine": quarantine,
        "events": events,
    })
}

async fn load_context(
    conn: &mut PgConnection,
    rows: &[LegacyRow],
) -> Result<LegacyContext, AppError> {
    let today = wib_date(Utc::now());
    let from = rows.iter().filter_map(|r| r.date).min().unwrap_or(today);

    let unit_rows = sqlx::query(
        "SELECT id, sec, display_sec, kind, area_id, effective_from, retired_on FROM cas_equipment",
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(db_write_err)?;
    let units: Vec<LegacyUnit> = unit_rows
        .into_iter()
        .map(|r| {
            Ok(LegacyUnit {
                id: r.try_get("id")?,
                sec: r.try_get("sec")?,
                display_sec: r.try_get("display_sec")?,
                kind: r.try_get("kind")?,
                area_id: r.try_get("area_id")?,
                effective_from: r.try_get("effective_from")?,
                retired_on: r.try_get("retired_on")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)?;

    let link_rows = sqlx::query(
        "SELECT compressor_id, dryer_id, effective_from, ended_on FROM cas_relationships",
    )
    .fetch_all(&mut *conn)
    .await
    .map_err(db_write_err)?;
    let links: Vec<LegacyLink> = link_rows
        .into_iter()
        .map(|r| {
            Ok(LegacyLink {
                compressor_id: r.try_get("compressor_id")?,
                dryer_id: r.try_get("dryer_id")?,
                effective_from: r.try_get("effective_from")?,
                ended_on: r.try_get("ended_on")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)?;

    let sess_rows =
        sqlx::query("SELECT area_id, business_date FROM cas_sessions WHERE business_date >= $1")
            .bind(from)
            .fetch_all(&mut *conn)
            .await
            .map_err(db_write_err)?;
    let sessions: Vec<(String, NaiveDate)> = sess_rows
        .into_iter()
        .map(|r| Ok((r.try_get("area_id")?, r.try_get("business_date")?)))
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)?;

    let (from_start, _) = wib_day_range(from);
    let ev_rows = sqlx::query(
        "SELECT equipment_id, started_at, ended_at FROM cas_breakdowns \
         WHERE ended_at IS NULL OR ended_at > $1",
    )
    .bind(from_start)
    .fetch_all(&mut *conn)
    .await
    .map_err(db_write_err)?;
    let events: Vec<LegacyExistingEvent> = ev_rows
        .into_iter()
        .map(|r| {
            Ok(LegacyExistingEvent {
                equipment_id: r.try_get("equipment_id")?,
                started_at: r.try_get("started_at")?,
                ended_at: r.try_get("ended_at")?,
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)?;

    Ok(LegacyContext {
        today,
        units,
        links,
        sessions,
        events,
    })
}

async fn find_batch(conn: &mut PgConnection, id: &str, lock: bool) -> Result<BatchRow, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Batch impor tidak ditemukan."));
    }
    let sql = if lock {
        "SELECT id, filename, sha256, content, status, summary, reason, created_by_name, \
                created_at, committed_at, closed_at, version \
         FROM cas_import_batches WHERE id = $1 FOR UPDATE"
    } else {
        "SELECT id, filename, sha256, content, status, summary, reason, created_by_name, \
                created_at, committed_at, closed_at, version \
         FROM cas_import_batches WHERE id = $1"
    };
    let row = sqlx::query(sql)
        .bind(id)
        .fetch_optional(conn)
        .await
        .map_err(db_write_err)?;
    let Some(row) = row else {
        return Err(AppError::not_found("Batch impor tidak ditemukan."));
    };
    BatchRow::from_row(&row).map_err(db_write_err)
}

fn check_batch(
    batch: &BatchRow,
    expected_version: i32,
    expected_status: &str,
) -> Result<(), AppError> {
    if batch.version != expected_version {
        return Err(version_conflict());
    }
    if batch.status != expected_status {
        return Err(AppError::conflict_code(
            "Status batch impor tidak mengizinkan tindakan ini.",
            "IMPORT_STATE",
        ));
    }
    Ok(())
}

async fn insert_import_rows_chunked(
    conn: &mut PgConnection,
    batch_id: &str,
    plan: &LegacyPlan,
    rows: &[LegacyRow],
    session_ids: &HashMap<String, String>,
) -> Result<(), AppError> {
    for start in (0..plan.rows.len()).step_by(CHUNK) {
        let end = (start + CHUNK).min(plan.rows.len());
        let len = end - start;
        let mut ids = Vec::with_capacity(len);
        let mut row_nos = Vec::with_capacity(len);
        let mut raws = Vec::with_capacity(len);
        let mut dispositions = Vec::with_capacity(len);
        let mut issues_vec = Vec::with_capacity(len);
        let mut eq_ids: Vec<Option<&str>> = Vec::with_capacity(len);
        let mut dates: Vec<Option<NaiveDate>> = Vec::with_capacity(len);
        let mut sess_ids: Vec<Option<&str>> = Vec::with_capacity(len);

        for i in start..end {
            let o = &plan.rows[i];
            ids.push(Uuid::new_v4().to_string());
            row_nos.push(o.row_no);
            raws.push(serde_json::to_string(&rows[i].raw).unwrap_or_else(|_| "{}".to_string()));
            dispositions.push(o.disposition);
            issues_vec.push(serde_json::to_string(&o.issues).unwrap_or_else(|_| "[]".to_string()));
            eq_ids.push(o.equipment_id.as_deref());
            dates.push(o.date);
            sess_ids.push(
                o.session
                    .as_deref()
                    .and_then(|k| session_ids.get(k))
                    .map(String::as_str),
            );
        }

        sqlx::query(
            "INSERT INTO cas_import_rows \
             (id, batch_id, row_no, raw, disposition, issues, equipment_id, business_date, session_id) \
             SELECT u.id, $1, u.row_no, u.raw, u.disposition, u.issues, u.equipment_id, u.business_date, u.session_id \
             FROM UNNEST(\
                 $2::varchar[], $3::int4[], $4::text[], $5::varchar[], $6::text[], \
                 $7::varchar[], $8::date[], $9::varchar[]\
             ) AS u(id, row_no, raw, disposition, issues, equipment_id, business_date, session_id)",
        )
        .bind(batch_id)
        .bind(&ids)
        .bind(&row_nos)
        .bind(&raws)
        .bind(&dispositions)
        .bind(&issues_vec)
        .bind(&eq_ids)
        .bind(&dates)
        .bind(&sess_ids)
        .execute(&mut *conn)
        .await
        .map_err(db_write_err)?;
    }
    Ok(())
}

/// `GET /compressed-air/api/imports/{id}`
pub async fn import_detail(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
) -> Result<Value, AppError> {
    require_importer(actor)?;
    let mut conn = pool.acquire().await.map_err(db_write_err)?;
    let batch = find_batch(&mut conn, id, false).await?;
    if batch.status == "staged" {
        drop(conn);
        let content_for_parse = batch.content.clone();
        let parsed = tokio::task::spawn_blocking(move || read_legacy_csv(&content_for_parse))
            .await
            .map_err(|_| AppError::internal("Task parsing CSV terhenti."))??;

        let mut conn = pool.acquire().await.map_err(db_write_err)?;
        let ctx = load_context(&mut conn, &parsed.rows).await?;
        drop(conn);

        let batch_view = batch.to_view();
        return tokio::task::spawn_blocking(move || {
            let plan = plan_legacy_import(&parsed.rows, &ctx);
            let rows_out: Vec<Value> = plan
                .rows
                .iter()
                .filter(|r| !r.issues.is_empty())
                .map(|r| {
                    json!({
                        "rowNo": r.row_no,
                        "disposition": r.disposition,
                        "issues": r.issues,
                    })
                })
                .collect();
            json!({
                "batch": batch_view,
                "preview": preview_of(&plan, &parsed.unknown_columns),
                "rows": rows_out,
            })
        })
        .await
        .map_err(|_| AppError::internal("Task perencanaan impor terhenti."));
    }

    let db_rows = sqlx::query(
        "SELECT row_no, disposition, issues FROM cas_import_rows \
         WHERE batch_id = $1 AND disposition <> 'ready' ORDER BY row_no ASC",
    )
    .bind(id)
    .fetch_all(&mut *conn)
    .await
    .map_err(db_write_err)?;
    let rows_out: Vec<Value> = db_rows
        .into_iter()
        .map(|r| {
            let row_no: i32 = r.try_get("row_no")?;
            let disposition: String = r.try_get("disposition")?;
            let issues_raw: String = r.try_get("issues")?;
            let issues: Value = serde_json::from_str(&issues_raw).unwrap_or(json!([]));
            Ok(json!({
                "rowNo": row_no,
                "disposition": disposition,
                "issues": issues,
            }))
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()
        .map_err(db_write_err)?;
    let preview: Value = serde_json::from_str(&batch.summary).unwrap_or(Value::Null);
    Ok(json!({
        "batch": batch.to_view(),
        "preview": preview,
        "rows": rows_out,
    }))
}

/// Stages a legacy import after CSV text has been obtained (directly from UTF-8 CSV or
/// converted in-process from `.xlsx`/`.xls` via `excel_parse::parse_spreadsheet`).
/// Offloads hashing, CSV parsing, and planning to `spawn_blocking` and builds the response
/// directly in memory without re-reading or re-planning from PostgreSQL.
pub async fn stage_import_csv(
    pool: &PgPool,
    actor: &CasActor<'_>,
    filename: &str,
    raw_bytes: Vec<u8>,
    csv_content: String,
) -> Result<Value, AppError> {
    require_importer(actor)?;
    let csv_for_parse = csv_content.clone();
    let (sha256, parsed) = tokio::task::spawn_blocking(move || {
        let hash = hex::encode(Sha256::digest(&raw_bytes));
        let parsed = read_legacy_csv(&csv_for_parse)?;
        Ok::<_, AppError>((hash, parsed))
    })
    .await
    .map_err(|_| AppError::internal("Task parsing CSV terhenti."))??;

    let mut conn = pool.acquire().await.map_err(db_write_err)?;
    let ctx = load_context(&mut conn, &parsed.rows).await?;
    drop(conn);

    let (parsed, plan, preview, summary_json) = tokio::task::spawn_blocking(move || {
        let plan = plan_legacy_import(&parsed.rows, &ctx);
        let preview = preview_of(&plan, &parsed.unknown_columns);
        let summary_json = serde_json::to_string(&preview).unwrap_or_default();
        (parsed, plan, preview, summary_json)
    })
    .await
    .map_err(|_| AppError::internal("Task perencanaan impor terhenti."))?;

    let id = Uuid::new_v4().to_string();
    let now = Utc::now();

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let ins = sqlx::query(
        "INSERT INTO cas_import_batches \
         (id, filename, sha256, active_hash, content, status, summary, created_by_id, created_by_name, \
          created_at, version, updated_at) \
         VALUES ($1, $2, $3, $3, $4, 'staged', $5, $6, $7, $8, 1, $8)",
    )
    .bind(&id)
    .bind(filename)
    .bind(&sha256)
    .bind(&csv_content)
    .bind(&summary_json)
    .bind(actor.id)
    .bind(actor.name)
    .bind(now)
    .execute(&mut *tx)
    .await;
    if let Err(e) = ins {
        if is_duplicate(&e, "cas_import_batches_hash_uq") {
            return Err(AppError::conflict_code(
                "File yang sama sudah diunggah dan belum di-rollback atau dibuang.",
                "IMPORT_DUPLICATE",
            ));
        }
        return Err(db_write_err(e));
    }

    let empty_sessions = HashMap::new();
    insert_import_rows_chunked(&mut tx, &id, &plan, &parsed.rows, &empty_sessions).await?;
    let mut details = serde_json::to_value(&plan.summary).unwrap_or_else(|_| json!({}));
    if let Some(m) = details.as_object_mut() {
        m.insert("filename".to_string(), Value::String(filename.to_string()));
        m.insert("sha256".to_string(), Value::String(sha256.clone()));
    }
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "import.staged",
        "import",
        &id,
        None,
        &details,
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    let rows_out: Vec<Value> = plan
        .rows
        .iter()
        .filter(|r| !r.issues.is_empty())
        .map(|r| {
            json!({
                "rowNo": r.row_no,
                "disposition": r.disposition,
                "issues": r.issues,
            })
        })
        .collect();
    Ok(json!({
        "batch": {
            "id": id,
            "filename": filename,
            "sha256": sha256,
            "status": "staged",
            "summary": plan.summary,
            "reason": null,
            "createdByName": actor.name,
            "createdAt": iso(now),
            "committedAt": null,
            "closedAt": null,
            "version": 1,
        },
        "preview": preview,
        "rows": rows_out,
    }))
}

/// `POST /compressed-air/api/imports/{id}/commit`
pub async fn commit_import(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_importer(actor)?;
    let obj = as_strict_object(input, &["expectedVersion"])?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;

    let mut conn = pool.acquire().await.map_err(db_write_err)?;
    let staged = find_batch(&mut conn, id, false).await?;
    check_batch(&staged, expected_version, "staged")?;
    drop(conn);

    let staged_content = staged.content;
    let parsed = tokio::task::spawn_blocking(move || read_legacy_csv(&staged_content))
        .await
        .map_err(|_| AppError::internal("Task parsing CSV terhenti."))??;

    let mut conn = pool.acquire().await.map_err(db_write_err)?;
    let pre_ctx = load_context(&mut conn, &parsed.rows).await?;
    drop(conn);

    let (parsed, area_ids) = tokio::task::spawn_blocking(move || {
        let preview = plan_legacy_import(&parsed.rows, &pre_ctx);
        let area_ids: HashSet<String> =
            preview.sessions.iter().map(|s| s.area_id.clone()).collect();
        (parsed, area_ids)
    })
    .await
    .map_err(|_| AppError::internal("Task perencanaan impor terhenti."))?;
    let area_vec: Vec<String> = area_ids.iter().cloned().collect();

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let batch = find_batch(&mut tx, id, true).await?;
    check_batch(&batch, expected_version, "staged")?;
    lock_cas_areas(&mut tx, &area_vec).await?;

    let tx_ctx = load_context(&mut tx, &parsed.rows).await?;
    let (parsed, plan) = tokio::task::spawn_blocking(move || {
        let plan = plan_legacy_import(&parsed.rows, &tx_ctx);
        (parsed, plan)
    })
    .await
    .map_err(|_| AppError::internal("Task perencanaan impor terhenti."))?;
    if plan.sessions.iter().any(|s| !area_ids.contains(&s.area_id)) {
        return Err(AppError::conflict_code(
            "Area target impor berubah. Muat ulang preview lalu coba lagi.",
            "IMPORT_CONFLICT",
        ));
    }
    if plan.sessions.is_empty() {
        return Err(AppError::conflict_code(
            "Tidak ada data yang dapat di-commit dari file ini.",
            "IMPORT_EMPTY",
        ));
    }

    let now = Utc::now();
    let owner: String = format!("Impor legacy · {}", batch.filename)
        .chars()
        .take(100)
        .collect();
    let session_ids: HashMap<String, String> = plan
        .sessions
        .iter()
        .map(|s| (s.key.clone(), Uuid::new_v4().to_string()))
        .collect();
    let run_ids: Vec<String> = (0..plan.runs.len())
        .map(|_| Uuid::new_v4().to_string())
        .collect();

    // 1. Sessions (chunked UNNEST)
    for chunk in plan.sessions.chunks(CHUNK) {
        let ids: Vec<&str> = chunk.iter().map(|s| session_ids[&s.key].as_str()).collect();
        let areas: Vec<&str> = chunk.iter().map(|s| s.area_id.as_str()).collect();
        let dates: Vec<NaiveDate> = chunk.iter().map(|s| s.date).collect();
        let ins = sqlx::query(
            "INSERT INTO cas_sessions \
             (id, area_id, business_date, status, owner_id, owner_name, current_revision, \
              version, created_at, updated_at, submitted_at, import_batch_id) \
             SELECT u.id, u.area_id, u.business_date, 'submitted', $1, $2, 1, 1, $3, $3, $3, $4 \
             FROM UNNEST($5::varchar[], $6::varchar[], $7::date[]) AS u(id, area_id, business_date)",
        )
        .bind(actor.id)
        .bind(&owner)
        .bind(now)
        .bind(id)
        .bind(&ids)
        .bind(&areas)
        .bind(&dates)
        .execute(&mut *tx)
        .await;
        if let Err(e) = ins {
            if is_duplicate(&e, "cas_sessions_area_date_uq") {
                return Err(AppError::conflict_code(
                    "Data live berubah saat commit. Muat ulang preview lalu coba lagi.",
                    "IMPORT_CONFLICT",
                ));
            }
            return Err(db_write_err(e));
        }
    }

    // 2. Revisions (chunked UNNEST)
    for chunk in plan.sessions.chunks(CHUNK) {
        let rev_ids: Vec<String> = (0..chunk.len())
            .map(|_| Uuid::new_v4().to_string())
            .collect();
        let sess_ids: Vec<&str> = chunk.iter().map(|s| session_ids[&s.key].as_str()).collect();
        let measured_ats: Vec<DateTime<Utc>> = chunk.iter().map(|s| s.measured_at).collect();
        let raw_mills: Vec<Option<&str>> = chunk.iter().map(|s| s.raw_mill.as_deref()).collect();
        let cts: Vec<Option<&str>> = chunk.iter().map(|s| s.cooling_tower.as_deref()).collect();
        let flows: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|s| parse_cas_decimal_opt(s.flow.as_deref()))
            .collect();
        sqlx::query(
            "INSERT INTO cas_session_revisions \
             (id, session_id, revision, measured_at, submitted_at, submitted_by_id, submitted_by_name, \
              raw_mill, cooling_tower, flow) \
             SELECT u.id, u.session_id, 1, u.measured_at, $1, $2, $3, u.raw_mill, u.cooling_tower, u.flow \
             FROM UNNEST($4::varchar[], $5::varchar[], $6::timestamptz[], $7::varchar[], $8::varchar[], $9::numeric[]) \
               AS u(id, session_id, measured_at, raw_mill, cooling_tower, flow)",
        )
        .bind(now)
        .bind(actor.id)
        .bind(actor.name)
        .bind(&rev_ids)
        .bind(&sess_ids)
        .bind(&measured_ats)
        .bind(&raw_mills)
        .bind(&cts)
        .bind(&flows)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;
    }

    // 3. Breakdowns (chunked UNNEST)
    for (chunk_idx, chunk) in plan.runs.chunks(CHUNK).enumerate() {
        let base = chunk_idx * CHUNK;
        let ids: Vec<&str> = (0..chunk.len())
            .map(|i| run_ids[base + i].as_str())
            .collect();
        let eq_ids: Vec<&str> = chunk.iter().map(|r| r.equipment_id.as_str()).collect();
        let areas: Vec<&str> = chunk.iter().map(|r| r.area_id.as_str()).collect();
        let started_ats: Vec<DateTime<Utc>> = chunk.iter().map(|r| r.started_at).collect();
        let ended_ats: Vec<Option<DateTime<Utc>>> = chunk.iter().map(|r| r.ended_at).collect();
        let reasons: Vec<&str> = chunk.iter().map(|r| r.reason.as_str()).collect();
        let pics: Vec<&str> = chunk.iter().map(|r| r.pic.as_str()).collect();
        let actions: Vec<Option<&str>> = chunk.iter().map(|r| r.action.as_deref()).collect();
        let opened_sids: Vec<&str> = chunk
            .iter()
            .map(|r| session_ids[&r.opened].as_str())
            .collect();
        let closed_sids: Vec<Option<&str>> = chunk
            .iter()
            .map(|r| r.closed.as_deref().map(|k| session_ids[k].as_str()))
            .collect();
        let closed_by_ids: Vec<Option<&str>> =
            chunk.iter().map(|r| r.ended_at.map(|_| actor.id)).collect();
        let closed_by_names: Vec<Option<&str>> = chunk
            .iter()
            .map(|r| r.ended_at.map(|_| owner.as_str()))
            .collect();
        let active_keys: Vec<Option<&str>> = chunk
            .iter()
            .map(|r| {
                if r.ended_at.is_some() {
                    None
                } else {
                    Some(r.equipment_id.as_str())
                }
            })
            .collect();
        let end_estimated: Vec<bool> = chunk.iter().map(|r| r.ended_at.is_some()).collect();

        let ins = sqlx::query(
            "INSERT INTO cas_breakdowns \
             (id, equipment_id, area_id, started_at, ended_at, reason, pic, action, \
              opened_session_id, closed_session_id, opened_by_id, opened_by_name, \
              closed_by_id, closed_by_name, active_key, import_batch_id, end_estimated, \
              version, created_at, updated_at) \
             SELECT u.id, u.equipment_id, u.area_id, u.started_at, u.ended_at, u.reason, u.pic, u.action, \
                    u.opened_sid, u.closed_sid, $1, $2, u.closed_by_id, u.closed_by_name, u.active_key, \
                    $3, u.end_estimated, 1, $4, $4 \
             FROM UNNEST(\
                 $5::varchar[], $6::varchar[], $7::varchar[], $8::timestamptz[], $9::timestamptz[], \
                 $10::text[], $11::varchar[], $12::text[], $13::varchar[], $14::varchar[], \
                 $15::varchar[], $16::varchar[], $17::varchar[], $18::bool[]\
             ) AS u(\
                 id, equipment_id, area_id, started_at, ended_at, reason, pic, action, \
                 opened_sid, closed_sid, closed_by_id, closed_by_name, active_key, end_estimated\
             )",
        )
        .bind(actor.id)
        .bind(&owner)
        .bind(id)
        .bind(now)
        .bind(&ids)
        .bind(&eq_ids)
        .bind(&areas)
        .bind(&started_ats)
        .bind(&ended_ats)
        .bind(&reasons)
        .bind(&pics)
        .bind(&actions)
        .bind(&opened_sids)
        .bind(&closed_sids)
        .bind(&closed_by_ids)
        .bind(&closed_by_names)
        .bind(&active_keys)
        .bind(&end_estimated)
        .execute(&mut *tx)
        .await;
        if let Err(e) = ins {
            if is_duplicate(&e, "cas_breakdowns_active_uq") {
                return Err(AppError::conflict_code(
                    "Data live berubah saat commit. Muat ulang preview lalu coba lagi.",
                    "IMPORT_CONFLICT",
                ));
            }
            return Err(db_write_err(e));
        }
    }

    // 4. Readings (flattened & chunked UNNEST)
    let flat_readings: Vec<(&str, &crate::legacy_import::PlannedReading)> = plan
        .sessions
        .iter()
        .flat_map(|s| {
            let sid = session_ids[&s.key].as_str();
            s.readings.iter().map(move |r| (sid, r))
        })
        .collect();
    for chunk in flat_readings.chunks(CHUNK) {
        let ids: Vec<String> = (0..chunk.len())
            .map(|_| Uuid::new_v4().to_string())
            .collect();
        let sids: Vec<&str> = chunk.iter().map(|(sid, _)| *sid).collect();
        let eq_ids: Vec<&str> = chunk.iter().map(|(_, r)| r.equipment_id.as_str()).collect();
        let kinds: Vec<&str> = chunk.iter().map(|(_, r)| r.kind.as_str()).collect();
        let statuses: Vec<Option<&str>> = chunk.iter().map(|(_, r)| r.status.as_deref()).collect();
        let pressures: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.pressure_bar.as_deref()))
            .collect();
        let elem_outs: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.element_outlet_c.as_deref()))
            .collect();
        let out_cs: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.output_c.as_deref()))
            .collect();
        let run_hrs: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.running_hours.as_deref()))
            .collect();
        let pdps: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.pdp_c.as_deref()))
            .collect();
        let inlets: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.inlet_c.as_deref()))
            .collect();
        let outlets: Vec<Option<Decimal>> = chunk
            .iter()
            .map(|(_, r)| parse_cas_decimal_opt(r.outlet_c.as_deref()))
            .collect();
        let condensates: Vec<Option<&str>> =
            chunk.iter().map(|(_, r)| r.condensate.as_deref()).collect();
        let bd_ids: Vec<Option<&str>> = chunk
            .iter()
            .map(|(_, r)| r.run.map(|idx| run_ids[idx].as_str()))
            .collect();
        let measured_ats: Vec<DateTime<Utc>> = chunk.iter().map(|(_, r)| r.measured_at).collect();

        sqlx::query(
            "INSERT INTO cas_readings \
             (id, session_id, revision, equipment_id, kind, status, pressure_bar, element_outlet_c, \
              output_c, running_hours, pdp_c, inlet_c, outlet_c, condensate, remarks, breakdown_id, measured_at) \
             SELECT u.id, u.session_id, 1, u.equipment_id, u.kind, u.status, u.pressure_bar, u.element_outlet_c, \
                    u.output_c, u.running_hours, u.pdp_c, u.inlet_c, u.outlet_c, u.condensate, NULL, \
                    u.breakdown_id, u.measured_at \
             FROM UNNEST(\
                 $1::varchar[], $2::varchar[], $3::varchar[], $4::varchar[], $5::varchar[], \
                 $6::numeric[], $7::numeric[], $8::numeric[], $9::numeric[], $10::numeric[], \
                 $11::numeric[], $12::numeric[], $13::varchar[], $14::varchar[], $15::timestamptz[]\
             ) AS u(\
                 id, session_id, equipment_id, kind, status, pressure_bar, element_outlet_c, \
                 output_c, running_hours, pdp_c, inlet_c, outlet_c, condensate, breakdown_id, measured_at\
             )",
        )
        .bind(&ids)
        .bind(&sids)
        .bind(&eq_ids)
        .bind(&kinds)
        .bind(&statuses)
        .bind(&pressures)
        .bind(&elem_outs)
        .bind(&out_cs)
        .bind(&run_hrs)
        .bind(&pdps)
        .bind(&inlets)
        .bind(&outlets)
        .bind(&condensates)
        .bind(&bd_ids)
        .bind(&measured_ats)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;
    }

    // 5. Replace staging rows with session links and finalize batch.
    sqlx::query("DELETE FROM cas_import_rows WHERE batch_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;
    insert_import_rows_chunked(&mut tx, id, &plan, &parsed.rows, &session_ids).await?;

    let summary_json =
        serde_json::to_string(&preview_of(&plan, &parsed.unknown_columns)).unwrap_or_default();
    sqlx::query(
        "UPDATE cas_import_batches \
         SET status = 'committed', summary = $1, committed_at = $2, version = $3, updated_at = $2 \
         WHERE id = $4",
    )
    .bind(&summary_json)
    .bind(now)
    .bind(batch.version + 1)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    let mut audit_details = serde_json::to_value(&plan.summary).unwrap_or_else(|_| json!({}));
    if let Some(m) = audit_details.as_object_mut() {
        m.insert(
            "filename".to_string(),
            Value::String(batch.filename.clone()),
        );
    }
    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "import.committed",
        "import",
        id,
        None,
        &audit_details,
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    let mut out = serde_json::to_value(&plan.summary).unwrap_or_else(|_| json!({}));
    if let Some(m) = out.as_object_mut() {
        m.insert("id".to_string(), Value::String(id.to_string()));
    }
    Ok(out)
}

/// `POST /compressed-air/api/imports/{id}/rollback`
pub async fn rollback_import(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_importer(actor)?;
    let obj = as_strict_object(input, &["expectedVersion", "reason"])?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;
    let reason = req_trimmed_str(
        obj,
        "reason",
        5,
        500,
        "Alasan minimal 5 karakter.",
        "reason",
    )?;

    let mut conn = pool.acquire().await.map_err(db_write_err)?;
    let pre_batch = find_batch(&mut conn, id, false).await?;
    check_batch(&pre_batch, expected_version, "committed")?;
    let imported_areas: Vec<String> =
        sqlx::query_scalar("SELECT DISTINCT area_id FROM cas_sessions WHERE import_batch_id = $1")
            .bind(id)
            .fetch_all(&mut *conn)
            .await
            .map_err(db_write_err)?;
    drop(conn);

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let batch = find_batch(&mut tx, id, true).await?;
    check_batch(&batch, expected_version, "committed")?;
    lock_cas_areas(&mut tx, &imported_areas).await?;

    let dep_corrected: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cas_sessions WHERE import_batch_id = $1 AND current_revision > 1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_write_err)?;
    let dep_events: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cas_breakdowns WHERE import_batch_id = $1 AND version > 1",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_write_err)?;
    let dep_progress: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cas_breakdown_updates \
         WHERE breakdown_id IN (SELECT id FROM cas_breakdowns WHERE import_batch_id = $1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_write_err)?;
    let dep_carried: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cas_readings \
         WHERE breakdown_id IN (SELECT id FROM cas_breakdowns WHERE import_batch_id = $1) \
           AND session_id NOT IN (SELECT id FROM cas_sessions WHERE import_batch_id = $1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_write_err)?;
    let dep_watchlist: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cas_watchlist \
         WHERE source_ref IN (\
             SELECT id FROM cas_readings \
             WHERE session_id IN (SELECT id FROM cas_sessions WHERE import_batch_id = $1)\
         )",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_write_err)?;

    if dep_corrected > 0
        || dep_events > 0
        || dep_progress > 0
        || dep_carried > 0
        || dep_watchlist > 0
    {
        return Err(AppError::conflict_code(
            "Rollback ditolak: data live sudah bergantung pada batch ini (koreksi, breakdown yang dilanjutkan atau diselesaikan, progres, atau Watchlist).",
            "IMPORT_DEPENDENT",
        ));
    }

    let removed_readings: i64 = sqlx::query_scalar(
        "SELECT COUNT(*) FROM cas_readings \
         WHERE session_id IN (SELECT id FROM cas_sessions WHERE import_batch_id = $1)",
    )
    .bind(id)
    .fetch_one(&mut *tx)
    .await
    .map_err(db_write_err)?;
    let removed_sessions: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM cas_sessions WHERE import_batch_id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_write_err)?;
    let removed_events: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM cas_breakdowns WHERE import_batch_id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await
            .map_err(db_write_err)?;

    sqlx::query(
        "DELETE FROM cas_readings \
         WHERE session_id IN (SELECT id FROM cas_sessions WHERE import_batch_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;
    sqlx::query(
        "DELETE FROM cas_session_revisions \
         WHERE session_id IN (SELECT id FROM cas_sessions WHERE import_batch_id = $1)",
    )
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;
    sqlx::query("DELETE FROM cas_breakdowns WHERE import_batch_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;
    sqlx::query("DELETE FROM cas_sessions WHERE import_batch_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(db_write_err)?;

    let now = Utc::now();
    sqlx::query(
        "UPDATE cas_import_batches \
         SET status = 'rolled_back', active_hash = NULL, reason = $1, closed_at = $2, \
             version = $3, updated_at = $2 \
         WHERE id = $4",
    )
    .bind(&reason)
    .bind(now)
    .bind(batch.version + 1)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "import.rolled_back",
        "import",
        id,
        None,
        &json!({
            "filename": batch.filename,
            "reason": reason,
            "readings": removed_readings,
            "sessions": removed_sessions,
            "events": removed_events,
        }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;

    Ok(json!({
        "id": id,
        "readings": removed_readings,
        "sessions": removed_sessions,
        "events": removed_events,
    }))
}

/// `POST /compressed-air/api/imports/{id}/discard`
pub async fn discard_import(
    pool: &PgPool,
    actor: &CasActor<'_>,
    id: &str,
    input: &Value,
) -> Result<Value, AppError> {
    require_importer(actor)?;
    let obj = as_strict_object(input, &["expectedVersion", "reason"])?;
    let expected_version = req_pos_i32(obj, "expectedVersion")?;
    let reason = req_trimmed_str(
        obj,
        "reason",
        5,
        500,
        "Alasan minimal 5 karakter.",
        "reason",
    )?;

    let mut tx = pool.begin().await.map_err(db_write_err)?;
    let batch = find_batch(&mut tx, id, true).await?;
    check_batch(&batch, expected_version, "staged")?;
    let now = Utc::now();
    sqlx::query(
        "UPDATE cas_import_batches \
         SET status = 'discarded', active_hash = NULL, reason = $1, closed_at = $2, \
             version = $3, updated_at = $2 \
         WHERE id = $4",
    )
    .bind(&reason)
    .bind(now)
    .bind(batch.version + 1)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(db_write_err)?;

    write_audit(
        &mut tx,
        actor.id,
        actor.name,
        "import.discarded",
        "import",
        id,
        None,
        &json!({ "filename": batch.filename, "reason": reason }),
        now,
    )
    .await?;
    tx.commit().await.map_err(db_write_err)?;
    Ok(json!({ "id": id }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn magic_bytes_and_base64_validation() {
        assert!(is_spreadsheet_bytes(b"PK\x03\x04rest"));
        assert!(is_spreadsheet_bytes(&[
            0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00
        ]));
        assert!(!is_spreadsheet_bytes(b"Date,Kompresor,Status\n"));

        let b64 = STANDARD.encode(b"Date,Kompresor,Status Kompressor\n");
        let (name, bytes) = decode_stage_input(&json!({
            "filename": "legacy.csv",
            "content": b64,
        }))
        .unwrap();
        assert_eq!(name, "legacy.csv");
        assert!(bytes.starts_with(b"Date,"));
    }
}
