// Environment configuration for plant-worker. Secrets/DB URLs are never logged or echoed in errors.
#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub service_token: String,
    pub tokio_worker_threads: usize,
    pub excel_concurrency: usize,
    pub excel_queue_timeout_ms: u64,
    pub max_export_json_bytes: usize,
    pub max_export_rows: usize,
    pub max_parse_bytes: usize,
    pub max_parse_rows: usize,
    pub max_parse_cols: usize,
    pub max_parse_uncompressed_bytes: u64,
    pub pdf_report_concurrency: usize,
    pub pdf_report_queue_timeout_ms: u64,
    pub pdf_report_timeout_ms: u64,
    pub max_pdf_report_json_bytes: usize,
    pub typst_bin: String,
    pub auth_database_url: Option<String>,
    pub drawings_database_url: Option<String>,
    pub consumables_database_url: Option<String>,
    pub compressed_air_database_url: Option<String>,
    pub bag_filter_database_url: Option<String>,
    pub pg_pool_max_connections: u32,
    pub pg_auth_pool_max_connections: u32,
    pub auth_hash_concurrency: usize,
    pub public_origin: Option<String>,
    pub yolo_admin_emails: String,
    pub allow_portal_admin_app_status: bool,
    pub auth_internal_url: Option<String>,
    pub meilisearch_url: Option<String>,
    pub meilisearch_master_key: Option<String>,
    pub meilisearch_query_timeout_ms: u64,
    pub drawings_renderer_url: Option<String>,
    pub drawings_internal_url: Option<String>,
    pub drawings_storage_driver: Option<String>,
    pub drawings_storage_path: Option<String>,
    pub drawings_s3_endpoint: Option<String>,
    pub drawings_s3_region: Option<String>,
    pub drawings_s3_bucket: Option<String>,
    pub drawings_s3_access_key_id: Option<String>,
    pub drawings_s3_secret_access_key: Option<String>,
    pub drawings_s3_force_path_style: bool,
    pub drawings_max_pdf_mb: u64,
    pub drawings_pdf_compression: bool,
    pub drawings_rust_direct_storage: bool,
    pub worker_search_outbox_enabled: bool,
    pub worker_preview_warmer_enabled: bool,
    pub worker_housekeeping_enabled: bool,
    pub search_outbox_poll_ms: u64,
    pub search_outbox_batch_size: i64,
    pub preview_warmer_poll_ms: u64,
    pub preview_warmer_pace_ms: u64,
    pub housekeeping_interval_secs: u64,
    pub housekeeping_jitter_secs: u64,
    pub housekeeping_batch_limit: u32,
}

