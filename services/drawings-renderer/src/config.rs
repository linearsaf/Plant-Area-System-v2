// Environment configuration. Invalid values stop startup; secrets are never logged.
use std::path::PathBuf;

#[derive(Clone, Debug)]
pub struct Config {
    pub port: u16,
    pub service_token: String,
    pub pdfium_lib_path: PathBuf,
    pub cache_dir: PathBuf,
    pub pdf_cache_max_bytes: u64,
    pub tile_cache_max_bytes: u64,
    pub memory_cache_max_bytes: u64,
    pub max_pdf_bytes: u64,
    pub max_image_bytes: u64,
    pub max_image_pixels: u64,
    pub max_image_decoded_bytes: u64,
    pub max_json_body_bytes: usize,
    pub webp_quality: f32,
    pub tokio_worker_threads: usize,
    pub encoder_concurrency: usize,
    pub image_concurrency: usize,
    pub image_queue_timeout_ms: u64,
    pub eviction_min_interval_secs: u64,
}

const MIB: u64 = 1024 * 1024;

impl Config {
    pub fn from_env() -> Result<Self, String> {
        Self::from_lookup(|key| std::env::var(key).ok())
    }

    pub fn from_lookup(get: impl Fn(&str) -> Option<String>) -> Result<Self, String> {
        let text = |key: &str, default: &str| {
            get(key)
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty())
                .unwrap_or_else(|| default.to_string())
        };
        let number = |key: &str, default: &str, min: u64, max: u64| -> Result<u64, String> {
            let raw = text(key, default);
            match raw.parse::<u64>() {
                Ok(v) if (min..=max).contains(&v) => Ok(v),
                _ => Err(format!("{key} harus bilangan bulat {min}..={max}.")),
            }
        };
        let service_token = get("SERVICE_TOKEN").unwrap_or_default();
        if service_token.len() < 32 {
            return Err("SERVICE_TOKEN wajib diisi minimal 32 karakter.".into());
        }
        let webp_quality = text("WEBP_QUALITY", "82")
            .parse::<f32>()
            .ok()
            .filter(|q| (1.0..=100.0).contains(q))
            .ok_or("WEBP_QUALITY harus 1..=100.")?;
        let default_workers = std::thread::available_parallelism()
            .map(|n| n.get().clamp(2, 4))
            .unwrap_or(2)
            .to_string();

