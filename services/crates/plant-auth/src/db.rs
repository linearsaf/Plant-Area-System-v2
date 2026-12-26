use std::collections::{HashMap, HashSet};
use std::net::IpAddr;
use std::sync::Arc;

use chrono::{DateTime, Duration, Utc};
use plant_common::errors::AppError;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Postgres, QueryBuilder};
use tokio::sync::Semaphore;
use uuid::Uuid;

use crate::config::AuthConfig;
use crate::models::{
    ApplicationRecord, AuthAuditPage, AuthAuditRow, AuthUserSummary, BAG_ROLES, CAS_ROLES,
    CONSUMABLES_ROLES, CasGrantAreas, DRAWINGS_ROLES, DirectoryEntry, EQUIPMENT_CODES, Grant,
    Identity, RELEASED_APP_IDS, can_manage_application_status, can_manage_yolo_target,
    decode_grant, is_valid_email, is_yolo_admin_flags, valid_cas_grant_areas,
};
use crate::password::{VerifyOutcome, hash_password, verify_password};
use crate::session::{
    SESSION_TTL_SECS, extract_session_cookie, generate_session_token, hash_session_token,
};

fn format_iso(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}

fn normalize_login_ip(value: Option<&str>) -> Option<String> {
    value?
        .trim()
        .parse::<IpAddr>()
        .ok()
        .map(|ip| ip.to_canonical().to_string())
}

#[cfg(test)]
#[test]
fn normalizes_single_client_addresses() {
    assert_eq!(
        normalize_login_ip(Some("::ffff:192.0.2.15")).as_deref(),
        Some("192.0.2.15")
    );
    assert_eq!(
        normalize_login_ip(Some("2001:0db8:0:0::1")).as_deref(),
        Some("2001:db8::1")
    );
    assert_eq!(normalize_login_ip(Some("192.0.2.15, 192.0.2.16")), None);
    assert_eq!(normalize_login_ip(Some("192.0.2.15:443")), None);
}

fn pg_error_code(err: &sqlx::Error) -> Option<String> {
    match err {
        sqlx::Error::Database(db_err) => db_err.code().map(|c| c.into_owned()),
        _ => None,
    }
}

fn string_field(
    value: Option<&Value>,
    label: &str,
    min: usize,
    max: usize,
) -> Result<String, AppError> {
    let s = value
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request(format!("{label} harus {min}–{max} karakter.")))?;
    let trimmed = s.trim();
    let len = trimmed.chars().count();
    if len < min || len > max {
        return Err(AppError::bad_request(format!(
            "{label} harus {min}–{max} karakter."
        )));
    }
    Ok(trimmed.to_string())
}

fn password_field(value: Option<&Value>) -> Result<String, AppError> {
    let s = value
        .and_then(Value::as_str)
        .ok_or_else(|| AppError::bad_request("Password harus 12–128 karakter."))?;
    let len = s.chars().count();
    if !(12..=128).contains(&len) {
        return Err(AppError::bad_request("Password harus 12–128 karakter."));
    }
    Ok(s.to_string())
}

pub fn require_admin(actor: &Identity) -> Result<(), AppError> {
    if !actor.portal_admin || actor.must_change_password {
        return Err(AppError::forbidden(
            "Akses admin sistem diperlukan.",
            "FORBIDDEN",
        ));
    }
    Ok(())
}

fn assert_can_manage_yolo_target(
    actor: &Identity,
    target_email: &str,
    config: &AuthConfig,
) -> Result<(), AppError> {
    if !can_manage_yolo_target(actor, target_email, &config.yolo_admin_emails) {
        return Err(AppError::forbidden(
            "Akun ini dilindungi dan hanya dapat dikelola oleh pengelola sistem YOLO.",
            "YOLO_PROTECTED_ACCOUNT",
        ));
    }
    Ok(())
}

async fn insert_audit(
    tx: &mut sqlx::Transaction<'_, Postgres>,
    actor_id: &str,
    actor_name: &str,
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
    .bind(actor_id)
    .bind(actor_name)
    .bind(action)
    .bind(target_id)
    .bind(details.to_string())
    .bind(now)
    .execute(&mut **tx)
    .await
    .map_err(|_| AppError::internal("Gagal mencatat audit autentikasi."))?;
    Ok(())
}

