use plant_auth::search_settings::{
    SearchActor, default_search_settings, get_search_settings, save_search_settings,
};

use crate::common::{env_req, http_client, json_body, test_pool, worker_base_url, worker_sign_in};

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
    pool.close().await;

    // Live HTTP status check against plant-worker with bootstrap admin cookie.
    let client = http_client();
    let cookie = worker_sign_in(
        &client,
        &env_req("BOOTSTRAP_EMAIL"),
        &env_req("BOOTSTRAP_PASSWORD"),
    )
    .await;
    let resp = client
        .get(format!("{}/api/admin/search/status", worker_base_url()))
        .header(reqwest::header::COOKIE, &cookie)
        .send()
        .await
        .expect("admin search status");
    assert_eq!(resp.status().as_u16(), 200);
    let body = json_body(resp).await;
    assert_eq!(body["engineMode"], "active");
}
