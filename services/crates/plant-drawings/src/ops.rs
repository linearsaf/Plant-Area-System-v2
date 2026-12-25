//! Operator CLI logic for Drawing Control (`reconcile`, `storage-copy`, `import-legacy`).
//! Uses `DrawingsStorage` (`fs` & `s3` via `object_store`) and never leaks credentials in errors.
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::time::Instant;

use plant_common::errors::AppError;
use serde::Serialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use sqlx::{PgPool, Row};
use tokio::io::AsyncReadExt;

use crate::files::{StageUploadInput, UploadKind, stage_upload};
use crate::renderer_client::RendererClient;
use crate::storage::DrawingsStorage;
use crate::workflow::DrawingActor;
use crate::writes_drawings::create_legacy_drawing;

#[derive(Clone, Debug)]
pub struct DrawingFileRow {
    pub id: String,
    pub status: String,
    pub storage_key: String,
    pub size_bytes: i64,
    pub sha256: String,
    pub mime_type: String,
    pub thumb_storage_key: Option<String>,
    pub thumb_size_bytes: Option<i64>,
    pub thumb_sha256: Option<String>,
}

impl DrawingFileRow {
    fn objects(&self) -> Vec<(String, String, u64, String, &'static str)> {
        let mut out = vec![(
            self.id.clone(),
            self.storage_key.clone(),
            self.size_bytes.max(0) as u64,
            self.sha256.clone(),
            if self.mime_type == "image/webp" {
                "image/webp"
            } else {
                "application/pdf"
            },
        )];
        if let (Some(key), Some(size), Some(sha)) = (
            &self.thumb_storage_key,
            self.thumb_size_bytes,
            &self.thumb_sha256,
        ) {
            out.push((
                format!("{}:thumb", self.id),
                key.clone(),
                size.max(0) as u64,
                sha.clone(),
                "image/webp",
            ));
        }
        out
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReconcileReport {
    pub event: &'static str,
    pub driver: String,
    pub hash_checked: bool,
    pub rows: usize,
    pub ok: usize,
    pub missing: Vec<String>,
    pub size_mismatch: Vec<String>,
    pub hash_mismatch: Vec<String>,
    pub orphaned_objects_remaining: Vec<String>,
    pub unknown_objects: Vec<String>,
}

impl ReconcileReport {
    pub fn has_errors(&self) -> bool {
        !self.missing.is_empty() || !self.size_mismatch.is_empty() || !self.hash_mismatch.is_empty()
    }
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageCopyReport {
    pub event: &'static str,
    pub dry_run: bool,
    pub total: usize,
    pub copied: usize,
    pub skipped: usize,
    pub failed: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyImportRow {
    pub number: String,
    pub title: String,
    pub hac: String,
    pub other_hacs: Vec<String>,
    pub description: String,
    pub revision_no: String,
    pub legacy_note: String,
    pub discipline: String,
    pub drawn_by: String,
    pub output_pdf: String,
    pub page_count: i32,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum LegacyImportOutcome {
    Ok(Box<LegacyImportRow>),
    Err { number: String, error: String },
}

#[derive(Clone, Debug)]
pub struct LegacyImportOpts {
    pub dir: PathBuf,
    pub uploader_id: String,
    pub uploader_name: String,
    pub uploader_role: String,
    pub dry_run: bool,
    pub offline: bool,
    pub compress: bool,
    pub limit: Option<usize>,
    pub only: Option<BTreeSet<String>>,
    pub report_path: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LegacyImportSummary {
    pub event: &'static str,
    pub dry_run: bool,
    pub offline: bool,
    pub compress: bool,
    pub selected: usize,
    pub imported: usize,
    pub would_import: usize,
    pub skipped_existing: usize,
    pub failed: usize,
    pub failures: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stopped: Option<String>,
    pub report: String,
    pub seconds: u64,
}

/// Strips URLs, credentials, or query strings so ops CLI stderr never leaks DB/S3/Meili secrets.
pub fn sanitize_ops_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("postgres://")
        || lower.contains("postgresql://")
        || lower.contains("secret")
        || lower.contains("password")
        || lower.contains("authorization")
        || lower.contains("bearer ")
        || lower.contains("access_key")
        || lower.contains("master_key")
        || lower.contains("meili_master_key")
    {
        return "Operasi gagal; periksa konfigurasi koneksi dan kredensial (detail sensitif tidak dicatat).".to_string();
    }
    raw.chars().take(240).collect()
}

pub async fn fetch_drawing_file_rows(pool: &PgPool) -> Result<Vec<DrawingFileRow>, AppError> {
    let rows = sqlx::query(
        "SELECT id, status, storage_key, size_bytes, sha256, mime_type, \
         thumb_storage_key, thumb_size_bytes, thumb_sha256 FROM drawing_files",
    )
    .fetch_all(pool)
    .await
    .map_err(|_| {
        AppError::unavailable(
            "Periksa DRAWINGS_DATABASE_URL dan konfigurasi storage; detail koneksi tidak dicatat.",
            "DB_UNAVAILABLE",
        )
    })?;

    let mut out = Vec::with_capacity(rows.len());
    for r in rows {
        out.push(DrawingFileRow {
            id: r
                .try_get("id")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            status: r
                .try_get("status")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            storage_key: r
                .try_get("storage_key")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            size_bytes: r
                .try_get("size_bytes")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            sha256: r
                .try_get("sha256")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            mime_type: r
                .try_get("mime_type")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            thumb_storage_key: r
                .try_get("thumb_storage_key")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            thumb_size_bytes: r
                .try_get("thumb_size_bytes")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
            thumb_sha256: r
                .try_get("thumb_sha256")
                .map_err(|_| AppError::internal("Skema drawing_files tidak sesuai."))?,
        });
    }
    Ok(out)
}

pub async fn reconcile(
    pool: &PgPool,
    storage: &DrawingsStorage,
    with_hash: bool,
) -> Result<ReconcileReport, AppError> {
    let rows = fetch_drawing_file_rows(pool).await?;
    reconcile_rows(&rows, storage, with_hash).await
}

pub async fn reconcile_rows(
    rows: &[DrawingFileRow],
    storage: &DrawingsStorage,
    with_hash: bool,
) -> Result<ReconcileReport, AppError> {
    let mut report = ReconcileReport {
        event: "drawings.reconcile",
        driver: storage.driver().to_string(),
        hash_checked: with_hash,
        rows: 0,
        ok: 0,
        missing: Vec::new(),
        size_mismatch: Vec::new(),
        hash_mismatch: Vec::new(),
        orphaned_objects_remaining: Vec::new(),
        unknown_objects: Vec::new(),
    };

    let mut by_key: HashMap<String, (&str, &str)> = HashMap::new();
    for row in rows {
        for (_, key, _, _, _) in row.objects() {
            by_key.insert(key, (row.id.as_str(), row.status.as_str()));
        }
    }

    for row in rows {
        if row.status == "orphaned" {
            continue;
        }
        report.rows += 1;
        let mut row_ok = true;
        for (label, key, expected_size, expected_sha, _) in row.objects() {
            let Some(actual_size) = storage.head_size(&key).await? else {
                report.missing.push(label);
                row_ok = false;
                continue;
            };
            if actual_size != expected_size {
                report.size_mismatch.push(label);
                row_ok = false;
                continue;
            }
            if with_hash {
                let actual_sha = storage.sha256_object(&key).await?;
                if actual_sha != expected_sha {
                    report.hash_mismatch.push(label);
                    row_ok = false;
                }
            }
        }
        if row_ok {
            report.ok += 1;
        }
    }

    for key in storage.list_all_keys().await? {
        if !key.starts_with("files/") {
            continue;
        }
        match by_key.get(&key) {
            None => report.unknown_objects.push(key),
            Some((id, status)) if *status == "orphaned" => {
                report.orphaned_objects_remaining.push((*id).to_string());
            }
            Some(_) => {}
        }
    }

    report.missing.sort();
    report.size_mismatch.sort();
    report.hash_mismatch.sort();
    report.orphaned_objects_remaining.sort();
    report.unknown_objects.sort();
    Ok(report)
}

pub async fn storage_copy(
    pool: &PgPool,
    src: &DrawingsStorage,
    dst: &DrawingsStorage,
    dry_run: bool,
) -> Result<StorageCopyReport, AppError> {
    let rows = fetch_drawing_file_rows(pool).await?;
    Ok(storage_copy_rows(&rows, src, dst, dry_run).await)
}

pub async fn storage_copy_rows(
    rows: &[DrawingFileRow],
    src: &DrawingsStorage,
    dst: &DrawingsStorage,
    dry_run: bool,
) -> StorageCopyReport {
    let mut summary = StorageCopyReport {
        event: "drawings.storage_copy",
        dry_run,
        total: 0,
        copied: 0,
        skipped: 0,
        failed: Vec::new(),
    };

    let Some(src_root) = src.fs_root().map(Path::to_path_buf) else {
        summary
            .failed
            .push("Sumber penyalinan harus driver fs (DRAWINGS_STORAGE_PATH).".to_string());
        return summary;
    };

    for row in rows {
        if row.status == "orphaned" {
            continue;
        }
        for (label, key, expected_size, expected_sha, mime) in row.objects() {
            summary.total += 1;
            let outcome: Result<bool, String> = async {
                if let Some(existing_size) = dst
                    .head_size(&key)
                    .await
                    .map_err(|_| "Gagal membaca metadata target.".to_string())?
                {
                    if existing_size == expected_size {
                        let existing_sha = dst
                            .sha256_object(&key)
                            .await
                            .map_err(|_| "Gagal membaca hash target.".to_string())?;
                        if existing_sha == expected_sha {
                            return Ok(false); // skipped
                        }
                    }
                    return Err("Objek target ada tetapi berbeda; tidak ditimpa.".to_string());
                }

                let local_size = src
                    .head_size(&key)
                    .await
                    .map_err(|_| "Gagal membaca metadata sumber.".to_string())?;
                if local_size != Some(expected_size) {
                    return Err("Objek sumber hilang atau ukurannya berbeda.".to_string());
                }
                let local_sha = src
                    .sha256_object(&key)
                    .await
                    .map_err(|_| "Gagal membaca hash sumber.".to_string())?;
                if local_sha != expected_sha {
                    return Err("Hash sumber berbeda.".to_string());
                }

                if dry_run {
                    return Ok(true);
                }

                let src_path = src_root.join(&key);
                dst.put_file(&key, &src_path, expected_size, mime, &expected_sha)
                    .await
                    .map_err(|_| "Gagal menulis objek ke target.".to_string())?;
                let verify_sha = dst
                    .sha256_object(&key)
                    .await
                    .map_err(|_| "Gagal memverifikasi objek target.".to_string())?;
                if verify_sha != expected_sha {
                    return Err("Verifikasi hash target gagal.".to_string());
                }
                Ok(true)
            }
            .await;

            match outcome {
                Ok(true) => summary.copied += 1,
                Ok(false) => summary.skipped += 1,
                Err(msg) => summary.failed.push(format!("{label}: {msg}")),
            }
        }
    }

    summary
}

/// Minimal RFC-4180 CSV parser (strips UTF-8 BOM, supports quoted fields & `""` escapes).
pub fn parse_csv(input: &str) -> Result<Vec<BTreeMap<String, String>>, String> {
    let text = input.strip_prefix('\u{feff}').unwrap_or(input);
    let mut records: Vec<Vec<String>> = Vec::new();
    let mut row: Vec<String> = Vec::new();
    let mut field = String::new();
    let mut chars = text.chars().peekable();
    let mut in_quotes = false;
    let mut field_started = false;

    while let Some(ch) = chars.next() {
        if in_quotes {
            if ch == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    field.push('"');
                } else {
                    in_quotes = false;
                    if let Some(&next) = chars.peek()
                        && next != ','
                        && next != '\n'
                        && next != '\r'
                    {
                        return Err("Karakter tak terduga setelah tanda kutip CSV.".to_string());
                    }
                }
            } else {
                field.push(ch);
            }
            continue;
        }

        match ch {
            '"' if !field_started => {
                in_quotes = true;
                field_started = true;
            }
            ',' => {
                row.push(std::mem::take(&mut field));
                field_started = false;
            }
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                }
                row.push(std::mem::take(&mut field));
                if !(row.len() == 1 && row[0].is_empty()) {
                    records.push(std::mem::take(&mut row));
                } else {
                    row.clear();
                }
                field_started = false;
            }
            '\n' => {
                row.push(std::mem::take(&mut field));
                if !(row.len() == 1 && row[0].is_empty()) {
                    records.push(std::mem::take(&mut row));
                } else {
                    row.clear();
                }
                field_started = false;
            }
            other => {
                field.push(other);
                field_started = true;
            }
        }
    }

    if in_quotes {
        return Err("Tanda kutip CSV tidak ditutup.".to_string());
    }
    if field_started || !row.is_empty() {
        row.push(field);
        if !(row.len() == 1 && row[0].is_empty()) {
            records.push(row);
        }
    }

    let Some(header) = records.first().cloned() else {
        return Ok(Vec::new());
    };
    let mut out = Vec::with_capacity(records.len().saturating_sub(1));
    for rec in records.into_iter().skip(1) {
        let mut map = BTreeMap::new();
        for (i, col) in header.iter().enumerate() {
            map.insert(
                col.trim().to_string(),
                rec.get(i).cloned().unwrap_or_default(),
            );
        }
        out.push(map);
    }
    Ok(out)
}

fn is_valid_output_pdf(s: &str) -> bool {
    let Some(rest) = s.strip_prefix("pdf/") else {
        return false;
    };
    let Some(stem) = rest.strip_suffix(".pdf") else {
        return false;
    };
    !stem.is_empty()
        && stem.len() <= 120
        && stem
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
        && !stem.contains("..")
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn is_valid_hac(s: &str) -> bool {
    let len = s.chars().count();
    len > 0 && len <= 40
}

fn normalize_hac(s: &str) -> String {
    s.trim().to_ascii_uppercase()
}

pub fn validate_legacy_import_row(
    manifest: &BTreeMap<String, String>,
    conversion: Option<&BTreeMap<String, String>>,
) -> LegacyImportOutcome {
    fn get<'a>(m: &'a BTreeMap<String, String>, k: &str) -> &'a str {
        m.get(k).map(|s| s.trim()).unwrap_or("")
    }
    let number = get(manifest, "number").to_string();
    let fail = |error: &str| LegacyImportOutcome::Err {
        number: number.clone(),
        error: error.to_string(),
    };

