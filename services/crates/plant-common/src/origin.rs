use axum::http::HeaderMap;

use crate::errors::AppError;

/// Matches `packages/server/src/index.ts:verifyOrigin`:
/// rejects requests when `PUBLIC_ORIGIN` is absent, `Origin` mismatches `PUBLIC_ORIGIN`,
/// or `Sec-Fetch-Site` is `cross-site`.
pub fn verify_origin(headers: &HeaderMap, public_origin: Option<&str>) -> Result<(), AppError> {
    let expected = public_origin
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::forbidden("Origin tidak diizinkan.", "FORBIDDEN"))?;
    let origin = headers
        .get(axum::http::header::ORIGIN)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    let sec_fetch_site = headers
        .get("sec-fetch-site")
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if origin != expected || sec_fetch_site == "cross-site" {
        return Err(AppError::forbidden("Origin tidak diizinkan.", "FORBIDDEN"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::HeaderValue;

    #[test]
    fn allows_matching_origin_and_rejects_mismatch_or_cross_site() {
        let mut h = HeaderMap::new();
        h.insert(
            axum::http::header::ORIGIN,
            HeaderValue::from_static("https://tq-cmms.com"),
        );
        assert!(verify_origin(&h, Some("https://tq-cmms.com")).is_ok());
        assert!(verify_origin(&h, Some("https://other.test")).is_err());
        assert!(verify_origin(&h, None).is_err());

        h.insert("sec-fetch-site", HeaderValue::from_static("cross-site"));
        assert!(verify_origin(&h, Some("https://tq-cmms.com")).is_err());
    }
}
