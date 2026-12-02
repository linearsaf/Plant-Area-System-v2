// Environment configuration (PRD §5.4). Invalid values stop startup; secrets are never logged.
use std::path::PathBuf;

#[derive(Clone)]
pub struct Config {
    pub port: u16,
    pub service_token: String,
    pub pdfium_lib_path: PathBuf,
    pub cache_dir: PathBuf,
    pub pdf_cache_max_bytes: u64,
    pub tile_cache_max_bytes: u64,
    pub max_pdf_bytes: u64,
    pub webp_quality: f32,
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
        Ok(Self {
            port: number("PORT", "8080", 1, 65_535)? as u16,
            service_token,
            pdfium_lib_path: text("PDFIUM_LIB_PATH", "/usr/local/lib/libpdfium.so").into(),
            cache_dir: text("CACHE_DIR", "/var/cache/drawings-renderer").into(),
            pdf_cache_max_bytes: number("PDF_CACHE_MAX_MB", "128", 1, 100_000)? * MIB,
            tile_cache_max_bytes: number("TILE_CACHE_MAX_MB", "300", 1, 100_000)? * MIB,
            max_pdf_bytes: number("MAX_PDF_BYTES", "31457280", 1024, 1024 * MIB)?,
            webp_quality,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    fn config(pairs: &[(&str, &str)]) -> Result<Config, String> {
        let map: HashMap<String, String> =
            pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect();
        Config::from_lookup(|k| map.get(k).cloned())
    }
    const TOKEN: &str = "0123456789abcdef0123456789abcdef";

    #[test]
    fn defaults_follow_the_prd() {
        let c = config(&[("SERVICE_TOKEN", TOKEN)]).unwrap();
        assert_eq!(c.port, 8080);
        assert_eq!(c.pdf_cache_max_bytes, 128 * MIB);
        assert_eq!(c.tile_cache_max_bytes, 300 * MIB);
        assert_eq!(c.max_pdf_bytes, 31_457_280);
        assert_eq!(c.webp_quality, 82.0);
        assert_eq!(c.cache_dir, PathBuf::from("/var/cache/drawings-renderer"));
    }

    #[test]
    fn rejects_missing_or_short_token_and_bad_numbers() {
        assert!(config(&[]).is_err());
        assert!(config(&[("SERVICE_TOKEN", "short")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("WEBP_QUALITY", "0")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("PORT", "x")]).is_err());
        assert!(config(&[("SERVICE_TOKEN", TOKEN), ("PDF_CACHE_MAX_MB", "0")]).is_err());
    }
}