    if number.is_empty() || number.len() > 100 {
        return fail("Drawing No. wajib 1–100 karakter.");
    }
    let title = get(manifest, "title");
    if title.is_empty() || title.len() > 255 {
        return fail("Drawing Title wajib 1–255 karakter.");
    }
    let hac_raw = normalize_hac(get(manifest, "hac"));
    if !is_valid_hac(&hac_raw) {
        return fail("Format HAC tidak valid.");
    }
    let mut other_hacs: Vec<String> = Vec::new();
    let mut seen_hacs: HashSet<String> = HashSet::new();
    seen_hacs.insert(hac_raw.clone());
    for part in get(manifest, "hac_all").split('|') {
        let h = normalize_hac(part);
        if h.is_empty() {
            continue;
        }
        if !is_valid_hac(&h) {
            return fail("Format HAC lain di hac_all tidak valid.");
        }
        if seen_hacs.insert(h.clone()) {
            other_hacs.push(h);
        }
    }
    let description = get(manifest, "description");
    if description.len() > 2000 {
        return fail("Deskripsi maksimal 2000 karakter.");
    }
    let revision_no = get(manifest, "revision_no");
    if revision_no.is_empty() || revision_no.len() > 20 {
        return fail("Revision No. tidak valid.");
    }
    let legacy_note = get(manifest, "legacy_note");
    if legacy_note.is_empty() || legacy_note.len() > 1000 {
        return fail("Catatan Legacy wajib 1–1000 karakter.");
    }
    let discipline = get(manifest, "discipline");
    if discipline.is_empty() {
        return fail("Discipline wajib diisi.");
    }
    let drawn_by = get(manifest, "drawn_by");
    if drawn_by.is_empty() || drawn_by.len() > 100 {
        return fail("Drawn by harus 1–100 karakter.");
    }
    let output_pdf = get(manifest, "output_pdf");
    if !is_valid_output_pdf(output_pdf) {
        return fail("output_pdf harus berbentuk pdf/<nama>.pdf.");
    }
    let Ok(page_count) = get(manifest, "page_count").parse::<i32>() else {
        return fail("page_count tidak valid.");
    };
    if page_count < 1 {
        return fail("page_count tidak valid.");
    }
    let Some(conv) = conversion else {
        return fail("Tidak ada baris conversion.csv untuk drawing ini.");
    };
    if get(conv, "status") == "GAGAL" {
        let detail = get(conv, "detail");
        let msg = if detail.is_empty() {
            "tanpa keterangan"
        } else {
            detail
        };
        return fail(&format!("Konversi gagal: {msg}."));
    }
    if get(conv, "output_pdf") != output_pdf {
        return fail("output_pdf berbeda antara manifest dan conversion.");
    }
    if get(conv, "pages").parse::<i32>().ok() != Some(page_count) {
        return fail("Jumlah halaman berbeda antara manifest dan conversion.");
    }
    let Ok(size) = get(conv, "size").parse::<u64>() else {
        return fail("Ukuran PDF tidak valid.");
    };
    if size < 1 {
        return fail("Ukuran PDF tidak valid.");
    }
    let sha256 = get(conv, "sha256");
    if !is_sha256_hex(sha256) {
        return fail("SHA-256 PDF tidak valid.");
    }

