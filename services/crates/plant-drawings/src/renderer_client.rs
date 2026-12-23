//! Internal HTTP client for `services/drawings-renderer` (PDF processing, image optimization,
//! QR stamping, page metadata/previews/tiles, and stamp-slot geometry) matching
//! `packages/drawings-core/src/{renderer,stamp,images}.ts` & `packages/contracts/src/drawings-stamp.ts`.
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::{STANDARD as B64_STD, URL_SAFE_NO_PAD as B64_URL};
use bytes::Bytes;
use futures_util::StreamExt;
use plant_common::errors::AppError;
use plant_common::middleware::service_token::TOKEN_HEADER;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio::sync::watch;
use tokio_util::io::ReaderStream;

use crate::models::{StampPlacementDto, StampSlotSuggestionDto};
use crate::storage::{ByteStream, DrawingsStorage};

const METADATA_TIMEOUT: Duration = Duration::from_secs(15);
const IMAGE_TIMEOUT: Duration = Duration::from_secs(10);
const IMAGE_OPTIMIZE_TIMEOUT: Duration = Duration::from_secs(30);
const PDF_PIPELINE_TIMEOUT: Duration = Duration::from_secs(60);

pub const STAMP_ASPECT_RATIO: f64 = 2.75;
pub const STAMP_BASE_A3_HEIGHT_PT: f64 = 64.0;
const RENDERER_MAX_PAGE: u32 = 65_535;
const RENDERER_MAX_ZOOM: u32 = 3;
const RENDERER_MAX_TILE_INDEX: u32 = 255;

#[derive(Clone, Debug)]
pub struct RendererFileRef {
    pub storage_key: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum RendererTarget {
    Pages,
    Preview { page: u32 },
    Tile { page: u32, z: u32, x: u32, y: u32 },
}

#[derive(Clone, Debug)]
pub struct ProcessPdfResult {
    pub compressed: bool,
    pub page_count: i32,
    pub sha256: String,
    pub page1_width_pt: f64,
    pub page1_height_pt: f64,
    pub bytes: Option<Bytes>,
}

#[derive(Clone, Debug)]
pub struct OptimizedImageVariant {
    pub width: u32,
    pub height: u32,
    pub size: u64,
    pub sha256: String,
    pub bytes: Option<Vec<u8>>,
}

#[derive(Clone, Debug)]
pub struct OptimizedImageResult {
    pub converted: bool,
    pub main: OptimizedImageVariant,
    pub thumb: OptimizedImageVariant,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StampPdfMeta {
    pub approved_by: String,
    pub approved_at: String,
    pub revision_no: String,
    pub verify_url: String,
    pub placement: Option<StampPlacementDto>,
    pub auto_slot: bool,
    pub compress: bool,
}

#[derive(Clone, Debug)]
pub struct StampPdfResult {
    pub bytes: Bytes,
    pub sha256: String,
    pub page_count: i32,
    pub placement: StampPlacementDto,
    pub cached: bool,
}

#[derive(Clone, Debug)]
pub struct VisualSize {
    pub width_pt: f64,
    pub height_pt: f64,
}

pub struct RendererProxyResponse {
    pub content_type: &'static str,
    pub content_length: Option<u64>,
    pub stream: ByteStream,
}

type EnsureOutcome = Result<(), &'static str>;
type EnsureMap = Arc<Mutex<HashMap<String, watch::Receiver<Option<EnsureOutcome>>>>>;

struct EnsureGuard {
    map: EnsureMap,
    key: String,
    tx: Option<watch::Sender<Option<EnsureOutcome>>>,
}

impl EnsureGuard {
    fn finish(mut self, outcome: EnsureOutcome) {
        if let Ok(mut guard) = self.map.lock() {
            guard.remove(&self.key);
        }
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(Some(outcome));
        }
    }
}

impl Drop for EnsureGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            if let Ok(mut guard) = self.map.lock() {
                guard.remove(&self.key);
            }
            let _ = tx.send(Some(Err("RENDERER_UNAVAILABLE")));
        }
    }
}

#[derive(Clone)]
pub struct RendererClient {
    http: reqwest::Client,
    base_url: Option<String>,
    service_token: String,
    direct_storage_enabled: bool,
    ensures: EnsureMap,
}

fn unavailable() -> AppError {
    AppError::unavailable(
        "Renderer drawing sementara tidak tersedia.",
        "RENDERER_UNAVAILABLE",
    )
}

fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// Verifies RIFF/WebP output from the sidecar contains only image chunks (no EXIF/XMP/metadata).
pub fn is_clean_webp(b: &[u8]) -> bool {
    if b.len() < 20 || &b[0..4] != b"RIFF" || &b[8..12] != b"WEBP" {
        return false;
    }
    let riff_size = u32::from_le_bytes([b[4], b[5], b[6], b[7]]) as usize;
    if riff_size.saturating_add(8) != b.len() {
        return false;
    }
    let mut offset = 12usize;
    while offset < b.len() {
        if offset + 8 > b.len() {
            return false;
        }
        let fourcc = &b[offset..offset + 4];
        let size = u32::from_le_bytes([b[offset + 4], b[offset + 5], b[offset + 6], b[offset + 7]])
            as usize;
        if !matches!(fourcc, b"VP8 " | b"VP8L" | b"VP8X" | b"ALPH" | b"ICCP") {
            return false;
        }
        if fourcc == b"VP8X" {
            if size < 1 || offset + 8 >= b.len() {
                return false;
            }
            // Reject animation, XMP, or EXIF flags (0x02 | 0x04 | 0x08).
            if (b[offset + 8] & (0x02 | 0x04 | 0x08)) != 0 {
                return false;
            }
        }
        let padded = size + (size % 2);
        offset = match offset.checked_add(8).and_then(|v| v.checked_add(padded)) {
            Some(next) if next <= b.len() => next,
            _ => return false,
        };
    }
    true
}

pub fn stamp_scale_multiplier(scale: &str) -> Option<f64> {
    match scale {
        "sm" => Some(0.8),
        "md" => Some(1.0),
        "lg" => Some(1.25),
        _ => None,
    }
}

pub fn compute_stamp_dimensions(
    visual_width_pt: f64,
    visual_height_pt: f64,
    scale: &str,
) -> (f64, f64, f64) {
    let mult = stamp_scale_multiplier(scale).unwrap_or(1.0);
    let area_factor = ((visual_width_pt * visual_height_pt) / (1191.0 * 842.0)).sqrt();
    let paper_factor = area_factor.clamp(0.78, 1.55);
    let height_pt = (STAMP_BASE_A3_HEIGHT_PT * paper_factor * mult)
        .min(0.45 * visual_height_pt)
        .min((0.45 * visual_width_pt) / STAMP_ASPECT_RATIO);
    let shortest = visual_width_pt.min(visual_height_pt);
    let margin_pt = (12.0_f64.max(0.02 * shortest)).min(0.25 * shortest);
    (height_pt * STAMP_ASPECT_RATIO, height_pt, margin_pt)
}

pub fn clamp_stamp_placement(
    placement: &StampPlacementDto,
    visual_width_pt: f64,
    visual_height_pt: f64,
) -> StampPlacementDto {
    let (width_pt, height_pt, margin_pt) =
        compute_stamp_dimensions(visual_width_pt, visual_height_pt, &placement.scale);
    let min_x = margin_pt / visual_width_pt;
    let max_x = 1.0 - (width_pt + margin_pt) / visual_width_pt;
    let min_y = margin_pt / visual_height_pt;
    let max_y = 1.0 - (height_pt + margin_pt) / visual_height_pt;
    StampPlacementDto {
        x: min_x.max(placement.x.min(max_x)),
        y: min_y.max(placement.y.min(max_y)),
        scale: placement.scale.clone(),
    }
}

pub fn default_stamp_placement(
    visual_width_pt: f64,
    visual_height_pt: f64,
    scale: &str,
) -> StampPlacementDto {
    clamp_stamp_placement(
        &StampPlacementDto {
            x: 0.0,
            y: 1.0,
            scale: scale.to_string(),
        },
        visual_width_pt,
        visual_height_pt,
    )
}

