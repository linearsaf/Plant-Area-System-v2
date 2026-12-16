// Environment configuration. Invalid values stop startup; secrets are never logged.
use std::path::PathBuf;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StorageConfig {
    Fs {
        root: PathBuf,
    },
    S3 {
        endpoint: String,
        region: String,
        bucket: String,
        access_key_id: String,
        secret_access_key: String,
        force_path_style: bool,
    },
}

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
    pub pdf_pipeline_concurrency: usize,
    pub pdf_pipeline_queue_timeout_ms: u64,
    pub heavy_media_concurrency: usize,
    pub pdf_qpdf_timeout_ms: u64,
    pub qpdf_bin: String,
    pub eviction_min_interval_secs: u64,
    pub storage: Option<StorageConfig>,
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
        let storage = parse_storage_config(&get)?;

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
            pdf_pipeline_concurrency: number("PDF_PIPELINE_CONCURRENCY", "1", 1, 4)? as usize,
            pdf_pipeline_queue_timeout_ms: number(
                "PDF_PIPELINE_QUEUE_TIMEOUT_MS",
                "20000",
                100,
                120_000,
            )?,
            heavy_media_concurrency: number("HEAVY_MEDIA_CONCURRENCY", "1", 1, 4)? as usize,
            pdf_qpdf_timeout_ms: number("PDF_QPDF_TIMEOUT_MS", "20000", 1000, 120_000)?,
            qpdf_bin: text("QPDF_BIN", "qpdf"),
            eviction_min_interval_secs: number("EVICTION_MIN_INTERVAL_SECS", "15", 1, 3600)?,
            storage,
        })
    }
}

