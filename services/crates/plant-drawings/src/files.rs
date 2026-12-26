//! Two-stage Drawing Control file upload, file access checks, Range/ETag helpers,
//! and direct in-process staged file cleanup matching `packages/drawings-core/src/files.ts`.
use std::path::{Path, PathBuf};

use chrono::{DateTime, Duration, Utc};
use plant_common::errors::AppError;
use serde_json::json;
use sqlx::{PgPool, Row};
use uuid::Uuid;

use crate::models::StagedFileDto;
use crate::reads::{
    can_draw, can_see_drawing, can_see_request, can_see_revision, can_see_wip, is_uuid,
};
use crate::renderer_client::{RendererClient, RendererFileRef};
use crate::storage::{DrawingsStorage, make_storage_key, make_thumb_key};

pub const IMAGE_MAX_BYTES: u64 = 25 * 1024 * 1024;
pub const STAGED_TTL_SECS: i64 = 24 * 3_600;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum UploadKind {
    Pdf,
    Image,
}

impl UploadKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Image => "image",
        }
    }
}

#[derive(Clone, Debug)]
pub struct FileRecord {
    pub id: String,
    pub kind: String,
    pub storage_key: String,
    pub original_name: String,
    pub mime: String,
    pub size: u64,
    pub sha256: String,
    pub page_count: Option<i32>,
    pub thumb_storage_key: Option<String>,
    pub thumb_size: Option<u64>,
    pub thumb_sha256: Option<String>,
    pub status: String,
    pub owner_id: String,
    pub parent_type: Option<String>,
    pub parent_id: Option<String>,
}

impl FileRecord {
    pub fn as_renderer_ref(&self) -> RendererFileRef {
        RendererFileRef {
            storage_key: self.storage_key.clone(),
            size: self.size,
            sha256: self.sha256.clone(),
        }
    }

    pub fn select_image_variant(&self, thumb: bool) -> (String, u64, String, String) {
        if thumb
            && let (Some(tk), Some(ts), Some(tsha)) = (
                self.thumb_storage_key.as_ref(),
                self.thumb_size,
                self.thumb_sha256.as_ref(),
            )
        {
            return (tk.clone(), ts, tsha.clone(), "image/webp".to_string());
        }
        (
            self.storage_key.clone(),
            self.size,
            self.sha256.clone(),
            self.mime.clone(),
        )
    }
}

fn db_err(err: sqlx::Error) -> AppError {
    tracing::error!(error = %err, "drawings file query failed");
    AppError::internal("Gagal mengakses metadata file Drawing Control.")
}

fn file_from_row(r: &sqlx::postgres::PgRow) -> Result<FileRecord, sqlx::Error> {
    let size: i64 = r.try_get("size")?;
    let thumb_size: Option<i64> = r.try_get("thumb_size")?;
    Ok(FileRecord {
        id: r.try_get("id")?,
        kind: r.try_get("kind")?,
        storage_key: r.try_get("storage_key")?,
        original_name: r.try_get("original_name")?,
        mime: r.try_get("mime")?,
        size: size.max(0) as u64,
        sha256: r.try_get("sha256")?,
        page_count: r.try_get("page_count")?,
        thumb_storage_key: r.try_get("thumb_storage_key")?,
        thumb_size: thumb_size.map(|v| v.max(0) as u64),
        thumb_sha256: r.try_get("thumb_sha256")?,
        status: r.try_get("status")?,
        owner_id: r.try_get("owner_id")?,
        parent_type: r.try_get("parent_type")?,
        parent_id: r.try_get("parent_id")?,
    })
}

const FILE_SELECT_COLS: &str = "id, kind, storage_key, original_name, mime, size, sha256, page_count, thumb_storage_key, thumb_size, thumb_sha256, status, owner_id, parent_type, parent_id";

