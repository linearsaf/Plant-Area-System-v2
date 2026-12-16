// Strictly read-only origin storage wrapper (object_store: fs or s3 via rustls).
use std::path::PathBuf;
use std::pin::Pin;
use std::sync::Arc;

use bytes::Bytes;
use futures_util::future::BoxFuture;
use futures_util::{Stream, StreamExt};
use object_store::ObjectStore;
use object_store::aws::AmazonS3Builder;
use object_store::local::LocalFileSystem;
use object_store::path::Path as ObjectPath;

use crate::config::StorageConfig;
use crate::errors::AppError;

#[derive(Debug)]
pub enum StorageError {
    NotFound,
    Unavailable(String),
}

pub type ByteStream = Pin<Box<dyn Stream<Item = Result<Bytes, StorageError>> + Send>>;

/// Read-only storage contract for cache-miss PDF fetches; exposes no write or delete methods.
pub trait OriginStorage: Send + Sync {
    fn get_stream<'a>(
        &'a self,
        key: &'a ObjectPath,
    ) -> BoxFuture<'a, Result<ByteStream, StorageError>>;
}

pub struct ObjectStoreOrigin {
    store: Arc<dyn ObjectStore>,
}

impl ObjectStoreOrigin {
    pub fn from_config(cfg: &StorageConfig) -> Result<Self, String> {
        let store: Arc<dyn ObjectStore> = match cfg {
            StorageConfig::Fs { root } => Arc::new(build_fs_store(root)?),
            StorageConfig::S3 {
                endpoint,
                region,
                bucket,
                access_key_id,
                secret_access_key,
                force_path_style,
            } => {
                let s3 = AmazonS3Builder::new()
                    .with_bucket_name(bucket)
                    .with_region(region)
                    .with_endpoint(endpoint)
                    .with_access_key_id(access_key_id)
                    .with_secret_access_key(secret_access_key)
                    .with_virtual_hosted_style_request(!*force_path_style)
                    .with_allow_http(endpoint.starts_with("http://"))
                    .build()
                    .map_err(|_| "Konfigurasi S3 origin storage tidak valid.".to_string())?;
                Arc::new(s3)
            }
        };
        Ok(Self { store })
    }
}

fn build_fs_store(root: &PathBuf) -> Result<LocalFileSystem, String> {
    LocalFileSystem::new_with_prefix(root)
        .map_err(|_| "DRAWINGS_STORAGE_PATH tidak dapat dibuka oleh object_store.".to_string())
}

impl OriginStorage for ObjectStoreOrigin {
    fn get_stream<'a>(
        &'a self,
        key: &'a ObjectPath,
    ) -> BoxFuture<'a, Result<ByteStream, StorageError>> {
        Box::pin(async move {
            let result = self.store.get(key).await.map_err(|err| match err {
                object_store::Error::NotFound { .. } => StorageError::NotFound,
                other => StorageError::Unavailable(other.to_string()),
            })?;
            let stream = result
                .into_stream()
                .map(|chunk| chunk.map_err(|err| StorageError::Unavailable(err.to_string())));
            Ok(Box::pin(stream) as ByteStream)
        })
    }
}

/// Validates a logical drawing PDF key matching `packages/drawings-core/src/storage.ts`
/// (`files/<4-digit-year>/<36-char-lower-hex-or-hyphen-uuid>.pdf`).
pub fn validate_pdf_storage_key(raw: &str) -> Result<ObjectPath, AppError> {
    if raw.is_empty()
        || raw.starts_with('/')
        || raw.ends_with('/')
        || raw.contains('\\')
        || raw.contains("..")
        || raw.bytes().any(|b| !b.is_ascii() || b < 0x20 || b == 0x7f)
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    let mut parts = raw.split('/');
    let (Some(prefix), Some(year), Some(filename), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(AppError::bad_request("Storage key tidak valid."));
    };

    if prefix != "files"
        || year.len() != 4
        || !year.bytes().all(|b| b.is_ascii_digit())
        || !filename.ends_with(".pdf")
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    let stem = &filename[..filename.len() - 4];
    if stem.len() != 36
        || !stem
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    ObjectPath::parse(raw).map_err(|_| AppError::bad_request("Storage key tidak valid."))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_logical_pdf_storage_keys_strictly() {
        let valid = "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf";
        let parsed = validate_pdf_storage_key(valid).unwrap();
        assert_eq!(parsed.as_ref(), valid);

        for invalid in [
            "",
            "../secret.pdf",
            "files/2026/../01234567-89ab-cdef-0123-456789abcdef.pdf",
            "/files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf",
            "/etc/passwd",
            r"files\2026\01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.png",
            "files/26/01234567-89ab-cdef-0123-456789abcdef.pdf",
            "other/2026/01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/01234567-89AB-CDEF-0123-456789abcdef.pdf",
            "files/2026//01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf\n",
            "files/2026/short.pdf",
        ] {
            assert!(
                validate_pdf_storage_key(invalid).is_err(),
                "expected invalid key: {invalid}"
            );
        }
    }
}
