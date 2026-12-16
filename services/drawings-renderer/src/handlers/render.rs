use std::sync::Arc;

use axum::{
    Json,
    body::Body,
    extract::{Path, Query, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use bytes::Bytes;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt;

use crate::errors::{self, AppError};
use crate::middleware::service_token::valid_sha256;
use crate::models::drawings::{EnsureDocumentInput, PageInfo, Pages, StampQuery, TileQuery};
use crate::services::pdf::{Rgba, Spec};
use crate::services::pyramid::{self, TILE_SIZE};
use crate::services::slot;
use crate::services::storage::{StorageError, validate_pdf_storage_key};
use crate::state::AppState;

fn sha(value: &str) -> Result<&str, AppError> {
    if valid_sha256(value) {
        Ok(value)
    } else {
        Err(AppError::bad_request(
            "sha256 harus 64 karakter hex huruf kecil.",
        ))
    }
}

pub async fn head_document(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
) -> Result<StatusCode, AppError> {
    let sha = sha(&sha256)?;
    if state.cache.exists(&state.cache.pdf_path(sha)).await {
        Ok(StatusCode::OK)
    } else {
        Err(errors::not_found())
    }
}

/// Streams the body to a temporary file while hashing it; renames only when the hash matches.
pub async fn put_document(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
    headers: HeaderMap,
    body: Body,
) -> Result<StatusCode, AppError> {
    let sha = sha(&sha256)?.to_string();
    let max = state.config.max_pdf_bytes;
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > max) {
        return Err(errors::payload_too_large());
    }
    let target = state.cache.pdf_path(&sha);
    let temporary = state.cache.temporary(target.parent().expect("pdfs dir"));
    let result = async {
        let mut file = tokio::fs::File::create(&temporary)
            .await
            .map_err(errors::io)?;
        let mut hasher = Sha256::new();
        let mut size: u64 = 0;
        let mut stream = body.into_data_stream();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| AppError::bad_request("Body terputus."))?;
            size += chunk.len() as u64;
            if size > max {
                return Err(errors::payload_too_large());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(errors::io)?;
        }
        file.flush().await.map_err(errors::io)?;
        drop(file);
        if size == 0 || hex::encode(hasher.finalize()) != sha {
            return Err(AppError::bad_request("Hash SHA-256 body tidak cocok."));
        }
        let existed = state
            .cache
            .commit_pdf_temp(&sha, &temporary, size)
            .await
            .map_err(errors::io)?;
        Ok(if existed {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        })
    }
    .await;
    if result.is_err() {
        let _ = tokio::fs::remove_file(&temporary).await;
    }
    result
}

/// Fetches a missing PDF from read-only origin storage under singleflight, verifying SHA-256 and max_pdf_bytes.
pub async fn ensure_document(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
    Json(input): Json<EnsureDocumentInput>,
) -> Result<StatusCode, AppError> {
    let sha = sha(&sha256)?.to_string();
    let key = validate_pdf_storage_key(&input.storage_key)?;
    let target = state.cache.pdf_path(&sha);
    if state.cache.exists(&target).await {
        return Ok(StatusCode::OK);
    }
    let Some(origin) = state.storage.as_ref().cloned() else {
        return Err(errors::direct_storage_disabled());
    };

    let _flight = state.cache.flight(format!("doc:{sha}")).await;
    if state.cache.exists(&target).await {
        return Ok(StatusCode::OK);
    }

    let dir = target.parent().expect("pdfs dir");
    tokio::fs::create_dir_all(dir).await.map_err(errors::io)?;
    let temporary = state.cache.temporary(dir);
    let max = state.config.max_pdf_bytes;

    let result = async {
        let mut stream = origin.get_stream(&key).await.map_err(|err| match err {
            StorageError::NotFound => errors::storage_not_found(),
            StorageError::Unavailable(reason) => {
                tracing::warn!(error = %reason, "origin storage read failed");
                errors::storage_unavailable()
            }
        })?;
        let mut file = tokio::fs::File::create(&temporary)
            .await
            .map_err(errors::io)?;
        let mut hasher = Sha256::new();
        let mut size: u64 = 0;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|err| match err {
                StorageError::NotFound => errors::storage_not_found(),
                StorageError::Unavailable(reason) => {
                    tracing::warn!(error = %reason, "origin storage stream aborted");
                    errors::storage_unavailable()
                }
            })?;
            size = size.saturating_add(chunk.len() as u64);
            if size > max {
                return Err(errors::payload_too_large());
            }
            hasher.update(&chunk);
            file.write_all(&chunk).await.map_err(errors::io)?;
        }
        file.flush().await.map_err(errors::io)?;
        drop(file);
        if size == 0 || hex::encode(hasher.finalize()) != sha {
            return Err(AppError::file_invalid(
                "Hash SHA-256 objek storage tidak cocok.",
            ));
        }
        let existed = state
            .cache
            .commit_pdf_temp(&sha, &temporary, size)
            .await
            .map_err(errors::io)?;
        Ok(if existed {
            StatusCode::OK
        } else {
            StatusCode::CREATED
        })
    }
    .await;

    if result.is_err() {
        let _ = tokio::fs::remove_file(&temporary).await;
    }
    result
}

