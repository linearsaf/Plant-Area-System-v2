use chrono::Utc;
use plant_drawings::files::cleanup_staged_files;
use plant_drawings::ops::reconcile;
use plant_drawings::reads::global_search_visible_ids;
use plant_drawings::storage::{DrawingsStorage, DrawingsStorageConfig, make_storage_key};
use plant_drawings::workflow::DrawingActor;
use plant_drawings::yolo::drawings_yolo_update_table_row;
use serde_json::json;
use sha2::{Digest, Sha256};
use uuid::Uuid;

use crate::common::{env_req, test_pool};

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn global_search_drops_a_stale_hit_after_reassignment() {
    let pool = test_pool("DRAWINGS_DATABASE_URL");
    let request_id = Uuid::new_v4().to_string();
    let original_drafter = Uuid::new_v4().to_string();
    let new_drafter = Uuid::new_v4().to_string();
    sqlx::query(
        "INSERT INTO drawing_requests
         (id, number, requester_id, requester_name, hac, description, purpose, status,
          drafter_id, created_at, updated_at)
         VALUES ($1, $2, $3, 'Requester', 'TEST', 'Test request', 'Test', 'waiting_drafter_acceptance',
                 $4, NOW(), NOW())",
    )
    .bind(&request_id)
    .bind(&request_id[..20])
    .bind(Uuid::new_v4().to_string())
    .bind(&original_drafter)
    .execute(&pool)
    .await
    .unwrap();
    let candidates = [request_id.as_str()];
    let (_, original_hits) =
        global_search_visible_ids(&pool, &original_drafter, "drafter", &[], &candidates)
            .await
            .unwrap();
    sqlx::query("UPDATE drawing_requests SET drafter_id = $2 WHERE id = $1")
        .bind(&request_id)
        .bind(&new_drafter)
        .execute(&pool)
        .await
        .unwrap();
    let (_, stale_hits) =
        global_search_visible_ids(&pool, &original_drafter, "drafter", &[], &candidates)
            .await
            .unwrap();
    let (_, new_hits) = global_search_visible_ids(&pool, &new_drafter, "drafter", &[], &candidates)
        .await
        .unwrap();
    sqlx::query("DELETE FROM drawing_requests WHERE id = $1")
        .bind(&request_id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(original_hits.contains(&request_id));
    assert!(stale_hits.is_empty());
    assert!(new_hits.contains(&request_id));
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn drawing_cleanup_retries_an_interrupted_claim() {
    let pool = test_pool("DRAWINGS_DATABASE_URL");
    let id = Uuid::new_v4().to_string();
    let now = Utc::now();
    let key = make_storage_key(&id, "pdf", now).unwrap();
    let root = std::env::temp_dir().join(format!("rust-drw-cleanup-{id}"));
    std::fs::create_dir_all(&root).unwrap();
    let storage =
        DrawingsStorage::from_config(&DrawingsStorageConfig::Fs { root: root.clone() }).unwrap();
    let source = root.join("source.pdf");
    let content = b"%PDF-1.4\n%%EOF\n";
    let sha = hex::encode(Sha256::digest(content));
    std::fs::write(&source, content).unwrap();
    storage
        .put_file(&key, &source, content.len() as u64, "application/pdf", &sha)
        .await
        .unwrap();

    sqlx::query(
        "INSERT INTO drawing_files
         (id, kind, storage_key, original_name, mime, size, sha256, status, owner_id, owner_name,
          created_at, orphaned_at, storage_cleanup_due_at)
         VALUES ($1, 'pdf', $2, 'cleanup.pdf', 'application/pdf', $3, $4, 'orphaned', $1, 'Fixture',
                 $5, $5, $6)",
    )
    .bind(&id)
    .bind(&key)
    .bind(content.len() as i64)
    .bind(&sha)
    .bind(now - chrono::Duration::days(2))
    .bind(now + chrono::Duration::minutes(5))
    .execute(&pool)
    .await
    .unwrap();

    let actor = DrawingActor {
        id: &id,
        name: "Fixture",
        role: "admin",
    };
    let err = drawings_yolo_update_table_row(
        &pool,
        &actor,
        "drawing_files",
        &json!({ "id": id }),
        &json!({ "status": "staged" }),
    )
    .await
    .unwrap_err();
    assert!(err.to_string().contains("Kolom status tidak dapat diedit"));

    cleanup_staged_files(&pool, &storage, now, 200)
        .await
        .unwrap();
    let size_before_retry = storage.head_size(&key).await.unwrap();
    cleanup_staged_files(&pool, &storage, now + chrono::Duration::minutes(6), 200)
        .await
        .unwrap();
    let size_after_retry = storage.head_size(&key).await.unwrap();
    let due_at: Option<chrono::DateTime<Utc>> = sqlx::query_scalar(
        "DELETE FROM drawing_files WHERE id = $1 RETURNING storage_cleanup_due_at",
    )
    .bind(&id)
    .fetch_one(&pool)
    .await
    .unwrap();
    std::fs::remove_dir_all(root).unwrap();
    assert_eq!(size_before_retry, Some(content.len() as u64));
    assert_eq!(size_after_retry, None);
    assert_eq!(due_at, None);
}

fn hmac_sha256(key: &[u8], data: &[u8]) -> [u8; 32] {
    const BLOCK: usize = 64;
    let mut k = [0u8; BLOCK];
    if key.len() > BLOCK {
        k[..32].copy_from_slice(&Sha256::digest(key));
    } else {
        k[..key.len()].copy_from_slice(key);
    }
    let mut ipad = [0x36u8; BLOCK];
    let mut opad = [0x5cu8; BLOCK];
    for i in 0..BLOCK {
        ipad[i] ^= k[i];
        opad[i] ^= k[i];
    }
    let inner = Sha256::new()
        .chain_update(ipad)
        .chain_update(data)
        .finalize();
    Sha256::new()
        .chain_update(opad)
        .chain_update(inner)
        .finalize()
        .into()
}

async fn create_s3_bucket_sigv4(
    endpoint: &str,
    region: &str,
    bucket: &str,
    access_key: &str,
    secret_key: &str,
) {
    let base = endpoint.trim_end_matches('/');
    let host = base
        .strip_prefix("https://")
        .or_else(|| base.strip_prefix("http://"))
        .unwrap_or(base)
        .split('/')
        .next()
        .expect("endpoint host");
    let now = Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let payload_hash = hex::encode(Sha256::digest(b""));
    let canonical_uri = format!("/{bucket}");
    let canonical_headers =
        format!("host:{host}\nx-amz-content-sha256:{payload_hash}\nx-amz-date:{amz_date}\n");
    let signed_headers = "host;x-amz-content-sha256;x-amz-date";
    let canonical_request =
        format!("PUT\n{canonical_uri}\n\n{canonical_headers}\n{signed_headers}\n{payload_hash}");
    let scope = format!("{date_stamp}/{region}/s3/aws4_request");
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{scope}\n{}",
        hex::encode(Sha256::digest(canonical_request.as_bytes()))
    );
    let k_date = hmac_sha256(
        format!("AWS4{secret_key}").as_bytes(),
        date_stamp.as_bytes(),
    );
    let k_region = hmac_sha256(&k_date, region.as_bytes());
    let k_service = hmac_sha256(&k_region, b"s3");
    let k_signing = hmac_sha256(&k_service, b"aws4_request");
    let signature = hex::encode(hmac_sha256(&k_signing, string_to_sign.as_bytes()));
    let authorization = format!(
        "AWS4-HMAC-SHA256 Credential={access_key}/{scope}, SignedHeaders={signed_headers}, Signature={signature}"
    );

    let resp = reqwest::Client::new()
        .put(format!("{base}{canonical_uri}"))
        .header("Host", host)
        .header("x-amz-date", &amz_date)
        .header("x-amz-content-sha256", &payload_hash)
        .header("Authorization", authorization)
        .send()
        .await
        .expect("create S3 bucket request");
    let status = resp.status();
    assert!(
        status.is_success() || status.as_u16() == 409,
        "create S3 bucket failed ({status}): {}",
        resp.text().await.unwrap_or_default()
    );
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL + SeaweedFS S3 stack (TEST_DATABASE=1)"]
async fn drawings_s3_storage_supports_immutable_put_head_sha_list_and_delete() {
    let endpoint = env_req("DRAWINGS_TEST_S3_ENDPOINT");
    let access_key = env_req("DRAWINGS_TEST_S3_ACCESS_KEY_ID");
    let secret_key = env_req("DRAWINGS_TEST_S3_SECRET_ACCESS_KEY");
    let region = "us-east-1";
    let bucket = format!("rust-drw-{}", &Uuid::new_v4().to_string()[..8]);

    create_s3_bucket_sigv4(&endpoint, region, &bucket, &access_key, &secret_key).await;

    let storage = DrawingsStorage::from_config(&DrawingsStorageConfig::S3 {
        endpoint,
        region: region.into(),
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
