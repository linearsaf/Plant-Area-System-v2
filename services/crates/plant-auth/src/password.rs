use std::sync::Arc;
use std::time::Duration;

use argon2::Argon2;
use argon2::password_hash::rand_core::OsRng;
use argon2::password_hash::{PasswordHash, PasswordHasher, PasswordVerifier, SaltString};
use plant_common::errors::AppError;
use scrypt::{Params as ScryptParams, scrypt};
use subtle::ConstantTimeEq;
use tokio::sync::Semaphore;
use unicode_normalization::UnicodeNormalization;

const AUTH_SLOT_WAIT: Duration = Duration::from_secs(2);

/// Result of verifying a plaintext password against a stored `accounts.password` value.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum VerifyOutcome {
    /// Password matched a current Argon2id PHC hash.
    ValidCurrent,
    /// Password matched a legacy Better Auth scrypt hash; caller should rehash to Argon2id.
    ValidNeedsUpgrade,
    /// Password did not match or stored hash was malformed.
    Invalid,
}

/// Synchronously hashes a password using Argon2id (OWASP default: m=19456 KiB, t=2, p=1).
pub fn hash_password_sync(password: &str) -> Result<String, AppError> {
    let salt = SaltString::generate(&mut OsRng);
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|h| h.to_string())
        .map_err(|_| AppError::internal("Gagal mengamankan password."))
}

/// Synchronously verifies a password against either:
/// 1. Current Argon2id PHC format (`$argon2id$...`)
/// 2. Legacy Better Auth scrypt format (`<32-char-hex-salt>:<128-char-hex-key>`),
///    where Better Auth normalizes the password with Unicode NFKC and passes the
///    32-byte UTF-8 hex salt string (NOT hex-decoded bytes) with `N=16384 (log_n=14), r=16, p=1, dkLen=64`.
pub fn verify_password_sync(password: &str, stored: &str) -> VerifyOutcome {
    if stored.starts_with("$argon2") {
        let Ok(parsed) = PasswordHash::new(stored) else {
            return VerifyOutcome::Invalid;
        };
        return if Argon2::default()
            .verify_password(password.as_bytes(), &parsed)
            .is_ok()
        {
            VerifyOutcome::ValidCurrent
        } else {
            VerifyOutcome::Invalid
        };
    }

    let Some((salt_hex, key_hex)) = stored.split_once(':') else {
        return VerifyOutcome::Invalid;
    };
    if salt_hex.len() != 32
        || key_hex.len() != 128
        || !salt_hex.bytes().all(|b| b.is_ascii_hexdigit())
    {
        return VerifyOutcome::Invalid;
    }
    let Ok(expected_key) = hex::decode(key_hex) else {
        return VerifyOutcome::Invalid;
    };
    if expected_key.len() != 64 {
        return VerifyOutcome::Invalid;
    }

    let normalized: String = password.nfkc().collect();
    let Ok(params) = ScryptParams::new(14, 16, 1, 64) else {
        return VerifyOutcome::Invalid;
    };
    let mut derived = [0u8; 64];
    if scrypt(
        normalized.as_bytes(),
        salt_hex.as_bytes(),
        &params,
        &mut derived,
    )
    .is_err()
    {
        return VerifyOutcome::Invalid;
    }
    if bool::from(derived.ct_eq(&expected_key)) {
        VerifyOutcome::ValidNeedsUpgrade
    } else {
        VerifyOutcome::Invalid
    }
}

async fn run_password_job<T: Send + 'static>(
    slots: &Arc<Semaphore>,
    wait: Duration,
    failure: &'static str,
    job: impl FnOnce() -> Result<T, AppError> + Send + 'static,
) -> Result<T, AppError> {
    let busy = || AppError::unavailable("Layanan autentikasi sibuk.", "AUTH_BUSY");
    let permit = tokio::time::timeout(wait, slots.clone().acquire_owned())
        .await
        .map_err(|_| busy())?
        .map_err(|_| busy())?;
    tokio::task::spawn_blocking(move || {
        // Blocking work keeps its slot even if the request is cancelled.
        let _permit = permit;
        job()
    })
    .await
    .map_err(|_| AppError::internal(failure))?
}

/// Runs `hash_password_sync` in the bounded blocking pool.
pub async fn hash_password(slots: &Arc<Semaphore>, password: String) -> Result<String, AppError> {
    run_password_job(
        slots,
        AUTH_SLOT_WAIT,
        "Gagal memproses password.",
        move || hash_password_sync(&password),
    )
    .await
}