/// Page metadata from L1 moka / disk cache, or computed once from the cached PDF (404 when missing).
async fn load_pages(state: &AppState, sha: &str) -> Result<(Arc<Pages>, Bytes), AppError> {
    if let Some(hit) = state.cache.get_pages(sha).await {
        return Ok(hit);
    }
    let path = state.cache.tile_dir(sha).join("meta.json");
    let parse_and_cache = async |bytes: Bytes| -> Result<(Arc<Pages>, Bytes), AppError> {
        let pages: Arc<Pages> =
            Arc::new(serde_json::from_slice(&bytes).map_err(|_| errors::internal())?);
        state
            .cache
            .put_pages(sha, pages.clone(), bytes.clone())
            .await;
        Ok((pages, bytes))
    };
    if let Some(bytes) = state.cache.read(&path).await {
        return parse_and_cache(bytes).await;
    }
    let _flight = state.cache.flight(format!("meta:{sha}")).await;
    if let Some(hit) = state.cache.get_pages(sha).await {
        return Ok(hit);
    }
    if let Some(bytes) = state.cache.read(&path).await {
        return parse_and_cache(bytes).await;
    }
    let pdf = state.cache.pdf_path(sha);
    if !state.cache.exists(&pdf).await {
        return Err(errors::not_found());
    }
    let sizes = state.worker.page_sizes(pdf).await?;
    if sizes.is_empty()
        || sizes
            .iter()
            .any(|(w, h)| !(w.is_finite() && h.is_finite() && *w > 0.0 && *h > 0.0))
    {
        return Err(errors::bad_pdf());
    }
    let pages = Arc::new(Pages {
        sha256: sha.to_string(),
        page_count: sizes.len() as u32,
        tile_size: TILE_SIZE,
        pages: sizes
            .iter()
            .enumerate()
            .map(|(i, (w, h))| pyramid::page_info(i as u32 + 1, *w, *h))
            .collect(),
    });
    let bytes = Bytes::from(serde_json::to_vec(pages.as_ref()).map_err(|_| errors::internal())?);
    state
        .cache
        .write_tile(&path, &bytes)
        .await
        .map_err(errors::io)?;
    state
        .cache
        .put_pages(sha, pages.clone(), bytes.clone())
        .await;
    state.cache.schedule_eviction();
    Ok((pages, bytes))
}

pub async fn pages(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
) -> Result<Response, AppError> {
    let sha = sha(&sha256)?;
    let (_, bytes) = load_pages(&state, sha).await?;
    Ok(([(header::CONTENT_TYPE, "application/json")], bytes).into_response())
}

fn webp_response(bytes: Bytes) -> Response {
    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("image/webp"));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

fn page_of(pages: &Pages, page: u32) -> Result<&PageInfo, AppError> {
    if page == 0 || page > pages.page_count {
        return Err(AppError::bad_request("Halaman di luar jangkauan."));
    }
    Ok(&pages.pages[page as usize - 1])
}

