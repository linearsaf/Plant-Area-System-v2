//! Drawing Control YOLO Admin Workbench & Smart-Cascade actions matching `packages/drawings-core/src/yolo.ts`.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use plant_common::yolo::{
    YoloColType, YoloImpactPreview, YoloTableMeta, YoloTablePage, YoloTableSpec, YoloUtilityMeta,
    YoloUtilityResult, browse_workbench_table, col, col_generated, delete_workbench_rows_conn,
    list_workbench_tables, pg_error_code, update_workbench_row_conn,
};
use serde_json::{Map, Value, json};
use sqlx::{PgConnection, PgPool};

use crate::models::DirectoryPersonDto;
use crate::reads::is_uuid;
use crate::storage::DrawingsStorage;
use crate::workflow::{
    DrawingActor, RevisionStatus, clean_other_hacs, enqueue_outbox_batch, normalize_hac,
    write_audit,
};

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "drawings yolo query failed");
    AppError::internal("Gagal menjalankan operasi YOLO Drawing Control.")
}

fn normalize_uuid_list(raw: Option<&Value>, max: usize) -> Result<Vec<String>, AppError> {
    let arr = raw
        .and_then(Value::as_array)
        .filter(|a| !a.is_empty() && a.len() <= max)
        .ok_or_else(|| AppError::bad_request(format!("Pilih 1 sampai {max} item.")))?;
    let mut seen = HashSet::new();
    let mut out = Vec::with_capacity(arr.len());
    for item in arr {
        let s = item
            .as_str()
            .map(str::trim)
            .filter(|s| is_uuid(s))
            .ok_or_else(|| AppError::bad_request("ID tidak valid."))?;
        if seen.insert(s.to_string()) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

fn format_mb(bytes: i64) -> String {
    format!("{:.2} MB", (bytes.max(0) as f64) / (1024.0 * 1024.0))
}

#[derive(sqlx::FromRow)]
struct FileStorageMeta {
    id: String,
    storage_key: String,
    size: i64,
    thumb_storage_key: Option<String>,
    thumb_size: Option<i64>,
}

fn collect_keys_and_bytes(rows: &[FileStorageMeta]) -> (Vec<String>, i64) {
    let mut keys = Vec::new();
    let mut total_bytes: i64 = 0;
    for f in rows {
        keys.push(f.storage_key.clone());
        total_bytes += f.size.max(0);
        if let Some(ref tk) = f.thumb_storage_key {
            keys.push(tk.clone());
            total_bytes += f.thumb_size.unwrap_or(0).max(0);
        }
    }
    (keys, total_bytes)
}

async fn delete_storage_keys_after_commit(
    storage: Option<&DrawingsStorage>,
    keys: Vec<String>,
) -> (usize, usize) {
    let mut seen = HashSet::new();
    let unique: Vec<String> = keys
        .into_iter()
        .filter(|k| !k.is_empty() && seen.insert(k.clone()))
        .collect();
    if unique.is_empty() {
        return (0, 0);
    }
    let Some(store) = storage else {
        return (0, unique.len());
    };
    let mut deleted = 0usize;
    let mut failed = 0usize;
    for key in unique {
        match store.delete(&key).await {
            Ok(()) => deleted += 1,
            Err(_) => failed += 1,
        }
    }
    (deleted, failed)
}

async fn fetch_linked_files_for_revisions_and_actions(
    conn: &mut PgConnection,
    file_ids: &[String],
    rev_ids: &[String],
    action_ids: &[String],
    for_update: bool,
) -> Result<Vec<FileStorageMeta>, AppError> {
    if file_ids.is_empty() && rev_ids.is_empty() && action_ids.is_empty() {
        return Ok(Vec::new());
    }
    let lock = if for_update { " FOR UPDATE" } else { "" };
    let sql = format!(
        r#"
        SELECT id, storage_key, size, thumb_storage_key, thumb_size
        FROM drawing_files
        WHERE id = ANY($1)
           OR (parent_type = 'revision' AND parent_id = ANY($2))
           OR (parent_type = 'action' AND parent_id = ANY($3))
        {lock}
        "#
    );
    sqlx::query_as(&sql)
        .bind(file_ids)
        .bind(rev_ids)
        .bind(action_ids)
        .fetch_all(&mut *conn)
        .await
        .map_err(db_err)
}

pub const DRAWINGS_WORKBENCH_TABLES: &[YoloTableSpec] = &[
    YoloTableSpec {
        name: "drawings",
        label: "Drawings (drawings)",
        primary_key: &["id"],
        default_sort_col: "updated_at",
        default_sort_asc: false,
        search_columns: &["id", "number", "title", "hac", "owner_name", "work_status"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "number",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "title",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(255),
            ),
            col(
                "hac",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(40),
            ),
            col(
                "discipline_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "description",
                YoloColType::Text,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "owner_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "owner_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "source",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(12),
            ),
            col(
                "legacy_note",
                YoloColType::Text,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "current_revision_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "released_revision_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "work_status",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(24),
            ),
            col(
                "ever_submitted",
                YoloColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "request_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "released_at",
                YoloColType::DateTime,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "voided_at",
                YoloColType::DateTime,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "void_reason",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(500),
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
            col_generated("number_active", YoloColType::Str, true),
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
        name: "drawing_revisions",
        label: "Revisi Drawing (drawing_revisions)",
        primary_key: &["id"],
        default_sort_col: "updated_at",
        default_sort_asc: false,
        search_columns: &["id", "drawing_id", "revision_no", "status", "change_note"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "drawing_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "revision_no",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(20),
            ),
            col(
                "status",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(24),
            ),
            col("cycle", YoloColType::Int, false, false, false, false, None),
            col(
                "working_file_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "issued_file_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "change_note",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(1000),
            ),
            col(
                "submitted_at",
                YoloColType::DateTime,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "completed_at",
                YoloColType::DateTime,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "obsolete_at",
                YoloColType::DateTime,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "cancelled_at",
                YoloColType::DateTime,
                true,
                false,
                false,
                false,
                None,
            ),
            col(
                "cancel_reason",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(500),
            ),
            col_generated("revision_active", YoloColType::Str, true),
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
        name: "drawing_hacs",
        label: "HAC Tambahan (drawing_hacs)",
        primary_key: &["drawing_id", "hac"],
        default_sort_col: "drawing_id",
        default_sort_asc: true,
        search_columns: &["drawing_id", "hac"],
        read_only: false,
        is_audit: false,
        columns: &[
            col(
                "drawing_id",
                YoloColType::Str,
                false,
                true,
                true,
                false,
                None,
            ),
            col("hac", YoloColType::Str, false, true, true, false, None),
            col(
                "position",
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
        name: "revision_approval_steps",
        label: "Rencana Approval (revision_approval_steps)",
        primary_key: &["id"],
        default_sort_col: "assigned_at",
        default_sort_asc: false,
        search_columns: &["id", "revision_id", "assignee_name"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "revision_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col("level", YoloColType::Int, false, false, false, false, None),
            col(
                "assignee_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "assignee_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "assigned_at",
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
        name: "approval_actions",
        label: "Keputusan Approval (approval_actions)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "revision_id",
            "drawing_id",
            "decision",
            "actor_name",
            "note",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "revision_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "drawing_id",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col("cycle", YoloColType::Int, false, false, false, false, None),
            col("level", YoloColType::Int, false, false, false, false, None),
            col(
                "decision",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(12),
            ),
            col(
                "note",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(1000),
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
        name: "drawing_requests",
        label: "Drawing Requests (drawing_requests)",
        primary_key: &["id"],
        default_sort_col: "updated_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "number",
            "hac",
            "status",
            "requester_name",
            "drafter_name",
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
                Some(20),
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
                "hac",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(40),
            ),
            col(
                "description",
                YoloColType::Text,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "purpose",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(1000),
            ),
            col(
                "status",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(32),
            ),
            col(
                "reviewer_name",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "review_note",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(1000),
            ),
            col(
                "drafter_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "drafter_name",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "drawing_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "close_reason",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(500),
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
        name: "disciplines",
        label: "Master Discipline (disciplines)",
        primary_key: &["id"],
        default_sort_col: "sort_order",
        default_sort_asc: true,
        search_columns: &["id", "name"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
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
                "sort_order",
                YoloColType::Int,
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
        name: "drawing_files",
        label: "File Storage Metadata (drawing_files)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "original_name",
            "storage_key",
            "status",
            "kind",
            "owner_name",
        ],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "kind",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(8),
            ),
            col(
                "purpose",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(16),
            ),
            col(
                "storage_key",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "original_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(200),
            ),
            col(
                "mime",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(64),
            ),
            col("size", YoloColType::BigInt, false, false, true, false, None),
            col(
                "status",
                YoloColType::Str,
                false,
                false,
                true,
                false,
                Some(12),
            ),
            col(
                "owner_name",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col(
                "parent_type",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(16),
            ),
            col(
                "parent_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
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
        name: "drawing_notifications",
        label: "Notifikasi (drawing_notifications)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "recipient_id", "kind", "title", "href"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", YoloColType::Str, false, true, true, false, None),
            col(
                "recipient_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "kind",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(40),
            ),
            col(
                "title",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(200),
            ),
            col(
                "body",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(500),
            ),
            col(
                "href",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(300),
            ),
            col(
                "read_at",
                YoloColType::DateTime,
                true,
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
        name: "drawing_sequences",
        label: "Sekuens Request (drawing_sequences)",
        primary_key: &["kind", "year"],
        default_sort_col: "year",
        default_sort_asc: false,
        search_columns: &["kind"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("kind", YoloColType::Str, false, true, true, false, None),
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
        name: "drawing_idempotency",
        label: "Idempotensi Drawings (drawing_idempotency)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "actor_id", "request_key", "action", "target_id"],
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
                Some(36),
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
                Some(36),
            ),
            col("status", YoloColType::Int, false, false, false, false, None),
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
        name: "drawing_audit",
        label: "Audit Drawings (drawing_audit)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &[
            "id",
            "actor_name",
            "action",
            "target_type",
            "target_id",
            "drawing_id",
            "details",
        ],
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
                "target_type",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(16),
            ),
            col(
                "target_id",
                YoloColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "drawing_id",
                YoloColType::Str,
                true,
                false,
                false,
                false,
                Some(36),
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
];

pub fn drawings_yolo_utilities() -> Vec<YoloUtilityMeta> {
    vec![
        YoloUtilityMeta {
            id: "purge-orphan-files".into(),
            label: "Bersihkan file orphan".into(),
            description: "Hanya menghapus file berstatus orphaned. Objek tanpa baris database diperiksa lewat drawings:reconcile.".into(),
            destructive: Some(true),
            require_typed: None,
        },
        YoloUtilityMeta {
            id: "purge-all-staged-files".into(),
            label: "Bersihkan seluruh file staged & orphan".into(),
            description: "Menghapus seluruh upload sementara (staged) dan orphaned beserta file fisiknya dari storage.".into(),
            destructive: Some(true),
            require_typed: Some(true),
        },
        YoloUtilityMeta {
            id: "reset-request-sequence".into(),
            label: "Sinkronkan sekuens nomor Drawing Request".into(),
            description: "Menyelaraskan drawing_sequences ke nomor DRQ maksimum yang masih ada.".into(),
            destructive: Some(true),
            require_typed: None,
        },
        YoloUtilityMeta {
            id: "clear-read-notifications".into(),
            label: "Bersihkan notifikasi yang sudah dibaca".into(),
            description: "Menghapus baris drawing_notifications yang sudah memiliki read_at.".into(),
            destructive: Some(true),
            require_typed: None,
        },
        YoloUtilityMeta {
            id: "clear-idempotency".into(),
            label: "Bersihkan kunci idempotensi (drawing_idempotency)".into(),
            description: "Menghapus seluruh cache replay Idempotency-Key pada Drawing Control.".into(),
            destructive: Some(true),
            require_typed: None,
        },
    ]
}

pub async fn yolo_preview_delete_drawings(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_uuid_list(raw_ids, 50)?;
    let drawing_rows: Vec<(String, Option<String>, Option<String>)> =
        sqlx::query_as("SELECT id, number, title FROM drawings WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    if drawing_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian drawing tidak ditemukan."));
    }

    let rev_rows: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT id, working_file_id, issued_file_id FROM drawing_revisions WHERE drawing_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let rev_ids: Vec<String> = rev_rows.iter().map(|r| r.0.clone()).collect();

    let action_rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, reviewed_file_id FROM approval_actions WHERE drawing_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let action_ids: Vec<String> = action_rows.iter().map(|a| a.0.clone()).collect();

    let file_ids: Vec<String> = {
        let mut s = HashSet::new();
        rev_rows
            .iter()
            .flat_map(|(_, w, i)| [w.as_ref(), i.as_ref()])
            .chain(action_rows.iter().map(|(_, r)| r.as_ref()))
            .flatten()
            .filter(|id| s.insert((*id).clone()))
            .cloned()
            .collect()
    };

    let mut conn = pool.acquire().await.map_err(db_err)?;
    let linked_files = fetch_linked_files_for_revisions_and_actions(
        &mut conn,
        &file_ids,
        &rev_ids,
        &action_ids,
        false,
    )
    .await?;
    let (_, total_bytes) = collect_keys_and_bytes(&linked_files);

    let (linked_requests,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM drawing_requests WHERE drawing_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(db_err)?;

    let preview: Vec<String> = drawing_rows
        .iter()
        .take(4)
        .map(|(id, num, title)| {
            num.clone()
                .filter(|s| !s.is_empty())
                .or_else(|| title.clone().filter(|s| !s.is_empty()))
                .unwrap_or_else(|| id.chars().take(8).collect())
        })
        .collect();
    let ellipsis = if drawing_rows.len() > 4 { "…" } else { "" };

    let mut impacts = vec![
        format!(
            "{} drawing ({}{ellipsis})",
            drawing_rows.len(),
            preview.join(", ")
        ),
        format!("{} revisi (drawing_revisions)", rev_rows.len()),
        format!("{} catatan keputusan approval", action_rows.len()),
        format!(
            "{} file di storage ({}) akan dihapus permanen",
            linked_files.len(),
            format_mb(total_bytes)
        ),
    ];
    if linked_requests > 0 {
        impacts.push(format!(
            "{linked_requests} Drawing Request akan dilepas tautannya (drawing_id = NULL)"
        ));
    }

    Ok(YoloImpactPreview {
        target_count: drawing_rows.len(),
        summary: format!(
            "Menghapus permanen {} drawing beserta revisi, riwayat approval, dan file PDF/gambar di storage.",
            drawing_rows.len()
        ),
        impacts,
        warnings: None,
        heavy_cascade: drawing_rows.len() >= 2 || !rev_rows.is_empty() || !linked_files.is_empty(),
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_drawings(
    pool: &PgPool,
    storage: Option<&DrawingsStorage>,
    actor: &DrawingActor<'_>,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    let ids = normalize_uuid_list(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct DrawingDeleteRow {
        id: String,
        number: Option<String>,
        title: Option<String>,
        hac: String,
        work_status: String,
    }
    let drawing_rows: Vec<DrawingDeleteRow> = sqlx::query_as(
        "SELECT id, number, title, hac, work_status FROM drawings WHERE id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    if drawing_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian drawing tidak ditemukan."));
    }

    let rev_rows: Vec<(String, Option<String>, Option<String>)> = sqlx::query_as(
        "SELECT id, working_file_id, issued_file_id FROM drawing_revisions WHERE drawing_id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    let rev_ids: Vec<String> = rev_rows.iter().map(|r| r.0.clone()).collect();

    let action_rows: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, reviewed_file_id FROM approval_actions WHERE drawing_id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    let action_ids: Vec<String> = action_rows.iter().map(|a| a.0.clone()).collect();

    let file_ids: Vec<String> = {
        let mut s = HashSet::new();
        rev_rows
            .iter()
            .flat_map(|(_, w, i)| [w.as_ref(), i.as_ref()])
            .chain(action_rows.iter().map(|(_, r)| r.as_ref()))
            .flatten()
            .filter(|id| s.insert((*id).clone()))
            .cloned()
            .collect()
    };

    let linked_files = fetch_linked_files_for_revisions_and_actions(
        &mut tx,
        &file_ids,
        &rev_ids,
        &action_ids,
        true,
    )
    .await?;
    let (storage_keys, _) = collect_keys_and_bytes(&linked_files);

    let now = Utc::now();
    let unlinked_requests = sqlx::query(
        "UPDATE drawing_requests SET drawing_id = NULL, updated_at = $1 WHERE drawing_id = ANY($2)",
    )
    .bind(now)
    .bind(&ids)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?
    .rows_affected();

    for d_id in &ids {
        sqlx::query("DELETE FROM drawing_notifications WHERE href COLLATE \"default\" LIKE $1")
            .bind(format!("/drawings/library/{d_id}%"))
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }

    sqlx::query("DELETE FROM drawing_idempotency WHERE target_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    if !rev_ids.is_empty() {
        sqlx::query("DELETE FROM revision_approval_steps WHERE revision_id = ANY($1)")
            .bind(&rev_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    sqlx::query("DELETE FROM approval_actions WHERE drawing_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM drawing_revisions WHERE drawing_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM drawing_hacs WHERE drawing_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    if !linked_files.is_empty() {
        let linked_file_ids: Vec<String> = linked_files.iter().map(|f| f.id.clone()).collect();
        sqlx::query("DELETE FROM drawing_files WHERE id = ANY($1)")
            .bind(&linked_file_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    sqlx::query("DELETE FROM drawings WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let outbox: Vec<(&str, &str, &str)> = ids
        .iter()
        .map(|id| ("drawing", id.as_str(), "delete"))
        .collect();
    enqueue_outbox_batch(&mut tx, &outbox)
        .await
        .map_err(db_err)?;

    write_audit(
        &mut tx,
        actor,
        "yolo.drawing.deleted",
        "drawing",
        &ids[0],
        &json!({
            "count": drawing_rows.len(),
            "drawings": drawing_rows.iter().map(|r| json!({
                "id": r.id, "number": r.number, "title": r.title, "hac": r.hac, "workStatus": r.work_status
            })).collect::<Vec<_>>(),
            "deletedRevisions": rev_ids.len(),
            "deletedFiles": linked_files.len(),
            "unlinkedRequests": unlinked_requests,
        }),
        None,
        now,
    )
    .await
    .map_err(db_err)?;

    tx.commit().await.map_err(db_err)?;

    let (deleted_objects, failed_objects) =
        delete_storage_keys_after_commit(storage, storage_keys).await;
    Ok(json!({
        "deletedCount": drawing_rows.len(),
        "deletedRevisions": rev_ids.len(),
        "deletedFiles": linked_files.len(),
        "linkedRequestsUnlinked": unlinked_requests,
        "deletedObjects": deleted_objects,
        "failedObjects": failed_objects,
    }))
}

pub async fn yolo_preview_delete_revision(
    pool: &PgPool,
    revision_id: &str,
) -> Result<YoloImpactPreview, AppError> {
    if !is_uuid(revision_id) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    #[derive(sqlx::FromRow)]
    struct RevPreviewRow {
        drawing_id: String,
        revision_no: String,
        status: String,
        working_file_id: Option<String>,
        issued_file_id: Option<String>,
    }
    let rev: Option<RevPreviewRow> = sqlx::query_as(
        "SELECT drawing_id, revision_no, status, working_file_id, issued_file_id FROM drawing_revisions WHERE id = $1",
    )
    .bind(revision_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?;
    let Some(RevPreviewRow {
        drawing_id,
        revision_no,
        status,
        working_file_id,
        issued_file_id,
    }) = rev
    else {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    };

    let (rev_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM drawing_revisions WHERE drawing_id = $1")
            .bind(&drawing_id)
            .fetch_one(pool)
            .await
            .map_err(db_err)?;
    if rev_count <= 1 {
        return Err(AppError::conflict(
            "Ini satu-satunya revisi; hapus drawing-nya secara keseluruhan.",
        ));
    }

    let actions: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT id, reviewed_file_id FROM approval_actions WHERE revision_id = $1")
            .bind(revision_id)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    let action_ids: Vec<String> = actions.iter().map(|a| a.0.clone()).collect();
    let file_ids: Vec<String> = {
        let mut s = HashSet::new();
        [working_file_id.as_ref(), issued_file_id.as_ref()]
            .into_iter()
            .chain(actions.iter().map(|(_, r)| r.as_ref()))
            .flatten()
            .filter(|id| s.insert((*id).clone()))
            .cloned()
            .collect()
    };

    let mut conn = pool.acquire().await.map_err(db_err)?;
    let rev_ids = vec![revision_id.to_string()];
    let linked_files = fetch_linked_files_for_revisions_and_actions(
        &mut conn,
        &file_ids,
        &rev_ids,
        &action_ids,
        false,
    )
    .await?;
    let (_, total_bytes) = collect_keys_and_bytes(&linked_files);

    Ok(YoloImpactPreview {
        target_count: 1,
        summary: format!(
            "Menghapus revisi Rev {revision_no} ({status}) dan memulihkan pointer revisi drawing."
        ),
        impacts: vec![
            format!("1 revisi: Rev {revision_no} ({status})"),
            format!("{} riwayat keputusan approval", actions.len()),
            format!(
                "{} file PDF/gambar di storage ({})",
                linked_files.len(),
                format_mb(total_bytes)
            ),
            "Pointer currentRevisionId/releasedRevisionId drawing akan disesuaikan ke revisi tersisa.".into(),
        ],
        warnings: None,
        heavy_cascade: !linked_files.is_empty() || status == "completed",
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_revision(
    pool: &PgPool,
    storage: Option<&DrawingsStorage>,
    actor: &DrawingActor<'_>,
    revision_id: &str,
) -> Result<Value, AppError> {
    if !is_uuid(revision_id) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let mut tx = pool.begin().await.map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct RevRow {
        id: String,
        drawing_id: String,
        revision_no: String,
        status: String,
        working_file_id: Option<String>,
        issued_file_id: Option<String>,
        completed_at: Option<DateTime<Utc>>,
    }

    let rev: RevRow = sqlx::query_as(
        "SELECT id, drawing_id, revision_no, status, working_file_id, issued_file_id, completed_at FROM drawing_revisions WHERE id = $1 FOR UPDATE",
    )
    .bind(revision_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Revisi tidak ditemukan."))?;

    #[derive(sqlx::FromRow)]
    struct DrawingRow {
        id: String,
        released_revision_id: Option<String>,
        released_at: Option<DateTime<Utc>>,
        voided_at: Option<DateTime<Utc>>,
        work_status: String,
        version: i32,
    }

    let d: DrawingRow = sqlx::query_as(
        "SELECT id, released_revision_id, released_at, voided_at, work_status, version FROM drawings WHERE id = $1 FOR UPDATE",
    )
    .bind(&rev.drawing_id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Drawing induk tidak ditemukan."))?;

    let mut remaining_revs: Vec<RevRow> = sqlx::query_as(
        r#"
        SELECT id, drawing_id, revision_no, status, working_file_id, issued_file_id, completed_at
        FROM drawing_revisions
        WHERE drawing_id = $1
        ORDER BY created_at DESC, id DESC
        FOR UPDATE
        "#,
    )
    .bind(&d.id)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    remaining_revs.retain(|r| r.id != revision_id);

    if remaining_revs.is_empty() {
        return Err(AppError::conflict(
            "Ini satu-satunya revisi; hapus drawing-nya secara keseluruhan.",
        ));
    }

    let actions: Vec<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, reviewed_file_id FROM approval_actions WHERE revision_id = $1 FOR UPDATE",
    )
    .bind(revision_id)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    let action_ids: Vec<String> = actions.iter().map(|a| a.0.clone()).collect();
    let file_ids: Vec<String> = {
        let mut s = HashSet::new();
        [rev.working_file_id.as_ref(), rev.issued_file_id.as_ref()]
            .into_iter()
            .chain(actions.iter().map(|(_, r)| r.as_ref()))
            .flatten()
            .filter(|id| s.insert((*id).clone()))
            .cloned()
            .collect()
    };

    let rev_ids = vec![revision_id.to_string()];
    let linked_files = fetch_linked_files_for_revisions_and_actions(
        &mut tx,
        &file_ids,
        &rev_ids,
        &action_ids,
        true,
    )
    .await?;
    let (storage_keys, _) = collect_keys_and_bytes(&linked_files);

    sqlx::query("DELETE FROM revision_approval_steps WHERE revision_id = $1")
        .bind(revision_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    sqlx::query("DELETE FROM approval_actions WHERE revision_id = $1")
        .bind(revision_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
    if !linked_files.is_empty() {
        let linked_file_ids: Vec<String> = linked_files.iter().map(|f| f.id.clone()).collect();
        sqlx::query("DELETE FROM drawing_files WHERE id = ANY($1)")
            .bind(&linked_file_ids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    sqlx::query("DELETE FROM drawing_revisions WHERE id = $1")
        .bind(revision_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let now = Utc::now();
    let mut released_idx = remaining_revs.iter().position(|r| r.status == "completed");
    if released_idx.is_none()
        && d.released_revision_id.as_deref() == Some(revision_id)
        && let Some(obs_idx) = remaining_revs.iter().position(|r| r.status == "obsolete")
    {
        let obs_id = remaining_revs[obs_idx].id.clone();
        sqlx::query(
            "UPDATE drawing_revisions SET status = 'completed', obsolete_at = NULL, updated_at = $1 WHERE id = $2",
        )
        .bind(now)
        .bind(&obs_id)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;
        remaining_revs[obs_idx].status = "completed".into();
        released_idx = Some(obs_idx);
    }

    let current_idx = remaining_revs
        .iter()
        .position(|r| r.status != "cancelled")
        .or(released_idx)
        .unwrap_or(0);
    let current_id = remaining_revs[current_idx].id.clone();
    let current_status = remaining_revs[current_idx].status.clone();
    let released_id = released_idx.map(|i| remaining_revs[i].id.clone());
    let released_at = released_idx.and_then(|i| remaining_revs[i].completed_at.or(d.released_at));
    let work_status = if d.voided_at.is_some() {
        d.work_status.clone()
    } else {
        current_status
    };

    sqlx::query(
        r#"
        UPDATE drawings
        SET current_revision_id = $1, released_revision_id = $2, released_at = $3,
            work_status = $4, version = $5, updated_at = $6
        WHERE id = $7
        "#,
    )
    .bind(&current_id)
    .bind(&released_id)
    .bind(released_at)
    .bind(&work_status)
    .bind(d.version + 1)
    .bind(now)
    .bind(&d.id)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;

    enqueue_outbox_batch(&mut tx, &[("drawing", d.id.as_str(), "upsert")])
        .await
        .map_err(db_err)?;
    write_audit(
        &mut tx,
        actor,
        "yolo.revision.deleted",
        "revision",
        revision_id,
        &json!({
            "revisionNo": rev.revision_no,
            "status": rev.status,
            "drawingId": d.id,
            "nextCurrentId": current_id,
            "nextReleasedId": released_id,
        }),
        Some(d.id.as_str()),
        now,
    )
    .await
    .map_err(db_err)?;

    tx.commit().await.map_err(db_err)?;

    let (deleted_objects, failed_objects) =
        delete_storage_keys_after_commit(storage, storage_keys).await;
    Ok(json!({
        "deleted": true,
        "drawingId": d.id,
        "nextCurrentId": current_id,
        "nextReleasedId": released_id,
        "nextWorkStatus": work_status,
        "deletedObjects": deleted_objects,
        "failedObjects": failed_objects,
    }))
}

pub async fn yolo_preview_delete_requests(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_uuid_list(raw_ids, 50)?;
    let req_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, number FROM drawing_requests WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    if req_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian request tidak ditemukan."));
    }

    let linked_files: Vec<FileStorageMeta> = sqlx::query_as(
        "SELECT id, storage_key, size, thumb_storage_key, thumb_size FROM drawing_files WHERE parent_type = 'request' AND parent_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(pool)
    .await
    .map_err(db_err)?;
    let (_, total_bytes) = collect_keys_and_bytes(&linked_files);

    let (linked_drawings,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM drawings WHERE request_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(db_err)?;

    let preview: Vec<&str> = req_rows.iter().take(4).map(|(_, n)| n.as_str()).collect();
    let ellipsis = if req_rows.len() > 4 { "…" } else { "" };
    let mut impacts = vec![
        format!(
            "{} request ({}{ellipsis})",
            req_rows.len(),
            preview.join(", ")
        ),
        format!(
            "{} gambar referensi di storage ({})",
            linked_files.len(),
            format_mb(total_bytes)
        ),
    ];
    if linked_drawings > 0 {
        impacts.push(format!(
            "{linked_drawings} drawing akan dilepas tautannya (request_id = NULL)"
        ));
    }

    Ok(YoloImpactPreview {
        target_count: req_rows.len(),
        summary: format!(
            "Menghapus permanen {} Drawing Request beserta gambar referensinya.",
            req_rows.len()
        ),
        impacts,
        warnings: None,
        heavy_cascade: req_rows.len() >= 2 || !linked_files.is_empty(),
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_requests(
    pool: &PgPool,
    storage: Option<&DrawingsStorage>,
    actor: &DrawingActor<'_>,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    let ids = normalize_uuid_list(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    let req_rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, number FROM drawing_requests WHERE id = ANY($1) FOR UPDATE")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;
    if req_rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian request tidak ditemukan."));
    }

    let linked_files: Vec<FileStorageMeta> = sqlx::query_as(
        "SELECT id, storage_key, size, thumb_storage_key, thumb_size FROM drawing_files WHERE parent_type = 'request' AND parent_id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;
    let (storage_keys, _) = collect_keys_and_bytes(&linked_files);

    let now = Utc::now();
    sqlx::query(
        "UPDATE drawings SET request_id = NULL, updated_at = $1 WHERE request_id = ANY($2)",
    )
    .bind(now)
    .bind(&ids)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;
    if !linked_files.is_empty() {
        let fids: Vec<String> = linked_files.iter().map(|f| f.id.clone()).collect();
        sqlx::query("DELETE FROM drawing_files WHERE id = ANY($1)")
            .bind(&fids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }
    sqlx::query("DELETE FROM drawing_requests WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    let outbox: Vec<(&str, &str, &str)> = ids
        .iter()
        .map(|id| ("request", id.as_str(), "delete"))
        .collect();
    enqueue_outbox_batch(&mut tx, &outbox)
        .await
        .map_err(db_err)?;
    write_audit(
        &mut tx,
        actor,
        "yolo.request.deleted",
        "request",
        &ids[0],
        &json!({
            "count": req_rows.len(),
            "numbers": req_rows.iter().map(|(_, n)| n).collect::<Vec<_>>(),
            "deletedFiles": linked_files.len(),
        }),
        None,
        now,
    )
    .await
    .map_err(db_err)?;

    tx.commit().await.map_err(db_err)?;
    let (deleted_objects, failed_objects) =
        delete_storage_keys_after_commit(storage, storage_keys).await;
    Ok(json!({
        "deletedCount": req_rows.len(),
        "deletedObjects": deleted_objects,
        "failedObjects": failed_objects,
    }))
}

pub async fn yolo_preview_delete_disciplines(
    pool: &PgPool,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    let ids = normalize_uuid_list(raw_ids, 50)?;
    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, name FROM disciplines WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(db_err)?;
    if rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian Discipline tidak ditemukan."));
    }

    let (linked_drawings,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM drawings WHERE discipline_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(db_err)?;

    let names: Vec<&str> = rows.iter().map(|(_, n)| n.as_str()).collect();
    let second = if linked_drawings > 0 {
        format!("{linked_drawings} drawing akan diset disciplineId = NULL")
    } else {
        "Tidak ada drawing yang merujuk Discipline ini".into()
    };

    Ok(YoloImpactPreview {
        target_count: rows.len(),
        summary: format!("Menghapus permanen {} master Discipline.", rows.len()),
        impacts: vec![
            format!("{} master Discipline ({})", rows.len(), names.join(", ")),
            second,
        ],
        warnings: None,
        heavy_cascade: rows.len() >= 2 || linked_drawings > 0,
        is_audit: None,
        can_force_clamp_zero: None,
        details: None,
    })
}

pub async fn yolo_delete_disciplines(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    let ids = normalize_uuid_list(raw_ids, 50)?;
    let mut tx = pool.begin().await.map_err(db_err)?;

    let rows: Vec<(String, String)> =
        sqlx::query_as("SELECT id, name FROM disciplines WHERE id = ANY($1) FOR UPDATE")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;
    if rows.len() != ids.len() {
        return Err(AppError::not_found("Sebagian Discipline tidak ditemukan."));
    }

    let linked_drawings: Vec<String> =
        sqlx::query_scalar("SELECT id FROM drawings WHERE discipline_id = ANY($1)")
            .bind(&ids)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?;

    let now = Utc::now();
    sqlx::query(
        "UPDATE drawings SET discipline_id = NULL, updated_at = $1 WHERE discipline_id = ANY($2)",
    )
    .bind(now)
    .bind(&ids)
    .execute(&mut *tx)
    .await
    .map_err(db_err)?;

    if !linked_drawings.is_empty() {
        let outbox: Vec<(&str, &str, &str)> = linked_drawings
            .iter()
            .map(|id| ("drawing", id.as_str(), "upsert"))
            .collect();
        enqueue_outbox_batch(&mut tx, &outbox)
            .await
            .map_err(db_err)?;
    }

    sqlx::query("DELETE FROM disciplines WHERE id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(db_err)?;

    write_audit(
        &mut tx,
        actor,
        "yolo.discipline.deleted",
        "discipline",
        &ids[0],
        &json!({
            "count": rows.len(),
            "names": rows.iter().map(|(_, n)| n).collect::<Vec<_>>(),
        }),
        None,
        now,
    )
    .await
    .map_err(db_err)?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({ "deletedCount": rows.len() }))
}

pub async fn yolo_force_update_drawing(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    id: &str,
    body: &Map<String, Value>,
    directory: Option<&[DirectoryPersonDto]>,
) -> Result<Value, AppError> {
    if !is_uuid(id) {
        return Err(AppError::not_found("Drawing tidak ditemukan."));
    }
    const ALLOWED: &[&str] = &[
        "number",
        "title",
        "hac",
        "otherHacs",
        "disciplineId",
        "description",
        "ownerId",
        "ownerName",
        "workStatus",
        "source",
        "legacyNote",
        "unvoid",
    ];
    for key in body.keys() {
        if !ALLOWED.contains(&key.as_str()) {
            return Err(AppError::bad_request(format!("Field tidak dikenal: {key}")));
        }
    }
    if body.is_empty() {
        return Err(AppError::bad_request("Tidak ada field yang diubah."));
    }

    let in_number: Option<Option<String>> = match body.get("number") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .filter(|s| s.chars().count() <= 100)
                .ok_or_else(|| AppError::bad_request("Nomor drawing tidak valid."))?;
            Some(if s.is_empty() {
                None
            } else {
                Some(s.to_string())
            })
        }
    };
    let in_title: Option<Option<String>> = match body.get("title") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .filter(|s| s.chars().count() <= 255)
                .ok_or_else(|| AppError::bad_request("Judul drawing tidak valid."))?;
            Some(if s.is_empty() {
                None
            } else {
                Some(s.to_string())
            })
        }
    };
    let in_hac: Option<String> = match body.get("hac") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .map(normalize_hac)
                .filter(|s| !s.is_empty() && s.chars().count() <= 40)
                .ok_or_else(|| AppError::bad_request("HAC/SAC tidak valid."))?;
            Some(s)
        }
    };
    let in_other_hacs: Option<Vec<String>> = match body.get("otherHacs") {
        None => None,
        Some(v) => {
            let arr = v
                .as_array()
                .filter(|a| a.len() <= 20)
                .ok_or_else(|| AppError::bad_request("otherHacs tidak valid."))?;
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let s = item
                    .as_str()
                    .map(normalize_hac)
                    .filter(|s| !s.is_empty() && s.chars().count() <= 40)
                    .ok_or_else(|| AppError::bad_request("HAC/SAC lain tidak valid."))?;
                out.push(s);
            }
            Some(out)
        }
    };
    let in_disc_id: Option<Option<String>> = match body.get("disciplineId") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| is_uuid(s))
                .ok_or_else(|| AppError::bad_request("disciplineId tidak valid."))?;
            Some(Some(s.to_string()))
        }
    };
    let in_desc: Option<String> = match body.get("description") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| s.chars().count() <= 10_000)
                .ok_or_else(|| AppError::bad_request("Deskripsi tidak valid."))?;
            Some(s.trim().to_string())
        }
    };
    let in_owner_id: Option<String> = match body.get("ownerId") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| !s.is_empty() && s.len() <= 36)
                .ok_or_else(|| AppError::bad_request("ownerId tidak valid."))?;
            Some(s.to_string())
        }
    };
    let mut in_owner_name: Option<String> = match body.get("ownerName") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().count() <= 100)
                .ok_or_else(|| AppError::bad_request("ownerName tidak valid."))?;
            Some(s.to_string())
        }
    };
    if let (Some(oid), None, Some(people)) = (&in_owner_id, &in_owner_name, directory)
        && let Some(found) = people.iter().find(|p| p.id == *oid)
    {
        in_owner_name = Some(found.name.clone());
    }
    let in_work_status: Option<String> = match body.get("workStatus") {
        None => None,
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| RevisionStatus::parse(s).is_some())
                .ok_or_else(|| AppError::bad_request("workStatus tidak valid."))?;
            Some(s.to_string())
        }
    };
    let in_source: Option<String> = match body.get("source") {
        None => None,
        Some(v) => match v.as_str() {
            Some("standard") => Some("standard".into()),
            Some("legacy") => Some("legacy".into()),
            _ => return Err(AppError::bad_request("source tidak valid.")),
        },
    };
    let in_legacy_note: Option<Option<String>> = match body.get("legacyNote") {
        None => None,
        Some(Value::Null) => Some(None),
        Some(v) => {
            let s = v
                .as_str()
                .filter(|s| s.chars().count() <= 5000)
                .ok_or_else(|| AppError::bad_request("legacyNote tidak valid."))?;
            Some(Some(s.to_string()))
        }
    };
    let unvoid = match body.get("unvoid") {
        None => false,
        Some(v) => v
            .as_bool()
            .ok_or_else(|| AppError::bad_request("unvoid harus boolean."))?,
    };

    let mut tx = pool.begin().await.map_err(db_err)?;

    #[derive(sqlx::FromRow)]
    struct DrawingRow {
        number: Option<String>,
        title: Option<String>,
        hac: String,
        discipline_id: Option<String>,
        description: String,
        owner_id: String,
        owner_name: String,
        source: String,
        legacy_note: Option<String>,
        current_revision_id: Option<String>,
        work_status: String,
        voided_at: Option<DateTime<Utc>>,
        void_reason: Option<String>,
        voided_by_id: Option<String>,
        voided_by_name: Option<String>,
        version: i32,
    }

    let d: DrawingRow = sqlx::query_as(
        r#"
        SELECT number, title, hac, discipline_id, description, owner_id, owner_name, source,
               legacy_note, current_revision_id, work_status, voided_at, void_reason,
               voided_by_id, voided_by_name, version
        FROM drawings WHERE id = $1 FOR UPDATE
        "#,
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Drawing tidak ditemukan."))?;

    if let Some(Some(ref disc_id)) = in_disc_id {
        let exists: Option<(String,)> = sqlx::query_as("SELECT id FROM disciplines WHERE id = $1")
            .bind(disc_id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(db_err)?;
        if exists.is_none() {
            return Err(AppError::bad_request("Discipline tidak ditemukan."));
        }
    }

    let now = Utc::now();
    let next_number = in_number.unwrap_or_else(|| d.number.clone());
    let next_title = in_title.unwrap_or_else(|| d.title.clone());
    let next_hac = in_hac.clone().unwrap_or_else(|| d.hac.clone());
    let next_disc = in_disc_id.unwrap_or_else(|| d.discipline_id.clone());
    let next_desc = in_desc.unwrap_or_else(|| d.description.clone());
    let next_owner_id = in_owner_id.unwrap_or_else(|| d.owner_id.clone());
    let next_owner_name = in_owner_name.unwrap_or_else(|| d.owner_name.clone());
    let next_source = in_source.unwrap_or_else(|| d.source.clone());
    let next_legacy_note = in_legacy_note.unwrap_or_else(|| d.legacy_note.clone());
    let mut next_work_status = in_work_status
        .clone()
        .unwrap_or_else(|| d.work_status.clone());

    let (next_voided_at, next_void_reason, next_voided_by_id, next_voided_by_name) = if unvoid {
        if in_work_status.is_none()
            && let Some(ref cur_rev_id) = d.current_revision_id
        {
            let rev_st: Option<(String,)> =
                sqlx::query_as("SELECT status FROM drawing_revisions WHERE id = $1")
                    .bind(cur_rev_id)
                    .fetch_optional(&mut *tx)
                    .await
                    .map_err(db_err)?;
            if let Some((st,)) = rev_st {
                next_work_status = st;
            }
        }
        (None, None, None, None)
    } else {
        (
            d.voided_at,
            d.void_reason.clone(),
            d.voided_by_id.clone(),
            d.voided_by_name.clone(),
        )
    };
    let next_version = d.version + 1;

    let res = sqlx::query(
        r#"
        UPDATE drawings
        SET number = $1, title = $2, hac = $3, discipline_id = $4, description = $5,
            owner_id = $6, owner_name = $7, source = $8, legacy_note = $9, work_status = $10,
            voided_at = $11, void_reason = $12, voided_by_id = $13, voided_by_name = $14,
            version = $15, updated_at = $16
        WHERE id = $17
        "#,
    )
    .bind(&next_number)
    .bind(&next_title)
    .bind(&next_hac)
    .bind(&next_disc)
    .bind(&next_desc)
    .bind(&next_owner_id)
    .bind(&next_owner_name)
    .bind(&next_source)
    .bind(&next_legacy_note)
    .bind(&next_work_status)
    .bind(next_voided_at)
    .bind(&next_void_reason)
    .bind(&next_voided_by_id)
    .bind(&next_voided_by_name)
    .bind(next_version)
    .bind(now)
    .bind(id)
    .execute(&mut *tx)
    .await;

    if let Err(err) = res {
        if pg_error_code(&err).as_deref() == Some("23505") {
            return Err(AppError::conflict_code(
                "Nomor drawing aktif sudah digunakan drawing lain.",
                "DUPLICATE_NUMBER",
            ));
        }
        return Err(db_err(err));
    }

    if in_other_hacs.is_some() || in_hac.is_some() {
        let current_others: Vec<String> = match in_other_hacs {
            Some(list) => list,
            None => sqlx::query_scalar(
                "SELECT hac FROM drawing_hacs WHERE drawing_id = $1 ORDER BY position ASC",
            )
            .bind(id)
            .fetch_all(&mut *tx)
            .await
            .map_err(db_err)?,
        };
        let cleaned = clean_other_hacs(&next_hac, &current_others);
        sqlx::query("DELETE FROM drawing_hacs WHERE drawing_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        if !cleaned.is_empty() {
            let dids = vec![id; cleaned.len()];
            let positions: Vec<i32> = (0..cleaned.len()).map(|i| i as i32).collect();
            sqlx::query(
                "INSERT INTO drawing_hacs (drawing_id, hac, position) SELECT * FROM UNNEST($1::text[], $2::text[], $3::int[])",
            )
            .bind(&dids)
            .bind(&cleaned)
            .bind(&positions)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
        }
    }

    enqueue_outbox_batch(&mut tx, &[("drawing", id, "upsert")])
        .await
        .map_err(db_err)?;
    write_audit(
        &mut tx,
        actor,
        "yolo.drawing.force_updated",
        "drawing",
        id,
        &json!({
            "before": {
                "number": d.number,
                "title": d.title,
                "hac": d.hac,
                "workStatus": d.work_status,
                "voidedAt": d.voided_at,
                "ownerId": d.owner_id,
            },
            "after": Value::Object(body.clone()),
        }),
        Some(id),
        now,
    )
    .await
    .map_err(db_err)?;

    tx.commit().await.map_err(db_err)?;
    Ok(json!({ "ok": true, "id": id, "version": next_version }))
}

pub async fn yolo_purge_orphan_files(
    pool: &PgPool,
    storage: Option<&DrawingsStorage>,
    actor: &DrawingActor<'_>,
    include_all_staged: bool,
) -> Result<Value, AppError> {
    let statuses: Vec<&str> = if include_all_staged {
        vec!["orphaned", "staged"]
    } else {
        vec!["orphaned"]
    };

    let mut tx = pool.begin().await.map_err(db_err)?;
    let targets: Vec<FileStorageMeta> = sqlx::query_as(
        "SELECT id, storage_key, size, thumb_storage_key, thumb_size FROM drawing_files WHERE status = ANY($1) FOR UPDATE",
    )
    .bind(&statuses)
    .fetch_all(&mut *tx)
    .await
    .map_err(db_err)?;

    if !targets.is_empty() {
        let fids: Vec<String> = targets.iter().map(|f| f.id.clone()).collect();
        sqlx::query("DELETE FROM drawing_files WHERE id = ANY($1)")
            .bind(&fids)
            .execute(&mut *tx)
            .await
            .map_err(db_err)?;
    }

    let (keys, total_bytes) = collect_keys_and_bytes(&targets);
    write_audit(
        &mut tx,
        actor,
        "yolo.files.purged",
        "file",
        "purge",
        &json!({
            "includeAllStaged": include_all_staged,
            "deletedDbRows": targets.len(),
            "selectedBytes": total_bytes,
        }),
        None,
        Utc::now(),
    )
    .await
    .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;

    let (deleted_objects, failed_objects) = delete_storage_keys_after_commit(storage, keys).await;
    Ok(json!({
        "ok": true,
        "deletedDbRows": targets.len(),
        "unreferencedStorageObjects": 0,
        "freedBytes": if failed_objects > 0 { 0 } else { total_bytes },
        "deletedObjects": deleted_objects,
        "failedObjects": failed_objects,
    }))
}

pub async fn drawings_yolo_list_tables(pool: &PgPool) -> Result<Vec<YoloTableMeta>, AppError> {
    list_workbench_tables(pool, DRAWINGS_WORKBENCH_TABLES).await
}

pub async fn drawings_yolo_browse_table(
    pool: &PgPool,
    table: &str,
    q: &str,
    page: i64,
    page_size: i64,
) -> Result<YoloTablePage, AppError> {
    browse_workbench_table(pool, DRAWINGS_WORKBENCH_TABLES, table, q, page, page_size).await
}

pub async fn drawings_yolo_update_table_row(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    table: &str,
    key_val: &Value,
    patch_val: &Value,
) -> Result<Value, AppError> {
    let mut tx = pool.begin().await.map_err(db_err)?;
    let outcome = update_workbench_row_conn(
        &mut tx,
        DRAWINGS_WORKBENCH_TABLES,
        table,
        key_val,
        patch_val,
    )
    .await?;

    if let Some(id) = outcome.key.get("id").and_then(Value::as_str) {
        match table {
            "drawings" => {
                enqueue_outbox_batch(&mut tx, &[("drawing", id, "upsert")])
                    .await
                    .map_err(db_err)?;
            }
            "drawing_requests" => {
                enqueue_outbox_batch(&mut tx, &[("request", id, "upsert")])
                    .await
                    .map_err(db_err)?;
            }
            "disciplines" => {
                let linked: Vec<String> =
                    sqlx::query_scalar("SELECT id FROM drawings WHERE discipline_id = $1")
                        .bind(id)
                        .fetch_all(&mut *tx)
                        .await
                        .map_err(db_err)?;
                if !linked.is_empty() {
                    let entries: Vec<(&str, &str, &str)> = linked
                        .iter()
                        .map(|did| ("drawing", did.as_str(), "upsert"))
                        .collect();
                    enqueue_outbox_batch(&mut tx, &entries)
                        .await
                        .map_err(db_err)?;
                }
            }
            _ => {}
        }
    }

    write_audit(
        &mut tx,
        actor,
        "yolo.table.updated",
        "drawing",
        table,
        &json!({ "table": table, "key": key_val, "patch": patch_val }),
        None,
        Utc::now(),
    )
    .await
    .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;
    Ok(outcome.to_response_json())
}

pub async fn drawings_yolo_delete_table_rows(
    pool: &PgPool,
    actor: &DrawingActor<'_>,
    table: &str,
    keys_val: &Value,
) -> Result<Value, AppError> {
    let mut tx = pool.begin().await.map_err(db_err)?;
    let outcome =
        delete_workbench_rows_conn(&mut tx, DRAWINGS_WORKBENCH_TABLES, table, keys_val).await?;

    let deleted_ids: Vec<&str> = outcome
        .keys
        .iter()
        .filter_map(|k| k.get("id").and_then(Value::as_str))
        .collect();
    match table {
        "drawings" => {
            let entries: Vec<(&str, &str, &str)> = deleted_ids
                .iter()
                .map(|id| ("drawing", *id, "delete"))
                .collect();
            enqueue_outbox_batch(&mut tx, &entries)
                .await
                .map_err(db_err)?;
        }
        "drawing_requests" => {
            let entries: Vec<(&str, &str, &str)> = deleted_ids
                .iter()
                .map(|id| ("request", *id, "delete"))
                .collect();
            enqueue_outbox_batch(&mut tx, &entries)
                .await
                .map_err(db_err)?;
        }
        _ => {}
    }

    write_audit(
        &mut tx,
        actor,
        "yolo.table.deleted",
        "drawing",
        table,
        &json!({ "table": table, "deletedCount": outcome.deleted_count, "keys": outcome.keys }),
        None,
        Utc::now(),
    )
    .await
    .map_err(db_err)?;
    tx.commit().await.map_err(db_err)?;
    Ok(outcome.to_response_json())
}

fn parse_drq_number(number: &str) -> Option<(i32, i32)> {
    let rest = number.strip_prefix("DRQ-")?;
    let (year_s, seq_s) = rest.split_once('-')?;
    if year_s.len() != 4 || seq_s.is_empty() {
        return None;
    }
    Some((year_s.parse::<i32>().ok()?, seq_s.parse::<i32>().ok()?))
}

pub async fn drawings_yolo_run_utility(
    pool: &PgPool,
    storage: Option<&DrawingsStorage>,
    actor: &DrawingActor<'_>,
    utility_id: &str,
) -> Result<YoloUtilityResult, AppError> {
    match utility_id {
        "purge-orphan-files" | "purge-all-staged-files" => {
            let res = yolo_purge_orphan_files(
                pool,
                storage,
                actor,
                utility_id == "purge-all-staged-files",
            )
            .await?;
            let failed = res
                .get("failedObjects")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let db_rows = res
                .get("deletedDbRows")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let objs = res
                .get("deletedObjects")
                .and_then(Value::as_u64)
                .unwrap_or(0);
            let freed = res.get("freedBytes").and_then(Value::as_i64).unwrap_or(0);
            let summary = if failed > 0 {
                format!(
                    "Pembersihan belum lengkap. {failed} objek gagal dihapus. Jalankan drawings:reconcile."
                )
            } else {
                format!(
                    "Pembersihan selesai. {db_rows} baris DB, {objs} objek ({}).",
                    format_mb(freed)
                )
            };
            Ok(YoloUtilityResult {
                ok: true,
                summary,
                details: Some(res),
            })
        }
        "reset-request-sequence" => {
            let mut tx = pool.begin().await.map_err(db_err)?;
            let seqs: Vec<(String, i32, i32)> =
                sqlx::query_as("SELECT kind, year, last_value FROM drawing_sequences FOR UPDATE")
                    .fetch_all(&mut *tx)
                    .await
                    .map_err(db_err)?;
            let reqs: Vec<(String,)> = sqlx::query_as("SELECT number FROM drawing_requests")
                .fetch_all(&mut *tx)
                .await
                .map_err(db_err)?;

            let mut max_by_year: HashMap<i32, i32> = HashMap::new();
            for (num,) in reqs {
                if let Some((year, seq)) = parse_drq_number(&num) {
                    let entry = max_by_year.entry(year).or_insert(0);
                    if seq > *entry {
                        *entry = seq;
                    }
                }
            }

            let mut updated = 0usize;
            for (kind, year, last_val) in seqs {
                if kind != "request" {
                    continue;
                }
                let next_val = *max_by_year.get(&year).unwrap_or(&0);
                if last_val != next_val {
                    sqlx::query(
                        "UPDATE drawing_sequences SET last_value = $1 WHERE kind = $2 AND year = $3",
                    )
                    .bind(next_val)
                    .bind(&kind)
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
                summary: format!("Menyelaraskan {updated} sekuens Drawing Request."),
                details: None,
            })
        }
        "clear-read-notifications" => {
            let deleted =
                sqlx::query("DELETE FROM drawing_notifications WHERE read_at IS NOT NULL")
                    .execute(pool)
                    .await
                    .map_err(db_err)?
                    .rows_affected();
            Ok(YoloUtilityResult {
                ok: true,
                summary: format!("Menghapus {deleted} notifikasi terbaca."),
                details: None,
            })
        }
        "clear-idempotency" => {
            let deleted = sqlx::query("DELETE FROM drawing_idempotency")
                .execute(pool)
                .await
                .map_err(db_err)?
                .rows_affected();
            Ok(YoloUtilityResult {
                ok: true,
                summary: format!("Membersihkan {deleted} baris drawing_idempotency."),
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
    fn file_status_is_read_only_in_the_workbench() {
        let files = DRAWINGS_WORKBENCH_TABLES
            .iter()
            .find(|table| table.name == "drawing_files")
            .unwrap();
        let status = files
            .columns
            .iter()
            .find(|column| column.name == "status")
            .unwrap();
        assert!(status.read_only);
    }

    #[test]
    fn parse_drq_number_extracts_year_and_seq() {
        assert_eq!(parse_drq_number("DRQ-2026-000042"), Some((2026, 42)));
        assert_eq!(parse_drq_number("DRQ-26-1"), None);
        assert_eq!(parse_drq_number("OTHER-2026-1"), None);
    }
}
