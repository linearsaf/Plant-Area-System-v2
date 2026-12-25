//! Read-write object storage abstraction (`fs` and `s3` via `object_store` with pure rustls)
//! matching `packages/drawings-core/src/storage.ts`. Keys are server-generated and immutable.
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::Arc;

use bytes::Bytes;
use chrono::{DateTime, Datelike, Utc};
use futures_util::{Stream, StreamExt};
use object_store::aws::AmazonS3Builder;
use object_store::local::LocalFileSystem;
use object_store::path::Path as ObjectPath;
use object_store::{
    Attribute, Attributes, GetOptions, GetRange, ObjectStore, PutMode, PutMultipartOpts,
    PutOptions, PutPayload,
};
use plant_common::errors::AppError;
use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::sync::OnceCell;
use uuid::Uuid;

const S3_MULTIPART_THRESHOLD: u64 = 5 * 1024 * 1024;
const S3_CHUNK_SIZE: usize = 5 * 1024 * 1024;

/// Reads from `reader` until `buf` is completely filled or EOF (`0`) is reached.
/// Guarantees non-final S3 multipart upload parts meet the 5 MiB minimum part size.
async fn read_full_chunk<R: AsyncRead + Unpin>(
    reader: &mut R,
    buf: &mut [u8],
) -> std::io::Result<usize> {
    let mut filled = 0usize;
    while filled < buf.len() {
        let n = reader.read(&mut buf[filled..]).await?;
        if n == 0 {
            break;
        }
        filled += n;
    }
    Ok(filled)
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum DrawingsStorageConfig {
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

pub type ByteStream = Pin<Box<dyn Stream<Item = Result<Bytes, std::io::Error>> + Send>>;

pub struct StoredObjectStream {
    pub total_size: u64,
    pub stream: ByteStream,
}

fn storage_unavailable() -> AppError {
    AppError::unavailable(
        "Penyimpanan file sementara tidak tersedia. Coba lagi.",
        "STORAGE_UNAVAILABLE",
    )
}

/// Validates a logical drawing storage key matching `packages/drawings-core/src/storage.ts`:
/// `^files/\d{4}/[0-9a-f-]{36}\.(pdf|jpg|png|webp|thumb\.webp)$`.
pub fn validate_storage_key(raw: &str) -> Result<ObjectPath, AppError> {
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

    if prefix != "files" || year.len() != 4 || !year.bytes().all(|b| b.is_ascii_digit()) {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    let stem = filename
        .strip_suffix(".thumb.webp")
        .or_else(|| filename.strip_suffix(".pdf"))
        .or_else(|| filename.strip_suffix(".jpg"))
        .or_else(|| filename.strip_suffix(".png"))
        .or_else(|| filename.strip_suffix(".webp"))
        .ok_or_else(|| AppError::bad_request("Storage key tidak valid."))?;

    if stem.len() != 36
        || !stem
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
    {
        return Err(AppError::bad_request("Storage key tidak valid."));
    }

    ObjectPath::parse(raw).map_err(|_| AppError::bad_request("Storage key tidak valid."))
}

pub fn make_storage_key(id: &str, ext: &str, now: DateTime<Utc>) -> Result<String, AppError> {
    let key = format!("files/{}/{id}.{ext}", now.year());
    validate_storage_key(&key)?;
    Ok(key)
}

pub fn make_thumb_key(id: &str, now: DateTime<Utc>) -> Result<String, AppError> {
    let key = format!("files/{}/{id}.thumb.webp", now.year());
    validate_storage_key(&key)?;
    Ok(key)
}

#[cfg(unix)]
async fn ensure_dir_readable(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;
    if let Ok(meta) = tokio::fs::metadata(dir).await
        && meta.is_dir()
        && (meta.permissions().mode() & 0o005) != 0o005
    {
        let _ = tokio::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o755)).await;
    }
}

#[cfg(not(unix))]
async fn ensure_dir_readable(_dir: &Path) {}

#[cfg(unix)]
async fn set_file_world_readable(path: &Path) {
    use std::os::unix::fs::PermissionsExt;
    let _ = tokio::fs::set_permissions(path, std::fs::Permissions::from_mode(0o644)).await;
}

#[cfg(not(unix))]
async fn set_file_world_readable(_path: &Path) {}

pub struct DrawingsStorage {
    driver: &'static str,
    store: Arc<dyn ObjectStore>,
    fs_root: Option<PathBuf>,
    root_readable: OnceCell<()>,
}

impl DrawingsStorage {
    pub fn from_config(cfg: &DrawingsStorageConfig) -> Result<Self, String> {
        match cfg {
            DrawingsStorageConfig::Fs { root } => {
                std::fs::create_dir_all(root).map_err(|_| {
                    "DRAWINGS_STORAGE_PATH tidak dapat dibuat atau dibuka.".to_string()
                })?;
                let canonical = std::fs::canonicalize(root).unwrap_or_else(|_| root.clone());
                let fs = LocalFileSystem::new_with_prefix(&canonical).map_err(|_| {
                    "DRAWINGS_STORAGE_PATH tidak dapat dibuka oleh object_store.".to_string()
                })?;
                Ok(Self {
                    driver: "fs",
                    store: Arc::new(fs),
                    fs_root: Some(canonical),
                    root_readable: OnceCell::new(),
                })
            }
            DrawingsStorageConfig::S3 {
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
                    .with_conditional_put(object_store::aws::S3ConditionalPut::ETagMatch)
                    .with_allow_http(endpoint.starts_with("http://"))
                    .build()
                    .map_err(|_| "Konfigurasi S3 storage drawings tidak valid.".to_string())?;
                Ok(Self {
                    driver: "s3",
                    store: Arc::new(s3),
                    fs_root: None,
                    root_readable: OnceCell::new(),
                })
            }
        }
    }

    pub fn driver(&self) -> &'static str {
        self.driver
    }

    pub fn fs_root(&self) -> Option<&Path> {
        self.fs_root.as_deref()
    }

    /// Returns object byte size if present, or `Ok(None)` when missing.
    pub async fn head_size(&self, key: &str) -> Result<Option<u64>, AppError> {
        let obj_path = validate_storage_key(key)?;
        self.ensure_readable().await;
        match self.store.head(&obj_path).await {
            Ok(meta) => Ok(Some(meta.size as u64)),
            Err(object_store::Error::NotFound { .. }) => Ok(None),
            Err(_) => Err(storage_unavailable()),
        }
    }

    /// Computes lowercase hex SHA-256 while streaming chunks from storage (constant memory).
    pub async fn sha256_object(&self, key: &str) -> Result<String, AppError> {
        let obj_path = validate_storage_key(key)?;
        self.ensure_readable().await;
        let result = self
            .store
            .get(&obj_path)
            .await
            .map_err(|_| storage_unavailable())?;
        let mut stream = result.into_stream();
        let mut hasher = Sha256::new();
        while let Some(chunk) = stream.next().await {
            let bytes = chunk.map_err(|_| storage_unavailable())?;
            hasher.update(&bytes);
        }
        Ok(hex::encode(hasher.finalize()))
    }

    /// Lists all logical keys under the configured storage root/bucket.
    pub async fn list_all_keys(&self) -> Result<Vec<String>, AppError> {
        self.ensure_readable().await;
        let mut stream = self.store.list(None);
        let mut keys = Vec::new();
        while let Some(item) = stream.next().await {
            let meta = item.map_err(|_| storage_unavailable())?;
            keys.push(meta.location.to_string());
        }
        keys.sort();
        Ok(keys)
    }

    /// Ensures the local `fs` volume root, `files/`, and existing `files/<YYYY>/` directories are
    /// readable (`0755`) by the read-only `drawings-renderer` container (UID 10001).
    pub async fn ensure_readable(&self) {
        let Some(ref root) = self.fs_root else {
            return;
        };
        let _ = self
            .root_readable
            .get_or_init(|| async {
                ensure_dir_readable(root).await;
                let files_dir = root.join("files");
                ensure_dir_readable(&files_dir).await;
                if let Ok(mut rd) = tokio::fs::read_dir(&files_dir).await {
                    while let Ok(Some(entry)) = rd.next_entry().await {
                        if entry.file_type().await.is_ok_and(|t| t.is_dir()) {
                            ensure_dir_readable(&entry.path()).await;
                        }
                    }
                }
            })
            .await;
    }

    /// Stores a local temporary file under an immutable key. Fails if the key already exists.
    pub async fn put_file(
        &self,
        key: &str,
        source_path: &Path,
        size: u64,
        content_type: &str,
        sha256: &str,
    ) -> Result<(), AppError> {
        let obj_path = validate_storage_key(key)?;
        if let Some(ref root) = self.fs_root {
            return self
                .put_fs_immutable(root, key, source_path, size)
                .await
                .map_err(|err| {
                    tracing::error!(driver = "fs", error = %err, "drawings storage put failed");
                    storage_unavailable()
                });
        }

        let mut attrs = Attributes::new();
        attrs.insert(Attribute::ContentType, content_type.to_string().into());
        attrs.insert(
            Attribute::Metadata("sha256".into()),
            sha256.to_string().into(),
        );

        if size <= S3_MULTIPART_THRESHOLD {
            let data = tokio::fs::read(source_path).await.map_err(|err| {
                tracing::error!(driver = "s3", error = %err, "read upload temp file failed");
                storage_unavailable()
            })?;
            if data.len() as u64 != size {
                return Err(storage_unavailable());
            }
            let opts = PutOptions {
                mode: PutMode::Create,
                attributes: attrs,
                ..Default::default()
            };
            self.store
                .put_opts(&obj_path, PutPayload::from(Bytes::from(data)), opts)
                .await
                .map_err(|err| {
                    tracing::error!(driver = "s3", error = %err, "drawings s3 put failed");
                    storage_unavailable()
                })?;
            return Ok(());
        }

        // Large files (>5 MiB): stream multipart upload so worker heap stays bounded.
        let opts = PutMultipartOpts {
            attributes: attrs,
            ..Default::default()
        };
        let mut mp = self
            .store
            .put_multipart_opts(&obj_path, opts)
            .await
            .map_err(|err| {
                tracing::error!(driver = "s3", error = %err, "drawings s3 multipart start failed");
                storage_unavailable()
            })?;
        let mut file = tokio::fs::File::open(source_path).await.map_err(|err| {
            tracing::error!(driver = "s3", error = %err, "open upload temp file failed");
            storage_unavailable()
        })?;
        let mut written = 0u64;
        let mut buf = vec![0u8; S3_CHUNK_SIZE];
        loop {
            let n = read_full_chunk(&mut file, &mut buf).await.map_err(|err| {
                tracing::error!(driver = "s3", error = %err, "read upload chunk failed");
                storage_unavailable()
            })?;
            if n == 0 {
                break;
            }
            written += n as u64;
            if let Err(err) = mp
                .put_part(PutPayload::from(Bytes::copy_from_slice(&buf[..n])))
                .await
            {
                let _ = mp.abort().await;
                tracing::error!(driver = "s3", error = %err, "drawings s3 multipart part failed");
                return Err(storage_unavailable());
            }
        }
        if written != size {
            let _ = mp.abort().await;
            return Err(storage_unavailable());
        }
        mp.complete().await.map_err(|err| {
            tracing::error!(driver = "s3", error = %err, "drawings s3 multipart complete failed");
            storage_unavailable()
        })?;
        Ok(())
    }

    async fn put_fs_immutable(
        &self,
        root: &Path,
        key: &str,
        source_path: &Path,
        expected_size: u64,
    ) -> Result<(), std::io::Error> {
        let target = root.join(key);
        let parent = target
            .parent()
            .ok_or_else(|| std::io::Error::other("missing storage parent"))?;
        tokio::fs::create_dir_all(parent).await?;
        self.ensure_readable().await;
        let mut dir = Some(parent);
        while let Some(d) = dir {
            if !d.starts_with(root) {
                break;
            }
            ensure_dir_readable(d).await;
            if d == root {
                break;
            }
            dir = d.parent();
        }

        let tmp = parent.join(format!(".{}.tmp", Uuid::new_v4()));
        let copy_res: Result<(), std::io::Error> = async {
            let mut src = tokio::fs::File::open(source_path).await?;
            let mut dst = tokio::fs::File::create(&tmp).await?;
            let copied = tokio::io::copy(&mut src, &mut dst).await?;
            dst.flush().await?;
            drop(dst);
            if copied != expected_size {
                return Err(std::io::Error::other("copied file size mismatch"));
            }
            set_file_world_readable(&tmp).await;
            tokio::fs::hard_link(&tmp, &target).await?;
            Ok(())
        }
        .await;
        let _ = tokio::fs::remove_file(&tmp).await;
        copy_res
    }

    /// Streams an object from storage, optionally for an inclusive byte range `[start, end]`.
    pub async fn get_stream(
        &self,
        key: &str,
        range: Option<(u64, u64)>,
    ) -> Result<StoredObjectStream, AppError> {
        let obj_path = validate_storage_key(key)?;
        self.ensure_readable().await;
        let opts = match range {
            Some((start, end)) => GetOptions {
                range: Some(GetRange::Bounded((start as usize)..((end as usize) + 1))),
                ..Default::default()
            },
            None => GetOptions::default(),
        };
        let result = self.store.get_opts(&obj_path, opts).await.map_err(|err| {
            tracing::error!(driver = self.driver, error = %err, "drawings storage get failed");
            storage_unavailable()
        })?;
        let total_size = result.meta.size as u64;
        let stream = result
            .into_stream()
            .map(|chunk| chunk.map_err(std::io::Error::other));
        Ok(StoredObjectStream {
            total_size,
            stream: Box::pin(stream),
        })
    }

    /// Reads an entire object into memory (used for PDF stamping, capped by upload limit).
    pub async fn get_bytes(&self, key: &str) -> Result<Bytes, AppError> {
        let obj_path = validate_storage_key(key)?;
        self.ensure_readable().await;
        let result = self.store.get(&obj_path).await.map_err(|err| {
            tracing::error!(driver = self.driver, error = %err, "drawings storage get_bytes failed");
            storage_unavailable()
        })?;
        result.bytes().await.map_err(|err| {
            tracing::error!(driver = self.driver, error = %err, "drawings storage read bytes failed");
            storage_unavailable()
        })
    }

    /// Deletes an object from storage; missing objects are ignored cleanly.
    pub async fn delete(&self, key: &str) -> Result<(), AppError> {
        let obj_path = validate_storage_key(key)?;
        match self.store.delete(&obj_path).await {
            Ok(()) | Err(object_store::Error::NotFound { .. }) => Ok(()),
            Err(err) => {
                tracing::error!(driver = self.driver, error = %err, "drawings storage delete failed");
                Err(storage_unavailable())
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_drawing_storage_keys_strictly() {
        for ok in [
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.webp",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.thumb.webp",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.jpg",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.png",
        ] {
            assert!(validate_storage_key(ok).is_ok(), "{ok}");
        }
        for bad in [
            "",
            "/files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf",
            "../secret.pdf",
            r"files\2026\01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/01234567-89ab-cdef-0123-456789abcdef.svg",
            "files/2026/01234567-89AB-CDEF-0123-456789abcdef.pdf",
            "files/26/01234567-89ab-cdef-0123-456789abcdef.pdf",
            "files/2026/short.pdf",
        ] {
            assert!(validate_storage_key(bad).is_err(), "{bad}");
        }
    }

    #[tokio::test]
    async fn fs_storage_supports_immutable_put_range_get_and_delete() {
        let dir = std::env::temp_dir().join(format!("plant-drw-storage-{}", Uuid::new_v4()));
        let storage =
            DrawingsStorage::from_config(&DrawingsStorageConfig::Fs { root: dir.clone() }).unwrap();

        let src = dir.join("upload.bin");
        tokio::fs::write(&src, b"0123456789abcdef").await.unwrap();

        let id = Uuid::new_v4().to_string();
        let key = make_storage_key(&id, "pdf", Utc::now()).unwrap();

        storage
            .put_file(&key, &src, 16, "application/pdf", &"a".repeat(64))
            .await
            .unwrap();
        // Second put to the same immutable key must fail (no overwrite).
        assert!(
            storage
                .put_file(&key, &src, 16, "application/pdf", &"a".repeat(64))
                .await
                .is_err()
        );

        let full = storage.get_bytes(&key).await.unwrap();
        assert_eq!(&full[..], b"0123456789abcdef");

        let ranged = storage.get_stream(&key, Some((4, 9))).await.unwrap();
        assert_eq!(ranged.total_size, 16);
        let chunks: Vec<Bytes> = ranged.stream.map(|r| r.unwrap()).collect().await;
        let combined: Vec<u8> = chunks.into_iter().flat_map(|b| b.to_vec()).collect();
        assert_eq!(combined, b"456789");

        storage.delete(&key).await.unwrap();
        // Second delete is idempotent.
        storage.delete(&key).await.unwrap();
        assert!(storage.get_bytes(&key).await.is_err());

        let _ = tokio::fs::remove_dir_all(&dir).await;
    }

    #[tokio::test]
    async fn read_full_chunk_assembles_short_reads_until_full_or_eof() {
        use std::task::{Context, Poll};
        use tokio::io::ReadBuf;

        struct ShortReader {
            data: Vec<u8>,
            pos: usize,
            max_step: usize,
        }

        impl AsyncRead for ShortReader {
            fn poll_read(
                mut self: Pin<&mut Self>,
                _cx: &mut Context<'_>,
                buf: &mut ReadBuf<'_>,
            ) -> Poll<std::io::Result<()>> {
                let rem = self.data.len() - self.pos;
                if rem == 0 {
                    return Poll::Ready(Ok(()));
                }
                let take = rem.min(self.max_step).min(buf.remaining());
                buf.put_slice(&self.data[self.pos..self.pos + take]);
                self.pos += take;
                Poll::Ready(Ok(()))
            }
        }

        let payload: Vec<u8> = (0u8..70).collect();
        let mut reader = ShortReader {
            data: payload.clone(),
            pos: 0,
            max_step: 7,
        };
        let mut chunk = vec![0u8; 32];
        let mut out = Vec::new();
        let mut sizes = Vec::new();
        loop {
            let n = read_full_chunk(&mut reader, &mut chunk).await.unwrap();
            if n == 0 {
                break;
            }
            sizes.push(n);
            out.extend_from_slice(&chunk[..n]);
        }
        assert_eq!(sizes, vec![32, 32, 6]);
        assert_eq!(out, payload);
    }
}