pub fn require_upload(role: &str, kind: &str) -> Result<UploadKind, AppError> {
    let parsed = match kind {
        "pdf" => UploadKind::Pdf,
        "image" => UploadKind::Image,
        _ => {
            return Err(AppError::bad_request(
                "Parameter kind harus pdf atau image.",
            ));
        }
    };
    let allowed = match parsed {
        UploadKind::Pdf => {
            can_draw(role, "drawing.create")
                || can_draw(role, "drawing.edit_submit")
                || can_draw(role, "drawing.legacy_upload")
        }
        UploadKind::Image => {
            can_draw(role, "request.create")
                || can_draw(role, "revision.check")
                || can_draw(role, "revision.approve_l1")
                || can_draw(role, "revision.approve_l2")
        }
    };
    if !allowed {
        return Err(AppError::forbidden(
            "Anda tidak dapat mengunggah file jenis ini.",
            "FORBIDDEN",
        ));
    }
    Ok(parsed)
}

fn percent_decode_utf8(input: &str) -> Result<String, AppError> {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            if i + 2 >= bytes.len() {
                return Err(AppError::bad_request("X-File-Name tidak valid."));
            }
            let hi = (bytes[i + 1] as char)
                .to_digit(16)
                .ok_or_else(|| AppError::bad_request("X-File-Name tidak valid."))?;
            let lo = (bytes[i + 2] as char)
                .to_digit(16)
                .ok_or_else(|| AppError::bad_request("X-File-Name tidak valid."))?;
            out.push(((hi << 4) | lo) as u8);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| AppError::bad_request("X-File-Name tidak valid."))
}

pub fn file_name_from_header(raw: Option<&str>, kind: UploadKind) -> Result<String, AppError> {
    let decoded = percent_decode_utf8(raw.unwrap_or(""))?;
    let basename = decoded.rsplit(['\\', '/']).next().unwrap_or("");
    let mut name: String = basename
        .chars()
        .filter(|&c| {
            let cp = c as u32;
            cp >= 0x20 && cp != 0x7f && !matches!(c, '"' | '<' | '>' | '|' | '*' | '?' | ':')
        })
        .collect();
    name = name.trim().to_string();
    if name.is_empty() {
        return Err(AppError::bad_request("X-File-Name diperlukan."));
    }
    if kind == UploadKind::Pdf && !name.to_ascii_lowercase().ends_with(".pdf") {
        name.push_str(".pdf");
    }
    if name.chars().count() > 200 {
        let ext = name
            .rsplit_once('.')
            .filter(|(_, e)| {
                !e.is_empty() && e.len() <= 8 && e.bytes().all(|b| b.is_ascii_alphanumeric())
            })
            .map(|(_, e)| format!(".{e}"))
            .unwrap_or_default();
        let keep = 200usize.saturating_sub(ext.chars().count());
        let stem: String = name.chars().take(keep).collect();
        name = format!("{stem}{ext}");
    }
    Ok(name)
}

pub fn require_content_type(kind: UploadKind, raw: Option<&str>) -> Result<String, AppError> {
    let mime = raw
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let ok = match kind {
        UploadKind::Pdf => mime == "application/pdf",
        UploadKind::Image => matches!(mime.as_str(), "image/jpeg" | "image/png" | "image/webp"),
    };
    if !ok {
        let msg = match kind {
            UploadKind::Pdf => "File harus PDF.",
            UploadKind::Image => "Gambar harus JPEG, PNG atau WebP. SVG tidak diterima.",
        };
        return Err(AppError::unsupported_media_type(msg, "FILE_INVALID"));
    }
    Ok(mime)
}

pub fn detect_image_mime(head: &[u8]) -> Option<&'static str> {
    if head.len() >= 3 && head[0] == 0xff && head[1] == 0xd8 && head[2] == 0xff {
        return Some("image/jpeg");
    }
    if head.len() >= 8 && &head[..8] == b"\x89PNG\r\n\x1a\n" {
        return Some("image/png");
    }
    if head.len() >= 12 && &head[..4] == b"RIFF" && &head[8..12] == b"WEBP" {
        return Some("image/webp");
    }
    None
}

pub fn webp_name(name: &str) -> String {
    let stem = match name.rsplit_once('.') {
        Some((base, ext))
            if !ext.is_empty()
                && ext.len() <= 8
                && ext.bytes().all(|b| b.is_ascii_alphanumeric()) =>
        {
            base
        }
        _ => name,
    };
    let clipped: String = stem.chars().take(200 - ".webp".len()).collect();
    format!("{clipped}.webp")
}