/// Parses path segments after `/revisions/{id}/pages` plus `z`/`x`/`y` query params.
pub fn parse_renderer_target(
    rest: Option<&str>,
    z: Option<&str>,
    x: Option<&str>,
    y: Option<&str>,
) -> Result<RendererTarget, AppError> {
    let trimmed = rest.unwrap_or("").trim_matches('/');
    if trimmed.is_empty() {
        return Ok(RendererTarget::Pages);
    }
    let segs: Vec<&str> = trimmed.split('/').collect();
    if segs.len() != 2 || !matches!(segs[1], "preview" | "tile") {
        return Err(AppError::not_found("Endpoint tidak ditemukan."));
    }
    let parse_int = |raw: Option<&str>, min: u32, max: u32| -> Result<u32, AppError> {
        let s =
            raw.ok_or_else(|| AppError::bad_request("Parameter halaman atau tile tidak valid."))?;
        if s.is_empty() || s.len() > 5 || !s.bytes().all(|b| b.is_ascii_digit()) {
            return Err(AppError::bad_request(
                "Parameter halaman atau tile tidak valid.",
            ));
        }
        let n: u32 = s
            .parse()
            .map_err(|_| AppError::bad_request("Parameter halaman atau tile tidak valid."))?;
        if n < min || n > max {
            return Err(AppError::bad_request(
                "Parameter halaman atau tile tidak valid.",
            ));
        }
        Ok(n)
    };
    let page = parse_int(Some(segs[0]), 1, RENDERER_MAX_PAGE)?;
    if segs[1] == "preview" {
        return Ok(RendererTarget::Preview { page });
    }
    Ok(RendererTarget::Tile {
        page,
        z: parse_int(z, 0, RENDERER_MAX_ZOOM)?,
        x: parse_int(x, 0, RENDERER_MAX_TILE_INDEX)?,
        y: parse_int(y, 0, RENDERER_MAX_TILE_INDEX)?,
    })
}

pub fn renderer_etag(sha256: &str, target: &RendererTarget) -> String {
    match target {
        RendererTarget::Pages => format!("\"{sha256}-v1-pages\""),
        RendererTarget::Preview { page } => format!("\"{sha256}-v1-p{page}-prev\""),
        RendererTarget::Tile { page, z, x, y } => {
            format!("\"{sha256}-v1-p{page}-z{z}-x{x}-y{y}\"")
        }
    }
}

fn renderer_path(sha256: &str, target: &RendererTarget) -> String {
    match target {
        RendererTarget::Pages => format!("/internal/documents/{sha256}/pages"),
        RendererTarget::Preview { page } => {
            format!("/internal/documents/{sha256}/pages/{page}/preview")
        }
        RendererTarget::Tile { page, z, x, y } => {
            format!("/internal/documents/{sha256}/pages/{page}/tile?z={z}&x={x}&y={y}")
        }
    }
}

