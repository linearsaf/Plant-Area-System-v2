use chrono::Utc;
use plant_drawings::ops::reconcile;
use plant_drawings::storage::{DrawingsStorage, DrawingsStorageConfig, make_storage_key};
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::common::{env_req, test_pool};

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL + SeaweedFS S3 stack (TEST_DATABASE=1)"]
async fn drawings_s3_storage_supports_immutable_put_head_sha_list_and_delete() {
    let endpoint = env_req("DRAWINGS_TEST_S3_ENDPOINT");
    let access_key = env_req("DRAWINGS_TEST_S3_ACCESS_KEY_ID");
    let secret_key = env_req("DRAWINGS_TEST_S3_SECRET_ACCESS_KEY");
    let bucket = format!("rust-drw-{}", &Uuid::new_v4().to_string()[..8]);

    // Ensure bucket exists on SeaweedFS test server.
    let client = reqwest::Client::new();
    let _ = client
        .put(format!("{}/{}", endpoint.trim_end_matches('/'), bucket))
        .send()
        .await;

    let storage = DrawingsStorage::from_config(&DrawingsStorageConfig::S3 {
        endpoint,
        region: "us-east-1".into(),
        bucket,
        access_key_id: access_key,
        secret_access_key: secret_key,
        force_path_style: true,
    })
    .expect("construct S3 storage");

    let tmp = std::env::temp_dir().join(format!("rust-s3-{}.pdf", Uuid::new_v4()));
    let content = b"%PDF-1.4\nrust-s3-integration\n%%EOF\n";
    let sha = hex::encode(Sha256::digest(content));
    std::fs::write(&tmp, content).expect("write temp pdf");

    let key = make_storage_key(&Uuid::new_v4().to_string(), "pdf", Utc::now()).unwrap();
    storage
        .put_file(&key, &tmp, content.len() as u64, "application/pdf", &sha)
        .await
        .expect("s3 put_file");

    // Duplicate put to immutable key must fail (If-None-Match no-overwrite).
    assert!(
        storage
            .put_file(&key, &tmp, content.len() as u64, "application/pdf", &sha)
            .await
            .is_err(),
        "S3 put_file must refuse overwriting existing immutable key"
    );

    assert_eq!(
        storage.head_size(&key).await.unwrap(),
        Some(content.len() as u64)
    );
    assert_eq!(storage.sha256_object(&key).await.unwrap(), sha);
    let keys = storage.list_all_keys().await.unwrap();
    assert!(keys.contains(&key));

    storage.delete(&key).await.expect("s3 delete");
    assert_eq!(storage.head_size(&key).await.unwrap(), None);
    let _ = std::fs::remove_file(&tmp);
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn drawings_ops_reconcile_queries_real_schema_cleanly() {
    let pool = test_pool("DRAWINGS_DATABASE_URL");
    let root = std::env::temp_dir().join(format!("rust-drw-rec-{}", Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let storage =
        DrawingsStorage::from_config(&DrawingsStorageConfig::Fs { root: root.clone() }).unwrap();

    // Must execute against actual drawing_files columns (`size`, `mime`, `thumb_size`) without SQL errors.
    let report = reconcile(&pool, &storage, false)
        .await
        .expect("reconcile query must match drawing_files schema");
    assert_eq!(report.event, "drawings.reconcile");

    let _ = std::fs::remove_dir_all(&root);
    pool.close().await;
}
