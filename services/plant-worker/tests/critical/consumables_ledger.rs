use futures_util::future::join_all;
use plant_consumables::ops::{import_catalog, reconcile_stock_ledger};
use plant_consumables::writes::{StockActor, create_document, save_material};
use serde_json::json;
use uuid::Uuid;

use crate::common::test_pool;

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn consumables_reversed_line_order_never_deadlocks_or_overdraws() {
    let pool = test_pool("CONSUMABLES_DATABASE_URL");
    let actor = StockActor {
        id: "rust-r22-test",
        name: "Rust R22 Test",
        role: "admin",
    };
    let tag = &Uuid::new_v4().to_string()[..8];
    let mmid_a = format!("RUST-A-{tag}");
    let mmid_b = format!("RUST-B-{tag}");

    let mat_a = save_material(
        &pool,
        &actor,
        json!({
            "mmid": mmid_a,
            "description": "Material A",
            "unit": "PCS",
            "decimalAllowed": false,
        }),
        None,
    )
    .await
    .expect("save mat A");
    let mat_b = save_material(
        &pool,
        &actor,
        json!({
            "mmid": mmid_b,
            "description": "Material B",
            "unit": "PCS",
            "decimalAllowed": false,
        }),
        None,
    )
    .await
    .expect("save mat B");

    // Seed opening balance of 5 each.
    create_document(
        &pool,
        &actor,
        "picklist",
        json!({
            "wo": "RUST-INIT",
            "costCenter": "40420",
            "lines": [
                { "materialId": mat_a.id, "quantity": "5" },
                { "materialId": mat_b.id, "quantity": "5" }
            ]
        }),
        Some(&format!("init-{tag}")),
    )
    .await
    .expect("seed opening picklist");

    // 4 concurrent orders consuming 2 each in alternating order ([A,B] vs [B,A]).
    // Total demand = 8 > stock 5, so at most 2 succeed and 0 deadlocks occur.
    let results = join_all((0..4).map(|i| {
        let p = pool.clone();
        let a_id = mat_a.id.clone();
        let b_id = mat_b.id.clone();
        let key = format!("race-{tag}-{i}");
        async move {
            let a = StockActor {
                id: "rust-r22-test",
                name: "Rust R22 Test",
                role: "admin",
            };
            let lines = if i % 2 == 0 {
                json!([{ "materialId": a_id, "quantity": "2" }, { "materialId": b_id, "quantity": "2" }])
            } else {
                json!([{ "materialId": b_id, "quantity": "2" }, { "materialId": a_id, "quantity": "2" }])
            };
            create_document(&p, &a, "consume", json!({ "hec": "452-BU1", "lines": lines }), Some(&key)).await
        }
    }))
    .await;

    let ok = results.iter().filter(|r| r.is_ok()).count();
    assert_eq!(
        ok, 2,
        "exactly 2 of 4 consume orders should succeed (stock=5, demand=2 each)"
    );

    let diffs = reconcile_stock_ledger(&pool)
        .await
        .expect("reconcile ledger");
    assert!(
        diffs.is_empty(),
        "stock ledger must remain consistent: {diffs:?}"
    );

    // Cleanup test materials & dependent records.
    sqlx::query("DELETE FROM stock_idempotency WHERE actor_id = 'rust-r22-test'")
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM stock_movements WHERE material_id = ANY($1)")
        .bind(vec![mat_a.id.clone(), mat_b.id.clone()])
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM stock_documents WHERE actor_id = 'rust-r22-test'")
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM inventory WHERE material_id = ANY($1)")
        .bind(vec![mat_a.id.clone(), mat_b.id.clone()])
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM materials WHERE id = ANY($1)")
        .bind(vec![mat_a.id, mat_b.id])
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM consumables_audit WHERE actor_id = 'rust-r22-test'")
        .execute(&pool)
        .await
        .ok();
    pool.close().await;
}

#[tokio::test]
#[ignore = "requires isolated Docker PostgreSQL stack (TEST_DATABASE=1)"]
async fn consumables_catalog_import_dry_run_apply_and_replay() {
    let pool = test_pool("CONSUMABLES_DATABASE_URL");
    let tag = &Uuid::new_v4().to_string()[..8];
    let batch = format!("rust-cat-{tag}");
    let mmid = format!("CAT-{tag}");
    let payload = json!({
        "batch": batch,
        "rows": [[mmid, "Rust Import Test", "Test", "PCS", "PD", 0, "2026-01-15", 0, 0, "Mechanical"]]
    })
    .to_string();

    let dry = import_catalog(&pool, &payload, false)
        .await
        .expect("dry run");
    assert!(!dry.applied);
    assert_eq!(dry.inserted, 1);

    let applied = import_catalog(&pool, &payload, true).await.expect("apply");
    assert!(applied.applied);
    assert!(!applied.replayed);
    assert_eq!(applied.inserted, 1);

    let replay = import_catalog(&pool, &payload, true).await.expect("replay");
    assert!(replay.replayed);
    assert_eq!(replay.inserted, 0);

    sqlx::query("DELETE FROM consumables_audit WHERE target_id = $1")
        .bind(&batch)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM catalog_imports WHERE id = $1")
        .bind(&batch)
        .execute(&pool)
        .await
        .ok();
    sqlx::query("DELETE FROM materials WHERE mmid = $1")
        .bind(&mmid)
        .execute(&pool)
        .await
        .ok();
    pool.close().await;
}
