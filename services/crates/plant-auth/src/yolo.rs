use std::collections::HashSet;

use chrono::{DateTime, Utc};
use plant_common::errors::AppError;
use serde_json::{Map, Value, json};
use sqlx::{PgPool, Postgres, QueryBuilder, Row};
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

fn pg_error_code(err: &sqlx::Error) -> Option<String> {
    match err {
        sqlx::Error::Database(db_err) => db_err.code().map(|c| c.into_owned()),
        _ => None,
    }
}

fn translate_workbench_error(err: sqlx::Error, is_delete: bool) -> AppError {
    match pg_error_code(&err).as_deref() {
        Some("23505") => AppError::conflict("Nilai unik sudah digunakan oleh baris lain."),
        Some("23503") if is_delete => AppError::conflict(
            "Baris masih dirujuk oleh tabel lain (foreign key). Gunakan hapus domain Smart Cascade atau hapus baris anak lebih dulu.",
        ),
        Some("23503") => AppError::bad_request("Nilai referensi foreign key tidak ditemukan."),
        Some("23514") => {
            AppError::bad_request("Nilai melanggar batasan tabel (mis. quantity harus >= 0).")
        }
        Some("22001" | "22003" | "22P02") => {
            AppError::bad_request("Format atau panjang nilai tidak valid untuk kolom target.")
        }
        _ => AppError::internal("Operasi tabel gagal."),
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
// Typed table allowlist for Auth YOLO Workbench (zero dynamic SQL identifiers)
// ---------------------------------------------------------------------------

#[derive(Clone, Copy)]
enum ColType {
    Str,
    Text,
    Int,
    Bool,
    DateTime,
}

impl ColType {
    fn as_str(self) -> &'static str {
        match self {
            ColType::Str => "string",
            ColType::Text => "text",
            ColType::Int => "number",
            ColType::Bool => "boolean",
            ColType::DateTime => "datetime",
        }
    }
}

#[derive(Clone, Copy)]
struct ColSpec {
    name: &'static str,
    col_type: ColType,
    nullable: bool,
    primary_key: bool,
    read_only: bool,
    masked: bool,
    max_length: Option<usize>,
}

const fn col(
    name: &'static str,
    col_type: ColType,
    nullable: bool,
    primary_key: bool,
    read_only: bool,
    masked: bool,
    max_length: Option<usize>,
) -> ColSpec {
    ColSpec {
        name,
        col_type,
        nullable,
        primary_key,
        read_only,
        masked,
        max_length,
    }
}

#[derive(Clone, Copy)]
struct TableSpec {
    name: &'static str,
    label: &'static str,
    primary_key: &'static [&'static str],
    default_sort_col: &'static str,
    default_sort_asc: bool,
    search_columns: &'static [&'static str],
    read_only: bool,
    is_audit: bool,
    columns: &'static [ColSpec],
}

impl TableSpec {
    fn to_meta(self, row_count: i64) -> YoloTableMeta {
        YoloTableMeta {
            name: self.name.into(),
            label: self.label.into(),
            primary_key: self.primary_key.iter().map(|s| (*s).into()).collect(),
            read_only: if self.read_only { Some(true) } else { None },
            is_audit: if self.is_audit { Some(true) } else { None },
            row_count,
            columns: self
                .columns
                .iter()
                .map(|c| YoloColumnMeta {
                    name: c.name.into(),
                    col_type: c.col_type.as_str().into(),
                    nullable: c.nullable,
                    primary_key: if c.primary_key { Some(true) } else { None },
                    read_only: if c.read_only { Some(true) } else { None },
                    masked: if c.masked { Some(true) } else { None },
                    max_length: c.max_length,
                })
                .collect(),
        }
    }
}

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

fn find_table(name: &str) -> Result<&'static TableSpec, AppError> {
    AUTH_TABLES
        .iter()
        .find(|t| t.name == name)
        .ok_or_else(|| AppError::not_found("Tabel tidak ditemukan."))
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        if matches!(ch, '\\' | '%' | '_') {
            out.push('\\');
        }
        out.push(ch);
    }
    out
}