fn parse_storage_config(
    get: &impl Fn(&str) -> Option<String>,
) -> Result<Option<StorageConfig>, String> {
    let trimmed = |key: &str| {
        get(key)
            .map(|v| v.trim().to_string())
            .filter(|v| !v.is_empty())
    };
    let Some(driver) = trimmed("DRAWINGS_STORAGE_DRIVER").map(|d| d.to_ascii_lowercase()) else {
        return Ok(None);
    };
    match driver.as_str() {
        "none" => Ok(None),
        "fs" => {
            let root = trimmed("DRAWINGS_STORAGE_PATH").unwrap_or_else(|| "/data/drawings".into());
            Ok(Some(StorageConfig::Fs {
                root: PathBuf::from(root),
            }))
        }
        "s3" => {
            let endpoint = trimmed("DRAWINGS_S3_ENDPOINT")
                .ok_or("DRAWINGS_S3_ENDPOINT wajib diisi untuk driver s3.")?;
            if !(endpoint.starts_with("http://") || endpoint.starts_with("https://")) {
                return Err("DRAWINGS_S3_ENDPOINT harus URL http(s).".into());
            }
            let endpoint = endpoint.trim_end_matches('/').to_string();
            let region = trimmed("DRAWINGS_S3_REGION")
                .ok_or("DRAWINGS_S3_REGION wajib diisi untuk driver s3.")?;
            let bucket = trimmed("DRAWINGS_S3_BUCKET")
                .ok_or("DRAWINGS_S3_BUCKET wajib diisi untuk driver s3.")?;
            let access_key_id = trimmed("DRAWINGS_RENDERER_S3_ACCESS_KEY_ID")
                .or_else(|| trimmed("DRAWINGS_S3_ACCESS_KEY_ID"))
                .ok_or("Kredensial S3 access key untuk renderer wajib diisi.")?;
            let secret_access_key = trimmed("DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY")
                .or_else(|| trimmed("DRAWINGS_S3_SECRET_ACCESS_KEY"))
                .ok_or("Kredensial S3 secret key untuk renderer wajib diisi.")?;
            let force_path_style = match trimmed("DRAWINGS_S3_FORCE_PATH_STYLE")
                .map(|v| v.to_ascii_lowercase())
                .as_deref()
            {
                None | Some("true") => true,
                Some("false") => false,
                _ => return Err("DRAWINGS_S3_FORCE_PATH_STYLE harus true atau false.".into()),
            };
            Ok(Some(StorageConfig::S3 {
                endpoint,
                region,
                bucket,
                access_key_id,
                secret_access_key,
                force_path_style,
            }))
        }
        _ => Err("DRAWINGS_STORAGE_DRIVER harus fs, s3, atau none.".into()),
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
        assert_eq!(c.pdf_pipeline_concurrency, 1);
        assert_eq!(c.pdf_pipeline_queue_timeout_ms, 20_000);
        assert_eq!(c.heavy_media_concurrency, 1);
        assert_eq!(c.pdf_qpdf_timeout_ms, 20_000);
        assert_eq!(c.qpdf_bin, "qpdf");
        assert_eq!(c.eviction_min_interval_secs, 15);
        assert_eq!(c.cache_dir, PathBuf::from("/var/cache/drawings-renderer"));
        assert_eq!(c.storage, None);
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
            ("PDF_PIPELINE_CONCURRENCY", "2"),
            ("PDF_PIPELINE_QUEUE_TIMEOUT_MS", "7000"),
            ("HEAVY_MEDIA_CONCURRENCY", "2"),
            ("PDF_QPDF_TIMEOUT_MS", "9000"),
            ("QPDF_BIN", "/usr/bin/qpdf"),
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
        assert_eq!(c.pdf_pipeline_concurrency, 2);
        assert_eq!(c.pdf_pipeline_queue_timeout_ms, 7_000);
        assert_eq!(c.heavy_media_concurrency, 2);
        assert_eq!(c.pdf_qpdf_timeout_ms, 9_000);
        assert_eq!(c.qpdf_bin, "/usr/bin/qpdf");
        assert_eq!(c.max_json_body_bytes, 131_072);
        assert_eq!(c.eviction_min_interval_secs, 30);
    }

    #[test]
    fn parses_fs_s3_and_disabled_origin_storage_config() {
        assert_eq!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("DRAWINGS_STORAGE_DRIVER", "none")
            ])
            .unwrap()
            .storage,
            None
        );
        assert_eq!(
            config(&[("SERVICE_TOKEN", TOKEN), ("DRAWINGS_STORAGE_DRIVER", "fs")])
                .unwrap()
                .storage,
            Some(StorageConfig::Fs {
                root: PathBuf::from("/data/drawings")
            })
        );
        assert_eq!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("DRAWINGS_STORAGE_DRIVER", "fs"),
                ("DRAWINGS_STORAGE_PATH", "/mnt/drawings"),
            ])
            .unwrap()
            .storage,
            Some(StorageConfig::Fs {
                root: PathBuf::from("/mnt/drawings")
            })
        );

        let s3 = config(&[
            ("SERVICE_TOKEN", TOKEN),
            ("DRAWINGS_STORAGE_DRIVER", "s3"),
            ("DRAWINGS_S3_ENDPOINT", "https://s3.example.test/"),
            ("DRAWINGS_S3_REGION", "auto"),
            ("DRAWINGS_S3_BUCKET", "plant-drawings"),
            ("DRAWINGS_S3_ACCESS_KEY_ID", "rw-ak"),
            ("DRAWINGS_S3_SECRET_ACCESS_KEY", "rw-sk"),
            ("DRAWINGS_RENDERER_S3_ACCESS_KEY_ID", "ro-ak"),
            ("DRAWINGS_RENDERER_S3_SECRET_ACCESS_KEY", "ro-sk"),
            ("DRAWINGS_S3_FORCE_PATH_STYLE", "false"),
        ])
        .unwrap();
        assert_eq!(
            s3.storage,
            Some(StorageConfig::S3 {
                endpoint: "https://s3.example.test".into(),
                region: "auto".into(),
                bucket: "plant-drawings".into(),
                access_key_id: "ro-ak".into(),
                secret_access_key: "ro-sk".into(),
                force_path_style: false,
            })
        );

        let s3_fallback = config(&[
            ("SERVICE_TOKEN", TOKEN),
            ("DRAWINGS_STORAGE_DRIVER", "s3"),
            ("DRAWINGS_S3_ENDPOINT", "http://minio:9000"),
            ("DRAWINGS_S3_REGION", "us-east-1"),
            ("DRAWINGS_S3_BUCKET", "plant"),
            ("DRAWINGS_S3_ACCESS_KEY_ID", "shared-ak"),
            ("DRAWINGS_S3_SECRET_ACCESS_KEY", "shared-sk"),
        ])
        .unwrap();
        assert_eq!(
            s3_fallback.storage,
            Some(StorageConfig::S3 {
                endpoint: "http://minio:9000".into(),
                region: "us-east-1".into(),
                bucket: "plant".into(),
                access_key_id: "shared-ak".into(),
                secret_access_key: "shared-sk".into(),
                force_path_style: true,
            })
        );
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
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("PDF_PIPELINE_CONCURRENCY", "0")]).is_err());
        assert!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("PDF_PIPELINE_QUEUE_TIMEOUT_MS", "10")
            ])
            .is_err()
        );
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("PDF_QPDF_TIMEOUT_MS", "100")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("MAX_JSON_BODY_BYTES", "100")]).is_err());
        assert!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("EVICTION_MIN_INTERVAL_SECS", "0")
            ])
            .is_err()
        );
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("HEAVY_MEDIA_CONCURRENCY", "0")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("HEAVY_MEDIA_CONCURRENCY", "9")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("DRAWINGS_STORAGE_DRIVER", "gcs")]).is_err());
        assert!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("DRAWINGS_STORAGE_DRIVER", "s3"),
                ("DRAWINGS_S3_ENDPOINT", "ftp://bad"),
                ("DRAWINGS_S3_REGION", "auto"),
                ("DRAWINGS_S3_BUCKET", "b"),
                ("DRAWINGS_S3_ACCESS_KEY_ID", "a"),
                ("DRAWINGS_S3_SECRET_ACCESS_KEY", "s"),
            ])
            .is_err()
        );
        assert!(
            config(&[
                ("SERVICE_TOKEN", TOKEN),
                ("DRAWINGS_STORAGE_DRIVER", "s3"),
                ("DRAWINGS_S3_ENDPOINT", "https://s3.test"),
            ])
            .is_err()
        );
    }
}