/// Serve warm tiles from moka or disk without reading page metadata. A miss renders once under a per-key flight.
async fn cached_render(
    state: &AppState,
    sha: &str,
    name: String,
    page: u32,
    spec: impl FnOnce(&PageInfo) -> Result<Spec, AppError>,
) -> Result<Response, AppError> {
    let mem_key = format!("webp:{sha}:{name}");
    if let Some(bytes) = state.cache.get_webp(&mem_key).await {
        return Ok(webp_response(bytes));
    }
    let path = state.cache.tile_dir(sha).join(&name);
    if let Some(bytes) = state.cache.read(&path).await {
        state.cache.put_webp(mem_key, bytes.clone()).await;
        return Ok(webp_response(bytes));
    }
    let _flight = state.cache.flight(format!("render:{sha}:{name}")).await;
    if let Some(bytes) = state.cache.get_webp(&mem_key).await {
        return Ok(webp_response(bytes));
    }
    if let Some(bytes) = state.cache.read(&path).await {
        state.cache.put_webp(mem_key, bytes.clone()).await;
        return Ok(webp_response(bytes));
    }
    let pdf = state.cache.pdf_path(sha);
    if !state.cache.exists(&pdf).await {
        return Err(errors::not_found());
    }
    let (pages, _) = load_pages(state, sha).await?;
    let spec = spec(page_of(&pages, page)?)?;
    // Limit the full render/encode pipeline so decoded bitmaps cannot pile up behind WebP encoding.
    let permit = state
        .encoders
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| errors::internal())?;
    let Rgba {
        width,
        height,
        data,
    } = state.worker.render(pdf, (page - 1) as u16, spec).await?;
    let quality = state.config.webp_quality;
    let encoded = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        Bytes::from(
            webp::Encoder::from_rgba(&data, width, height)
                .encode(quality)
                .to_vec(),
        )
    })
    .await
    .map_err(|_| errors::internal())?;
    state
        .cache
        .write_tile(&path, &encoded)
        .await
        .map_err(errors::io)?;
    state.cache.put_webp(mem_key, encoded.clone()).await;
    state.cache.schedule_eviction();
    Ok(webp_response(encoded))
}

pub async fn preview(
    State(state): State<AppState>,
    Path((sha256, page)): Path<(String, u32)>,
) -> Result<Response, AppError> {
    let sha = sha(&sha256)?;
    cached_render(&state, sha, format!("p{page}_preview.webp"), page, |info| {
        Ok(Spec::Preview {
            width: info.preview_width,
            height: info.preview_height,
        })
    })
    .await
}

pub async fn tile(
    State(state): State<AppState>,
    Path((sha256, page)): Path<(String, u32)>,
    Query(TileQuery { z, x, y }): Query<TileQuery>,
) -> Result<Response, AppError> {
    let sha = sha(&sha256)?;
    cached_render(
        &state,
        sha,
        format!("p{page}_z{z}_x{x}_y{y}.webp"),
        page,
        |info| {
            let level = info
                .levels
                .get(z as usize)
                .ok_or_else(|| AppError::bad_request("Level zoom di luar jangkauan."))?;
            let rect = pyramid::tile_rect(level, x, y)
                .ok_or_else(|| AppError::bad_request("Tile di luar jangkauan."))?;
            Ok(Spec::Tile {
                scale: pyramid::level_scale(info.width_pt, level),
                rect,
            })
        },
    )
    .await
}

pub async fn stamp_slot(
    State(state): State<AppState>,
    Path(sha256): Path<String>,
    Query(StampQuery { w, h }): Query<StampQuery>,
) -> Result<Response, AppError> {
    let sha = sha(&sha256)?;
    if !(w.is_finite() && w > 0.0 && h.is_finite() && h > 0.0) {
        return Err(AppError::bad_request("Ukuran stamp tidak valid."));
    }
    let slot_key = format!("slot:{sha}:{w:.2}:{h:.2}");
    if let Some(slot) = state.cache.get_slot(&slot_key).await {
        return Ok(([(header::CACHE_CONTROL, "no-store")], Json(slot)).into_response());
    }
    let _flight = state.cache.flight(slot_key.clone()).await;
    if let Some(slot) = state.cache.get_slot(&slot_key).await {
        return Ok(([(header::CACHE_CONTROL, "no-store")], Json(slot)).into_response());
    }

    let pdf = state.cache.pdf_path(sha);
    if !state.cache.exists(&pdf).await {
        return Err(errors::not_found());
    }
    let (pages, _) = load_pages(&state, sha).await?;
    let info = page_of(&pages, 1)?;
    let (pw, ph) = (info.width_pt, info.height_pt);
    if w > pw || h > ph {
        return Err(AppError::bad_request("Ukuran stamp melebihi halaman."));
    }

    let permit = state
        .encoders
        .clone()
        .acquire_owned()
        .await
        .map_err(|_| errors::internal())?;
    let scale = 1024.0 / pw.max(ph);
    let spec = Spec::Preview {
        width: (pw * scale).round().max(1.0) as u32,
        height: (ph * scale).round().max(1.0) as u32,
    };
    let Rgba {
        width,
        height,
        data,
    } = state.worker.render(pdf, 0, spec).await?;
    let slot = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        slot::find_stamp_slot(&data, width, height, pw, ph, w, h)
    })
    .await
    .map_err(|_| errors::internal())?;

    state.cache.put_slot(slot_key, slot.clone()).await;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(slot)).into_response())
}