impl Config {
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|name| std::env::var(name).ok())
    }

    pub fn from_lookup<F>(lookup: F) -> Result<Self, String>
    where
        F: Fn(&str) -> Option<String>,
    {
        let token = lookup("SERVICE_TOKEN").unwrap_or_default();
        if token.len() < 32 {
            return Err("SERVICE_TOKEN wajib diisi minimal 32 karakter.".to_string());
        }
        let default_workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4))
            .unwrap_or(2);
        let typst_bin = non_empty(&lookup, "TYPST_BIN").unwrap_or_else(|| "typst".to_string());
        let meilisearch_master_key = non_empty(&lookup, "MEILISEARCH_MASTER_KEY")
            .or_else(|| non_empty(&lookup, "MEILISEARCH_API_KEY"));

        Ok(Self {
            port: number(&lookup, "PORT", 8080, 1, 65_535)? as u16,
            service_token: token,
            tokio_worker_threads: number(
                &lookup,
                "TOKIO_WORKER_THREADS",
                default_workers as u64,
                1,
                32,
            )? as usize,
            excel_concurrency: number(&lookup, "EXCEL_CONCURRENCY", 2, 1, 8)? as usize,
            excel_queue_timeout_ms: number(&lookup, "EXCEL_QUEUE_TIMEOUT_MS", 15_000, 50, 120_000)?,
            max_export_json_bytes: number(
                &lookup,
                "MAX_EXPORT_JSON_BYTES",
                32 * 1024 * 1024,
                1024,
                128 * 1024 * 1024,
            )? as usize,
            max_export_rows: number(&lookup, "MAX_EXPORT_ROWS", 50_000, 1, 200_000)? as usize,
            max_parse_bytes: number(
                &lookup,
                "MAX_PARSE_BYTES",
                5 * 1024 * 1024,
                1024,
                25 * 1024 * 1024,
            )? as usize,
            max_parse_rows: number(&lookup, "MAX_PARSE_ROWS", 50_000, 1, 200_000)? as usize,
            max_parse_cols: number(&lookup, "MAX_PARSE_COLS", 100, 1, 500)? as usize,
            max_parse_uncompressed_bytes: number(
                &lookup,
                "MAX_PARSE_UNCOMPRESSED_BYTES",
                64 * 1024 * 1024,
                64 * 1024,
                256 * 1024 * 1024,
            )?,
            pdf_report_concurrency: number(&lookup, "PDF_REPORT_CONCURRENCY", 2, 1, 8)? as usize,
            pdf_report_queue_timeout_ms: number(
                &lookup,
                "PDF_REPORT_QUEUE_TIMEOUT_MS",
                10_000,
                50,
                60_000,
            )?,
            pdf_report_timeout_ms: number(&lookup, "PDF_REPORT_TIMEOUT_MS", 15_000, 1_000, 60_000)?,
            max_pdf_report_json_bytes: number(
                &lookup,
                "MAX_PDF_REPORT_JSON_BYTES",
                2 * 1024 * 1024,
                1024,
                16 * 1024 * 1024,
            )? as usize,
            typst_bin,
            auth_database_url: optional_pg_url(&lookup, "AUTH_DATABASE_URL")?,
            drawings_database_url: optional_pg_url(&lookup, "DRAWINGS_DATABASE_URL")?,
            consumables_database_url: optional_pg_url(&lookup, "CONSUMABLES_DATABASE_URL")?,
            compressed_air_database_url: optional_pg_url(&lookup, "COMPRESSED_AIR_DATABASE_URL")?,
            bag_filter_database_url: match optional_pg_url(&lookup, "BAG_FILTER_DATABASE_URL")? {
                Some(url) => Some(url),
                None => optional_pg_url(&lookup, "BAG_DATABASE_URL")?,
            },
            pg_pool_max_connections: number(&lookup, "PG_POOL_MAX_CONNECTIONS", 2, 1, 5)? as u32,
            pg_auth_pool_max_connections: number(&lookup, "PG_AUTH_POOL_MAX_CONNECTIONS", 4, 1, 10)?
                as u32,
            auth_hash_concurrency: number(&lookup, "AUTH_HASH_CONCURRENCY", 2, 1, 8)? as usize,
            public_origin: optional_http_url(&lookup, "PUBLIC_ORIGIN")?,
            yolo_admin_emails: non_empty(&lookup, "YOLO_ADMIN_EMAILS").unwrap_or_default(),
            allow_portal_admin_app_status: yes_no(&lookup, "ALLOW_PORTAL_ADMIN_APP_STATUS"),
            auth_internal_url: optional_http_url(&lookup, "AUTH_INTERNAL_URL")?,
            meilisearch_url: optional_http_url(&lookup, "MEILISEARCH_URL")?,
            meilisearch_master_key,
            meilisearch_query_timeout_ms: number(
                &lookup,
                "MEILISEARCH_TIMEOUT_MS",
                800,
                100,
                10_000,
            )?,
            drawings_renderer_url: optional_http_url(&lookup, "DRAWINGS_RENDERER_URL")?,
            drawings_internal_url: optional_http_url(&lookup, "DRAWINGS_INTERNAL_URL")?,
            drawings_storage_driver: optional_storage_driver(&lookup, "DRAWINGS_STORAGE_DRIVER")?,
            drawings_storage_path: non_empty(&lookup, "DRAWINGS_STORAGE_PATH"),
            drawings_s3_endpoint: optional_http_url(&lookup, "DRAWINGS_S3_ENDPOINT")?,
            drawings_s3_region: non_empty(&lookup, "DRAWINGS_S3_REGION"),
            drawings_s3_bucket: non_empty(&lookup, "DRAWINGS_S3_BUCKET"),
            drawings_s3_access_key_id: non_empty(&lookup, "DRAWINGS_S3_ACCESS_KEY_ID"),
            drawings_s3_secret_access_key: non_empty(&lookup, "DRAWINGS_S3_SECRET_ACCESS_KEY"),
            drawings_s3_force_path_style: true_false(
                &lookup,
                "DRAWINGS_S3_FORCE_PATH_STYLE",
                true,
            )?,
            drawings_max_pdf_mb: number(&lookup, "DRAWINGS_MAX_PDF_MB", 25, 1, 200)?,
            drawings_pdf_compression: on_off(&lookup, "DRAWINGS_PDF_COMPRESSION", true)?,
            drawings_rust_direct_storage: on_off(&lookup, "DRAWINGS_RUST_DIRECT_STORAGE", true)?,
            worker_search_outbox_enabled: on_off(&lookup, "WORKER_SEARCH_OUTBOX_ENABLED", true)?,
            worker_preview_warmer_enabled: on_off(&lookup, "WORKER_PREVIEW_WARMER_ENABLED", true)?,
            worker_housekeeping_enabled: on_off(&lookup, "WORKER_HOUSEKEEPING_ENABLED", true)?,
            search_outbox_poll_ms: number(&lookup, "SEARCH_OUTBOX_POLL_MS", 1_000, 100, 60_000)?,
            search_outbox_batch_size: number(&lookup, "SEARCH_OUTBOX_BATCH_SIZE", 100, 1, 500)?
                as i64,
            preview_warmer_poll_ms: number(&lookup, "PREVIEW_WARMER_POLL_MS", 2_000, 100, 60_000)?,
            preview_warmer_pace_ms: number(&lookup, "PREVIEW_WARMER_PACE_MS", 250, 0, 10_000)?,
            housekeeping_interval_secs: number(
                &lookup,
                "HOUSEKEEPING_INTERVAL_SECS",
                3_600,
                60,
                86_400,
            )?,
            housekeeping_jitter_secs: number(&lookup, "HOUSEKEEPING_JITTER_SECS", 120, 0, 3_600)?,
            housekeeping_batch_limit: number(&lookup, "HOUSEKEEPING_BATCH_LIMIT", 50, 1, 200)?
                as u32,
        })
    }

    pub fn auth_config(&self) -> plant_auth::config::AuthConfig {
        plant_auth::config::AuthConfig::from_values(
            self.public_origin.clone(),
            self.yolo_admin_emails.clone(),
            self.allow_portal_admin_app_status,
        )
    }

    pub fn drawings_max_pdf_bytes(&self) -> u64 {
        self.drawings_max_pdf_mb * 1024 * 1024
    }

    pub fn drawings_storage_config(
        &self,
    ) -> Result<Option<plant_drawings::storage::DrawingsStorageConfig>, String> {
        let driver = match self.drawings_storage_driver.as_deref() {
            Some(d) => d,
            None => {
                if self.drawings_storage_path.is_some() {
                    "fs"
                } else if self.drawings_s3_bucket.is_some() {
                    "s3"
                } else {
                    return Ok(None);
                }
            }
        };
        match driver {
            "fs" => {
                let root = self.drawings_storage_path.as_ref().ok_or_else(|| {
                    "DRAWINGS_STORAGE_PATH wajib diisi untuk driver fs.".to_string()
                })?;
                Ok(Some(plant_drawings::storage::DrawingsStorageConfig::Fs {
                    root: std::path::PathBuf::from(root),
                }))
            }
            "s3" => {
                let endpoint = self.drawings_s3_endpoint.clone().ok_or_else(|| {
                    "DRAWINGS_S3_ENDPOINT wajib diisi untuk driver s3.".to_string()
                })?;
                let bucket = self
                    .drawings_s3_bucket
                    .clone()
                    .ok_or_else(|| "DRAWINGS_S3_BUCKET wajib diisi untuk driver s3.".to_string())?;
                let region = self
                    .drawings_s3_region
                    .clone()
                    .ok_or_else(|| "DRAWINGS_S3_REGION wajib diisi untuk driver s3.".to_string())?;
                let access_key_id = self.drawings_s3_access_key_id.clone().ok_or_else(|| {
                    "DRAWINGS_S3_ACCESS_KEY_ID wajib diisi untuk driver s3.".to_string()
                })?;
                let secret_access_key =
                    self.drawings_s3_secret_access_key.clone().ok_or_else(|| {
                        "DRAWINGS_S3_SECRET_ACCESS_KEY wajib diisi untuk driver s3.".to_string()
                    })?;
                Ok(Some(plant_drawings::storage::DrawingsStorageConfig::S3 {
                    endpoint,
                    region,
                    bucket,
                    access_key_id,
                    secret_access_key,
                    force_path_style: self.drawings_s3_force_path_style,
                }))
            }
            _ => Err("DRAWINGS_STORAGE_DRIVER harus fs atau s3.".to_string()),
        }
    }
}