/// 0 ms TTL session lookup directly against PostgreSQL `sessions` + `users` + `app_grants`.
pub async fn identity_for_cookie(
    pool: &PgPool,
    config: &AuthConfig,
    cookie_header: &str,
    allow_password_change: bool,
) -> Result<Identity, AppError> {
    let raw_token = extract_session_cookie(cookie_header)
        .ok_or_else(|| AppError::unauthenticated("Silakan masuk.", "UNAUTHENTICATED"))?;
    let token_hash = hash_session_token(raw_token);

    #[derive(sqlx::FromRow)]
    struct SessionUserRow {
        expires_at: DateTime<Utc>,
        id: String,
        name: String,
        email: String,
        position: String,
        active: bool,
        portal_admin: bool,
        must_change_password: bool,
    }

    let row: Option<SessionUserRow> = sqlx::query_as(
        "SELECT s.expires_at, u.id, u.name, u.email, u.position, u.active, \
                u.portal_admin, u.must_change_password \
         FROM sessions s \
         INNER JOIN users u ON u.id = s.user_id \
         WHERE s.token = $1 AND s.expires_at > now() \
         LIMIT 1",
    )
    .bind(&token_hash)
    .fetch_optional(pool)
    .await
    .map_err(|_| {
        AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
    })?;

    let Some(u) = row else {
        return Err(AppError::unauthenticated(
            "Silakan masuk.",
            "UNAUTHENTICATED",
        ));
    };
    if !u.active {
        return Err(AppError::unauthenticated(
            "Akun tidak aktif.",
            "UNAUTHENTICATED",
        ));
    }
    if u.must_change_password && !allow_password_change {
        return Err(AppError::forbidden(
            "Ganti password sementara terlebih dahulu.",
            "PASSWORD_CHANGE_REQUIRED",
        ));
    }

    let grant_rows: Vec<(String, String, String, Option<String>)> = sqlx::query_as(
        "SELECT g.app_id, g.role, g.equipment, g.scope \
         FROM app_grants g \
         INNER JOIN applications a ON a.id = g.app_id \
         WHERE g.user_id = $1 AND a.status = 'active'",
    )
    .bind(&u.id)
    .fetch_all(pool)
    .await
    .map_err(|_| {
        AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
    })?;

    let decoded_grants: Vec<Grant> = grant_rows
        .iter()
        .filter_map(|(app_id, role, eq, scope)| decode_grant(app_id, role, eq, scope.as_deref()))
        .collect();

    let yolo_admin = is_yolo_admin_flags(
        &u.email,
        u.portal_admin,
        u.must_change_password,
        &config.yolo_admin_emails,
    );

    let (effective_grants, yolo_bypassed_apps) = if yolo_admin {
        let app_rows: Vec<(String, String)> = sqlx::query_as("SELECT id, status FROM applications")
            .fetch_all(pool)
            .await
            .map_err(|_| {
                AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
            })?;
        let active_set: HashSet<&str> = app_rows
            .iter()
            .filter(|(_, s)| s == "active")
            .map(|(id, _)| id.as_str())
            .collect();
        let granted_set: HashSet<&str> = decoded_grants
            .iter()
            .map(|g| match g {
                Grant::BagFilter { .. } => "bag-filter",
                Grant::Consumables { .. } => "consumables",
                Grant::Drawings { .. } => "drawings",
                Grant::CompressedAir { .. } => "compressed-air",
            })
            .collect();
        let bypassed: Vec<String> = RELEASED_APP_IDS
            .iter()
            .filter(|app_id| !active_set.contains(**app_id) || !granted_set.contains(**app_id))
            .map(|s| (*s).to_string())
            .collect();
        let full_grants = vec![
            Grant::BagFilter {
                role: "admin".to_string(),
                equipment: EQUIPMENT_CODES.iter().map(|s| (*s).to_string()).collect(),
            },
            Grant::Consumables {
                role: "admin".to_string(),
            },
            Grant::Drawings {
                role: "admin".to_string(),
            },
            Grant::CompressedAir {
                role: "admin".to_string(),
                areas: CasGrantAreas::All("all".to_string()),
            },
        ];
        (
            full_grants,
            if bypassed.is_empty() {
                None
            } else {
                Some(bypassed)
            },
        )
    } else {
        (decoded_grants, None)
    };

    Ok(Identity {
        id: u.id,
        session_expires_at: Some(format_iso(u.expires_at)),
        name: u.name,
        email: u.email,
        position: u.position,
        portal_admin: u.portal_admin,
        must_change_password: u.must_change_password,
        grants: effective_grants,
        yolo_admin: if yolo_admin { Some(true) } else { None },
        yolo_bypassed_apps,
    })
}

