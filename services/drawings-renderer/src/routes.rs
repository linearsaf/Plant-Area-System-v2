// HTTP contract of the sidecar (PRD §5.9). Only the Next.js drawings service calls /internal/*.
use std::sync::Arc;

use axum::{
    Json, Router,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    middleware,
    response::{IntoResponse, Response},
    routing::{get, head, post},
};
use futures_util::StreamExt;
use serde::Deserialize;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;
use tokio::sync::Semaphore;

use crate::auth::{require_token, valid_sha256};
use crate::cache::Cache;
use crate::config::Config;
use crate::pdf::{PdfWorker, RenderError, Rgba, Spec};
use crate::pyramid::{self, Pages, TILE_SIZE};
use crate::{qr, slot};

#[derive(Clone)]
pub struct AppState {
    pub config: Arc<Config>,
    pub cache: Arc<Cache>,
    pub worker: PdfWorker,
    /// WebP encoding runs off the PDFium thread, at most two at a time.
    pub encoders: Arc<Semaphore>,
}

#[derive(Debug)]
pub enum ApiError {
    BadRequest(&'static str),
    Unauthorized,
    NotFound,
    PayloadTooLarge,
    Unprocessable,
    Unavailable,
    Internal,
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let (status, message) = match self {
            ApiError::BadRequest(m) => (StatusCode::BAD_REQUEST, m),
            ApiError::Unauthorized => (StatusCode::UNAUTHORIZED, "Token layanan tidak valid."),
            ApiError::NotFound => (StatusCode::NOT_FOUND, "Dokumen tidak ada di cache."),
            ApiError::PayloadTooLarge => (StatusCode::PAYLOAD_TOO_LARGE, "PDF terlalu besar."),
            ApiError::Unprocessable => (StatusCode::UNPROCESSABLE_ENTITY, "PDF tidak dapat dirender."),
            ApiError::Unavailable => (StatusCode::SERVICE_UNAVAILABLE, "Renderer sedang sibuk."),
            ApiError::Internal => (StatusCode::INTERNAL_SERVER_ERROR, "Renderer gagal."),
        };
        (status, Json(serde_json::json!({ "error": message }))).into_response()
    }
}

impl From<RenderError> for ApiError {
    fn from(e: RenderError) -> Self {
        match e {
            RenderError::Busy => ApiError::Unavailable,
            RenderError::BadPdf => ApiError::Unprocessable,
        }
    }
}

fn io_error(e: std::io::Error) -> ApiError {
    tracing::error!(error = %e, "cache io failed");
    ApiError::Internal
}

pub fn router(state: AppState) -> Router {
    let internal = Router::new()
        .route("/internal/documents/{sha256}", head(head_document).put(put_document))
        .route("/internal/documents/{sha256}/pages", get(pages))
        .route("/internal/documents/{sha256}/pages/{page}/preview", get(preview))
        .route("/internal/documents/{sha256}/pages/{page}/tile", get(tile))
        .route("/internal/documents/{sha256}/pages/1/stamp-slot", get(stamp_slot))
        .route("/internal/qr", post(qr_matrix))
        .route_layer(middleware::from_fn_with_state(state.clone(), require_token));
    Router::new()
        .route("/health/live", get(|| async { Json(serde_json::json!({ "ok": true })) }))
        .route("/health/ready", get(ready))
        .merge(internal)
        .with_state(state)
}

#[derive(Deserialize)]
struct QrInput {
    data: String,
    ecc: Option<String>,
}

async fn qr_matrix(Json(input): Json<QrInput>) -> Result<Response, ApiError> {
    let matrix = qr::make_matrix(&input.data, input.ecc.as_deref()).map_err(ApiError::BadRequest)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(matrix)).into_response())
}

#[derive(Deserialize)]
struct StampQuery {
    w: f32,
    h: f32,
}

