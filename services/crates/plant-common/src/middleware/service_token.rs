// Service-token guard for /internal/* and shared input validators.
use axum::{
    extract::{Request, State},
    middleware::Next,
    response::Response,
};
use subtle::ConstantTimeEq;

use crate::errors::AppError;

pub const TOKEN_HEADER: &str = "x-plant-service-token";

pub trait HasServiceToken {
    fn service_token(&self) -> &str;
}

/// Constant-time comparison; a length mismatch is rejected without leaking where bytes differ.
pub fn token_matches(expected: &[u8], actual: &[u8]) -> bool {
    expected.len() >= 32 && bool::from(expected.ct_eq(actual))
}

pub async fn require_token<S>(
    State(state): State<S>,
    request: Request,
    next: Next,
) -> Result<Response, AppError>
where
    S: HasServiceToken + Clone + Send + Sync + 'static,
{
    let actual = request
        .headers()
        .get(TOKEN_HEADER)
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    if !token_matches(state.service_token().as_bytes(), actual) {
        return Err(AppError::Unauthorized);
    }
    Ok(next.run(request).await)
}

/// Same constant-time service-token check, returning 403 Forbidden to match `@plant/server:verifyInternal`.
pub async fn require_token_forbidden<S>(
    State(state): State<S>,
    request: Request,
    next: Next,
) -> Result<Response, AppError>
where
    S: HasServiceToken + Clone + Send + Sync + 'static,
{
    let actual = request
        .headers()
        .get(TOKEN_HEADER)
        .map(|v| v.as_bytes())
        .unwrap_or_default();
    if !token_matches(state.service_token().as_bytes(), actual) {
        return Err(AppError::forbidden("Akses internal ditolak.", "FORBIDDEN"));
    }
    Ok(next.run(request).await)
}

/// Exactly 64 lowercase hex characters; checked before any path is built from the value.
pub fn valid_sha256(value: &str) -> bool {
    value.len() == 64
        && value
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn token_comparison() {
        let token = b"0123456789abcdef0123456789abcdef";
        assert!(token_matches(token, token));
        assert!(!token_matches(token, b"0123456789abcdef0123456789abcdeX"));
        assert!(!token_matches(token, b""));
        assert!(!token_matches(token, b"0123456789abcdef"));
        // A short configured token never authorizes, even when it matches.
        assert!(!token_matches(b"short", b"short"));
    }

    #[test]
    fn sha256_validation() {
        assert!(valid_sha256(&"a".repeat(64)));
        assert!(valid_sha256(
            "e1c3ce6e270cb5e0c20816b379ad9f2c1309972697c505f508de92bf5e7d6659"
        ));
        assert!(!valid_sha256(&"A".repeat(64)));
        assert!(!valid_sha256(&"a".repeat(63)));
        assert!(!valid_sha256(&"a".repeat(65)));
        assert!(!valid_sha256(&format!("../{}", "a".repeat(61))));
        assert!(!valid_sha256(&"g".repeat(64)));
    }
}