pub fn drawing_file_name(number: Option<&str>, revision_no: &str) -> String {
    let base: String = number
        .filter(|s| !s.is_empty())
        .unwrap_or("Drawing")
        .chars()
        .map(|c| {
            let cp = c as u32;
            if cp < 0x20 || matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '_'
            } else {
                c
            }
        })
        .collect();
    format!("{base}_Rev-{revision_no}.pdf")
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RangeParse {
    None,
    Single(u64, u64),
    Invalid,
}

/// Parses a single HTTP Range header (`bytes=a-b`, `bytes=a-`, `bytes=-n`).
/// Multi-range headers are ignored (returns `None` to serve full file), matching `files.ts`.
pub fn parse_range(header: Option<&str>, size: u64) -> RangeParse {
    let Some(raw) = header else {
        return RangeParse::None;
    };
    let trimmed = raw.trim();
    let Some(rest) = trimmed.strip_prefix("bytes=") else {
        return RangeParse::Invalid;
    };
    if rest.contains(',') {
        return RangeParse::None;
    }
    let Some((a, b)) = rest.split_once('-') else {
        return RangeParse::Invalid;
    };
    if (a.is_empty() && b.is_empty())
        || !a.bytes().all(|c| c.is_ascii_digit())
        || !b.bytes().all(|c| c.is_ascii_digit())
    {
        return RangeParse::Invalid;
    }
    if a.is_empty() {
        let Ok(suffix) = b.parse::<u64>() else {
            return RangeParse::Invalid;
        };
        if suffix == 0 || size == 0 {
            return RangeParse::Invalid;
        }
        return RangeParse::Single(size.saturating_sub(suffix), size - 1);
    }
    let Ok(start) = a.parse::<u64>() else {
        return RangeParse::Invalid;
    };
    if start >= size {
        return RangeParse::Invalid;
    }
    let end = if b.is_empty() {
        size - 1
    } else {
        let Ok(parsed_end) = b.parse::<u64>() else {
            return RangeParse::Invalid;
        };
        if parsed_end < start {
            return RangeParse::Invalid;
        }
        parsed_end.min(size - 1)
    };
    RangeParse::Single(start, end)
}

pub fn matches_etag(if_none_match: Option<&str>, etag: &str) -> bool {
    let Some(raw) = if_none_match else {
        return false;
    };
    raw.split(',').any(|part| {
        let t = part.trim();
        t == "*" || t.strip_prefix("W/").unwrap_or(t) == etag
    })
}