async fn stamp_slot(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
    Query(StampQuery { w, h }): Query<StampQuery>,
) -> Result<Response, ApiError> {
    let sha = sha(&sha256)?;
    if !(w.is_finite() && w > 0.0 && h.is_finite() && h > 0.0) {
        return Err(ApiError::BadRequest("Ukuran stamp tidak valid."));
    }
    let pdf = state.cache.pdf_path(sha);
    if !state.cache.exists(&pdf) {
        return Err(ApiError::NotFound);
    }
    let (pages, _) = load_pages(&state, sha).await?;
    let info = page_of(&pages, 1)?;
    let (pw, ph) = (info.width_pt, info.height_pt);
    if w > pw || h > ph {
        return Err(ApiError::BadRequest("Ukuran stamp melebihi halaman."));
    }
    let scale = 1024.0 / pw.max(ph);
    let spec = Spec::Preview { width: (pw * scale).round().max(1.0) as u32, height: (ph * scale).round().max(1.0) as u32 };
    let Rgba { width, height, data } = state.worker.render(pdf, 0, spec).await?;
    let slot = tokio::task::spawn_blocking(move || slot::find_stamp_slot(&data, width, height, pw, ph, w, h))
        .await.map_err(|_| ApiError::Internal)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(slot)).into_response())
}

async fn ready(State(state): State<AppState>) -> Response {
    if state.worker.ping().await && state.cache.writable().await {
        Json(serde_json::json!({ "ok": true })).into_response()
    } else {
        (StatusCode::SERVICE_UNAVAILABLE, Json(serde_json::json!({ "ok": false }))).into_response()
    }
}

fn sha(value: &str) -> Result<&str, ApiError> {
    if valid_sha256(value) {
        Ok(value)
    } else {
        Err(ApiError::BadRequest("sha256 harus 64 karakter hex huruf kecil."))
    }
}

async fn head_document(State(state): State<AppState>, Path(sha256): Path<String>) -> Result<StatusCode, ApiError> {
    let sha = sha(&sha256)?;
    if state.cache.exists(&state.cache.pdf_path(sha)) {
        Ok(StatusCode::OK)
    } else {
        Err(ApiError::NotFound)
    }
}

/// Streams the body to a temporary file while hashing it; renames only when the hash matches.
async fn put_document(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<StatusCode, ApiError> {
    let sha = sha(&sha256)?.to_string();
    let max = state.config.max_pdf_bytes;
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > max) {
        return Err(ApiError::PayloadTooLarge);
    }
    let target = state.cache.pdf_path(&sha);
    let temporary = state.cache.temporary(target.parent().expect("pdfs dir"));
    let result = async {
        let mut file = tokio::fs::File::create(&temporary).await.map_err(io_error)?;
        let mut hasher = Sha256::new();
        let mut size: u64 = 0;
        let mut stream = body.into_data_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ApiError::BadRequest("Body terputus."))?;
            size += chunk.len() as u64;
            if size > max {
                return Err(ApiError::PayloadTooLarge);
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(io_error)?;
        }
        file.flush().await.map_err(io_error)?;
        drop(file);
        if size == 0 || hex::encode(hasher.finalize()) != sha {
            return Err(ApiError::BadRequest("Hash SHA-256 body tidak cocok."));
        }
        let existed = target.is_file();
        tokio::fs::rename(&temporary, &target).await.map_err(io_error)?;
        Ok(if existed { StatusCode::OK } else { StatusCode::CREATED })
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&temporary).await;
    } else {
        state.cache.schedule_eviction();
    }
    result
}

/// Page metadata from cache, or computed once from the cached PDF (404 when the PDF is missing).
async fn load_pages(state: &AppState, sha: &str) -> Result<(Pages, Vec<u8>), ApiError> {
    let path = state.cache.tile_dir(sha).join("meta.json");
    let parse = |bytes: Vec<u8>| -> Result<(Pages, Vec<u8>), ApiError> {
        let pages = serde_json::from_slice(&bytes).map_err(|_| ApiError::Internal)?;
        Ok((pages, bytes))
    };
    if let Some(bytes) = state.cache.read(&path).await {
        return parse(bytes);
    }
    let _flight = state.cache.flight(format!("meta:{sha}")).await;
    if let Some(bytes) = state.cache.read(&path).await {
        return parse(bytes);
    }
    let pdf = state.cache.pdf_path(sha);
    if !state.cache.exists(&pdf) {
        return Err(ApiError::NotFound);
    }
    let sizes = state.worker.page_sizes(pdf).await?;
    if sizes.is_empty() || sizes.iter().any(|(w, h)| !(w.is_finite() && h.is_finite() && *w > 0.0 && *h > 0.0)) {
        return Err(ApiError::Unprocessable);
    }
    let pages = Pages {
        sha256: sha.to_string(),
        page_count: sizes.len() as u32,
        tile_size: TILE_SIZE,
        pages: sizes
            .iter()
            .enumerate()
            .map(|(i, (w, h))| pyramid::page_info(i as u32 + 1, *w, *h))
            .collect(),
    };
    let bytes = serde_json::to_vec(&pages).map_err(|_| ApiError::Internal)?;
    state.cache.write(&path, &bytes).await.map_err(io_error)?;
    state.cache.schedule_eviction();
    Ok((pages, bytes))
}