    LegacyImportOutcome::Ok(Box::new(LegacyImportRow {
        number,
        title: title.to_string(),
        hac: hac_raw,
        other_hacs,
        description: description.to_string(),
        revision_no: revision_no.to_string(),
        legacy_note: legacy_note.to_string(),
        discipline: discipline.to_string(),
        drawn_by: drawn_by.to_string(),
        output_pdf: output_pdf.to_string(),
        page_count,
        size,
        sha256: sha256.to_string(),
    }))
}

pub fn legacy_import_key(number: &str, file_id: &str) -> String {
    let safe: String = number
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | ':' | '-') {
                c
            } else {
                '_'
            }
        })
        .take(70)
        .collect();
    format!("legacy-import:{safe}:{file_id}")
}

async fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|_| "File PDF tidak ditemukan.".to_string())?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .await
            .map_err(|_| "Gagal membaca file PDF.".to_string())?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn csv_cell(v: &str) -> String {
    if v.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", v.replace('"', "\"\""))
    } else {
        v.to_string()
    }
}

pub async fn import_legacy(
    pool: Option<&PgPool>,
    storage: Option<&DrawingsStorage>,
    renderer: Option<&RendererClient>,
    opts: LegacyImportOpts,
) -> Result<LegacyImportSummary, String> {
    if opts.offline && !opts.dry_run {
        return Err("--offline hanya berlaku bersama --dry-run.".to_string());
    }
    let started = Instant::now();
    let mut report: Vec<(String, &'static str, String, String)> = Vec::new();
    let mut note = |number: &str, result: &'static str, detail: &str, drawing_id: &str| {
        report.push((
            number.to_string(),
            result,
            drawing_id.to_string(),
            detail.to_string(),
        ));
    };

    let conv_text = tokio::fs::read_to_string(opts.dir.join("conversion.csv"))
        .await
        .map_err(|_| "Tidak dapat membaca conversion.csv.".to_string())?;
    let conv_rows = parse_csv(&conv_text)?;
    let conv_map: HashMap<String, BTreeMap<String, String>> = conv_rows
        .into_iter()
        .filter_map(|r| r.get("number").cloned().map(|n| (n, r)))
        .collect();

    let manifest_text = tokio::fs::read_to_string(opts.dir.join("manifest.csv"))
        .await
        .map_err(|_| "Tidak dapat membaca manifest.csv.".to_string())?;
    let mut source = parse_csv(&manifest_text)?;
    if let Some(ref only) = opts.only {
        source.retain(|r| r.get("number").is_some_and(|n| only.contains(n.trim())));
    }
    if let Some(limit) = opts.limit {
        source.truncate(limit);
    }
    if source.is_empty() {
        return Err("Tidak ada baris manifest yang dipilih.".to_string());
    }
    let selected = source.len();

    let mut seen_numbers: HashSet<String> = HashSet::new();
    let mut rows: Vec<LegacyImportRow> = Vec::new();
    for raw in &source {
        let num = raw.get("number").map(String::as_str).unwrap_or("");
        match validate_legacy_import_row(raw, conv_map.get(num)) {
            LegacyImportOutcome::Err { number, error } => {
                note(&number, "failed", &error, "");
            }
            LegacyImportOutcome::Ok(row) => {
                let key = row.number.to_ascii_uppercase();
                if !seen_numbers.insert(key) {
                    note(
                        &row.number,
                        "failed",
                        "Drawing Number ganda di manifest.",
                        "",
                    );
                    continue;
                }
                rows.push(*row);
            }
        }
    }

    let mut verified: Vec<LegacyImportRow> = Vec::new();
    for row in rows {
        let path = opts.dir.join(&row.output_pdf);
        let meta = match tokio::fs::metadata(&path).await {
            Ok(m) => m,
            Err(_) => {
                note(&row.number, "failed", "File PDF tidak ditemukan.", "");
                continue;
            }
        };
        if meta.len() != row.size {
            note(
                &row.number,
                "failed",
                "Ukuran PDF berbeda dari conversion.csv.",
                "",
            );
            continue;
        }
        match sha256_file(&path).await {
            Ok(sha) if sha == row.sha256 => verified.push(row),
            Ok(_) => note(
                &row.number,
                "failed",
                "SHA-256 PDF berbeda dari conversion.csv.",
                "",
            ),
            Err(err) => note(&row.number, "failed", &err, ""),
        }
    }

    let mut stopped: Option<String> = None;
    if opts.offline {
        for row in &verified {
            note(
                &row.number,
                "would_import",
                "Database tidak diperiksa (--offline).",
                "",
            );
        }
    } else {
        if opts.uploader_id.len() != 36
            || !opts
                .uploader_id
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b) || b == b'-')
        {
            return Err("--uploader-id harus ID akun pengunggah.".to_string());
        }
        let name = opts.uploader_name.trim();
        if name.is_empty() || name.len() > 100 {
            return Err("--uploader-name harus 1–100 karakter.".to_string());
        }
        if opts.uploader_role != "admin" && opts.uploader_role != "leader" {
            return Err("--uploader-role harus admin atau leader.".to_string());
        }
        let pool = pool.ok_or_else(|| "DRAWINGS_DATABASE_URL wajib diisi.".to_string())?;
        let disc_rows = sqlx::query("SELECT id, name FROM disciplines WHERE active = true")
            .fetch_all(pool)
            .await
            .map_err(|_| "Gagal membaca master discipline.".to_string())?;
        let mut disciplines: HashMap<String, String> = HashMap::new();
        for r in disc_rows {
            let id: String = r
                .try_get("id")
                .map_err(|_| "Skema discipline tidak valid.".to_string())?;
            let nm: String = r
                .try_get("name")
                .map_err(|_| "Skema discipline tidak valid.".to_string())?;
            disciplines.insert(nm.to_ascii_lowercase(), id);
        }
        let mut missing_disc: BTreeSet<String> = BTreeSet::new();
        for row in &verified {
            if !disciplines.contains_key(&row.discipline.to_ascii_lowercase()) {
                missing_disc.insert(row.discipline.clone());
            }
        }
        if !missing_disc.is_empty() {
            let list: Vec<String> = missing_disc.into_iter().collect();
            return Err(format!(
                "Discipline belum ada atau nonaktif di master: {}.",
                list.join(", ")
            ));
        }

        let mut existing: HashMap<String, (String, String)> = HashMap::new();
        for chunk in verified.chunks(500) {
            let nums: Vec<String> = chunk.iter().map(|r| r.number.clone()).collect();
            let found = sqlx::query(
                "SELECT id, number, source FROM drawings \
                 WHERE number = ANY($1) AND voided_at IS NULL",
            )
            .bind(&nums)
            .fetch_all(pool)
            .await
            .map_err(|_| "Gagal memeriksa nomor drawing eksisting.".to_string())?;
            for r in found {
                let id: String = r.try_get("id").unwrap_or_default();
                let num: String = r.try_get("number").unwrap_or_default();
                let src: String = r.try_get("source").unwrap_or_default();
                existing.insert(num.to_ascii_uppercase(), (id, src));
            }
        }

        let actor = DrawingActor {
            id: &opts.uploader_id,
            name,
            role: &opts.uploader_role,
        };
        let work_dir = if opts.dry_run {
            None
        } else {
            let d = std::env::temp_dir().join(format!("legacy-import-{}", uuid::Uuid::new_v4()));
            tokio::fs::create_dir_all(&d)
                .await
                .map_err(|_| "Gagal membuat direktori kerja sementara.".to_string())?;
            Some(d)
        };

        for (idx, row) in verified.iter().enumerate() {
            if let Some((taken_id, taken_src)) = existing.get(&row.number.to_ascii_uppercase()) {
                let detail = if taken_src == "legacy" {
                    "Sudah diimpor."
                } else {
                    "Nomor dipakai drawing non-legacy."
                };
                note(&row.number, "skipped_existing", detail, taken_id);
                continue;
            }
            let Some(ref wd) = work_dir else {
                note(&row.number, "would_import", "", "");
                continue;
            };
            let storage =
                storage.ok_or_else(|| "Konfigurasi storage drawing diperlukan.".to_string())?;
            let renderer =
                renderer.ok_or_else(|| "DRAWINGS_RENDERER_URL wajib diisi.".to_string())?;

            let copy_path = wd.join(format!("upload-{idx}.pdf"));
            let res: Result<String, AppError> = async {
                tokio::fs::copy(opts.dir.join(&row.output_pdf), &copy_path)
                    .await
                    .map_err(|_| AppError::internal("Gagal menyalin PDF ke folder sementara."))?;
                let mut head = vec![0u8; 16];
                let mut f = tokio::fs::File::open(&copy_path)
                    .await
                    .map_err(|_| AppError::internal("Gagal membuka salinan PDF."))?;
                let read = f
                    .read(&mut head)
                    .await
                    .map_err(|_| AppError::internal("Gagal membaca header PDF."))?;
                head.truncate(read);
                drop(f);

                let staged = stage_upload(
                    pool,
                    storage,
                    renderer,
                    StageUploadInput {
                        actor_id: actor.id,
                        actor_name: actor.name,
                        kind: UploadKind::Pdf,
                        name: format!("{}.pdf", row.number),
                        declared_type: "application/pdf".to_string(),
                        temp_path: &copy_path,
                        raw_size: row.size,
                        raw_sha256: row.sha256.clone(),
                        head,
                        compress_pdf: opts.compress,
                    },
                )
                .await?;
                if staged.page_count != Some(row.page_count) {
                    return Err(AppError::bad_request(format!(
                        "Jumlah halaman {} berbeda dari manifest {}.",
                        staged.page_count.unwrap_or(0),
                        row.page_count
                    )));
                }
                let disc_id = disciplines
                    .get(&row.discipline.to_ascii_lowercase())
                    .cloned()
                    .unwrap_or_default();
                let payload = json!({
                    "number": row.number,
                    "title": row.title,
                    "hac": row.hac,
                    "otherHacs": row.other_hacs,
                    "disciplineId": disc_id,
                    "description": row.description,
                    "revisionNo": row.revision_no,
                    "ownerId": actor.id,
                    "legacyNote": row.legacy_note,
                    "fileId": staged.file_id,
                });
                let key = legacy_import_key(&row.number, &staged.file_id);
                let created = create_legacy_drawing(pool, &actor, payload, Some(&key), &[]).await?;
                Ok(created
                    .body
                    .get("id")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string())
            }
            .await;

            match res {
                Ok(id) => note(&row.number, "imported", "", &id),
                Err(err) if err.status_and_code().1 == "DUPLICATE_NUMBER" => {
                    note(
                        &row.number,
                        "skipped_existing",
                        "Nomor dipakai drawing lain.",
                        "",
                    );
                }
                Err(err) => {
                    let status = err.status_and_code().0.as_u16();
                    let msg = err.to_string();
                    note(&row.number, "failed", &sanitize_ops_error(&msg), "");
                    if status == 503 {
                        stopped = Some(
                            "Penyimpanan tidak tersedia; impor dihentikan. Jalankan ulang untuk melanjutkan."
                                .to_string(),
                        );
                        break;
                    }
                }
            }

            if (idx + 1) % 100 == 0 {
                eprintln!(
                    "{}",
                    json!({
                        "event": "drawings.legacy_import_progress",
                        "done": idx + 1,
                        "of": verified.len(),
                    })
                );
            }
        }

        if let Some(wd) = work_dir {
            let _ = tokio::fs::remove_dir_all(&wd).await;
        }
    }

    let target = opts.report_path.unwrap_or_else(|| {
        opts.dir.join(if opts.dry_run {
            "import-dry-run.csv"
        } else {
            "import-report.csv"
        })
    });
    let mut csv_out = String::from("\u{feff}number,result,drawing_id,detail\n");
    for (num, res, id, detail) in &report {
        csv_out.push_str(&format!(
            "{},{},{},{}\n",
            csv_cell(num),
            csv_cell(res),
            csv_cell(id),
            csv_cell(detail)
        ));
    }
    tokio::fs::write(&target, csv_out)
        .await
        .map_err(|_| "Gagal menulis file laporan CSV.".to_string())?;

    let count = |k: &str| report.iter().filter(|(_, r, _, _)| *r == k).count();
    let failures: Vec<String> = report
        .iter()
        .filter(|(_, r, _, _)| *r == "failed")
        .take(20)
        .map(|(n, _, _, d)| format!("{n}: {d}"))
        .collect();
    let failed_count = count("failed");

    Ok(LegacyImportSummary {
        event: "drawings.legacy_import",
        dry_run: opts.dry_run,
        offline: opts.offline,
        compress: opts.compress,
        selected,
        imported: count("imported"),
        would_import: count("would_import"),
        skipped_existing: count("skipped_existing"),
        failed: failed_count,
        failures,
        stopped,
        report: target.to_string_lossy().to_string(),
        seconds: started.elapsed().as_secs(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::DrawingsStorageConfig;
    use chrono::Utc;
    use uuid::Uuid;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("plant-drw-ops-{tag}-{}", Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn sha(bytes: &[u8]) -> String {
        hex::encode(Sha256::digest(bytes))
    }

    #[tokio::test]
    async fn reconcile_detects_missing_size_hash_mismatch_orphan_and_unknown() {
        let dir = temp_dir("reconcile");
        let storage =
            DrawingsStorage::from_config(&DrawingsStorageConfig::Fs { root: dir.clone() }).unwrap();

        let id_ok = Uuid::new_v4().to_string();
        let id_missing = Uuid::new_v4().to_string();
        let id_size = Uuid::new_v4().to_string();
        let id_hash = Uuid::new_v4().to_string();
        let id_orphan = Uuid::new_v4().to_string();
        let id_unknown = Uuid::new_v4().to_string();
        let now = Utc::now();

        let k_ok = crate::storage::make_storage_key(&id_ok, "pdf", now).unwrap();
        let k_ok_thumb = crate::storage::make_thumb_key(&id_ok, now).unwrap();
        let k_missing = crate::storage::make_storage_key(&id_missing, "pdf", now).unwrap();
        let k_size = crate::storage::make_storage_key(&id_size, "pdf", now).unwrap();
        let k_hash = crate::storage::make_storage_key(&id_hash, "pdf", now).unwrap();
        let k_orphan = crate::storage::make_storage_key(&id_orphan, "pdf", now).unwrap();
        let k_unknown = crate::storage::make_storage_key(&id_unknown, "pdf", now).unwrap();

        let write_obj = |key: &str, data: &[u8]| {
            let p = dir.join(key);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, data).unwrap();
        };
        write_obj(&k_ok, b"%PDF-ok");
        write_obj(&k_ok_thumb, b"RIFFthumb");
        write_obj(&k_size, b"short");
        write_obj(&k_hash, b"corrupt!");
        write_obj(&k_orphan, b"orphan");
        write_obj(&k_unknown, b"unknown");

        let rows = vec![
            DrawingFileRow {
                id: id_ok.clone(),
                status: "attached".into(),
                storage_key: k_ok,
                size_bytes: 7,
                sha256: sha(b"%PDF-ok"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: Some(k_ok_thumb),
                thumb_size_bytes: Some(9),
                thumb_sha256: Some(sha(b"RIFFthumb")),
            },
            DrawingFileRow {
                id: id_missing.clone(),
                status: "staged".into(),
                storage_key: k_missing,
                size_bytes: 10,
                sha256: sha(b"0123456789"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
            DrawingFileRow {
                id: id_size.clone(),
                status: "attached".into(),
                storage_key: k_size,
                size_bytes: 99,
                sha256: sha(b"short"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
            DrawingFileRow {
                id: id_hash.clone(),
                status: "attached".into(),
                storage_key: k_hash,
                size_bytes: 8,
                sha256: sha(b"expected"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
            DrawingFileRow {
                id: id_orphan.clone(),
                status: "orphaned".into(),
                storage_key: k_orphan,
                size_bytes: 6,
                sha256: sha(b"orphan"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
        ];

        let report = reconcile_rows(&rows, &storage, true).await.unwrap();
        assert_eq!(report.event, "drawings.reconcile");
        assert_eq!(report.rows, 4);
        assert_eq!(report.ok, 1);
        assert_eq!(report.missing, vec![id_missing]);
        assert_eq!(report.size_mismatch, vec![id_size]);
        assert_eq!(report.hash_mismatch, vec![id_hash]);
        assert_eq!(report.orphaned_objects_remaining, vec![id_orphan]);
        assert_eq!(report.unknown_objects, vec![k_unknown]);
        assert!(report.has_errors());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn storage_copy_skips_matching_refuses_overwrite_on_mismatch_and_copies_with_readback() {
        let src_dir = temp_dir("copy-src");
        let dst_dir = temp_dir("copy-dst");
        let src = DrawingsStorage::from_config(&DrawingsStorageConfig::Fs {
            root: src_dir.clone(),
        })
        .unwrap();
        let dst = DrawingsStorage::from_config(&DrawingsStorageConfig::Fs {
            root: dst_dir.clone(),
        })
        .unwrap();
        let now = Utc::now();

        let id_new = Uuid::new_v4().to_string();
        let id_skip = Uuid::new_v4().to_string();
        let id_conflict = Uuid::new_v4().to_string();
        let k_new = crate::storage::make_storage_key(&id_new, "pdf", now).unwrap();
        let k_skip = crate::storage::make_storage_key(&id_skip, "pdf", now).unwrap();
        let k_conflict = crate::storage::make_storage_key(&id_conflict, "pdf", now).unwrap();

        let put = |root: &Path, key: &str, data: &[u8]| {
            let p = root.join(key);
            std::fs::create_dir_all(p.parent().unwrap()).unwrap();
            std::fs::write(&p, data).unwrap();
        };
        put(&src_dir, &k_new, b"%PDF-new-content");
        put(&src_dir, &k_skip, b"%PDF-same");
        put(&dst_dir, &k_skip, b"%PDF-same");
        put(&src_dir, &k_conflict, b"%PDF-source-real");
        put(&dst_dir, &k_conflict, b"%PDF-do-not-over");

        let rows = vec![
            DrawingFileRow {
                id: id_new,
                status: "attached".into(),
                storage_key: k_new.clone(),
                size_bytes: 16,
                sha256: sha(b"%PDF-new-content"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
            DrawingFileRow {
                id: id_skip,
                status: "attached".into(),
                storage_key: k_skip,
                size_bytes: 9,
                sha256: sha(b"%PDF-same"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
            DrawingFileRow {
                id: id_conflict.clone(),
                status: "attached".into(),
                storage_key: k_conflict.clone(),
                size_bytes: 16,
                sha256: sha(b"%PDF-source-real"),
                mime_type: "application/pdf".into(),
                thumb_storage_key: None,
                thumb_size_bytes: None,
                thumb_sha256: None,
            },
        ];

        let summary = storage_copy_rows(&rows, &src, &dst, false).await;
        assert_eq!(summary.total, 3);
        assert_eq!(summary.copied, 1);
        assert_eq!(summary.skipped, 1);
        assert_eq!(summary.failed.len(), 1);
        assert!(summary.failed[0].contains(&id_conflict));
        assert!(summary.failed[0].contains("tidak ditimpa"));
        // Verify new file copied accurately and conflicting file untouched.
        assert_eq!(
            std::fs::read(dst_dir.join(&k_new)).unwrap(),
            b"%PDF-new-content"
        );
        assert_eq!(
            std::fs::read(dst_dir.join(&k_conflict)).unwrap(),
            b"%PDF-do-not-over"
        );

        let _ = std::fs::remove_dir_all(&src_dir);
        let _ = std::fs::remove_dir_all(&dst_dir);
    }

    #[tokio::test]
    async fn legacy_import_parser_validates_manifest_and_rejects_duplicate_numbers() {
        let dir = temp_dir("legacy");
        let pdf_dir = dir.join("pdf");
        std::fs::create_dir_all(&pdf_dir).unwrap();
        let pdf_bytes = b"%PDF-1.4\n%%EOF\n";
        let pdf_sha = sha(pdf_bytes);
        std::fs::write(pdf_dir.join("DRW-001.pdf"), pdf_bytes).unwrap();

        let manifest = "\u{feff}number,title,hac,hac_all,description,revision_no,legacy_note,discipline,drawn_by,output_pdf,page_count\n\
             DRW-001,\"Bag Filter, \"\"Main\"\"\",561-BF1,561-BF1|562-BF1,Desc,0,Arsip lama,Mechanical,Budi,pdf/DRW-001.pdf,1\n\
             DRW-001,Duplicate,561-BF1,,Desc,0,Arsip,Mechanical,Budi,pdf/DRW-001.pdf,1\n";
        let conversion = format!(
            "number,status,output_pdf,pages,size,sha256,detail\n\
             DRW-001,OK,pdf/DRW-001.pdf,1,{},{pdf_sha},\n",
            pdf_bytes.len()
        );
        std::fs::write(dir.join("manifest.csv"), manifest).unwrap();
        std::fs::write(dir.join("conversion.csv"), conversion).unwrap();

        let summary = import_legacy(
            None,
            None,
            None,
            LegacyImportOpts {
                dir: dir.clone(),
                uploader_id: String::new(),
                uploader_name: String::new(),
                uploader_role: "admin".into(),
                dry_run: true,
                offline: true,
                compress: false,
                limit: None,
                only: None,
                report_path: None,
            },
        )
        .await
        .unwrap();

        assert_eq!(summary.selected, 2);
        assert_eq!(summary.would_import, 1);
        assert_eq!(summary.failed, 1);
        assert!(summary.failures[0].contains("ganda"));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn ops_error_sanitizer_never_leaks_credentials() {
        let raw = "connect failed: postgresql://plant_drawings:super-secret-pw@postgres:5432/plant_drawings";
        let sanitized = sanitize_ops_error(raw);
        assert!(!sanitized.contains("super-secret-pw"));
        assert!(!sanitized.contains("postgresql://"));
        assert_eq!(
            sanitize_ops_error("MEILI_MASTER_KEY=abc123 invalid"),
            "Operasi gagal; periksa konfigurasi koneksi dan kredensial (detail sensitif tidak dicatat)."
        );
    }
}