fn rfc5987_encode(name: &str) -> String {
    let mut out = String::with_capacity(name.len());
    for &b in name.as_bytes() {
        if b.is_ascii_alphanumeric()
            || matches!(
                b,
                b'-' | b'_' | b'.' | b'!' | b'~' | b'*' | b'\'' | b'(' | b')'
            )
        {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

pub fn content_disposition(disposition: &str, name: &str) -> String {
    let ascii: String = name
        .chars()
        .map(|c| {
            let cp = c as u32;
            if (0x20..=0x7e).contains(&cp) && c != '"' && c != '\\' {
                c
            } else {
                '_'
            }
        })
        .collect();
    format!(
        "{disposition}; filename=\"{ascii}\"; filename*=UTF-8''{}",
        rfc5987_encode(name)
    )
}

/// RAII guard that removes a temporary file on drop, ensuring cancel-safe `/tmp` cleanup
/// even when Axum drops an in-flight upload or stamping future on client disconnect.
pub struct TempFileGuard(Option<PathBuf>);

impl TempFileGuard {
    pub fn new(path: PathBuf) -> Self {
        Self(Some(path))
    }

    pub fn path(&self) -> &Path {
        self.0.as_deref().expect("TempFileGuard still armed")
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if let Some(path) = self.0.take() {
            let _ = std::fs::remove_file(path);
        }
    }
}

pub struct StageUploadInput<'a> {
    pub actor_id: &'a str,
    pub actor_name: &'a str,
    pub kind: UploadKind,
    pub name: String,
    pub declared_type: String,
    pub temp_path: &'a Path,
    pub raw_size: u64,
    pub raw_sha256: String,
    pub head: Vec<u8>,
    pub compress_pdf: bool,
}

/// Validates and stores an uploaded temporary file via `drawings-renderer` + `DrawingsStorage`,
/// then records `drawing_files`, `drawing_audit`, and (for PDFs) `preview_warm_jobs`.
/// Always cleans up `temp_path` and any intermediate files even if the future is cancelled.
pub async fn stage_upload(
    pool: &PgPool,
    storage: &DrawingsStorage,
    renderer: &RendererClient,
    input: StageUploadInput<'_>,
) -> Result<StagedFileDto, AppError> {
    let base_str = input.temp_path.to_string_lossy().to_string();
    let _raw_guard = TempFileGuard::new(input.temp_path.to_path_buf());
    let webp_guard = TempFileGuard::new(PathBuf::from(format!("{base_str}.webp")));
    let thumb_guard = TempFileGuard::new(PathBuf::from(format!("{base_str}.thumb.webp")));
    let rust_pdf_guard = TempFileGuard::new(PathBuf::from(format!("{base_str}.rust.pdf")));

    stage_upload_inner(
        pool,
        storage,
        renderer,
        &input,
        webp_guard.path(),
        thumb_guard.path(),
        rust_pdf_guard.path(),
    )
    .await
}

async fn stage_upload_inner(
    pool: &PgPool,
    storage: &DrawingsStorage,
    renderer: &RendererClient,
    input: &StageUploadInput<'_>,
    webp_path: &Path,
    thumb_path: &Path,
    rust_pdf_path: &Path,
) -> Result<StagedFileDto, AppError> {
    let mut final_name = input.name.clone();
    let final_mime: &'static str;
    let stored_path: &Path;
    let stored_size: u64;
    let stored_sha256: String;
    let mut page_count: Option<i32> = None;
    let mut thumb_meta: Option<(u64, String)> = None;
    let mut compressed_flag: Option<bool> = None;
    let mut converted_flag: Option<bool> = None;

    match input.kind {
        UploadKind::Pdf => {
            if !input.head.starts_with(b"%PDF-") {
                return Err(AppError::file_invalid("File bukan PDF."));
            }
            let processed = renderer
                .process_pdf(input.temp_path, input.raw_size, input.compress_pdf)
                .await?;
            page_count = Some(processed.page_count);
            compressed_flag = Some(processed.compressed);
            final_mime = "application/pdf";
            if let Some(bytes) = processed.bytes {
                tokio::fs::write(rust_pdf_path, &bytes).await.map_err(|_| {
                    AppError::unavailable(
                        "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                        "STORAGE_UNAVAILABLE",
                    )
                })?;
                stored_path = rust_pdf_path;
                stored_size = bytes.len() as u64;
                stored_sha256 = processed.sha256;
            } else {
                stored_path = input.temp_path;
                stored_size = input.raw_size;
                stored_sha256 = input.raw_sha256.clone();
            }
        }
        UploadKind::Image => {
            if detect_image_mime(&input.head) != Some(input.declared_type.as_str()) {
                return Err(AppError::file_invalid(
                    "Gambar harus JPEG, PNG atau WebP yang valid.",
                ));
            }
            let optimized = renderer
                .optimize_image(input.temp_path, input.raw_size, &input.declared_type)
                .await?;
            converted_flag = Some(optimized.converted);
            final_mime = "image/webp";
            final_name = webp_name(&final_name);

            if optimized.converted {
                let main_bytes = optimized.main.bytes.as_deref().ok_or_else(|| {
                    AppError::unavailable(
                        "Output WebP sidecar tidak valid.",
                        "RENDERER_UNAVAILABLE",
                    )
                })?;
                tokio::fs::write(webp_path, main_bytes).await.map_err(|_| {
                    AppError::unavailable(
                        "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                        "STORAGE_UNAVAILABLE",
                    )
                })?;
                stored_path = webp_path;
                stored_size = optimized.main.size;
                stored_sha256 = optimized.main.sha256;
            } else {
                if optimized.main.sha256 != input.raw_sha256
                    || optimized.main.size != input.raw_size
                {
                    return Err(AppError::unavailable(
                        "Metadata passthrough sidecar tidak cocok.",
                        "RENDERER_UNAVAILABLE",
                    ));
                }
                stored_path = input.temp_path;
                stored_size = input.raw_size;
                stored_sha256 = input.raw_sha256.clone();
            }

            let tb = optimized.thumb.bytes.as_deref().ok_or_else(|| {
                AppError::unavailable(
                    "Thumbnail WebP sidecar tidak valid.",
                    "RENDERER_UNAVAILABLE",
                )
            })?;
            tokio::fs::write(thumb_path, tb).await.map_err(|_| {
                AppError::unavailable(
                    "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                    "STORAGE_UNAVAILABLE",
                )
            })?;
            thumb_meta = Some((optimized.thumb.size, optimized.thumb.sha256));
        }
    }

    let id = Uuid::new_v4().to_string();
    let now = Utc::now();
    let key = make_storage_key(
        &id,
        if input.kind == UploadKind::Pdf {
            "pdf"
        } else {
            "webp"
        },
        now,
    )?;
    let thumb_key = if thumb_meta.is_some() {
        Some(make_thumb_key(&id, now)?)
    } else {
        None
    };

    // Upload objects first; roll back on any failure.
    if let Err(err) = storage
        .put_file(&key, stored_path, stored_size, final_mime, &stored_sha256)
        .await
    {
        let _ = storage.delete(&key).await;
        return Err(err);
    }
    if let (Some(tk), Some((tsize, tsha))) = (&thumb_key, &thumb_meta)
        && let Err(err) = storage
            .put_file(tk, thumb_path, *tsize, "image/webp", tsha)
            .await
    {
        let _ = storage.delete(&key).await;
        let _ = storage.delete(tk).await;
        return Err(err);
    }

    let mut details = json!({
        "kind": input.kind.as_str(),
        "name": final_name,
        "size": stored_size,
        "sha256": stored_sha256,
        "pageCount": page_count,
        "uploadedSize": input.raw_size,
    });
    if let Some(obj) = details.as_object_mut() {
        if let Some(c) = compressed_flag {
            obj.insert("compressed".into(), json!(c));
        }
        if let Some(c) = converted_flag {
            obj.insert("converted".into(), json!(c));
        }
    }

    let db_res: Result<(), sqlx::Error> = async {
        let mut tx = pool.begin().await?;
        sqlx::query(
            r#"
            INSERT INTO drawing_files (
                id, kind, storage_key, original_name, mime, size, sha256, page_count,
                thumb_storage_key, thumb_size, thumb_sha256, status, owner_id, owner_name, created_at
            )
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'staged',$12,$13,$14)
            "#,
        )
        .bind(&id)
        .bind(input.kind.as_str())
        .bind(&key)
        .bind(&final_name)
        .bind(final_mime)
        .bind(stored_size as i64)
        .bind(&stored_sha256)
        .bind(page_count)
        .bind(thumb_key.as_deref())
        .bind(thumb_meta.as_ref().map(|(s, _)| *s as i64))
        .bind(thumb_meta.as_ref().map(|(_, sha)| sha.as_str()))
        .bind(input.actor_id)
        .bind(input.actor_name)
        .bind(now)
        .execute(&mut *tx)
        .await?;

        sqlx::query(
            r#"
            INSERT INTO drawing_audit (id, actor_id, actor_name, action, target_type, target_id, drawing_id, details, created_at)
            VALUES ($1,$2,$3,'file.staged','file',$4,NULL,$5,$6)
            "#,
        )
        .bind(Uuid::new_v4().to_string())
        .bind(input.actor_id)
        .bind(input.actor_name)
        .bind(&id)
        .bind(details.to_string())
        .bind(now)
        .execute(&mut *tx)
        .await?;

        if input.kind == UploadKind::Pdf {
            sqlx::query(
                r#"
                INSERT INTO preview_warm_jobs (sha256, storage_key, attempts, next_attempt_at, created_at)
                VALUES ($1, $2, 0, NOW(), NOW())
                ON CONFLICT (sha256) DO NOTHING
                "#,
            )
            .bind(&stored_sha256)
            .bind(&key)
            .execute(&mut *tx)
            .await?;
        }

        tx.commit().await?;
        Ok(())
    }
    .await;

    if let Err(err) = db_res {
        let _ = storage.delete(&key).await;
        if let Some(ref tk) = thumb_key {
            let _ = storage.delete(tk).await;
        }
        return Err(db_err(err));
    }

    Ok(StagedFileDto {
        file_id: id,
        kind: input.kind.as_str().to_string(),
        name: final_name,
        size: stored_size as i64,
        sha256: stored_sha256,
        page_count,
        mime: final_mime.to_string(),
        status: "staged".to_string(),
    })
}

pub async fn staged_file_for_owner(
    pool: &PgPool,
    actor_id: &str,
    file_id: &str,
) -> Result<FileRecord, AppError> {
    if !is_uuid(file_id) {
        return Err(AppError::not_found("File tidak ditemukan."));
    }
    let q = format!("SELECT {FILE_SELECT_COLS} FROM drawing_files WHERE id = $1 LIMIT 1");
    let row = sqlx::query(&q)
        .bind(file_id)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found("File tidak ditemukan."))?;
    let file = file_from_row(&row).map_err(db_err)?;
    if file.owner_id != actor_id || file.status != "staged" {
        return Err(AppError::not_found("File tidak ditemukan."));
    }
    Ok(file)
}