fn optional_storage_driver<F>(lookup: &F, name: &str) -> Result<Option<String>, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(val) = non_empty(lookup, name) else {
        return Ok(None);
    };
    let lower = val.to_ascii_lowercase();
    if matches!(lower.as_str(), "fs" | "s3") {
        Ok(Some(lower))
    } else {
        Err(format!("{name} harus fs atau s3."))
    }
}

fn true_false<F>(lookup: &F, name: &str, default: bool) -> Result<bool, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(val) = non_empty(lookup, name) else {
        return Ok(default);
    };
    match val.to_ascii_lowercase().as_str() {
        "true" | "1" | "yes" => Ok(true),
        "false" | "0" | "no" => Ok(false),
        _ => Err(format!("{name} harus true atau false.")),
    }
}

fn yes_no<F>(lookup: &F, name: &str) -> bool
where
    F: Fn(&str) -> Option<String>,
{
    non_empty(lookup, name).is_some_and(|v| v.eq_ignore_ascii_case("yes"))
}

fn non_empty<F>(lookup: &F, name: &str) -> Option<String>
where
    F: Fn(&str) -> Option<String>,
{
    lookup(name)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn optional_pg_url<F>(lookup: &F, name: &str) -> Result<Option<String>, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(val) = non_empty(lookup, name) else {
        return Ok(None);
    };
    if val.starts_with("postgresql://") || val.starts_with("postgres://") {
        Ok(Some(val))
    } else {
        Err(format!("{name} harus berupa URL postgres(ql)://."))
    }
}