fn mask_row(spec: &TableSpec, row: &sqlx::postgres::PgRow) -> Map<String, Value> {
    let mut map = Map::new();
    for c in spec.columns {
        let val = match c.col_type {
            ColType::Str | ColType::Text => {
                let raw: Option<String> = row.try_get(c.name).unwrap_or(None);
                if c.masked {
                    if raw.as_deref().is_some_and(|s| !s.is_empty()) {
                        Value::String("••••••••".into())
                    } else {
                        Value::Null
                    }
                } else {
                    raw.map(Value::String).unwrap_or(Value::Null)
                }
            }
            ColType::Bool => row
                .try_get::<Option<bool>, _>(c.name)
                .unwrap_or(None)
                .map(Value::Bool)
                .unwrap_or(Value::Null),
            ColType::Int => row
                .try_get::<Option<i32>, _>(c.name)
                .unwrap_or(None)
                .map(|n| Value::Number(n.into()))
                .unwrap_or(Value::Null),
            ColType::DateTime => row
                .try_get::<Option<DateTime<Utc>>, _>(c.name)
                .unwrap_or(None)
                .map(|dt| Value::String(dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)))
                .unwrap_or(Value::Null),
        };
        map.insert(c.name.into(), val);
    }
    map
}

enum BoundVal {
    Null,
    Str(String),
    Int(i32),
    Bool(bool),
    DateTime(DateTime<Utc>),
}

fn push_bound(qb: &mut QueryBuilder<'_, Postgres>, val: BoundVal) {
    match val {
        BoundVal::Null => {
            qb.push("NULL");
        }
        BoundVal::Str(s) => {
            qb.push_bind(s);
        }
        BoundVal::Int(n) => {
            qb.push_bind(n);
        }
        BoundVal::Bool(b) => {
            qb.push_bind(b);
        }
        BoundVal::DateTime(dt) => {
            qb.push_bind(dt);
        }
    }
}

fn coerce_col(c: &ColSpec, val: &Value) -> Result<BoundVal, AppError> {
    if val.is_null() {
        if !c.nullable {
            return Err(AppError::bad_request(format!(
                "Kolom {} tidak boleh NULL.",
                c.name
            )));
        }
        return Ok(BoundVal::Null);
    }
    match c.col_type {
        ColType::Bool => {
            let b = match val {
                Value::Bool(b) => *b,
                Value::Number(n) if n.as_i64() == Some(1) => true,
                Value::Number(n) if n.as_i64() == Some(0) => false,
                Value::String(s) if s == "true" || s == "1" => true,
                Value::String(s) if s == "false" || s == "0" => false,
                _ => {
                    return Err(AppError::bad_request(format!(
                        "Kolom {} harus boolean.",
                        c.name
                    )));
                }
            };
            Ok(BoundVal::Bool(b))
        }
        ColType::Int => {
            let parsed = match val {
                Value::Number(n) => n.as_i64(),
                Value::String(s) => s.trim().parse::<i64>().ok(),
                _ => None,
            };
            let n = parsed.and_then(|v| i32::try_from(v).ok()).ok_or_else(|| {
                AppError::bad_request(format!("Kolom {} harus bilangan bulat.", c.name))
            })?;
            Ok(BoundVal::Int(n))
        }
        ColType::DateTime => {
            let s = val
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    AppError::bad_request(format!(
                        "Kolom {} harus tanggal/waktu ISO yang valid.",
                        c.name
                    ))
                })?;
            let normalized = if s.len() >= 19 && s.as_bytes()[10] == b' ' {
                let mut t = s.replacen(' ', "T", 1);
                if !t.ends_with('Z') && !t.contains('+') {
                    t.push('Z');
                }
                t
            } else {
                s.to_string()
            };
            let dt = DateTime::parse_from_rfc3339(&normalized)
                .map(|d| d.with_timezone(&Utc))
                .map_err(|_| {
                    AppError::bad_request(format!("Format tanggal/waktu {} tidak valid.", c.name))
                })?;
            Ok(BoundVal::DateTime(dt))
        }
        ColType::Str | ColType::Text => {
            let s = val.as_str().ok_or_else(|| {
                AppError::bad_request(format!("Kolom {} harus berupa teks.", c.name))
            })?;
            if let Some(max) = c.max_length
                && s.chars().count() > max
            {
                return Err(AppError::bad_request(format!(
                    "Kolom {} maksimal {max} karakter.",
                    c.name
                )));
            }
            Ok(BoundVal::Str(s.to_string()))
        }
    }
}

fn validate_key(spec: &TableSpec, raw: &Value) -> Result<Vec<(&'static str, String)>, AppError> {
    let obj = raw
        .as_object()
        .ok_or_else(|| AppError::bad_request("Kunci baris tidak valid."))?;
    if obj.len() != spec.primary_key.len()
        || spec.primary_key.iter().any(|pk| !obj.contains_key(*pk))
    {
        return Err(AppError::bad_request("Primary key baris tidak lengkap."));
    }
    let mut out = Vec::with_capacity(spec.primary_key.len());
    for pk in spec.primary_key {
        let val = obj
            .get(*pk)
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| AppError::bad_request(format!("Kunci {pk} harus berupa string.")))?;
        out.push((*pk, val.to_string()));
    }
    Ok(out)
}