pub async fn revision_file(
    pool: &PgPool,
    actor_id: &str,
    actor_name: &str,
    role: &str,
    revision_id: &str,
    intent: &str,
    should_audit: bool,
) -> Result<(FileRecord, String), AppError> {
    if !can_draw(role, "read") {
        return Err(AppError::forbidden(
            "Akses Drawing Control belum diberikan.",
            "FORBIDDEN",
        ));
    }
    if !matches!(intent, "view" | "download" | "print") {
        return Err(AppError::bad_request("Intent tidak dikenal."));
    }
    if !is_uuid(revision_id) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    let row = sqlx::query(
        r#"
        SELECT r.id AS rev_id, r.revision_no, r.status, r.working_file_id, r.issued_file_id,
               d.id AS drawing_id, d.number, d.owner_id, d.released_revision_id, d.voided_at
        FROM drawing_revisions r
        JOIN drawings d ON d.id = r.drawing_id
        WHERE r.id = $1
        LIMIT 1
        "#,
    )
    .bind(revision_id)
    .fetch_optional(pool)
    .await
    .map_err(db_err)?
    .ok_or_else(|| AppError::not_found("Revisi tidak ditemukan."))?;

    let drawing_id: String = row.try_get("drawing_id").map_err(db_err)?;
    let number: Option<String> = row.try_get("number").map_err(db_err)?;
    let owner_id: String = row.try_get("owner_id").map_err(db_err)?;
    let released_rev: Option<String> = row.try_get("released_revision_id").map_err(db_err)?;
    let voided_at: Option<DateTime<Utc>> = row.try_get("voided_at").map_err(db_err)?;
    let rev_no: String = row.try_get("revision_no").map_err(db_err)?;
    let status: String = row.try_get("status").map_err(db_err)?;
    let working_file_id: Option<String> = row.try_get("working_file_id").map_err(db_err)?;
    let issued_file_id: Option<String> = row.try_get("issued_file_id").map_err(db_err)?;

    if !can_see_revision(
        actor_id,
        role,
        &owner_id,
        voided_at.is_some(),
        released_rev.as_deref(),
        revision_id,
    ) {
        return Err(AppError::not_found("Revisi tidak ditemukan."));
    }
    if intent != "view" && status != "completed" {
        return Err(AppError::conflict_code(
            "Unduh dan cetak hanya untuk Released Drawing yang sudah terbit.",
            "INVALID_TRANSITION",
        ));
    }
    if intent != "view" && voided_at.is_some() {
        return Err(AppError::conflict_code(
            "Drawing sudah dibatalkan.",
            "INVALID_TRANSITION",
        ));
    }

    let use_issued =
        matches!(status.as_str(), "completed" | "obsolete") && issued_file_id.is_some();
    let file_id = if use_issued {
        issued_file_id
    } else {
        working_file_id
    }
    .ok_or_else(|| AppError::not_found_code("Revisi ini belum mempunyai file.", "FILE_REQUIRED"))?;

    let fq = format!("SELECT {FILE_SELECT_COLS} FROM drawing_files WHERE id = $1 LIMIT 1");
    let frow = sqlx::query(&fq)
        .bind(&file_id)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found("File tidak ditemukan."))?;
    let file = file_from_row(&frow).map_err(db_err)?;
    if file.status != "attached" {
        return Err(AppError::not_found("File tidak ditemukan."));
    }

    if intent != "view" && should_audit {
        let action = if intent == "download" {
            "file.downloaded"
        } else {
            "file.printed"
        };
        let details = json!({
            "fileId": file.id,
            "revisionNo": rev_no,
            "number": number,
        });
        sqlx::query(
            r#"
            INSERT INTO drawing_audit (id, actor_id, actor_name, action, target_type, target_id, drawing_id, details, created_at)
            VALUES ($1,$2,$3,$4,'revision',$5,$6,$7,$8)
            "#,
        )
        .bind(Uuid::new_v4().to_string())
        .bind(actor_id)
        .bind(actor_name)
        .bind(action)
        .bind(revision_id)
        .bind(&drawing_id)
        .bind(details.to_string())
        .bind(Utc::now())
        .execute(pool)
        .await
        .map_err(db_err)?;
    }

    let name = drawing_file_name(number.as_deref(), &rev_no);
    Ok((file, name))
}