async fn pages(State(state): State<AppState>, Path(sha256): Path<String>) -> Result<Response, ApiError> {
    let sha = sha(&sha256)?;
    let (_, bytes) = load_pages(&state, sha).await?;
    Ok(([(header::CONTENT_TYPE, "application/json")], bytes).into_response())
}

fn webp(bytes: Vec<u8>) -> Response {
    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/webp"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

/// Serve warm tiles without reading page metadata. A miss renders once under a per-key flight.
async fn cached_render(
    state: &AppState,
    sha: &str,
    name: String,
    page: u32,
    spec: impl FnOnce(&pyramid::PageInfo) -> Result<Spec, ApiError>,
) -> Result<Response, ApiError> {
    let path = state.cache.tile_dir(sha).join(name);
    if let Some(bytes) = state.cache.read(&path).await {
        return Ok(webp(bytes));
    }
    let _flight = state.cache.flight(path.to_string_lossy().into_owned()).await;
    if let Some(bytes) = state.cache.read(&path).await {
        return Ok(webp(bytes));
    }
    let pdf = state.cache.pdf_path(sha);
    if !state.cache.exists(&pdf) {
        return Err(ApiError::NotFound);
    }
    let (pages, _) = load_pages(state, sha).await?;
    let spec = spec(page_of(&pages, page)?)?;
    // Limit the full render/encode pipeline so decoded bitmaps cannot pile up behind WebP encoding.
    let permit = state.encoders.clone().acquire_owned().await.map_err(|_| ApiError::Internal)?;
    let Rgba { width, height, data } = state.worker.render(pdf, (page - 1) as u16, spec).await?;
    let quality = state.config.webp_quality;
    let encoded = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        webp::Encoder::from_rgba(&data, width, height).encode(quality).to_vec()
    })
    .await
    .map_err(|_| ApiError::Internal)?;
    state.cache.write(&path, &encoded).await.map_err(io_error)?;
    state.cache.schedule_eviction();
    Ok(webp(encoded))
}

fn page_of(pages: &Pages, page: u32) -> Result<&pyramid::PageInfo, ApiError> {
    if page == 0 || page > pages.page_count {
        return Err(ApiError::BadRequest("Halaman di luar jangkauan."));
    }
    Ok(&pages.pages[page as usize - 1])
}

async fn preview(
    State(state): State<AppState>,
    Path((sha256, page)): Path<(String, u32)>,
) -> Result<Response, ApiError> {
    let sha = sha(&sha256)?;
    cached_render(&state, sha, format!("p{page}_preview.webp"), page, |info| {
        Ok(Spec::Preview { width: info.preview_width, height: info.preview_height })
    })
    .await
}

#[derive(Deserialize)]
pub struct TileQuery {
    z: u8,
    x: u32,
    y: u32,
}

async fn tile(
    State(state): State<AppState>,
    Path((sha256, page)): Path<(String, u32)>,
    Query(TileQuery { z, x, y }): Query<TileQuery>,
) -> Result<Response, ApiError> {
    let sha = sha(&sha256)?;
    cached_render(&state, sha, format!("p{page}_z{z}_x{x}_y{y}.webp"), page, |info| {
        let level = info
            .levels
            .get(z as usize)
            .ok_or(ApiError::BadRequest("Level zoom di luar jangkauan."))?;
        let rect = pyramid::tile_rect(level, x, y).ok_or(ApiError::BadRequest("Tile di luar jangkauan."))?;
        Ok(Spec::Tile { scale: pyramid::level_scale(info.width_pt, level), rect })
    })
    .await
}