fn optional_http_url<F>(lookup: &F, name: &str) -> Result<Option<String>, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(val) = non_empty(lookup, name) else {
        return Ok(None);
    };
    if val.starts_with("http://") || val.starts_with("https://") {
        Ok(Some(val.trim_end_matches('/').to_string()))
    } else {
        Err(format!("{name} harus berupa URL http(s)://."))
    }
}

fn on_off<F>(lookup: &F, name: &str, default: bool) -> Result<bool, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(val) = non_empty(lookup, name) else {
        return Ok(default);
    };
    match val.to_ascii_lowercase().as_str() {
        "on" => Ok(true),
        "off" => Ok(false),
        _ => Err(format!("{name} harus on atau off.")),
    }
}

fn number<F>(lookup: &F, name: &str, default: u64, min: u64, max: u64) -> Result<u64, String>
where
    F: Fn(&str) -> Option<String>,
{
    let Some(raw) = lookup(name) else {
        return Ok(default);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(default);
    }
    let parsed: u64 = trimmed
        .parse()
        .map_err(|_| format!("{name} harus berupa bilangan bulat."))?;
    if parsed < min || parsed > max {
        return Err(format!("{name} harus di antara {min} dan {max}."));
    }
    Ok(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    fn cfg(pairs: &[(&str, &str)]) -> Result<Config, String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| ((*k).to_string(), (*v).to_string()))
            .collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }

    #[test]
    fn stateless_defaults_work_with_only_service_token() {
        let c = cfg(&[("SERVICE_TOKEN", TOKEN)]).unwrap();
        assert_eq!(c.drawings_database_url, None);
        assert_eq!(c.consumables_database_url, None);
        assert_eq!(c.compressed_air_database_url, None);
        assert_eq!(c.bag_filter_database_url, None);
        assert_eq!(c.pg_pool_max_connections, 2);
        assert_eq!(c.auth_internal_url, None);
        assert_eq!(c.meilisearch_url, None);
        assert_eq!(c.meilisearch_query_timeout_ms, 800);
        assert_eq!(c.drawings_renderer_url, None);
        assert_eq!(c.drawings_internal_url, None);
        assert!(c.worker_search_outbox_enabled);
        assert!(c.worker_preview_warmer_enabled);
        assert!(c.worker_housekeeping_enabled);
        assert_eq!(c.search_outbox_poll_ms, 1_000);
        assert_eq!(c.search_outbox_batch_size, 100);
        assert_eq!(c.preview_warmer_poll_ms, 2_000);
        assert_eq!(c.preview_warmer_pace_ms, 250);
        assert_eq!(c.housekeeping_interval_secs, 3_600);
        assert_eq!(c.housekeeping_jitter_secs, 120);
        assert_eq!(c.housekeeping_batch_limit, 50);
    }

    #[test]
    fn parses_worker_urls_flags_and_pool_limits() {
        let c = cfg(&[
            ("SERVICE_TOKEN", TOKEN),
            (
                "DRAWINGS_DATABASE_URL",
                "postgresql://plant_drawings:pw@postgres:5432/plant_drawings",
            ),
            (
                "CONSUMABLES_DATABASE_URL",
                "postgres://plant_consumables:pw@postgres:5432/plant_consumables",
            ),
            (
                "COMPRESSED_AIR_DATABASE_URL",
                "postgresql://plant_compressed_air:pw@postgres:5432/plant_compressed_air",
            ),
            (
                "BAG_FILTER_DATABASE_URL",
                "postgresql://plant_bag:pw@postgres:5432/plant_bag_filter",
            ),
            ("PG_POOL_MAX_CONNECTIONS", "3"),
            ("AUTH_INTERNAL_URL", "http://auth:3000/"),
            ("MEILISEARCH_URL", "http://meilisearch:7700/"),
            ("MEILISEARCH_API_KEY", "meili-key"),
            ("MEILISEARCH_TIMEOUT_MS", "1500"),
            ("DRAWINGS_RENDERER_URL", "http://drawings-renderer:8080/"),
            ("DRAWINGS_INTERNAL_URL", "http://drawings:3000/"),
            ("WORKER_SEARCH_OUTBOX_ENABLED", "OFF"),
            ("WORKER_PREVIEW_WARMER_ENABLED", "on"),
            ("WORKER_HOUSEKEEPING_ENABLED", "off"),
            ("HOUSEKEEPING_INTERVAL_SECS", "1800"),
            ("HOUSEKEEPING_JITTER_SECS", "0"),
            ("HOUSEKEEPING_BATCH_LIMIT", "100"),
        ])
        .unwrap();
        assert_eq!(c.pg_pool_max_connections, 3);
        assert_eq!(c.auth_internal_url.as_deref(), Some("http://auth:3000"));
        assert_eq!(
            c.meilisearch_url.as_deref(),
            Some("http://meilisearch:7700")
        );
        assert_eq!(c.meilisearch_master_key.as_deref(), Some("meili-key"));
        assert_eq!(c.meilisearch_query_timeout_ms, 1500);
        assert_eq!(
            c.drawings_renderer_url.as_deref(),
            Some("http://drawings-renderer:8080")
        );
        assert_eq!(
            c.drawings_internal_url.as_deref(),
            Some("http://drawings:3000")
        );
        assert!(!c.worker_search_outbox_enabled);
        assert!(c.worker_preview_warmer_enabled);
        assert!(!c.worker_housekeeping_enabled);
        assert_eq!(c.housekeeping_interval_secs, 1800);
        assert_eq!(c.housekeeping_jitter_secs, 0);
        assert_eq!(c.housekeeping_batch_limit, 100);
    }

    #[test]
    fn rejects_invalid_worker_urls_pool_size_and_flags() {
        assert!(cfg(&[("SERVICE_TOKEN", TOKEN), ("PG_POOL_MAX_CONNECTIONS", "0")]).is_err());
        assert!(cfg(&[("SERVICE_TOKEN", TOKEN), ("PG_POOL_MAX_CONNECTIONS", "6")]).is_err());
        assert!(
            cfg(&[
                ("SERVICE_TOKEN", TOKEN),
                ("DRAWINGS_DATABASE_URL", "mysql://user:pw@host/db"),
            ])
            .is_err()
        );
        assert!(
            cfg(&[
                ("SERVICE_TOKEN", TOKEN),
                ("COMPRESSED_AIR_DATABASE_URL", "http://bad"),
            ])
            .is_err()
        );
        assert!(
            cfg(&[
                ("SERVICE_TOKEN", TOKEN),
                ("BAG_FILTER_DATABASE_URL", "mysql://bad"),
            ])
            .is_err()
        );
        assert!(
            cfg(&[
                ("SERVICE_TOKEN", TOKEN),
                ("AUTH_INTERNAL_URL", "ftp://auth:3000"),
            ])
            .is_err()
        );
        assert!(cfg(&[("SERVICE_TOKEN", TOKEN), ("MEILISEARCH_TIMEOUT_MS", "50"),]).is_err());
        assert!(
            cfg(&[
                ("SERVICE_TOKEN", TOKEN),
                ("MEILISEARCH_URL", "ftp://meili:7700"),
            ])
            .is_err()
        );
        assert!(
            cfg(&[
                ("SERVICE_TOKEN", TOKEN),
                ("WORKER_SEARCH_OUTBOX_ENABLED", "yes"),
            ])
            .is_err()
        );
    }
}
