use crate::common::test_pool;
use plant_cas::reads::plant_dashboard;

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn cas_dashboard_reads_real_seeded_schema_cleanly() {
    let pool = test_pool("COMPRESSED_AIR_DATABASE_URL");
    let scopes = vec!["rmk1-process".to_string()];
    let today = chrono::Utc::now()
        .checked_add_signed(chrono::Duration::hours(7))
        .unwrap()
        .format("%Y-%m-%d")
        .to_string();
    let dash = plant_dashboard(&pool, &scopes, Some(&today), chrono::Utc::now())
        .await
        .expect("plant_dashboard query should succeed on live PG schema");
    assert_eq!(dash.areas.len(), 1);
    pool.close().await;
}
