use std::time::Duration;

use axum::{
    body::Body,
    extract::{Query, State},
    http::{HeaderMap, HeaderName, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use base64::{Engine as _, engine::general_purpose::URL_SAFE_NO_PAD};
use bytes::BytesMut;
use futures_util::StreamExt;

use crate::errors::{self, AppError};
use crate::models::drawings::{ProcessPdfQuery, StampPdfMeta, StampPlacement, StampScale};
use crate::services::pdf::Spec;
use crate::services::pdf_pipeline::{
    self, compute_stamp_dimensions, page_rotation, parse_and_validate_pdf, sha256_hex,
    should_keep_compressed, stamp_pdf_document, visible_page_box, visual_size,
};
use crate::services::{pdf_qpdf, slot};
use crate::state::AppState;

const HDR_PAGE_COUNT: &str = "x-plant-page-count";
const HDR_COMPRESSED: &str = "x-plant-pdf-compressed";
const HDR_SHA256: &str = "x-plant-pdf-sha256";
const HDR_W_PT: &str = "x-plant-page1-width-pt";
const HDR_H_PT: &str = "x-plant-page1-height-pt";
const HDR_STAMP_META: &str = "x-plant-stamp-meta";
const HDR_STAMP_X: &str = "x-plant-stamp-x";
const HDR_STAMP_Y: &str = "x-plant-stamp-y";
const HDR_STAMP_SCALE: &str = "x-plant-stamp-scale";
const HDR_CACHED: &str = "x-plant-pdf-cached";
const MAX_META_HEADER_LEN: usize = 4096;

async fn read_limited_pdf_body(
    headers: &HeaderMap,
    body: Body,
    max: u64,
) -> Result<Vec<u8>, AppError> {
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > max) {
        return Err(errors::payload_too_large());
    }
    let capacity = declared.unwrap_or(0).min(max) as usize;
    let mut buf = BytesMut::with_capacity(capacity);
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| {
            if AppError::is_body_limit_error(&err) {
                errors::payload_too_large()
            } else {
                AppError::bad_request("Body terputus.")
            }
        })?;
        if (buf.len() as u64).saturating_add(chunk.len() as u64) > max {
            return Err(errors::payload_too_large());
        }
        buf.extend_from_slice(&chunk);
    }
    if buf.is_empty() {
        return Err(AppError::file_invalid("File PDF kosong."));
    }
    Ok(buf.to_vec())
}

fn insert_header(headers: &mut HeaderMap, name: &'static str, value: &str) {
    if let Ok(v) = HeaderValue::from_str(value) {
        headers.insert(HeaderName::from_static(name), v);
    }
}

pub async fn process_pdf(
    State(state): State<AppState>,
    Query(query): Query<ProcessPdfQuery>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, AppError> {
    let bytes = read_limited_pdf_body(&headers, body, state.config.max_pdf_bytes).await?;
    let compress = query.compress.unwrap_or(true);

    let deadline = tokio::time::Instant::now()
        + Duration::from_millis(state.config.pdf_pipeline_queue_timeout_ms);
    let pipeline_permit =
        tokio::time::timeout_at(deadline, state.pdf_pipeline_slots.clone().acquire_owned())
            .await
            .map_err(|_| errors::pdf_pipeline_busy())?
            .map_err(|_| errors::pdf_pipeline_busy())?;
    let heavy_permit =
        tokio::time::timeout_at(deadline, state.heavy_media_slots.clone().acquire_owned())
            .await
            .map_err(|_| errors::pdf_pipeline_busy())?
            .map_err(|_| errors::pdf_pipeline_busy())?;

    let qpdf_timeout = Duration::from_millis(state.config.pdf_qpdf_timeout_ms);
    let result =
        pdf_pipeline::process_pdf(&bytes, compress, &state.config.qpdf_bin, qpdf_timeout).await;
    drop(heavy_permit);
    drop(pipeline_permit);
    let result = result?;

    let mut response = match result.bytes {
        Some(pdf_bytes) => {
            let mut r = (StatusCode::OK, pdf_bytes).into_response();
            r.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/pdf"),
            );
            r
        }
        None => StatusCode::NO_CONTENT.into_response(),
    };

    let res_headers = response.headers_mut();
    res_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    insert_header(res_headers, HDR_PAGE_COUNT, &result.page_count.to_string());
    insert_header(
        res_headers,
        HDR_COMPRESSED,
        if result.compressed { "true" } else { "false" },
    );
    insert_header(res_headers, HDR_SHA256, &result.sha256);
    insert_header(
        res_headers,
        HDR_W_PT,
        &format!("{:.3}", result.page1_width_pt),
    );
    insert_header(
        res_headers,
        HDR_H_PT,
        &format!("{:.3}", result.page1_height_pt),
    );
    Ok(response)
}

fn parse_stamp_meta_header(headers: &HeaderMap) -> Result<StampPdfMeta, AppError> {
    let raw = headers
        .get(HDR_STAMP_META)
        .and_then(|v| v.to_str().ok())
        .ok_or_else(|| AppError::bad_request("Header X-Plant-Stamp-Meta wajib diisi."))?;
    if raw.len() > MAX_META_HEADER_LEN {
        return Err(AppError::bad_request("Metadata stamp terlalu besar."));
    }
    let decoded = URL_SAFE_NO_PAD
        .decode(raw.trim())
        .map_err(|_| AppError::bad_request("Header X-Plant-Stamp-Meta bukan base64url valid."))?;
    let meta: StampPdfMeta = serde_json::from_slice(&decoded)
        .map_err(|_| AppError::bad_request("Payload metadata stamp tidak valid."))?;
    if let Some(p) = meta.placement {
        if !(p.x.is_finite()
            && p.y.is_finite()
            && (0.0..=1.0).contains(&p.x)
            && (0.0..=1.0).contains(&p.y))
        {
            return Err(AppError::bad_request("Koordinat stamp tidak valid."));
        }
    }
    Ok(meta)
}

