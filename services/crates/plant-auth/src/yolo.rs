use std::collections::HashSet;

use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use plant_common::yolo::{
    YoloColType as ColType, YoloTableMeta as SharedTableMeta, YoloTablePage as SharedTablePage,
    YoloTableSpec as TableSpec, browse_workbench_table, col, execute_delete_keys, find_table,
    list_workbench_tables, parse_workbench_delete_keys, pg_error_code, update_workbench_row_conn,
};
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Postgres};
use uuid::Uuid;

use crate::config::AuthConfig;
use crate::models::{
    Identity, YoloColumnMeta, YoloImpactPreview, YoloTableMeta, YoloTablePage, YoloUtilityMeta,
    YoloUtilityResult, is_valid_email, is_yolo_admin,
};

pub fn require_yolo_actor(actor: &Identity, config: &AuthConfig) -> Result<(), AppError> {
    if actor.yolo_admin != Some(true) || !is_yolo_admin(actor, &config.yolo_admin_emails) {
        return Err(AppError::forbidden(
            "Akses YOLO-MODE hanya untuk developer yang terdaftar di YOLO_ADMIN_EMAILS.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

fn convert_table_meta(meta: SharedTableMeta) -> YoloTableMeta {
    YoloTableMeta {
        name: meta.name,
        label: meta.label,
        primary_key: meta.primary_key,
        read_only: meta.read_only,
        is_audit: meta.is_audit,
        row_count: meta.row_count,
        columns: meta
            .columns
            .into_iter()
            .map(|c| YoloColumnMeta {
                name: c.name,
                col_type: c.col_type,
                nullable: c.nullable,
                primary_key: c.primary_key,
                read_only: c.read_only,
                masked: c.masked,
                max_length: c.max_length,
            })
            .collect(),
    }
}

fn convert_table_page(page: SharedTablePage) -> YoloTablePage {
    YoloTablePage {
        table: convert_table_meta(page.table),
        rows: page.rows,
        total: page.total,
        page: page.page,
        page_size: page.page_size,
    }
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
            .map(str::trim)
            .filter(|s| !s.is_empty() && s.len() <= 36)
            .ok_or_else(|| AppError::bad_request("ID tidak valid."))?;
        if seen.insert(s.to_string()) {
            out.push(s.to_string());
        }
    }
    Ok(out)
}

async fn insert_yolo_audit(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    actor: &Identity,
    action: &str,
    target_id: &str,
    details: Value,
    now: DateTime<Utc>,
) -> Result<(), AppError> {
    sqlx::query(
        "INSERT INTO auth_audit (id, actor_id, actor_name, action, target_id, details, created_at) \
         VALUES ($1, $2, $3, $4, $5, $6, $7)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&actor.id)
    .bind(&actor.name)
    .bind(action)
    .bind(target_id)
    .bind(details.to_string())
    .bind(now)
    .execute(&mut **tx)
    .await
    .map_err(|_| AppError::internal("Gagal mencatat audit YOLO."))?;
    Ok(())
}

pub async fn yolo_preview_delete_users(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    raw_ids: Option<&Value>,
) -> Result<YoloImpactPreview, AppError> {
    require_yolo_actor(actor, config)?;
    let ids = normalize_ids(raw_ids, 50)?;
    if ids.iter().any(|id| id == &actor.id) {
        return Err(AppError::conflict(
            "Akun yang sedang login tidak dapat dihapus.",
        ));
    }

    let targets: Vec<(String, String)> =
        sqlx::query_as("SELECT id, email FROM users WHERE id = ANY($1)")
            .bind(&ids)
            .fetch_all(pool)
            .await
            .map_err(|_| AppError::internal("Gagal membaca pengguna target."))?;
    if targets.len() != ids.len() {
        return Err(AppError::not_found("Sebagian pengguna tidak ditemukan."));
    }

    let active_admins: Vec<(String,)> =
        sqlx::query_as("SELECT id FROM users WHERE portal_admin = true AND active = true")
            .fetch_all(pool)
            .await
            .map_err(|_| AppError::internal("Gagal memeriksa admin aktif."))?;
    let id_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
    if active_admins
        .iter()
        .all(|(aid,)| id_set.contains(aid.as_str()))
    {
        return Err(AppError::conflict(
            "Admin sistem aktif terakhir tidak dapat dihapus.",
        ));
    }

    let (session_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM sessions WHERE user_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(|_| AppError::internal("Gagal menghitung sesi."))?;
    let (account_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM accounts WHERE user_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(|_| AppError::internal("Gagal menghitung kredensial."))?;
    let (grant_count,): (i64,) =
        sqlx::query_as("SELECT COUNT(*) FROM app_grants WHERE user_id = ANY($1)")
            .bind(&ids)
            .fetch_one(pool)
            .await
            .map_err(|_| AppError::internal("Gagal menghitung grant."))?;

    let preview_emails: Vec<&str> = targets.iter().take(4).map(|(_, e)| e.as_str()).collect();
    let ellipsis = if targets.len() > 4 { "…" } else { "" };

    Ok(YoloImpactPreview {
        target_count: targets.len(),
        summary: format!(
            "Menghapus permanen {} akun pengguna beserta seluruh kredensial dan sesi login.",
            targets.len()
        ),
        impacts: vec![
            format!(
                "{} baris pengguna ({}{ellipsis})",
                targets.len(),
                preview_emails.join(", ")
            ),
            format!("{grant_count} hak akses aplikasi (app_grants)"),
            format!("{account_count} kredensial akun (accounts)"),
            format!("{session_count} sesi aktif (sessions)"),
        ],
        warnings: Some(vec![
            "Jejak audit lama tetap menyimpan snapshot nama pengguna. Foreign key antar database tidak dipakai.".to_string(),
        ]),
        heavy_cascade: targets.len() >= 2 || grant_count > 0 || session_count > 0,
    })
}

pub async fn yolo_delete_users(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    let ids = normalize_ids(raw_ids, 50)?;
    if ids.iter().any(|id| id == &actor.id) {
        return Err(AppError::conflict(
            "Akun yang sedang login tidak dapat dihapus.",
        ));
    }

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let active_admins: Vec<(String,)> = sqlx::query_as(
        "SELECT id FROM users WHERE portal_admin = true AND active = true ORDER BY id ASC FOR UPDATE",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal mengunci admin aktif."))?;

    #[derive(sqlx::FromRow)]
    struct TargetUser {
        id: String,
        email: String,
        name: String,
        position: String,
        active: bool,
        portal_admin: bool,
    }
    let targets: Vec<TargetUser> = sqlx::query_as(
        "SELECT id, email, name, position, active, portal_admin FROM users WHERE id = ANY($1) FOR UPDATE",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal membaca pengguna target."))?;

    if targets.len() != ids.len() {
        return Err(AppError::not_found("Sebagian pengguna tidak ditemukan."));
    }
    let id_set: HashSet<&str> = ids.iter().map(String::as_str).collect();
    if active_admins
        .iter()
        .all(|(aid,)| id_set.contains(aid.as_str()))
    {
        return Err(AppError::conflict(
            "Admin sistem aktif terakhir tidak dapat dihapus.",
        ));
    }

    let target_grants: Vec<(String, String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT user_id, app_id, role, equipment, scope FROM app_grants WHERE user_id = ANY($1)",
    )
    .bind(&ids)
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal membaca grant target."))?;

    for sql_stmt in [
        "DELETE FROM sessions WHERE user_id = ANY($1)",
        "DELETE FROM accounts WHERE user_id = ANY($1)",
        "DELETE FROM app_grants WHERE user_id = ANY($1)",
        "DELETE FROM users WHERE id = ANY($1)",
    ] {
        sqlx::query(sql_stmt)
            .bind(&ids)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal menghapus pengguna."))?;
    }

    for target in &targets {
        let user_grants: Vec<Value> = target_grants
            .iter()
            .filter(|(uid, ..)| uid == &target.id)
            .map(|(uid, app_id, role, eq, scope)| {
                json!({ "userId": uid, "appId": app_id, "role": role, "equipment": eq, "scope": scope })
            })
            .collect();
        insert_yolo_audit(
            &mut tx,
            actor,
            "yolo.user.deleted",
            &target.id,
            json!({
                "snapshot": {
                    "id": target.id,
                    "email": target.email,
                    "name": target.name,
                    "position": target.position,
                    "active": target.active,
                    "portalAdmin": target.portal_admin,
                    "grants": user_grants,
                }
            }),
            now,
        )
        .await?;
    }

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan penghapusan pengguna."))?;

    Ok(json!({ "deletedCount": targets.len(), "ids": ids }))
}

pub async fn yolo_update_user(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    input: &Map<String, Value>,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    if id.is_empty() || id.len() > 36 {
        return Err(AppError::bad_request("ID pengguna tidak valid."));
    }

    let mut new_email: Option<String> = None;
    let mut new_name: Option<String> = None;
    let mut new_position: Option<String> = None;
    let mut new_must_change: Option<bool> = None;
    let mut new_active: Option<bool> = None;
    let mut new_portal_admin: Option<bool> = None;
    let mut after = Map::new();

    if let Some(v) = input.get("email") {
        let s = v
            .as_str()
            .ok_or_else(|| AppError::bad_request("Email tidak valid."))?;
        let email = s.trim().to_ascii_lowercase();
        if email.len() < 3 || email.len() > 254 || !is_valid_email(&email) {
            return Err(AppError::bad_request("Format email tidak valid."));
        }
        after.insert("email".into(), Value::String(email.clone()));
        new_email = Some(email);
    }
    if let Some(v) = input.get("name") {
        let s = v
            .as_str()
            .map(str::trim)
            .filter(|s| (2..=100).contains(&s.chars().count()))
            .ok_or_else(|| AppError::bad_request("Nama harus 2–100 karakter."))?;
        after.insert("name".into(), Value::String(s.to_string()));
        new_name = Some(s.to_string());
    }
    if let Some(v) = input.get("position") {
        let s = v
            .as_str()
            .map(str::trim)
            .filter(|s| s.chars().count() <= 100)
            .ok_or_else(|| AppError::bad_request("Jabatan maksimal 100 karakter."))?;
        after.insert("position".into(), Value::String(s.to_string()));
        new_position = Some(s.to_string());
    }
    if let Some(v) = input.get("mustChangePassword") {
        let b = v
            .as_bool()
            .ok_or_else(|| AppError::bad_request("mustChangePassword harus boolean."))?;
        after.insert("mustChangePassword".into(), Value::Bool(b));
        new_must_change = Some(b);
    }
    if let Some(v) = input.get("active") {
        let b = v
            .as_bool()
            .ok_or_else(|| AppError::bad_request("active harus boolean."))?;
        after.insert("active".into(), Value::Bool(b));
        new_active = Some(b);
    }
    if let Some(v) = input.get("portalAdmin") {
        let b = v
            .as_bool()
            .ok_or_else(|| AppError::bad_request("portalAdmin harus boolean."))?;
        after.insert("portalAdmin".into(), Value::Bool(b));
        new_portal_admin = Some(b);
    }

    if after.is_empty() {
        return Err(AppError::bad_request("Tidak ada field yang diubah."));
    }

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let admins: Vec<(String,)> = sqlx::query_as(
        "SELECT id FROM users WHERE portal_admin = true AND active = true ORDER BY id ASC FOR UPDATE",
    )
    .fetch_all(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal mengunci admin aktif."))?;

    #[derive(sqlx::FromRow)]
    struct TargetRow {
        email: String,
        name: String,
        position: String,
        active: bool,
        portal_admin: bool,
        must_change_password: bool,
    }
    let target: Option<TargetRow> = sqlx::query_as(
        "SELECT email, name, position, active, portal_admin, must_change_password \
         FROM users WHERE id = $1 FOR UPDATE",
    )
    .bind(id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal membaca pengguna target."))?;

    let Some(target) = target else {
        return Err(AppError::not_found("Pengguna tidak ditemukan."));
    };

    let next_active = new_active.unwrap_or(target.active);
    let next_portal_admin = new_portal_admin.unwrap_or(target.portal_admin);
    if target.portal_admin
        && target.active
        && (!next_active || !next_portal_admin)
        && admins.len() <= 1
    {
        return Err(AppError::conflict(
            "Admin sistem aktif terakhir tidak dapat dinonaktifkan.",
        ));
    }

    let res = sqlx::query(
        "UPDATE users SET email = $1, name = $2, position = $3, active = $4, \
         portal_admin = $5, must_change_password = $6, updated_at = $7 WHERE id = $8",
    )
    .bind(new_email.as_deref().unwrap_or(&target.email))
    .bind(new_name.as_deref().unwrap_or(&target.name))
    .bind(new_position.as_deref().unwrap_or(&target.position))
    .bind(next_active)
    .bind(next_portal_admin)
    .bind(new_must_change.unwrap_or(target.must_change_password))
    .bind(now)
    .bind(id)
    .execute(&mut *tx)
    .await;

    if let Err(err) = res {
        if pg_error_code(&err).as_deref() == Some("23505") {
            return Err(AppError::conflict("Email sudah dipakai akun lain."));
        }
        return Err(AppError::internal("Gagal memperbarui pengguna."));
    }

    let revoke_sessions = new_email.as_deref().is_some_and(|e| e != target.email)
        || !next_active
        || next_portal_admin != target.portal_admin;

    if revoke_sessions {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal mencabut sesi pengguna."))?;
    }

    insert_yolo_audit(
        &mut tx,
        actor,
        "yolo.user.updated",
        id,
        json!({
            "before": {
                "email": target.email,
                "name": target.name,
                "position": target.position,
                "active": target.active,
                "portalAdmin": target.portal_admin,
                "mustChangePassword": target.must_change_password,
            },
            "after": Value::Object(after),
            "sessionsRevoked": revoke_sessions,
        }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan perubahan pengguna."))?;

    Ok(json!({ "ok": true, "id": id, "sessionsRevoked": revoke_sessions }))
}

pub async fn yolo_revoke_user_sessions(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    raw_ids: Option<&Value>,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    let ids = normalize_ids(raw_ids, 50)?;
    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let deleted = sqlx::query("DELETE FROM sessions WHERE user_id = ANY($1)")
        .bind(&ids)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mencabut sesi."))?
        .rows_affected();

    insert_yolo_audit(
        &mut tx,
        actor,
        "yolo.sessions.revoked",
        &ids[0],
        json!({ "userIds": ids, "revokedSessions": deleted }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyelesaikan pencabutan sesi."))?;
    Ok(json!({ "ok": true, "revokedCount": deleted }))
}

pub async fn yolo_clear_login_attempts(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    key: Option<&str>,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    if let Some(k) = key.filter(|s| !s.is_empty()) {
        sqlx::query("DELETE FROM login_attempts WHERE attempt_key = $1")
            .bind(k)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membersihkan lock login."))?;
        insert_yolo_audit(
            &mut tx,
            actor,
            "yolo.login_attempts.cleared",
            k,
            json!({ "scope": "single" }),
            now,
        )
        .await?;
    } else {
        sqlx::query("DELETE FROM login_attempts")
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membersihkan lock login."))?;
        insert_yolo_audit(
            &mut tx,
            actor,
            "yolo.login_attempts.cleared",
            "all",
            json!({ "scope": "all" }),
            now,
        )
        .await?;
    }

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan pembersihan lock login."))?;
    Ok(json!({ "ok": true }))
}

pub fn auth_yolo_utilities() -> Vec<YoloUtilityMeta> {
    vec![
        YoloUtilityMeta {
            id: "clear-login-attempts".into(),
            label: "Reset semua lock login (login_attempts)".into(),
            description: "Menghapus seluruh catatan percobaan gagal login agar akun terkunci bisa langsung mencoba lagi.".into(),
            destructive: Some(true),
        },
        YoloUtilityMeta {
            id: "prune-expired-sessions".into(),
            label: "Bersihkan sesi kedaluwarsa".into(),
            description: "Menghapus seluruh baris pada tabel sessions yang sudah melewati expires_at.".into(),
            destructive: Some(true),
        },
        YoloUtilityMeta {
            id: "prune-verifications".into(),
            label: "Bersihkan token verifikasi kedaluwarsa".into(),
            description: "Menghapus baris pada tabel verifications yang sudah melewati expires_at.".into(),
            destructive: Some(true),
        },
    ]
}

pub async fn auth_yolo_run_utility(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    utility_id: &str,
) -> Result<YoloUtilityResult, AppError> {
    require_yolo_actor(actor, config)?;
    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let summary = match utility_id {
        "clear-login-attempts" => {
            let count = sqlx::query("DELETE FROM login_attempts")
                .execute(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal membersihkan lock login."))?
                .rows_affected();
            insert_yolo_audit(
                &mut tx,
                actor,
                "yolo.login_attempts.cleared",
                "all",
                json!({ "count": count }),
                now,
            )
            .await?;
            format!("Membersihkan {count} catatan lock login.")
        }
        "prune-expired-sessions" => {
            let count = sqlx::query("DELETE FROM sessions WHERE expires_at < $1")
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal membersihkan sesi kedaluwarsa."))?
                .rows_affected();
            insert_yolo_audit(
                &mut tx,
                actor,
                "yolo.sessions.pruned",
                "expired",
                json!({ "count": count }),
                now,
            )
            .await?;
            format!("Menghapus {count} sesi kedaluwarsa.")
        }
        "prune-verifications" => {
            let count = sqlx::query("DELETE FROM verifications WHERE expires_at < $1")
                .bind(now)
                .execute(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal membersihkan token verifikasi."))?
                .rows_affected();
            insert_yolo_audit(
                &mut tx,
                actor,
                "yolo.verifications.pruned",
                "expired",
                json!({ "count": count }),
                now,
            )
            .await?;
            format!("Menghapus {count} token verifikasi kedaluwarsa.")
        }
        _ => return Err(AppError::not_found("Utilitas tidak dikenal.")),
    };

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan hasil utilitas."))?;
    Ok(YoloUtilityResult { ok: true, summary })
}

// ---------------------------------------------------------------------------
// Typed table allowlist for Auth YOLO Workbench (backed by `plant_common::yolo`)
// ---------------------------------------------------------------------------

const AUTH_TABLES: &[TableSpec] = &[
    TableSpec {
        name: "users",
        label: "Pengguna (users)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "name", "email", "position"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col("name", ColType::Str, false, false, false, false, Some(100)),
            col("email", ColType::Str, false, false, true, false, Some(254)),
            col(
                "email_verified",
                ColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col("image", ColType::Text, true, false, false, false, None),
            col(
                "position",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col("active", ColType::Bool, false, false, true, false, None),
            col(
                "portal_admin",
                ColType::Bool,
                false,
                false,
                true,
                false,
                None,
            ),
            col(
                "must_change_password",
                ColType::Bool,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "created_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "updated_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    TableSpec {
        name: "app_grants",
        label: "Hak Akses (app_grants)",
        primary_key: &["user_id", "app_id"],
        default_sort_col: "user_id",
        default_sort_asc: true,
        search_columns: &["user_id", "app_id", "role", "equipment"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("user_id", ColType::Str, false, true, true, false, None),
            col("app_id", ColType::Str, false, true, true, false, None),
            col("role", ColType::Str, false, false, false, false, Some(16)),
            col("equipment", ColType::Text, false, false, false, false, None),
            col("scope", ColType::Text, true, false, false, false, None),
        ],
    },
    TableSpec {
        name: "applications",
        label: "Aplikasi (applications)",
        primary_key: &["id"],
        default_sort_col: "id",
        default_sort_asc: true,
        search_columns: &["id", "name", "status"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col("name", ColType::Str, false, false, false, false, Some(100)),
            col("status", ColType::Str, false, false, false, false, Some(16)),
            col("path", ColType::Str, true, false, false, false, Some(100)),
        ],
    },
    TableSpec {
        name: "sessions",
        label: "Sesi Login (sessions)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "user_id", "ip_address"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col("token", ColType::Str, false, false, true, true, None),
            col("user_id", ColType::Str, false, false, true, false, None),
            col(
                "expires_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "created_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "updated_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "ip_address",
                ColType::Str,
                true,
                false,
                false,
                false,
                Some(64),
            ),
            col("user_agent", ColType::Text, true, false, false, false, None),
        ],
    },
    TableSpec {
        name: "accounts",
        label: "Kredensial Akun (accounts)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "user_id", "account_id", "provider_id"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col(
                "account_id",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(255),
            ),
            col(
                "provider_id",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(255),
            ),
            col("user_id", ColType::Str, false, false, true, false, None),
            col("access_token", ColType::Text, true, false, true, true, None),
            col(
                "refresh_token",
                ColType::Text,
                true,
                false,
                true,
                true,
                None,
            ),
            col("id_token", ColType::Text, true, false, true, true, None),
            col("password", ColType::Text, true, false, true, true, None),
            col(
                "created_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "updated_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    TableSpec {
        name: "login_attempts",
        label: "Rate Limiter Login (login_attempts)",
        primary_key: &["attempt_key"],
        default_sort_col: "reset_at",
        default_sort_asc: false,
        search_columns: &["attempt_key"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("attempt_key", ColType::Str, false, true, true, false, None),
            col("attempts", ColType::Int, false, false, false, false, None),
            col(
                "reset_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    TableSpec {
        name: "verifications",
        label: "Verifikasi (verifications)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "identifier"],
        read_only: false,
        is_audit: false,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col(
                "identifier",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(255),
            ),
            col("value", ColType::Text, false, false, true, true, None),
            col(
                "expires_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "created_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
            col(
                "updated_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    TableSpec {
        name: "auth_audit",
        label: "Audit Auth (auth_audit)",
        primary_key: &["id"],
        default_sort_col: "created_at",
        default_sort_asc: false,
        search_columns: &["id", "actor_name", "action", "target_id", "details"],
        read_only: false,
        is_audit: true,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col(
                "actor_id",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(36),
            ),
            col(
                "actor_name",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col("action", ColType::Str, false, false, false, false, Some(64)),
            col(
                "target_id",
                ColType::Str,
                false,
                false,
                false,
                false,
                Some(100),
            ),
            col("details", ColType::Text, false, false, false, false, None),
            col(
                "created_at",
                ColType::DateTime,
                false,
                false,
                false,
                false,
                None,
            ),
        ],
    },
    TableSpec {
        name: "data_migrations",
        label: "Migrasi Data (data_migrations)",
        primary_key: &["id"],
        default_sort_col: "completed_at",
        default_sort_asc: false,
        search_columns: &["id"],
        read_only: true,
        is_audit: false,
        columns: &[
            col("id", ColType::Str, false, true, true, false, None),
            col(
                "completed_at",
                ColType::DateTime,
                false,
                false,
                true,
                false,
                None,
            ),
        ],
    },
];

pub async fn auth_yolo_list_tables(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
) -> Result<Vec<YoloTableMeta>, AppError> {
    require_yolo_actor(actor, config)?;
    let tables = list_workbench_tables(pool, AUTH_TABLES).await?;
    Ok(tables.into_iter().map(convert_table_meta).collect())
}

pub async fn auth_yolo_browse_table(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    table_name: &str,
    q: &str,
    page: i64,
    page_size: i64,
) -> Result<YoloTablePage, AppError> {
    require_yolo_actor(actor, config)?;
    let res = browse_workbench_table(pool, AUTH_TABLES, table_name, q, page, page_size).await?;
    Ok(convert_table_page(res))
}

pub async fn auth_yolo_update_table_row(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    table_name: &str,
    key_val: &Value,
    patch_val: &Value,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let outcome =
        update_workbench_row_conn(&mut tx, AUTH_TABLES, table_name, key_val, patch_val).await?;

    insert_yolo_audit(
        &mut tx,
        actor,
        "yolo.table.updated",
        table_name,
        json!({ "table": table_name, "key": key_val, "patch": patch_val }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan perubahan baris."))?;

    Ok(outcome.to_response_json())
}

pub async fn auth_yolo_delete_table_rows(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    table_name: &str,
    keys_val: &Value,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    let spec = find_table(AUTH_TABLES, table_name)?;
    let parsed = parse_workbench_delete_keys(spec, keys_val)?;

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    if spec.name == "users" {
        let ids: Vec<String> = parsed
            .keys_json()
            .iter()
            .filter_map(|k| k.get("id").and_then(Value::as_str).map(String::from))
            .collect();
        let active_admins: Vec<(String,)> = sqlx::query_as(
            "SELECT id FROM users WHERE portal_admin = true AND active = true ORDER BY id ASC FOR UPDATE",
        )
        .fetch_all(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mengunci admin aktif."))?;
        let targets: Vec<(String,)> =
            sqlx::query_as("SELECT id FROM users WHERE id = ANY($1) FOR UPDATE")
                .bind(&ids)
                .fetch_all(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal mengunci pengguna target."))?;
        let selected: HashSet<&str> = targets.iter().map(|(id,)| id.as_str()).collect();
        if selected.contains(actor.id.as_str()) {
            return Err(AppError::conflict(
                "Akun yang sedang login tidak dapat dihapus.",
            ));
        }
        if active_admins
            .iter()
            .all(|(aid,)| selected.contains(aid.as_str()))
        {
            return Err(AppError::conflict(
                "Admin sistem aktif terakhir tidak dapat dihapus.",
            ));
        }
    }

    let outcome = execute_delete_keys(&mut tx, spec, parsed).await?;

    insert_yolo_audit(
        &mut tx,
        actor,
        "yolo.table.deleted",
        spec.name,
        json!({ "table": spec.name, "deletedCount": outcome.deleted_count, "keys": outcome.keys }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan penghapusan baris."))?;

    Ok(outcome.to_response_json())
}
