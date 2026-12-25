//! Shared helpers for critical integration tests. Refuses to run unless `TEST_DATABASE=1`
//! and `AUTH_DATABASE_URL` points to the isolated loopback test PostgreSQL (`127.0.0.1:13306`).
#![allow(dead_code)]

use std::sync::Arc;
use std::time::Duration;

use plant_auth::config::AuthConfig;
use plant_common::pg::build_lazy_pool;
use serde_json::{Value, json};
use sqlx::PgPool;
use tokio::sync::Semaphore;

pub fn env_req(name: &str) -> String {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| panic!("Missing required test env var: {name}"))
}

pub fn assert_isolated_test_env() {
    assert_eq!(
        std::env::var("TEST_DATABASE").as_deref(),
        Ok("1"),
        "Integration tests require TEST_DATABASE=1"
    );
    let auth_url = env_req("AUTH_DATABASE_URL");
    assert!(
        auth_url.contains("127.0.0.1:13306") || auth_url.contains("localhost:13306"),
        "Integration tests require the isolated test database on port 13306"
    );
}

pub fn test_pool(url_env: &str) -> PgPool {
    assert_isolated_test_env();
    let url = env_req(url_env);
    build_lazy_pool(&url, url_env, 4).expect("create test pg pool")
}

pub fn hash_slots() -> Arc<Semaphore> {
    Arc::new(Semaphore::new(2))
}

pub fn test_auth_config() -> AuthConfig {
    AuthConfig {
        public_origin: Some(
            std::env::var("PUBLIC_ORIGIN").unwrap_or_else(|_| "https://localhost:8443".to_string()),
        ),
        yolo_admin_emails: std::env::var("YOLO_ADMIN_EMAILS").unwrap_or_default(),
        allow_portal_admin_app_status: false,
        secure_cookies: false,
    }
}

pub fn worker_base_url() -> String {
    env_req("PLANT_WORKER_URL")
        .trim_end_matches('/')
        .to_string()
}

pub fn http_client() -> reqwest::Client {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .build()
        .expect("reqwest client")
}

pub async fn worker_sign_in(client: &reqwest::Client, email: &str, password: &str) -> String {
    let base = worker_base_url();
    let origin =
        std::env::var("PUBLIC_ORIGIN").unwrap_or_else(|_| "https://localhost:8443".to_string());
    let resp = client
        .post(format!("{base}/auth/api/sign-in/email"))
        .header("Origin", &origin)
        .header("X-Real-IP", "127.0.0.250")
        .json(&json!({ "email": email, "password": password }))
        .send()
        .await
        .expect("sign in request");
    assert_eq!(resp.status().as_u16(), 200, "bootstrap sign-in failed");
    let cookie = resp
        .headers()
        .get_all(reqwest::header::SET_COOKIE)
        .iter()
        .filter_map(|v| v.to_str().ok())
        .filter_map(|s| s.split(';').next())
        .collect::<Vec<_>>()
        .join("; ");
    assert!(!cookie.is_empty(), "missing session cookie");
    cookie
}

pub async fn json_body(resp: reqwest::Response) -> Value {
    resp.json::<Value>().await.unwrap_or(Value::Null)
}