/// Runs `verify_password_sync` inside `spawn_blocking`, bounded by `slots` (default 2 -> max 64 MiB scrypt).
pub async fn verify_password(
    slots: &Arc<Semaphore>,
    password: String,
    stored: Option<String>,
) -> Result<VerifyOutcome, AppError> {
    run_password_job(
        slots,
        AUTH_SLOT_WAIT,
        "Gagal memverifikasi password.",
        move || match stored {
            Some(stored) => Ok(verify_password_sync(&password, &stored)),
            None => {
                // Keep absent or disabled accounts on the same bounded password path.
                hash_password_sync(&password)?;
                Ok(VerifyOutcome::Invalid)
            }
        },
    )
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn login_with_or_without_a_stored_password_gets_the_same_busy_error() {
        let slots = Arc::new(Semaphore::new(1));
        let stored = hash_password_sync("fixture password").unwrap();
        let held = slots.clone().acquire_owned().await.unwrap();
        let (known, unknown) = tokio::join!(
            verify_password(&slots, "wrong password".into(), Some(stored)),
            verify_password(&slots, "wrong password".into(), None),
        );
        let known = known.unwrap_err();
        let unknown = unknown.unwrap_err();
        assert_eq!(known.status_and_code().1, "AUTH_BUSY");
        assert_eq!(known.status_and_code(), unknown.status_and_code());
        assert_eq!(known.to_string(), unknown.to_string());
        drop(held);
        assert_eq!(
            verify_password(&slots, "wrong password".into(), None)
                .await
                .unwrap(),
            VerifyOutcome::Invalid
        );
    }

    #[tokio::test]
    async fn cancelled_request_keeps_its_slot_until_blocking_work_finishes() {
        let slots = Arc::new(Semaphore::new(1));
        let worker_slots = slots.clone();
        let (started, running) = tokio::sync::oneshot::channel();
        let (release, finish) = std::sync::mpsc::channel();
        let request = tokio::spawn(async move {
            run_password_job(&worker_slots, AUTH_SLOT_WAIT, "test", move || {
                started.send(()).unwrap();
                let _ = finish.recv();
                Ok(())
            })
            .await
        });
        running.await.unwrap();
        request.abort();
        assert!(request.await.unwrap_err().is_cancelled());

        let err = run_password_job(&slots, Duration::from_millis(10), "test", || Ok(()))
            .await
            .unwrap_err();
        assert_eq!(err.status_and_code().1, "AUTH_BUSY");
        release.send(()).unwrap();
        assert!(
            run_password_job(&slots, AUTH_SLOT_WAIT, "test", || Ok(()))
                .await
                .is_ok()
        );
    }

    fn make_better_auth_scrypt_hash(password: &str, salt_hex: &str) -> String {
        let normalized: String = password.nfkc().collect();
        let params = ScryptParams::new(14, 16, 1, 64).unwrap();
        let mut out = [0u8; 64];
        scrypt(
            normalized.as_bytes(),
            salt_hex.as_bytes(),
            &params,
            &mut out,
        )
        .unwrap();
        format!("{salt_hex}:{}", hex::encode(out))
    }

    #[test]
    fn argon2id_roundtrip_verifies_as_current() {
        let hash = hash_password_sync("Correct-Horse-Battery-2026!").unwrap();
        assert!(hash.starts_with("$argon2id$"));
        assert_eq!(
            verify_password_sync("Correct-Horse-Battery-2026!", &hash),
            VerifyOutcome::ValidCurrent
        );
        assert_eq!(
            verify_password_sync("Wrong-Password-2026!", &hash),
            VerifyOutcome::Invalid
        );
    }

    #[test]
    fn legacy_better_auth_scrypt_verifies_with_nfkc_and_utf8_hex_salt() {
        let salt = "0123456789abcdef0123456789abcdef";
        // Fullwidth 'Ａ' (U+FF21) normalizes under NFKC to ASCII 'A'.
        let legacy_hash = make_better_auth_scrypt_hash("PlantA-2026-Secret", salt);
        assert_eq!(
            verify_password_sync("PlantA-2026-Secret", &legacy_hash),
            VerifyOutcome::ValidNeedsUpgrade
        );
        assert_eq!(
            verify_password_sync("Plant\u{FF21}-2026-Secret", &legacy_hash),
            VerifyOutcome::ValidNeedsUpgrade
        );
        assert_eq!(
            verify_password_sync("wrong-password", &legacy_hash),
            VerifyOutcome::Invalid
        );
        assert_eq!(
            verify_password_sync("PlantA-2026-Secret", "malformed"),
            VerifyOutcome::Invalid
        );
    }
}