#[derive(Deserialize)]
struct ErrMsgBody {
    error: Option<String>,
    code: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OptimizeResp {
    converted: bool,
    mime: String,
    main: OptimizeVariantResp,
    thumb: OptimizeVariantResp,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OptimizeVariantResp {
    width: u32,
    height: u32,
    size: u64,
    sha256: String,
    data_base64: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PagesMetaResp {
    pages: Vec<PageDimResp>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PageDimResp {
    width_pt: f64,
    height_pt: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SlotResp {
    x: f64,
    y: f64,
    clear: bool,
    page_width_pt: f64,
    page_height_pt: f64,
}

fn decode_variant(
    v: OptimizeVariantResp,
    require_bytes: bool,
) -> Result<OptimizedImageVariant, AppError> {
    if v.width == 0 || v.height == 0 || v.size == 0 || !is_sha256_hex(&v.sha256) {
        return Err(unavailable());
    }
    let bytes = match v.data_base64 {
        None => {
            if require_bytes {
                return Err(unavailable());
            }
            None
        }
        Some(b64) if !b64.is_empty() => {
            let decoded = B64_STD.decode(b64.as_bytes()).map_err(|_| unavailable())?;
            if decoded.len() as u64 != v.size || sha256_hex(&decoded) != v.sha256 {
                return Err(unavailable());
            }
            Some(decoded)
        }
        Some(_) => return Err(unavailable()),
    };
    Ok(OptimizedImageVariant {
        width: v.width,
        height: v.height,
        size: v.size,
        sha256: v.sha256,
        bytes,
    })
}

impl RendererClient {
    pub fn new(
        http: reqwest::Client,
        base_url: Option<String>,
        service_token: String,
        direct_storage_enabled: bool,
    ) -> Self {
        Self {
            http,
            base_url: base_url.map(|u| u.trim_end_matches('/').to_string()),
            service_token,
            direct_storage_enabled,
            ensures: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn base(&self) -> Result<&str, AppError> {
        self.base_url.as_deref().ok_or_else(unavailable)
    }

    pub async fn process_pdf(
        &self,
        input_path: &Path,
        size: u64,
        compress: bool,
    ) -> Result<ProcessPdfResult, AppError> {
        let base = self.base()?;
        let file = tokio::fs::File::open(input_path)
            .await
            .map_err(|_| unavailable())?;
        let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
        let url = format!(
            "{base}/internal/pdf/process?compress={}",
            if compress { "true" } else { "false" }
        );
        let resp = self
            .http
            .post(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .header("content-type", "application/pdf")
            .header("content-length", size.to_string())
            .timeout(PDF_PIPELINE_TIMEOUT)
            .body(body)
            .send()
            .await
            .map_err(|_| unavailable())?;

        let status = resp.status();
        if !status.is_success() && status.as_u16() != 204 {
            let err_body = resp.json::<ErrMsgBody>().await.ok();
            if status.as_u16() == 422 {
                let msg = err_body
                    .and_then(|e| e.error)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "PDF rusak atau tidak dapat dibaca.".to_string());
                return Err(AppError::file_invalid(msg));
            }
            if status.as_u16() == 413 {
                return Err(AppError::payload_too_large("File terlalu besar."));
            }
            return Err(unavailable());
        }

        let hdr = |name: &str| {
            resp.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let page_count = hdr("x-plant-page-count")
            .and_then(|s| s.parse::<i32>().ok())
            .filter(|&n| n >= 1)
            .ok_or_else(unavailable)?;
        let compressed = hdr("x-plant-pdf-compressed").as_deref() == Some("true");
        let sha256 = hdr("x-plant-pdf-sha256")
            .filter(|s| is_sha256_hex(s))
            .ok_or_else(unavailable)?;
        let page1_width_pt = hdr("x-plant-page1-width-pt")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or_else(unavailable)?;
        let page1_height_pt = hdr("x-plant-page1-height-pt")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or_else(unavailable)?;

        if status.as_u16() == 204 || !compressed {
            return Ok(ProcessPdfResult {
                compressed: false,
                page_count,
                sha256,
                page1_width_pt,
                page1_height_pt,
                bytes: None,
            });
        }

        let bytes = resp.bytes().await.map_err(|_| unavailable())?;
        if !bytes.starts_with(b"%PDF-") || sha256_hex(&bytes) != sha256 {
            return Err(unavailable());
        }
        Ok(ProcessPdfResult {
            compressed: true,
            page_count,
            sha256,
            page1_width_pt,
            page1_height_pt,
            bytes: Some(bytes),
        })
    }

    pub async fn optimize_image(
        &self,
        input_path: &Path,
        size: u64,
        mime: &str,
    ) -> Result<OptimizedImageResult, AppError> {
        let base = self.base()?;
        let file = tokio::fs::File::open(input_path)
            .await
            .map_err(|_| unavailable())?;
        let body = reqwest::Body::wrap_stream(ReaderStream::new(file));
        let url = format!("{base}/internal/images/optimize");
        let resp = self
            .http
            .post(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .header("content-type", mime)
            .header("content-length", size.to_string())
            .timeout(IMAGE_OPTIMIZE_TIMEOUT)
            .body(body)
            .send()
            .await
            .map_err(|_| unavailable())?;

        let status = resp.status();
        if !status.is_success() {
            let err_body = resp.json::<ErrMsgBody>().await.ok();
            if status.as_u16() == 422 {
                let msg = err_body
                    .and_then(|e| e.error)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Gambar harus JPEG, PNG atau WebP yang valid.".to_string());
                return Err(AppError::file_invalid(msg));
            }
            if status.as_u16() == 413 {
                return Err(AppError::payload_too_large("File terlalu besar."));
            }
            if status.as_u16() == 503
                && err_body.as_ref().and_then(|e| e.code.as_deref()) == Some("IMAGE_BUSY")
            {
                return Err(AppError::unavailable(
                    "Server sedang memproses gambar lain. Coba lagi.",
                    "IMAGE_BUSY",
                ));
            }
            return Err(unavailable());
        }

        let parsed: OptimizeResp = resp.json().await.map_err(|_| unavailable())?;
        if parsed.mime != "image/webp" {
            return Err(unavailable());
        }
        let main = decode_variant(parsed.main, parsed.converted)?;
        let thumb = decode_variant(parsed.thumb, true)?;
        if parsed.converted {
            let mb = main.bytes.as_deref().ok_or_else(unavailable)?;
            if !is_clean_webp(mb) {
                return Err(AppError::unavailable(
                    "Output WebP sidecar tidak valid.",
                    "RENDERER_UNAVAILABLE",
                ));
            }
        }
        let tb = thumb.bytes.as_deref().ok_or_else(unavailable)?;
        if !is_clean_webp(tb) {
            return Err(AppError::unavailable(
                "Thumbnail WebP sidecar tidak valid.",
                "RENDERER_UNAVAILABLE",
            ));
        }
        Ok(OptimizedImageResult {
            converted: parsed.converted,
            main,
            thumb,
        })
    }

    pub async fn stamp_pdf(
        &self,
        source: Bytes,
        meta: &StampPdfMeta,
    ) -> Result<StampPdfResult, AppError> {
        let base = self.base()?;
        let meta_json = serde_json::to_vec(meta).map_err(|_| unavailable())?;
        let encoded_meta = B64_URL.encode(meta_json);
        let url = format!("{base}/internal/pdf/stamp");
        let resp = self
            .http
            .post(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .header("content-type", "application/pdf")
            .header("x-plant-stamp-meta", encoded_meta)
            .timeout(PDF_PIPELINE_TIMEOUT)
            .body(source)
            .send()
            .await
            .map_err(|_| unavailable())?;

        let status = resp.status();
        if !status.is_success() {
            let err_body = resp.json::<ErrMsgBody>().await.ok();
            if status.as_u16() == 422 {
                let msg = err_body
                    .and_then(|e| e.error)
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "PDF tidak dapat diberi stamp approval.".to_string());
                return Err(AppError::file_invalid(msg));
            }
            if status.as_u16() == 413 {
                return Err(AppError::payload_too_large("File terlalu besar."));
            }
            return Err(unavailable());
        }

        let hdr = |name: &str| {
            resp.headers()
                .get(name)
                .and_then(|v| v.to_str().ok())
                .map(str::to_string)
        };
        let sha256 = hdr("x-plant-pdf-sha256")
            .filter(|s| is_sha256_hex(s))
            .ok_or_else(unavailable)?;
        let page_count = hdr("x-plant-page-count")
            .and_then(|s| s.parse::<i32>().ok())
            .filter(|&n| n >= 1)
            .ok_or_else(unavailable)?;
        let x = hdr("x-plant-stamp-x")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or_else(unavailable)?;
        let y = hdr("x-plant-stamp-y")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .ok_or_else(unavailable)?;
        let scale = hdr("x-plant-stamp-scale")
            .filter(|s| matches!(s.as_str(), "sm" | "md" | "lg"))
            .ok_or_else(unavailable)?;
        let cached = hdr("x-plant-pdf-cached").as_deref() == Some("1");

        let bytes = resp.bytes().await.map_err(|_| unavailable())?;
        if !bytes.starts_with(b"%PDF-") || sha256_hex(&bytes) != sha256 {
            return Err(unavailable());
        }
        Ok(StampPdfResult {
            bytes,
            sha256,
            page_count,
            placement: StampPlacementDto { x, y, scale },
            cached,
        })
    }

    /// Ensures the PDF is cached in `drawings-renderer` on a cache miss (cancel-safe singleflight per `sha256`).
    pub async fn ensure_document(
        &self,
        file: &RendererFileRef,
        storage: &DrawingsStorage,
    ) -> Result<(), AppError> {
        let leader = {
            let mut guard = self.ensures.lock().unwrap_or_else(|e| e.into_inner());
            if let Some(rx) = guard.get(&file.sha256).cloned() {
                Err(rx)
            } else {
                let (tx, rx) = watch::channel(None);
                guard.insert(file.sha256.clone(), rx);
                Ok(EnsureGuard {
                    map: self.ensures.clone(),
                    key: file.sha256.clone(),
                    tx: Some(tx),
                })
            }
        };

        match leader {
            Err(mut rx) => {
                let waited = rx.wait_for(|v| v.is_some()).await;
                let outcome = waited
                    .ok()
                    .and_then(|v| *v)
                    .unwrap_or(Err("RENDERER_UNAVAILABLE"));
                match outcome {
                    Ok(()) => Ok(()),
                    Err("STORAGE_UNAVAILABLE") => Err(AppError::unavailable(
                        "Penyimpanan file sementara tidak tersedia. Coba lagi.",
                        "STORAGE_UNAVAILABLE",
                    )),
                    Err(_) => Err(unavailable()),
                }
            }
            Ok(guard) => {
                let result = self.ensure_document_inner(file, storage).await;
                let outcome = match &result {
                    Ok(()) => Ok(()),
                    Err(err) => Err(err.status_and_code().1),
                };
                guard.finish(outcome);
                result
            }
        }
    }

    async fn ensure_document_inner(
        &self,
        file: &RendererFileRef,
        storage: &DrawingsStorage,
    ) -> Result<(), AppError> {
        let base = self.base()?;
        if self.direct_storage_enabled {
            storage.ensure_readable().await;
            let url = format!("{base}/internal/documents/{}/ensure", file.sha256);
            let resp = self
                .http
                .post(&url)
                .header(TOKEN_HEADER, &self.service_token)
                .json(&serde_json::json!({ "storageKey": file.storage_key }))
                .timeout(METADATA_TIMEOUT)
                .send()
                .await
                .map_err(|_| unavailable())?;
            let st = resp.status().as_u16();
            if st == 200 || st == 201 {
                return Ok(());
            }
            let fallback = if st == 503 {
                resp.json::<ErrMsgBody>()
                    .await
                    .ok()
                    .and_then(|b| b.code)
                    .as_deref()
                    == Some("STORAGE_UNAVAILABLE")
            } else {
                st == 501 || st == 404
            };
            if !fallback {
                return Err(unavailable());
            }
        }

        // Fallback: stream PDF from object_store via PUT /internal/documents/{sha256}.
        let stored = storage.get_stream(&file.storage_key, None).await?;
        if stored.total_size != file.size {
            return Err(AppError::unavailable(
                "File di storage tidak sesuai catatan.",
                "STORAGE_UNAVAILABLE",
            ));
        }
        let url = format!("{base}/internal/documents/{}", file.sha256);
        let resp = self
            .http
            .put(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .header("content-type", "application/pdf")
            .header("content-length", file.size.to_string())
            .timeout(METADATA_TIMEOUT)
            .body(reqwest::Body::wrap_stream(stored.stream))
            .send()
            .await
            .map_err(|_| unavailable())?;
        let st = resp.status().as_u16();
        if st != 200 && st != 201 {
            return Err(unavailable());
        }
        Ok(())
    }

    pub async fn proxy_renderer(
        &self,
        file: &RendererFileRef,
        storage: &DrawingsStorage,
        target: &RendererTarget,
    ) -> Result<RendererProxyResponse, AppError> {
        if !is_sha256_hex(&file.sha256) {
            return Err(unavailable());
        }
        let base = self.base()?;
        let url = format!("{base}{}", renderer_path(&file.sha256, target));
        let timeout = match target {
            RendererTarget::Pages => METADATA_TIMEOUT,
            _ => IMAGE_TIMEOUT,
        };
        let mut resp = self
            .http
            .get(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .timeout(timeout)
            .send()
            .await
            .map_err(|_| unavailable())?;
        if resp.status().as_u16() == 404 {
            drop(resp);
            self.ensure_document(file, storage).await?;
            resp = self
                .http
                .get(&url)
                .header(TOKEN_HEADER, &self.service_token)
                .timeout(timeout)
                .send()
                .await
                .map_err(|_| unavailable())?;
        }
        if !resp.status().is_success() {
            let st = resp.status().as_u16();
            if st == 400 {
                return Err(AppError::bad_request(
                    "Halaman atau tile di luar jangkauan.",
                ));
            }
            if st == 422 {
                return Err(AppError::file_invalid("PDF tidak dapat dirender."));
            }
            return Err(unavailable());
        }
        let content_length = resp.content_length();
        let content_type = match target {
            RendererTarget::Pages => "application/json",
            _ => "image/webp",
        };
        let stream = resp
            .bytes_stream()
            .map(|res| res.map_err(std::io::Error::other));
        Ok(RendererProxyResponse {
            content_type,
            content_length,
            stream: Box::pin(stream),
        })
    }

    pub async fn fetch_page1_visual_size(
        &self,
        file: &RendererFileRef,
        storage: &DrawingsStorage,
    ) -> Result<VisualSize, AppError> {
        if !is_sha256_hex(&file.sha256) {
            return Err(AppError::unavailable(
                "Layanan pratinjau drawing tidak tersedia.",
                "RENDERER_UNAVAILABLE",
            ));
        }
        let base = self.base()?;
        let url = format!("{base}/internal/documents/{}/pages", file.sha256);
        let mut resp = self
            .http
            .get(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .timeout(METADATA_TIMEOUT)
            .send()
            .await
            .map_err(|_| unavailable())?;
        if resp.status().as_u16() == 404 {
            drop(resp);
            self.ensure_document(file, storage).await?;
            resp = self
                .http
                .get(&url)
                .header(TOKEN_HEADER, &self.service_token)
                .timeout(METADATA_TIMEOUT)
                .send()
                .await
                .map_err(|_| unavailable())?;
        }
        if !resp.status().is_success() {
            return Err(unavailable());
        }
        let parsed: PagesMetaResp = resp.json().await.map_err(|_| unavailable())?;
        let p1 = parsed.pages.first().ok_or_else(unavailable)?;
        if !p1.width_pt.is_finite()
            || !p1.height_pt.is_finite()
            || p1.width_pt <= 0.0
            || p1.height_pt <= 0.0
        {
            return Err(unavailable());
        }
        Ok(VisualSize {
            width_pt: p1.width_pt,
            height_pt: p1.height_pt,
        })
    }

    pub async fn resolve_stamp_placement(
        &self,
        file: &RendererFileRef,
        storage: &DrawingsStorage,
        visual: &VisualSize,
        scale: &str,
        search: bool,
    ) -> StampSlotSuggestionDto {
        let (width_pt, height_pt, _) =
            compute_stamp_dimensions(visual.width_pt, visual.height_pt, scale);
        let slot = if search {
            self.suggest_stamp_slot(file, storage, width_pt, height_pt)
                .await
        } else {
            None
        };
        let aligned = slot.as_ref().is_some_and(|s| {
            (s.page_width_pt - visual.width_pt).abs() < 0.5
                && (s.page_height_pt - visual.height_pt).abs() < 0.5
        });
        let (placement, source, clear) = if let (true, Some(s)) = (aligned, slot) {
            (
                clamp_stamp_placement(
                    &StampPlacementDto {
                        x: s.x,
                        y: s.y,
                        scale: scale.to_string(),
                    },
                    visual.width_pt,
                    visual.height_pt,
                ),
                "auto".to_string(),
                s.clear,
            )
        } else {
            (
                default_stamp_placement(visual.width_pt, visual.height_pt, scale),
                "fallback".to_string(),
                false,
            )
        };
        StampSlotSuggestionDto {
            x: placement.x,
            y: placement.y,
            scale: placement.scale,
            width_pt,
            height_pt,
            page_width_pt: visual.width_pt,
            page_height_pt: visual.height_pt,
            source,
            clear,
        }
    }

    async fn suggest_stamp_slot(
        &self,
        file: &RendererFileRef,
        storage: &DrawingsStorage,
        width_pt: f64,
        height_pt: f64,
    ) -> Option<SlotResp> {
        if !is_sha256_hex(&file.sha256) {
            return None;
        }
        let base = self.base().ok()?;
        let url = format!(
            "{base}/internal/documents/{}/pages/1/stamp-slot?w={width_pt}&h={height_pt}",
            file.sha256
        );
        let mut resp = self
            .http
            .get(&url)
            .header(TOKEN_HEADER, &self.service_token)
            .timeout(IMAGE_TIMEOUT)
            .send()
            .await
            .ok()?;
        if resp.status().as_u16() == 404 {
            drop(resp);
            self.ensure_document(file, storage).await.ok()?;
            resp = self
                .http
                .get(&url)
                .header(TOKEN_HEADER, &self.service_token)
                .timeout(IMAGE_TIMEOUT)
                .send()
                .await
                .ok()?;
        }
        if !resp.status().is_success() {
            return None;
        }
        let slot: SlotResp = resp.json().await.ok()?;
        if !(slot.x.is_finite()
            && slot.y.is_finite()
            && (0.0..=1.0).contains(&slot.x)
            && (0.0..=1.0).contains(&slot.y)
            && slot.page_width_pt.is_finite()
            && slot.page_height_pt.is_finite()
            && slot.page_width_pt > 0.0
            && slot.page_height_pt > 0.0)
        {
            return None;
        }
        Some(slot)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_renderer_targets_and_etags() {
        assert_eq!(
            parse_renderer_target(None, None, None, None).unwrap(),
            RendererTarget::Pages
        );
        assert_eq!(
            parse_renderer_target(Some("2/preview"), None, None, None).unwrap(),
            RendererTarget::Preview { page: 2 }
        );
        assert_eq!(
            parse_renderer_target(Some("1/tile"), Some("2"), Some("3"), Some("4")).unwrap(),
            RendererTarget::Tile {
                page: 1,
                z: 2,
                x: 3,
                y: 4
            }
        );
        assert!(parse_renderer_target(Some("0/preview"), None, None, None).is_err());
        assert!(parse_renderer_target(Some("1/tile"), Some("4"), Some("0"), Some("0")).is_err());
        assert!(parse_renderer_target(Some("1/unknown"), None, None, None).is_err());

        let sha = "a".repeat(64);
        assert_eq!(
            renderer_etag(&sha, &RendererTarget::Pages),
            format!("\"{sha}-v1-pages\"")
        );
    }

    #[test]
    fn clean_webp_checker_accepts_minimal_vp8_and_rejects_exif() {
        // Minimal valid RIFF WEBP with a 4-byte VP8 chunk (total 24 bytes, riff_size = 16).
        let mut valid = Vec::new();
        valid.extend_from_slice(b"RIFF");
        valid.extend_from_slice(&16u32.to_le_bytes());
        valid.extend_from_slice(b"WEBP");
        valid.extend_from_slice(b"VP8 ");
        valid.extend_from_slice(&4u32.to_le_bytes());
        valid.extend_from_slice(&[0u8; 4]);
        assert!(is_clean_webp(&valid));

        // EXIF chunk must be rejected.
        let mut with_exif = Vec::new();
        with_exif.extend_from_slice(b"RIFF");
        with_exif.extend_from_slice(&16u32.to_le_bytes());
        with_exif.extend_from_slice(b"WEBP");
        with_exif.extend_from_slice(b"EXIF");
        with_exif.extend_from_slice(&4u32.to_le_bytes());
        with_exif.extend_from_slice(&[0u8; 4]);
        assert!(!is_clean_webp(&with_exif));
    }

    #[test]
    fn stamp_geometry_clamps_to_safe_page_margins() {
        let (w, h, m) = compute_stamp_dimensions(1191.0, 842.0, "md");
        assert!((h - 64.0).abs() < 0.01);
        assert!((w - 64.0 * 2.75).abs() < 0.01);
        assert!(m >= 12.0);

        let def = default_stamp_placement(1191.0, 842.0, "md");
        assert!(def.x > 0.0 && def.x < 0.1);
        assert!(def.y > 0.8 && def.y < 1.0);
    }

    #[tokio::test]
    async fn ensure_document_singleflight_recovers_from_cancel_and_propagates_failure() {
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let req_count = Arc::new(AtomicUsize::new(0));
        let req_count_srv = req_count.clone();
        let release_first = Arc::new(tokio::sync::Notify::new());
        let release_first_srv = release_first.clone();

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let n = req_count_srv.fetch_add(1, Ordering::SeqCst) + 1;
                let gate = release_first_srv.clone();
                tokio::spawn(async move {
                    let mut buf = [0u8; 2048];
                    let _ = sock.read(&mut buf).await;
                    let resp = match n {
                        // Request 1: stall until cancelled so waiter tests cancel recovery.
                        1 => {
                            gate.notified().await;
                            "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}"
                        }
                        // Request 2: fail with 500 so concurrent waiter receives Err, not Ok.
                        2 => {
                            tokio::time::sleep(Duration::from_millis(60)).await;
                            "HTTP/1.1 500 Internal Server Error\r\nContent-Length: 2\r\n\r\n{}"
                        }
                        // Request 3+: succeed cleanly.
                        _ => "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}",
                    };
                    let _ = sock.write_all(resp.as_bytes()).await;
                });
            }
        });

        let dir = std::env::temp_dir().join(format!("plant-sf-{}", uuid::Uuid::new_v4()));
        let storage = Arc::new(
            DrawingsStorage::from_config(&crate::storage::DrawingsStorageConfig::Fs {
                root: dir.clone(),
            })
            .unwrap(),
        );
        let client = RendererClient::new(
            reqwest::Client::new(),
            Some(format!("http://{addr}")),
            "0123456789abcdef0123456789abcdef".to_string(),
            true,
        );
        let fref = RendererFileRef {
            storage_key: "files/2026/01234567-89ab-cdef-0123-456789abcdef.pdf".to_string(),
            size: 16,
            sha256: "a".repeat(64),
        };

        // Case A: Leader is cancelled mid-flight; waiter must wake with Err (never hang).
        let c1 = client.clone();
        let s1 = storage.clone();
        let f1 = fref.clone();
        let h1 = tokio::spawn(async move { c1.ensure_document(&f1, &s1).await });
        tokio::time::sleep(Duration::from_millis(25)).await;

        let c2 = client.clone();
        let s2 = storage.clone();
        let f2 = fref.clone();
        let h2 = tokio::spawn(async move { c2.ensure_document(&f2, &s2).await });
        tokio::time::sleep(Duration::from_millis(15)).await;

        h1.abort();
        let w2 = tokio::time::timeout(Duration::from_secs(2), h2)
            .await
            .expect("waiter must not hang after leader cancel")
            .unwrap();
        assert!(w2.is_err(), "waiter must get Err when leader is cancelled");

        // Case B: Leader fails with 500; concurrent waiter must ALSO receive Err.
        let (r_a, r_b) = tokio::join!(client.ensure_document(&fref, &storage), async {
            tokio::time::sleep(Duration::from_millis(15)).await;
            client.ensure_document(&fref, &storage).await
        });
        assert!(r_a.is_err());
        assert!(r_b.is_err(), "waiter must propagate failure instead of Ok");

        // Case C: Next request after cancel/failure succeeds cleanly.
        assert!(client.ensure_document(&fref, &storage).await.is_ok());

        release_first.notify_waiters();
        server.abort();
        let _ = tokio::fs::remove_dir_all(&dir).await;
    }
}
