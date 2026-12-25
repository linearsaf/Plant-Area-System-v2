use plant_auth::search_settings::{
    SearchActor, default_search_settings, get_search_settings, save_search_settings,
};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::common::{http_client, json_body, test_pool, worker_base_url};

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL + Meilisearch stack (TEST_DATABASE=1)"]
async fn search_settings_optimistic_locking_and_admin_status_endpoint() {
    let pool = test_pool("AUTH_DATABASE_URL");
    let actor = SearchActor {
        id: "rust-search-admin".into(),
        name: "Rust Search Admin".into(),
        portal_admin: true,
        must_change_password: false,
    };

    let current = get_search_settings(&pool)
        .await
        .expect("read search_settings");
    let cfg = serde_json::to_value(default_search_settings()).unwrap();

    // Stale expected_version must return 409 CONFLICT.
    let stale_err = save_search_settings(&pool, &actor, Some(current.version + 99), cfg)
        .await
        .unwrap_err();
    assert_eq!(stale_err.status_and_code().0.as_u16(), 409);

    // Create an ephemeral portal_admin session with must_change_password = false so the bootstrap
    // admin account is left untouched.
    let admin_id = Uuid::new_v4().to_string();
    let admin_email = format!("rust-search-{admin_id}@example.test");
    let raw_token = format!("{}{}", Uuid::new_v4().simple(), Uuid::new_v4().simple());
    let token_hash = hex::encode(Sha256::digest(raw_token.as_bytes()));
    let session_id = Uuid::new_v4().to_string();

    sqlx::query(
        "INSERT INTO users (id, name, email, position, active, portal_admin, must_change_password, email_verified, created_at, updated_at)
         VALUES ($1, 'Rust Search Helper', $2, 'Test', true, true, false, true, now(), now())",
    )
    .bind(&admin_id)
    .bind(&admin_email)
    .execute(&pool)
    .await
    .expect("insert ephemeral portal_admin");

    sqlx::query(
        "INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at)
         VALUES ($1, $2, $3, now() + interval '10 minutes', now(), now())",
    )
    .bind(&session_id)
    .bind(&token_hash)
    .bind(&admin_id)
    .execute(&pool)
    .await
    .expect("insert ephemeral session");

    // Live HTTP status check against plant-worker with ephemeral portal_admin cookie.
    let client = http_client();
    let resp = client
        .get(format!("{}/api/admin/search/status", worker_base_url()))
        .header(
            reqwest::header::COOKIE,
            format!("plant_session={raw_token}"),
        )
        .send()
        .await
        .expect("admin search status");
    let status = resp.status().as_u16();
    let body = json_body(resp).await;

    sqlx::query("DELETE FROM sessions WHERE id = $1")
        .bind(&session_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM users WHERE id = $1")
        .bind(&admin_id)
        .execute(&pool)
        .await
        .ok();
    pool.close().await;

    assert_eq!(status, 200, "admin search status body: {body}");
    assert_eq!(body["engineMode"], "active");
}
