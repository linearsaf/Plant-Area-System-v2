use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use rand::RngCore;
use sha2::{Digest, Sha256};

/// Session cookie name for native Rust authentication.
pub const SESSION_COOKIE_NAME: &str = "plant_session";

/// Fixed 8-hour absolute session TTL (matches `packages/auth-core/src/auth.ts`: `expiresIn: 8 * 60 * 60`,
/// `disableSessionRefresh: true`).
pub const SESSION_TTL_SECS: i64 = 8 * 60 * 60;

/// Generates a cryptographically random 32-byte opaque token encoded as URL-safe base64 (43 chars).
pub fn generate_session_token() -> String {
    let mut raw = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut raw);
    URL_SAFE_NO_PAD.encode(raw)
}

/// Computes lowercase hex SHA-256 of the raw session token for storage in `sessions.token`.
/// Lowercase hex stays deterministic and collision-resistant under the existing `public.plant_ci` collation.
pub fn hash_session_token(raw_token: &str) -> String {
    let digest = Sha256::digest(raw_token.as_bytes());
    hex::encode(digest)
}

/// Extracts `plant_session` cookie value from a raw HTTP `Cookie` header.
pub fn extract_session_cookie(cookie_header: &str) -> Option<&str> {
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        let Some((name, val)) = trimmed.split_once('=') else {
            continue;
        };
        if name.trim() == SESSION_COOKIE_NAME {
            let val = val.trim();
            if !val.is_empty() && val.len() <= 256 {
                return Some(val);
            }
        }
    }
    None
}

/// Builds a `Set-Cookie` header value with fixed 8h Max-Age, HttpOnly, SameSite=Lax, Path=/.
pub fn build_session_set_cookie(raw_token: &str, secure: bool) -> String {
    if secure {
        format!(
            "{SESSION_COOKIE_NAME}={raw_token}; Max-Age={SESSION_TTL_SECS}; Path=/; HttpOnly; SameSite=Lax; Secure"
        )
    } else {
        format!(
            "{SESSION_COOKIE_NAME}={raw_token}; Max-Age={SESSION_TTL_SECS}; Path=/; HttpOnly; SameSite=Lax"
        )
    }
}

/// Builds a `Set-Cookie` header that expires/clears the session cookie immediately.
pub fn build_session_clear_cookie(secure: bool) -> String {
    if secure {
        format!("{SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax; Secure")
    } else {
        format!("{SESSION_COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; SameSite=Lax")
    }
}

/// Mirrors `packages/contracts/src/index.ts:safeReturnTo`.
pub fn safe_return_to(value: Option<&str>) -> String {
    let Some(raw) = value else {
        return "/".to_string();
    };
    if !raw.starts_with('/')
        || raw.starts_with("//")
        || raw.contains('\\')
        || raw.contains('\r')
        || raw.contains('\n')
    {
        return "/".to_string();
    }
    let normalized = normalize_path_prefix(raw);
    if normalized.starts_with("//")
        || normalized == "/auth"
        || normalized.starts_with("/auth/")
        || normalized.starts_with("/auth?")
        || normalized.starts_with("/auth#")
    {
        return "/".to_string();
    }
    normalized
}

fn normalize_path_prefix(raw: &str) -> String {
    let (path_part, rest) = match raw.find(['?', '#']) {
        Some(idx) => (&raw[..idx], &raw[idx..]),
        None => (raw, ""),
    };
    let mut segments: Vec<&str> = Vec::new();
    let trailing_slash = path_part.ends_with('/') && path_part.len() > 1;
    for seg in path_part.split('/') {
        match seg {
            "" | "." => continue,
            ".." => {
                segments.pop();
            }
            other => segments.push(other),
        }
    }
    let mut out = if segments.is_empty() {
        "/".to_string()
    } else {
        let mut s = String::with_capacity(path_part.len() + rest.len());
        for seg in segments {
            s.push('/');
            s.push_str(seg);
        }
        if trailing_slash {
            s.push('/');
        }
        s
    };
    out.push_str(rest);
    out
}

/// Percent-encodes a `returnTo` query parameter value matching JS `encodeURIComponent`.
pub fn encode_uri_component(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 16);
    for b in input.bytes() {
        let unreserved = b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            );
        if unreserved {
            out.push(b as char);
        } else {
            out.push('%');
            let hi = b >> 4;
            let lo = b & 0x0f;
            out.push(hex_upper(hi));
            out.push(hex_upper(lo));
        }
    }
    out
}

fn hex_upper(nibble: u8) -> char {
    match nibble {
        0..=9 => (b'0' + nibble) as char,
        10..=15 => (b'A' + (nibble - 10)) as char,
        _ => '0',
    }
}

pub fn login_redirect_path(original_uri: Option<&str>) -> String {
    let target = safe_return_to(original_uri);
    format!("/auth/login?returnTo={}", encode_uri_component(&target))
}

pub fn password_change_path(original_uri: Option<&str>) -> String {
    let target = safe_return_to(original_uri);
    if target == "/" {
        "/auth/change-password".to_string()
    } else {
        format!(
            "/auth/change-password?returnTo={}",
            encode_uri_component(&target)
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_unique_tokens_and_deterministic_sha256_hashes() {
        let a = generate_session_token();
        let b = generate_session_token();
        assert_ne!(a, b);
        assert_eq!(a.len(), 43);
        let h = hash_session_token(&a);
        assert_eq!(h.len(), 64);
        assert_eq!(h, hash_session_token(&a));
        assert!(h.bytes().all(|c| matches!(c, b'0'..=b'9' | b'a'..=b'f')));
    }

    #[test]
    fn extracts_cookie_and_validates_safe_return_to() {
        assert_eq!(
            extract_session_cookie("theme=dark; plant_session=abc123; foo=bar"),
            Some("abc123")
        );
        assert_eq!(extract_session_cookie("theme=dark"), None);

        assert_eq!(
            safe_return_to(Some("/bag-filter/equipment/561-bf1?tab=history&search=bag")),
            "/bag-filter/equipment/561-bf1?tab=history&search=bag"
        );
        assert_eq!(safe_return_to(Some("//evil.test")), "/");
        assert_eq!(safe_return_to(Some("/.//evil.test")), "/evil.test");
        assert_eq!(safe_return_to(Some("/auth/change-password")), "/");
        assert_eq!(safe_return_to(Some("/auth/login?x=1")), "/");
        assert_eq!(
            login_redirect_path(Some("/bag-filter/equipment/561-bf1?tab=history&search=bag")),
            "/auth/login?returnTo=%2Fbag-filter%2Fequipment%2F561-bf1%3Ftab%3Dhistory%26search%3Dbag"
        );
        assert_eq!(password_change_path(Some("/")), "/auth/change-password");
        assert_eq!(
            password_change_path(Some("/drawings")),
            "/auth/change-password?returnTo=%2Fdrawings"
        );
    }
}