/// Two-phase login that never holds a PostgreSQL connection during CPU-bound password hashing:
/// 1. Fast read of `login_attempts` + `users` + `accounts.password` (no locks held).
/// 2. `spawn_blocking` password verify (`scrypt` NFKC/UTF-8 salt or `argon2id`) + optional
///    Argon2id upgrade hash, bounded by `hash_slots` with zero DB connections held.
/// 3. Short atomic commit transaction (`login_attempts` + `users` + `accounts` `FOR UPDATE`)
///    that re-verifies the rate limit, `active`, and that `accounts.password` has not changed
///    concurrently before inserting the session, clearing attempts, and writing `auth_audit`.
pub async fn login(
    pool: &PgPool,
    hash_slots: &Arc<Semaphore>,
    email_raw: &str,
    password_raw: &str,
    real_ip: Option<&str>,
    user_agent: Option<&str>,
) -> Result<String, AppError> {
    let email = email_raw.trim().to_ascii_lowercase();
    if email.is_empty() || email.chars().count() > 254 || password_raw.chars().count() > 128 {
        return Err(AppError::bad_request("Email atau password tidak valid."));
    }
    let real_ip = normalize_login_ip(real_ip);
    let ip_key = real_ip.as_deref().unwrap_or("unknown");
    let attempt_key = hex::encode(Sha256::digest(format!("{email}\0{ip_key}").as_bytes()));
    let pre_now = Utc::now();

    let pre_attempt: Option<(i32, DateTime<Utc>)> =
        sqlx::query_as("SELECT attempts, reset_at FROM login_attempts WHERE attempt_key = $1")
            .bind(&attempt_key)
            .fetch_optional(pool)
            .await
            .map_err(|_| {
                AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
            })?;
    if let Some((attempts, existing_reset_at)) = pre_attempt
        && existing_reset_at > pre_now
        && attempts >= 10
    {
        let retry_secs = (existing_reset_at - pre_now).num_seconds().max(1) as u64;
        return Err(AppError::too_many_requests(
            "Terlalu banyak percobaan. Coba lagi dalam 15 menit.",
            retry_secs,
        ));
    }

    #[derive(sqlx::FromRow)]
    struct LoginCandidate {
        active: bool,
        password: Option<String>,
    }
    let candidate: Option<LoginCandidate> = sqlx::query_as(
        "SELECT u.active, a.password \
         FROM users u \
         LEFT JOIN accounts a ON a.user_id = u.id AND a.provider_id = 'credential' \
         WHERE u.email = $1 \
         LIMIT 1",
    )
    .bind(&email)
    .fetch_optional(pool)
    .await
    .map_err(|_| {
        AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
    })?;

    let mut checked_hash = match candidate {
        Some(LoginCandidate {
            active: true,
            password: Some(stored_hash),
        }) => Some(stored_hash),
        _ => None,
    };
    let mut verify_outcome =
        verify_password(hash_slots, password_raw.to_string(), checked_hash.clone()).await?;
    let mut upgraded_hash = if verify_outcome == VerifyOutcome::ValidNeedsUpgrade {
        Some(hash_password(hash_slots, password_raw.to_string()).await?)
    } else {
        None
    };

    // Allow at most one re-verify if a simultaneous login just upgraded the same legacy scrypt hash.
    for attempt in 0..2 {
        let now = Utc::now();
        let reset_at = now + Duration::seconds(900);
        let mut tx = pool.begin().await.map_err(|_| {
            AppError::unavailable("Layanan autentikasi tidak tersedia.", "AUTH_UNAVAILABLE")
        })?;

        let existing_attempt: Option<(i32, DateTime<Utc>)> = sqlx::query_as(
            "SELECT attempts, reset_at FROM login_attempts WHERE attempt_key = $1 FOR UPDATE",
        )
        .bind(&attempt_key)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal membaca status percobaan login."))?;
        let (attempts, existing_reset_at) = match existing_attempt {
            Some(row) => row,
            None => sqlx::query_as(
                "INSERT INTO login_attempts (attempt_key, attempts, reset_at) VALUES ($1, 0, $2)
                 ON CONFLICT (attempt_key) DO UPDATE SET attempts = login_attempts.attempts
                 RETURNING attempts, reset_at",
            )
            .bind(&attempt_key)
            .bind(reset_at)
            .fetch_one(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal memproses percobaan login."))?,
        };

        let failures = if existing_reset_at > now { attempts } else { 0 };
        if failures >= 10 {
            let retry_secs = (existing_reset_at - now).num_seconds().max(1) as u64;
            return Err(AppError::too_many_requests(
                "Terlalu banyak percobaan. Coba lagi dalam 15 menit.",
                retry_secs,
            ));
        }

        #[derive(sqlx::FromRow)]
        struct TargetRow {
            id: String,
            name: String,
            active: bool,
        }
        let target: Option<TargetRow> = if verify_outcome != VerifyOutcome::Invalid {
            sqlx::query_as("SELECT id, name, active FROM users WHERE email = $1 FOR UPDATE")
                .bind(&email)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal membaca akun pengguna."))?
        } else {
            None
        };

        let cred: Option<(String, Option<String>)> = if let Some(ref t) = target {
            sqlx::query_as(
                "SELECT id, password FROM accounts WHERE user_id = $1 AND provider_id = 'credential' FOR UPDATE",
            )
            .bind(&t.id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membaca kredensial akun."))?
        } else {
            None
        };

        // If a concurrent login upgraded the legacy scrypt hash to Argon2id while we were hashing,
        // release the transaction first and re-verify once against the new hash outside the DB.
        if attempt == 0
            && verify_outcome == VerifyOutcome::ValidNeedsUpgrade
            && let (Some(t), Some((_, Some(current_hash)))) = (&target, &cred)
            && t.active
            && checked_hash.as_deref() != Some(current_hash.as_str())
            && current_hash.starts_with("$argon2")
        {
            let next_hash = current_hash.clone();
            drop(tx);
            verify_outcome = verify_password(
                hash_slots,
                password_raw.to_string(),
                Some(next_hash.clone()),
            )
            .await?;
            checked_hash = Some(next_hash);
            upgraded_hash = None;
            continue;
        }

        let still_valid = match (&target, &cred) {
            (Some(t), Some((_, Some(current_hash)))) if t.active => {
                verify_outcome != VerifyOutcome::Invalid
                    && checked_hash.as_deref() == Some(current_hash.as_str())
            }
            _ => false,
        };

        if !still_valid {
            let next_reset = if existing_reset_at > now {
                existing_reset_at
            } else {
                reset_at
            };
            sqlx::query(
                "UPDATE login_attempts SET attempts = $1, reset_at = $2 WHERE attempt_key = $3",
            )
            .bind(failures + 1)
            .bind(next_reset)
            .bind(&attempt_key)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal memperbarui hitungan login."))?;
            tx.commit()
                .await
                .map_err(|_| AppError::internal("Gagal menyimpan hitungan login."))?;
            return Err(AppError::unauthenticated(
                "Email/password tidak sesuai atau akun tidak aktif.",
                "INVALID_CREDENTIALS",
            ));
        }

        let target = target.expect("verified active user");
        if let (Some(new_hash), Some((account_id, _))) = (&upgraded_hash, cred) {
            sqlx::query("UPDATE accounts SET password = $1, updated_at = $2 WHERE id = $3")
                .bind(new_hash)
                .bind(now)
                .bind(&account_id)
                .execute(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal memperbarui format hash password."))?;
        }

        let raw_token = generate_session_token();
        let token_hash = hash_session_token(&raw_token);
        let expires_at = now + Duration::seconds(SESSION_TTL_SECS);
        let ua_trimmed = user_agent.map(|s| s.chars().take(512).collect::<String>());

        sqlx::query(
            "INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at, ip_address, user_agent) \
             VALUES ($1, $2, $3, $4, $5, $5, $6, $7)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(&token_hash)
        .bind(&target.id)
        .bind(expires_at)
        .bind(now)
        .bind(real_ip.as_deref())
        .bind(ua_trimmed)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal membuat sesi login."))?;

        sqlx::query("DELETE FROM login_attempts WHERE attempt_key = $1")
            .bind(&attempt_key)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal menghapus catatan percobaan login."))?;

        insert_audit(
            &mut tx,
            &target.id,
            &target.name,
            "session.login",
            &target.id,
            json!({}),
            now,
        )
        .await?;

        tx.commit()
            .await
            .map_err(|_| AppError::internal("Gagal menyelesaikan login."))?;

        return Ok(raw_token);
    }

    Err(AppError::unauthenticated(
        "Email/password tidak sesuai atau akun tidak aktif.",
        "INVALID_CREDENTIALS",
    ))
}

pub async fn logout(pool: &PgPool, cookie_header: &str) -> Result<(), AppError> {
    if let Some(raw_token) = extract_session_cookie(cookie_header) {
        let token_hash = hash_session_token(raw_token);
        sqlx::query("DELETE FROM sessions WHERE token = $1")
            .bind(&token_hash)
            .execute(pool)
            .await
            .map_err(|_| AppError::internal("Gagal menghapus sesi."))?;
    }
    Ok(())
}

/// Deletes at most one batch of expired sessions and login windows per invocation.
pub async fn cleanup_expired_auth_rows(
    pool: &PgPool,
    now: DateTime<Utc>,
    limit: i64,
) -> Result<(i64, i64), sqlx::Error> {
    sqlx::query_as(
        "WITH expired_sessions AS (
             SELECT id FROM sessions WHERE expires_at <= $1
             ORDER BY expires_at, id LIMIT $2 FOR UPDATE SKIP LOCKED
         ), removed_sessions AS (
             DELETE FROM sessions USING expired_sessions
             WHERE sessions.id = expired_sessions.id RETURNING 1
         ), expired_attempts AS (
             SELECT attempt_key FROM login_attempts WHERE reset_at <= $1
             ORDER BY reset_at, attempt_key LIMIT $2 FOR UPDATE SKIP LOCKED
         ), removed_attempts AS (
             DELETE FROM login_attempts USING expired_attempts
             WHERE login_attempts.attempt_key = expired_attempts.attempt_key RETURNING 1
         )
         SELECT (SELECT COUNT(*) FROM removed_sessions), (SELECT COUNT(*) FROM removed_attempts)",
    )
    .bind(now)
    .bind(limit.clamp(1, 500))
    .fetch_one(pool)
    .await
}

pub async fn list_applications(
    pool: &PgPool,
    actor: &Identity,
) -> Result<Vec<ApplicationRecord>, AppError> {
    require_admin(actor)?;
    let rows: Vec<(String, String, String, Option<String>)> =
        sqlx::query_as("SELECT id, name, status, path FROM applications ORDER BY name ASC")
            .fetch_all(pool)
            .await
            .map_err(|_| AppError::internal("Gagal membaca daftar aplikasi."))?;
    Ok(rows
        .into_iter()
        .map(|(id, name, status, path)| ApplicationRecord {
            id,
            name,
            status,
            path,
        })
        .collect())
}

pub async fn set_application_status(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    status: Option<&Value>,
) -> Result<(), AppError> {
    require_admin(actor)?;
    if !can_manage_application_status(
        actor,
        &config.yolo_admin_emails,
        config.allow_portal_admin_app_status,
    ) {
        return Err(AppError::forbidden(
            "Hanya pengelola sistem yang ditentukan yang dapat mengubah status aplikasi.",
            "FORBIDDEN",
        ));
    }
    let status = status.and_then(Value::as_str).unwrap_or("");
    if !RELEASED_APP_IDS.contains(&id) || !matches!(status, "active" | "disabled") {
        return Err(AppError::bad_request(
            "Hanya aplikasi yang telah dirilis dapat diaktifkan atau dinonaktifkan.",
        ));
    }
    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;
    sqlx::query("UPDATE applications SET status = $1 WHERE id = $2")
        .bind(status)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui status aplikasi."))?;
    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "application.status_updated",
        id,
        json!({ "status": status }),
        now,
    )
    .await?;
    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan status aplikasi."))?;
    Ok(())
}

pub async fn list_users(pool: &PgPool, actor: &Identity) -> Result<Vec<AuthUserSummary>, AppError> {
    require_admin(actor)?;
    #[derive(sqlx::FromRow)]
    struct UserRow {
        id: String,
        name: String,
        email: String,
        position: String,
        active: bool,
        portal_admin: bool,
        must_change_password: bool,
    }
    let users: Vec<UserRow> = sqlx::query_as(
        "SELECT id, name, email, position, active, portal_admin, must_change_password \
         FROM users ORDER BY name ASC",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| AppError::internal("Gagal membaca daftar pengguna."))?;

    let all_grants: Vec<(String, String, String, String, Option<String>)> =
        sqlx::query_as("SELECT user_id, app_id, role, equipment, scope FROM app_grants")
            .fetch_all(pool)
            .await
            .map_err(|_| AppError::internal("Gagal membaca daftar grant."))?;

    let mut grants_by_user: HashMap<String, Vec<Grant>> = HashMap::new();
    for (user_id, app_id, role, equipment, scope) in all_grants {
        if let Some(decoded) = decode_grant(&app_id, &role, &equipment, scope.as_deref()) {
            grants_by_user.entry(user_id).or_default().push(decoded);
        }
    }

    Ok(users
        .into_iter()
        .map(|u| {
            let grants = grants_by_user.remove(&u.id).unwrap_or_default();
            AuthUserSummary {
                id: u.id,
                name: u.name,
                email: u.email,
                position: u.position,
                active: u.active,
                portal_admin: u.portal_admin,
                must_change_password: u.must_change_password,
                grants,
            }
        })
        .collect())
}

pub async fn create_user(
    pool: &PgPool,
    hash_slots: &Arc<Semaphore>,
    config: &AuthConfig,
    actor: &Identity,
    input: &serde_json::Map<String, Value>,
) -> Result<String, AppError> {
    require_admin(actor)?;
    let email = string_field(input.get("email"), "Email", 3, 254)?.to_ascii_lowercase();
    if !is_valid_email(&email) {
        return Err(AppError::bad_request("Email tidak valid."));
    }
    assert_can_manage_yolo_target(actor, &email, config)?;
    let name = string_field(input.get("name"), "Nama", 2, 100)?;
    let password = password_field(input.get("password"))?;
    let empty_pos = Value::String(String::new());
    let position = string_field(
        Some(input.get("position").unwrap_or(&empty_pos)),
        "Jabatan",
        0,
        100,
    )?;

    let hash = hash_password(hash_slots, password).await?;
    let id = Uuid::new_v4().to_string();
    let now = Utc::now();

    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let res = sqlx::query(
        "INSERT INTO users (id, email, name, position, email_verified, active, portal_admin, \
         must_change_password, created_at, updated_at) \
         VALUES ($1, $2, $3, $4, true, true, false, true, $5, $5)",
    )
    .bind(&id)
    .bind(&email)
    .bind(&name)
    .bind(&position)
    .bind(now)
    .execute(&mut *tx)
    .await;

    if let Err(err) = res {
        if pg_error_code(&err).as_deref() == Some("23505") {
            return Err(AppError::conflict("Email sudah terdaftar."));
        }
        return Err(AppError::internal("Gagal membuat pengguna."));
    }

    sqlx::query(
        "INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at) \
         VALUES ($1, $2, 'credential', $2, $3, $4, $4)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&id)
    .bind(&hash)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal membuat kredensial pengguna."))?;

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "user.created",
        &id,
        json!({ "email": email }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan pengguna baru."))?;

    Ok(id)
}

pub async fn update_user_access(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    input: &serde_json::Map<String, Value>,
) -> Result<(), AppError> {
    require_admin(actor)?;
    let Some(active) = input.get("active").and_then(Value::as_bool) else {
        return Err(AppError::bad_request("Status akun tidak valid."));
    };
    let Some(portal_admin) = input.get("portalAdmin").and_then(Value::as_bool) else {
        return Err(AppError::bad_request("Status akun tidak valid."));
    };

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
    .map_err(|_| AppError::internal("Gagal memeriksa admin sistem."))?;

    let target: Option<(String, bool, bool)> =
        sqlx::query_as("SELECT email, active, portal_admin FROM users WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membaca pengguna target."))?;

    let Some((target_email, target_active, target_portal_admin)) = target else {
        return Err(AppError::not_found("Pengguna tidak ditemukan."));
    };
    assert_can_manage_yolo_target(actor, &target_email, config)?;

    if target_portal_admin && target_active && (!active || !portal_admin) && admins.len() <= 1 {
        return Err(AppError::conflict(
            "Admin sistem aktif terakhir tidak dapat dinonaktifkan.",
        ));
    }

    sqlx::query("UPDATE users SET active = $1, portal_admin = $2, updated_at = $3 WHERE id = $4")
        .bind(active)
        .bind(portal_admin)
        .bind(now)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui akses pengguna."))?;

    if !active || target_portal_admin != portal_admin {
        sqlx::query("DELETE FROM sessions WHERE user_id = $1")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal mencabut sesi pengguna."))?;
    }

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "user.access_updated",
        id,
        json!({ "active": active, "portalAdmin": portal_admin }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan perubahan akses."))?;
    Ok(())
}

pub async fn set_bag_grant(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    input: &Value,
) -> Result<(), AppError> {
    require_admin(actor)?;
    let parsed: Option<(String, Vec<String>)> = if input.is_null() {
        None
    } else {
        let obj = input
            .as_object()
            .ok_or_else(|| AppError::bad_request("Grant tidak valid."))?;
        let app_ok = obj.get("appId").and_then(Value::as_str) == Some("bag-filter");
        let role = obj.get("role").and_then(Value::as_str).unwrap_or("");
        let eq_arr = obj.get("equipment").and_then(Value::as_array);
        let mut eq: Vec<String> = Vec::new();
        let mut seen = HashSet::new();
        let eq_ok = eq_arr.is_some_and(|arr| {
            !arr.is_empty()
                && arr.iter().all(|v| {
                    v.as_str().is_some_and(|code| {
                        let valid =
                            EQUIPMENT_CODES.contains(&code) && seen.insert(code.to_string());
                        if valid {
                            eq.push(code.to_string());
                        }
                        valid
                    })
                })
        });
        if !app_ok || !BAG_ROLES.contains(&role) || !eq_ok {
            return Err(AppError::bad_request(
                "Role atau cakupan equipment tidak valid.",
            ));
        }
        eq.sort();
        Some((role.to_string(), eq))
    };

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let target_email: Option<(String,)> =
        sqlx::query_as("SELECT email FROM users WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membaca pengguna."))?;
    let Some((target_email,)) = target_email else {
        return Err(AppError::not_found("Pengguna tidak ditemukan."));
    };
    assert_can_manage_yolo_target(actor, &target_email, config)?;

    sqlx::query("DELETE FROM app_grants WHERE user_id = $1 AND app_id = 'bag-filter'")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menghapus grant lama."))?;

    let audit_grant = if let Some((role, eq)) = parsed {
        let eq_json = serde_json::to_string(&eq).unwrap_or_else(|_| "[]".to_string());
        sqlx::query(
            "INSERT INTO app_grants (user_id, app_id, role, equipment, scope) \
             VALUES ($1, 'bag-filter', $2, $3, NULL)",
        )
        .bind(id)
        .bind(&role)
        .bind(&eq_json)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan grant."))?;
        json!({ "appId": "bag-filter", "role": role, "equipment": eq })
    } else {
        Value::Null
    };

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "grant.updated",
        id,
        json!({ "appId": "bag-filter", "grant": audit_grant }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan grant."))?;
    Ok(())
}

pub async fn set_app_grant(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    app_id: &str,
    input: &Value,
) -> Result<(), AppError> {
    require_admin(actor)?;
    if app_id == "bag-filter" {
        return set_bag_grant(pool, config, actor, id, input).await;
    }
    if app_id == "compressed-air" {
        let parsed: Option<(String, CasGrantAreas)> = if input.is_null() {
            None
        } else {
            let obj = input
                .as_object()
                .ok_or_else(|| AppError::bad_request("Grant tidak valid."))?;
            let app_ok = obj.get("appId").and_then(Value::as_str) == Some("compressed-air");
            let role = obj.get("role").and_then(Value::as_str).unwrap_or("");
            let areas: Option<CasGrantAreas> = obj
                .get("areas")
                .and_then(|v| serde_json::from_value(v.clone()).ok());
            let extra_keys = obj
                .keys()
                .any(|k| !matches!(k.as_str(), "appId" | "role" | "areas"));
            let Some(areas) = areas else {
                return Err(AppError::bad_request(
                    "Grant Compressed Air Supply harus berisi satu role dan minimal satu area.",
                ));
            };
            if !app_ok || !CAS_ROLES.contains(&role) || !valid_cas_grant_areas(&areas) || extra_keys
            {
                return Err(AppError::bad_request(
                    "Grant Compressed Air Supply harus berisi satu role dan minimal satu area.",
                ));
            }
            Some((role.to_string(), areas))
        };

        let now = Utc::now();
        let mut tx = pool
            .begin()
            .await
            .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;
        let target_email: Option<(String,)> =
            sqlx::query_as("SELECT email FROM users WHERE id = $1 FOR UPDATE")
                .bind(id)
                .fetch_optional(&mut *tx)
                .await
                .map_err(|_| AppError::internal("Gagal membaca pengguna."))?;
        let Some((target_email,)) = target_email else {
            return Err(AppError::not_found("Pengguna tidak ditemukan."));
        };
        assert_can_manage_yolo_target(actor, &target_email, config)?;

        sqlx::query("DELETE FROM app_grants WHERE user_id = $1 AND app_id = 'compressed-air'")
            .bind(id)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal menghapus grant lama."))?;

        let audit_grant = if let Some((role, areas)) = parsed {
            let scope_json = serde_json::to_string(&areas).unwrap_or_else(|_| "\"all\"".into());
            sqlx::query(
                "INSERT INTO app_grants (user_id, app_id, role, equipment, scope) \
                 VALUES ($1, 'compressed-air', $2, '[]', $3)",
            )
            .bind(id)
            .bind(&role)
            .bind(&scope_json)
            .execute(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal menyimpan grant."))?;
            json!({ "role": role, "areas": areas })
        } else {
            Value::Null
        };

        insert_audit(
            &mut tx,
            &actor.id,
            &actor.name,
            "grant.updated",
            id,
            json!({ "appId": "compressed-air", "grant": audit_grant }),
            now,
        )
        .await?;
        tx.commit()
            .await
            .map_err(|_| AppError::internal("Gagal menyimpan grant."))?;
        return Ok(());
    }

    let (roles, err_msg): (&[&str], &str) = match app_id {
        "consumables" => (
            &CONSUMABLES_ROLES,
            "Role Consumable Room tidak valid. Scope lokasi tidak digunakan.",
        ),
        "drawings" => (
            &DRAWINGS_ROLES,
            "Role Drawing Control tidak valid. Grant hanya berisi satu role tanpa scope.",
        ),
        _ => return Err(AppError::bad_request("Aplikasi tidak dikenal.")),
    };

    let parsed: Option<String> = if input.is_null() {
        None
    } else {
        let obj = input
            .as_object()
            .ok_or_else(|| AppError::bad_request("Grant tidak valid."))?;
        let app_ok = obj.get("appId").and_then(Value::as_str) == Some(app_id);
        let role = obj.get("role").and_then(Value::as_str).unwrap_or("");
        let extra_keys = obj.keys().any(|k| !matches!(k.as_str(), "appId" | "role"));
        if !app_ok || !roles.contains(&role) || extra_keys {
            return Err(AppError::bad_request(err_msg));
        }
        Some(role.to_string())
    };

    let now = Utc::now();
    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;
    let target_email: Option<(String,)> =
        sqlx::query_as("SELECT email FROM users WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membaca pengguna."))?;
    let Some((target_email,)) = target_email else {
        return Err(AppError::not_found("Pengguna tidak ditemukan."));
    };
    assert_can_manage_yolo_target(actor, &target_email, config)?;

    sqlx::query("DELETE FROM app_grants WHERE user_id = $1 AND app_id = $2")
        .bind(id)
        .bind(app_id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menghapus grant lama."))?;

    let audit_grant = if let Some(role) = parsed {
        sqlx::query(
            "INSERT INTO app_grants (user_id, app_id, role, equipment, scope) \
             VALUES ($1, $2, $3, '[]', NULL)",
        )
        .bind(id)
        .bind(app_id)
        .bind(&role)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan grant."))?;
        json!({ "appId": app_id, "role": role })
    } else {
        Value::Null
    };

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "grant.updated",
        id,
        json!({ "appId": app_id, "grant": audit_grant }),
        now,
    )
    .await?;
    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan grant."))?;
    Ok(())
}

pub async fn reset_password(
    pool: &PgPool,
    hash_slots: &Arc<Semaphore>,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    password: Option<&Value>,
) -> Result<(), AppError> {
    require_admin(actor)?;
    let next = password_field(password)?;
    let hash = hash_password(hash_slots, next).await?;
    let now = Utc::now();

    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let target_email: Option<(String,)> =
        sqlx::query_as("SELECT email FROM users WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membaca pengguna."))?;
    let Some((target_email,)) = target_email else {
        return Err(AppError::not_found("Pengguna tidak ditemukan."));
    };
    assert_can_manage_yolo_target(actor, &target_email, config)?;

    let updated = sqlx::query(
        "UPDATE accounts SET password = $1, updated_at = $2 \
         WHERE user_id = $3 AND provider_id = 'credential'",
    )
    .bind(&hash)
    .bind(now)
    .bind(id)
    .execute(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal mereset kredensial pengguna."))?;

    if updated.rows_affected() == 0 {
        sqlx::query(
            "INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at) \
             VALUES ($1, $2, 'credential', $2, $3, $4, $4)",
        )
        .bind(Uuid::new_v4().to_string())
        .bind(id)
        .bind(&hash)
        .bind(now)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal membuat kredensial pengguna."))?;
    }

    sqlx::query("UPDATE users SET must_change_password = true, updated_at = $1 WHERE id = $2")
        .bind(now)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui flag ganti password."))?;

    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mencabut sesi pengguna."))?;

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "user.password_reset",
        id,
        json!({}),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan reset password."))?;
    Ok(())
}

pub async fn change_password(
    pool: &PgPool,
    hash_slots: &Arc<Semaphore>,
    actor: &Identity,
    current: Option<&Value>,
    replacement: Option<&Value>,
) -> Result<(), AppError> {
    let next = password_field(replacement)?;
    let Some(curr) = current.and_then(Value::as_str) else {
        return Err(AppError::bad_request(
            "Password baru harus berbeda dari password saat ini.",
        ));
    };
    if curr.chars().count() > 128 || curr == next {
        return Err(AppError::bad_request(
            "Password baru harus berbeda dari password saat ini.",
        ));
    }

    let pre_cred: Option<(Option<String>,)> = sqlx::query_as(
        "SELECT password FROM accounts WHERE user_id = $1 AND provider_id = 'credential' LIMIT 1",
    )
    .bind(&actor.id)
    .fetch_optional(pool)
    .await
    .map_err(|_| AppError::internal("Gagal membaca kredensial."))?;

    let Some((Some(checked_hash),)) = pre_cred else {
        return Err(AppError::bad_request("Password saat ini tidak sesuai."));
    };

    // Run both password verify and new Argon2id hash outside any DB transaction.
    if verify_password(hash_slots, curr.to_string(), Some(checked_hash.clone())).await?
        == VerifyOutcome::Invalid
    {
        return Err(AppError::bad_request("Password saat ini tidak sesuai."));
    }
    let hash = hash_password(hash_slots, next).await?;
    let now = Utc::now();

    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    sqlx::query("SELECT id FROM users WHERE id = $1 FOR UPDATE")
        .bind(&actor.id)
        .fetch_optional(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mengunci pengguna."))?;

    let cred: Option<(String, Option<String>)> = sqlx::query_as(
        "SELECT id, password FROM accounts WHERE user_id = $1 AND provider_id = 'credential' FOR UPDATE",
    )
    .bind(&actor.id)
    .fetch_optional(&mut *tx)
    .await
    .map_err(|_| AppError::internal("Gagal membaca kredensial."))?;

    let Some((cred_id, Some(current_hash))) = cred else {
        return Err(AppError::bad_request("Password saat ini tidak sesuai."));
    };
    if current_hash != checked_hash {
        return Err(AppError::bad_request("Password saat ini tidak sesuai."));
    }

    sqlx::query("UPDATE accounts SET password = $1, updated_at = $2 WHERE id = $3")
        .bind(&hash)
        .bind(now)
        .bind(&cred_id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan password baru."))?;

    sqlx::query("UPDATE users SET must_change_password = false, updated_at = $1 WHERE id = $2")
        .bind(now)
        .bind(&actor.id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui status pengguna."))?;

    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(&actor.id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal mencabut sesi lama."))?;

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "user.password_changed",
        &actor.id,
        json!({}),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyelesaikan ganti password."))?;
    Ok(())
}

pub async fn update_user_profile(
    pool: &PgPool,
    config: &AuthConfig,
    actor: &Identity,
    id: &str,
    input: &serde_json::Map<String, Value>,
) -> Result<(), AppError> {
    require_admin(actor)?;
    let name = string_field(input.get("name"), "Nama", 2, 100)?;
    let empty_pos = Value::String(String::new());
    let position = string_field(
        Some(input.get("position").unwrap_or(&empty_pos)),
        "Jabatan",
        0,
        100,
    )?;
    let now = Utc::now();

    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    let target_email: Option<(String,)> =
        sqlx::query_as("SELECT email FROM users WHERE id = $1 FOR UPDATE")
            .bind(id)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|_| AppError::internal("Gagal membaca pengguna."))?;
    let Some((target_email,)) = target_email else {
        return Err(AppError::not_found("Pengguna tidak ditemukan."));
    };
    assert_can_manage_yolo_target(actor, &target_email, config)?;

    sqlx::query("UPDATE users SET name = $1, position = $2, updated_at = $3 WHERE id = $4")
        .bind(&name)
        .bind(&position)
        .bind(now)
        .bind(id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui profil pengguna."))?;

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "user.profile_updated",
        id,
        json!({ "name": name, "position": position }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan profil pengguna."))?;
    Ok(())
}

pub async fn update_profile(
    pool: &PgPool,
    actor: &Identity,
    input: &serde_json::Map<String, Value>,
) -> Result<(), AppError> {
    let name = string_field(input.get("name"), "Nama", 2, 100)?;
    let empty_pos = Value::String(String::new());
    let position = string_field(
        Some(input.get("position").unwrap_or(&empty_pos)),
        "Jabatan",
        0,
        100,
    )?;
    let now = Utc::now();

    let mut tx = pool
        .begin()
        .await
        .map_err(|_| AppError::internal("Gagal memulai transaksi."))?;

    sqlx::query("UPDATE users SET name = $1, position = $2, updated_at = $3 WHERE id = $4")
        .bind(&name)
        .bind(&position)
        .bind(now)
        .bind(&actor.id)
        .execute(&mut *tx)
        .await
        .map_err(|_| AppError::internal("Gagal memperbarui profil."))?;

    insert_audit(
        &mut tx,
        &actor.id,
        &actor.name,
        "user.profile_updated",
        &actor.id,
        json!({ "name": name, "position": position }),
        now,
    )
    .await?;

    tx.commit()
        .await
        .map_err(|_| AppError::internal("Gagal menyimpan profil."))?;
    Ok(())
}

pub async fn auth_audit(
    pool: &PgPool,
    actor: &Identity,
    scope: Option<&str>,
    before: Option<&str>,
    before_id: Option<&str>,
    target_id: Option<&str>,
) -> Result<AuthAuditPage, AppError> {
    require_admin(actor)?;
    let scope = scope.filter(|s| !s.is_empty()).unwrap_or("all");
    if !matches!(scope, "all" | "admin" | "login") {
        return Err(AppError::bad_request("Filter audit tidak valid."));
    }
    let clean_target = if let Some(raw) = target_id.filter(|s| !s.is_empty()) {
        let t = raw.trim();
        if t.len() > 100 || !t.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return Err(AppError::bad_request("Target audit tidak valid."));
        }
        Some(t.to_string())
    } else {
        None
    };

    let before_dt = if let Some(raw) = before.filter(|s| !s.is_empty()) {
        Some(
            DateTime::parse_from_rfc3339(raw)
                .map(|d| d.with_timezone(&Utc))
                .map_err(|_| AppError::bad_request("Cursor tidak valid."))?,
        )
    } else {
        None
    };

    let clean_before_id = if let Some(raw) = before_id.filter(|s| !s.is_empty()) {
        if before_dt.is_none()
            || raw.len() > 36
            || !raw.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err(AppError::bad_request("Cursor tidak valid."));
        }
        Some(raw.to_string())
    } else {
        None
    };

    let mut qb: QueryBuilder<Postgres> = QueryBuilder::new(
        "SELECT id, actor_id, actor_name, action, target_id, details, created_at FROM auth_audit",
    );
    let mut has_where = false;
    let mut push_cond = |qb: &mut QueryBuilder<Postgres>| {
        if !has_where {
            qb.push(" WHERE ");
            has_where = true;
        } else {
            qb.push(" AND ");
        }
    };

    if let Some(dt) = before_dt {
        push_cond(&mut qb);
        if let Some(ref bid) = clean_before_id {
            qb.push("(created_at < ");
            qb.push_bind(dt);
            qb.push(" OR (created_at = ");
            qb.push_bind(dt);
            qb.push(" AND id < ");
            qb.push_bind(bid.clone());
            qb.push("))");
        } else {
            qb.push("created_at < ");
            qb.push_bind(dt);
        }
    }
    if scope == "admin" {
        push_cond(&mut qb);
        qb.push("action <> 'session.login'");
    } else if scope == "login" {
        push_cond(&mut qb);
        qb.push("action = 'session.login'");
    }
    if let Some(ref tid) = clean_target {
        push_cond(&mut qb);
        qb.push("target_id = ");
        qb.push_bind(tid.clone());
    }

    qb.push(" ORDER BY created_at DESC, id DESC LIMIT 51");

    #[derive(sqlx::FromRow)]
    struct Row {
        id: String,
        actor_id: String,
        actor_name: String,
        action: String,
        target_id: String,
        details: String,
        created_at: DateTime<Utc>,
    }

    let rows: Vec<Row> = qb
        .build_query_as()
        .fetch_all(pool)
        .await
        .map_err(|_| AppError::internal("Gagal membaca log audit."))?;

    let has_more = rows.len() > 50;
    let items: Vec<AuthAuditRow> = rows
        .into_iter()
        .take(50)
        .map(|r| AuthAuditRow {
            id: r.id,
            actor_id: r.actor_id,
            actor_name: r.actor_name,
            action: r.action,
            target_id: r.target_id,
            details: r.details,
            created_at: format_iso(r.created_at),
        })
        .collect();

    let (next_before, next_before_id) = if has_more {
        items
            .last()
            .map(|last| (Some(last.created_at.clone()), Some(last.id.clone())))
            .unwrap_or((None, None))
    } else {
        (None, None)
    };

    Ok(AuthAuditPage {
        items,
        has_more,
        next_before,
        next_before_id,
    })
}

pub async fn app_directory(pool: &PgPool, app_id: &str) -> Result<Vec<DirectoryEntry>, AppError> {
    if app_id != "drawings" {
        return Err(AppError::bad_request(
            "Direktori hanya tersedia untuk Drawing Control.",
        ));
    }
    let rows: Vec<(String, String, String, String)> = sqlx::query_as(
        "SELECT u.id, u.name, u.position, g.role \
         FROM app_grants g \
         INNER JOIN users u ON u.id = g.user_id \
         INNER JOIN applications a ON a.id = g.app_id \
         WHERE g.app_id = $1 AND a.status = 'active' AND u.active = true \
         ORDER BY u.name ASC, u.id ASC",
    )
    .bind(app_id)
    .fetch_all(pool)
    .await
    .map_err(|_| AppError::unavailable("Direktori pengguna tidak tersedia.", "AUTH_DB_ERROR"))?;

    Ok(rows
        .into_iter()
        .filter(|(_, _, _, role)| DRAWINGS_ROLES.contains(&role.as_str()))
        .map(|(id, name, position, role)| DirectoryEntry {
            id,
            name,
            position,
            role,
        })
        .collect())
}

/// CLI `plant-worker bootstrap`: creates the initial system admin on an empty `users` table
/// (mirrors `scripts/bootstrap.ts` using Argon2id).
pub async fn bootstrap_admin(
    pool: &PgPool,
    email_raw: &str,
    name_raw: &str,
    password_raw: &str,
) -> Result<&'static str, String> {
    let email = email_raw.trim().to_ascii_lowercase();
    let name = if name_raw.trim().is_empty() {
        "Admin Portal"
    } else {
        name_raw.trim()
    };
    if !is_valid_email(&email)
        || !(12..=128).contains(&password_raw.chars().count())
        || name.chars().count() > 100
    {
        return Err("Konfigurasi akun bootstrap tidak valid.".to_string());
    }

    let hash = crate::password::hash_password_sync(password_raw).map_err(|e| e.to_string())?;
    let mut tx = pool
        .begin()
        .await
        .map_err(|e| format!("Gagal memulai transaksi bootstrap: {e}"))?;

    sqlx::query("SELECT id FROM applications WHERE id = 'bag-filter' FOR UPDATE")
        .fetch_optional(&mut *tx)
        .await
        .map_err(|e| format!("Gagal mengunci tabel applications: {e}"))?;

    let existing: Option<(bool,)> =
        sqlx::query_as("SELECT portal_admin FROM users WHERE email = $1")
            .bind(&email)
            .fetch_optional(&mut *tx)
            .await
            .map_err(|e| format!("Gagal memeriksa akun bootstrap: {e}"))?;

    if let Some((portal_admin,)) = existing {
        if !portal_admin {
            return Err("Email bootstrap telah dipakai akun non-admin.".to_string());
        }
        tx.commit().await.map_err(|e| e.to_string())?;
        return Ok("Akun bootstrap sudah ada; password dan akses tidak diubah.");
    }

    let (total,): (i64,) = sqlx::query_as("SELECT COUNT(*) FROM users")
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| format!("Gagal menghitung pengguna: {e}"))?;
    if total != 0 {
        return Err(
            "Bootstrap hanya boleh membuat akun pada database pengguna kosong.".to_string(),
        );
    }

    let id = Uuid::new_v4().to_string();
    let now = Utc::now();
    sqlx::query(
        "INSERT INTO users (id, email, name, email_verified, position, active, portal_admin, \
         must_change_password, created_at, updated_at) \
         VALUES ($1, $2, $3, true, 'Admin portal', true, true, true, $4, $4)",
    )
    .bind(&id)
    .bind(&email)
    .bind(name)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Gagal membuat user bootstrap: {e}"))?;

    sqlx::query(
        "INSERT INTO accounts (id, account_id, provider_id, user_id, password, created_at, updated_at) \
         VALUES ($1, $2, 'credential', $2, $3, $4, $4)",
    )
    .bind(Uuid::new_v4().to_string())
    .bind(&id)
    .bind(&hash)
    .bind(now)
    .execute(&mut *tx)
    .await
    .map_err(|e| format!("Gagal membuat kredensial bootstrap: {e}"))?;

    let eq_json = serde_json::to_string(&EQUIPMENT_CODES).unwrap();
    for (app_id, eq, scope) in [
        ("bag-filter", eq_json.as_str(), None),
        ("consumables", "[]", None),
        ("drawings", "[]", None),
        ("compressed-air", "[]", Some("\"all\"")),
    ] {
        sqlx::query(
            "INSERT INTO app_grants (user_id, app_id, role, equipment, scope) \
             VALUES ($1, $2, 'admin', $3, $4)",
        )
        .bind(&id)
        .bind(app_id)
        .bind(eq)
        .bind(scope)
        .execute(&mut *tx)
        .await
        .map_err(|e| format!("Gagal memberi grant {app_id}: {e}"))?;
    }

    insert_audit(&mut tx, &id, name, "bootstrap.created", &id, json!({}), now)
        .await
        .map_err(|e| e.to_string())?;

    tx.commit()
        .await
        .map_err(|e| format!("Gagal commit bootstrap: {e}"))?;

    Ok("Admin bootstrap dibuat. Password wajib diganti setelah login pertama.")
}
