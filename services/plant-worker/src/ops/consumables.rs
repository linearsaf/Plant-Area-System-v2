//! `plant-worker ops consumables {reconcile, import}`.
use plant_common::pg::build_lazy_pool;
use plant_consumables::ops::{import_catalog, reconcile_stock_ledger, sanitize_ops_error};
use serde_json::json;

fn env_opt(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

pub async fn run(args: &[String]) -> i32 {
    let Some(cmd) = args.first().map(String::as_str) else {
        eprintln!("plant-worker ops consumables: gunakan reconcile | import");
        return 2;
    };
    let rest = &args[1..];
    match cmd {
        "reconcile" => run_reconcile().await,
        "import" => run_import(rest).await,
        other => {
            eprintln!("plant-worker ops consumables: perintah '{other}' tidak dikenal.");
            2
        }
    }
}

async fn run_reconcile() -> i32 {
    let fail = || {
        eprintln!(
            "{}",
            json!({
                "event": "stock.reconciliation.failed",
                "error": "Rekonsiliasi belum dapat diverifikasi. Periksa koneksi database.",
            })
        );
        1
    };

    let Some(db_url) = env_opt("CONSUMABLES_DATABASE_URL") else {
        return fail();
    };
    let Ok(pool) = build_lazy_pool(&db_url, "CONSUMABLES_DATABASE_URL", 2) else {
        return fail();
    };
    let res = reconcile_stock_ledger(&pool).await;
    pool.close().await;
    match res {
        Ok(diffs) => {
            let has_diffs = !diffs.is_empty();
            println!(
                "{}",
                json!({ "event": "stock.reconciliation", "differences": diffs })
            );
            if has_diffs { 1 } else { 0 }
        }
        Err(_) => fail(),
    }
}

async fn run_import(args: &[String]) -> i32 {
    let file = args.iter().find(|v| !v.starts_with("--"));
    let apply = args.iter().any(|v| v == "--apply");
    let dry_run = args.iter().any(|v| v == "--dry-run");
    let has_unknown_flag = args
        .iter()
        .any(|v| v.starts_with("--") && v != "--apply" && v != "--dry-run");
    if file.is_none() || has_unknown_flag || (apply && dry_run) {
        eprintln!(
            "Usage: plant-worker ops consumables import <private-json-file> [--dry-run|--apply]"
        );
        return 2;
    }
    let file = file.unwrap();
    let fail = |msg: &str| {
        eprintln!(
            "{}",
            json!({
                "event": "catalog.import.failed",
                "error": sanitize_ops_error(msg),
            })
        );
        1
    };

    let contents = match tokio::fs::read_to_string(file).await {
        Ok(c) => c,
        Err(_) => return fail("Gagal membaca file katalog JSON."),
    };
    let Some(db_url) = env_opt("CONSUMABLES_DATABASE_URL") else {
        return fail("CONSUMABLES_DATABASE_URL wajib diisi.");
    };
    let pool = match build_lazy_pool(&db_url, "CONSUMABLES_DATABASE_URL", 2) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let res = import_catalog(&pool, &contents, apply).await;
    pool.close().await;
    match res {
        Ok(summary) => {
            println!("{}", serde_json::to_string(&summary).unwrap_or_default());
            0
        }
        Err(err) => fail(&err.to_string()),
    }
}