/// Loads either an approval action attachment or a Drawing Request reference image,
/// verifying visibility of its parent drawing (WIP) or request.
pub async fn attachment_or_request_image(
    pool: &PgPool,
    actor_id: &str,
    role: &str,
    file_id: &str,
) -> Result<FileRecord, AppError> {
    if !can_draw(role, "read") || !is_uuid(file_id) {
        return Err(AppError::not_found("Lampiran tidak ditemukan."));
    }
    let fq = format!("SELECT {FILE_SELECT_COLS} FROM drawing_files WHERE id = $1 LIMIT 1");
    let frow = sqlx::query(&fq)
        .bind(file_id)
        .fetch_optional(pool)
        .await
        .map_err(db_err)?
        .ok_or_else(|| AppError::not_found("Lampiran tidak ditemukan."))?;
    let file = file_from_row(&frow).map_err(db_err)?;
    if file.status != "attached" {
        return Err(AppError::not_found("Lampiran tidak ditemukan."));
    }
    let Some(ref parent_id) = file.parent_id else {
        return Err(AppError::not_found("Lampiran tidak ditemukan."));
    };

    match file.parent_type.as_deref() {
        Some("action") => {
            let row = sqlx::query(
                r#"
                SELECT d.owner_id, d.voided_at, d.released_revision_id
                FROM approval_actions a
                JOIN drawings d ON d.id = a.drawing_id
                WHERE a.id = $1
                LIMIT 1
                "#,
            )
            .bind(parent_id)
            .fetch_optional(pool)
            .await
            .map_err(db_err)?;
            let Some(r) = row else {
                return Err(AppError::not_found("Lampiran tidak ditemukan."));
            };
            let owner_id: String = r.try_get("owner_id").map_err(db_err)?;
            let voided: Option<DateTime<Utc>> = r.try_get("voided_at").map_err(db_err)?;
            let released: Option<String> = r.try_get("released_revision_id").map_err(db_err)?;
            if !can_see_drawing(
                actor_id,
                role,
                &owner_id,
                voided.is_some(),
                released.is_some(),
            ) || !can_see_wip(actor_id, role, &owner_id)
            {
                return Err(AppError::not_found("Lampiran tidak ditemukan."));
            }
            Ok(file)
        }
        Some("request") => {
            let row = sqlx::query(
                "SELECT requester_id, drafter_id FROM drawing_requests WHERE id = $1 LIMIT 1",
            )
            .bind(parent_id)
            .fetch_optional(pool)
            .await
            .map_err(db_err)?;
            let Some(r) = row else {
                return Err(AppError::not_found("Gambar tidak ditemukan."));
            };
            let requester_id: String = r.try_get("requester_id").map_err(db_err)?;
            let drafter_id: Option<String> = r.try_get("drafter_id").map_err(db_err)?;
            if !can_see_request(actor_id, role, &requester_id, drafter_id.as_deref()) {
                return Err(AppError::not_found("Gambar tidak ditemukan."));
            }
            Ok(file)
        }
        _ => Err(AppError::not_found("Lampiran tidak ditemukan.")),
    }
}

