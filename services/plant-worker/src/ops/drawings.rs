//! `plant-worker ops drawings {reconcile, storage-copy, import-legacy}`.
use std::collections::BTreeSet;
use std::path::PathBuf;
use std::time::Duration;

use plant_common::pg::build_lazy_pool;
use plant_drawings::ops::{
    LegacyImportOpts, import_legacy, reconcile, sanitize_ops_error, storage_copy,
};
use plant_drawings::renderer_client::RendererClient;
use plant_drawings::storage::{DrawingsStorage, DrawingsStorageConfig};
use serde_json::json;

fn env_opt(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn storage_from_env(force_driver: Option<&str>) -> Result<DrawingsStorage, String> {
    let driver = force_driver
        .map(str::to_string)
        .or_else(|| env_opt("DRAWINGS_STORAGE_DRIVER"))
        .unwrap_or_else(|| {
            if env_opt("DRAWINGS_STORAGE_PATH").is_some() {
                "fs".to_string()
            } else {
                "s3".to_string()
            }
        });
    let cfg = match driver.as_str() {
        "fs" => {
            let root = env_opt("DRAWINGS_STORAGE_PATH")
                .ok_or_else(|| "DRAWINGS_STORAGE_PATH wajib diisi.".to_string())?;
            DrawingsStorageConfig::Fs {
                root: PathBuf::from(root),
            }
        }
        "s3" => DrawingsStorageConfig::S3 {
            endpoint: env_opt("DRAWINGS_S3_ENDPOINT")
                .ok_or_else(|| "DRAWINGS_S3_ENDPOINT wajib diisi.".to_string())?,
            region: env_opt("DRAWINGS_S3_REGION")
                .ok_or_else(|| "DRAWINGS_S3_REGION wajib diisi.".to_string())?,
            bucket: env_opt("DRAWINGS_S3_BUCKET")
                .ok_or_else(|| "DRAWINGS_S3_BUCKET wajib diisi.".to_string())?,
            access_key_id: env_opt("DRAWINGS_S3_ACCESS_KEY_ID")
                .ok_or_else(|| "DRAWINGS_S3_ACCESS_KEY_ID wajib diisi.".to_string())?,
            secret_access_key: env_opt("DRAWINGS_S3_SECRET_ACCESS_KEY")
                .ok_or_else(|| "DRAWINGS_S3_SECRET_ACCESS_KEY wajib diisi.".to_string())?,
            force_path_style: env_opt("DRAWINGS_S3_FORCE_PATH_STYLE")
                .map(|v| {
                    !matches!(
                        v.to_ascii_lowercase().as_str(),
                        "false" | "0" | "no" | "off"
                    )
                })
                .unwrap_or(true),
        },
        _ => return Err("DRAWINGS_STORAGE_DRIVER harus fs atau s3.".to_string()),
    };
    DrawingsStorage::from_config(&cfg)
}

fn flag_value(args: &[String], name: &str) -> Option<String> {
    let prefix = format!("--{name}=");
    let mut i = 0;
    while i < args.len() {
        if args[i] == format!("--{name}") {
            return args.get(i + 1).cloned();
        }
        if let Some(rest) = args[i].strip_prefix(&prefix) {
            return Some(rest.to_string());
        }
        i += 1;
    }
    None
}

pub async fn run(args: &[String]) -> i32 {
    let Some(cmd) = args.first().map(String::as_str) else {
        eprintln!("plant-worker ops drawings: gunakan reconcile | storage-copy | import-legacy");
        return 2;
    };
    let rest = &args[1..];
    match cmd {
        "reconcile" => run_reconcile(rest).await,
        "storage-copy" => run_storage_copy(rest).await,
        "import-legacy" => run_import_legacy(rest).await,
        other => {
            eprintln!("plant-worker ops drawings: perintah '{other}' tidak dikenal.");
            2
        }
    }
}

async fn run_reconcile(args: &[String]) -> i32 {
    let with_hash = args.iter().any(|a| a == "--hash");
    let fail = |msg: &str| {
        eprintln!(
            "{}",
            json!({
                "event": "drawings.reconcile_failed",
                "message": sanitize_ops_error(msg),
            })
        );
        1
    };

    let Some(db_url) = env_opt("DRAWINGS_DATABASE_URL") else {
        return fail(
            "Periksa DRAWINGS_DATABASE_URL dan konfigurasi storage; detail koneksi tidak dicatat.",
        );
    };
    let storage = match storage_from_env(None) {
        Ok(s) => s,
        Err(e) => return fail(&e),
    };
    let pool = match build_lazy_pool(&db_url, "DRAWINGS_DATABASE_URL", 2) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let res = reconcile(&pool, &storage, with_hash).await;
    pool.close().await;
    match res {
        Ok(report) => {
            println!(
                "{}",
                serde_json::to_string_pretty(&report).unwrap_or_default()
            );
            if report.has_errors() { 1 } else { 0 }
        }
        Err(err) => fail(&err.to_string()),
    }
}

async fn run_storage_copy(args: &[String]) -> i32 {
    let dry_run = args.iter().any(|a| a == "--dry-run");
    let fail = |msg: &str| {
        eprintln!(
            "{}",
            json!({
                "event": "drawings.storage_copy_failed",
                "message": sanitize_ops_error(msg),
            })
        );
        1
    };

    let Some(db_url) = env_opt("DRAWINGS_DATABASE_URL") else {
        return fail("DRAWINGS_DATABASE_URL wajib diisi.");
    };
    let src = match storage_from_env(Some("fs")) {
        Ok(s) => s,
        Err(_) => return fail("DRAWINGS_STORAGE_PATH (sumber fs) diperlukan."),
    };
    let dst = match storage_from_env(Some("s3")) {
        Ok(s) => s,
        Err(e) => return fail(&e),
    };
    let pool = match build_lazy_pool(&db_url, "DRAWINGS_DATABASE_URL", 2) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let res = storage_copy(&pool, &src, &dst, dry_run).await;
    pool.close().await;
    match res {
        Ok(summary) => {
            println!(
                "{}",
                serde_json::to_string_pretty(&summary).unwrap_or_default()
            );
            if summary.failed.is_empty() { 0 } else { 1 }
        }
        Err(err) => fail(&err.to_string()),
    }
}

async fn run_import_legacy(args: &[String]) -> i32 {
    let fail = |msg: &str| {
        eprintln!(
            "{}",
            json!({
                "event": "drawings.legacy_import_failed",
                "message": sanitize_ops_error(msg),
            })
        );
        1
    };

    let Some(dir) = flag_value(args, "dir") else {
        return fail("--dir <folder manifest> diperlukan.");
    };
    let dry_run = args.iter().any(|a| a == "--dry-run");
    let offline = args.iter().any(|a| a == "--offline");
    let compress = !args.iter().any(|a| a == "--no-compress");
    let limit = match flag_value(args, "limit") {
        Some(raw) => match raw.parse::<usize>() {
            Ok(n) if n > 0 => Some(n),
            _ => return fail("--limit harus bilangan positif."),
        },
        None => None,
    };
    let only = flag_value(args, "only").map(|raw| {
        raw.split(',')
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect::<BTreeSet<_>>()
    });
    let report_path = flag_value(args, "report").map(PathBuf::from);
    let opts = LegacyImportOpts {
        dir: PathBuf::from(dir),
        uploader_id: flag_value(args, "uploader-id").unwrap_or_default(),
        uploader_name: flag_value(args, "uploader-name").unwrap_or_default(),
        uploader_role: flag_value(args, "uploader-role").unwrap_or_else(|| "admin".to_string()),
        dry_run,
        offline,
        compress,
        limit,
        only,
        report_path,
    };

    if offline {
        return match import_legacy(None, None, None, opts).await {
            Ok(summary) => {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&summary).unwrap_or_default()
                );
                if summary.failed > 0 || summary.stopped.is_some() {
                    1
                } else {
                    0
                }
            }
            Err(e) => fail(&e),
        };
    }

    let Some(db_url) = env_opt("DRAWINGS_DATABASE_URL") else {
        return fail("DRAWINGS_DATABASE_URL wajib diisi.");
    };
    let pool = match build_lazy_pool(&db_url, "DRAWINGS_DATABASE_URL", 2) {
        Ok(p) => p,
        Err(e) => return fail(&e),
    };
    let storage = if dry_run {
        None
    } else {
        match storage_from_env(None) {
            Ok(s) => Some(s),
            Err(e) => {
                pool.close().await;
                return fail(&e);
            }
        }
    };
    let renderer = if dry_run {
        None
    } else {
        let http = reqwest::Client::builder()
            .pool_idle_timeout(Duration::from_secs(30))
            .build()
            .ok();
        let url = env_opt("DRAWINGS_RENDERER_URL");
        let token = env_opt("SERVICE_TOKEN").unwrap_or_default();
        let direct = env_opt("DRAWINGS_RUST_DIRECT_STORAGE")
            .map(|v| {
                !matches!(
                    v.to_ascii_lowercase().as_str(),
                    "false" | "0" | "no" | "off"
                )
            })
            .unwrap_or(true);
        http.map(|client| RendererClient::new(client, url, token, direct))
    };

    let res = import_legacy(Some(&pool), storage.as_ref(), renderer.as_ref(), opts).await;
    pool.close().await;
    match res {
        Ok(summary) => {
            println!(
                "{}",
                serde_json::to_string_pretty(&summary).unwrap_or_default()
            );
            if summary.failed > 0 || summary.stopped.is_some() {
                1
            } else {
                0
            }
        }
        Err(e) => fail(&e),
    }
}