pub async fn auth_yolo_list_tables(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
) -> Result<Vec<YoloTableMeta>, AppError> {
    require_yolo_actor(actor, config)?;
    let mut out = Vec::with_capacity(AUTH_TABLES.len());
    for spec in AUTH_TABLES {
        let sql = format!("SELECT COUNT(*) FROM \"{}\"", spec.name);
        let (cnt,): (i64,) = sqlx::query_as(&sql)
            .fetch_one(pool)
            .await
            .map_err(|_| AppError::internal("Gagal menghitung baris tabel."))?;
        out.push(spec.to_meta(cnt));
    }
    Ok(out)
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
    let spec = find_table(table_name)?;
    let page = if page >= 1 { page } else { 1 };
    let page_size = if (1..=100).contains(&page_size) {
        page_size
    } else {
        25
    };
    let q = q.trim();
    if q.chars().count() > 200 {
        return Err(AppError::bad_request(
            "Kata kunci pencarian maksimal 200 karakter.",
        ));
    }

    let like_pat = if !q.is_empty() && !spec.search_columns.is_empty() {
        Some(format!("%{}%", escape_like(&q.to_lowercase())))
    } else {
        None
    };

    let mut count_qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("SELECT COUNT(*) FROM \"{}\"", spec.name));
    if let Some(ref pat) = like_pat {
        count_qb.push(" WHERE (");
        for (i, col_name) in spec.search_columns.iter().enumerate() {
            if i > 0 {
                count_qb.push(" OR ");
            }
            count_qb.push(format!("lower(CAST(\"{col_name}\" AS TEXT)) LIKE "));
            count_qb.push_bind(pat.clone());
        }
        count_qb.push(")");
    }
    let (total,): (i64,) = count_qb
        .build_query_as()
        .fetch_one(pool)
        .await
        .map_err(|_| AppError::internal("Gagal menghitung hasil tabel."))?;

    let select_cols = spec
        .columns
        .iter()
        .map(|c| format!("\"{}\"", c.name))
        .collect::<Vec<_>>()
        .join(", ");
    let sort_dir = if spec.default_sort_asc { "ASC" } else { "DESC" };
    let pk_tie: Vec<String> = spec
        .primary_key
        .iter()
        .filter(|pk| **pk != spec.default_sort_col)
        .map(|pk| format!("\"{pk}\" {sort_dir}"))
        .collect();
    let order_sql = if pk_tie.is_empty() {
        format!("\"{}\" {sort_dir}", spec.default_sort_col)
    } else {
        format!(
            "\"{}\" {sort_dir}, {}",
            spec.default_sort_col,
            pk_tie.join(", ")
        )
    };

    let mut rows_qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("SELECT {select_cols} FROM \"{}\"", spec.name));
    if let Some(ref pat) = like_pat {
        rows_qb.push(" WHERE (");
        for (i, col_name) in spec.search_columns.iter().enumerate() {
            if i > 0 {
                rows_qb.push(" OR ");
            }
            rows_qb.push(format!("lower(CAST(\"{col_name}\" AS TEXT)) LIKE "));
            rows_qb.push_bind(pat.clone());
        }
        rows_qb.push(")");
    }
    rows_qb.push(format!(" ORDER BY {order_sql} LIMIT "));
    rows_qb.push_bind(page_size);
    rows_qb.push(" OFFSET ");
    rows_qb.push_bind((page - 1) * page_size);

    let pg_rows = rows_qb
        .build()
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::internal("Gagal membaca baris tabel."))?;

    let rows = pg_rows.iter().map(|r| mask_row(spec, r)).collect();

    Ok(YoloTablePage {
        table: spec.to_meta(total),
        rows,
        total,
        page,
        page_size,
    })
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
    let spec = find_table(table_name)?;
    if spec.read_only {
        return Err(AppError::forbidden(
            format!("Tabel {} bersifat read-only.", spec.name),
            "FORBIDDEN",
        ));
    }
    let key = validate_key(spec, key_val)?;
    let patch = patch_val
        .as_object()
        .filter(|m| !m.is_empty())
        .ok_or_else(|| AppError::bad_request("Minimal satu kolom harus diubah."))?;

    let mut coerced_sets: Vec<(&'static str, BoundVal)> = Vec::with_capacity(patch.len());
    for (col_name, raw_v) in patch {
        let c = spec
            .columns
            .iter()
            .find(|c| c.name == col_name.as_str())
            .ok_or_else(|| {
                AppError::bad_request(format!(
                    "Kolom {col_name} tidak terdaftar pada tabel {}.",
                    spec.name
                ))
            })?;
        if c.primary_key || c.read_only || c.masked {
            return Err(AppError::bad_request(format!(
                "Kolom {col_name} tidak dapat diedit."
            )));
        }
        coerced_sets.push((c.name, coerce_col(c, raw_v)?));
    }

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let mut qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("UPDATE \"{}\" SET ", spec.name));
    for (i, (col_name, val)) in coerced_sets.into_iter().enumerate() {
        if i > 0 {
            qb.push(", ");
        }
        qb.push(format!("\"{col_name}\" = "));
        push_bound(&mut qb, val);
    }
    qb.push(" WHERE ");
    for (i, (pk, val)) in key.iter().enumerate() {
        if i > 0 {
            qb.push(" AND ");
        }
        qb.push(format!("\"{pk}\" = "));
        qb.push_bind(val.clone());
    }

    qb.build()
        .execute(&mut *tx)
        .await
        .map_err(|e| translate_workbench_error(e, false))?;

    let select_cols = spec
        .columns
        .iter()
        .map(|c| format!("\"{}\"", c.name))
        .collect::<Vec<_>>()
        .join(", ");
    let mut sel_qb: QueryBuilder<Postgres> = QueryBuilder::new(format!(
        "SELECT {select_cols} FROM \"{}\" WHERE ",
        spec.name
    ));
    for (i, (pk, val)) in key.iter().enumerate() {
        if i > 0 {
            sel_qb.push(" AND ");
        }
        sel_qb.push(format!("\"{pk}\" = "));
        sel_qb.push_bind(val.clone());
    }

    let row = sel_qb
        .build()
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| translate_workbench_error(e, false))?
        .ok_or_else(|| AppError::not_found("Baris tidak ditemukan."))?;

    insert_yolo_audit(
        &mut tx,
        actor,
        "yolo.table.updated",
        spec.name,
        json!({ "table": spec.name, "key": key_val, "patch": patch_val }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan perubahan baris."))?;

    Ok(json!({ "updated": true, "row": Value::Object(mask_row(spec, &row)) }))
}

pub async fn auth_yolo_delete_table_rows(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    table_name: &str,
    keys_val: &Value,
) -> Result<Value, AppError> {
    require_yolo_actor(actor, config)?;
    let spec = find_table(table_name)?;
    if spec.read_only {
        return Err(AppError::forbidden(
            format!("Tabel {} bersifat read-only.", spec.name),
            "FORBIDDEN",
        ));
    }
    let arr = keys_val
        .as_array()
        .filter(|a| !a.is_empty() && a.len() <= 100)
        .ok_or_else(|| AppError::bad_request("Pilih 1 sampai 100 baris untuk dihapus."))?;

    let mut coerced_keys = Vec::with_capacity(arr.len());
    let mut keys_json = Vec::with_capacity(arr.len());
    for k in arr {
        let key = validate_key(spec, k)?;
        let mut obj = Map::new();
        for (pk, val) in &key {
            obj.insert((*pk).into(), Value::String(val.clone()));
        }
        keys_json.push(Value::Object(obj));
        coerced_keys.push(key);
    }

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    if spec.name == "users" {
        let ids: Vec<String> = coerced_keys.iter().map(|k| k[0].1.clone()).collect();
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

    let mut del_qb: QueryBuilder<Postgres> =
        QueryBuilder::new(format!("DELETE FROM \"{}\" WHERE ", spec.name));
    for (i, key) in coerced_keys.iter().enumerate() {
        if i > 0 {
            del_qb.push(" OR ");
        }
        del_qb.push("(");
        for (j, (pk, val)) in key.iter().enumerate() {
            if j > 0 {
                del_qb.push(" AND ");
            }
            del_qb.push(format!("\"{pk}\" = "));
            del_qb.push_bind(val.clone());
        }
        del_qb.push(")");
    }

    let deleted_count = del_qb
        .build()
        .execute(&mut *tx)
        .await
        .map_err(|e| translate_workbench_error(e, true))?
        .rows_affected();

    insert_yolo_audit(
        &mut tx,
        actor,
        "yolo.table.deleted",
        spec.name,
        json!({ "table": spec.name, "deletedCount": deleted_count, "keys": keys_json }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan penghapusan baris."))?;

    Ok(json!({ "deletedCount": deleted_count, "keys": keys_json }))
}