async fn resolve_auto_slot(state: &AppState, source: &[u8]) -> Option<StampPlacement> {
    if !state.worker.is_alive() {
        return None;
    }
    let source_vec = source.to_vec();
    let (pw, ph) = tokio::task::spawn_blocking(move || -> Option<(f32, f32)> {
        let doc = parse_and_validate_pdf(&source_vec).ok()?;
        let (&_, &page1_id) = doc.get_pages().iter().next()?;
        let page_box = visible_page_box(&doc, page1_id).ok()?;
        let (vw, vh, _) = visual_size(page_box, page_rotation(&doc, page1_id));
        Some((vw as f32, vh as f32))
    })
    .await
    .ok()??;

    let src_sha = sha256_hex(source);
    let cached_pdf = state.cache.pdf_path(&src_sha);
    let (render_path, temp_path) = if state.cache.exists(&cached_pdf).await {
        (cached_pdf, None)
    } else {
        let tmp = state.cache.temporary(cached_pdf.parent()?);
        tokio::fs::write(&tmp, source).await.ok()?;
        (tmp.clone(), Some(tmp))
    };

    let scale = 1024.0 / pw.max(ph);
    let spec = Spec::Preview {
        width: (pw * scale).round().max(1.0) as u32,
        height: (ph * scale).round().max(1.0) as u32,
    };
    let rendered = state.worker.render(render_path, 0, spec).await;
    if let Some(tmp) = temp_path {
        let _ = tokio::fs::remove_file(tmp).await;
    }
    let rgba = rendered.ok()?;
    let (bh, bw, _) = compute_stamp_dimensions(f64::from(pw), f64::from(ph), StampScale::Md);
    let found = tokio::task::spawn_blocking(move || {
        slot::find_stamp_slot(
            &rgba.data,
            rgba.width,
            rgba.height,
            pw,
            ph,
            bw as f32,
            bh as f32,
        )
    })
    .await
    .ok()?;
    Some(StampPlacement {
        x: found.x,
        y: found.y,
        scale: StampScale::Md,
    })
}

pub async fn stamp_pdf(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, AppError> {
    let mut meta = parse_stamp_meta_header(&headers)?;
    let source = read_limited_pdf_body(&headers, body, state.config.max_pdf_bytes).await?;

    let deadline = tokio::time::Instant::now()
        + Duration::from_millis(state.config.pdf_pipeline_queue_timeout_ms);
    let pipeline_permit =
        tokio::time::timeout_at(deadline, state.pdf_pipeline_slots.clone().acquire_owned())
            .await
            .map_err(|_| errors::pdf_pipeline_busy())?
            .map_err(|_| errors::pdf_pipeline_busy())?;
    let heavy_permit =
        tokio::time::timeout_at(deadline, state.heavy_media_slots.clone().acquire_owned())
            .await
            .map_err(|_| errors::pdf_pipeline_busy())?
            .map_err(|_| errors::pdf_pipeline_busy())?;

    if meta.placement.is_none() && meta.auto_slot {
        meta.placement = resolve_auto_slot(&state, &source).await;
    }

    let meta_for_stamp = meta.clone();
    let stamped = tokio::task::spawn_blocking(move || stamp_pdf_document(&source, &meta_for_stamp))
        .await
        .map_err(|_| errors::internal())??;

    let mut final_bytes = stamped.bytes;
    let mut final_sha256 = stamped.sha256;
    if meta.compress {
        let qpdf_timeout = Duration::from_millis(state.config.pdf_qpdf_timeout_ms);
        if let Some(opt_bytes) =
            pdf_qpdf::linearize_pdf(&final_bytes, &state.config.qpdf_bin, qpdf_timeout).await
        {
            if should_keep_compressed(final_bytes.len(), opt_bytes.len())
                || opt_bytes.len() <= final_bytes.len()
            {
                let check_bytes = opt_bytes.clone();
                let expected_pages = stamped.page_count;
                let valid = tokio::task::spawn_blocking(move || {
                    parse_and_validate_pdf(&check_bytes)
                        .is_ok_and(|d| d.get_pages().len() as u32 == expected_pages)
                })
                .await
                .unwrap_or(false);
                if valid {
                    final_sha256 = sha256_hex(&opt_bytes);
                    final_bytes = opt_bytes;
                }
            }
        }
    }
    drop(heavy_permit);
    drop(pipeline_permit);

    let cached = state
        .cache
        .write_pdf(&final_sha256, &final_bytes)
        .await
        .is_ok();

    let mut response = (StatusCode::OK, final_bytes).into_response();
    let res_headers = response.headers_mut();
    res_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/pdf"),
    );
    res_headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    insert_header(res_headers, HDR_SHA256, &final_sha256);
    insert_header(res_headers, HDR_PAGE_COUNT, &stamped.page_count.to_string());
    insert_header(
        res_headers,
        HDR_STAMP_X,
        &format!("{:.6}", stamped.placement.x),
    );
    insert_header(
        res_headers,
        HDR_STAMP_Y,
        &format!("{:.6}", stamped.placement.y),
    );
    insert_header(
        res_headers,
        HDR_STAMP_SCALE,
        stamped.placement.scale.as_str(),
    );
    insert_header(res_headers, HDR_CACHED, if cached { "1" } else { "0" });
    Ok(response)
}