        Ok(Self {
            port: number("PORT", "8080", 1, 65_535)? as u16,
            service_token,
            pdfium_lib_path: text("PDFIUM_LIB_PATH", "/usr/local/lib/libpdfium.so").into(),
            cache_dir: text("CACHE_DIR", "/var/cache/drawings-renderer").into(),
            pdf_cache_max_bytes: number("PDF_CACHE_MAX_MB", "128", 1, 100_000)? * MIB,
            tile_cache_max_bytes: number("TILE_CACHE_MAX_MB", "300", 1, 100_000)? * MIB,
            memory_cache_max_bytes: number("MEMORY_CACHE_MAX_MB", "32", 1, 256)? * MIB,
            max_pdf_bytes: number("MAX_PDF_BYTES", "31457280", 1024, 1024 * MIB)?,
            max_image_bytes: number("MAX_IMAGE_BYTES", "26214400", 1024, 100 * MIB)?,
            max_image_pixels: number("MAX_IMAGE_PIXELS", "120000000", 10_000, 250_000_000)?,
            max_image_decoded_bytes: number(
                "MAX_IMAGE_DECODED_BYTES",
                "167772160",
                4 * MIB,
                1024 * MIB,
            )?,
            max_json_body_bytes: number("MAX_JSON_BODY_BYTES", "65536", 1024, 10_485_760)? as usize,
            webp_quality,
            tokio_worker_threads: number("TOKIO_WORKER_THREADS", &default_workers, 1, 32)? as usize,
            encoder_concurrency: number("ENCODER_CONCURRENCY", "2", 1, 16)? as usize,
            image_concurrency: number("IMAGE_CONCURRENCY", "1", 1, 8)? as usize,
            image_queue_timeout_ms: number("IMAGE_QUEUE_TIMEOUT_MS", "15000", 100, 120_000)?,
            eviction_min_interval_secs: number("EVICTION_MIN_INTERVAL_SECS", "15", 1, 3600)?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn config(pairs: &[(&str, &str)]) -> Result<Config, String> {
        let map: HashMap<String, String> = pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }
    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn defaults_follow_the_prd() {
        let c = config(&[("SERVICE_TOKEN", TOKEN)]).unwrap();
        assert_eq!(c.port, 8080);
        assert_eq!(c.pdf_cache_max_bytes, 128 * MIB);
        assert_eq!(c.tile_cache_max_bytes, 300 * MIB);
        assert_eq!(c.memory_cache_max_bytes, 32 * MIB);
        assert_eq!(c.max_pdf_bytes, 31_457_280);
        assert_eq!(c.max_image_bytes, 26_214_400);
        assert_eq!(c.max_image_pixels, 120_000_000);
        assert_eq!(c.max_image_decoded_bytes, 167_772_160);
        assert_eq!(c.max_json_body_bytes, 65_536);
        assert_eq!(c.webp_quality, 82.0);
        assert!((1..=32).contains(&c.tokio_worker_threads));
        assert_eq!(c.encoder_concurrency, 2);
        assert_eq!(c.image_concurrency, 1);
        assert_eq!(c.image_queue_timeout_ms, 15_000);
        assert_eq!(c.eviction_min_interval_secs, 15);
        assert_eq!(c.cache_dir, PathBuf::from("/var/cache/drawings-renderer"));
    }

    #[test]
    fn accepts_custom_runtime_and_cache_settings() {
        let c = config(&[
            ("SERVICE_TOKEN", TOKEN),
            ("TOKIO_WORKER_THREADS", "4"),
            ("MEMORY_CACHE_MAX_MB", "48"),
            ("ENCODER_CONCURRENCY", "3"),
            ("MAX_IMAGE_BYTES", "10485760"),
            ("MAX_IMAGE_PIXELS", "50000000"),
            ("MAX_IMAGE_DECODED_BYTES", "134217728"),
            ("IMAGE_CONCURRENCY", "2"),
            ("IMAGE_QUEUE_TIMEOUT_MS", "5000"),
            ("MAX_JSON_BODY_BYTES", "131072"),
            ("EVICTION_MIN_INTERVAL_SECS", "30"),
        ])
        .unwrap();
        assert_eq!(c.tokio_worker_threads, 4);
        assert_eq!(c.memory_cache_max_bytes, 48 * MIB);
        assert_eq!(c.encoder_concurrency, 3);
        assert_eq!(c.max_image_bytes, 10_485_760);
        assert_eq!(c.max_image_pixels, 50_000_000);
        assert_eq!(c.max_image_decoded_bytes, 134_217_728);
        assert_eq!(c.image_concurrency, 2);
        assert_eq!(c.image_queue_timeout_ms, 5_000);
        assert_eq!(c.max_json_body_bytes, 131_072);
        assert_eq!(c.eviction_min_interval_secs, 30);
    }

    #[test]
    fn rejects_missing_or_short_token_and_bad_numbers() {
        assert!(config(&[]).is_err());
        assert!(config(&[("SERVICE_TOKEN", "short")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("WEBP_QUALITY", "0")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("PORT", "x")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("PDF_CACHE_MAX_MB", "0")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("MEMORY_CACHE_MAX_MB", "512")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("TOKIO_WORKER_THREADS", "0")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("ENCODER_CONCURRENCY", "99")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("MAX_IMAGE_BYTES", "100")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("MAX_IMAGE_PIXELS", "100")]).is_err());
        assert!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("MAX_IMAGE_DECODED_BYTES", "1024")
            ])
            .is_err()
        );
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("IMAGE_CONCURRENCY", "0")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("IMAGE_QUEUE_TIMEOUT_MS", "10")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("MAX_JSON_BODY_BYTES", "100")]).is_err());
        assert!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("EVICTION_MIN_INTERVAL_SECS", "0")
            ])
            .is_err()
        );
    }
}
