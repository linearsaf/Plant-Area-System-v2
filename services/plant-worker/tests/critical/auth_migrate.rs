use chrono::Utc;
use plant_auth::db::{
    cleanup_expired_auth_rows, create_user, identity_for_cookie, login, reset_password,
};
use plant_auth::migrator::run_all_migrations;
use serde_json::json;
use sqlx::Row;
use uuid::Uuid;

use crate::common::{env_req, hash_slots, test_auth_config, test_pool};

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn auth_housekeeping_removes_expired_rows_in_bounded_batches() {
    let pool = test_pool("AUTH_DATABASE_URL");
    let now = Utc::now();
    let expired = now - chrono::Duration::days(365 * 50);
    let active_until = now + chrono::Duration::days(1);
    let user: String = sqlx::query_scalar("SELECT id FROM users ORDER BY id LIMIT 1")
        .fetch_one(&pool)
        .await
        .unwrap();
    let ids = [
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
        Uuid::new_v4().to_string(),
    ];
    for (id, expiry) in ids.iter().zip([expired, expired, active_until]) {
        sqlx::query(
            "INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at)
             VALUES ($1, $1, $2, $3, $4, $4)",
        )
        .bind(id)
        .bind(&user)
        .bind(expiry)
        .bind(now)
        .execute(&pool)
        .await
        .unwrap();
        sqlx::query(
            "INSERT INTO login_attempts (attempt_key, attempts, reset_at) VALUES ($1, 10, $2)",
        )
        .bind(id)
        .bind(expiry)
        .execute(&pool)
        .await
        .unwrap();
    }
    assert_eq!(
        cleanup_expired_auth_rows(&pool, now, 1).await.unwrap(),
        (1, 1)
    );
    let sessions_after_first: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM sessions WHERE id = ANY($1)")
            .bind(&ids[..])
            .fetch_one(&pool)
            .await
            .unwrap();
    let attempts_after_first: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM login_attempts WHERE attempt_key = ANY($1)")
            .bind(&ids[..])
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((sessions_after_first, attempts_after_first), (2, 2));
    cleanup_expired_auth_rows(&pool, now, 500).await.unwrap();
    let sessions: Vec<String> =
        sqlx::query_scalar("DELETE FROM sessions WHERE id = ANY($1) RETURNING id")
            .bind(&ids[..])
            .fetch_all(&pool)
            .await
            .unwrap();
    let attempts: Vec<String> = sqlx::query_scalar(
        "DELETE FROM login_attempts WHERE attempt_key = ANY($1) RETURNING attempt_key",
    )
    .bind(&ids[..])
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(sessions, [ids[2].clone()]);
    assert_eq!(attempts, [ids[2].clone()]);
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn auth_migrate_adopts_drizzle_journal_idempotently() {
    let migration_url = env_req("AUTH_MIGRATION_DATABASE_URL");
    run_all_migrations(&migration_url, true)
        .await
        .expect("first migrate --seed should succeed");
    // Second run must stay completely idempotent.
    run_all_migrations(&migration_url, true)
        .await
        .expect("second migrate --seed should be idempotent");

    let pool = test_pool("AUTH_DATABASE_URL");
    let app_count: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM applications")
        .fetch_one(&pool)
        .await
        .expect("count applications");
    assert!(app_count >= 4, "expected seeded app catalog");
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn auth_rate_limit_and_reset_revokes_active_session_immediately() {
    let pool = test_pool("AUTH_DATABASE_URL");
    let slots = hash_slots();
    let cfg = test_auth_config();
    let tag = Uuid::new_v4().to_string();
    let email = format!("rust-auth-{tag}@example.test");
    let pass1 = "Initial-Pass!2026";
    let pass2 = "Rotated-Pass!2026";
    let admin_id = Uuid::new_v4().to_string();
    let admin = plant_auth::models::Identity {
        id: admin_id.clone(),
        name: "Rust Test Admin".into(),
        email: format!("admin-{tag}@example.test"),
        position: "Admin".into(),
        portal_admin: true,
        must_change_password: false,
        grants: vec![],
        session_expires_at: None,
        yolo_admin: Some(false),
        yolo_bypassed_apps: Some(vec![]),
    };

    let body = json!({
        "name": "Auth Probe",
        "email": email,
        "position": "Operator",
        "password": pass1,
        "portalAdmin": false,
    });
    let user_id = create_user(&pool, &slots, &cfg, &admin, body.as_object().unwrap())
        .await
        .expect("create user");

    let missing = format!("unknown-{tag}@example.test");
    let held = slots.clone().acquire_many_owned(2).await.unwrap();
    let (known_busy, missing_busy) = tokio::join!(
        login(
            &pool,
            &slots,
            &email,
            "wrong password",
            Some("127.0.0.201"),
            None
        ),
        login(
            &pool,
            &slots,
            &missing,
            "wrong password",
            Some("127.0.0.201"),
            None
        ),
    );
    let known_busy = known_busy.unwrap_err();
    let missing_busy = missing_busy.unwrap_err();
    assert_eq!(known_busy.status_and_code().1, "AUTH_BUSY");
    assert_eq!(known_busy.status_and_code(), missing_busy.status_and_code());
    drop(held);

    // Force password change off so session resolves cleanly.
    sqlx::query("UPDATE users SET must_change_password = false WHERE id = $1")
        .bind(&user_id)
        .execute(&pool)
        .await
        .expect("clear must_change_password");

    let token = login(&pool, &slots, &email, pass1, Some("127.0.0.201"), None)
        .await
        .expect("initial login");
    let cookie = format!("plant_session={token}");
    let ident = identity_for_cookie(&pool, &cfg, &cookie, false)
        .await
        .expect("active session resolves");
    assert_eq!(ident.id, user_id);

    // Verify stored hash is Argon2id.
    let row = sqlx::query(
        "SELECT password FROM accounts WHERE user_id = $1 AND provider_id = 'credential'",
    )
    .bind(&user_id)
    .fetch_one(&pool)
    .await
    .expect("fetch account hash");
    let stored_hash: String = row.try_get("password").unwrap();
    assert!(stored_hash.starts_with("$argon2id$"));

    // Reset password must revoke the existing session immediately (0 ms TTL).
    let next_val = json!(pass2);
    reset_password(&pool, &slots, &cfg, &admin, &user_id, Some(&next_val))
        .await
        .expect("reset password");
    assert!(
        identity_for_cookie(&pool, &cfg, &cookie, false)
            .await
            .is_err(),
        "old session must be revoked immediately"
    );

    // 10 wrong attempts followed by 11th -> 429 TOO_MANY_REQUESTS.
    let ip = "127.0.0.202";
    for _ in 0..10 {
        let err = login(&pool, &slots, &email, "Wrong-Password!99", Some(ip), None)
            .await
            .unwrap_err();
        assert_eq!(err.status_and_code().0.as_u16(), 401);
    }
    let locked = login(&pool, &slots, &email, pass2, Some(ip), None)
        .await
        .unwrap_err();
    assert_eq!(locked.status_and_code().0.as_u16(), 429);

    // Cleanup.
    sqlx::query("DELETE FROM auth_audit WHERE actor_id = $1 OR target_id = $2")
        .bind(&admin_id)
        .bind(&user_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM login_attempts WHERE reset_at > $1")
        .bind(Utc::now() - chrono::Duration::hours(1))
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM sessions WHERE user_id = $1")
        .bind(&user_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM accounts WHERE user_id = $1")
        .bind(&user_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(&user_id)
        .execute(&pool)
        .await
        .ok();
    pool.close().await;
}
