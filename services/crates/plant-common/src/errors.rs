use axum::{
    Json,
    http::{StatusCode, header},
    response::{IntoResponse, Response},
};
use thiserror::Error;

use crate::middleware::request_id::current_request_id;
use crate::models::ErrorResponse;

#[derive(Debug, Error)]
pub enum AppError {
    #[error("{message}")]
    BadRequest { message: String, code: &'static str },
    #[error("{message}")]
    Unauthenticated { message: String, code: &'static str },
    #[error("Token layanan tidak valid.")]
    Unauthorized,
    #[error("{message}")]
    Forbidden { message: String, code: &'static str },
    #[error("{message}")]
    NotFound { message: String, code: &'static str },
    #[error("{message}")]
    Conflict { message: String, code: &'static str },
    #[error("{message}")]
    TooManyRequests {
        message: String,
        retry_after_secs: u64,
    },
    #[error("{message}")]
    PayloadTooLarge { message: String },
    #[error("{message}")]
    UnsupportedMediaType {
        message: &'static str,
        code: &'static str,
    },
    #[error("{message}")]
    Unprocessable { message: String },
    #[error("{message}")]
    NotImplemented {
        message: &'static str,
        code: &'static str,
    },
    #[error("{message}")]
    ServiceUnavailable {
        message: &'static str,
        code: &'static str,
    },
    #[error("{message}")]
    Internal { message: &'static str },
}

impl AppError {
    pub fn bad_request(message: impl Into<String>) -> Self {
        Self::BadRequest {
            message: message.into(),
            code: "BAD_REQUEST",
        }
    }

    pub fn bad_request_code(message: impl Into<String>, code: &'static str) -> Self {
        Self::BadRequest {
            message: message.into(),
            code,
        }
    }

    pub fn unauthenticated(message: impl Into<String>, code: &'static str) -> Self {
        Self::Unauthenticated {
            message: message.into(),
            code,
        }
    }

    pub fn forbidden(message: impl Into<String>, code: &'static str) -> Self {
        Self::Forbidden {
            message: message.into(),
            code,
        }
    }

    pub fn not_found(message: impl Into<String>) -> Self {
        Self::NotFound {
            message: message.into(),
            code: "NOT_FOUND",
        }
    }

    pub fn not_found_code(message: impl Into<String>, code: &'static str) -> Self {
        Self::NotFound {
            message: message.into(),
            code,
        }
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict {
            message: message.into(),
            code: "CONFLICT",
        }
    }

    pub fn conflict_code(message: impl Into<String>, code: &'static str) -> Self {
        Self::Conflict {
            message: message.into(),
            code,
        }
    }

    pub fn too_many_requests(message: impl Into<String>, retry_after_secs: u64) -> Self {
        Self::TooManyRequests {
            message: message.into(),
            retry_after_secs: retry_after_secs.max(1),
        }
    }

    pub fn payload_too_large(message: impl Into<String>) -> Self {
        Self::PayloadTooLarge {
            message: message.into(),
        }
    }

    pub fn unsupported_media_type(message: &'static str, code: &'static str) -> Self {
        Self::UnsupportedMediaType { message, code }
    }

    pub fn file_invalid(message: impl Into<String>) -> Self {
        Self::Unprocessable {
            message: message.into(),
        }
    }

    pub fn unavailable(message: &'static str, code: &'static str) -> Self {
        Self::ServiceUnavailable { message, code }
    }

    pub fn not_implemented(message: &'static str, code: &'static str) -> Self {
        Self::NotImplemented { message, code }
    }

    pub fn internal(message: &'static str) -> Self {
        Self::Internal { message }
    }

    /// Walks an error's source chain to detect `tower_http::limit::RequestBodyLimitLayer` aborts.
    pub fn is_body_limit_error(err: &(dyn std::error::Error + 'static)) -> bool {
        std::iter::successors(Some(err), |e| e.source())
            .any(|e| e.to_string().contains("length limit"))
    }

    pub fn status_and_code(&self) -> (StatusCode, &'static str) {
        match self {
            AppError::BadRequest { code, .. } => (StatusCode::BAD_REQUEST, code),
            AppError::Unauthenticated { code, .. } => (StatusCode::UNAUTHORIZED, code),
            AppError::Unauthorized => (StatusCode::UNAUTHORIZED, "UNAUTHORIZED"),
            AppError::Forbidden { code, .. } => (StatusCode::FORBIDDEN, code),
            AppError::NotFound { code, .. } => (StatusCode::NOT_FOUND, code),
            AppError::Conflict { code, .. } => (StatusCode::CONFLICT, code),
            AppError::TooManyRequests { .. } => {
                (StatusCode::TOO_MANY_REQUESTS, "TOO_MANY_REQUESTS")
            }
            AppError::PayloadTooLarge { .. } => {
                (StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE")
            }
            AppError::UnsupportedMediaType { code, .. } => {
                (StatusCode::UNSUPPORTED_MEDIA_TYPE, code)
            }
            AppError::Unprocessable { .. } => (StatusCode::UNPROCESSABLE_ENTITY, "FILE_INVALID"),
            AppError::NotImplemented { code, .. } => (StatusCode::NOT_IMPLEMENTED, code),
            AppError::ServiceUnavailable { code, .. } => (StatusCode::SERVICE_UNAVAILABLE, code),
            AppError::Internal { .. } => (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR"),
        }
    }
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, code) = self.status_and_code();
        let request_id = current_request_id();
        let message = self.to_string();

        if status.is_server_error() {
            tracing::error!(%status, code, %request_id, error = %message, "request failed");
        } else {
            tracing::warn!(%status, code, %request_id, error = %message, "request rejected");
        }

        let retry_after = match &self {
            AppError::TooManyRequests {
                retry_after_secs, ..
            } => Some(*retry_after_secs),
            _ => None,
        };
        let body = ErrorResponse {
            error: message,
            code: code.to_string(),
            request_id,
        };
        let mut response =
            (status, [(header::CACHE_CONTROL, "no-store")], Json(body)).into_response();
        if let Some(secs) = retry_after
            && let Ok(val) = axum::http::HeaderValue::from_str(&secs.to_string())
        {
            response.headers_mut().insert(header::RETRY_AFTER, val);
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;

    async fn parse_error(err: AppError) -> (StatusCode, Option<String>, ErrorResponse) {
        let response = err.into_response();
        let status = response.status();
        let cache_control = response
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok())
            .map(ToOwned::to_owned);
        let bytes = response.into_body().collect().await.unwrap().to_bytes();
        let payload: ErrorResponse = serde_json::from_slice(&bytes).unwrap();
        (status, cache_control, payload)
    }

    #[tokio::test]
    async fn every_variant_maps_status_code_and_structured_json() {
        let cases = vec![
            (
                AppError::bad_request("Bad input"),
                StatusCode::BAD_REQUEST,
                "BAD_REQUEST",
            ),
            (
                AppError::bad_request_code("Invalid param", "INVALID_PARAM"),
                StatusCode::BAD_REQUEST,
                "INVALID_PARAM",
            ),
            (
                AppError::unauthenticated("Silakan login.", "UNAUTHENTICATED"),
                StatusCode::UNAUTHORIZED,
                "UNAUTHENTICATED",
            ),
            (
                AppError::Unauthorized,
                StatusCode::UNAUTHORIZED,
                "UNAUTHORIZED",
            ),
            (
                AppError::forbidden("Akses ditolak.", "FORBIDDEN"),
                StatusCode::FORBIDDEN,
                "FORBIDDEN",
            ),
            (
                AppError::not_found("Tidak ditemukan."),
                StatusCode::NOT_FOUND,
                "NOT_FOUND",
            ),
            (
                AppError::payload_too_large("Terlalu besar."),
                StatusCode::PAYLOAD_TOO_LARGE,
                "PAYLOAD_TOO_LARGE",
            ),
            (
                AppError::file_invalid("File tidak valid."),
                StatusCode::UNPROCESSABLE_ENTITY,
                "FILE_INVALID",
            ),
            (
                AppError::unavailable("Sibuk.", "WORKER_BUSY"),
                StatusCode::SERVICE_UNAVAILABLE,
                "WORKER_BUSY",
            ),
            (
                AppError::not_implemented("Fitur nonaktif.", "DIRECT_STORAGE_DISABLED"),
                StatusCode::NOT_IMPLEMENTED,
                "DIRECT_STORAGE_DISABLED",
            ),
            (
                AppError::internal("Gagal internal."),
                StatusCode::INTERNAL_SERVER_ERROR,
                "INTERNAL_ERROR",
            ),
        ];

        for (err, expected_status, expected_code) in cases {
            let (status, cache_control, payload) = parse_error(err).await;
            assert_eq!(status, expected_status);
            assert_eq!(cache_control.as_deref(), Some("no-store"));
            assert_eq!(payload.code, expected_code);
            assert!(!payload.error.is_empty());
            assert!(!payload.request_id.is_empty());
        }
    }
}