/// Claims expired staged files and pending orphan cleanup. Failed or interrupted
/// deletes remain eligible once the claim expires.
pub async fn cleanup_staged_files(
    pool: &PgPool,
    storage: &DrawingsStorage,
    now: DateTime<Utc>,
    limit: i64,
) -> Result<u64, AppError> {
    let cutoff = now - Duration::seconds(STAGED_TTL_SECS);
    let rows: Vec<(String, String, Option<String>)> = sqlx::query_as(
        "WITH picked AS (
             SELECT id FROM drawing_files
             WHERE (status = 'staged' AND created_at < $1)
                OR (status = 'orphaned' AND storage_cleanup_due_at <= $2)
             ORDER BY COALESCE(storage_cleanup_due_at, created_at), id
             LIMIT $3 FOR UPDATE SKIP LOCKED
         )
         UPDATE drawing_files AS f
         SET status = 'orphaned', orphaned_at = COALESCE(f.orphaned_at, $2),
             storage_cleanup_due_at = $2 + INTERVAL '5 minutes'
         FROM picked WHERE f.id = picked.id
         RETURNING f.id, f.storage_key, f.thumb_storage_key",
    )
    .bind(cutoff)
    .bind(now)
    .bind(limit.clamp(1, 200))
    .fetch_all(pool)
    .await
    .map_err(db_err)?;

    let mut removed = 0u64;
    for (id, storage_key, thumb_key) in rows {
        let mut all_deleted = true;
        for key in std::iter::once(storage_key).chain(thumb_key) {
            if let Err(err) = storage.delete(&key).await {
                tracing::warn!(
                    file_id = %id,
                    key = %key,
                    error = %err,
                    "staged cleanup failed to delete storage object; continuing batch"
                );
                all_deleted = false;
            }
        }
        if all_deleted {
            sqlx::query(
                "UPDATE drawing_files SET storage_cleanup_due_at = NULL
                 WHERE id = $1 AND status = 'orphaned'",
            )
            .bind(&id)
            .execute(pool)
            .await
            .map_err(db_err)?;
            removed += 1;
        }
    }
    Ok(removed)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ranges_etags_filenames_and_magic_bytes() {
        assert_eq!(parse_range(None, 100), RangeParse::None);
        assert_eq!(
            parse_range(Some("bytes=0-9"), 100),
            RangeParse::Single(0, 9)
        );
        assert_eq!(
            parse_range(Some("bytes=50-"), 100),
            RangeParse::Single(50, 99)
        );
        assert_eq!(
            parse_range(Some("bytes=-20"), 100),
            RangeParse::Single(80, 99)
        );
        assert_eq!(
            parse_range(Some("bytes=0-10, 20-30"), 100),
            RangeParse::None
        );
        assert_eq!(parse_range(Some("bytes=100-110"), 100), RangeParse::Invalid);
        assert_eq!(parse_range(Some("bytes=10-5"), 100), RangeParse::Invalid);
        assert_eq!(parse_range(Some("items=0-5"), 100), RangeParse::Invalid);

        assert!(matches_etag(Some("\"abc\""), "\"abc\""));
        assert!(matches_etag(Some("W/\"abc\", \"def\""), "\"abc\""));
        assert!(!matches_etag(Some("\"xyz\""), "\"abc\""));

        assert_eq!(
            file_name_from_header(Some("dir%2Fsub%5Cplan%2001"), UploadKind::Pdf).unwrap(),
            "plan 01.pdf"
        );
        assert_eq!(
            file_name_from_header(Some("photo.jpeg"), UploadKind::Image).unwrap(),
            "photo.jpeg"
        );
        assert_eq!(webp_name("photo.JPEG"), "photo.webp");
        assert_eq!(drawing_file_name(Some("A/B:C"), "1"), "A_B_C_Rev-1.pdf");

        assert_eq!(
            detect_image_mime(&[0xff, 0xd8, 0xff, 0xe0]),
            Some("image/jpeg")
        );
        assert_eq!(
            detect_image_mime(b"\x89PNG\r\n\x1a\nxxxx"),
            Some("image/png")
        );
        assert_eq!(
            detect_image_mime(b"RIFF\x10\x00\x00\x00WEBP"),
            Some("image/webp")
        );
        assert_eq!(detect_image_mime(b"<svg></svg>"), None);

        assert!(content_disposition("inline", "A B.pdf").contains("filename*=UTF-8''A%20B.pdf"));
    }
}
