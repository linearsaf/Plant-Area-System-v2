use chrono::Utc;
use futures_util::future::join_all;
use plant_bag::writes::{BagActor, cancel_replacement, create_replacement};
use serde_json::json;
use uuid::Uuid;

use crate::common::test_pool;

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn bag_concurrent_idempotent_replace_and_competing_cancel() {
    let pool = test_pool("BAG_DATABASE_URL");
    let idem_key = format!("rust-bag-{}", Uuid::new_v4());
    let now = Utc::now();
    let installed_at = (now - chrono::Duration::minutes(5)).to_rfc3339();
    let payload = json!({
        "equipmentCode": "421-BF1",
        "installedAt": installed_at,
        "wo": "WO-RUST-BAG",
        "reason": "concurrency check",
        "brand": "Filtras",
        "positions": [
            { "side": "A", "compartment": 1, "column": 1, "row": 1 },
            { "side": "A", "compartment": 1, "column": 1, "row": 2 }
        ]
    });

    // 8 concurrent identical submissions must create exactly one batch.
    let results = join_all((0..8).map(|_| {
        let p = pool.clone();
        let body = payload.clone();
        let k = idem_key.clone();
        async move {
            let a = BagActor {
                id: "rust-bag-test",
                name: "Rust Bag Test",
            };
            create_replacement(&p, &a, "421-BF1", body, Some(&k), now).await
        }
    }))
    .await;

    let mut batch_ids = std::collections::BTreeSet::new();
    for r in results {
        let res = r.expect("concurrent idempotent replacement must not fail");
        batch_ids.insert(res.batch_id);
    }
    assert_eq!(batch_ids.len(), 1, "exactly one batch must be created");
    let batch_id = batch_ids.into_iter().next().unwrap();

    // 4 competing cancellations with different idempotency keys: exactly 1 succeeds, 3 conflict (409).
    let cancel_results = join_all((0..4).map(|_| {
        let p = pool.clone();
        let bid = batch_id.clone();
        let ck = format!("cancel-{}", Uuid::new_v4());
        async move {
            let a = BagActor {
                id: "rust-bag-test",
                name: "Rust Bag Test",
            };
            cancel_replacement(
                &p,
                &a,
                "421-BF1",
                &bid,
                json!({ "reason": "Race test" }),
                Some(&ck),
                Utc::now(),
            )
            .await
        }
    }))
    .await;

    let ok_count = cancel_results.iter().filter(|r| r.is_ok()).count();
    let conflict_count = cancel_results
        .iter()
        .filter(|r| {
            r.as_ref()
                .is_err_and(|e| e.status_and_code().0.as_u16() == 409)
        })
        .count();
    assert_eq!(ok_count, 1, "exactly one competing cancel must win");
    assert_eq!(conflict_count, 3, "other cancels must return 409");

    // Cleanup.
    sqlx::query("DELETE FROM batch_cancellations WHERE batch_id = $1")
        .bind(&batch_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM bag_audit WHERE batch_id = $1")
        .bind(&batch_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM installations WHERE batch_id = $1")
        .bind(&batch_id)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM replacement_batches WHERE id = $1")
        .bind(&batch_id)
        .execute(&pool)
        .await
        .ok();
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn bag_rolls_back_when_audit_constraint_fails() {
    let pool = test_pool("BAG_DATABASE_URL");
    let mig_pool = test_pool("BAG_MIGRATION_DATABASE_URL");
    let actor = BagActor {
        id: "rust-bag-rollback",
        name: "Rust Bag Rollback",
    };
    let constraint = "bag_audit_rust_fail_chk";
    sqlx::query(&format!(
        "ALTER TABLE bag_audit ADD CONSTRAINT {constraint} CHECK (actor_id <> 'rust-bag-rollback') NOT VALID"
    ))
    .execute(&mig_pool)
    .await
    .expect("add temporary constraint");

    let key = format!("rollback-{}", Uuid::new_v4());
    let now = Utc::now();
    let res = create_replacement(
        &pool,
        &actor,
        "421-BF1",
        json!({
            "equipmentCode": "421-BF1",
            "installedAt": (now - chrono::Duration::minutes(5)).to_rfc3339(),
            "wo": "WO-RB",
            "reason": "Rollback test",
            "brand": "Filtras",
            "positions": [{ "side": "A", "compartment": 1, "column": 1, "row": 3 }]
        }),
        Some(&key),
        now,
    )
    .await;
    assert!(res.is_err(), "replacement must fail when bag_audit fails");

    let leftover: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM replacement_batches WHERE idempotency_key = $1")
            .bind(&key)
            .fetch_one(&pool)
            .await
            .expect("check rollback");
    assert_eq!(leftover, 0, "batch must be rolled back atomically");

    sqlx::query(&format!(
        "ALTER TABLE bag_audit DROP CONSTRAINT IF EXISTS {constraint}"
    ))
    .execute(&mig_pool)
    .await
    .ok();
    mig_pool.close().await;
    pool.close().await;
}
