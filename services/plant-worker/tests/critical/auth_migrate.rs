use chrono::Utc;
use plant_auth::db::{create_user, identity_for_cookie, login, reset_password};
use plant_auth::migrator::run_all_migrations;
use serde_json::json;
use sqlx::Row;
use uuid::Uuid;

use crate::common::{env_req, hash_slots, test_auth_config, test_pool};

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
