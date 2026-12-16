pub use plant_common::errors::AppError;

use crate::services::pdf::RenderError;

pub fn not_found() -> AppError {
    AppError::not_found("Dokumen tidak ada di cache.")
}

pub fn payload_too_large() -> AppError {
    AppError::payload_too_large("PDF terlalu besar.")
}

pub fn image_too_large() -> AppError {
    AppError::payload_too_large("File gambar terlalu besar.")
}

pub fn bad_pdf() -> AppError {
    AppError::file_invalid("PDF tidak dapat dirender.")
}

pub fn unavailable() -> AppError {
    AppError::unavailable("Renderer sedang sibuk.", "RENDERER_UNAVAILABLE")
}

pub fn image_busy() -> AppError {
    AppError::unavailable(
        "Server sedang memproses gambar lain. Coba lagi.",
        "IMAGE_BUSY",
    )
}

pub fn image_memory_limit() -> AppError {
    AppError::unavailable(
        "Gambar melebihi batas memori sandbox.",
        "IMAGE_MEMORY_LIMIT",
    )
}

pub fn pdf_pipeline_busy() -> AppError {
    AppError::unavailable(
        "Pipeline PDF sedang memproses dokumen lain. Coba lagi.",
        "PDF_PIPELINE_BUSY",
    )
}

pub fn pdf_pipeline_fallback(message: &'static str) -> AppError {
    AppError::unavailable(message, "PDF_PIPELINE_FALLBACK")
}

pub fn direct_storage_disabled() -> AppError {
    AppError::not_implemented(
        "Direct storage tidak diaktifkan pada renderer.",
        "DIRECT_STORAGE_DISABLED",
    )
}

pub fn storage_not_found() -> AppError {
    AppError::not_found("Dokumen tidak ditemukan di origin storage.")
}

pub fn storage_unavailable() -> AppError {
    AppError::unavailable("Origin storage tidak dapat diakses.", "STORAGE_UNAVAILABLE")
}

pub fn internal() -> AppError {
    AppError::internal("Renderer gagal.")
}

pub fn io(e: std::io::Error) -> AppError {
    tracing::error!(error = %e, "cache io failed");
    internal()
}

impl From<RenderError> for AppError {
    fn from(e: RenderError) -> Self {
        match e {
            RenderError::Busy => unavailable(),
            RenderError::BadPdf => bad_pdf(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;

    #[test]
    fn renderer_error_codes_match_contract() {
        assert_eq!(
            not_found().status_and_code(),
            (StatusCode::NOT_FOUND, "NOT_FOUND")
        );
        assert_eq!(
            payload_too_large().status_and_code(),
            (StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE")
        );
        assert_eq!(
            image_too_large().status_and_code(),
            (StatusCode::PAYLOAD_TOO_LARGE, "PAYLOAD_TOO_LARGE")
        );
        assert_eq!(
            bad_pdf().status_and_code(),
            (StatusCode::UNPROCESSABLE_ENTITY, "FILE_INVALID")
        );
        assert_eq!(
            unavailable().status_and_code(),
            (StatusCode::SERVICE_UNAVAILABLE, "RENDERER_UNAVAILABLE")
        );
        assert_eq!(
            image_busy().status_and_code(),
            (StatusCode::SERVICE_UNAVAILABLE, "IMAGE_BUSY")
        );
        assert_eq!(
            image_memory_limit().status_and_code(),
            (StatusCode::SERVICE_UNAVAILABLE, "IMAGE_MEMORY_LIMIT")
        );
        assert_eq!(
            pdf_pipeline_busy().status_and_code(),
            (StatusCode::SERVICE_UNAVAILABLE, "PDF_PIPELINE_BUSY")
        );
        assert_eq!(
            pdf_pipeline_fallback("fallback").status_and_code(),
            (StatusCode::SERVICE_UNAVAILABLE, "PDF_PIPELINE_FALLBACK")
        );
        assert_eq!(
            direct_storage_disabled().status_and_code(),
            (StatusCode::NOT_IMPLEMENTED, "DIRECT_STORAGE_DISABLED")
        );
        assert_eq!(
            storage_not_found().status_and_code(),
            (StatusCode::NOT_FOUND, "NOT_FOUND")
        );
        assert_eq!(
            storage_unavailable().status_and_code(),
            (StatusCode::SERVICE_UNAVAILABLE, "STORAGE_UNAVAILABLE")
        );
        assert_eq!(
            internal().status_and_code(),
            (StatusCode::INTERNAL_SERVER_ERROR, "INTERNAL_ERROR")
        );
    }
}
