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
        })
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
