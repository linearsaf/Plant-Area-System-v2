//! `plant-worker ops search {status, reindex} [--target all|consumables|drawings]`.
use std::time::{Duration, Instant};

use plant_auth::search_settings::{
    StoredSearchSettings, default_search_settings, get_search_settings,
};
use plant_common::pg::build_lazy_pool;
use serde_json::{Map, Value, json};

use crate::workers::search_outbox::{
    MeiliSyncClient, outbox_stats, reindex_consumables, reindex_drawings,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchOpsMode {
    Status,
    Reindex,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SearchOpsTarget {
    All,
    Consumables,
    Drawings,
}

impl SearchOpsTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Consumables => "consumables",
            Self::Drawings => "drawings",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ParsedSearchOpsArgs {
    pub mode: SearchOpsMode,
    pub target: SearchOpsTarget,
}

fn env_opt(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn normalize_target(raw: &str) -> Result<SearchOpsTarget, String> {
    match raw {
        "all" => Ok(SearchOpsTarget::All),
        "consumables" => Ok(SearchOpsTarget::Consumables),
        "drawings" => Ok(SearchOpsTarget::Drawings),
        _ => Err(format!(
            "Target reindex tidak valid: {raw}. Gunakan all, consumables, atau drawings."
        )),
    }
}

pub fn sanitize_search_error(raw: &str, master_key: Option<&str>) -> String {
    let mut cleaned = raw.to_string();
    if let Some(key) = master_key
        && !key.is_empty()
    {
        cleaned = cleaned.replace(key, "[REDACTED]");
    }
    let lower = cleaned.to_ascii_lowercase();
    if lower.contains("postgresql://")
        || lower.contains("postgres://")
        || lower.contains("authorization")
        || lower.contains("bearer ")
        || lower.contains("password")
    {
        return "Operasi pencarian gagal; periksa konfigurasi koneksi dan kredensial.".to_string();
    }
    cleaned.chars().take(240).collect()
}

pub fn parse_args(args: &[String]) -> Result<ParsedSearchOpsArgs, String> {
    let mut mode = SearchOpsMode::Reindex;
    let mut target = SearchOpsTarget::All;
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if arg == "status" || arg == "--status" {
            mode = SearchOpsMode::Status;
        } else if arg == "reindex" {
            mode = SearchOpsMode::Reindex;
        } else if arg == "--target" {
            let next = args
                .get(i + 1)
                .ok_or_else(|| "Target reindex tidak valid: nilai --target kosong.".to_string())?;
            target = normalize_target(next)?;
            i += 1;
        } else if let Some(val) = arg.strip_prefix("--target=") {
            target = normalize_target(val)?;
        } else if arg == "--" {
            // ignore separator
        } else {
            return Err(format!("Argumen tidak dikenali: {arg}"));
        }
        i += 1;
    }
    Ok(ParsedSearchOpsArgs { mode, target })
}

fn fallback_settings() -> StoredSearchSettings {
    StoredSearchSettings {
        config: default_search_settings(),
        version: 0,
        updated_at: None,
        updated_by_name: None,
    }
}

async fn resolve_settings(auth_url: Option<&str>) -> StoredSearchSettings {
    let Some(url) = auth_url else {
        return fallback_settings();
    };
    let Ok(pool) = build_lazy_pool(url, "AUTH_DATABASE_URL", 2) else {
        return fallback_settings();
    };
    let res = get_search_settings(&pool)
        .await
        .unwrap_or_else(|_| fallback_settings());
    pool.close().await;
    res
}

pub async fn run(args: &[String]) -> i32 {
    let parsed = match parse_args(args) {
        Ok(p) => p,
        Err(msg) => {
            eprintln!(
                "{}",
                json!({ "event": "search.ops_failed", "message": msg })
            );
            return 2;
        }
    };
    match parsed.mode {
        SearchOpsMode::Status => run_status(parsed.target).await,
        SearchOpsMode::Reindex => run_reindex(parsed.target).await,
    }
}

async fn status_payload(
    target: SearchOpsTarget,
    meili_url: Option<String>,
    meili_key: Option<String>,
) -> (Value, i32) {
    let Some(url) = meili_url else {
        return (
            json!({
                "enabled": false,
                "healthy": false,
                "message": "Meilisearch tidak dikonfigurasi.",
            }),
            0,
        );
    };
    let http = reqwest::Client::builder()
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default();
    let client = MeiliSyncClient::new(http, url.clone(), meili_key.clone());
    let timeout = Duration::from_millis(2500);
    let healthy = client.get_version(timeout).await.is_ok();
    let stats = client.get_stats(timeout).await.ok();
    let auth_url = env_opt("AUTH_DATABASE_URL");
    let settings = resolve_settings(auth_url.as_deref()).await;

    let consumables_outbox = if matches!(
        target,
        SearchOpsTarget::All | SearchOpsTarget::Consumables
    ) && let Some(db_url) = env_opt("CONSUMABLES_DATABASE_URL")
    {
        match build_lazy_pool(&db_url, "CONSUMABLES_DATABASE_URL", 2) {
            Ok(pool) => {
                let res = match outbox_stats(&pool).await {
                    Ok(s) => serde_json::to_value(s).unwrap_or(Value::Null),
                    Err(e) => {
                        json!({ "error": sanitize_search_error(&e.to_string(), meili_key.as_deref()) })
                    }
                };
                pool.close().await;
                res
            }
            Err(e) => json!({ "error": sanitize_search_error(&e, meili_key.as_deref()) }),
        }
    } else {
        Value::Null
    };

    let drawings_outbox = if matches!(target, SearchOpsTarget::All | SearchOpsTarget::Drawings)
        && let Some(db_url) = env_opt("DRAWINGS_DATABASE_URL")
    {
        match build_lazy_pool(&db_url, "DRAWINGS_DATABASE_URL", 2) {
            Ok(pool) => {
                let res = match outbox_stats(&pool).await {
                    Ok(s) => serde_json::to_value(s).unwrap_or(Value::Null),
                    Err(e) => {
                        json!({ "error": sanitize_search_error(&e.to_string(), meili_key.as_deref()) })
                    }
                };
                pool.close().await;
                res
            }
            Err(e) => json!({ "error": sanitize_search_error(&e, meili_key.as_deref()) }),
        }
    } else {
        Value::Null
    };

    let payload = json!({
        "enabled": true,
        "url": url,
        "healthy": healthy,
        "settingsVersion": settings.version,
        "settingsUpdatedAt": settings.updated_at,
        "databaseSize": stats.as_ref().map(|s| s.database_size),
        "usedDatabaseSize": Value::Null,
        "indexes": stats.map(|s| serde_json::to_value(s.indexes).unwrap_or_else(|_| json!({}))).unwrap_or_else(|| json!({})),
        "outbox": {
            "consumables": consumables_outbox,
            "drawings": drawings_outbox,
        },
    });
    (payload, if healthy { 0 } else { 1 })
}

async fn run_status(target: SearchOpsTarget) -> i32 {
    let (payload, code) = status_payload(
        target,
        env_opt("MEILISEARCH_URL"),
        env_opt("MEILISEARCH_MASTER_KEY"),
    )
    .await;
    println!(
        "{}",
        serde_json::to_string_pretty(&payload).unwrap_or_default()
    );
    code
}

async fn run_reindex(target: SearchOpsTarget) -> i32 {
    let meili_key = env_opt("MEILISEARCH_MASTER_KEY");
    let fail = |msg: &str| {
        eprintln!(
            "{}",
            json!({
                "event": "search.reindex_failed",
                "message": sanitize_search_error(msg, meili_key.as_deref()),
            })
        );
        1
    };

    let Some(url) = env_opt("MEILISEARCH_URL") else {
        return fail(
            "MEILISEARCH_URL dan MEILISEARCH_MASTER_KEY wajib dikonfigurasi untuk reindex.",
        );
    };
    let Some(ref key) = meili_key else {
        return fail(
            "MEILISEARCH_URL dan MEILISEARCH_MASTER_KEY wajib dikonfigurasi untuk reindex.",
        );
    };
    let http = reqwest::Client::builder()
        .pool_idle_timeout(Duration::from_secs(30))
        .build()
        .unwrap_or_default();
    let client = MeiliSyncClient::new(http, url.clone(), Some(key.clone()));
    if client
        .get_version(Duration::from_millis(2500))
        .await
        .is_err()
    {
        return fail(&format!("Meilisearch tidak sehat di {url}."));
    }

    let auth_url = env_opt("AUTH_DATABASE_URL");
    let stored = resolve_settings(auth_url.as_deref()).await;
    let started = Instant::now();
    let mut results = Map::new();

    if matches!(target, SearchOpsTarget::All | SearchOpsTarget::Consumables) {
        let Some(db_url) = env_opt("CONSUMABLES_DATABASE_URL") else {
            return fail("CONSUMABLES_DATABASE_URL wajib dikonfigurasi untuk reindex consumables.");
        };
        let pool = match build_lazy_pool(&db_url, "CONSUMABLES_DATABASE_URL", 2) {
            Ok(p) => p,
            Err(e) => return fail(&e),
        };
        let res = reindex_consumables(&pool, &client, "all", &stored.config).await;
        pool.close().await;
        match res {
            Ok(counts) => {
                results.insert(
                    "consumables".to_string(),
                    serde_json::to_value(counts).unwrap_or_else(|_| json!({})),
                );
            }
            Err(err) => return fail(&err.to_string()),
        }
    }

    if matches!(target, SearchOpsTarget::All | SearchOpsTarget::Drawings) {
        let Some(db_url) = env_opt("DRAWINGS_DATABASE_URL") else {
            return fail("DRAWINGS_DATABASE_URL wajib dikonfigurasi untuk reindex drawings.");
        };
        let pool = match build_lazy_pool(&db_url, "DRAWINGS_DATABASE_URL", 2) {
            Ok(p) => p,
            Err(e) => return fail(&e),
        };
        let res = reindex_drawings(&pool, &client, "all", &stored.config).await;
        pool.close().await;
        match res {
            Ok(counts) => {
                results.insert(
                    "drawings".to_string(),
                    serde_json::to_value(counts).unwrap_or_else(|_| json!({})),
                );
            }
            Err(err) => return fail(&err.to_string()),
        }
    }

    println!(
        "{}",
        serde_json::to_string_pretty(&json!({
            "ok": true,
            "target": target.as_str(),
            "durationMs": started.elapsed().as_millis() as u64,
            "results": results,
        }))
        .unwrap_or_default()
    );
    0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|v| (*v).to_string()).collect()
    }

    #[test]
    fn parses_search_ops_args_defaults_and_targets() {
        assert_eq!(
            parse_args(&s(&[])).unwrap(),
            ParsedSearchOpsArgs {
                mode: SearchOpsMode::Reindex,
                target: SearchOpsTarget::All,
            }
        );
        assert_eq!(
            parse_args(&s(&["status"])).unwrap(),
            ParsedSearchOpsArgs {
                mode: SearchOpsMode::Status,
                target: SearchOpsTarget::All,
            }
        );
        assert_eq!(
            parse_args(&s(&["reindex", "--target=drawings"])).unwrap(),
            ParsedSearchOpsArgs {
                mode: SearchOpsMode::Reindex,
                target: SearchOpsTarget::Drawings,
            }
        );
        assert_eq!(
            parse_args(&s(&["--target", "consumables"])).unwrap(),
            ParsedSearchOpsArgs {
                mode: SearchOpsMode::Reindex,
                target: SearchOpsTarget::Consumables,
            }
        );
        assert!(parse_args(&s(&["--target", "unknown"])).is_err());
        assert!(parse_args(&s(&["--wat"])).is_err());
    }

    #[tokio::test]
    async fn status_without_meili_url_reports_disabled_and_exits_zero() {
        let (payload, code) = status_payload(SearchOpsTarget::All, None, None).await;
        assert_eq!(code, 0);
        assert_eq!(payload["enabled"], false);
        assert_eq!(payload["healthy"], false);
    }

    #[test]
    fn error_output_omits_meilisearch_master_key() {
        let secret = "super-secret-meili-key-999";
        let out = sanitize_search_error(&format!("request failed with key {secret}"), Some(secret));
        assert!(!out.contains(secret));
        assert!(out.contains("[REDACTED]"));
    }
}
