use std::time::Duration;

use axum::{
    Json,
    body::Body,
    extract::State,
    http::{HeaderMap, header},
    response::{IntoResponse, Response},
};
use bytes::BytesMut;
use futures_util::StreamExt;

use crate::errors::{self, AppError};
use crate::models::drawings::QrInput;
use crate::services::image::{self, ImageLimits};
use crate::services::qr;
use crate::state::AppState;

const ALLOWED_CONTENT_TYPES: [&str; 4] = [
    "image/jpeg",
    "image/png",
    "image/webp",
    "application/octet-stream",
];

pub async fn qr_matrix(Json(input): Json<QrInput>) -> Result<Response, AppError> {
    let matrix =
        tokio::task::spawn_blocking(move || qr::make_matrix(&input.data, input.ecc.as_deref()))
            .await
            .map_err(|_| errors::internal())?
            .map_err(AppError::bad_request)?;
    Ok(([(header::CACHE_CONTROL, "no-store")], Json(matrix)).into_response())
}

pub async fn optimize_image(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Body,
) -> Result<Response, AppError> {
    if let Some(raw_type) = headers.get(header::CONTENT_TYPE) {
        let mime = raw_type
            .to_str()
            .ok()
            .and_then(|s| s.split(';').next())
            .map(|s| s.trim().to_ascii_lowercase())
            .unwrap_or_default();
        if !ALLOWED_CONTENT_TYPES.contains(&mime.as_str()) {
            return Err(AppError::file_invalid(
                "Gambar harus JPEG, PNG atau WebP yang valid.",
            ));
        }
    }

    let max = state.config.max_image_bytes;
    let declared = headers
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    if declared.is_some_and(|n| n > max) {
        return Err(errors::image_too_large());
    }

    let capacity = declared.unwrap_or(0).min(max) as usize;
    let mut buf = BytesMut::with_capacity(capacity);
    let mut stream = body.into_data_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|err| {
            if AppError::is_body_limit_error(&err) {
                errors::image_too_large()
            } else {
                AppError::bad_request("Body terputus.")
            }
        })?;
        if (buf.len() as u64).saturating_add(chunk.len() as u64) > max {
            return Err(errors::image_too_large());
        }
        buf.extend_from_slice(&chunk);
    }
    if buf.is_empty() {
        return Err(AppError::file_invalid(
            "Gambar harus JPEG, PNG atau WebP yang valid.",
        ));
    }

    let deadline =
        tokio::time::Instant::now() + Duration::from_millis(state.config.image_queue_timeout_ms);
    let image_permit = tokio::time::timeout_at(deadline, state.image_slots.clone().acquire_owned())
        .await
        .map_err(|_| errors::image_busy())?
        .map_err(|_| errors::image_busy())?;
    let heavy_permit =
        tokio::time::timeout_at(deadline, state.heavy_media_slots.clone().acquire_owned())
            .await
            .map_err(|_| errors::image_busy())?
            .map_err(|_| errors::image_busy())?;

    let limits = ImageLimits {
        max_pixels: state.config.max_image_pixels,
        max_decoded_bytes: state.config.max_image_decoded_bytes,
    };
    let bytes = buf.freeze();
    let result = tokio::task::spawn_blocking(move || {
        let _image_permit = image_permit;
        let _heavy_permit = heavy_permit;
        image::optimize_image(bytes, &limits)
    })
    .await
    .map_err(|_| errors::internal())??;

    Ok(([(header::CACHE_CONTROL, "no-store")], Json(result)).into_response())
}
